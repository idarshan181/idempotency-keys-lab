import type { Clock } from "./clock.ts";
import type { EventSink, LabEventType } from "./events.ts";
import { requestHash } from "./hash.ts";
import type { Charge, KeyRow, KeyStore } from "./store.ts";
import { validateCharge } from "./validate.ts";

export type ChargeOutcome = {
  status: number;
  body: string; // serialised JSON, sent as is
  replayed: boolean; // true -> header Idempotent-Replayed: true
  createdCharge: boolean; // true -> the dropResponse fault applies
};

export type Faults = { dropResponse: boolean; delayMs: number; crashAfterCharge: boolean; keyTtlSeconds: number };
export type Config = { lockTimeoutMs: number; keyTtlSeconds: number };
export type KeyView = KeyRow & { ageMs: number; expiresInMs: number };

export type ChargeRequest = { requestId: string; key: string | undefined; method: string; path: string; body: unknown };

type Deps = {
  store: KeyStore;
  clock: Clock;
  events: EventSink;
  crash: () => never;
  sleep: (ms: number) => Promise<void>;
  config: Config;
};

/** Thrown by the test crash adapter; the real one exits the process. */
export class CrashSignal extends Error {}

const ERR_NO_KEY = "Idempotency-Key header required";
const ERR_REUSED = "Idempotency-Key reused with a different request body";
const ERR_IN_PROGRESS = "A request with this key is in progress";
const ERR_INTERNAL = "Internal error";

const json = (status: number, value: unknown): ChargeOutcome => ({
  status,
  body: JSON.stringify(value),
  replayed: false,
  createdCharge: false,
});

// The 201 body. Fixed field order; client_key is for the ledger only, not the API response.
export const serialiseCharge = (c: Charge): string =>
  JSON.stringify({
    id: c.id,
    amount: c.amount,
    currency: c.currency,
    customer: c.customer,
    idempotency_key: c.idempotency_key,
    created_at: c.created_at.toISOString(),
  });

export class ChargeService {
  #d: Deps;
  #faults: Faults;
  #protected = true;

  constructor(deps: Deps) {
    this.#d = deps;
    this.#faults = this.#defaultFaults(deps.config.keyTtlSeconds);
  }

