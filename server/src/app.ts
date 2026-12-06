import Fastify from "fastify";
import fastifyStatic from "@fastify/static";

// Stub for T0: T3 replaces this with the real routes.
export function buildApp(vizDir: string) {
  const app = Fastify({ logger: false, requestIdHeader: "x-request-id" });
  app.get("/api/charges", async () => []);
  app.register(fastifyStatic, { root: vizDir });
  return app;
}
