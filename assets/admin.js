/* admin.js: panel del administrador. Pedidos, registro y transferencias,
   llave de firma y ajustes. El editor de obras está en admin-works.js. */
(async function () {
  "use strict";
  const { h, clear, $, sb } = G;
  const settings = await G.mountChrome("admin");
  const root = $("root");
  const te = new TextEncoder();
  const field = (label, control, cls = "") => h("label", { class: "field " + cls }, h("span", null, label), control);

  const p = await G.profile();
  if (!p || !p.is_admin) {
    G.fill(root, h("h1", { class: "page-title" }, "Administración"),
      p ? h("p", { class: "note" }, "Esta cuenta no es de administrador.")
        : h("p", null, h("a", { class: "btn", href: "cuenta.html?next=admin.html" }, "Entrar")));
    return;
  }

  const toastBox = h("p", { class: "msg toast", hidden: true, role: "status" });
  const A = {
    settings, key: null,
    publicBase: () => (/^https:\/\//.test(A.settings.site_url || "") ? A.settings.site_url : G.siteBase()),
    toast(text) { G.message(toastBox, text, "ok toast"); toastBox.scrollIntoView({ block: "nearest" }); },
    route: (keepToast) => route(keepToast),
    sign: (cert) => sign(cert),
  };
  const works = window.AdminWorks(A);

  const TABS = [["obras", "Obras"], ["pedidos", "Pedidos"], ["registro", "Registro"], ["llave", "Llave de firma"], ["ajustes", "Ajustes"]];
  const nav = h("nav", { class: "filter tabs", "aria-label": "Secciones" },
    TABS.map(([k, label]) => h("a", { href: "#" + k, "data-k": k }, label)));
  const view = h("div");
  const keyState = h("p", { class: "fine key-state" });
  G.fill(root, h("h1", { class: "page-title" }, "Administración"), keyState, nav, toastBox, view);

  async function route(keepToast) {
    if (!keepToast) G.message(toastBox, "");
    const hash = location.hash.slice(1) || "obras";
    const [tab, arg] = hash.split("=");
    const current = tab === "obra" ? "obras" : tab;
    for (const a of nav.children) a.setAttribute("aria-current", a.dataset.k === current ? "page" : "false");
    renderKeyState();
    G.fill(view, h("p", { class: "note" }, "Cargando…"));
    try {
      if (tab === "obra") await works.edit(view, decodeURIComponent(arg || "nueva"));
      else if (tab === "pedidos") await renderOrders();
      else if (tab === "registro") await renderRegistry();
      else if (tab === "llave") await renderKeys();
      else if (tab === "ajustes") await renderSettings();
      else await works.list(view);
    } catch (e) {
      G.fill(view, h("p", { class: "msg bad" }, e.message || String(e)));
    }
  }
  window.addEventListener("hashchange", () => route());

  /* ================================================================ llave */

  const KEY_FORMAT = "ntrn.signing-key/1";
  const KDF_ITERATIONS = 600000;

  function renderKeyState() {
    G.fill(keyState, A.key
      ? ["Llave de firma abierta: ", h("code", null, G.shortPrint(A.key.fingerprint)), " (solo en esta pestaña; se cierra al salir)."]
      : ["Llave de firma cerrada. ", h("a", { href: "#llave" }, "Ábrela"), " para firmar certificados."]);
  }

  async function wrappingKey(pass, salt, iterations) {
    const base = await crypto.subtle.importKey("raw", te.encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function makeKeyFile(pkcs8, publicKey, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wk = await wrappingKey(pass, salt, KDF_ITERATIONS);
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wk, pkcs8));
    return {
      format: KEY_FORMAT,
      note: "Llave privada de firma, cifrada con tu frase. Guárdala fuera de línea y con respaldo. Nunca la subas a ningún sitio.",
      publicKey,
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations: KDF_ITERATIONS, salt: G.bytesToB64(salt) },
      cipher: { name: "AES-GCM", iv: G.bytesToB64(iv) },
      encryptedKey: G.bytesToB64(enc),
    };
  }
  async function openKeyFile(file, pass) {
    if (!file || file.format !== KEY_FORMAT) throw new Error("Este no es un archivo de llave de firma.");
    let pkcs8;
    try {
      const wk = await wrappingKey(pass, G.b64ToBytes(file.kdf.salt), file.kdf.iterations);
      pkcs8 = await crypto.subtle.decrypt({ name: "AES-GCM", iv: G.b64ToBytes(file.cipher.iv) }, wk, G.b64ToBytes(file.encryptedKey));
    } catch (e) { throw new Error("Frase incorrecta, o el archivo de la llave está dañado."); }
    return useKey(pkcs8, file.publicKey);
  }
  // Carga la llave privada y comprueba que corresponde a la pública.
  async function useKey(pkcs8, publicKey) {
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
    const pub = await crypto.subtle.importKey("raw", G.b64ToBytes(publicKey), { name: "Ed25519" }, false, ["verify"]);
    const probe = crypto.getRandomValues(new Uint8Array(32));
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, probe);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, pub, sig, probe))) throw new Error("El archivo de la llave es inconsistente.");
    A.key = { privateKey, publicKey, fingerprint: await G.keyFingerprint(publicKey) };
    renderKeyState();
  }
  async function registerKey(publicKey) {
    const fingerprint = await G.keyFingerprint(publicKey);
    G.must(await sb.from("signing_keys").update({ status: "retired" }).eq("status", "active"));
    G.must(await sb.from("signing_keys").insert({ public_key: publicKey, fingerprint, status: "active" }));
  }
  async function sign(cert) {
    if (!A.key) throw new Error("Abre primero tu llave de firma.");
    const value = await crypto.subtle.sign({ name: "Ed25519" }, A.key.privateKey, G.signedBytes(cert));
    const signature = { alg: "Ed25519", publicKey: A.key.publicKey, value: G.bytesToB64(new Uint8Array(value)) };
    const v = await G.verifyRecord({ certificate: cert, signature }, await G.keys());
    if (v.state !== "valid") throw new Error(v.code === "unknown-key"
      ? "Esta llave no está registrada en el sitio. Regístrala en la pestaña Llave de firma."
      : "La firma no pasó su propia comprobación. No se emitió nada.");
    if (v.key.status !== "active") throw new Error("Esta llave ya no es la llave activa del sitio.");
    return signature;
  }

  async function renderKeys() {
    const keys = await G.keys();
    const active = keys.find((k) => k.status === "active");
    const file = h("input", { type: "file", accept: ".json,application/json" });
    const pass = h("input", { type: "password", autocomplete: "current-password" });
    const openBtn = h("button", { type: "submit", class: "btn" }, "Abrir llave");
    const p1 = h("input", { type: "password", autocomplete: "new-password", minlength: 12 });
    const p2 = h("input", { type: "password", autocomplete: "new-password", minlength: 12 });
    const newBtn = h("button", { type: "submit", class: "btn" + (active ? " secondary" : "") }, "Crear llave nueva");
    const STATUS = { active: "Activa", retired: "Retirada (sus certificados siguen válidos)", revoked: "Revocada (sus certificados ya no son válidos)" };

    G.fill(view, 
      h("section", { class: "step" }, h("h2", null, "Abrir la llave para firmar"),
        h("p", { class: "fine" }, "La llave privada nunca sale de tu computadora: se descifra en esta pestaña con tu frase y se olvida al cerrarla."),
        h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(openBtn, async () => {
          if (!file.files[0]) throw new Error("Elige el archivo de tu llave.");
          let data;
          try { data = JSON.parse(await file.files[0].text()); } catch (er) { throw new Error("Ese archivo no es una llave de firma."); }
          await openKeyFile(data, pass.value);
          pass.value = "";
          const k = keys.find((x) => x.public_key === A.key.publicKey);
          if (!k) {
            if (confirm("Esta llave no está registrada en el sitio. ¿Registrarla como la llave activa? (la actual quedará retirada)")) await registerKey(A.key.publicKey);
          } else if (k.status !== "active") {
            A.key = null;
            throw new Error("Esa llave está " + (k.status === "revoked" ? "revocada" : "retirada") + " y ya no puede firmar.");
          }
          A.toast("Llave abierta. Ya puedes firmar certificados.");
          await renderKeys();
        }, "Descifrando…"); } },
          h("div", { class: "row" }, field("Archivo de la llave (.json)", file, "grow"), field("Frase", pass, "grow"), openBtn))),
      h("section", { class: "step" }, h("h2", null, "Llaves del sitio"),
        keys.length ? h("table", { class: "table" },
          h("thead", null, h("tr", null, ["Huella", "Estado", "Desde", ""].map((t) => h("th", null, t)))),
          h("tbody", null, keys.sort((a, b) => b.created_at.localeCompare(a.created_at)).map((k) => h("tr", null,
            h("td", null, h("code", null, G.shortPrint(k.fingerprint))),
            h("td", null, STATUS[k.status]),
            h("td", null, G.formatDate(k.created_at)),
            h("td", null, k.status !== "revoked" ? h("button", { type: "button", class: "link-btn danger", onclick: (e) => G.busy(e.target, async () => {
              if (!confirm("¿Revocar esta llave? Todos los certificados firmados con ella aparecerán como NO válidos. Hazlo solo si la llave se perdió o alguien más la tiene.")) return;
              G.must(await sb.from("signing_keys").update({ status: "revoked", revoked_at: new Date().toISOString() }).eq("public_key", k.public_key));
              if (A.key && A.key.publicKey === k.public_key) A.key = null;
              await renderKeys();
            }) }, "Revocar") : null)))))
          : h("p", { class: "note" }, "Todavía no hay llaves. Crea una abajo.")),
      h("section", { class: "step" }, h("h2", null, active ? "Reemplazar la llave" : "Crear la llave de firma"),
        h("p", { class: "fine" }, "Se genera en tu navegador y se descarga cifrada con tu frase. Guarda el archivo y la frase en lugares distintos y haz respaldo: ",
          "si pierdes cualquiera de los dos no podrás firmar más certificados (los ya emitidos siguen siendo válidos)."),
        active ? h("p", { class: "fine" }, "Al crear una nueva, la actual queda retirada: deja de firmar, pero sus certificados siguen siendo válidos.") : null,
        h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(newBtn, async () => {
          if (p1.value.length < 12) throw new Error("Usa una frase de al menos 12 caracteres.");
          if (p1.value !== p2.value) throw new Error("Las dos frases no coinciden.");
          const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
          const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
          const publicKey = G.bytesToB64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
          const fileData = await makeKeyFile(pkcs8, publicKey, p1.value);
          const fp = await G.keyFingerprint(publicKey);
          G.download("llave-de-firma-" + fp.slice(0, 8) + ".json", new Blob([JSON.stringify(fileData, null, 2) + "\n"], { type: "application/json" }));
          await useKey(pkcs8, publicKey);
          await registerKey(publicKey);
          p1.value = p2.value = "";
          A.toast("Llave creada y registrada. Se descargó el archivo: guárdalo con respaldo.");
          await renderKeys();
        }, "Generando…"); } },
          h("div", { class: "row" }, field("Frase (mínimo 12 caracteres)", p1, "grow"), field("Repite la frase", p2, "grow"), newBtn))));
  }

  /* ============================================================== pedidos */

  const ACTIVE = ["pending_payment", "awaiting_payment", "paid", "label_failed", "label_created", "shipped"];

  async function renderOrders() {
    const filter = h("select", null, h("option", { value: "active" }, "En curso"), h("option", { value: "done" }, "Entregados"),
      h("option", { value: "closed" }, "Cerrados sin venta"), h("option", { value: "all" }, "Todos"));
    filter.value = sessionStorage.getItem("ordersFilter") || "active";
    const list = h("div");
    const load = async () => {
      sessionStorage.setItem("ordersFilter", filter.value);
      let q = sb.from("orders").select("*, order_events(status, note, created_at), works(title)").order("created_at", { ascending: false }).limit(200);
      if (filter.value === "active") q = q.in("status", ACTIVE);
      if (filter.value === "done") q = q.eq("status", "delivered");
      if (filter.value === "closed") q = q.in("status", ["expired", "cancelled", "refunded"]);
      const orders = G.must(await q);
      G.fill(list, orders.length ? orders.map((o) => orderCard(o, load)) : h("p", { class: "note" }, "No hay pedidos aquí."));
    };
    filter.addEventListener("change", load);
    G.fill(view, h("div", { class: "toolbar" }, h("h2", { class: "label" }, "Pedidos"), field("Mostrar", filter)), list);
    await load();
  }

  function orderCard(o, reload) {
    const st = o.ship_to || {};
    const act = (label, fn, cls = "btn secondary small") => h("button", { type: "button", class: cls, onclick: (e) => G.busy(e.target, async () => { await fn(); await reload(); }) }, label);
    const paid = ["paid", "label_failed", "label_created", "shipped", "delivered"].includes(o.status);
    const uncertain = String(o.label_error || "").startsWith("[incierto]");
    const actions = [];
    if (["paid", "label_failed"].includes(o.status)) {
      actions.push(act("Generar guía", async () => {
        if (uncertain && !confirm("Envia no respondió en el intento anterior y la guía pudo haberse creado y cobrado.\n\nRevisa primero en tu panel de Envia. ¿Generar otra guía de todos modos?")) return;
        const r = await G.call("orders", { action: "retry_label", order_id: o.id, force: uncertain });
        A.toast(r.status === "label_created" ? "Guía generada: " + r.tracking_number : "No se pudo generar: " + (r.label_error || ""));
      }, "btn small"));
    }
    if (o.label_path) actions.push(act("Descargar guía (PDF)", async () => {
      const { url } = await G.call("orders", { action: "label_url", order_id: o.id });
      window.open(url, "_blank", "noopener");
    }));
    if (["label_created", "shipped"].includes(o.status)) actions.push(act("Actualizar rastreo", () => G.call("orders", { action: "track", order_id: o.id })));
    if (o.status === "label_created") actions.push(act("Marcar como enviado", () => G.call("orders", { action: "mark_shipped", order_id: o.id })));
    if (["label_created", "shipped"].includes(o.status)) actions.push(act("Marcar como entregado", () => G.call("orders", { action: "mark_delivered", order_id: o.id })));
    if (paid && !o.certificate_id) actions.push(h("a", { class: "btn small", href: "#obra=" + o.work_id }, "Emitir certificado al comprador"));
    if (ACTIVE.includes(o.status) || o.status === "delivered") {
      actions.push(act(paid ? "Cancelar y reembolsar" : "Cancelar pedido", async () => {
        const reason = prompt(paid
          ? "Se devolverá el pago completo al comprador y la obra volverá a estar disponible. Motivo:"
          : "Se cancelará el pago pendiente y la obra volverá a estar disponible. Motivo:");
        if (reason === null) return;
        await G.call("orders", { action: "cancel", order_id: o.id, reason });
        A.toast("Pedido cerrado.");
      }, "link-btn danger"));
    }
    const events = (o.order_events || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    return h("article", { class: "order" },
      h("div", { class: "order-top" },
        h("p", null, h("strong", null, "Pedido " + o.number), " · " + G.formatDateTime(o.created_at)),
        h("span", { class: "status" + (o.status === "label_failed" ? " bad" : "") }, G.ORDER_STATUS[o.status])),
      h("div", { class: "order-grid" },
        h("dl", { class: "facts" },
          h("dt", null, "Obra"), h("dd", null, h("a", { href: "#obra=" + o.work_id }, o.works?.title || o.work_id), " · " + o.work_id),
          h("dt", null, "Comprador"), h("dd", null, o.buyer_name, h("span", { class: "fine block" }, o.buyer_email + " · " + o.buyer_phone)),
          h("dt", null, "Enviar a"), h("dd", null, `${st.recipient} · ${st.phone}`, h("span", { class: "fine block" },
            `${st.street} ${st.number}${st.interior ? " int. " + st.interior : ""}, ${st.district}, ${st.city}, ${G.STATES[st.state] || st.state}, CP ${st.postal_code}${st.reference ? ". " + st.reference : ""}`)),
          h("dt", null, "Cobro"), h("dd", null, G.money(o.price_mxn) + " + envío " + G.money(o.shipping_mxn) + " = " + G.money(o.total_mxn)),
          h("dt", null, "Envío"), h("dd", null, o.carrier.toUpperCase() + " " + (o.service_label || o.service) + (o.insured ? " · asegurado" : "") +
            (o.label_cost_mxn ? " · costo de guía " + G.money(o.label_cost_mxn) : "")),
          o.tracking_number ? [h("dt", null, "Guía"), h("dd", null, h("code", null, o.tracking_number), o.tracking_status ? " · " + o.tracking_status : "",
            /^https:\/\//.test(o.track_url || "") ? [" · ", h("a", { href: o.track_url, target: "_blank", rel: "noopener" }, "rastrear")] : null)] : null,
          o.label_error ? [h("dt", null, "Error de guía"), h("dd", { class: "bad" }, o.label_error)] : null,
          o.stripe_payment_intent ? [h("dt", null, "Stripe"), h("dd", { class: "mono" }, o.stripe_payment_intent + (o.refund_id ? " · reembolso " + o.refund_id : ""))] : null),
        h("ol", { class: "timeline" }, events.map((e) => h("li", null, h("time", null, G.formatDateTime(e.created_at)), " ",
          h("strong", null, G.ORDER_STATUS[e.status]), e.note ? " · " + e.note : "")))),
      actions.length ? h("div", { class: "actions" }, actions) : null);
  }

  /* ============================================================= registro */

  async function renderRegistry() {
    const [wr, cr] = await Promise.all([
      sb.from("works").select("id, title, status, holder_label").order("sort_order"),
      sb.from("certificates").select("work_id, revision, code, holder_label, ots_status, ots_block").order("revision", { ascending: false }),
    ]);
    const latest = {};
    for (const c of cr.data || []) latest[c.work_id] ??= c;
    const all = wr.data || [];
    const pending = (cr.data || []).filter((c) => c.ots_status === "pending");

    const workSel = h("select", null, all.filter((w) => w.status !== "reserved").map((w) => h("option", { value: w.id }, w.id + " · " + w.title)));
    const label = h("input", { maxlength: 120, placeholder: "Colección Ruiz, Ciudad de México" });
    const email = h("input", { type: "email", placeholder: "Opcional: si el nuevo dueño tiene cuenta" });
    const date = h("input", { type: "date", value: G.today() });
    const btn = h("button", { type: "submit", class: "btn" }, "Registrar transferencia");
    const stampBtn = h("button", { type: "button", class: "btn secondary" }, "Revisar sellos pendientes (" + pending.length + ")");
    stampBtn.disabled = !pending.length;
    stampBtn.addEventListener("click", () => G.busy(stampBtn, async () => {
      let done = 0;
      for (const c of pending) {
        const r = await G.call("certificates", { action: "ots_upgrade", code: c.code }).catch(() => null);
        if (r && r.ots_status === "confirmed") done++;
      }
      A.toast(done ? done + " certificado(s) ya están confirmados en Bitcoin." : "Ninguno confirmado todavía (puede tardar unas horas; se revisa máximo una vez por hora).");
      await renderRegistry();
    }, "Revisando…"));

    G.fill(view, 
      h("section", null, h("div", { class: "toolbar" }, h("h2", { class: "label" }, "Registro de propiedad"), stampBtn),
        h("table", { class: "table" },
          h("thead", null, h("tr", null, ["Obra", "Estado", "Poseedor actual", "Certificado vigente", "Bitcoin"].map((t) => h("th", null, t)))),
          h("tbody", null, all.map((w) => {
            const c = latest[w.id];
            const holder = w.holder_label || A.settings.artist_name;
            return h("tr", null,
              h("td", null, h("a", { href: "#obra=" + w.id }, h("em", null, w.title)), h("span", { class: "fine block" }, w.id)),
              h("td", null, G.WORK_STATUS[w.status]),
              h("td", null, holder),
              h("td", null, c ? [h("a", { href: "verify.html?c=" + c.code, target: "_blank" }, "Revisión " + c.revision),
                c.holder_label !== holder ? h("span", { class: "fine block bad" }, "A nombre de " + c.holder_label + ": emite una nueva revisión") : null] : "—"),
              h("td", null, c ? (c.ots_status === "confirmed" ? "Bloque " + c.ots_block : c.ots_status === "pending" ? "Pendiente" : "Sin sellar") : "—"));
          })))),
      h("section", { class: "step" }, h("h2", null, "Registrar una transferencia"),
        h("p", { class: "fine" }, "Para ventas o regalos fuera del sitio (reventas entre coleccionistas, herencias). ",
          "Se agrega a la historia pública y cambia el poseedor. Después emite una nueva revisión del certificado a su nombre."),
        h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(btn, async () => {
          if (label.value.trim().length < 3) throw new Error("Escribe cómo debe aparecer el nuevo poseedor.");
          const r = await sb.rpc("record_transfer", {
            p_work: workSel.value, p_label: label.value.trim(), p_user_email: email.value.trim(), p_date: date.value,
            p_event: "Transferida a " + label.value.trim() + ".",
          });
          if (r.error) throw new Error(r.error.message);
          A.toast("Transferencia registrada. Ahora emite la nueva revisión del certificado.");
          location.hash = "#obra=" + workSel.value;
        }); } },
          h("div", { class: "row" }, field("Obra", workSel, "grow"), field("Fecha", date)),
          h("div", { class: "row" }, field("Nuevo poseedor (como aparecerá en público)", label, "grow"), field("Correo de su cuenta", email, "grow")),
          h("div", { class: "actions" }, btn))));
  }

  /* ============================================================== ajustes */

  async function renderSettings() {
    const s = G.must(await sb.from("shop_settings").select("*").single());
    const ship = G.must(await sb.from("shipping_settings").select("*").single());
    const inp = (o, k, attrs = {}) => h("input", { value: o[k] ?? "", ...attrs });
    const f = {
      site_name: inp(s, "site_name", { maxlength: 60 }),
      artist_name: inp(s, "artist_name", { maxlength: 120 }), tagline: inp(s, "tagline", { maxlength: 200 }),
      statement: h("textarea", { rows: 3, maxlength: 1000 }, s.statement || ""),
      contact_email: inp(s, "contact_email", { type: "email" }), contact_phone: inp(s, "contact_phone"),
      instagram: inp(s, "instagram", { placeholder: "sin @" }), location: inp(s, "location"),
      site_url: inp(s, "site_url", { placeholder: G.siteBase() }), id_prefix: inp(s, "id_prefix", { maxlength: 8 }),
    };
    const btn = h("button", { type: "submit", class: "btn" }, "Guardar");
    const origin = G.addressForm({
      recipient: ship.origin_name, phone: ship.origin_phone, postal_code: ship.origin_postal_code, district: ship.origin_district,
      city: ship.origin_city, state: ship.origin_state, street: ship.origin_street, number: ship.origin_number, reference: ship.origin_reference,
    });
    const g = {
      origin_company: inp(ship, "origin_company"), origin_email: inp(ship, "origin_email", { type: "email" }),
      carrier: inp(ship, "carrier"), preferred_service: inp(ship, "preferred_service"),
      insure: h("input", { type: "checkbox", checked: ship.insure }),
      packaging_fee_mxn: inp(ship, "packaging_fee_mxn", { type: "number", min: 0, step: 1 }),
    };
    const shipBtn = h("button", { type: "submit", class: "btn" }, "Guardar envíos");
    G.fill(view, 
      h("section", { class: "step" }, h("h2", null, "Sitio"),
        h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(btn, async () => {
          const row = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()]));
          if (!row.site_name) throw new Error("Escribe el nombre de la galería.");
          row.id_prefix = row.id_prefix.toUpperCase();
          row.instagram = row.instagram.replace(/^@/, "");
          if (row.site_url && !/^https:\/\/\S+$/.test(row.site_url)) throw new Error("La dirección del sitio debe empezar con https://");
          if (row.site_url && !row.site_url.endsWith("/")) row.site_url += "/";
          G.must(await sb.from("shop_settings").update(row).eq("id", true));
          A.settings = { ...A.settings, ...row };
          A.toast("Ajustes guardados. Si cambiaste el nombre del artista, los certificados vigentes quedan desactualizados hasta firmarlos de nuevo.");
        }); } },
          h("div", { class: "row" }, field("Nombre de la galería (cabecera, pie y títulos)", f.site_name, "grow"),
            field("Nombre del artista (va en cada certificado)", f.artist_name, "grow"), field("Prefijo de referencias", f.id_prefix)),
          field("Frase bajo el nombre", f.tagline), field("Texto de presentación", f.statement),
          h("div", { class: "row" }, field("Correo de contacto", f.contact_email, "grow"), field("Teléfono", f.contact_phone), field("Instagram", f.instagram)),
          h("div", { class: "row" }, field("Ubicación del estudio", f.location, "grow"),
            field("Dirección pública del sitio (va en los QR y en los pagos)", f.site_url, "grow")),
          h("div", { class: "actions" }, btn))),
      h("section", { class: "step" }, h("h2", null, "Envíos"),
        h("p", { class: "fine" }, "Dirección desde donde la paquetería recoge las obras. Las guías se generan con Envia.com usando la llave ENVIA_API_TOKEN guardada en Supabase."),
        h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(shipBtn, async () => {
          const a = origin.read();
          if (!a.state || !a.district) throw new Error("Escribe un código postal válido y elige la colonia.");
          if (!a.recipient || !a.phone || !a.street || !a.number) throw new Error("Completa nombre, teléfono, calle y número de la dirección de origen.");
          const fee = Number(g.packaging_fee_mxn.value || 0);
          if (!Number.isInteger(fee) || fee < 0) throw new Error("El cargo de embalaje va en pesos enteros.");
          G.must(await sb.from("shipping_settings").update({
            origin_name: a.recipient, origin_phone: a.phone, origin_postal_code: a.postal_code, origin_district: a.district,
            origin_city: a.city, origin_state: a.state, origin_street: a.street, origin_number: a.number + (a.interior ? " int. " + a.interior : ""),
            origin_reference: a.reference, origin_company: g.origin_company.value.trim(), origin_email: g.origin_email.value.trim(),
            carrier: g.carrier.value.trim().toLowerCase() || "estafeta", preferred_service: g.preferred_service.value.trim() || "express",
            insure: g.insure.checked, packaging_fee_mxn: fee,
          }).eq("id", true));
          A.toast("Datos de envío guardados.");
        }); } },
          origin.node,
          h("div", { class: "row" }, field("Empresa (opcional)", g.origin_company, "grow"), field("Correo para la paquetería", g.origin_email, "grow")),
          h("div", { class: "row" }, field("Paquetería", g.carrier), field("Servicio preferido", g.preferred_service), field("Cargo de embalaje (MXN)", g.packaging_fee_mxn)),
          h("label", { class: "check" }, g.insure, " Asegurar cada envío por el valor de la obra"),
          h("p", { class: "fine" }, "Servicio preferido: «express» (día siguiente) o el código que muestre Envia para tu paquetería. Si no está disponible para un destino, se usa el más barato."),
          h("div", { class: "actions" }, shipBtn))));
  }

  route();
})();