  async charge(req: ChargeRequest): Promise<ChargeOutcome> {
    const { key } = req;
    this.#emit("request_received", req, { protected: this.#protected });

    if (!this.#protected) return this.#unprotected(req);

    if (!key) return this.#reject(req, 400, ERR_NO_KEY);

    const hash = requestHash(req.method, req.path, req.body);
    // Two tries: the row can vanish between our failed insert and our read
    // (it expired, or its owner hit a DB error and deleted it). Then we can own it.
    for (let attempt = 0; attempt < 2; attempt++) {
      // The unique constraint decides who owns the key. Never SELECT first:
      // two requests could both see "no row" and both charge.
      if (await this.#d.store.insertKey(key, hash, this.#d.clock.now())) {
        this.#emit("key_inserted", req, { delayMs: this.#faults.delayMs });
        return this.#own(req, key);
      }
      const row = await this.#d.store.getKey(key);
      if (!row) continue;
      this.#emit("key_conflict", req, { status: row.status });

      if (row.request_hash !== hash) return this.#reject(req, 422, ERR_REUSED);

      if (row.status === "completed") {
        this.#emit("replayed", req, { status: row.response_code });
        return { status: row.response_code!, body: row.response_body!, replayed: true, createdCharge: false };
      }

      const lockAge = this.#d.clock.now().getTime() - row.locked_at.getTime();
      if (lockAge < this.#d.config.lockTimeoutMs) return this.#reject(req, 409, ERR_IN_PROGRESS);

      // The owner has held the lock too long: assume it crashed. Compare-and-set on
      // locked_at, so of two requests taking over at once only one wins.
      if (!(await this.#d.store.takeOver(key, row.locked_at, this.#d.clock.now()))) {
        return this.#reject(req, 409, ERR_IN_PROGRESS);
      }
      this.#emit("takeover", req, { lockAgeMs: lockAge });

      // The dead owner may have charged before it died. Charging again here is
      // exactly the double charge this whole design exists to prevent.
      return (await this.#completeWithExistingCharge(req, key)) ?? this.#own(req, key);
    }
    console.error(`key ${key}: row vanished twice between insert and read`);
    return this.#reject(req, 500, ERR_INTERNAL);
  }

  // If a charge already carries this key, store it as the key's final response.
  async #completeWithExistingCharge(req: ChargeRequest, key: string): Promise<ChargeOutcome | null> {
    const existing = await this.#d.store.findChargeByKey(key);
    if (!existing) return null;
    const body = serialiseCharge(existing);
    await this.#d.store.completeKey(key, 201, body);
    this.#emit("response_stored", req, { status: 201, recovered: true });
    return { status: 201, body, replayed: false, createdCharge: false };
  }

  // We hold the key. Run the charge and store whatever final answer it produces.
  async #own(req: ChargeRequest, key: string): Promise<ChargeOutcome> {
    const { store, clock } = this.#d;
    if (this.#faults.delayMs > 0) await this.#d.sleep(this.#faults.delayMs);

    try {
      const v = validateCharge(req.body);
      if (!v.ok) {
        // Non-retryable: store it, so every retry of this bad request gets the same 400.
        const out = json(400, { error: v.error });
        await store.completeKey(key, out.status, out.body);
        this.#emit("rejected", req, { status: 400, error: v.error, stored: true });
        return out;
      }
      if (this.#faults.crashAfterCharge) {
        // Models a charge sent to an outside processor: it cannot share our DB transaction.
        const charge = await store.insertChargeOnly(key, key, v.value, clock.now());
        this.#emit("charge_created", req, { chargeId: charge.id, amount: charge.amount });
        this.#d.crash();
      }
      const { charge, body } = await store.createChargeAndComplete(key, key, v.value, clock.now(), serialiseCharge);
      this.#emit("charge_created", req, { chargeId: charge.id, amount: charge.amount });
      this.#emit("response_stored", req, { status: 201 });
      return { status: 201, body, replayed: false, createdCharge: true };
    } catch (err) {
      if (err instanceof CrashSignal) throw err;
      console.error("charge failed", err);
      // The error alone can't tell us whether the charge happened: the COMMIT may have
      // succeeded with its ack lost, or another owner's charge may hold the key (unique
      // violation). Look before freeing the key, or every retry would hit that charge.
      const recovered = await this.#completeWithExistingCharge(req, key).catch(() => null);
      if (recovered) return recovered;
      // Nothing was charged (DB trouble): free the key so a retry starts clean.
      await store.deleteKey(key).catch(() => {});
      return this.#reject(req, 500, ERR_INTERNAL);
    }
  }

  async #unprotected(req: ChargeRequest): Promise<ChargeOutcome> {
    if (this.#faults.delayMs > 0) await this.#d.sleep(this.#faults.delayMs);
    const v = validateCharge(req.body);
    if (!v.ok) return this.#reject(req, 400, v.error);
    const charge = await this.#d.store.insertUnprotectedCharge(req.key ?? null, v.value, this.#d.clock.now());
    this.#emit("charge_created", req, { chargeId: charge.id, amount: charge.amount });
    return { status: 201, body: serialiseCharge(charge), replayed: false, createdCharge: true };
  }

  listCharges() {
    return this.#d.store.listCharges();
  }

  async listKeys(): Promise<KeyView[]> {
    const now = this.#d.clock.now().getTime();
    const ttlMs = this.#faults.keyTtlSeconds * 1000;
    return (await this.#d.store.listKeys()).map((r) => ({
      ...r,
      ageMs: now - r.created_at.getTime(),
      expiresInMs: r.created_at.getTime() + ttlMs - now,
    }));
  }

  setFaults(patch: Partial<Faults>): Faults {
    this.#faults = { ...this.#faults, ...patch };
    return { ...this.#faults };
  }

  setMode(protectedMode: boolean) {
    this.#protected = protectedMode;
    return { protected: this.#protected };
  }

  state() {
    return { faults: { ...this.#faults }, protected: this.#protected };
  }

  async reset() {
    await this.#d.store.truncate();
    this.#faults = this.#defaultFaults(this.#faults.keyTtlSeconds);
  }

  async expireKeys(): Promise<number> {
    const cutoff = new Date(this.#d.clock.now().getTime() - this.#faults.keyTtlSeconds * 1000);
    const gone = await this.#d.store.deleteKeysOlderThan(cutoff);
    for (const key of gone) this.#emit("key_expired", { requestId: null, key });
    return gone.length;
  }

  #reject(req: ChargeRequest, status: number, error: string): ChargeOutcome {
    this.#emit("rejected", req, { status, error });
    return json(status, { error });
  }

  #emit(type: LabEventType, req: { requestId: string | null; key?: string }, detail: Record<string, unknown> = {}) {
    this.#d.events.emit({
      type,
      requestId: req.requestId,
      key: req.key ?? null,
      at: this.#d.clock.now().toISOString(),
      detail,
    });
  }

  #defaultFaults(keyTtlSeconds: number): Faults {
    return { dropResponse: false, delayMs: 0, crashAfterCharge: false, keyTtlSeconds };
  }
}
