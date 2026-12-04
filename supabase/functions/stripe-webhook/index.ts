// Aviso de Stripe: confirma pagos y dispara la guía de envío.
//
// En Stripe: Developers → Webhooks → Add endpoint
//   URL: https://<proyecto>.supabase.co/functions/v1/stripe-webhook
//   Eventos: checkout.session.completed, checkout.session.async_payment_succeeded,
//            checkout.session.async_payment_failed, checkout.session.expired
// El secreto del endpoint (whsec_…) va en STRIPE_WEBHOOK_SECRET.
import { db } from "../_shared/db.ts";
import { createLabel } from "../_shared/labels.ts";
import { stripe, verifyStripeSignature } from "../_shared/stripe.ts";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
function background(p: Promise<unknown>) {
  const safe = p.catch((e) => console.error("segundo plano", e));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(safe);
}

// deno-lint-ignore no-explicit-any
async function rpc(fn: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw new Error(fn + ": " + error.message);
  return data;
}

// deno-lint-ignore no-explicit-any
async function handle(event: any): Promise<string> {
  const s = event?.data?.object;
  if (!s || s.object !== "checkout.session") return "ignorado";
  const orderId = s.metadata?.order_id ?? s.client_reference_id;
  if (!orderId || !/^[0-9a-f-]{36}$/.test(orderId)) return "sin pedido";

  const { data: order, error } = await db().from("orders").select("*").eq("id", orderId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) return "pedido desconocido";
  if (order.stripe_session_id && order.stripe_session_id !== s.id) return "sesión distinta";

  const paid = async () => {
    // El cobro debe coincidir con el pedido.
    if (s.currency !== "mxn" || Number(s.amount_total) !== order.total_mxn * 100) {
      await rpc("log_order", { p_order: order.id, p_status: order.status,
        p_note: `ALERTA: Stripe cobró ${s.amount_total} ${s.currency}; el pedido es de ${order.total_mxn * 100} mxn. Revisar a mano.` });
      return "monto distinto";
    }
    const updated = await rpc("mark_order_paid", { p_order: order.id, p_payment_intent: String(s.payment_intent ?? "") });
    if (!["paid", "label_failed", "label_created", "shipped", "delivered"].includes(updated.status)) {
      // El pago llegó para un pedido ya cerrado (la obra pudo liberarse): se devuelve.
      if (s.payment_intent) {
        const refund = await stripe("refunds", { payment_intent: s.payment_intent, reason: "requested_by_customer",
          metadata: { order_id: order.id } }, { idempotencyKey: `late-${order.id}` });
        await db().from("orders").update({ refund_id: refund.id }).eq("id", order.id);
      }
      await rpc("log_order", { p_order: order.id, p_status: updated.status,
        p_note: "El pago llegó después de cerrar el pedido; se reembolsó automáticamente." });
      return "pago tardío reembolsado";
    }
    background(createLabel(order.id));
    return "pagado";
  };

  switch (event.type) {
    case "checkout.session.completed":
      if (s.payment_status === "paid" || s.payment_status === "no_payment_required") return paid();
      await rpc("mark_order_awaiting", { p_order: order.id });
      return "esperando pago";
    case "checkout.session.async_payment_succeeded":
      return paid();
    case "checkout.session.async_payment_failed":
      await rpc("release_order", { p_order: order.id, p_status: "cancelled", p_note: "El pago en efectivo no se completó." });
      return "pago fallido";
    case "checkout.session.expired":
      await rpc("release_order", { p_order: order.id, p_status: "expired", p_note: "La sesión de pago venció sin pago." });
      return "vencido";
  }
  return "ignorado";
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "Método no permitido." });
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
  const raw = await req.text();
  if (!(await verifyStripeSignature(raw, req.headers.get("Stripe-Signature"), secret))) {
    return reply(400, { error: "Firma inválida." });
  }
  try {
    const result = await handle(JSON.parse(raw));
    return reply(200, { received: true, result });
  } catch (e) {
    console.error("stripe-webhook", e);
    // 500: Stripe vuelve a intentar más tarde. Todas las transiciones son idempotentes.
    return reply(500, { error: "No se pudo procesar el aviso." });
  }
});
