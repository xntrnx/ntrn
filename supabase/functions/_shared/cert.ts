// Formato del certificado: forma canónica, bytes firmados, huella y firma.
// assets/core.js implementa exactamente lo mismo en el navegador.

// Formato con el que se firman los certificados nuevos. Los firmados antes
// (formato /2, que todavía nombraba al poseedor) se siguen verificando.
export const SCHEMA = "ntrn.certificate/3";
export const SCHEMAS = ["ntrn.certificate/2", SCHEMA];
const enc = new TextEncoder();

/** Llaves ordenadas y solo enteros: el mismo certificado da siempre los mismos bytes. */
export function canonical(v: unknown): unknown {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("Solo se permiten enteros en un certificado.");
    return v;
  }
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = canonical((v as Record<string, unknown>)[k]);
    return o;
  }
  throw new Error("Valor no permitido en un certificado.");
}

export const canonicalString = (v: unknown) => JSON.stringify(canonical(v));

/** Bytes que firma el artista. El prefijo impide reutilizar la firma para otra cosa. */
export function signedBytes(certificate: unknown): Uint8Array {
  const schema = (certificate as { schema?: unknown } | null)?.schema;
  if (typeof schema !== "string" || !SCHEMAS.includes(schema)) throw new Error("Formato de certificado desconocido.");
  return enc.encode(schema + "\n" + canonicalString(certificate));
}

/** El archivo del certificado: { certificate, signature } en forma canónica, una línea. */
export function recordFileText(record: { certificate: unknown; signature: unknown }): string {
  return canonicalString({ certificate: record.certificate, signature: record.signature });
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
}

/** Huella del certificado: SHA-256 del archivo del certificado. Se sella en Bitcoin. */
export function fingerprint(record: { certificate: unknown; signature: unknown }): Promise<Uint8Array> {
  return sha256(enc.encode(recordFileText(record)));
}

export async function keyFingerprint(publicKeyB64: string): Promise<string> {
  return hex(await sha256(b64ToBytes(publicKeyB64)));
}

export async function verifySignature(certificate: unknown, publicKeyB64: string, signatureB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", b64ToBytes(publicKeyB64) as Uint8Array<ArrayBuffer>, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, b64ToBytes(signatureB64) as Uint8Array<ArrayBuffer>, signedBytes(certificate) as Uint8Array<ArrayBuffer>);
  } catch {
    return false;
  }
}

/** Copia sin las llaves indicadas. */
export function omit(o: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  const c = { ...o };
  for (const k of keys) delete c[k];
  return c;
}
