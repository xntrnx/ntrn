// Generación de la guía de un pedido pagado. La usan el aviso de Stripe (en
// segundo plano, apenas se confirma el pago) y el panel (reintento manual).
import { db, ok } from "./db.ts";
import { EnviaError, generate, type Destination, type Origin, type Parcel } from "./envia.ts";

const LOCK_MINUTES = 10;

// deno-lint-ignore no-explicit-any
export function destinationOf(order: any): Destination {
  const s = order.ship_to ?? {};
  return {
    recipient: s.recipient, phone: s.phone, email: order.buyer_email, street: s.street, number: s.number,
    interior: s.interior ?? "", district: s.district, city: s.city, state: s.state, postal_code: s.postal_code,
    reference: s.reference ?? "",
  };
}

// deno-lint-ignore no-explicit-any
export function parcelOf(work: any): Parcel {
  return {
    price_mxn: work.price_mxn, weight_kg: Number(work.weight_kg),
    length_cm: work.length_cm, width_cm: work.width_cm, height_cm: work.height_cm,
  };
}

export async function shippingSettings(): Promise<Origin & { packaging_fee_mxn: number }> {
  return ok(await db().from("shipping_settings").select("*").single(), "los ajustes de envío") as Origin & { packaging_fee_mxn: number };
}

async function log(orderId: string, status: string, note: string) {
  await db().rpc("log_order", { p_order: orderId, p_status: status, p_note: note });
}

/**
 * Genera la guía si el pedido está pagado y sin guía. Un candado en la fila
 * (label_attempted_at) evita generar dos guías si llegan avisos repetidos.
 * Devuelve el pedido actualizado.
 */
export async function createLabel(orderId: string, opts: { force?: boolean } = {}) {
  const client = db();
  const current = ok(await client.from("orders").select("*").eq("id", orderId).single(), "el pedido");
  if (!["paid", "label_failed"].includes(current.status) || current.tracking_number) return current;
  // Si Envia no respondió, la guía pudo crearse y cobrarse: solo se reintenta
  // cuando el administrador lo pide después de revisar en Envia.
  if (!opts.force && String(current.label_error ?? "").startsWith("[incierto]")) return current;

  const since = new Date(Date.now() - (opts.force ? 1 : LOCK_MINUTES) * 60_000).toISOString();
  const locked = ok(await client.from("orders")
    .update({ label_attempted_at: new Date().toISOString(), label_error: null })
    .eq("id", orderId).in("status", ["paid", "label_failed"]).is("tracking_number", null)
    .or(`label_attempted_at.is.null,label_attempted_at.lt."${since}"`)
    .select("*"), "el pedido");
  if (!locked?.length) return current; // otro proceso la está generando
  const order = locked[0];
  try {
    const work = ok(await client.from("works").select("*").eq("id", order.work_id).single(), "la obra");
    const origin = await shippingSettings();
    const label = await generate({ ...origin, insure: order.insured }, destinationOf(order), parcelOf(work), order.service);

    // Guarda una copia del PDF: el enlace de Envia puede caducar.
    let labelPath = label.label;
    try {
      const pdf = await fetch(label.label, { signal: AbortSignal.timeout(20000) });
      if (pdf.ok) {
        const bytes = new Uint8Array(await pdf.arrayBuffer());
        const path = `${order.id}.pdf`;
        const up = await client.storage.from("etiquetas").upload(path, bytes, { contentType: "application/pdf", upsert: true });
        if (!up.error) labelPath = path;
      }
    } catch (e) {
      console.warn("pdf de la guía", (e as Error).message);
    }

    const updated = ok(await client.from("orders").update({
      status: "label_created", tracking_number: label.trackingNumber, track_url: label.trackUrl || null,
      label_path: labelPath, label_cost_mxn: label.price || null, label_error: null,
      carrier: label.carrier, service: label.service,
    }).eq("id", order.id).select("*").single(), "el pedido");
    await log(order.id, "label_created", `Guía ${label.carrier.toUpperCase()} ${label.trackingNumber} (${label.service}).`);
    return updated;
  } catch (e) {
    const uncertain = e instanceof EnviaError && e.uncertain;
    const message = (uncertain ? "[incierto] " : "") + ((e as Error).message || "Error desconocido.");
    console.error("guía", order.id, message);
    const updated = ok(await client.from("orders").update({ status: "label_failed", label_error: message.slice(0, 500) })
      .eq("id", order.id).select("*").single(), "el pedido");
    await log(order.id, "label_failed", uncertain
      ? "Envia no respondió a tiempo. Revisa en Envia si la guía se creó antes de reintentar."
      : "No se pudo generar la guía: " + message);
    return updated;
  }
}
