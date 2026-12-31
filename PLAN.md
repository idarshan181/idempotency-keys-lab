# Plan: Idempotency keys lab

Brief: `docs/BRIEF.md` (copied from `documentation/briefs/13-idempotency-keys.md` by `new-project.sh`).

Language: **TypeScript**, as the brief says. No reference repo exists for this brief. Claude writes all code; Darshan does the walkthrough at the end, then we write the learning doc together.

## Core rule in my own words

(Darshan writes this after reading the brief: why a retry can double-charge, why the unique constraint and not a SELECT decides who owns a key, why the key is bound to the body, and why keys expire.)

## Environment (overrides the brief)

| Thing | Brief says | This repo |
|---|---|---|
| Stack | Node 22, Fastify | Node 24, Fastify 5, `pg` 8, `@fastify/static`. TypeScript runs natively in Node 24 (type stripping): no build step, no `tsx`. `tsc --noEmit` only typechecks. |
| Tests | Testcontainers or compose DB | Vitest. Unit and API tests on the in-memory store; integration tests start Postgres 18 with `@testcontainers/postgresql`. |
| Shell and tasks | PowerShell | WSL, `make up / test / test-int / typecheck / dev / logs / down` |
| API and viz | not fixed | `localhost:8013`; Fastify serves `viz/` on the same port |
| Postgres | 16 | 18 (`postgres:18-alpine`) on host port 5513, `app` / `app` from `.env` |
| Dev runner restart after crash | "process restarts under the dev runner" | the `app` container has `restart: unless-stopped`, so `process.exit(1)` brings it back in about a second |

**One command runs everything.** `make up` (`docker compose up -d --build --wait`) starts `postgres` and `app`. The `app` service:
- builds from `server/Dockerfile` (`node:24-alpine`, `npm ci --omit=dev`, `node src/main.ts`). The build context is the repo root, so `viz/` is copied to `/srv/viz`.
- listens on `0.0.0.0:8013`, publishes `127.0.0.1:8013:8013`, and gets `DATABASE_URL`, `VIZ_DIR=/srv/viz`, `LOCK_TIMEOUT_MS`, `KEY_TTL_SECONDS` and `CLEANUP_INTERVAL_MS` from compose.
- bind-mounts `./viz` over `/srv/viz`, so page edits show without a rebuild.
- waits for the Postgres health check, has its own health check (busybox `wget` on `GET /api/charges`), and restarts after a crash.

`make dev` stops the `app` container and runs `node --watch src/main.ts` on the host against the compose Postgres on 5513. The crash fault needs `make up`, because `node --watch` does not restart a process that exits.

TypeScript settings for native type stripping: `"module": "nodenext"`, `"allowImportingTsExtensions": true`, `"erasableSyntaxOnly": true`, `"verbatimModuleSyntax": true`, `"noEmit": true`, `"strict": true`. Imports use `.ts` extensions. No enums, no parameter properties, no namespaces.

## Design

One deep module, `ChargeService`, holds every rule in the brief's request flow. It talks to the database only through the `KeyStore` seam. Routes translate HTTP to one call and the result back to HTTP. Pure helpers (`canonicalJson`, `requestHash`, `validateCharge`) have no I/O.

### Decisions made while planning

1. **`charges.idempotency_key TEXT UNIQUE`.** The normal path writes the charge and completes the key in one transaction, so the two can never disagree. The crash fault deliberately breaks that (see below), the way a real charge sent to an outside payment processor cannot share our DB transaction. On takeover the service first looks for a charge with this key. If one exists, it completes the key with that charge instead of charging again. The unique column is also a last line of defence: a second insert with the same key fails at the database.
2. **`charges.client_key TEXT`** (not unique) records the header as sent, in both modes. The ledger uses it to show double charges in unprotected mode, where `idempotency_key` stays null.
3. **`response_body TEXT`, not `JSONB`.** JSONB re-orders object keys and drops whitespace, so replaying it would not be byte-identical to the first response. The service serialises the response once, stores that string, and sends the same string on the first response and on every replay.
4. **All timestamps come from the app's `Clock`**, passed into SQL as parameters (`locked_at = $now`), never `now()` in SQL. One clock for lock age and TTL, and tests can move time.
5. **`dropResponse` drops only responses that created a charge**, never replays or errors. It stays on until switched off. With it on, unprotected mode with "Retry ×3" makes 4 charges, and protected mode makes 1 charge and then replays on the next attempt.
6. **Validation runs inside the owner path**, after the key row is inserted (brief step 5). A body that fails validation gets 400, stored as the key's final response. A body that is not valid JSON at all is rejected by Fastify before the flow and is not stored.
7. **Faults, mode and TTL live in memory.** A crash restarts the process, which resets them to defaults: protected mode, no faults, `KEY_TTL_SECONDS`. That makes the crash fault one-shot by nature. The page re-reads state after a reconnect.
9. **Expiry unlinks the charge.** Found while writing test 15: after a key expires, reusing it would hit the `charges.idempotency_key` UNIQUE constraint on the old charge. `deleteKeysOlderThan` therefore deletes the key rows and sets `idempotency_key = NULL` on their charges in one transaction. The old charge keeps `client_key`, so the ledger still shows it.
8. **Request correlation.** The page sends `X-Request-Id` (a UUID per attempt). Fastify uses it as `request.id` (`requestIdHeader: 'x-request-id'`), and every SSE event carries it, so the timeline can put each event in the right lane.

