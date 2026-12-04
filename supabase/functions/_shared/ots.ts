// OpenTimestamps: sella una huella SHA-256 en Bitcoin a través de los
// servidores de calendario públicos y gratuitos, y completa la prueba cuando
// la transacción entra en un bloque.
//
// El archivo .ots que produce es el formato estándar: se verifica de forma
// independiente en https://opentimestamps.org con el archivo del certificado.
// Formato: https://github.com/opentimestamps/python-opentimestamps

const MAGIC = new Uint8Array([
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00,
  0x00, 0x50, 0x72, 0x6f, 0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
]);
const TAG_PENDING = "83dfe30d2ef90c8e";
const TAG_BITCOIN = "0588960d73d71901";

export const CALENDARS = [
  "https://a.pool.opentimestamps.org",
  "https://b.pool.opentimestamps.org",
  "https://a.pool.eternitywall.com",
  "https://ots.btc.catallaxy.com",
];

const enc = new TextEncoder();
const dec = new TextDecoder();
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const cmp = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};

// ---------------------------------------------------------------- estructura

export interface Attestation { tag: string; payload: Uint8Array }
export interface Op { tag: number; arg?: Uint8Array }
export interface Timestamp { msg: Uint8Array; attestations: Attestation[]; ops: { op: Op; stamp: Timestamp }[] }

const UNARY: Record<number, string> = { 0x02: "sha1", 0x03: "ripemd160", 0x08: "sha256", 0x67: "keccak256", 0xf2: "reverse", 0xf3: "hexlify" };
const BINARY = new Set([0xf0, 0xf1]); // append, prepend

async function applyOp(op: Op, msg: Uint8Array): Promise<Uint8Array> {
  switch (op.tag) {
    case 0xf0: return concat(msg, op.arg!);
    case 0xf1: return concat(op.arg!, msg);
    case 0xf2: return msg.slice().reverse();
    case 0xf3: return enc.encode(toHex(msg));
    case 0x08: return new Uint8Array(await crypto.subtle.digest("SHA-256", msg as Uint8Array<ArrayBuffer>));
    case 0x02: return new Uint8Array(await crypto.subtle.digest("SHA-1", msg as Uint8Array<ArrayBuffer>));
    case 0x03: return ripemd160(msg);
  }
  throw new Error("Operación OpenTimestamps no soportada: 0x" + op.tag.toString(16));
}

// ----------------------------------------------------------- lectura/escritura

class Reader {
  i = 0;
  constructor(public b: Uint8Array) {}
  byte(): number {
    if (this.i >= this.b.length) throw new Error("Prueba OTS truncada.");
    return this.b[this.i++];
  }
  bytes(n: number): Uint8Array {
    if (this.i + n > this.b.length) throw new Error("Prueba OTS truncada.");
    const r = this.b.slice(this.i, this.i + n);
    this.i += n;
    return r;
  }
  varuint(): number {
    let v = 0, shift = 0, b;
    do {
      b = this.byte();
      v += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if (shift > 49) throw new Error("Entero demasiado grande en la prueba OTS.");
    } while (b & 0x80);
    return v;
  }
  varbytes(max = 8192): Uint8Array {
    const n = this.varuint();
    if (n > max) throw new Error("Campo demasiado grande en la prueba OTS.");
    return this.bytes(n);
  }
}

class Writer {
  parts: number[] = [];
  byte(b: number) { this.parts.push(b); }
  bytes(b: Uint8Array) { for (const x of b) this.parts.push(x); }
  varuint(v: number) {
    do {
      let b = v % 128;
      v = Math.floor(v / 128);
      if (v > 0) b |= 0x80;
      this.byte(b);
    } while (v > 0);
  }
  varbytes(b: Uint8Array) { this.varuint(b.length); this.bytes(b); }
  out() { return new Uint8Array(this.parts); }
}

async function readTimestamp(r: Reader, msg: Uint8Array, depth = 0): Promise<Timestamp> {
  if (depth > 256) throw new Error("Prueba OTS demasiado profunda.");
  const t: Timestamp = { msg, attestations: [], ops: [] };
  const item = async (tag: number) => {
    if (tag === 0x00) {
      t.attestations.push({ tag: toHex(r.bytes(8)), payload: r.varbytes() });
    } else {
      const op: Op = { tag };
      if (BINARY.has(tag)) op.arg = r.varbytes(4096);
      else if (!(tag in UNARY)) throw new Error("Operación OTS desconocida: 0x" + tag.toString(16));
      const result = await applyOp(op, msg);
      t.ops.push({ op, stamp: await readTimestamp(r, result, depth + 1) });
    }
  };
  let tag = r.byte();
  while (tag === 0xff) {
    await item(r.byte());
    tag = r.byte();
  }
  await item(tag);
  return t;
}

const opKey = (op: Op) => concat(new Uint8Array([op.tag]), op.arg ?? new Uint8Array());

