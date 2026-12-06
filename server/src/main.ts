import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { buildApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { EventBus } from "./events.ts";
import { PgStore } from "./pgStore.ts";
import { ChargeService } from "./service.ts";

const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const port = env("PORT", 8013);
const vizDir = resolve(process.env.VIZ_DIR ?? "../viz");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5513/app" });
const store = new PgStore(pool);
await store.migrate();

const bus = new EventBus();
const service = new ChargeService({
  store,
  clock: systemClock,
  events: bus,
  crash: () => {
    console.error("crashAfterCharge fault: charge committed, exiting before the response is stored");
    process.exit(1);
  },
  sleep: (ms) => sleep(ms),
  config: { lockTimeoutMs: env("LOCK_TIMEOUT_MS", 30_000), keyTtlSeconds: env("KEY_TTL_SECONDS", 86_400) },
});

setInterval(() => {
  service.expireKeys().catch((err) => console.error("key cleanup failed", err));
}, env("CLEANUP_INTERVAL_MS", 10_000)).unref();

const app = buildApp({ service, bus, vizDir });
await app.listen({ host: "0.0.0.0", port });
console.log(`listening on :${port}, viz from ${vizDir}`);
