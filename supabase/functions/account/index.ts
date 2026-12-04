// Cuenta del comprador.
//   { action: "zip_lookup", cp }           datos del código postal (estado, ciudad, colonias)
//   { action: "save_address", address }    valida contra el código postal y guarda
//   { action: "digital_url", work_id }     enlace temporal a la versión digital (solo el poseedor)
import { db, ok, requireUser } from "../_shared/db.ts";
import { zipLookup } from "../_shared/envia.ts";
import { handler, HttpError, str } from "../_shared/http.ts";

const MAX_ADDRESSES = 10;
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

Deno.serve(handler(async (req, body) => {
  const user = await requireUser(req);
  const client = db();
  const action = str(body.action, 20);

  if (action === "zip_lookup") {
    const info = await zipLookup(str(body.cp, 5));
    if (!info) throw new HttpError(404, "Ese código postal no existe.");
    return info;
  }

  if (action === "save_address") {
    const a = body.address ?? {};
    const addr = {
      user_id: user.id,
      recipient: str(a.recipient, 120), phone: str(a.phone, 20), street: str(a.street, 120),
      number: str(a.number, 20), interior: str(a.interior, 20), district: str(a.district, 120),
      city: str(a.city, 120), state: str(a.state, 2).toUpperCase(), postal_code: str(a.postal_code, 5),
      reference: str(a.reference, 200),
    };
    if (addr.recipient.length < 3) throw new HttpError(400, "Escribe el nombre de quien recibe.");
    if (!/^\+?[0-9 ()-]{10,20}$/.test(addr.phone) || addr.phone.replace(/\D/g, "").length < 10) {
      throw new HttpError(400, "Escribe un teléfono de 10 dígitos.");
    }
    if (addr.street.length < 2 || !addr.number) throw new HttpError(400, "Escribe la calle y el número exterior.");
    const info = await zipLookup(addr.postal_code);
    if (!info) throw new HttpError(400, "Ese código postal no existe.");
    if (info.state !== addr.state) throw new HttpError(400, "El estado no corresponde al código postal.");
    const colonia = info.suburbs.find((s) => norm(s) === norm(addr.district));
    if (!colonia) throw new HttpError(400, "Elige una colonia de la lista del código postal.");
    addr.district = colonia;
    if (!addr.city) addr.city = info.city;
    if (addr.city.length < 2) throw new HttpError(400, "Escribe la ciudad o municipio.");

    const { count } = await client.from("addresses").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    if ((count ?? 0) >= MAX_ADDRESSES) throw new HttpError(400, "Tienes demasiadas direcciones guardadas. Borra alguna.");
    const { data, error } = await client.from("addresses").insert(addr).select("*").single();
    if (error) {
      console.error(error);
      throw new HttpError(400, "Revisa los datos de la dirección.");
    }
    return data;
  }

  if (action === "digital_url") {
    const workId = str(body.work_id, 32);
    const priv = ok(await client.from("work_private").select("digital_path, holder_user_id").eq("work_id", workId).maybeSingle(), "la obra");
    if (!priv || priv.holder_user_id !== user.id) throw new HttpError(403, "Solo el propietario de la obra puede descargarla.");
    if (!priv.digital_path) throw new HttpError(404, "Esta obra no tiene versión digital.");
    const work = ok(await client.from("works").select("digital_name").eq("id", workId).single(), "la obra");
    const { data, error } = await client.storage.from("digital").createSignedUrl(priv.digital_path, 600, {
      download: work?.digital_name || true,
    });
    if (error) throw new HttpError(500, "No se pudo preparar la descarga.");
    return { url: data.signedUrl };
  }

  throw new HttpError(400, "Acción desconocida.");
}));
