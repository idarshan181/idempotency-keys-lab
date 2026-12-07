# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: Darshan, a software engineer learning system design by building and breaking each mechanism. He uses this page alone, at a desk, to run the six-step walkthrough in `docs/BRIEF.md`: predict the outcome, flip a fault, send a payment, check the ledger.

Secondary, later: engineers who see the lab in a demo video or a portfolio link. They have not read the brief and must understand what happened from the screen alone.

## Product Purpose

A local lab that makes Stripe-style idempotency keys visible. It shows why "retry on timeout" double-charges without a key, and how a key, a unique constraint and a stored response make a payment POST safe to retry. Success: after one run of the walkthrough the viewer can explain why there is exactly one charge, and what each 409, 422 and replay means.

## Positioning

The page is driven by a real server and a real Postgres database, not an animation. Every chip on the timeline is an event the server emitted for that exact request, every ledger row is a row in the `charges` table, and the faults (drop response, delay, crash after charge) really happen to the running process.

## Operating Context

- Runs at `http://localhost:8013`, served by the Fastify server from `viz/` (one `make up`).
- Used alongside `docs/BRIEF.md`, `PLAN.md` (prediction table) and the terminal (`make logs` shows the crash fault).
- The crash fault restarts the server process. The page must survive the restart: the event stream reconnects and the switches re-read `/api/state`.
- Sessions are short and repeated: reset, set faults, pay, read the outcome, reset again.

## Capabilities and Constraints

- Every existing control stays: amount, currency, customer, key with New key and Lock, Pay, Retry ×3, Send 5 at once, Drop response, Delay 2 s, Crash after charge, Protected mode, Key TTL (60 s / 24 h), Reset, Clear timeline. The API contract in `PLAN.md` does not change, and walkthrough steps 1–6 must keep working.
- Plain HTML, CSS and JavaScript in `viz/`. No build step, no framework, no CDN, no external fonts or assets fetched at runtime.
- Terms used on screen: charge, ledger, Idempotency-Key, key row, replay (`Idempotent-Replayed`), in progress (409), body differs (422: the key was reused with a different body), takeover, expired.

## Evidence on Hand

- Live data only: charges, key rows and events come from the running server. Default demo values are amount 49900, currency `inr`, customer `cus_demo`.
- No users, testimonials or metrics exist; none may be invented.

## Product Principles

1. **The charge count is the headline.** "Charges: N" is what a viewer remembers; everything else explains that number.
2. **Every step is real.** Show only what the server actually did, labelled with its real event; never fake or pre-animate an outcome.
3. **One retry, one readable path.** A viewer can follow any single attempt from received to its outcome without reading code.
4. **Faults are events, not settings.** A dropped response, a crash, a delay should read as something that happened to a request.
5. **Mechanism over chrome.** Explanation first, dashboard second; no theme that hides how it works.

## Accessibility & Inclusion

All controls reachable by keyboard with visible focus. Outcome meaning never carried by colour alone (status text or code next to every colour). Respect `prefers-reduced-motion`.
