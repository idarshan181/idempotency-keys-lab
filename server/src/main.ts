import { resolve } from "node:path";
import { buildApp } from "./app.ts";

const port = Number(process.env.PORT ?? 8013);
const vizDir = resolve(process.env.VIZ_DIR ?? "../viz");

const app = buildApp(vizDir);
await app.listen({ host: "0.0.0.0", port });
console.log(`listening on :${port}, viz from ${vizDir}`);
