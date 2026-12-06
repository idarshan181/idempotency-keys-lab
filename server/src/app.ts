import Fastify, { type FastifyError } from "fastify";
import fastifyStatic from "@fastify/static";
import type { EventBus } from "./events.ts";
import type { ChargeService, Faults } from "./service.ts";

type AppDeps = { service: ChargeService; bus: EventBus; vizDir: string };

const faultsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    dropResponse: { type: "boolean" },
    delayMs: { type: "integer", minimum: 0, maximum: 10_000 },
    crashAfterCharge: { type: "boolean" },
    keyTtlSeconds: { type: "integer", minimum: 60, maximum: 86_400 },
  },
} as const;

const modeSchema = {
  type: "object",
  required: ["protected"],
  properties: { protected: { type: "boolean" } },
} as const;

// HTTP only: translate the request into one ChargeService call and the outcome back.
export function buildApp({ service, bus, vizDir }: AppDeps) {
  const app = Fastify({
    logger: false,
    requestIdHeader: "x-request-id", // the page sends one per attempt; events carry it
    forceCloseConnections: true, // SSE streams never go idle, so close() must cut them
    ajv: { customOptions: { coerceTypes: false } },
  });

  app.setErrorHandler((err: FastifyError, _req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    reply.code(status).send({ error: status >= 500 ? "Internal error" : err.message });
  });

  // One socket per API request. When a reused keep-alive socket dies before any response
  // bytes, browsers silently resend the POST, which would hide the dropResponse fault.
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url.startsWith("/api/")) reply.header("connection", "close");
    return payload;
  });

  app.post("/api/charges", async (req, reply) => {
    const header = req.headers["idempotency-key"];
    const outcome = await service.charge({
      requestId: req.id,
      key: typeof header === "string" && header !== "" ? header : undefined,
      method: req.method,
      path: req.routeOptions.url ?? req.url,
      body: req.body,
    });
    if (outcome.createdCharge && service.state().faults.dropResponse) {
      // The charge is committed; now lose the response, like a timeout on the way back.
      reply.hijack();
      req.raw.socket.destroy();
      return;
    }
    reply.code(outcome.status).header("content-type", "application/json; charset=utf-8");
    if (outcome.replayed) reply.header("idempotent-replayed", "true");
    return reply.send(outcome.body);
  });

  app.get("/api/charges", () => service.listCharges());
  app.get("/api/keys", () => service.listKeys());
  app.get("/api/state", () => service.state());

  app.post<{ Body: Partial<Faults> }>("/api/faults", { schema: { body: faultsSchema } }, (req) =>
    service.setFaults(req.body ?? {}),
  );
  app.post<{ Body: { protected: boolean } }>("/api/mode", { schema: { body: modeSchema } }, (req) =>
    service.setMode(req.body.protected),
  );
  app.post("/api/reset", async (_req, reply) => {
    await service.reset();
    reply.code(204).send();
  });

  app.get("/api/events", (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    const unsubscribe = bus.subscribe((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.raw.on("close", () => {
      unsubscribe();
      clearInterval(ping);
    });
  });

  app.register(fastifyStatic, { root: vizDir });
  return app;
}
