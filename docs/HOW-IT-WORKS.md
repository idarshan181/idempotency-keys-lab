# Idempotency Keys Lab: how it works

**Start here:** run `make up`, open http://localhost:8013, and keep this doc beside it. Sections 5 to 9 each match a switch you can flip.

Words in *italics* the first time are in the [Glossary](#glossary) at the bottom.

---

## 1. The whole thing in 30 seconds

A client sends "charge ₹499". The network times out. Did the charge happen?

The client cannot know. Maybe the request never arrived. Maybe it arrived, the charge went through, and only the *response* was lost on the way back. If the client tries again, it might charge twice. If it does not try again, it might never charge at all.

An *idempotency key* fixes this. The client makes up one random key per payment and sends it on every try. The server remembers each key and the answer it gave. The first try with a key does the work. Every later try with the same key gets the same answer back, and nothing is charged again.

So the client can retry as often as it likes, and the customer is charged **once**.

Counter picture, used across this doc:

- **The key is the order slip number.** The customer writes it on their slip and keeps the slip.
- **The key row is the carbon copy.** The cashier keeps it in a stub book.
- **Same slip comes back:** the cashier hands over the carbon copy. No new sale.
- **Same slip comes back while the cashier is still ringing it up:** "wait, I'm on it" (409).
- **Same slip number on a different order:** "that slip was for something else" (422).
- **The cashier faints mid-sale:** after a while a colleague takes over the slip. First they check the till: did that sale already go through?
- **The stub book is thrown out after a day:** an old slip number counts as new again.

---

## 2. What we built

### The pieces

| Piece | Where | Job |
|---|---|---|
| `ChargeService` | `server/src/service.ts` | Every rule. The decision table in section 4 lives here and only here. |
| `KeyStore` seam | `server/src/store.ts` | What the service needs from storage. Two *adapters*: `PgStore` (Postgres) and `MemStore` (in-memory *fake* for fast tests). |
| `Clock` seam | `server/src/clock.ts` | Where "now" comes from. `systemClock` for real, `FakeClock` for tests that jump 31 s ahead. |
| Hash and validation | `server/src/hash.ts`, `validate.ts` | Pure functions, no I/O. |
| HTTP | `server/src/app.ts` | Turns a request into one `service.charge()` call and the outcome back into HTTP. Also SSE events and the dropped-response fault. |
| Visualiser | `viz/` | Plain HTML, CSS and JS. Scaffolding to watch the mechanism. |

### Ports (bound to 127.0.0.1 only)

| What | Port |
|---|---|
| API and visualiser | 8013 |
| Postgres 18 | 5513 (never 5432) |

### Why the core looks the way it does

**The database decides who owns a key, not our code.** The first thing a request does is try to insert the key row:

```sql
INSERT INTO idempotency_keys (key, request_hash, status, locked_at, created_at)
VALUES ($1, $2, 'in_progress', $3, $3)
ON CONFLICT DO NOTHING
RETURNING key
```

If a row comes back, this request owns the key. If nothing comes back, someone else got there first. The `key` column is the *primary key*, so Postgres lets exactly one insert win, even when twenty requests arrive at the same moment.

The obvious version is wrong: `SELECT` the key, and if it is missing, `INSERT` it. Two requests can both run the `SELECT`, both see "no row", and both charge. That is a *check-then-act race*. The *unique constraint* has no gap between the check and the act, because they are one statement.

**The charge and the stored answer commit together.** The owner inserts the charge and marks the key `completed` with its response in one *transaction*. Either both happen or neither does, so there is never a charge without a stored answer. (The crash fault breaks this on purpose. See section 8.)

**The core sits behind seams.** `ChargeService` never imports `pg`. It talks to `KeyStore`, `Clock`, an `EventSink` for the timeline, and a `crash` function. That is why 38 fast tests run with no database (the service ones on `MemStore` and a fake clock), and 9 integration tests run the same rules against real Postgres 18.

### How we built it, step by step

| Ticket | What |
|---|---|
| T0 | Scaffold: compose, Dockerfile, Makefile, Fastify serving `viz/` |
| T1 | `canonicalJson`, `requestHash`, `validateCharge` |
| T2 | `ChargeService` with the full decision table on `MemStore` and `FakeClock` |
| T3 | `PgStore`, every route, SSE, faults, the real crash |
| T4 | Integration tests on Postgres 18 (testcontainers) |
| T5 | Visualiser, built in parallel against the API contract in PLAN.md |

After that came a code review (two real bugs, section 10) and a redesign of the visualiser (section 13).

---

## 3. One Pay, end to end

Press **Pay** in protected mode. This is what happens:

1. The page sends `POST /api/charges` with the header `Idempotency-Key: <uuid>`, the body `{"amount":49900,"currency":"inr","customer":"cus_demo"}`, and its own `X-Request-Id`, so the timeline can follow this one attempt.
2. The server announces it (event `request_received`, sent for every request in any mode) and computes the *request hash*: `sha256(method + " " + path + "\n" + canonicalJson(body))`.
3. It tries the insert above. The row comes back, so this request owns the key. Event `key_inserted`.
4. It validates the body.
5. In one transaction it inserts the charge and sets the key row to `completed`, `response_code = 201`, `response_body = '<the exact JSON string>'`. Events `charge_created` and `response_stored`.
6. It sends that same string back with status 201.

The key row now looks like this:

| key | status | request_hash | response_code | response_body |
|---|---|---|---|---|
| `demo-1` | completed | `0e3141c5…` | 201 | `{"id":1,"amount":49900,…}` |

Press Pay again with the key locked. Step 3 fails (the row exists), the hash matches, the status is `completed`, so the server sends back the stored string with `Idempotent-Replayed: true`. The charge count stays at 1.

---

## 4. The decision table

Every request with a key ends in exactly one of these rows. All of it is in `ChargeService.charge()`.

| What the server finds | Answer | Why |
|---|---|---|
| No `Idempotency-Key` header | 400 | In protected mode the key is required. |
| Insert wins | Run the charge, store the answer, return it (201) | This request owns the key. |
| Row exists, `request_hash` differs | 422 | Same key, different request. Probably a client bug. Never guess which one was meant. |
| Row exists, `completed` | Replay the stored code and body, add `Idempotent-Replayed: true` | The work is done. Hand back the carbon copy. |
| Row exists, `in_progress`, locked less than 30 s ago | 409 | The owner is still working. Try again later. |
| Row exists, `in_progress`, locked 30 s or more ago | *Take over*, then finish the job | The owner probably died. See section 8. |

Three details make this table safe:

**The key is bound to the body.** Without the hash check, a client that reused a key for a ₹1 payment would get the ₹499 receipt back and think it paid ₹1. With it, the server refuses (422). The hash uses *canonical JSON* (object keys sorted at every depth, no whitespace), so `{"amount":49900,"currency":"inr"}` and `{"currency":"inr","amount":49900}` count as the same request.

**The replay is byte-identical.** `response_body` is a `TEXT` column, not `JSONB`. JSONB reorders object keys and drops whitespace, so a replay rebuilt from it could differ from the first response. The server turns the response into a string once, stores that string, and sends the same string every time.

**Bad requests are stored too.** If validation fails (say `amount: 0`), the 400 is stored as the key's final answer, so every retry gets the same 400. A server error (500) is the exception. The server first checks whether a charge with this key exists anyway (section 10 explains why). If it does, that charge becomes the answer. If not, nothing was charged, so the key row is deleted and the next retry starts clean.

---

## 5. Break it: drop the response

**Switch:** Drop response. **Client:** tick "Retry ×3 on error".

Drop response lets the charge commit, then kills the socket before any reply goes out (`reply.hijack()`, then `socket.destroy()`). To the client it looks exactly like a timeout. It only drops answers that created a charge, never replays or errors.

**Unprotected mode, press Pay.** The client retries 3 times (after 200, 400 and 800 ms). Every try charges. Every answer is dropped.

> **Result:** 4 charges for 1 payment. The ledger turns red: "Double charge: 4 charges for 1 key".

**Protected mode, same settings.** Try 1 charges and loses the answer (the outcome cell reads **Dropped**). Try 2 finds the key `completed` and replays the stored answer. Replays are never dropped, so it gets through.

> **Result:** 1 charge. The outcome reads `201 · replay`, and the answer plate flashes blue.

This is the whole point of the lab in one switch: the retry that hurt in unprotected mode is harmless in protected mode.

---

## 6. Break it: Send 5 at once

**Switch:** Delay 2 s. **Client:** lock the key, press "Send 5 at once".

Five requests with the same key leave at the same moment. Delay holds the owner for 2 s after its insert and before it charges, so the other four arrive while the row is `in_progress`.

> **Result:** 1 charge. One request returns `201` after about 2 s. The other four return `409 · in progress` within milliseconds.

What decided the winner: only the `INSERT … ON CONFLICT DO NOTHING`. Our code never compared the five requests. Postgres gave the row to one of them, and the other four saw the conflict.

The integration test pushes this to 20 concurrent requests on real Postgres. It still makes exactly 1 charge row.

---

## 7. Break it: same key, different amount

**Client:** lock the key, press Pay, change the amount, press Pay again.

> **Result:** `422 · body differs`. Still 1 charge.

The second request has a different hash, so the server refuses it instead of replaying the ₹499 answer for a different order. Change the amount back and press Pay: that is a replay again.

---

## 8. Break it: crash after charge

**Switch:** Crash after charge. **Client:** lock the key, press Pay.

This is the hard case, and the one the design is really for.

**What the fault does.** In the normal path the charge and the stored answer commit together. This fault splits them on purpose: it commits the charge **alone**, then calls `process.exit(1)`. It models a charge sent to an outside payment processor. That call can never share our database transaction, so a crash between "the bank charged the card" and "we wrote down the answer" is a real risk.

After the crash:

- The charge exists, with `idempotency_key = <your key>`.
- The key row is stuck at `in_progress`, with `locked_at` set at the moment it started.
- Docker restarts the container in about a second (`restart: unless-stopped`). Faults, mode and TTL live in memory, so they reset: protected mode, no faults, and the key TTL back to 24 h (`KEY_TTL_SECONDS`). That makes the crash fault one-shot. If you run section 9 after a crash, set TTL 60 s again.

**Retry at once:** `409 · in progress`. The lock is younger than 30 s, so the server assumes the owner may still be working.

**Retry after 30 s:** the lock is *stale*, so the request takes over the key. Two things keep the takeover safe:

1. **Only one request can take over.** The takeover is a *compare-and-set* on `locked_at`:

   ```sql
   UPDATE idempotency_keys SET locked_at = $now
   WHERE key = $1 AND locked_at = $old AND status = 'in_progress'
   ```

   If two retries try at once, the first one changes `locked_at`, so the second one's `WHERE` no longer matches. It updates 0 rows and gets 409.

2. **The new owner checks the till before charging.** The dead owner may have charged before it died. It did here. So the takeover first looks for a charge carrying this key (`findChargeByKey`). It finds C1, stores C1 as the key's answer, and returns it. The timeline shows `Took over`, then `Stored · recovered` with `Found existing`.

> **Result:** `201 · C1`. Still exactly 1 charge.

Without step 2 the takeover would charge again. That is the double charge the whole design exists to prevent, sneaking back in through the recovery path.

**The last line of defence.** `charges.idempotency_key` is `TEXT UNIQUE`. Even if the code had a bug, Postgres would refuse a second charge row with the same live key.

**One known gap in the picture.** The crash lane's Charge cell stays empty. The server exits before the `charge_created` event reaches the page. The ledger still shows the charge, because it reads the table.

---

## 9. Break it: TTL 60 s

**Switch:** Key TTL → 60 s. **Client:** press Pay, lock the key, wait about 70 s, press Pay again.

Keys do not live forever. A background job runs every 10 s and deletes key rows older than the TTL. The default is 24 h, the same window Stripe documents.

> **Result:** after expiry the key row is gone, and the same key makes a **new** charge (C2). Charges = 2.

The ledger marks it red as a double charge, and from the customer's side it is one. The server still kept its promise: "the same key within its lifetime gives the same answer". After the TTL, the server has forgotten the key, and an old key counts as new. That is the price of forgetting keys, and the reason the real TTL is a day, not a minute.

Expiry also *unlinks* the old charge: in the same transaction that deletes the key row, it sets `charges.idempotency_key = NULL` on that key's charges. Without that, the new charge would hit the UNIQUE constraint on the old one (section 10). The old charge keeps `client_key`, so the ledger still shows both.

Why expire at all: the key table would grow forever, and real clients retry within seconds or minutes, not weeks.

---

## 10. Surprises we hit

These are the parts no tutorial warned about. Each one changed the code.

**The browser retried a POST by itself.** With Drop response on, Chrome sometimes sent the same POST twice, with the same `X-Request-Id`. When a reused *keep-alive* socket dies before any response bytes arrive, browsers may silently resend the request on a new socket. In protected mode the resend replayed, so the dropped response never showed. In unprotected mode it made a charge nobody asked for. Fix: every `/api` response says `Connection: close`, so each request gets a fresh socket (`app.ts`, the `onSend` hook). The page labels any resend that still happens as **Resent by browser**.

> Lesson: retries happen even when *your* code never retries. Browsers, proxies, load balancers and SDKs all retry. That is why the protection has to live on the server.

**An error does not tell you whether the charge happened.** The first version deleted the key row on any database error, so a retry could start clean. A spec review found two cases where that is wrong. The `COMMIT` can succeed and only its acknowledgement gets lost. Or another owner's charge can already hold the key (unique violation). Deleting the key in those cases made every retry fail with 500 forever. Fix: before freeing the key, look for an existing charge with that key and complete the key with it (`#completeWithExistingCharge`, the same helper the takeover uses). Only free the key if nothing was charged.

**JSONB rewrote the stored response.** See section 4. Storing `TEXT` keeps replays byte-identical.

**Expiry collided with the UNIQUE column.** Writing the TTL test showed that a key reused after expiry hit `charges.idempotency_key UNIQUE` on the old charge. Fix: expiry unlinks the old charge in the same transaction (PLAN.md decision 9).

**One clock, not two.** Every timestamp comes from the app's `Clock` and is passed into SQL as a parameter. The SQL never calls `now()`. Lock age and TTL are measured on the same clock, and tests can jump time forward with `FakeClock.advance(31_000)` instead of sleeping 30 s.

**`docker compose down` took 10 s.** Node ran as PID 1, which ignores `SIGTERM` unless it installs a handler, so Docker waited 10 s and then killed it. `init: true` in compose puts a tiny init process in front that forwards the signal.

---

## 11. Where the key comes from

### In this lab

The browser makes the key, not the server. `newKey()` in `viz/app.js`:

```js
$('key').value = crypto.randomUUID();
```

That is a random *UUID* (122 random bits). The server never creates keys. It only stores the first request for each key and the answer it gave.

**Random once, then remembered.** A click picks the key once and keeps it in a variable. The retry loop hands that same variable to every attempt:

```js
const key = keyForClick();                          // once per click
// ...runWithRetry(group, key, ...)                 // the same variable, every time round
headers['idempotency-key'] = key;                   // copied into each request
```

So 1 click with 3 retries is 4 HTTP requests carrying the **same** key. Compare `X-Request-Id`: its `randomUUID()` call sits inside each attempt, so it changes every time.

| Value | Where `randomUUID()` runs | Result |
|---|---|---|
| Idempotency-Key | once per click, before the retry loop | same on every retry |
| X-Request-Id | inside each attempt | new on every retry |

**Where it is remembered.** Plain memory in the browser tab, in two places:

1. **A local variable.** The click handler is an `async` function. It pauses at each `await` (each fetch, each backoff sleep), and JavaScript keeps its variables alive until it finishes. When it ends, the variable is gone.
2. **The key text field.** It keeps its value between clicks. Lock on reads it back. Lock off overwrites it with a new UUID on every click.

**Double-click on Pay.**

- Lock off: two clicks, two keys, two charges. The server sees two different keys and treats them as two payments. Protected mode cannot help.
- Lock on: one key. The second click gets `409 · in progress` or a replay. One charge.

**The reload gap.** A reload wipes the tab's memory, the variable and the field both. So: Pay, the charge succeeds, the response is lost, the user reloads and presses Pay again. The page sends a **new** key and the customer is charged twice. This lab protects automatic retries, not a human reload. Real apps have to close this gap.

### The rule

A key names the **intent** ("pay for order 123"), not the **attempt** (one HTTP request). Create it when the intent is born, store it next to the intent, and reuse it for every attempt until the intent reaches a final state.

Never derive the key from the body, for example `hash(amount + customer)`. A customer who honestly buys the same ₹499 thing twice would get one charge and one replay, and you would lose a real sale.

### In a real frontend

Make the key when the checkout screen opens, not when the button is pressed. Then a double-click is safe.

React or Next.js (client component):

```tsx
function PayButton({ body }) {
  const [key] = useState(() => crypto.randomUUID()); // once, when the screen mounts
  const [pending, setPending] = useState(false);

  async function pay() {
    setPending(true);
    try {
      await fetch('/api/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body),
      });
    } finally {
      setPending(false);
    }
  }
  return <button onClick={pay} disabled={pending}>Pay</button>;
}
```

| Framework | Where the key lives |
|---|---|
| Vue (`<script setup>`) | `const key = crypto.randomUUID()`: setup runs once per component |
| Angular | a class field: `private readonly key = crypto.randomUUID();` |
| Svelte | a top-level `const key = crypto.randomUUID()` in the component |
| TanStack Query, SWR | no idempotency built in: make the key as above, pass it into the mutation |

`disabled={pending}` is a comfort for the user, not a guard. A fast double-click, a second tab or a network retry still gets through. The key is the guard.

Component state still dies on reload. Browser storage survives it:

```js
const k = `pay-key:${cartId}`;
const key = sessionStorage.getItem(k) ?? crypto.randomUUID();
sessionStorage.setItem(k, key); // delete it after the payment succeeds
```

That is lost if the user clears storage or switches device.

### In a real shop: the server makes the key

The strongest place for the key is the server, stored with the order. A real shop has one more hop than this lab:

```
browser  →  shop server  →  payment provider (Stripe)
```

In this lab, our server plays the payment provider. In a shop:

1. **Checkout starts.** The shop server creates the order and its key in one row:

   ```sql
   INSERT INTO orders (id, amount, status, pay_key)
   VALUES ($1, 49900, 'pending', gen_random_uuid());
   ```

2. **The browser's Pay sends the order id**, for example `POST /orders/123/pay`, not a key. The order row protects this hop. One request wins `UPDATE orders SET status = 'paying' WHERE id = $1 AND status = 'pending'`, the same "the database picks one owner" idea as our insert. A repeat on an order that is already paid returns the result instead of paying again.
3. **The shop server calls the provider** with `Idempotency-Key: <pay_key>`, read from the row. Its own retries, a crash and a restart all reuse the stored key. A reload, a new tab or another device all load the same order, so they get the same key.
4. **The provider keeps its own key table**, like `idempotency_keys` in this lab.

Two tables, two jobs:

| Table | Side | Answers |
|---|---|---|
| `orders.pay_key` | sender (the shop) | "Which key do I send for this intent?" |
| `idempotency_keys` | receiver (the provider, this lab) | "What did I answer for this key?" |

Three details:

- **"Until the intent is done" means until a final state: success or a final failure.** A declined card is final for its key: retrying the same key replays the same decline. To try another card, start a new attempt with a new key. A common shape is a `payment_attempts` table with one row and one key per attempt, and the order is paid when one attempt succeeds.
- **A changed cart or amount needs a new key.** The same key with a different body gets a 422.
- **The next purchase is a new order, so it gets a new key.**

### Many transactions

Each transaction is its own intent, so it gets its own key. 100 payments a day means 100 keys and 100 rows. Retries of payment #37 reuse only #37's key. Two identical payments with two keys give two charges, which is correct.

- **Size.** The key table holds about one TTL's worth of keys: keys per day × TTL in days. 100 a day is nothing. 100 million a day is still fine with a primary-key index; at that size, delete in batches or drop old daily partitions.
- **Collisions.** Two random UUIDs matching is not a practical risk: you need about 2⁶¹ keys before a repeat becomes likely.
- **Scope keys per account.** Store `(account_id, key)`, not `key` alone, so two customers can never collide and nobody can probe someone else's key. This lab uses global keys.
- **Batch jobs.** A nightly job paying 100 vendors uses `payout:<job_id>:<vendor_id>` as the key. If the job crashes and runs again, it only pays the vendors it missed.

---

## 12. When you need this, and when you don't

### The test

You need an idempotency key when **all three** are true:

1. **The write has a side effect that doubles.** Doing it twice is worse than doing it once: money moves, a row is created, an email goes out, stock goes down.
2. **The request can be sent again.** Someone or something may repeat it.
3. **The sender cannot tell whether the first one worked.** The failure is ambiguous.

If any one of the three is false, you do not need a key.

### The ambiguous failure

```
client ──request──▶ server ──does work──▶ commit ──response──▶ client
        ① lost            ② crash mid-way          ③ response lost
```

- **①** Nothing happened. A retry is safe.
- **②** Part of it happened. A retry may double it.
- **③** All of it happened. A retry **will** double it.

The client sees the same thing every time: a timeout or a closed connection. It cannot tell the three apart, so the server must make a repeat harmless. This lab's switches are these failures: Drop response is ③ (section 5), and Crash after charge is ② (section 8).

### Where repeats come from

Most repeats are not a person pressing twice.

| Source | Example |
|---|---|
| A person | double-click, reload, back then resubmit, re-tapping on mobile while the spinner hangs, two tabs |
| Your client code | retry wrappers, a mobile app retrying when the network returns, an offline queue replaying actions |
| The network path | a browser resending a POST on a dead keep-alive socket (section 10). Proxies, load balancers and service meshes such as Envoy or Istio can be set to retry on connection errors. |
| SDKs | payment and cloud SDKs retry on their own |
| Queues | SQS and Kafka deliver *at least once*. A worker that is slow, or crashes before it acknowledges a message, gets that message again. |
| Jobs and workflows | a cron job run twice, a batch job restarting after a crash, a workflow engine retrying a failed step |
| Webhooks | the sender retries until it gets a 2xx. If your reply was slow, the same event arrives twice. |

> Lesson: even if *your* code never retries, something in the path will.

### When you do not need a key

- **Reads.** `GET` changes nothing.
- **Writes that set an absolute value.** `PUT` a full value, `DELETE` by id, or "set status = shipped" leaves the same state when done twice. "Add 1" or "charge ₹499" does not, which is why `POST` needs the key.
- **The operation already has a natural identity.** Then use a unique constraint on that:
  - "create user" has a unique `email`
  - "pay order 123" is guarded by the order's status (section 11)
  - "process webhook" has the sender's `event.id`

  An idempotency key is a made-up identity for an operation that has none of its own. "Create a charge" has no natural unique field, so it needs one.
- **Duplicates are harmless or cleaned up later.** An analytics event counted twice, for example.

### Real scenarios

Payment APIs are the classic case. Stripe takes an `Idempotency-Key` header on POST requests, replays the first result, and rejects a reused key with different parameters. The same need shows up wherever something doubles:

| Scenario | What repeats | Harm without protection | Identity to use |
|---|---|---|---|
| Checkout Pay button | double-click, reload, mobile retry | double charge | the order's `pay_key` |
| Money transfer in a banking app | the app retries on timeout | money sent twice | a transfer request id, made when the transfer screen opens |
| Create an order from a cart | double submit | two orders | the checkout session id or cart id |
| Send an OTP, SMS or email | a job retry | two messages, double cost | `message_id` |
| Webhook receiver | the sender retries | order fulfilled twice | the sender's `event.id` |
| Queue worker that decrements stock | redelivery | stock goes down twice | the message id, in a dedupe table with a unique constraint |
| Nightly vendor payouts | the job runs again | a vendor paid twice | `payout:<job_id>:<vendor_id>` |
| Seat or ticket booking | retry | two seats held | a hold request id, plus a unique constraint on the seat |
| Coupon redemption | retry | coupon used twice | a redemption id |
| Mobile offline actions | replay on reconnect | duplicate posts | an id the client makes per action |

### Every hop needs its own protection

One payment crosses several network boundaries, and each one can repeat:

```
browser ─▶ shop API ─▶ payment provider ─▶ webhook ─▶ shop ─▶ queue ─▶ fulfilment worker
   order status      pay_key             event.id          message id
```

Protecting one hop does not protect the next. Thread one intent id (the order id) through the whole path, and dedupe at every receiver.

### In design interviews

Point at every write arrow on your diagram and ask: **"What happens if this is sent twice?"** If something doubles, that arrow needs a key, a natural unique constraint, or a write that sets an absolute value.

### Limits of this lab (good interview talking points)

- **Keys are global.** Real systems scope them per account (section 11, "Many transactions").
- **The takeover checks our own table.** With a real outside processor, the recovery step would ask the processor "did a charge with this key happen?", or rely on the processor's own idempotency key.
- **The lock timeout is a trade-off.** 30 s too short: a slow but alive owner gets taken over. The UNIQUE column then makes one of the two charge inserts fail, and that request recovers the other one's charge. 30 s too long: a client after a real crash waits longer.
- **One step only.** Brandur Leach's design (the source this brief draws on) splits a request into several *recovery points*, so a takeover can resume halfway. Here the charge is the only step.
- **The request hash covers method, path and body only.** Not the user, not headers.
- **Faults and mode live in one process's memory.** That is fine for a lab. The key table itself is in Postgres, so the protection already works across many app instances.
- **Cleanup is a plain `DELETE` every 10 s.** At scale you would delete in batches or drop old table partitions.

---

## 13. Reading the visualiser

The page is a worked problem on squared paper.

- **Margin:** each attempt gets a number (A1, A2, …) in order. Above each group is the request (key, amount, time) and a stamp for every active fault (DROP RESPONSE, DELAY 2 S, CRASH AFTER CHARGE, UNPROTECTED).
- **Columns:** Received → Key → Charge → Response → Outcome. The first four are filled by server events, Outcome by the browser.
- **Where labels come from:** Received, Key, Charge and Response are filled by server events. Outcome is what the browser itself got back from its request. When the socket closed, the client cannot see why, so Dropped or Server died comes from the faults that were switched on when the attempt was sent.
- **Cell meanings:**
  - solid outline: done
  - hatched: unresolved or unsafe (Conflict, Holding 2 s, `409 · in progress`, Resent by browser)
  - grey: skipped (`Ignored` in unprotected mode, `Not charged`)
  - **blue**: a replay
  - **red**: a double charge, a dropped response, a dead server, `422 · body differs`, or a failed (5xx) step
- **Answer plate:** "Charges = n". It flashes red when a new charge makes a double charge, and blue when a replay keeps the count the same.
- **Key rows:** the live `idempotency_keys` table, with status, short hash, code, age and time left.
- **Run N:** goes up on every Reset, so screenshots from different runs don't get mixed up.

---

## 14. API cheat sheet

| Route | What |
|---|---|
| `POST /api/charges` | Header `Idempotency-Key`. Body `{amount, currency, customer}`. Replays add `Idempotent-Replayed: true`. |
| `GET /api/charges` | The ledger, newest first |
| `GET /api/keys` | Key rows, with `ageMs` and `expiresInMs` |
| `GET /api/state` | `{faults, protected}` |
| `POST /api/faults` | Partial `{dropResponse, delayMs (0–10000), crashAfterCharge, keyTtlSeconds (60–86400)}` |
| `POST /api/mode` | `{protected: true \| false}` |
| `POST /api/reset` | Empty both tables, clear faults (mode and TTL stay) |
| `GET /api/events` | SSE stream of server events, each carrying `requestId` |

Try it from a terminal:

```sh
# first try: 201
curl -i -X POST localhost:8013/api/charges \
  -H 'content-type: application/json' -H 'Idempotency-Key: demo-1' \
  -d '{"amount":49900,"currency":"inr","customer":"cus_demo"}'

# same command again: 201, same body, plus "idempotent-replayed: true"
# same key, "amount":100 instead: 422
# no Idempotency-Key header: 400
```

### Make commands

The Makefile is the source of truth. The ones you need:

| Command | What |
|---|---|
| `make up` | Build and start Postgres and the app, then open http://localhost:8013 |
| `make test` | 38 unit and API tests on the in-memory store |
| `make test-int` | 9 integration tests on a throwaway Postgres 18 |
| `make logs` | Follow the app logs (the crash shows here) |
| `make down` | Stop and wipe local data |

---

## Glossary

### The idea

- **Idempotent:** doing it twice has the same effect as doing it once. Pressing a lift button is idempotent. Paying is not, unless you add a key.
- **Idempotency key:** a random string the client makes once per logical operation and sends on every retry of it.
- **Intent:** the one thing the user means to do ("pay for order 123"), as opposed to an attempt (one HTTP request). One intent, one key.
- **UUID:** a 128-bit identifier. Version 4 (`crypto.randomUUID()`) is 122 random bits, so two never match in practice.
- **Retry:** sending the same request again after a failure or timeout.
- **At least once:** a delivery promise where a message is never lost but may arrive more than once.
- **Response:** the server's answer. "Lost response" means the work happened but the answer never reached the client.
- **Replay:** sending back the stored answer instead of doing the work again.

### The rules

- **Request hash:** a fingerprint of method, path and body, used to spot a key reused for a different request.
- **Canonical JSON:** JSON written one fixed way (keys sorted, no spaces), so equal data always gives equal text.
- **Lock / locked_at:** when the owner started working on a key. Its age tells others whether to wait (409) or take over.
- **Stale lock:** a lock older than the timeout (30 s). The owner is assumed dead.
- **Takeover:** a new request claiming a key with a stale lock.
- **TTL (time to live):** how long a key row is kept before cleanup deletes it.

### Database

- **Primary key / unique constraint:** a rule that two rows can never have the same value in a column. Postgres enforces it even under heavy concurrency.
- **`ON CONFLICT DO NOTHING`:** "insert this row unless it would break a unique rule; then do nothing". Combined with **`RETURNING`**, it tells you whether your insert won.
- **Check-then-act race:** reading a value, then acting on it, while someone else changes it in between.
- **Compare-and-set:** "change this value only if it still equals what I last saw". Used for the takeover.
- **Transaction:** a group of writes that all happen or none do.
- **Commit acknowledgement:** the database's "done" reply after a commit. It can be lost even when the commit succeeded.
- **JSONB / TEXT:** Postgres column types. JSONB stores parsed JSON (and reorders keys). TEXT stores exact characters.

### HTTP

- **201 / 400 / 409 / 422 / 500:** Created / bad request / conflict (in progress) / same key, different body / server error.
- **Keep-alive socket:** a TCP connection reused for several HTTP requests.
- **SSE (server-sent events):** a long-lived HTTP response the server keeps writing events to. The timeline listens to it.

### Code design

- **Seam:** a place where the code can swap one implementation for another without changing the caller.
- **Adapter:** one implementation behind a seam (`PgStore`, `MemStore`).
- **Fake:** a simple in-memory adapter used in tests.

### Stack and tools

- **Type stripping:** Node 24 runs `.ts` files directly by removing the types. There is no build step.
- **Testcontainers:** a library that starts a throwaway Docker container (here Postgres 18) for a test run.
