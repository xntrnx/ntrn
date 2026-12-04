/* cuenta.js: acceso, perfil, direcciones, compras y colección del comprador. */
(async function () {
  "use strict";
  const { h, clear, $, sb } = G;
  await G.mountChrome("account");
  const root = $("root");
  const base = G.siteBase();
  const next = G.safeNext(G.param("next"));
  let recovering = /type=recovery/.test(location.hash);

  sb.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") { recovering = true; render(); }
  });

  const AUTH_ERRORS = [
    [/invalid login credentials/i, "Correo o contraseña incorrectos."],
    [/email not confirmed/i, "Primero confirma tu correo con el enlace que te enviamos."],
    [/already registered|already been registered/i, "Ya existe una cuenta con ese correo. Entra o recupera tu contraseña."],
    [/password should be at least/i, "La contraseña es demasiado corta."],
    [/rate limit|too many/i, "Demasiados intentos. Espera unos minutos."],
    [/weak|pwned/i, "Esa contraseña es demasiado común. Elige otra."],
  ];
  const authError = (e) => {
    const m = (e && e.message) || String(e);
    for (const [re, text] of AUTH_ERRORS) if (re.test(m)) return new Error(text);
    return new Error(m);
  };
  const field = (label, control, cls = "") => h("label", { class: "field " + cls }, h("span", null, label), control);
  const form = (onsubmit, ...kids) => h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); onsubmit(e.target); } }, kids);

  async function render() {
    const session = await G.session();
    clear(root);
    if (recovering && session) return renderRecovery();
    if (!session) return renderAuth();
    return renderAccount(session);
  }

  /* ---------- entrar / crear cuenta ---------- */

  function renderAuth() {
    const msg = h("p", { class: "msg", hidden: true, role: "status" });
    const tabs = h("div", { class: "filter tabs", role: "tablist" });
    const panel = h("div");
    const show = (key) => {
      for (const b of tabs.children) b.setAttribute("aria-pressed", String(b.dataset.k === key));
      G.message(msg, "");
      G.fill(panel, views[key]());
    };
    const views = {
      login() {
        const email = h("input", { type: "email", autocomplete: "email", required: true });
        const pass = h("input", { type: "password", autocomplete: "current-password", required: true });
        const btn = h("button", { class: "btn", type: "submit" }, "Entrar");
        return form(() => G.busy(btn, async () => {
          const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
          if (error) throw authError(error);
          G.profile(true);
          if (next) location.replace(next); else render();
        }), field("Correo", email), field("Contraseña", pass), h("div", { class: "actions" }, btn));
      },
      signup() {
        const name = h("input", { autocomplete: "name", maxlength: 120, required: true });
        const phone = h("input", { type: "tel", autocomplete: "tel", maxlength: 20, required: true, placeholder: "10 dígitos" });
        const email = h("input", { type: "email", autocomplete: "email", required: true });
        const pass = h("input", { type: "password", autocomplete: "new-password", minlength: 10, required: true });
        const ok = h("input", { type: "checkbox", required: true });
        const btn = h("button", { class: "btn", type: "submit" }, "Crear cuenta");
        return form(() => G.busy(btn, async () => {
          if (name.value.trim().length < 3) throw new Error("Escribe tu nombre completo.");
          if (phone.value.replace(/\D/g, "").length < 10) throw new Error("Escribe un teléfono de 10 dígitos.");
          if (pass.value.length < 10) throw new Error("Usa una contraseña de al menos 10 caracteres.");
          if (!ok.checked) throw new Error("Para crear tu cuenta acepta el aviso de privacidad.");
          const { data, error } = await sb.auth.signUp({
            email: email.value.trim(), password: pass.value,
            options: {
              emailRedirectTo: base + "cuenta.html" + (next ? "?next=" + encodeURIComponent(next) : ""),
              data: { full_name: name.value.trim(), phone: phone.value.trim(), privacy_accepted: "true" },
            },
          });
          if (error) throw authError(error);
          if (data.session) { G.profile(true); render(); return; }
          clear(panel);
          G.message(msg, "Listo. Te enviamos un correo a " + email.value.trim() + " para confirmar tu cuenta. Abre el enlace y vuelve a entrar.", "ok");
        }),
        field("Nombre completo", name), field("Teléfono", phone), field("Correo", email),
        field("Contraseña (mínimo 10 caracteres)", pass),
        h("label", { class: "check" }, ok, " He leído y acepto el ", h("a", { href: "legal.html#privacidad", target: "_blank" }, "aviso de privacidad"), "."),
        h("div", { class: "actions" }, btn));
      },
      reset() {
        const email = h("input", { type: "email", autocomplete: "email", required: true });
        const btn = h("button", { class: "btn", type: "submit" }, "Enviar enlace");
        return form(() => G.busy(btn, async () => {
          const { error } = await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: base + "cuenta.html" });
          if (error) throw authError(error);
          G.message(msg, "Si existe una cuenta con ese correo, te llegará un enlace para elegir una contraseña nueva.", "ok");
        }), h("p", { class: "fine" }, "Te enviaremos un enlace para elegir una contraseña nueva."), field("Correo", email), h("div", { class: "actions" }, btn));
      },
    };
    G.add(tabs, 
      h("button", { type: "button", "data-k": "login", onclick: () => show("login") }, "Entrar"),
      h("button", { type: "button", "data-k": "signup", onclick: () => show("signup") }, "Crear cuenta"),
      h("button", { type: "button", "data-k": "reset", onclick: () => show("reset") }, "Olvidé mi contraseña"));
    G.add(root, 
      h("h1", { class: "page-title" }, "Mi cuenta"),
      h("p", { class: "lead" }, next && next.startsWith("work.html")
        ? "Para comprar una obra necesitas una cuenta. Ahí guardas tu dirección de envío, sigues tu pedido y recibes el certificado a tu nombre."
        : "Entra para ver tus compras, seguir tus envíos y consultar los certificados de tus obras."),
      tabs, msg, panel);
    show("login");
  }

  function renderRecovery() {
    const pass = h("input", { type: "password", autocomplete: "new-password", minlength: 10 });
    const btn = h("button", { class: "btn", type: "submit" }, "Guardar contraseña");
    G.add(root, h("h1", { class: "page-title" }, "Nueva contraseña"),
      form(() => G.busy(btn, async () => {
        if (pass.value.length < 10) throw new Error("Usa al menos 10 caracteres.");
        const { error } = await sb.auth.updateUser({ password: pass.value });
        if (error) throw authError(error);
        recovering = false;
        history.replaceState(null, "", "cuenta.html");
        render();
      }), field("Contraseña nueva (mínimo 10 caracteres)", pass), h("div", { class: "actions" }, btn)));
  }

  /* ---------- cuenta ---------- */

  async function renderAccount(session) {
    const p = await G.profile(true);
    const sections = {
      compras: h("section", { class: "step", id: "compras" }),
      coleccion: h("section", { class: "step", id: "coleccion" }),
      direcciones: h("section", { class: "step", id: "direcciones" }),
      perfil: h("section", { class: "step", id: "perfil" }),
    };
    G.add(root, 
      h("h1", { class: "page-title" }, p && p.full_name ? p.full_name : "Mi cuenta"),
      next ? h("p", { class: "msg" }, "Cuando termines, ", h("a", { href: next }, "vuelve a la obra"), " para continuar tu compra.") : null,
      h("p", { class: "note" }, session.user.email, " · ",
        h("button", { type: "button", class: "link-btn", onclick: async () => { await sb.auth.signOut(); location.replace("index.html"); } }, "Cerrar sesión")),
      ...Object.values(sections));
    await Promise.all([
      renderOrders(sections.compras), renderCollection(sections.coleccion),
      renderAddresses(sections.direcciones, p), renderProfile(sections.perfil, p),
    ]);
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }

  async function renderOrders(sec) {
    const r = await sb.from("orders")
      .select("*, order_events(status, created_at), works(title, work_photos(path, kind))")
      .order("created_at", { ascending: false });
    const orders = (r.data || []).filter((o) => !["expired", "cancelled"].includes(o.status) || o.id === G.param("pedido"));
    G.fill(sec, h("h2", null, "Mis compras"));
    if (!orders.length) { G.add(sec, h("p", { class: "note" }, "Todavía no tienes compras. ", h("a", { href: "index.html" }, "Ver obras"))); return; }

    const certIds = orders.map((o) => o.certificate_id).filter(Boolean);
    const certs = certIds.length ? (await sb.from("certificates").select("id, code").in("id", certIds)).data || [] : [];

    for (const o of orders) {
      const front = (o.works?.work_photos || []).find((x) => x.kind === "front");
      const status = h("span", { class: "status" }, G.BUYER_STATUS[o.status] || o.status);
      const tracking = h("div");
      const showTracking = (t) => {
        clear(tracking);
        if (!t.tracking_number) return;
        const url = /^https:\/\//.test(t.track_url || "") ? t.track_url : null;
        G.add(tracking, h("p", null, "Guía ", o.carrier.toUpperCase(), " ", h("code", null, t.tracking_number),
          t.tracking_status ? " · " + t.tracking_status : "",
          url ? [" · ", h("a", { href: url, target: "_blank", rel: "noopener" }, "Rastrear en la paquetería")] : null));
      };
      showTracking(o);
      const trackBtn = ["label_created", "shipped"].includes(o.status)
        ? h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
            const t = await G.call("orders", { action: "track", order_id: o.id });
            status.textContent = G.BUYER_STATUS[t.status] || t.status;
            showTracking(t);
          }, "Consultando…") }, "Actualizar seguimiento")
        : null;
      const cert = certs.find((c) => c.id === o.certificate_id);
      const paid = ["paid", "label_failed", "label_created", "shipped", "delivered"].includes(o.status);
      const events = (o.order_events || []).filter((e) => e.status !== "label_failed")
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      const st = o.ship_to || {};
      const card = h("article", { class: "order", id: "pedido-" + o.id },
        h("div", { class: "order-head" },
          front ? h("img", { src: G.photoUrl(front.path), alt: "", loading: "lazy" }) : h("span"),
          h("div", null,
            h("p", { class: "label" }, "Pedido " + o.number + " · " + G.formatDate(o.created_at)),
            h("p", null, h("a", { href: "work.html?id=" + encodeURIComponent(o.work_id) }, h("em", null, o.works?.title || o.work_id))),
            h("p", null, status))),
        h("dl", { class: "facts" },
          h("dt", null, "Obra"), h("dd", null, G.money(o.price_mxn)),
          h("dt", null, "Envío"), h("dd", null, G.money(o.shipping_mxn) + " · " + o.carrier.toUpperCase() + " " + (o.service_label || o.service)),
          h("dt", null, "Total"), h("dd", null, G.money(o.total_mxn)),
          h("dt", null, "Enviar a"), h("dd", null, `${st.recipient}, ${st.street} ${st.number}${st.interior ? " int. " + st.interior : ""}, ${st.district}, ${st.city}, ${G.STATES[st.state] || st.state}, CP ${st.postal_code}`)),
        tracking, trackBtn,
        paid ? h("p", null, cert
          ? h("a", { href: "verify.html?c=" + cert.code }, "Tu certificado de autenticidad")
          : h("span", { class: "note" }, "El artista emitirá el certificado a tu nombre en los próximos días; aparecerá aquí.")) : null,
        h("ol", { class: "timeline" }, events.map((e) => h("li", null, h("time", null, G.formatDateTime(e.created_at)), " ", G.BUYER_STATUS[e.status] || e.status))));
      G.add(sec, card);
      if (o.id === G.param("pedido") && ["pending_payment", "awaiting_payment"].includes(o.status)) waitForPayment(o, card, status);
    }
  }

  // Al volver de Stripe el aviso de pago puede tardar unos segundos.
  async function waitForPayment(o, card, status) {
    const note = h("p", { class: "msg" }, o.status === "awaiting_payment"
      ? "Tu ficha de pago está lista. La obra queda apartada hasta que se confirme el pago."
      : "Estamos confirmando tu pago…");
    card.prepend(note);
    card.scrollIntoView();
    if (o.status !== "pending_payment") return;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const { data } = await sb.from("orders").select("status").eq("id", o.id).maybeSingle();
      if (data && data.status !== "pending_payment") {
        if (data.status === "awaiting_payment") { note.textContent = "Tu ficha de pago está lista. La obra queda apartada hasta que se confirme el pago."; return; }
        note.textContent = "¡Gracias! Tu pago se confirmó. Te avisaremos cuando la obra vaya en camino.";
        note.classList.add("ok");
        setTimeout(() => location.replace("cuenta.html#pedido-" + o.id), 2500);
        return;
      }
    }
    note.textContent = "El pago todavía no se confirma. Si ya pagaste, actualiza esta página en unos minutos.";
  }

  async function renderCollection(sec) {
    const r = await sb.rpc("my_collection");
    const items = r.data || [];
    G.fill(sec, h("h2", null, "Mi colección"));
    if (!items.length) { G.add(sec, h("p", { class: "note" }, "Aquí aparecerán las obras que te pertenecen, con su certificado.")); return; }
    G.add(sec, h("ul", { class: "list" }, items.map((w) => h("li", null,
      h("div", null,
        h("a", { href: "work.html?id=" + encodeURIComponent(w.work_id) }, h("em", null, w.title)), w.year ? ", " + w.year : "",
        h("span", { class: "fine block" }, w.certificate_code
          ? (w.certificate_holder === w.holder_label ? "Certificado a nombre de " + w.certificate_holder : "El certificado se está actualizando a tu nombre")
          : "Certificado pendiente")),
      h("div", { class: "list-actions" },
        w.certificate_code ? h("a", { href: "verify.html?c=" + w.certificate_code }, "Certificado") : null,
        w.has_digital ? h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
          const { url } = await G.call("account", { action: "digital_url", work_id: w.work_id });
          location.href = url;
        }, "Preparando…") }, "Descargar versión digital") : null)))));
  }

  async function renderAddresses(sec, p) {
    const r = await sb.from("addresses").select("*").order("created_at", { ascending: false });
    const list = r.data || [];
    G.fill(sec, h("h2", null, "Direcciones de envío"),
      h("p", { class: "fine" }, "Solo enviamos dentro de México. La dirección se valida con el código postal antes de guardarse."));
    if (list.length) {
      G.add(sec, h("ul", { class: "list" }, list.map((a) => h("li", null,
        h("div", null, h("strong", null, a.recipient), " · ", a.phone, h("span", { class: "fine block" },
          `${a.street} ${a.number}${a.interior ? " int. " + a.interior : ""}, ${a.district}, ${a.city}, ${G.STATES[a.state] || a.state}, CP ${a.postal_code}`)),
        h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
          if (!confirm("¿Borrar esta dirección?")) return;
          G.must(await sb.from("addresses").delete().eq("id", a.id));
          renderAddresses(sec, p);
        }) }, "Borrar")))));
    }
    const af = G.addressForm({ recipient: p?.full_name || "", phone: p?.phone || "" });
    const btn = h("button", { class: "btn", type: "submit" }, "Guardar dirección");
    const box = h("details", { open: !list.length }, h("summary", null, "Agregar una dirección"),
      form(() => G.busy(btn, async () => {
        await G.call("account", { action: "save_address", address: af.read() });
        await renderAddresses(sec, p);
        if (next) location.replace(next);
      }, "Validando…"), af.node, h("div", { class: "actions" }, btn)));
    G.add(sec, box);
  }

  function renderProfile(sec, p) {
    if (!p) { G.add(sec, h("p", { class: "note" }, "No se encontró tu perfil.")); return; }
    const name = h("input", { value: p.full_name, maxlength: 120, autocomplete: "name" });
    const phone = h("input", { value: p.phone, maxlength: 25, type: "tel", autocomplete: "tel" });
    const publicName = h("input", { value: p.public_name, maxlength: 120, placeholder: "Ej. Colección Ruiz" });
    const show = h("input", { type: "checkbox", checked: p.show_in_provenance });
    const privacy = h("input", { type: "checkbox", checked: !!p.privacy_accepted_at, disabled: !!p.privacy_accepted_at });
    const btn = h("button", { class: "btn", type: "submit" }, "Guardar");
    const pass = h("input", { type: "password", autocomplete: "new-password", minlength: 10 });
    const passBtn = h("button", { class: "btn secondary", type: "submit" }, "Cambiar contraseña");
    G.fill(sec, h("h2", null, "Perfil"),
      form(async () => (await G.busy(btn, async () => {
        if (name.value.trim().length < 3) throw new Error("Escribe tu nombre completo.");
        if (phone.value.replace(/\D/g, "").length < 10) throw new Error("Escribe un teléfono de 10 dígitos.");
        const patch = {
          full_name: name.value.trim(), phone: phone.value.trim(),
          public_name: publicName.value.trim(), show_in_provenance: show.checked && !!publicName.value.trim(),
        };
        if (!p.privacy_accepted_at && privacy.checked) patch.privacy_accepted_at = new Date().toISOString();
        G.must(await sb.from("profiles").update(patch).eq("id", p.id));
        await G.profile(true);
        if (next) location.replace(next);
        return true;
      })) && (btn.textContent = "Guardado ✓"),
      h("div", { class: "row" }, field("Nombre completo", name, "grow"), field("Teléfono", phone)),
      h("h3", null, "Historia pública de la obra"),
      h("p", { class: "fine" }, "Cada obra conserva su historia de propiedad. Si lo autorizas, aparecerás con el nombre que elijas; si no, como «Colección privada» con tu ciudad. Tus datos de contacto nunca se publican."),
      field("Nombre público (opcional)", publicName),
      h("label", { class: "check" }, show, " Mostrar este nombre en la historia de las obras que compre"),
      h("label", { class: "check" }, privacy, " Acepto el ", h("a", { href: "legal.html#privacidad", target: "_blank" }, "aviso de privacidad")),
      h("div", { class: "actions" }, btn)),
      h("h3", null, "Contraseña"),
      form(() => G.busy(passBtn, async () => {
        if (pass.value.length < 10) throw new Error("Usa al menos 10 caracteres.");
        const { error } = await sb.auth.updateUser({ password: pass.value });
        if (error) throw authError(error);
        pass.value = "";
        alert("Contraseña actualizada.");
      }), h("div", { class: "row" }, field("Contraseña nueva", pass, "grow"), passBtn)));
  }

  render();
})();
