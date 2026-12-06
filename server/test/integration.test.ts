import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { PgStore } from "../src/pgStore.ts";
import { ChargeService, CrashSignal, type ChargeOutcome } from "../src/service.ts";
import { FakeClock } from "../src/clock.ts";
import { EventBus } from "../src/events.ts";
import { buildApp } from "../src/app.ts";

const BODY = { amount: 49900, currency: "inr", customer: "cus_demo" };
const LOCK_MS = 30_000;

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let store: PgStore;
let clock: FakeClock;
let bus: EventBus;
let svc: ChargeService;

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:18-alpine").start();
  pool = new pg.Pool({ connectionString: container.getConnectionUri(), max: 25 });
  store = new PgStore(pool);
  await store.migrate();
});

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

beforeEach(async () => {
  await store.truncate();
  clock = new FakeClock(new Date("2026-12-06T10:00:00Z"));
  bus = new EventBus();
  svc = new ChargeService({
    store,
    clock,
    events: bus,
    crash: () => {
      throw new CrashSignal();
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    config: { lockTimeoutMs: LOCK_MS, keyTtlSeconds: 86_400 },
  });
});

const pay = (key: string, body: unknown = BODY): Promise<ChargeOutcome> =>
  svc.charge({ requestId: crypto.randomUUID(), key, method: "POST", path: "/api/charges", body });

const chargeCount = async () => Number((await pool.query("SELECT count(*) FROM charges")).rows[0].count);

test("replay over HTTP returns a byte-identical body and the same status", async () => {
  const app = buildApp({ service: svc, bus, vizDir: resolve("../viz") });
  const send = () =>
    app.inject({ method: "POST", url: "/api/charges", headers: { "idempotency-key": "k1" }, payload: BODY });
  const first = await send();
  const again = await send();
  expect(first.statusCode).toBe(201);
  expect(again.statusCode).toBe(201);
  expect(again.headers["idempotent-replayed"]).toBe("true");
  expect(again.body).toBe(first.body);
  await app.close();
});

test("same key with a different body is 422", async () => {
  await pay("k1");
  expect((await pay("k1", { ...BODY, amount: 1 })).status).toBe(422);
  expect(await chargeCount()).toBe(1);
});

test("20 concurrent requests with one key make exactly 1 charge", async () => {
  svc.setFaults({ delayMs: 200 });
  const results = await Promise.all(Array.from({ length: 20 }, () => pay("k1")));
  expect(await chargeCount()).toBe(1);
  expect(results.filter((r) => r.status === 201 && !r.replayed)).toHaveLength(1);
  expect(results.every((r) => r.status === 409 || r.status === 201)).toBe(true);
});

test("crash after charge, takeover after the lock timeout: exactly 1 charge", async () => {
  svc.setFaults({ crashAfterCharge: true });
  await expect(pay("k1")).rejects.toBeInstanceOf(CrashSignal);
  svc.setFaults({ crashAfterCharge: false });
  expect(await chargeCount()).toBe(1);
  expect((await pay("k1")).status).toBe(409);

  clock.advance(LOCK_MS + 1_000);
  const taken = await pay("k1");
  expect(taken.status).toBe(201);
  expect(await chargeCount()).toBe(1);
  const replay = await pay("k1");
  expect(replay).toMatchObject({ status: 201, replayed: true, body: taken.body });
});

test("two takeovers racing on one stale row: one wins (compare-and-set)", async () => {
  await store.insertKey("k1", "irrelevant", clock.now());
  const row = (await store.getKey("k1"))!;
  clock.advance(LOCK_MS + 1);
  const wins = await Promise.all([store.takeOver("k1", row.locked_at, clock.now()), store.takeOver("k1", row.locked_at, clock.now())]);
  expect(wins.filter(Boolean)).toHaveLength(1);
});

test("unprotected mode double-charges: 3 requests, 3 charges", async () => {
  svc.setMode(false);
  for (let i = 0; i < 3; i++) expect((await pay("k1")).status).toBe(201);
  expect(await chargeCount()).toBe(3);
});

test("after the TTL the key is gone and the same key charges again", async () => {
  svc.setFaults({ keyTtlSeconds: 60 });
  await pay("k1");
  clock.advance(61_000);
  expect(await svc.expireKeys()).toBe(1);
  expect(await store.getKey("k1")).toBeNull();
  expect((await pay("k1")).status).toBe(201);
  expect(await chargeCount()).toBe(2);
});

test("the charges.idempotency_key unique constraint rejects a second charge for one key", async () => {
  await pay("k1");
  await expect(store.insertChargeOnly("k1", "k1", { amount: 1, currency: "inr", customer: "x" }, clock.now())).rejects.toThrow(
    /unique/i,
  );
});

test("a charge holding the key without a key row: the 23505 is recovered, not a 500 loop", async () => {
  await store.insertChargeOnly("k1", "k1", BODY, clock.now());
  expect((await pay("k1")).status).toBe(201);
  expect((await pay("k1")).replayed).toBe(true);
  expect(await chargeCount()).toBe(1);
});
