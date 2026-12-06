import { resolve } from "node:path";
import { expect, test } from "vitest";
import { buildApp } from "../src/app.ts";

test("stub GET /api/charges returns an empty list", async () => {
  const app = buildApp(resolve("../viz"));
  const res = await app.inject({ method: "GET", url: "/api/charges" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual([]);
});
