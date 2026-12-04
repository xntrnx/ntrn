// Seguimiento y administración de pedidos.
//   { action: "track", order_id }                  comprador o administrador
//   { action: "label_url", order_id }              administrador: PDF de la guía
//   { action: "retry_label", order_id, force }     administrador
//   { action: "mark_shipped" | "mark_delivered", order_id }   administrador
//   { action: "cancel", order_id, reason }         administrador: cancela y reembolsa
import { db, dbError, ok, requireAdmin, requireUser } from "../_shared/db.ts";
import { cancel as cancelLabel, orderStatusFor, track } from "../_shared/envia.ts";
import { handler, HttpError, str } from "../_shared/http.ts";
import { createLabel } from "../_shared/labels.ts";
import { stripe } from "../_shared/stripe.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRACK_EVERY_MIN = 30;
const PAID = ["paid", "label_failed", "label_created", "shipped", "delivered"];

// deno-lint-ignore no-explicit-any
async function loadOrder(id: string): Promise<any> {
  if (!UUID.test(id)) throw new HttpError(400, "Pedido inválido.");
  const order = ok(await db().from("orders").select("*").eq("id", id).maybeSingle(), "el pedido");
  if (!order) throw new HttpError(404, "No existe el pedido.");
  return order;
}

async function log(id: string, status: string, note: string) {
  await db().rpc("log_order", { p_order: id, p_status: status, p_note: note });
}

async function isAdmin(userId: string) {
  const { data } = await db().from("profiles").select("is_admin").eq("id", userId).maybeSingle();
  return !!data?.is_admin;
}

// deno-lint-ignore no-explicit-any
async function setStatus(order: any, status: "shipped" | "delivered", note: string) {
  const now = new Date().toISOString();
  const patch = status === "shipped"
    ? { status, shipped_at: order.shipped_at ?? now }
    : { status, delivered_at: order.delivered_at ?? now, shipped_at: order.shipped_at ?? now };
  const updated = ok(await db().from("orders").update(patch).eq("id", order.id).select("*").single(), "el pedido");
  await log(order.id, status, note);
  return updated;
}

Deno.serve(handler(async (req, body) => {
  const action = str(body.action, 20);
  const id = str(body.order_id, 36);

  if (action === "track") {
    const user = await requireUser(req);
    let order = await loadOrder(id);
    const admin = await isAdmin(user.id);
    if (order.buyer_id !== user.id && !admin) throw new HttpError(404, "No existe el pedido.");
    const fresh = order.tracking_checked_at && Date.now() - Date.parse(order.tracking_checked_at) < TRACK_EVERY_MIN * 60_000;
    if (order.tracking_number && ["label_created", "shipped"].includes(order.status) && (!fresh || admin)) {
      try {
        const t = await track(order.tracking_number);
        if (t) {
          order = ok(await db().from("orders").update({
            tracking_status: t.status, tracking_checked_at: new Date().toISOString(),
            track_url: order.track_url || t.trackUrl || null,
          }).eq("id", order.id).select("*").single(), "el pedido");
          const next = orderStatusFor(t.status);
          if (next === "delivered" && order.status !== "delivered") {
            order = await setStatus(order, "delivered", "La paquetería reporta la entrega.");
          } else if (next === "shipped" && order.status === "label_created") {
            order = await setStatus(order, "shipped", "La paquetería recogió el paquete.");
          }
        }
      } catch (e) {
        console.warn("rastreo", (e as Error).message);
      }
    }
    return { status: order.status, tracking_status: order.tracking_status, tracking_number: order.tracking_number, track_url: order.track_url };
  }

  await requireAdmin(req);
  const order = await loadOrder(id);

  if (action === "label_url") {
    if (!order.label_path) throw new HttpError(404, "Este pedido todavía no tiene guía.");
    if (order.label_path.startsWith("https://")) return { url: order.label_path };
    const { data, error } = await db().storage.from("etiquetas").createSignedUrl(order.label_path, 300);
    if (error) throw new HttpError(500, "No se pudo abrir la guía.");
    return { url: data.signedUrl };
  }

  if (action === "retry_label") {
    if (order.status !== "label_failed" && order.status !== "paid") throw new HttpError(409, "Este pedido no necesita guía.");
    return await createLabel(order.id, { force: body.force === true });
  }

  if (action === "mark_shipped") {
    if (order.status !== "label_created") throw new HttpError(409, "Solo un pedido con guía puede marcarse como enviado.");
    return await setStatus(order, "shipped", "Marcado como enviado por el administrador.");
  }

  if (action === "mark_delivered") {
    if (!["label_created", "shipped"].includes(order.status)) throw new HttpError(409, "El pedido no está en camino.");
    return await setStatus(order, "delivered", "Marcado como entregado por el administrador.");
  }

  if (action === "cancel") {
    const reason = str(body.reason, 300) || "Cancelado por el administrador.";
    const notes: string[] = [];
    if (PAID.includes(order.status)) {
      if (!order.stripe_payment_intent) throw new HttpError(409, "El pedido no tiene un pago de Stripe que reembolsar.");
      if (order.tracking_number && order.status === "label_created") {
        try {
          await cancelLabel(order.carrier, order.tracking_number);
          notes.push("Guía cancelada en Envia.");
        } catch (e) {
          notes.push("No se pudo cancelar la guía en Envia (" + (e as Error).message + "); cancélala a mano.");
        }
      } else if (order.tracking_number) {
        notes.push("El paquete ya salió: coordina la devolución con el comprador.");
      }
      const refund = await stripe("refunds", { payment_intent: order.stripe_payment_intent, metadata: { order_id: order.id } },
        { idempotencyKey: `refund-${order.id}` });
      ok(await db().from("orders").update({ refund_id: refund.id }).eq("id", order.id), "el pedido");
      notes.push(`Reembolso ${refund.id} (${refund.status}).`);
      const { data, error } = await db().rpc("release_order", { p_order: order.id, p_status: "refunded", p_note: [reason, ...notes].join(" ") });
      if (error) throw dbError(error);
      return data;
    }
    if (["pending_payment", "awaiting_payment"].includes(order.status)) {
      if (order.stripe_session_id) {
        const s = await stripe(`checkout/sessions/${order.stripe_session_id}`, undefined, { method: "GET" });
        if (s.status === "complete" && s.payment_status === "paid") {
          throw new HttpError(409, "Este pedido ya se pagó; espera a que se confirme y luego reembólsalo.");
        }
        if (s.status === "open") await stripe(`checkout/sessions/${order.stripe_session_id}/expire`, {});
        if (s.payment_intent && order.status === "awaiting_payment") {
          await stripe(`payment_intents/${s.payment_intent}/cancel`, {}).catch(() => notes.push("No se pudo anular la ficha de pago."));
        }
      }
      const { data, error } = await db().rpc("release_order", { p_order: order.id, p_status: "cancelled", p_note: [reason, ...notes].join(" ") });
      if (error) throw dbError(error);
      return data;
    }
    throw new HttpError(409, "Este pedido ya está cerrado.");
  }

  throw new HttpError(400, "Acción desconocida.");
}));
