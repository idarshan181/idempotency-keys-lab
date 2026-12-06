import type { Charge, KeyRow, KeyStore } from "./store.ts";
import type { ChargeInput } from "./validate.ts";

// In-memory KeyStore for fast tests. Each method finishes its work before its first
// (implicit) await, so it is atomic the way one SQL statement is.
export class MemStore implements KeyStore {
  #keys = new Map<string, KeyRow>();
  #charges: Charge[] = [];
  #nextId = 1;
  #fail = false;

  /** The next charge write throws, like a lost DB connection. */
  failNext() {
    this.#fail = true;
  }

  async insertKey(key: string, hash: string, now: Date) {
    if (this.#keys.has(key)) return false;
    this.#keys.set(key, {
      key,
      request_hash: hash,
      status: "in_progress",
      response_code: null,
      response_body: null,
      locked_at: now,
      created_at: now,
    });
    return true;
  }

  async getKey(key: string) {
    const row = this.#keys.get(key);
    return row ? { ...row } : null;
  }

  async takeOver(key: string, oldLockedAt: Date, now: Date) {
    const row = this.#keys.get(key);
    if (!row || row.status !== "in_progress" || row.locked_at.getTime() !== oldLockedAt.getTime()) return false;
    row.locked_at = now;
    return true;
  }

  async completeKey(key: string, code: number, body: string) {
    const row = this.#keys.get(key);
    if (row) Object.assign(row, { status: "completed", response_code: code, response_body: body });
  }

  async deleteKey(key: string) {
    this.#keys.delete(key);
  }

  async createChargeAndComplete(
    key: string,
    clientKey: string,
    input: ChargeInput,
    now: Date,
    serialise: (c: Charge) => string,
  ) {
    const charge = this.#insert(key, clientKey, input, now);
    const body = serialise(charge);
    await this.completeKey(key, 201, body);
    return { charge, body };
  }

  async insertChargeOnly(key: string, clientKey: string, input: ChargeInput, now: Date) {
    return this.#insert(key, clientKey, input, now);
  }

  async insertUnprotectedCharge(clientKey: string | null, input: ChargeInput, now: Date) {
    return this.#insert(null, clientKey, input, now);
  }

  async findChargeByKey(key: string) {
    return this.#charges.find((c) => c.idempotency_key === key) ?? null;
  }

  async listCharges() {
    return [...this.#charges].reverse();
  }

  async listKeys() {
    return [...this.#keys.values()].reverse().map((r) => ({ ...r }));
  }

  async deleteKeysOlderThan(cutoff: Date) {
    const gone = [...this.#keys.values()].filter((r) => r.created_at < cutoff).map((r) => r.key);
    for (const key of gone) this.#keys.delete(key);
    for (const c of this.#charges) if (c.idempotency_key && gone.includes(c.idempotency_key)) c.idempotency_key = null;
    return gone;
  }

  async truncate() {
    this.#keys.clear();
    this.#charges = [];
    this.#nextId = 1;
  }

  #insert(key: string | null, clientKey: string | null, input: ChargeInput, now: Date): Charge {
    if (this.#fail) {
      this.#fail = false;
      throw new Error("connection lost");
    }
    // Mirrors the UNIQUE constraint on charges.idempotency_key.
    if (key !== null && this.#charges.some((c) => c.idempotency_key === key)) {
      throw new Error(`duplicate key value violates unique constraint (idempotency_key=${key})`);
    }
    const charge: Charge = { id: this.#nextId++, ...input, idempotency_key: key, client_key: clientKey, created_at: now };
    this.#charges.push(charge);
    return charge;
  }
}
