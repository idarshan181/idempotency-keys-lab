# Idempotency keys lab

Brief 13 from my System Design Build Plan ([docs/BRIEF.md](docs/BRIEF.md)). Language: TypeScript (Node 24, Fastify 5, Postgres 18).

There is a short video of this lab at [idarshan18.com/work](https://www.idarshan18.com/work).

## Run

    make up         # build and start Postgres (localhost:5513) and the app; open http://localhost:8013
    make test       # unit and API tests on the in-memory store
    make test-int   # integration tests on a throwaway Postgres 18 (testcontainers)
    make typecheck  # tsc --noEmit
    make logs       # follow the app logs (the crash fault shows here)
    make dev        # run the server on the host with --watch (stops the app container)
    make down       # stop and wipe local data

## What this shows

A client that retries a payment after a timeout can charge twice, because the first request may have succeeded and only the response was lost. An `Idempotency-Key` header fixes that: the first request with a key inserts a row whose primary key is the key, and Postgres's unique constraint decides which of several concurrent requests owns it. The owner charges and stores its response in the same transaction; every later request with that key gets the stored response replayed, a 409 while the owner is still working, or a 422 if the body differs. The page lets you drop responses, delay requests, crash the server after the charge, and switch protection off to watch the double charge happen.

The full walkthrough, with every switch explained: [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Two design choices

**`charges.idempotency_key TEXT UNIQUE`.** In the normal path the charge and the stored response commit in one transaction, so they can never disagree. The "Crash after charge" fault deliberately breaks that: it commits the charge on its own and exits before the key is completed. That models a charge sent to an outside payment processor, which can never share our database transaction. The key stays `in_progress`, so retries get 409 until the 30 s lock times out. Then one retry takes the key over with a compare-and-set on `locked_at`. Before charging, the takeover looks for a charge that already carries this key. If it finds one, it completes the key with that charge instead of charging again. Without that check, the takeover would be a double charge. The unique column is also a last line of defence: a second charge row with the same key fails at the database. When a key expires, its old charge is unlinked (`idempotency_key` set to null), so the key can be used again.

**`response_body TEXT`, not `JSONB`.** The brief stores the response as JSONB. JSONB re-orders object keys and drops whitespace, so a replay built from it would not be byte-identical to the first response. The server serialises the response once, stores that exact string, and sends the same string on the first response and on every replay.

## What I learned by breaking it

Not written yet. I fill this in after step 5 of [WALKTHROUGH.md](WALKTHROUGH.md).

## How this was built

I made this lab to learn the topic. I chose it and directed the work. Claude, an AI assistant, wrote the code and the docs.

The study notes are for me to write, not Claude: "Core rule in my own words" and the predictions in [PLAN.md](PLAN.md), and "What I learned by breaking it" above. Blank ones are still to do.

## Licence

[MIT](LICENSE). The bundled fonts and libraries in `viz/` keep their own licences, next to their files.
