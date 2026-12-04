// Compra: cotiza el envío, aparta la obra y abre el pago en Stripe.
//   { action: "quote",  work_id, address_id }
//   { action: "start",  work_id, address_id, expected_total }
//   { action: "cancel", order_id }   (el comprador vuelve de Stripe sin pagar)
import { db, dbError, ok, requireUser, siteUrl } from "../_shared/db.ts";
import { EnviaError, pick, rate } from "../_shared/envia.ts";
import { handler, HttpError, str } from "../_shared/http.ts";
import { destinationOf, parcelOf, shippingSettings } from "../_shared/labels.ts";
import { stripe } from "../_shared/stripe.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAY_MINUTES = 31; // Stripe exige al menos 30 minutos.

// deno-lint-ignore no-explicit-any
async function quote(userId: string, email: string, workId: string, addressId: string, mustBeAvailable = true): Promise<any> {
  if (!/^[A-Z0-9-]{3,32}$/.test(workId) || !UUID.test(addressId)) throw new HttpError(400, "Datos incompletos.");
  const client = db();
  const work = ok(await client.from("works").select("*").eq("id", workId).maybeSingle(), "la obra");
  if (!work || (mustBeAvailable && work.status !== "available")) throw new HttpError(409, "Esta obra ya no está disponible.", "OBRA_NO_DISPONIBLE");
  if (!work.price_mxn) throw new HttpError(409, "Esta obra todavía no tiene precio.");
  const address = ok(await client.from("addresses").select("*").eq("id", addressId).eq("user_id", userId).maybeSingle(), "la dirección");
  if (!address) throw new HttpError(400, "Elige una dirección de envío de tu cuenta.");
  const origin = await shippingSettings();
  let r;
  try {
    const rates = await rate(origin, destinationOf({ ship_to: address, buyer_email: email }), parcelOf(work));
    r = pick(rates, origin.preferred_service);
  } catch (e) {
    if (e instanceof EnviaError) {
      console.error("cotización", e.code, e.message);
      if (e.code === "CONFIG") throw new HttpError(503, "Las compras en línea todavía no están activas. Intenta más tarde o escribe al artista.");
      throw new HttpError(502, "No se pudo cotizar el envío a esa dirección. Revisa los datos o intenta más tarde.");
    }
    throw e;
  }
  if (!r) throw new HttpError(422, "La paquetería no tiene servicio a esa dirección.");
  const shipping = Math.ceil(r.price) + (origin.packaging_fee_mxn ?? 0);
  return {
    work, address, insured: origin.insure, carrier: r.carrier, service: r.service,
    quote: {
      price_mxn: work.price_mxn, shipping_mxn: shipping, total_mxn: work.price_mxn + shipping,
      carrier: r.carrier, service: r.service, service_label: r.label, estimate: r.estimate, insured: origin.insure,
    },
  };
}

Deno.serve(handler(async (req, body) => {
  const user = await requireUser(req);
  const client = db();
  const action = str(body.action, 20);

  if (action === "quote") {
    return (await quote(user.id, user.email ?? "", str(body.work_id, 32), str(body.address_id, 36))).quote;
  }

  if (action === "start") {
    await client.rpc("expire_stale_orders");
    const q = await quote(user.id, user.email ?? "", str(body.work_id, 32), str(body.address_id, 36));
    if (Number(body.expected_total) !== q.quote.total_mxn) {
      throw new HttpError(409, "El costo de envío cambió. Revisa el nuevo total.", "PRECIO_CAMBIO");
    }
    const settings = ok(await client.from("shop_settings").select("*").single(), "los ajustes");
    const site = siteUrl(settings);
    const stripeExpires = Math.floor(Date.now() / 1000) + PAY_MINUTES * 60;

    const { data: order, error } = await client.rpc("create_order", {
      p_buyer: user.id, p_work: q.work.id, p_address: q.address.id, p_shipping_mxn: q.quote.shipping_mxn,
      p_carrier: q.carrier, p_service: q.service, p_service_label: q.quote.service_label, p_insured: q.insured,
      // Unos minutos de margen sobre Stripe: el respaldo nunca libera antes que Stripe.
      p_expires: new Date((stripeExpires + 300) * 1000).toISOString(),
    });
    if (error) {
      if (String(error.message).includes("orders_one_live_per_work")) {
        throw new HttpError(409, "Esta obra ya no está disponible.", "OBRA_NO_DISPONIBLE");
      }
      throw dbError(error);
    }

    try {
      const photo = ok(await client.from("work_photos").select("path").eq("work_id", q.work.id).eq("kind", "front").maybeSingle(), "las fotos");
      const image = photo ? client.storage.from("obras").getPublicUrl(photo.path).data.publicUrl : undefined;
      const session = await stripe("checkout/sessions", {
        mode: "payment",
        locale: "es-419",
        client_reference_id: order.id,
        customer_email: user.email,
        expires_at: stripeExpires,
        metadata: { order_id: order.id, work_id: q.work.id },
        payment_intent_data: {
          description: `Pedido ${order.number} · ${q.work.id} · ${q.work.title}`,
          metadata: { order_id: order.id, work_id: q.work.id },
        },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "mxn", unit_amount: q.work.price_mxn * 100,
              product_data: {
                name: `${q.work.title} — ${settings.artist_name}`.slice(0, 250),
                description: `${q.work.id}. Obra original con certificado de autenticidad firmado.`,
                ...(image ? { images: [image] } : {}),
              },
            },
          },
          {
            quantity: 1,
            price_data: {
              currency: "mxn", unit_amount: q.quote.shipping_mxn * 100,
              product_data: { name: `Envío asegurado ${q.carrier.toUpperCase()} ${q.quote.service_label}`.slice(0, 250) },
            },
          },
        ],
        success_url: `${site}cuenta.html?pedido=${order.id}`,
        cancel_url: `${site}work.html?id=${encodeURIComponent(q.work.id)}&pedido=${order.id}&cancelado=1`,
      }, { idempotencyKey: `checkout-${order.id}` });
      ok(await client.from("orders").update({ stripe_session_id: session.id }).eq("id", order.id), "el pedido");
      return { url: session.url, order_id: order.id };
    } catch (e) {
      await client.rpc("release_order", { p_order: order.id, p_status: "cancelled", p_note: "No se pudo abrir el pago." });
      throw e;
    }
  }

  if (action === "cancel") {
    const id = str(body.order_id, 36);
    if (!UUID.test(id)) throw new HttpError(400, "Pedido inválido.");
    const order = ok(await client.from("orders").select("*").eq("id", id).eq("buyer_id", user.id).maybeSingle(), "el pedido");
    if (!order) throw new HttpError(404, "No existe el pedido.");
    if (order.status !== "pending_payment") return { status: order.status };
    if (order.stripe_session_id) {
      const s = await stripe(`checkout/sessions/${order.stripe_session_id}`, undefined, { method: "GET" });
      if (s.status === "complete") return { status: order.status }; // ya pagó: el aviso llegará
      if (s.status === "open") await stripe(`checkout/sessions/${order.stripe_session_id}/expire`, {});
    }
    const { data, error } = await client.rpc("release_order", { p_order: id, p_status: "cancelled", p_note: "El comprador canceló el pago." });
    if (error) throw dbError(error);
    return { status: data.status };
  }

  throw new HttpError(400, "Acción desconocida.");
}));
