import { expect, test } from "vitest";
import { validateCharge } from "../src/validate.ts";

const ok = { amount: 49900, currency: "INR", customer: "cus_demo" };

test("accepts the default body and lowercases the currency", () => {
  expect(validateCharge(ok)).toEqual({ ok: true, value: { amount: 49900, currency: "inr", customer: "cus_demo" } });
  expect(validateCharge({ ...ok, extra: 1 }).ok).toBe(true);
});

test.each([
  ["amount 0", { ...ok, amount: 0 }],
  ["amount -1", { ...ok, amount: -1 }],
  ["amount 1.5", { ...ok, amount: 1.5 }],
  ["amount as string", { ...ok, amount: "100" }],
  ["amount too large", { ...ok, amount: 100_000_001 }],
  ["currency word", { ...ok, currency: "rupee" }],
  ["currency number", { ...ok, currency: 12 }],
  ["empty customer", { ...ok, customer: "" }],
  ["long customer", { ...ok, customer: "c".repeat(65) }],
  ["not an object", [1, 2]],
  ["null", null],
])("rejects %s", (_name, body) => {
  const r = validateCharge(body);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/\w/);
});