### `ChargeService` (`src/service.ts`)

```ts
type ChargeOutcome = {
  status: number;               // 201 | 400 | 409 | 422 | 500
  body: string;                 // serialised JSON, sent as is
  replayed: boolean;            // true -> header Idempotent-Replayed: true
  createdCharge: boolean;       // true -> dropResponse applies
};

class ChargeService {
  constructor(deps: { store: KeyStore; clock: Clock; events: EventSink; crash: () => never; sleep: (ms: number) => Promise<void>; config: Config })
  charge(req: { requestId: string; key: string | undefined; method: string; path: string; body: unknown }): Promise<ChargeOutcome>
  listCharges(): Promise<Charge[]>                 // newest first
  listKeys(): Promise<KeyView[]>                    // adds ageMs and expiresInMs from clock + ttl
  setFaults(patch: Partial<Faults>): Faults         // { dropResponse, delayMs, crashAfterCharge, keyTtlSeconds }
  setMode(protectedMode: boolean): Mode
  state(): { faults: Faults; protected: boolean }
  reset(): Promise<void>                            // truncate both tables, clear faults (mode and TTL unchanged)
  expireKeys(): Promise<number>                     // delete rows older than TTL, one key_expired event each
}
```

`charge` flow in protected mode (brief steps 1–5):
1. No key: 400 `{"error":"Idempotency-Key header required"}`. Event `rejected`.
2. `hash = requestHash(method, path, body)`. `store.insertKey(key, hash, now)`. Event `request_received` first, then `key_inserted` or `key_conflict`.
3. Inserted: run the owner path.
   - `delayMs > 0`: sleep before anything else, so a concurrent request sees `in_progress`.
   - `validateCharge(body)` fails: `store.completeKey(key, 400, body)`. Event `rejected`. Return 400.
   - `crashAfterCharge`: `store.insertChargeOnly(...)` commits the charge alone, event `charge_created`, then `crash()`.
   - Otherwise `store.createChargeAndComplete(key, clientKey, input, now, serialise)` in one transaction. Events `charge_created`, `response_stored`. Return 201 with `createdCharge: true`.
   - A store error (anything not a validation failure): first `findChargeByKey(key)`, because the commit may have succeeded with its answer lost. A charge exists: store it as the key's response and return it with 201. None: `store.deleteKey(key)` so a retry starts clean, and return 500 `{"error":"Internal error"}`, logged.
4. Conflict, read the row:
   - `request_hash` differs: 422 `{"error":"Idempotency-Key reused with a different request body"}`. Event `rejected`.
   - `completed`: return the stored code and body, `replayed: true`. Event `replayed`.
   - `in_progress`, `now - locked_at < LOCK_TIMEOUT_MS`: 409 `{"error":"A request with this key is in progress"}`. Event `rejected`.
   - `in_progress` and stale: `store.takeOver(key, oldLockedAt, now)` (compare-and-set). Lost: 409. Won: if `store.findChargeByKey(key)` returns a charge, `store.completeKey(key, 201, serialise(charge))` and return it (event `response_stored`); otherwise run the owner path from step 3.
5. The row vanished between insert and select (expired or deleted by a failed owner): retry the flow once from step 2.

Unprotected mode ignores `Idempotency-Key` for protection. It validates, inserts the charge with `client_key` set and `idempotency_key` null, and returns 201. Events `request_received`, `charge_created`.

Charge JSON (the 201 body): `{"id":1,"amount":49900,"currency":"inr","customer":"cus_demo","idempotency_key":"...","created_at":"..."}`. `id` is a JSON number (`pg` int8 parser set to `Number`; fine at demo scale). `validateCharge`: `amount` is an integer from 1 to 100,000,000; `currency` is 3 letters (stored lowercase); `customer` is a string of 1–64 characters. Unknown extra fields are ignored but still hashed.