function writeTimestamp(w: Writer, t: Timestamp) {
  const atts = [...t.attestations].sort((a, b) => cmp(concat(fromHex(a.tag), a.payload), concat(fromHex(b.tag), b.payload)));
  const ops = [...t.ops].sort((a, b) => cmp(opKey(a.op), opKey(b.op)));
  if (!atts.length && !ops.length) throw new Error("Sello vacío.");
  const writeAtt = (a: Attestation) => { w.bytes(fromHex(a.tag)); w.varbytes(a.payload); };
  atts.slice(0, -1).forEach((a) => { w.byte(0xff); w.byte(0x00); writeAtt(a); });
  if (!ops.length) {
    w.byte(0x00);
    writeAtt(atts[atts.length - 1]);
    return;
  }
  if (atts.length) { w.byte(0xff); w.byte(0x00); writeAtt(atts[atts.length - 1]); }
  ops.slice(0, -1).forEach(({ op, stamp }) => {
    w.byte(0xff);
    w.byte(op.tag);
    if (op.arg) w.varbytes(op.arg);
    writeTimestamp(w, stamp);
  });
  const last = ops[ops.length - 1];
  w.byte(last.op.tag);
  if (last.op.arg) w.varbytes(last.op.arg);
  writeTimestamp(w, last.stamp);
}

/** Lee un archivo .ots (sello de un archivo cuyo SHA-256 es la huella). */
export async function parseProof(file: Uint8Array): Promise<{ digest: Uint8Array; timestamp: Timestamp }> {
  const r = new Reader(file);
  if (cmp(r.bytes(MAGIC.length), MAGIC) !== 0) throw new Error("No es un archivo OpenTimestamps.");
  if (r.varuint() !== 1) throw new Error("Versión de OpenTimestamps no soportada.");
  if (r.byte() !== 0x08) throw new Error("La prueba no es de una huella SHA-256.");
  const digest = r.bytes(32);
  const timestamp = await readTimestamp(r, digest);
  if (r.i !== file.length) throw new Error("Bytes de más al final de la prueba OTS.");
  return { digest, timestamp };
}

export function serializeProof(digest: Uint8Array, t: Timestamp): Uint8Array {
  const w = new Writer();
  w.bytes(MAGIC);
  w.varuint(1);
  w.byte(0x08);
  w.bytes(digest);
  writeTimestamp(w, t);
  return w.out();
}

/** Une b (con el mismo mensaje raíz) dentro de a. */
export function merge(a: Timestamp, b: Timestamp) {
  if (cmp(a.msg, b.msg) !== 0) throw new Error("No se pueden unir sellos de mensajes distintos.");
  for (const att of b.attestations) {
    if (!a.attestations.some((x) => x.tag === att.tag && cmp(x.payload, att.payload) === 0)) a.attestations.push(att);
  }
  for (const { op, stamp } of b.ops) {
    const mine = a.ops.find((x) => cmp(opKey(x.op), opKey(op)) === 0);
    if (mine) merge(mine.stamp, stamp);
    else a.ops.push({ op, stamp });
  }
}

/** Todas las atestaciones del árbol, con el mensaje que certifican. */
export function attestations(t: Timestamp, out: { msg: Uint8Array; att: Attestation; node: Timestamp }[] = []) {
  for (const att of t.attestations) out.push({ msg: t.msg, att, node: t });
  for (const { stamp } of t.ops) attestations(stamp, out);
  return out;
}

export function readVaruint(b: Uint8Array): number {
  return new Reader(b).varuint();
}

/** Calendarios donde la prueba sigue pendiente. */
export function pendingCalendars(t: Timestamp): string[] {
  const out = new Set<string>();
  for (const { att } of attestations(t)) {
    if (att.tag !== TAG_PENDING) continue;
    try { out.add(dec.decode(new Reader(att.payload).varbytes(1000))); } catch { /* ignora */ }
  }
  return [...out];
}

// ------------------------------------------------------------------ calendario

const HEADERS = { Accept: "application/vnd.opentimestamps.v1", "User-Agent": "ntrn-gallery" };

