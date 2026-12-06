import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { ChargeService } from "../src/service.ts";
import { MemStore } from "../src/memStore.ts";
import { FakeClock } from "../src/clock.ts";
import { EventBus } from "../src/events.ts";

const BODY = { amount: 49900, currency: "inr", customer: "cus_demo" };
let app: FastifyInstance;
let store: MemStore;

beforeEach(() => {
  store = new MemStore();
  const bus = new EventBus();
  const service = new ChargeService({
    store,
    clock: new FakeClock(new Date("2026-12-06T10:00:00Z")),
    events: bus,
    crash: () => {
      throw new Error("crash not expected in API tests");
    },
    sleep: async () => {},
    config: { lockTimeoutMs: 30_000, keyTtlSeconds: 86_400 },
  });
  app = buildApp({ service, bus, vizDir: resolve("../viz") });
});

afterEach(() => app.close());

const pay = (key: string, payload: unknown = BODY, requestId: string = crypto.randomUUID()) =>
  app.inject({
    method: "POST",
    url: "/api/charges",
    headers: { "idempotency-key": key, "x-request-id": requestId },
    payload: payload as object,
  });

test("17: a replay carries Idempotent-Replayed and the same bytes", async () => {
  const first = await pay("k1");
  expect(first.statusCode).toBe(201);
  expect(first.headers["content-type"]).toBe("application/json; charset=utf-8");
  expect(first.headers["idempotent-replayed"]).toBeUndefined();
  // Fresh socket per request: browsers silently resend a POST when a reused keep-alive
  // socket dies before any response bytes, which would hide the dropResponse fault.
  expect(first.headers.connection).toBe("close");
  const again = await pay("k1");
  expect(again.statusCode).toBe(201);
  expect(again.headers["idempotent-replayed"]).toBe("true");
  expect(again.body).toBe(first.body);
});

test("missing key is 400 with the brief's error", async () => {
  const res = await app.inject({ method: "POST", url: "/api/charges", payload: BODY });
  expect(res.statusCode).toBe(400);
  expect(res.json()).toEqual({ error: "Idempotency-Key header required" });
});

test("18: dropResponse destroys the socket of the creating request; the retry replays", async () => {
  await app.inject({ method: "POST", url: "/api/faults", payload: { dropResponse: true } });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const send = () =>
    fetch(`${base}/api/charges`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k1" },
      body: JSON.stringify(BODY),
    });
  await expect(send()).rejects.toThrow();
  expect(await store.listCharges()).toHaveLength(1);
  const retry = await send();
  expect(retry.status).toBe(201);
  expect(retry.headers.get("idempotent-replayed")).toBe("true");
  expect(await store.listCharges()).toHaveLength(1);
});

test("19: bad JSON is 400 and stores no key; out-of-range faults are 400", async () => {
  const bad = await app.inject({
    method: "POST",
    url: "/api/charges",
    headers: { "idempotency-key": "k1", "content-type": "application/json" },
    payload: "{nope",
  });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().error).toMatch(/\w/);
  expect(await store.listKeys()).toEqual([]);

  for (const payload of [{ delayMs: -1 }, { keyTtlSeconds: 10 }, { delayMs: 10_001 }, { dropResponse: "maybe" }]) {
    const res = await app.inject({ method: "POST", url: "/api/faults", payload });
    expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    expect(res.json().error).toMatch(/\w/);
  }
  expect((await app.inject({ method: "POST", url: "/api/mode", payload: {} })).statusCode).toBe(400);
});

test("20: state reflects faults and mode; reset empties both lists and clears faults", async () => {
  const f = await app.inject({ method: "POST", url: "/api/faults", payload: { delayMs: 2000, keyTtlSeconds: 60 } });
  expect(f.json()).toEqual({ dropResponse: false, delayMs: 2000, crashAfterCharge: false, keyTtlSeconds: 60 });
  const m = await app.inject({ method: "POST", url: "/api/mode", payload: { protected: false } });
  expect(m.json()).toEqual({ protected: false });
  expect((await app.inject({ url: "/api/state" })).json()).toEqual({ faults: f.json(), protected: false });

  await pay("k1");
  await pay("k1");
  expect((await app.inject({ url: "/api/charges" })).json()).toHaveLength(2);

  await app.inject({ method: "POST", url: "/api/mode", payload: { protected: true } });
  await pay("k2");
  const keys = (await app.inject({ url: "/api/keys" })).json();
  expect(keys[0]).toMatchObject({ key: "k2", status: "completed", ageMs: 0, expiresInMs: 60_000 });

  const r = await app.inject({ method: "POST", url: "/api/reset" });
  expect(r.statusCode).toBe(204);
  expect((await app.inject({ url: "/api/charges" })).json()).toEqual([]);
  expect((await app.inject({ url: "/api/keys" })).json()).toEqual([]);
  expect((await app.inject({ url: "/api/state" })).json().faults).toMatchObject({ delayMs: 0, keyTtlSeconds: 60 });
});

test("21: /api/events streams events tagged with the request's X-Request-Id", async () => {
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const res = await fetch(`${base}/api/events`);
  expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
  const reader = res.body!.getReader();
  await pay("k1", BODY, "req-abc");

  let text = "";
  while (!text.includes('"key_inserted"')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  const events = text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)));
  expect(events.find((e) => e.type === "key_inserted")).toMatchObject({ requestId: "req-abc", key: "k1" });
  await reader.cancel();
});

test("the visualiser is served at /", async () => {
  const res = await app.inject({ url: "/" });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toMatch(/text\/html/);
});