Hidden inside `ChargeService`: the decision table, the lock timeout, the takeover recovery check, serialisation, event emission, the single retry when the row vanished.

### `canonicalJson` and `requestHash` (`src/hash.ts`)

`canonicalJson(value)` serialises with object keys sorted at every depth, arrays kept in order, no whitespace. `requestHash` is `sha256(method + " " + path + "\n" + canonicalJson(body))` as hex. The same body with keys in a different order gives the same hash.

### Seams

| Seam | Real adapter | Fake adapter (tests) | What varies |
|---|---|---|---|
| `KeyStore`: `insertKey(key, hash, now) -> boolean`, `getKey(key)`, `takeOver(key, oldLockedAt, now) -> boolean`, `completeKey(key, code, body)`, `deleteKey(key)`, `createChargeAndComplete(key, clientKey, input, now, serialise) -> {charge, body}`, `insertChargeOnly(key, clientKey, input, now) -> Charge`, `insertUnprotectedCharge(clientKey, input, now) -> Charge`, `findChargeByKey(key)`, `listCharges()`, `listKeys()`, `deleteKeysOlderThan(cutoff) -> string[]`, `truncate()` | `PgStore` (`pg.Pool`) | `MemStore` (two `Map`s; each method does its work with no `await` in the middle, so it is atomic the way one SQL statement is; optional `failNext()` to simulate a DB error) | where keys and charges live |
| `Clock`: `now(): Date` | `systemClock` | `FakeClock` with `advance(ms)` | lock age, TTL |
| `EventSink`: `emit(event)` | `EventBus` (Node `EventEmitter`) feeding SSE | array recorder | who sees events |
| `crash` | logs, then `process.exit(1)` | throws `CrashSignal` | process death |

`PgStore` details:
- Schema at startup, idempotent: the brief's `idempotency_keys` table with `response_body TEXT`, and `charges` with `idempotency_key TEXT UNIQUE`, `client_key TEXT`, and `CHECK (amount > 0)`.
- `insertKey`: `INSERT INTO idempotency_keys (key, request_hash, status, locked_at, created_at) VALUES ($1,$2,'in_progress',$3,$3) ON CONFLICT DO NOTHING RETURNING key`. Never SELECT first.
- `takeOver`: `UPDATE idempotency_keys SET locked_at=$3 WHERE key=$1 AND locked_at=$2 AND status='in_progress'`, won when `rowCount = 1`.
- `createChargeAndComplete`: `BEGIN`, insert the charge `RETURNING *`, serialise it, `UPDATE idempotency_keys SET status='completed', response_code=201, response_body=$body`, `COMMIT`. Roll back on any error.
- `deleteKeysOlderThan(cutoff)`: in one transaction, `DELETE ... WHERE created_at < $1 RETURNING key`, then `UPDATE charges SET idempotency_key = NULL WHERE idempotency_key = ANY($keys)` (decision 9).

### Events (SSE `GET /api/events`)

Each event is one `data:` line of JSON: `{"type","requestId","key","at","detail"}`. Types are the brief's eight: `request_received`, `key_inserted`, `key_conflict`, `charge_created`, `response_stored`, `replayed`, `rejected` (detail carries the status and error), `key_expired`. `takeover` is added for the stale-lock path, so the walkthrough step 5 shows in the timeline. A `: ping` comment every 15 s keeps the stream open.

### HTTP

