import type { ChargeInput } from "./validate.ts";

export type KeyRow = {
  key: string;
  request_hash: string;
  status: "in_progress" | "completed";
  response_code: number | null;
  response_body: string | null; // exact bytes of the first response (TEXT, not JSONB)
  locked_at: Date;
  created_at: Date;
};

export type Charge = {
  id: number;
  amount: number;
  currency: string;
  customer: string;
  idempotency_key: string | null; // set only in protected mode; UNIQUE
  client_key: string | null; // the header as sent, any mode; for spotting double charges
  created_at: Date;
};

// Every method is one atomic step: one SQL statement or one transaction in Postgres.
export interface KeyStore {
  /** INSERT ... ON CONFLICT DO NOTHING. true = this caller owns the key. */
  insertKey(key: string, hash: string, now: Date): Promise<boolean>;
  getKey(key: string): Promise<KeyRow | null>;
  /** Compare-and-set on locked_at. true = this caller won the stale key. */
  takeOver(key: string, oldLockedAt: Date, now: Date): Promise<boolean>;
  completeKey(key: string, code: number, body: string): Promise<void>;
  deleteKey(key: string): Promise<void>;
  /** One transaction: insert the charge, serialise it, complete the key with that body. */
  createChargeAndComplete(
    key: string,
    clientKey: string,
    input: ChargeInput,
    now: Date,
    serialise: (c: Charge) => string,
  ): Promise<{ charge: Charge; body: string }>;
  /** Charge only, key left in_progress. Used by the crash fault to model an outside side effect. */
  insertChargeOnly(key: string, clientKey: string, input: ChargeInput, now: Date): Promise<Charge>;
  insertUnprotectedCharge(clientKey: string | null, input: ChargeInput, now: Date): Promise<Charge>;
  findChargeByKey(key: string): Promise<Charge | null>;
  listCharges(): Promise<Charge[]>; // newest first
  listKeys(): Promise<KeyRow[]>; // newest first
  /** Delete expired keys and unlink them from their charges, so the key can be used again. */
  deleteKeysOlderThan(cutoff: Date): Promise<string[]>;
  truncate(): Promise<void>;
}
