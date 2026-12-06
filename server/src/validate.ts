export type ChargeInput = { amount: number; currency: string; customer: string };
export type Validation = { ok: true; value: ChargeInput } | { ok: false; error: string };

const MAX_AMOUNT = 100_000_000;

export function validateCharge(body: unknown): Validation {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const { amount, currency, customer } = body as Record<string, unknown>;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
    return { ok: false, error: `amount must be an integer from 1 to ${MAX_AMOUNT} (minor units)` };
  }
  if (typeof currency !== "string" || !/^[a-zA-Z]{3}$/.test(currency)) {
    return { ok: false, error: "currency must be a 3-letter code" };
  }
  if (typeof customer !== "string" || customer.length < 1 || customer.length > 64) {
    return { ok: false, error: "customer must be 1-64 characters" };
  }
  return { ok: true, value: { amount, currency: currency.toLowerCase(), customer } };
}
