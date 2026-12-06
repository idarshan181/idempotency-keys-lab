import { expect, test } from "vitest";
import { canonicalJson, requestHash } from "../src/hash.ts";

test("canonicalJson sorts object keys at every depth and keeps array order", () => {
  expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  expect(canonicalJson([3, { z: 1, y: [2, 1] }])).toBe('[3,{"y":[2,1],"z":1}]');
  expect(canonicalJson(null)).toBe("null");
  expect(canonicalJson("x")).toBe('"x"');
});

test("requestHash ignores key order but not method, path or values", () => {
  const body = { amount: 49900, currency: "inr", customer: "cus_demo" };
  const same = { customer: "cus_demo", currency: "inr", amount: 49900 };
  const h = requestHash("POST", "/api/charges", body);
  expect(h).toMatch(/^[0-9a-f]{64}$/);
  expect(requestHash("POST", "/api/charges", same)).toBe(h);
  expect(requestHash("POST", "/api/charges", { ...body, amount: 50000 })).not.toBe(h);
  expect(requestHash("PUT", "/api/charges", body)).not.toBe(h);
  expect(requestHash("POST", "/api/refunds", body)).not.toBe(h);
});
