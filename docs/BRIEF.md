# 13 — Idempotency keys: one charge, no matter how many retries

**Language:** TypeScript (Node 22, Fastify). **Infra:** PostgreSQL 16 in Docker. **Detail source:** the public Stripe API idempotency docs (behaviour only) and Brandur Leach's "Implementing Stripe-like Idempotency Keys in Postgres". No reference repo.

## What you will understand when done

- Why "retry on timeout" double-charges without a key: the first request may have succeeded and only the response was lost.
- How a unique constraint plus a stored response makes a POST safe to retry.
- What to do when two identical requests arrive at the same time (one wins, the other waits or gets 409).
- Why the key must be bound to the request body: same key with a different body is a client bug and must be rejected.
- Why keys expire (24 h) and what that means for very late retries.

## Data model

```sql
CREATE TABLE idempotency_keys (
  key            TEXT PRIMARY KEY,
  request_hash   TEXT NOT NULL,          -- sha256 of method + path + canonical JSON body
  status         TEXT NOT NULL,          -- 'in_progress' | 'completed'
  response_code  INT,
  response_body  JSONB,
  locked_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE charges (
  id         BIGSERIAL PRIMARY KEY,
  amount     INT NOT NULL,              -- minor units (paise/cents)
  currency   TEXT NOT NULL,
  customer   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## Request flow for `POST /api/charges` with header `Idempotency-Key`

1. Missing key → 400 `{error:"Idempotency-Key header required"}` (in "protected" mode only; see the toggle below).
2. `INSERT INTO idempotency_keys (key, request_hash, status) VALUES ($1,$2,'in_progress') ON CONFLICT DO NOTHING RETURNING key`.
3. **Inserted** → you own it. In one transaction: create the charge, then `UPDATE idempotency_keys SET status='completed', response_code=201, response_body=$charge`. Return 201.
4. **Conflict** → `SELECT` the row:
   - `request_hash` differs → 422 `{error:"Idempotency-Key reused with a different request body"}`.
   - `completed` → replay the stored response exactly, plus header `Idempotent-Replayed: true`.
   - `in_progress` and `locked_at` < 30 s ago → 409 `{error:"A request with this key is in progress"}` (client should retry later).
   - `in_progress` and older than 30 s → the owner crashed: take over with `UPDATE … SET locked_at=now() WHERE key=$1 AND locked_at=$old` (compare-and-set) and run step 3.
5. If the charge step throws a non-retryable error (validation), store that 4xx as the final response so retries get the same answer. On a retryable error (DB down), delete the key row so the client can retry cleanly.
6. A cleanup job deletes rows older than 24 h (run every minute in the demo, with the TTL configurable down to 60 s so you can watch expiry).

## Fault injection (the learning part)

`POST /api/faults` `{dropResponse: bool, delayMs: number, crashAfterCharge: bool}`:
- `dropResponse`: the charge commits, then the server destroys the socket, so the client sees a network error — the classic "did it go through?" case.
- `delayMs`: hold the request before committing, so a concurrent retry hits `in_progress`.
- `crashAfterCharge`: commit the charge but exit before writing the response (process restarts under the dev runner); the next retry after 30 s exercises the takeover path.

Toggle `POST /api/mode {protected: bool}`: unprotected mode ignores the header, so you can compare.

## Backend contract

| Method | Path | Body / result |
|---|---|---|
| POST | `/api/charges` | header `Idempotency-Key`; `{amount, currency, customer}` → 201 charge / replay / 409 / 422 |
| GET | `/api/charges` | all charges, newest first |
| GET | `/api/keys` | all key rows with status and age |
| POST | `/api/faults` · `/api/mode` | as above |
| POST | `/api/reset` | truncate both tables, clear faults |
| GET | `/api/events` | SSE: `request_received`, `key_inserted`, `key_conflict`, `charge_created`, `response_stored`, `replayed`, `rejected`, `key_expired` |

## Screen

1. **Client panel** (left): amount (default 49900), customer (default "cus_demo"), key field with "New key" (UUID v4) and a lock to reuse the same key; "Pay" button; "Retry ×3 on error" checkbox (exponential backoff 200/400/800 ms); "Send 5 at once" button (parallel, same key).
2. **Timeline** (centre): one lane per request; each step from the flow above appears as a labelled chip (Received → Key inserted → Charge created → Response stored, or Conflict → Replayed / 409 / 422). Dropped responses show a broken line.
3. **Ledger** (right): the `charges` table — the number that matters. Above it, big text: "Charges: N · Unique keys: K". In unprotected mode a double-charge row turns red.
4. **Keys table** (bottom): key, status, request hash (short), age, expires in.
5. **Fault switches** (top bar): Drop response · Delay 2 s · Crash after charge · Protected mode · Key TTL.

## Walkthrough: check you understand it

1. Unprotected + Drop response + Retry ×3 → predict the charge count first. Result: 2 or more charges.
2. Protected, same settings → exactly 1 charge; later attempts show `Idempotent-Replayed: true`.
3. "Send 5 at once" with Delay 2 s → 1 charge, the others get 409 (or replay after it completes).
4. Reuse the key, change the amount → 422.
5. Crash after charge → retry immediately gets 409; retry after 30 s takes over and returns the stored or completed response. Check that the ledger still shows 1 charge (think about why the takeover must check whether the charge already exists — add a `charges.idempotency_key` unique column if your design needs it, and explain the choice in the README).
6. Set TTL 60 s, wait, retry the same key → it is a new request now. Note why real APIs use 24 h.

## Acceptance checks

- [ ] Integration tests against real Postgres (Testcontainers or the compose DB): replay returns byte-identical body and status; different body → 422; 20 concurrent requests with one key → exactly 1 charge row.
- [ ] Crash-takeover test produces exactly 1 charge.
- [ ] Unprotected-mode test proves the double charge happens (so the protection is shown to matter).
- [ ] Walkthrough steps 1–6 each behave as described.

## Pitfalls to look for

- Check-then-insert (`SELECT` then `INSERT`) instead of relying on the unique constraint: two requests both see "no row".
- Storing the response outside the charge transaction: a crash between them leaves a charge with no stored response.
- Hashing JSON without canonicalising key order, so the same body hashes differently.
