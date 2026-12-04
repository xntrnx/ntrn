/* admin-works.js: lista de obras y editor (ficha, 5 fotografías, versión
   digital, historia, certificado y publicación). Lo usa admin.js. */
window.AdminWorks = function (A) {
  "use strict";
  const { h, clear, sb } = G;
  const ID_RE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
  const field = (label, control, cls = "") => h("label", { class: "field " + cls }, h("span", null, label), control);

  /* ---------- lista ---------- */

  async function list(view) {
    const [wr, cr] = await Promise.all([
      sb.from("works").select("id, title, year, status, price_mxn, work_photos(kind, path)").order("sort_order").order("created_at", { ascending: false }),
      sb.from("certificates").select("work_id, revision, code, ots_status").order("revision", { ascending: false }),
    ]);
    const latest = {};
    for (const c of cr.data || []) latest[c.work_id] ??= c;
    const works = wr.data || [];
    G.fill(view, 
      h("div", { class: "toolbar" },
        h("h2", { class: "label" }, "Obras (" + works.length + ")"),
        h("a", { class: "btn", href: "#obra=nueva" }, "Nueva obra")),
      works.length
        ? h("table", { class: "table" },
            h("thead", null, h("tr", null, ["", "Obra", "Estado", "Precio", "Certificado"].map((t) => h("th", null, t)))),
            h("tbody", null, works.map((w) => {
              const front = (w.work_photos || []).find((p) => p.kind === "front");
              const c = latest[w.id];
              return h("tr", null,
                h("td", { class: "thumb" }, front ? h("img", { src: G.photoUrl(front.path), alt: "", loading: "lazy" }) : null),
                h("td", null, h("a", { href: "#obra=" + w.id }, h("em", null, w.title)), w.year ? ", " + w.year : "", h("span", { class: "fine block" }, w.id)),
                h("td", null, G.WORK_STATUS[w.status]),
                h("td", null, w.price_mxn ? G.money(w.price_mxn) : "—"),
                h("td", null, c ? h("a", { href: "verify.html?c=" + c.code, target: "_blank" }, "Revisión " + c.revision) : "—"));
            })))
        : h("p", { class: "note" }, "Todavía no hay obras. Empieza con «Nueva obra»."));
  }

  /* ---------- editor ---------- */

  async function edit(view, id) {
    const isNew = id === "nueva";
    let w = null;
    if (!isNew) {
      w = (await sb.from("works").select("*").eq("id", id).maybeSingle()).data;
      if (!w) { G.fill(view, h("p", { class: "note" }, "No existe la obra " + id + ".")); return; }
    }
    const locked = w && ["reserved", "sold"].includes(w.status);
    G.fill(view, 
      h("p", null, h("a", { href: "#obras" }, "← Todas las obras")),
      h("h1", { class: "page-title" }, isNew ? "Nueva obra" : w.title),
      w ? h("p", { class: "note" }, w.id, " · ", G.WORK_STATUS[w.status],
        w.status !== "draft" ? [" · ", h("a", { href: "work.html?id=" + w.id, target: "_blank" }, "Ver en el sitio")] : null) : null,
      locked ? h("p", { class: "msg" }, w.status === "reserved"
        ? "Hay un pedido en curso: las fotografías y el precio no se pueden cambiar hasta que se resuelva."
        : "La obra está vendida: las fotografías y el precio quedan fijos.") : null);

    const sections = {
      ficha: h("section", { class: "step" }), fotos: h("section", { class: "step" }), digital: h("section", { class: "step" }),
      historia: h("section", { class: "step" }), certificado: h("section", { class: "step" }), publicar: h("section", { class: "step" }),
    };
    G.add(view, sections.ficha);
    await renderDetails(sections.ficha, w, locked);
    if (isNew) return;
    G.add(view, sections.fotos, sections.digital, sections.historia, sections.certificado, sections.publicar);
    const draftBox = h("div"); // sobrevive a los redibujados mientras el borrador está abierto
    const refresh = async () => {
      w = (await sb.from("works").select("*").eq("id", id).single()).data;
      await Promise.all([renderCertificate(sections.certificado, w, refresh, draftBox), renderPublish(sections.publicar, w, refresh)]);
    };
    await Promise.all([
      renderPhotos(sections.fotos, w, locked, refresh), renderDigital(sections.digital, w, refresh),
      renderHistory(sections.historia, w, refresh), refresh(),
    ]);
  }

  /* 1. ficha */
  async function renderDetails(sec, w, locked) {
    const s = A.settings;
    let suggested = "";
    if (!w) {
      const year = new Date().getFullYear();
      const { count } = await sb.from("works").select("id", { count: "exact", head: true }).like("id", `${s.id_prefix}-${year}-%`);
      suggested = `${s.id_prefix}-${year}-${String((count || 0) + 1).padStart(3, "0")}`;
    }
    const v = w || { edition: "Obra única", year: String(new Date().getFullYear()) };
    const inp = (k, attrs = {}) => h("input", { value: v[k] ?? "", ...attrs });
    const f = {
      id: h("input", { value: w ? w.id : suggested, readonly: !!w, maxlength: 32, pattern: "[A-Z0-9][A-Z0-9-]{2,31}" }),
      title: inp("title", { maxlength: 200, required: true }),
      year: inp("year", { maxlength: 20 }),
      medium: inp("medium", { maxlength: 200, placeholder: "Óleo sobre tela" }),
      dimensions: inp("dimensions", { maxlength: 200, placeholder: "120 × 90 cm" }),
      edition: inp("edition", { maxlength: 100 }),
      description: h("textarea", { rows: 5, maxlength: 4000 }, v.description || ""),
      price_mxn: inp("price_mxn", { type: "number", min: 1, step: 1, disabled: locked, inputmode: "numeric" }),
      sort_order: inp("sort_order", { type: "number", step: 1 }),
      weight_kg: inp("weight_kg", { type: "number", min: 0.01, step: 0.01 }),
      length_cm: inp("length_cm", { type: "number", min: 1, step: 1 }),
      width_cm: inp("width_cm", { type: "number", min: 1, step: 1 }),
      height_cm: inp("height_cm", { type: "number", min: 1, step: 1 }),
    };
    const btn = h("button", { class: "btn", type: "submit" }, w ? "Guardar ficha" : "Crear obra");
    const num = (x) => (x.value === "" ? null : Number(x.value));
    G.fill(sec, h("h2", null, h("span", { class: "num" }, "1"), "Ficha y precio"),
      h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(btn, async () => {
        const row = {
          title: f.title.value.trim(), year: f.year.value.trim(), medium: f.medium.value.trim(),
          dimensions: f.dimensions.value.trim(), edition: f.edition.value.trim(), description: f.description.value.trim(),
          sort_order: num(f.sort_order) ?? 0, weight_kg: num(f.weight_kg), length_cm: num(f.length_cm),
          width_cm: num(f.width_cm), height_cm: num(f.height_cm),
        };
        if (!locked) row.price_mxn = num(f.price_mxn);
        if (!row.title) throw new Error("Escribe el título.");
        if (row.price_mxn != null && (!Number.isInteger(row.price_mxn) || row.price_mxn < 1)) throw new Error("El precio es en pesos enteros, sin centavos.");
        for (const k of ["length_cm", "width_cm", "height_cm"]) if (row[k] != null && !Number.isInteger(row[k])) throw new Error("Las medidas del paquete van en centímetros enteros.");
        if (w) {
          G.must(await sb.from("works").update(row).eq("id", w.id));
          A.toast("Ficha guardada. Si la obra ya tenía certificado, fírmalo de nuevo para que refleje los cambios.");
          location.hash = "#obra=" + w.id;
          A.route(true);
        } else {
          const newId = f.id.value.trim().toUpperCase();
          if (!ID_RE.test(newId)) throw new Error("La referencia usa mayúsculas, números y guiones (3 a 32 caracteres).");
          G.must(await sb.from("works").insert({ id: newId, ...row }));
          location.hash = "#obra=" + newId;
        }
      }); } },
        h("div", { class: "row" }, field("Referencia (no cambia nunca)", f.id), field("Título", f.title, "grow")),
        h("div", { class: "row" }, field("Año", f.year), field("Técnica", f.medium, "grow")),
        h("div", { class: "row" }, field("Medidas de la obra", f.dimensions, "grow"), field("Edición", f.edition, "grow")),
        field("Descripción", f.description),
        h("div", { class: "row" }, field("Precio en pesos (MXN)", f.price_mxn), field("Orden en la galería", f.sort_order)),
        h("h3", null, "Paquete listo para enviar"),
        h("p", { class: "fine" }, "Con la obra ya embalada: se usa para cotizar la guía y el seguro."),
        h("div", { class: "row" }, field("Peso (kg)", f.weight_kg), field("Largo (cm)", f.length_cm), field("Ancho (cm)", f.width_cm), field("Alto (cm)", f.height_cm)),
        h("div", { class: "actions" }, btn)));
  }

  /* 2. fotografías */
  async function resize(file, maxEdge = 2400, quality = 0.9) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
    if (!blob) throw new Error("No se pudo procesar " + file.name);
    return { blob, width: canvas.width, height: canvas.height };
  }

  async function uploadPhoto(w, kind, file, existing, position) {
    const { blob, width, height } = await resize(file);
    const sha = await G.sha256Hex(blob);
    const path = `${w.id}/${kind}-${sha.slice(0, 12)}.jpg`;
    const up = await sb.storage.from("obras").upload(path, blob, { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" });
    if (up.error && !/exists/i.test(up.error.message)) throw new Error("No se pudo subir la foto: " + up.error.message);
    const row = { path, sha256: sha, width, height };
    if (existing) {
      G.must(await sb.from("work_photos").update(row).eq("id", existing.id));
      if (existing.path !== path) await sb.storage.from("obras").remove([existing.path]);
    } else {
      G.must(await sb.from("work_photos").insert({ work_id: w.id, kind, position, ...row }));
    }
  }

  async function renderPhotos(sec, w, locked, refresh) {
    const photos = (await sb.from("work_photos").select("*").eq("work_id", w.id).order("position")).data || [];
    const redraw = async () => { await renderPhotos(sec, w, locked, refresh); await refresh(); };
    const missing = G.PHOTO_KINDS.filter(([k]) => !photos.some((p) => p.kind === k)).length;
    const slot = (kind, label, help, existing, position) => {
      const input = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", disabled: locked, hidden: true });
      const btn = h("button", { type: "button", class: "btn secondary small", disabled: locked, onclick: () => input.click() }, existing ? "Reemplazar" : "Subir");
      input.addEventListener("change", () => input.files[0] && G.busy(btn, async () => {
        await uploadPhoto(w, kind, input.files[0], existing, position);
        await redraw();
      }, "Subiendo…"));
      return h("div", { class: "slot" + (existing ? "" : " empty") },
        h("div", { class: "slot-img" }, existing ? h("img", { src: G.photoUrl(existing.path), alt: label }) : h("span", { class: "fine" }, "Falta")),
        h("p", null, h("strong", null, label)), help ? h("p", { class: "fine" }, help) : null,
        h("div", { class: "slot-actions" }, btn, input,
          existing && kind === "extra" && !locked ? h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
            if (!confirm("¿Quitar esta fotografía?")) return;
            G.must(await sb.from("work_photos").delete().eq("id", existing.id));
            await sb.storage.from("obras").remove([existing.path]);
            await redraw();
          }) }, "Quitar") : null));
    };
    const extras = photos.filter((p) => p.kind === "extra");
    const nextPos = 10 + extras.reduce((m, p) => Math.max(m, p.position - 9), 0);
    G.fill(sec, h("h2", null, h("span", { class: "num" }, "2"), "Fotografías de la pieza física"),
      h("p", { class: "fine" }, "Se exigen 5 fotografías. Quedan registradas en el certificado con su huella, así que cualquiera puede comprobar que son las originales. ",
        "Se reducen a 2400 px en tu navegador antes de subirse."),
      missing ? h("p", { class: "msg" }, "Faltan " + missing + " de 5 fotografías obligatorias.") : null,
      h("div", { class: "slots" },
        G.PHOTO_KINDS.map(([k, label, help], i) => slot(k, label, help, photos.find((p) => p.kind === k), i)),
        extras.map((p) => slot("extra", "Adicional", "", p, p.position)),
        extras.length < 6 ? slot("extra", "Agregar adicional", "Opcional: otros ángulos o la obra en contexto.", null, nextPos) : null));
  }

  /* 3. versión digital */
  async function renderDigital(sec, w, refresh) {
    const priv = (await sb.from("work_private").select("digital_path").eq("work_id", w.id).maybeSingle()).data;
    const input = h("input", { type: "file" });
    const btn = h("button", { type: "button", class: "btn secondary" }, w.digital_sha256 ? "Reemplazar archivo" : "Subir archivo");
    const reload = async () => { w = (await sb.from("works").select("*").eq("id", w.id).single()).data; await renderDigital(sec, w, refresh); await refresh(); };
    btn.addEventListener("click", () => G.busy(btn, async () => {
      const file = input.files[0];
      if (!file) throw new Error("Elige el archivo.");
      if (file.size > 50 * 1048576) throw new Error("El archivo pesa más de 50 MB.");
      const sha = await G.sha256Hex(file);
      const ext = (/\.[A-Za-z0-9]{1,8}$/.exec(file.name) || [""])[0].toLowerCase();
      const path = `${w.id}/${sha}${ext}`;
      const up = await sb.storage.from("digital").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
      if (up.error && !/exists/i.test(up.error.message)) throw new Error("No se pudo subir: " + up.error.message);
      G.must(await sb.from("works").update({ digital_name: file.name.slice(0, 200), digital_sha256: sha, digital_bytes: file.size, digital_type: file.type || null }).eq("id", w.id));
      G.must(await sb.from("work_private").update({ digital_path: path }).eq("work_id", w.id));
      if (priv?.digital_path && priv.digital_path !== path) await sb.storage.from("digital").remove([priv.digital_path]);
      await reload();
    }, "Subiendo…"));
    G.fill(sec, h("h2", null, h("span", { class: "num" }, "3"), "Versión digital (opcional)"),
      h("p", { class: "fine" }, "Si la obra tiene una versión digital (archivo de alta resolución, video, modelo 3D…), súbela aquí. ",
        "Queda privada: solo el propietario actual la descarga desde su cuenta. Su huella SHA-256 va en el certificado."),
      w.digital_sha256
        ? h("dl", { class: "facts mono" }, h("dt", null, "Archivo"), h("dd", null, w.digital_name),
            h("dt", null, "Tamaño"), h("dd", null, G.fileSize(w.digital_bytes)),
            h("dt", null, "SHA-256"), h("dd", null, w.digital_sha256))
        : h("p", { class: "note" }, "Sin versión digital."),
      h("div", { class: "row" }, h("label", { class: "field grow" }, h("span", null, "Archivo (máx. 50 MB)"), input), btn),
      w.digital_sha256 ? h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
        if (!confirm("¿Quitar la versión digital? El certificado tendrá que firmarse de nuevo.")) return;
        G.must(await sb.from("works").update({ digital_name: null, digital_sha256: null, digital_bytes: null, digital_type: null }).eq("id", w.id));
        G.must(await sb.from("work_private").update({ digital_path: null }).eq("work_id", w.id));
        if (priv?.digital_path) await sb.storage.from("digital").remove([priv.digital_path]);
        await reload();
      }) }, "Quitar versión digital") : null);
  }

  /* 4. historia de propiedad */
  async function renderHistory(sec, w, refresh) {
    const events = (await sb.from("ownership_events").select("*").eq("work_id", w.id).order("happened_on").order("id")).data || [];
    const date = h("input", { type: "date", value: G.today() });
    const text = h("input", { maxlength: 300, value: events.length ? "" : `Obra realizada por ${A.settings.artist_name}${A.settings.location ? " en " + A.settings.location : ""}.` });
    const kind = h("select", null, h("option", { value: "created" }, "Creación"), h("option", { value: "note" }, "Nota (exposición, publicación…)"));
    const btn = h("button", { type: "submit", class: "btn secondary" }, "Agregar");
    const redraw = async () => { await renderHistory(sec, w, refresh); await refresh(); };
    const KIND = { created: "Creación", sale: "Venta", transfer: "Transferencia", note: "Nota" };
    G.fill(sec, h("h2", null, h("span", { class: "num" }, "4"), "Historia de propiedad"),
      h("p", { class: "fine" }, "Las ventas del sitio y las transferencias se registran solas. Aquí agregas la creación de la obra y notas como exposiciones."),
      events.length
        ? h("ol", { class: "provenance" }, events.map((e) => h("li", { class: e.voided ? "voided" : "" },
            h("time", null, G.formatDate(e.happened_on)),
            h("span", null, e.event, h("span", { class: "fine" }, " · " + KIND[e.kind] + (e.voided ? " · anulada" : "")),
              ["created", "note"].includes(e.kind) ? [" ", h("button", { type: "button", class: "link-btn", onclick: (ev) => G.busy(ev.target, async () => {
                if (!confirm("¿Borrar esta entrada?")) return;
                G.must(await sb.from("ownership_events").delete().eq("id", e.id));
                await redraw();
              }) }, "Borrar")] : null))))
        : h("p", { class: "note" }, "Sin entradas."),
      h("form", { class: "row", novalidate: true, onsubmit: (e) => { e.preventDefault(); G.busy(btn, async () => {
        if (text.value.trim().length < 3) throw new Error("Escribe la entrada.");
        G.must(await sb.from("ownership_events").insert({ work_id: w.id, happened_on: date.value, event: text.value.trim(), kind: kind.value }));
        await redraw();
      }); } }, field("Fecha", date), field("Tipo", kind), field("Texto", text, "grow"), btn));
  }

  /* 5. certificado */
  // Si llegan dos redibujados a la vez, solo se pinta el más reciente.
  const latest = (sec) => { const n = (sec.dataset.seq = String(Number(sec.dataset.seq || 0) + 1)); return () => sec.dataset.seq === n; };

  async function renderCertificate(sec, w, refresh, out) {
    const current = latest(sec);
    const [cr, sync, photos] = await Promise.all([
      sb.from("certificates").select("*").eq("work_id", w.id).order("revision", { ascending: false }).limit(1).maybeSingle(),
      sb.rpc("certificate_in_sync", { p_work: w.id }),
      sb.from("work_photos").select("kind").eq("work_id", w.id),
    ]);
    const cert = cr.data;
    const inSync = sync.data === true;
    if (!current()) return;
    const missingPhotos = G.PHOTO_KINDS.filter(([k]) => !(photos.data || []).some((p) => p.kind === k)).length;
    const signBtn = h("button", { type: "button", class: "btn" }, cert ? "Preparar nueva revisión" : "Preparar certificado");
    signBtn.addEventListener("click", () => G.busy(signBtn, async () => {
      if (!A.key) { A.toast("Primero abre tu llave de firma (pestaña Llave de firma)."); location.hash = "#llave"; return; }
      const d = await sb.rpc("certificate_draft", { p_work: w.id });
      if (d.error) throw new Error(d.error.message);
      showDraft(out, w, d.data, refresh);
    }, "Preparando…"));

    const blocks = [h("h2", null, h("span", { class: "num" }, "5"), "Certificado de autenticidad")];
    if (cert) {
      const url = G.verifyUrl(cert.code, A.publicBase());
      blocks.push(h("div", { class: "cert-seal" },
        h("dl", { class: "facts" },
          h("dt", null, "Vigente"), h("dd", null, h("a", { href: "verify.html?c=" + cert.code, target: "_blank" }, "Revisión " + cert.revision), " · " + G.formatDate(cert.issued_on)),
          h("dt", null, "A nombre de"), h("dd", null, cert.holder_label),
          h("dt", null, "Huella"), h("dd", { class: "mono" }, G.shortPrint(cert.fingerprint)),
          h("dt", null, "Bitcoin"), h("dd", null, cert.ots_status === "confirmed" ? "Confirmado en el bloque " + cert.ots_block
            : cert.ots_status === "pending" ? "Sellado en calendarios; esperando bloque" : [cert.ots_status === "failed" ? "El sello falló. " : "Sin sellar. ",
              h("button", { type: "button", class: "link-btn", onclick: (e) => G.busy(e.target, async () => {
                await G.call("certificates", { action: "stamp", code: cert.code });
                await refresh();
              }, "Sellando…") }, "Sellar ahora")]),
          h("dt", null, "Estado"), h("dd", null, inSync ? "Al día con la ficha" : h("strong", null, "Desactualizado: la ficha, las fotos o el poseedor cambiaron. Firma una nueva revisión."))),
        h("figure", { class: "qr" }, G.qrSvg(url, 140),
          h("figcaption", null,
            h("button", { type: "button", class: "link-btn", onclick: () => G.download(`qr-${w.id}-r${cert.revision}.svg`, G.qrSvgBlob(url)) }, "SVG"), " · ",
            h("button", { type: "button", class: "link-btn", onclick: async () => G.download(`qr-${w.id}-r${cert.revision}.png`, await G.qrPngBlob(url)) }, "PNG")))));
    } else {
      blocks.push(h("p", { class: "note" }, "Esta obra todavía no tiene certificado."));
    }
    blocks.push(
      h("p", { class: "fine" }, "El certificado se arma con los datos de la base (ficha, fotografías, versión digital, poseedor e historia). ",
        "Lo firmas aquí con tu llave, el servidor comprueba que coincide con la obra, le asigna un código QR único y sella su huella en Bitcoin."),
      missingPhotos ? h("p", { class: "msg" }, "Sube primero las 5 fotografías: si las cambias después, tendrás que firmar otra revisión.") : null,
      h("div", { class: "actions" }, signBtn), out);
    G.fill(sec, ...blocks);
  }

  function showDraft(out, w, draft, refresh) {
    const btn = h("button", { type: "button", class: "btn" }, "Firmar y emitir");
    btn.addEventListener("click", () => G.busy(btn, async () => {
      const signature = await A.sign(draft);
      try {
        const res = await G.call("certificates", { action: "issue", work_id: w.id, record: { certificate: draft, signature } });
        A.toast("Certificado emitido: revisión " + res.revision + (res.ots_status === "pending" ? ", sellado en Bitcoin (pendiente de bloque)." : "."));
      } catch (e) {
        if (e.code === "BORRADOR_VIEJO") A.toast(e.message);
        else throw e;
      }
      clear(out);
      await refresh();
    }, "Firmando…"));
    G.fill(out, h("div", { class: "draft" },
      h("p", { class: "label" }, "Revisión " + draft.revision + " · para firmar"),
      h("dl", { class: "facts" },
        h("dt", null, "Obra"), h("dd", null, draft.title + (draft.year ? ", " + draft.year : "")),
        h("dt", null, "Artista"), h("dd", null, draft.artist),
        h("dt", null, "Técnica"), h("dd", null, draft.medium || "—"),
        h("dt", null, "Medidas"), h("dd", null, draft.dimensions || "—"),
        h("dt", null, "A nombre de"), h("dd", null, draft.holder),
        h("dt", null, "Fotografías"), h("dd", null, String(draft.images.length)),
        h("dt", null, "Versión digital"), h("dd", null, draft.digital ? draft.digital.name : "No"),
        h("dt", null, "Historia"), h("dd", null, draft.provenance.map((p) => p.date + " · " + p.event).join(" / ") || "—"),
        h("dt", null, "Fecha"), h("dd", null, G.formatDate(draft.issued))),
      h("p", { class: "fine" }, "Revisa que todo sea correcto: una vez firmado no se puede editar, solo reemplazar con otra revisión."),
      h("div", { class: "actions" }, btn, h("button", { type: "button", class: "btn secondary", onclick: () => clear(out) }, "Cancelar"))));
  }

  /* 6. publicación */
  async function renderPublish(sec, w, refresh) {
    const current = latest(sec);
    const check = await sb.rpc("publish_check", { p_work: w.id });
    if (!current()) return;
    const missing = check.data || [];
    const setStatus = (status) => (e) => G.busy(e.target, async () => {
      const r = await sb.rpc("set_work_status", { p_work: w.id, p_status: status });
      if (r.error) throw new Error(r.error.message);
      A.toast(status === "available" ? "Obra publicada y a la venta." : "Estado actualizado.");
      A.route(true);
    });
    const locked = ["reserved", "sold"].includes(w.status);
    G.fill(sec, h("h2", null, h("span", { class: "num" }, "6"), "Publicación"),
      h("p", null, "Estado: ", h("strong", null, G.WORK_STATUS[w.status])),
      missing.length && !locked ? [h("p", { class: "fine" }, "Para ponerla a la venta falta:"), h("ul", { class: "changes" }, missing.map((m) => h("li", null, m)))] : null,
      locked ? h("p", { class: "fine" }, "La obra tiene un pedido o ya se vendió; su estado lo controla el sistema.") : h("div", { class: "actions" },
        w.status !== "available" ? h("button", { type: "button", class: "btn", disabled: missing.length > 0, onclick: setStatus("available") }, "Publicar y poner a la venta") : null,
        w.status !== "not_for_sale" ? h("button", { type: "button", class: "btn secondary", onclick: setStatus("not_for_sale") }, "Mostrar sin vender") : null,
        w.status !== "draft" ? h("button", { type: "button", class: "btn secondary", onclick: setStatus("draft") }, "Ocultar (borrador)") : null,
        w.status === "draft" ? h("button", { type: "button", class: "link-btn danger", onclick: (e) => G.busy(e.target, async () => {
          if (!confirm("¿Borrar esta obra para siempre? Solo se puede si nunca tuvo certificado.")) return;
          const [ph, pv] = await Promise.all([
            sb.from("work_photos").select("path").eq("work_id", w.id),
            sb.from("work_private").select("digital_path").eq("work_id", w.id).maybeSingle(),
          ]);
          const r = await sb.from("works").delete().eq("id", w.id);
          if (r.error) throw new Error(/certificates/.test(r.error.message) ? "No se puede borrar: ya tiene certificados emitidos. Ocúltala como borrador." : r.error.message);
          const paths = (ph.data || []).map((p) => p.path);
          if (paths.length) await sb.storage.from("obras").remove(paths);
          if (pv.data?.digital_path) await sb.storage.from("digital").remove([pv.data.digital_path]);
          location.hash = "#obras";
        }) }, "Borrar obra") : null));
  }

  return { list, edit };
};
