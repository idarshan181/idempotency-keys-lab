import pg from "pg";
import type { Charge, KeyRow, KeyStore } from "./store.ts";
import type { ChargeInput } from "./validate.ts";

// BIGSERIAL ids arrive as strings by default; numbers are safe at demo scale.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key            TEXT PRIMARY KEY,
  request_hash   TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('in_progress', 'completed')),
  response_code  INT,
  response_body  TEXT,          -- exact bytes; JSONB would re-order keys and break byte-identical replays
  locked_at      TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS charges (
  id              BIGSERIAL PRIMARY KEY,
  amount          INT NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL,
  customer        TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,  -- last line of defence: one charge per live key
  client_key      TEXT,         -- header as sent, any mode; shows double charges
  created_at      TIMESTAMPTZ NOT NULL
);`;

const CHARGE_COLS = "id, amount, currency, customer, idempotency_key, client_key, created_at";

export class PgStore implements KeyStore {
  #pool: pg.Pool;
  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async migrate() {
    await this.#pool.query(SCHEMA);
  }

  async insertKey(key: string, hash: string, now: Date) {
    // The primary key is the lock. ON CONFLICT DO NOTHING: exactly one concurrent caller gets a row back.
    const r = await this.#pool.query(
      `INSERT INTO idempotency_keys (key, request_hash, status, locked_at, created_at)
       VALUES ($1, $2, 'in_progress', $3, $3) ON CONFLICT DO NOTHING RETURNING key`,
      [key, hash, now],
    );
    return r.rowCount === 1;
  }

  async getKey(key: string) {
    const r = await this.#pool.query<KeyRow>("SELECT * FROM idempotency_keys WHERE key = $1", [key]);
    return r.rows[0] ?? null;
  }

  async takeOver(key: string, oldLockedAt: Date, now: Date) {
    // Compare-and-set: only succeeds if nobody moved locked_at since we read it.
    const r = await this.#pool.query(
      `UPDATE idempotency_keys SET locked_at = $3
       WHERE key = $1 AND locked_at = $2 AND status = 'in_progress'`,
      [key, oldLockedAt, now],
    );
    return r.rowCount === 1;
  }

  async completeKey(key: string, code: number, body: string) {
    await this.#pool.query(
      `UPDATE idempotency_keys SET status = 'completed', response_code = $2, response_body = $3 WHERE key = $1`,
      [key, code, body],
    );
  }

  async deleteKey(key: string) {
    await this.#pool.query("DELETE FROM idempotency_keys WHERE key = $1", [key]);
  }

  async createChargeAndComplete(
    key: string,
    clientKey: string,
    input: ChargeInput,
    now: Date,
    serialise: (c: Charge) => string,
  ) {
    // Charge and stored response commit together or not at all.
    return this.#tx(async (c) => {
      const charge = await this.#insertCharge(c, key, clientKey, input, now);
      const body = serialise(charge);
      await c.query(
        `UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = $2 WHERE key = $1`,
        [key, body],
      );
      return { charge, body };
    });
  }

  insertChargeOnly(key: string, clientKey: string, input: ChargeInput, now: Date) {
    return this.#insertCharge(this.#pool, key, clientKey, input, now);
  }

  insertUnprotectedCharge(clientKey: string | null, input: ChargeInput, now: Date) {
    return this.#insertCharge(this.#pool, null, clientKey, input, now);
  }

  async findChargeByKey(key: string) {
    const r = await this.#pool.query<Charge>(`SELECT ${CHARGE_COLS} FROM charges WHERE idempotency_key = $1`, [key]);
    return r.rows[0] ?? null;
  }

  async listCharges() {
    return (await this.#pool.query<Charge>(`SELECT ${CHARGE_COLS} FROM charges ORDER BY id DESC`)).rows;
  }

  async listKeys() {
    return (await this.#pool.query<KeyRow>("SELECT * FROM idempotency_keys ORDER BY created_at DESC, key")).rows;
  }

  deleteKeysOlderThan(cutoff: Date) {
    return this.#tx(async (c) => {
      const r = await c.query<{ key: string }>("DELETE FROM idempotency_keys WHERE created_at < $1 RETURNING key", [
        cutoff,
      ]);
      const keys = r.rows.map((x) => x.key);
      // Unlink the old charges so the expired key can be used again (PLAN decision 9).
      if (keys.length) await c.query("UPDATE charges SET idempotency_key = NULL WHERE idempotency_key = ANY($1)", [keys]);
      return keys;
    });
  }

  async truncate() {
    await this.#pool.query("TRUNCATE charges, idempotency_keys RESTART IDENTITY");
  }

  async #insertCharge(
    q: pg.Pool | pg.PoolClient,
    key: string | null,
    clientKey: string | null,
    input: ChargeInput,
    now: Date,
  ) {
    const r = await q.query<Charge>(
      `INSERT INTO charges (amount, currency, customer, idempotency_key, client_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${CHARGE_COLS}`,
      [input.amount, input.currency, input.customer, key, clientKey, now],
    );
    return r.rows[0];
  }

  async #tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.#pool.connect();
    try {
      await c.query("BEGIN");
      const result = await fn(c);
      await c.query("COMMIT");
      return result;
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
}
