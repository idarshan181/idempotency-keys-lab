# Tickets: Idempotency keys lab

Vertical slices from [PLAN.md](PLAN.md). A ticket starts only when every ticket in "Blocked by" is done.

How to work a ticket:
1. Set its status to `in progress`.
2. Write the failing tests first, then the code, until the ticket's tests and all earlier tests pass (`make typecheck` and `make test`).
3. Commit with the ticket id in the message, e.g. `T1: canonical JSON, request hash, validation`.
4. Set its status to `done`, fill in the commit hash, and add one line to "Notes" for anything the next ticket must know.

Run mode: two lanes. Lane A is the backend chain T1 to T4. Lane B is T5, built in a worktree against the API contract in PLAN.md once T0 is done. Review, merge, verify the walkthrough, then push once at the end.

| # | Ticket | Blocked by | Lane | Status | Commit |
|---|---|---|---|---|---|
| T0 | Scaffold | none | – | done | e2034a5 |
| T1 | Hash and validation | T0 | A | done | 9013164 |
| T2 | Charge service on MemStore | T1 | A | done | 4513b9c |
| T3 | PgStore, routes, SSE, faults | T2 | A | done | ff678d7 |
| T4 | Integration tests | T3 | A | done | 1b01383 |
| T5 | Visualiser | T0 | B | done | b25af7f |

## What each ticket delivers

**T0 Scaffold.** From `~/Developer/system-design`, run `bin/new-project.sh 13 idempotency-keys-lab typescript "Idempotency keys lab"`. It keeps this PLAN.md and TICKETS.md and creates the private GitHub repo. Then add `server/package.json`, `tsconfig.json`, `vitest.config.ts`, `Dockerfile`, and the `app` service in `compose.yaml` as PLAN.md describes. Makefile: `up` adds `--build`; add `test-int`, `typecheck`, `logs`; `dev` stops the app container and runs `node --watch src/main.ts`. Add `LOCK_TIMEOUT_MS`, `KEY_TTL_SECONDS`, `CLEANUP_INTERVAL_MS` to `.env.example`. A stub `buildApp` serves `GET /api/charges` (`[]`) and `viz/` at `/`. Done when `make up` starts both services healthy and `curl localhost:8013/api/charges` returns `[]`.

**T1 Hash and validation.** `hash.ts` and `validate.ts`. Tests 1–3.

**T2 Charge service on MemStore.** `KeyStore` type, `MemStore`, `Clock`/`FakeClock`, `EventSink`, `ChargeService` with the full decision table, faults, mode, TTL expiry. Tests 4–16.

**T3 PgStore, routes, SSE, faults.** `PgStore` with schema; `buildApp` with every route in PLAN.md's HTTP section, SSE, `dropResponse` socket destroy, the cleanup timer and the real `crash` in `main.ts`. Tests 17–21. Done when `make up` serves every route against Postgres.

**T4 Integration tests.** `integration.test.ts` passes against Postgres 18 started by testcontainers (`make test-int`), with every check in PLAN.md's integration list. Add a README section that explains decisions 1 and 3 (the `charges.idempotency_key` column and the TEXT response body).

**T5 Visualiser.** `viz/index.html`, `app.js`, `style.css`, plain JS, no build step. Build the brief's screen against the API contract in PLAN.md:
- Client panel: amount (default 49900), currency (default `inr`), customer (default `cus_demo`), key field with "New key" (`crypto.randomUUID()`) and a lock to reuse it; "Pay"; "Retry ×3 on error" (backoff 200/400/800 ms on network error, 409 or 5xx); "Send 5 at once" (parallel, same key). Every attempt sends its own `X-Request-Id`.
- Timeline: one lane per attempt, chips from SSE events matched by `requestId`; a network error draws a broken line at the end of the lane.
- Ledger: charges newest first, "Charges: N · Unique keys: K" above; rows that share a `client_key` with another row turn red.
- Keys table: key, status, short hash, age, expires in (ticking locally between refreshes).
- Top bar: Drop response · Delay 2 s · Crash after charge · Protected mode · Key TTL (60 s / 24 h) · Reset. Switches read `GET /api/state` on load and after the SSE stream reconnects.
- Inline toasts, no `alert()`. Keyboard reachable controls, visible focus.

Done when the brief's walkthrough steps 1–6 run in the browser on `localhost:8013` without a manual fix.

## Notes

- T0: Node 24 runs `.ts` directly; imports need the `.ts` extension. `buildApp(vizDir)` is the stub signature; T3 changes it to `buildApp(service, bus, vizDir)` and updates `test/app.test.ts`. Vitest excludes `integration.test.ts` by default; `make test-int` uses `vitest.int.config.ts`. `npm` warned about blocked install scripts; check them if testcontainers fails in T4.
- T1: `validateCharge` returns `{ok, value}` with the currency lowercased; `canonicalJson` drops `undefined` object fields like `JSON.stringify` does.
- T2: `ChargeService` deps are `{store, clock, events, crash, sleep, config}`. The owner path rethrows `CrashSignal` and never deletes the key for it. Expiry also unlinks `charges.idempotency_key` (PLAN decision 9), so `PgStore.deleteKeysOlderThan` must do both in one transaction. `serialiseCharge` is exported; the integration tests can use it to compare bodies. Mutation check: removing the takeover recovery check, body binding, crash rethrow, key delete on error, or the CAS each fails exactly one test.
- T3: `PgStore` lives in `src/pgStore.ts` (exports `SCHEMA`, `migrate()`). `buildApp({service, bus, vizDir})`. Fastify AJV runs with `coerceTypes: false`, so `"true"` is a 400 on `/api/faults`. Errors are `{"error"}`; 5xx bodies are always `Internal error`. Smoke-tested on the Docker stack: replay, 422, 5 parallel (1×201, 4×409), drop then replay, crash then restart then 409.
- T4: `make test-int` takes about 5 s (testcontainers pulls `postgres:18-alpine` once). The blocked npm install scripts did not matter. The takeover race is tested at the store level, where it is deterministic.
- T5: built in a worktree against a mock of the contract. Unlocked key field = fresh key per click; empty locked field sends no header (shows the 400). "Unique keys" counts distinct `client_key` among charges. Events from requests the page did not send stay out of the timeline.
- Review: Chrome silently resends a POST when a reused keep-alive socket dies before any response bytes, which turned walkthrough step 1 into 13 charges. Every `/api` response now sends `Connection: close`. The service now checks for an existing charge before freeing a key after a charge-step error (lost COMMIT ack, or a 23505 on `charges.idempotency_key`).