The brief's contract, with these choices:
- Error body is `{"error": "..."}`, as the brief writes it.
- `POST /api/charges` sends `outcome.body` with `content-type: application/json; charset=utf-8`. Replays add `Idempotent-Replayed: true`. When `dropResponse` is on and `createdCharge` is true: `reply.hijack()`, then destroy the socket. The client sees a network error.
- `GET /api/state` returns `{faults, protected}` so the page can draw the switches after a reload or a crash. This is the only route the brief does not list.
- `POST /api/faults` takes a partial `{dropResponse?, delayMs?, crashAfterCharge?, keyTtlSeconds?}` and returns the full faults. `delayMs` 0–10,000; `keyTtlSeconds` 60–86,400. Out of range or wrong type is 400.
- `POST /api/mode` `{protected: boolean}` returns `{protected}`.
- `POST /api/reset` returns 204.
- A background timer calls `expireKeys()` every `CLEANUP_INTERVAL_MS` (default 10,000, shorter than the brief's minute so expiry is easy to watch).

### Layout

```
server/
  package.json      type: module; scripts: dev, start, test, test:int, typecheck
  tsconfig.json
  Dockerfile
  vitest.config.ts  unit + api by default; integration only with test:int
  src/
    main.ts         config from env, Pool, PgStore, ChargeService, cleanup timer, listen on 0.0.0.0:8013
    app.ts          buildApp(service, bus, vizDir): Fastify instance, routes, SSE, static viz
    service.ts      ChargeService, outcomes, Faults, Config
    hash.ts         canonicalJson, requestHash
    validate.ts     validateCharge
    store.ts        KeyStore type, KeyRow, Charge
    pgStore.ts      PgStore, schema SQL
    memStore.ts     MemStore
    clock.ts        Clock, systemClock, FakeClock
    events.ts       Event type, EventBus
  test/
    hash.test.ts
    validate.test.ts
    service.test.ts      ChargeService on MemStore + FakeClock
    api.test.ts          app.inject() on MemStore
    integration.test.ts  Postgres 18 via testcontainers
viz/                index.html, app.js, style.css
```

## Test cases

Pure (`hash.test.ts`, `validate.test.ts`):
1. `canonicalJson({b:1,a:{d:2,c:3}})` is `{"a":{"c":3,"d":2},"b":1}`; arrays keep order.
2. Same body with a different key order gives the same `requestHash`; a different amount, path or method gives a different one.
3. `validateCharge` accepts the default body; rejects amount 0, -1, 1.5, "100", 100,000,001; currency "rupee" or 12; customer "" or 65 characters.

Core (`service.test.ts`, MemStore + FakeClock):
4. Protected, no key: 400, no key row, no charge.
5. First request: 201, one charge, key `completed` with code 201, events `request_received, key_inserted, charge_created, response_stored`.
6. Same key and body again: same status, byte-identical body, `replayed: true`, still one charge.
7. Same key, different amount: 422, still one charge. Same key, same body with keys re-ordered: replay.
8. While the first request is held by `delayMs`, a second one gets 409. After the first completes, a third one replays.
9. Invalid body: 400 stored; the retry with the same body replays the same 400.
10. Store fails during the charge: 500 and the key row is deleted; the next attempt with the same key gets 201.
11. Crash after charge: `CrashSignal` thrown, one charge, key `in_progress`. A retry before 30 s gets 409. After advancing the clock 31 s, a retry takes over, returns 201 with the existing charge's body, and there is still exactly one charge.
12. Stale lock with no charge (owner died before charging): takeover creates the charge; one charge.
13. Two takeovers racing on the same stale row: one wins, the other gets 409.
14. Unprotected, same key three times: three charges, all 201, `client_key` set on each.
15. `expireKeys` after the TTL deletes the row and emits `key_expired`; the same key and body then creates a second charge.
16. `listKeys` reports `ageMs` and `expiresInMs` from the clock.

API (`api.test.ts`, `app.inject()` on MemStore):
17. Replay carries `Idempotent-Replayed: true` and the same bytes as the first response.
18. `dropResponse` on: the creating request's connection is destroyed (inject rejects or returns no response), the charge exists, the retry replays with a normal response.
19. Bad JSON body: 400 and no key row. `POST /api/faults` with `delayMs: -1` or `keyTtlSeconds: 10`: 400.
20. `GET /api/state` reflects `POST /api/faults` and `POST /api/mode`; `POST /api/reset` empties both lists and clears faults.
21. `GET /api/events` streams a `key_inserted` event carrying the request's `X-Request-Id`.

Integration (`integration.test.ts`, real Postgres 18, the brief's acceptance checks):
- Replay returns a byte-identical body and the same status.
- Same key with a different body gives 422.
- 20 concurrent requests with one key and `delayMs: 200`: exactly 1 charge row; every other response is 409 or a replay.
- Crash after charge, then a takeover after the lock timeout: exactly 1 charge row.
- Unprotected mode, same key 3 times: 3 charge rows (the protection is shown to matter).
- TTL expiry with a fake clock: the key row is gone and the same key charges again.
- The `charges.idempotency_key` unique constraint rejects a direct second insert with the same key.

## Failure modes to inject

| Failure | My prediction | What actually happened |
|---|---|---|
| Unprotected + Drop response + Retry ×3: how many charges? | | |
| Protected, same settings | | |
| Send 5 at once with Delay 2 s | | |
| Reuse the key, change the amount | | |
| Crash after charge, retry at once, then after 30 s | | |
| TTL 60 s, wait, retry the same key | | |

## Tickets

Tracked in [TICKETS.md](TICKETS.md).

## Who writes what this time

- Tests, core, visualiser: Claude.
- Core rule, predictions, walkthrough: Darshan, before reading the code.
- Learning doc: written together after the walkthrough.

## Done when

`make typecheck`, `make test` and `make test-int` are green. A single `make up` serves the page on `localhost:8013`, and the brief's walkthrough steps 1–6 behave as described without a manual fix.
