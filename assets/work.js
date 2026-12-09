/* work.js: una obra. Fotografías, ficha, certificado y compra. */
(async function () {
  "use strict";
  const { h, clear, $ } = G;
  const s = await G.mountChrome("works");
  const root = $("work");
  const id = G.param("id");
  const here = "work.html?id=" + encodeURIComponent(id || "");

  function fail(msg) {
    G.fill(root, h("p", { class: "note" }, msg, " ", h("a", { href: "index.html" }, "Volver a las obras")));
  }
  if (!id || !/^[A-Z0-9-]{3,32}$/.test(id)) return fail("No se encontró la obra.");

  // El comprador volvió de Stripe sin pagar: se libera la obra de inmediato.
  let cancelNote = null;
  if (G.param("cancelado") && G.param("pedido")) {
    try {
      await G.call("checkout", { action: "cancel", order_id: G.param("pedido") });
      cancelNote = "Cancelaste el pago. No se hizo ningún cargo.";
    } catch (e) { /* el aviso de Stripe la libera de todos modos */ }
    history.replaceState(null, "", here);
  }

  const r = await G.sb.from("works").select("*, work_photos(path, kind, position)").eq("id", id).maybeSingle();
  if (r.error || !r.data) return fail("No se encontró la obra.");
  const w = r.data;
  document.title = w.title + (s.artist_name ? ", " + s.artist_name : "") + " · " + G.siteName(s);

  /* ---------- fotografías ---------- */

  const photos = (w.work_photos || []).slice().sort((a, b) => a.position - b.position);
  const images = photos.map((p) => ({ src: G.photoUrl(p.path), label: G.PHOTO_LABEL[p.kind] || "" })).filter((i) => i.src);
  const main = h("img", { alt: w.title, decoding: "async" });
  const lightbox = $("lightbox"), lightboxImg = $("lightbox-img");
  let current = 0;
  const thumbs = images.length > 1
    ? h("div", { class: "work-thumbs" }, images.map((img, i) =>
        h("button", { type: "button", "aria-label": img.label + " (" + (i + 1) + " de " + images.length + ")", onclick: () => show(i) },
          h("img", { src: img.src, alt: "", loading: "lazy" }))))
    : null;
  function show(i) {
    current = i;
    main.src = images[i].src;
    main.alt = w.title + (images[i].label ? " · " + images[i].label : "");
    if (thumbs) [...thumbs.children].forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
  }
  $("lightbox-close").addEventListener("click", () => lightbox.close());
  lightbox.addEventListener("click", (e) => { if (e.target === lightbox || e.target === lightboxImg) lightbox.close(); });
  const media = h("div", { class: "work-media" },
    images.length
      ? h("button", { type: "button", class: "work-image", "aria-label": "Ampliar imagen", onclick: () => {
          lightboxImg.src = images[current].src; lightboxImg.alt = main.alt; lightbox.showModal();
        } }, main)
      : h("p", { class: "note" }, "Sin fotografías todavía."),
    thumbs);
  if (images.length) show(0);

  /* ---------- certificado ---------- */

  const certLine = h("p", { class: "cert-line" });
  const cr = await G.sb.from("certificates").select("code, revision, fingerprint, ots_status, ots_block")
    .eq("work_id", id).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (cr.data) {
    const c = cr.data;
    G.add(certLine, 
      h("a", { href: "verify.html?c=" + c.code }, "Certificado de autenticidad"),
      h("span", { class: "cert-state" }, " · revisión " + c.revision + " · huella " + G.shortPrint(c.fingerprint)),
      h("br"),
      h("span", { class: "cert-state" }, c.ots_status === "confirmed"
        ? "Sellado en Bitcoin, bloque " + c.ots_block
        : c.ots_status === "pending" ? "Sello en Bitcoin en proceso" : ""));
  } else {
    G.add(certLine, h("span", { class: "cert-state" }, "Certificado en preparación."));
  }

  /* ---------- compra ---------- */

  const acquire = h("div", { class: "acquire", "aria-live": "polite" });
  const contactLink = s.contact_email ? [" ", h("a", { href: "mailto:" + s.contact_email + "?subject=" + encodeURIComponent(w.title + " (" + w.id + ")") }, "Escribir al estudio")] : null;

  async function renderAcquire() {
    clear(acquire);
    G.add(acquire, h("p", { class: "price" }, w.status === "available" ? G.money(w.price_mxn) : G.WORK_STATUS[w.status] || ""));
    if (cancelNote) G.add(acquire, h("p", { class: "msg" }, cancelNote));

    if (w.status !== "available") {
      G.add(acquire, h("p", { class: "fine" },
        w.status === "sold" ? "Esta obra ya forma parte de una colección." :
        w.status === "reserved" ? "Alguien está completando la compra de esta obra. Si el pago no se concreta, volverá a estar disponible." :
        "Esta obra no está a la venta.", contactLink));
      return;
    }

    const sess = await G.session();
    if (!sess) {
      G.add(acquire, 
        h("a", { class: "btn", href: "cuenta.html?next=" + encodeURIComponent(here) }, "Comprar"),
        h("p", { class: "fine" }, "Para comprar, inicia sesión o crea tu cuenta. Envío asegurado a cualquier punto de México."));
      return;
    }

    const p = await G.profile();
    const addrs = (await G.sb.from("addresses").select("*").order("created_at", { ascending: false })).data || [];
    const missing = [];
    if (!p || !p.full_name || !p.phone) missing.push("tu nombre y teléfono");
    if (!p || !p.privacy_accepted_at) missing.push("aceptar el aviso de privacidad");
    if (!addrs.length) missing.push("una dirección de envío en México");
    if (missing.length) {
      G.add(acquire, 
        h("p", { class: "fine" }, "Antes de comprar, completa en tu cuenta: " + missing.join(", ") + "."),
        h("div", { class: "actions" }, h("a", { class: "btn", href: "cuenta.html?next=" + encodeURIComponent(here) }, "Completar mi cuenta")));
      return;
    }

    const select = h("select", { id: "address" }, addrs.map((a) => h("option", { value: a.id },
      `${a.recipient} · ${a.street} ${a.number}${a.interior ? " int. " + a.interior : ""}, ${a.district}, ${a.city}, CP ${a.postal_code}`)));
    const quoteBox = h("div", { class: "quote" });
    const quoteBtn = h("button", { type: "button", class: "btn secondary" }, "Calcular envío");
    const payBtn = h("button", { type: "button", class: "btn", hidden: true }, "Pagar con tarjeta");
    let quote = null;

    function showQuote(q) {
      quote = q;
      G.fill(quoteBox, h("dl", { class: "facts totals" },
        h("dt", null, "Obra"), h("dd", null, G.money(q.price_mxn)),
        h("dt", null, "Envío"), h("dd", null, G.money(q.shipping_mxn),
          h("span", { class: "fine block" }, q.carrier.toUpperCase() + " " + q.service_label +
            (q.estimate ? " · " + q.estimate : "") + (q.insured ? " · asegurado por el valor de la obra" : ""))),
        h("dt", null, "Total"), h("dd", { class: "total" }, G.money(q.total_mxn))));
      payBtn.hidden = false;
      quoteBtn.hidden = true;
    }

    select.addEventListener("change", () => { quote = null; clear(quoteBox); payBtn.hidden = true; quoteBtn.hidden = false; });
    quoteBtn.addEventListener("click", () => G.busy(quoteBtn, async () => {
      showQuote(await G.call("checkout", { action: "quote", work_id: id, address_id: select.value }));
    }, "Cotizando…"));
    payBtn.addEventListener("click", () => G.busy(payBtn, async () => {
      try {
        const res = await G.call("checkout", { action: "start", work_id: id, address_id: select.value, expected_total: quote.total_mxn });
        if (!/^https:\/\/checkout\.stripe\.com\//.test(res.url || "")) throw new Error("No se pudo abrir la página de pago.");
        location.href = res.url;
        await new Promise(() => {}); // deja el botón deshabilitado mientras se abre Stripe
      } catch (e) {
        if (e.code === "PRECIO_CAMBIO") {
          showQuote(await G.call("checkout", { action: "quote", work_id: id, address_id: select.value }));
        } else if (e.code === "OBRA_NO_DISPONIBLE") {
          setTimeout(() => location.reload(), 1500);
        }
        throw e;
      }
    }, "Abriendo el pago…"));

    G.add(acquire, 
      h("label", { class: "field" }, h("span", null, "Enviar a"), select),
      h("p", { class: "fine tight" }, h("a", { href: "cuenta.html?next=" + encodeURIComponent(here) + "#direcciones" }, "Agregar otra dirección")),
      quoteBox,
      h("div", { class: "actions" }, quoteBtn, payBtn),
      h("p", { class: "fine" },
        "Pagas en la página segura de Stripe; este sitio nunca ve los datos de tu tarjeta. ",
        "La obra queda apartada para ti mientras completas el pago (30 minutos). ",
        "Al confirmarse el pago se genera la guía de envío. La obra llega con su certificado de autenticidad y queda registrada a tu nombre en tu cuenta. ",
        h("a", { href: "legal.html#terminos" }, "Términos de venta")));
  }

  /* ---------- ficha ---------- */

  const facts = [
    ["Artista", s.artist_name], ["Año", w.year], ["Técnica", w.medium], ["Medidas", w.dimensions],
    ["Edición", w.edition], ["Referencia", w.id],
    w.digital_sha256 ? ["Versión digital", "Incluida: se entrega al propietario"] : null,
  ].filter((x) => x && x[1]);

  G.fill(root, 
    media,
    h("div", { class: "work-info" },
      h("p", { class: "label" }, s.artist_name || ""),
      h("h1", null, h("em", null, w.title), w.year ? ", " + w.year : ""),
      h("dl", { class: "facts" }, facts.map(([k, v]) => [h("dt", null, k), h("dd", null, String(v))])),
      w.description ? h("p", { class: "description" }, w.description) : null,
      acquire,
      certLine),
    h("nav", { class: "adjacent", "aria-label": "Navegación" }, h("a", { href: "index.html" }, h("span", { class: "label" }, "Volver"), h("em", null, "Todas las obras")), h("span")));
  await renderAcquire();
})();
