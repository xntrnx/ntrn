// Certificados: emisión (firmados por el artista en su navegador) y sello en Bitcoin.
//   { action: "issue", work_id, record }   administrador
//   { action: "stamp", code }              administrador: vuelve a sellar si falló
//   { action: "ots_upgrade", code }        público: completa la prueba de Bitcoin (máx. 1 vez por hora)
import {
  b64ToBytes, bytesToB64, canonicalString, fingerprint, hex, omit, SCHEMA, verifySignature,
} from "../_shared/cert.ts";
import { db, ok, requireAdmin } from "../_shared/db.ts";
import { handler, HttpError, str } from "../_shared/http.ts";
import { stamp, upgrade } from "../_shared/ots.ts";

const CHECK_EVERY_MIN = 60;
const CODE = /^[a-f0-9]{16}$/;

// deno-lint-ignore no-explicit-any
async function stampCertificate(cert: any) {
  const file = await stamp(await fingerprint(cert.record));
  const patch = file
    ? { ots_proof: bytesToB64(file), ots_status: "pending", ots_checked_at: new Date().toISOString() }
    : { ots_status: "failed", ots_checked_at: new Date().toISOString() };
  return ok(await db().from("certificates").update(patch).eq("id", cert.id).select("*").single(), "el certificado");
}

// deno-lint-ignore no-explicit-any
const publicView = (c: any) => ({
  code: c.code, work_id: c.work_id, revision: c.revision, fingerprint: c.fingerprint,
  ots_status: c.ots_status, ots_block: c.ots_block, ots_block_time: c.ots_block_time, ots_proof: c.ots_proof,
});

function mexicoDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(d);
}

Deno.serve(handler(async (req, body) => {
  const action = str(body.action, 20);
  const client = db();

  if (action === "ots_upgrade") {
    const code = str(body.code, 16);
    if (!CODE.test(code)) throw new HttpError(400, "Código inválido.");
    let cert = ok(await client.from("certificates").select("*").eq("code", code).maybeSingle(), "el certificado");
    if (!cert) throw new HttpError(404, "No existe el certificado.");
    const recent = cert.ots_checked_at && Date.now() - Date.parse(cert.ots_checked_at) < CHECK_EVERY_MIN * 60_000;
    if (cert.ots_status === "pending" && cert.ots_proof && !recent) {
      const r = await upgrade(b64ToBytes(cert.ots_proof));
      const patch: Record<string, unknown> = { ots_checked_at: new Date().toISOString() };
      if (r.changed) patch.ots_proof = bytesToB64(r.file);
      if (r.bitcoin?.verified) {
        patch.ots_status = "confirmed";
        patch.ots_block = r.bitcoin.height;
        patch.ots_block_time = r.bitcoin.time || null;
      }
      cert = ok(await client.from("certificates").update(patch).eq("id", cert.id).select("*").single(), "el certificado");
    }
    return publicView(cert);
  }

  await requireAdmin(req);

  if (action === "stamp") {
    const cert = ok(await client.from("certificates").select("*").eq("code", str(body.code, 16)).maybeSingle(), "el certificado");
    if (!cert) throw new HttpError(404, "No existe el certificado.");
    if (cert.ots_status === "pending" || cert.ots_status === "confirmed") return publicView(cert);
    return publicView(await stampCertificate(cert));
  }

  if (action === "issue") {
    const workId = str(body.work_id, 32);
    // deno-lint-ignore no-explicit-any
    const record = body.record as any;
    const c = record?.certificate;
    const sig = record?.signature;
    if (!c || typeof c !== "object" || !sig || typeof sig !== "object") throw new HttpError(400, "Falta el certificado firmado.");
    if (Object.keys(record).length !== 2 || Object.keys(sig).sort().join() !== "alg,publicKey,value" || sig.alg !== "Ed25519") {
      throw new HttpError(400, "El formato de la firma no es válido.");
    }
    if (c.schema !== SCHEMA || c.id !== workId) throw new HttpError(400, "El certificado no corresponde a esta obra.");
    if (!CODE.test(String(c.code))) throw new HttpError(400, "El código del certificado no es válido.");
    if (![mexicoDate(-1), mexicoDate(0), mexicoDate(1)].includes(c.issued)) {
      throw new HttpError(400, "La fecha del certificado no es de hoy. Prepáralo de nuevo.");
    }

    // El certificado debe describir la obra exactamente como está en la base.
    const { data: draft, error } = await client.rpc("certificate_draft", { p_work: workId });
    if (error) throw new HttpError(400, error.message);
    let same = false;
    try {
      same = canonicalString(omit(draft, "code", "issued")) === canonicalString(omit(c, "code", "issued"));
    } catch {
      throw new HttpError(400, "El certificado contiene valores no permitidos.");
    }
    if (!same) throw new HttpError(409, "La obra cambió después de preparar el certificado. Prepáralo y fírmalo de nuevo.", "BORRADOR_VIEJO");

    const key = ok(await client.from("signing_keys").select("*").eq("public_key", String(sig.publicKey)).maybeSingle(), "las llaves");
    if (!key || key.status !== "active") throw new HttpError(403, "Esa llave de firma no es la llave activa del sitio.");
    if (!(await verifySignature(c, key.public_key, String(sig.value)))) throw new HttpError(400, "La firma no es válida.");

    const clean = { certificate: c, signature: { alg: "Ed25519", publicKey: key.public_key, value: String(sig.value) } };
    const fp = hex(await fingerprint(clean));
    const { data: cert, error: insErr } = await client.rpc("insert_certificate", {
      p_work: workId, p_record: clean, p_fingerprint: fp, p_public_key: key.public_key,
    });
    if (insErr) {
      if (/duplicate|unique/i.test(insErr.message)) throw new HttpError(409, "Ese certificado ya se emitió.");
      throw new HttpError(409, insErr.message);
    }
    return publicView(await stampCertificate(cert));
  }

  throw new HttpError(400, "Acción desconocida.");
}));
