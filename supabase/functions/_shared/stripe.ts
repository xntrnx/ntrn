// Stripe por su API REST (sin SDK): sesiones de pago, reembolsos y firma de avisos.
import { HttpError } from "./http.ts";

const API = "https://api.stripe.com/v1/";

function secret(): string {
  const k = Deno.env.get("STRIPE_SECRET_KEY");
  if (!k) throw new HttpError(503, "Los pagos todavía no están configurados.");
  return k;
}

/** Convierte { a: { b: [ { c: 1 } ] } } en a[b][0][c]=1, como espera Stripe. */
export function formEncode(obj: unknown, prefix = "", out = new URLSearchParams()): URLSearchParams {
  if (obj === undefined || obj === null) return out;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => formEncode(v, `${prefix}[${i}]`, out));
  } else if (typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      formEncode(v, prefix ? `${prefix}[${k}]` : k, out);
    }
  } else {
    out.append(prefix, String(obj));
  }
  return out;
}

// deno-lint-ignore no-explicit-any
export async function stripe(path: string, params?: unknown, opts: { method?: string; idempotencyKey?: string } = {}): Promise<any> {
  const headers: Record<string, string> = { Authorization: `Bearer ${secret()}` };
  let body: string | undefined;
  if (params) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = formEncode(params).toString();
  }
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  const res = await fetch(API + path, { method: opts.method ?? "POST", headers, body, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("stripe", path, res.status, data?.error?.message);
    throw new HttpError(502, "Stripe no respondió como se esperaba: " + (data?.error?.message ?? res.status));
  }
  return data;
}

const enc = new TextEncoder();

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Verifica la cabecera Stripe-Signature (t=…,v1=…) de un aviso.
 * HMAC-SHA256 del texto `${t}.${cuerpo}` con el secreto del endpoint.
 */
export async function verifyStripeSignature(
  rawBody: string, header: string | null, secretKey: string, toleranceSec = 300, now = Date.now() / 1000,
): Promise<boolean> {
  if (!header || !secretKey) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(now - Number(t)) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secretKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => timingSafeEqual(s, expected));
}
