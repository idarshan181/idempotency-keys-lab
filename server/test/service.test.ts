import { beforeEach, expect, test } from "vitest";
import { ChargeService, CrashSignal, type ChargeOutcome } from "../src/service.ts";
import { MemStore } from "../src/memStore.ts";
import { FakeClock } from "../src/clock.ts";
import { requestHash } from "../src/hash.ts";
import type { LabEvent } from "../src/events.ts";

const BODY = { amount: 49900, currency: "inr", customer: "cus_demo" };
const LOCK_MS = 30_000;

let store: MemStore;
let clock: FakeClock;
let events: LabEvent[];
let svc: ChargeService;
let seq = 0;

beforeEach(() => {
  store = new MemStore();
  clock = new FakeClock(new Date("2026-12-06T10:00:00Z"));
  events = [];
  svc = new ChargeService({
    store,
    clock,
    events: { emit: (e) => events.push(e) },
    crash: () => {
      throw new CrashSignal();
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    config: { lockTimeoutMs: LOCK_MS, keyTtlSeconds: 86_400 },
  });
});

const pay = (key: string | undefined, body: unknown = BODY): Promise<ChargeOutcome> =>
  svc.charge({ requestId: `r${++seq}`, key, method: "POST", path: "/api/charges", body });

const types = (requestId: string) => events.filter((e) => e.requestId === requestId).map((e) => e.type);
const parse = (o: ChargeOutcome) => JSON.parse(o.body);

test("4: protected mode without a key is 400 and touches nothing", async () => {
  const o = await pay(undefined);
  expect(o.status).toBe(400);
  expect(parse(o).error).toBe("Idempotency-Key header required");
  expect(await store.listKeys()).toEqual([]);
  expect(await store.listCharges()).toEqual([]);
});

test("5: first request creates one charge and stores the response", async () => {
  const o = await pay("k1");
  expect(o).toMatchObject({ status: 201, replayed: false, createdCharge: true });
  expect(parse(o)).toMatchObject({ id: 1, ...BODY, idempotency_key: "k1" });
  const [row] = await store.listKeys();
  expect(row).toMatchObject({ key: "k1", status: "completed", response_code: 201, response_body: o.body });
  expect(types(`r${seq}`)).toEqual(["request_received", "key_inserted", "charge_created", "response_stored"]);
});

test("6: a retry with the same key and body replays byte-identical", async () => {
  const first = await pay("k1");
  const again = await pay("k1");
  expect(again).toEqual({ status: 201, body: first.body, replayed: true, createdCharge: false });
  expect(await store.listCharges()).toHaveLength(1);
  expect(types(`r${seq}`)).toEqual(["request_received", "key_conflict", "replayed"]);
});

test("7: same key with a different body is 422; re-ordered keys still replay", async () => {
  await pay("k1");
  const other = await pay("k1", { ...BODY, amount: 1 });
  expect(other.status).toBe(422);
  expect(parse(other).error).toBe("Idempotency-Key reused with a different request body");
  const reordered = await pay("k1", { customer: "cus_demo", currency: "inr", amount: 49900 });
  expect(reordered.replayed).toBe(true);
  expect(await store.listCharges()).toHaveLength(1);
});

test("8: a concurrent request sees in_progress (409); after completion it replays", async () => {
  svc.setFaults({ delayMs: 50 });
  const first = pay("k1");
  const second = await pay("k1");
  expect(second.status).toBe(409);
  expect(parse(second).error).toBe("A request with this key is in progress");
  expect((await first).status).toBe(201);
  expect((await pay("k1")).replayed).toBe(true);
  expect(await store.listCharges()).toHaveLength(1);
});

test("9: a validation failure is stored, so the retry gets the same 400", async () => {
  const bad = { ...BODY, amount: 0 };
  const first = await pay("k1", bad);
  expect(first.status).toBe(400);
  const again = await pay("k1", bad);
  expect(again).toMatchObject({ status: 400, body: first.body, replayed: true });
  expect(await store.listCharges()).toEqual([]);
});

test("10: a store error during the charge deletes the key so a retry starts clean", async () => {
  store.failNext();
  const failed = await pay("k1");
  expect(failed.status).toBe(500);
  expect(await store.listKeys()).toEqual([]);
  expect((await pay("k1")).status).toBe(201);
  expect(await store.listCharges()).toHaveLength(1);
});

test("11: crash after charge, 409 inside the lock, takeover returns the existing charge", async () => {
  svc.setFaults({ crashAfterCharge: true });
  await expect(pay("k1")).rejects.toBeInstanceOf(CrashSignal);
  svc.setFaults({ crashAfterCharge: false }); // a real crash restarts the process with faults cleared
  expect(await store.listCharges()).toHaveLength(1);
  expect((await store.listKeys())[0].status).toBe("in_progress");

  expect((await pay("k1")).status).toBe(409);
  clock.advance(LOCK_MS + 1_000);
  const taken = await pay("k1");
  expect(taken).toMatchObject({ status: 201, replayed: false, createdCharge: false });
  const charges = await store.listCharges();
  expect(charges).toHaveLength(1);
  expect(parse(taken).id).toBe(charges[0].id);
  expect(types(`r${seq}`)).toContain("takeover");
  expect((await pay("k1")).body).toBe(taken.body);
});

test("12: a stale lock with no charge is taken over and charged once", async () => {
  await store.insertKey("k1", requestHash("POST", "/api/charges", BODY), clock.now());
  clock.advance(LOCK_MS + 1);
  const o = await pay("k1");
  expect(o).toMatchObject({ status: 201, createdCharge: true });
  expect(await store.listCharges()).toHaveLength(1);
});

test("13: two takeovers racing on one stale row: one wins, the other gets 409", async () => {
  await store.insertKey("k1", requestHash("POST", "/api/charges", BODY), clock.now());
  clock.advance(LOCK_MS + 1);
  svc.setFaults({ delayMs: 30 });
  const results = await Promise.all([pay("k1"), pay("k1")]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(await store.listCharges()).toHaveLength(1);
});

test("14: unprotected mode ignores the key and double-charges", async () => {
  svc.setMode(false);
  const all = [await pay("k1"), await pay("k1"), await pay("k1")];
  expect(all.map((o) => o.status)).toEqual([201, 201, 201]);
  const charges = await store.listCharges();
  expect(charges).toHaveLength(3);
  expect(charges.every((c) => c.client_key === "k1" && c.idempotency_key === null)).toBe(true);
  expect(await store.listKeys()).toEqual([]);
});

test("15: keys expire after the TTL and the same key charges again", async () => {
  svc.setFaults({ keyTtlSeconds: 60 });
  await pay("k1");
  clock.advance(59_000);
  expect(await svc.expireKeys()).toBe(0);
  clock.advance(2_000);
  expect(await svc.expireKeys()).toBe(1);
  expect(events.at(-1)).toMatchObject({ type: "key_expired", key: "k1" });
  expect((await pay("k1")).status).toBe(201);
  // The old charge kept its idempotency_key, so the new charge must not collide with it.
  expect(await store.listCharges()).toHaveLength(2);
});

test("16: listKeys reports age and time to expiry from the clock", async () => {
  svc.setFaults({ keyTtlSeconds: 60 });
  await pay("k1");
  clock.advance(15_000);
  const [k] = await svc.listKeys();
  expect(k).toMatchObject({ key: "k1", ageMs: 15_000, expiresInMs: 45_000 });
});

test("reset clears both tables and faults, keeps mode and TTL", async () => {
  svc.setFaults({ dropResponse: true, delayMs: 10, keyTtlSeconds: 60 });
  svc.setMode(false);
  await pay("k1");
  await svc.reset();
  expect(await svc.listCharges()).toEqual([]);
  expect(svc.state()).toEqual({
    faults: { dropResponse: false, delayMs: 0, crashAfterCharge: false, keyTtlSeconds: 60 },
    protected: false,
  });
});

test("lost COMMIT ack: the charge committed but the store threw; the key completes with that charge", async () => {
  const real = store.createChargeAndComplete.bind(store);
  store.createChargeAndComplete = async (...args) => {
    await real(...args);
    throw new Error("connection reset after COMMIT");
  };
  const o = await pay("k1");
  expect(o).toMatchObject({ status: 201, createdCharge: false });
  expect(await store.listCharges()).toHaveLength(1);
  expect((await store.getKey("k1"))?.status).toBe("completed");
  expect((await pay("k1")).replayed).toBe(true);
});

test("a charge holding the key without a key row (unique violation) is recovered, not a 500 loop", async () => {
  await store.insertChargeOnly("k1", "k1", BODY, clock.now());
  const o = await pay("k1");
  expect(o.status).toBe(201);
  expect(await store.listCharges()).toHaveLength(1);
  expect((await pay("k1")).replayed).toBe(true);
});

test("the vanished-row fallback emits rejected", async () => {
  store.insertKey = async () => false;
  store.getKey = async () => null;
  const o = await pay("k1");
  expect(o.status).toBe(500);
  expect(types(`r${seq}`).at(-1)).toBe("rejected");
});