/** Envía la huella a los calendarios. Devuelve el archivo .ots (pendiente) o null si ninguno respondió. */
export async function stamp(digest: Uint8Array, calendars = CALENDARS): Promise<Uint8Array | null> {
  const root: Timestamp = { msg: digest, attestations: [], ops: [] };
  let got = 0;
  await Promise.all(calendars.map(async (url) => {
    try {
      const res = await fetch(url + "/digest", {
        method: "POST",
        headers: { ...HEADERS, "Content-Type": "application/x-www-form-urlencoded" },
        body: digest as Uint8Array<ArrayBuffer>,
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return;
      const t = await readTimestamp(new Reader(new Uint8Array(await res.arrayBuffer())), digest);
      merge(root, t);
      got++;
    } catch (e) {
      console.warn("calendario", url, (e as Error).message);
    }
  }));
  return got ? serializeProof(digest, root) : null;
}

export interface BitcoinCheck { height: number; time: string; verified: boolean }

/**
 * Pide a los calendarios las partes completadas de la prueba y comprueba
 * cada atestación de Bitcoin contra la raíz Merkle del bloque.
 */
export async function upgrade(file: Uint8Array, blockInfo = mempoolBlock): Promise<{ file: Uint8Array; bitcoin: BitcoinCheck | null; changed: boolean }> {
  const { digest, timestamp } = await parseProof(file);
  let changed = false;
  for (const { msg, att, node } of attestations(timestamp)) {
    if (att.tag !== TAG_PENDING) continue;
    let uri = "";
    try { uri = dec.decode(new Reader(att.payload).varbytes(1000)); } catch { continue; }
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._\/-]*)?$/.test(uri)) continue;
    try {
      const res = await fetch(uri.replace(/\/$/, "") + "/timestamp/" + toHex(msg), { headers: HEADERS, signal: AbortSignal.timeout(15000) });
      if (res.status !== 200) continue;
      const t = await readTimestamp(new Reader(new Uint8Array(await res.arrayBuffer())), msg);
      const before = serializeProof(digest, timestamp).length;
      merge(node, t);
      if (serializeProof(digest, timestamp).length !== before) changed = true;
    } catch (e) {
      console.warn("upgrade", uri, (e as Error).message);
    }
  }
  let bitcoin: BitcoinCheck | null = null;
  for (const { msg, att } of attestations(timestamp)) {
    if (att.tag !== TAG_BITCOIN) continue;
    const height = readVaruint(att.payload);
    const block = await blockInfo(height).catch(() => null);
    const verified = !!block && block.merkleRoot === toHex(msg.slice().reverse());
    const candidate = { height, time: block ? new Date(block.time * 1000).toISOString() : "", verified };
    if (!bitcoin || (verified && (!bitcoin.verified || height < bitcoin.height))) bitcoin = candidate;
  }
  return { file: serializeProof(digest, timestamp), bitcoin, changed };
}

async function mempoolBlock(height: number): Promise<{ merkleRoot: string; time: number }> {
  const h = await fetch(`https://mempool.space/api/block-height/${height}`, { signal: AbortSignal.timeout(10000) });
  if (!h.ok) throw new Error("bloque no encontrado");
  const hash = (await h.text()).trim();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("hash inválido");
  const b = await fetch(`https://mempool.space/api/block/${hash}`, { signal: AbortSignal.timeout(10000) });
  if (!b.ok) throw new Error("bloque no encontrado");
  const j = await b.json();
  return { merkleRoot: String(j.merkle_root), time: Number(j.timestamp) };
}

// ------------------------------------------------------------------ RIPEMD-160
// Solo aparece en pruebas antiguas; WebCrypto no lo incluye.

function ripemd160(msg: Uint8Array): Uint8Array {
  const rl = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12,1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2,4,0,5,9,7,12,2,10,14,1,3,8,11,6,15,13];
  const rr = [5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12,6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13,8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14,12,15,10,4,1,5,8,7,6,2,13,14,0,3,9,11];
  const sl = [11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8,7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5,11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12,9,15,5,11,6,8,13,12,5,12,13,14,11,8,5,6];
  const sr = [8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6,9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5,15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8,8,5,12,9,12,5,14,6,8,13,6,5,15,13,11,11];
  const kl = [0x00000000, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
  const kr = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0x00000000];
  const f = (j: number, x: number, y: number, z: number) =>
    j < 16 ? x ^ y ^ z : j < 32 ? (x & y) | (~x & z) : j < 48 ? (x | ~y) ^ z : j < 64 ? (x & z) | (y & ~z) : x ^ (y | ~z);
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  const len = msg.length;
  const padLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(msg);
  buf[len] = 0x80;
  const bits = len * 8;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, bits >>> 0, true);
  dv.setUint32(padLen - 4, Math.floor(bits / 2 ** 32), true);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  for (let o = 0; o < padLen; o += 64) {
    const X = Array.from({ length: 16 }, (_, i) => dv.getUint32(o + i * 4, true));
    let al = h0, bl = h1, cl = h2, dl = h3, el = h4, ar = h0, br = h1, cr = h2, dr = h3, er = h4;
    for (let j = 0; j < 80; j++) {
      let t = (rotl((al + f(j, bl, cl, dl) + X[rl[j]] + kl[j >> 4]) | 0, sl[j]) + el) | 0;
      al = el; el = dl; dl = rotl(cl, 10); cl = bl; bl = t;
      t = (rotl((ar + f(79 - j, br, cr, dr) + X[rr[j]] + kr[j >> 4]) | 0, sr[j]) + er) | 0;
      ar = er; er = dr; dr = rotl(cr, 10); cr = br; br = t;
    }
    const t = (h1 + cl + dr) | 0;
    h1 = (h2 + dl + er) | 0; h2 = (h3 + el + ar) | 0; h3 = (h4 + al + br) | 0; h4 = (h0 + bl + cr) | 0; h0 = t;
  }
  const out = new DataView(new ArrayBuffer(20));
  [h0, h1, h2, h3, h4].forEach((h, i) => out.setUint32(i * 4, h, true));
  return new Uint8Array(out.buffer);
}

export const _test = { ripemd160, toHex, fromHex, TAG_BITCOIN, TAG_PENDING };
