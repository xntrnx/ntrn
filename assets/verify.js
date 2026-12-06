/* verify.js: un certificado (?c=código), o el registro público de obras. */
(async function () {
  "use strict";
  const { h, clear, $, sb } = G;
  const s = await G.mountChrome("verify");
  const root = $("result");
  const code = G.param("c");
  const workId = G.param("id");
  const publicBase = /^https:\/\//.test(s.site_url || "") ? s.site_url : G.siteBase();

  const REASONS = {
    "unknown-key": "La llave que lo firmó no pertenece al artista.",
    "bad-signature": "La firma no corresponde al contenido: el certificado fue alterado.",
    "revoked-key": "La llave con que se firmó fue revocada por el artista.",
    malformed: "El certificado está incompleto o dañado.",
  };

  if (code) return showCertificate(code);
  if (workId) {
    const r = await sb.from("certificates").select("code").eq("work_id", workId).order("revision", { ascending: false }).limit(1).maybeSingle();
    if (r.data) return location.replace("verify.html?c=" + r.data.code);
    return notFound("Esta obra no tiene un certificado publicado.");
  }
  return showRegistry();

  function notFound(text) {
    G.fill(root, 
      h("div", { class: "verdict bad" }, h("strong", null, "No encontrado"), text || "No hay ningún certificado con ese código en el registro."),
      h("p", null, h("a", { href: "verify.html" }, "Ir al registro")));
  }

  /* ---------- un certificado ---------- */

  async function showCertificate(code) {
    if (!/^[a-f0-9]{16}$/.test(code)) return notFound();
    const cr = await sb.from("certificates").select("*").eq("code", code).maybeSingle();
    if (!cr.data) return notFound();
    const cert = cr.data;
    const c = cert.record.certificate;
    document.title = "Certificado · " + c.title;

    const [revs, work, events, keys] = await Promise.all([
      sb.from("certificates").select("code, revision, issued_on, holder_label").eq("work_id", cert.work_id).order("revision"),
      sb.from("works").select("id, title, status, holder_label").eq("id", cert.work_id).maybeSingle(),
      sb.from("ownership_events").select("happened_on, event, kind").eq("work_id", cert.work_id).order("happened_on").order("id"),
      G.keys(),
    ]);
    const revisions = revs.data || [];
    const latest = revisions[revisions.length - 1] || cert;
    const superseded = cert.revision < latest.revision;
    const v = await G.verifyRecord(cert.record, keys);
    const fpOk = (await G.fingerprint(cert.record)) === cert.fingerprint;
    const currentHolder = work.data ? (work.data.holder_label || s.artist_name) : c.holder;

    let verdict;
    if (v.state === "unsupported") {
      verdict = h("div", { class: "verdict warn" }, h("strong", null, "No se pudo comprobar en este navegador"),
        "Tu navegador no puede verificar firmas Ed25519. Ábrelo en una versión reciente de Chrome, Edge, Firefox o Safari.");
    } else if (v.state !== "valid" || !fpOk) {
      verdict = h("div", { class: "verdict bad" }, h("strong", null, "Certificado no válido"),
        !fpOk ? "La huella no coincide con el registro: el certificado fue modificado." : REASONS[v.code] || "La firma no es válida.");
    } else if (superseded) {
      verdict = h("div", { class: "verdict warn" }, h("strong", null, "Auténtico, pero reemplazado"),
        "Este certificado fue firmado por el artista, pero existe una revisión más reciente (" + latest.revision + "). ",
        h("a", { href: "verify.html?c=" + latest.code }, "Ver el certificado vigente"), ".");
    } else {
      verdict = h("div", { class: "verdict ok" }, h("strong", null, "Certificado auténtico y vigente"),
        "Firmado digitalmente por ", c.artist, ". La obra pertenece hoy a ", currentHolder, ".");
    }

    /* fotografías: cada una se compara con la huella registrada */
    const photos = h("div", { class: "previews" }, (c.images || []).map((img) => {
      const src = G.photoUrl(img.src);
      const state = h("span", { class: "fine block" }, "comprobando…");
      if (src) {
        fetch(src, { cache: "no-store" }).then((r) => r.ok ? r.blob() : Promise.reject())
          .then(G.sha256Hex).then((x) => {
            state.textContent = x === img.sha256 ? "✓ coincide con el registro" : "✗ no coincide";
            state.classList.toggle("bad", x !== img.sha256);
          }).catch(() => { state.textContent = "no disponible"; });
      }
      return h("figure", null, src ? h("img", { src, alt: G.PHOTO_LABEL[img.kind] || "" }) : null,
        h("figcaption", { class: "fine" }, G.PHOTO_LABEL[img.kind] || img.kind, state));
    }));

    /* versión digital: el propietario puede comprobar su archivo */
    let digital = null;
    if (c.digital) {
      const out = h("p", { class: "fine", "aria-live": "polite" });
      const file = h("input", { type: "file", onchange: async () => {
        if (!file.files[0]) return;
        out.textContent = "Calculando…";
        const x = await G.sha256Hex(file.files[0]);
        out.textContent = x === c.digital.sha256 ? "✓ Este archivo es la versión digital certificada." : "✗ Este archivo no es el certificado.";
      } });
      digital = h("section", null, h("h2", { class: "label" }, "Versión digital"),
        h("dl", { class: "facts mono" },
          h("dt", null, "Archivo"), h("dd", null, c.digital.name),
          h("dt", null, "Tamaño"), h("dd", null, G.fileSize(c.digital.bytes)),
          h("dt", null, "SHA-256"), h("dd", null, c.digital.sha256)),
        h("label", { class: "field no-print" }, h("span", null, "Comprobar un archivo (no se sube: se revisa en tu navegador)"), file), out);
    }

    /* sello en Bitcoin */
    const chain = h("div", { "aria-live": "polite" });
    function renderChain(st) {
      const proof = st.ots_proof;
      G.fill(chain, 
        st.ots_status === "confirmed"
          ? h("p", null, "Registrado en Bitcoin en el bloque ",
              h("a", { href: "https://mempool.space/block/" + st.ots_block, target: "_blank", rel: "noopener" }, String(st.ots_block)),
              st.ots_block_time ? " (" + G.formatDate(st.ots_block_time) + ")" : "", ". Desde ese momento nadie puede cambiar este certificado sin que se note.")
          : st.ots_status === "pending"
            ? h("p", null, "La huella ya está en los calendarios públicos de OpenTimestamps. Quedará grabada en un bloque de Bitcoin en unas horas.")
            : h("p", { class: "note" }, "El sello en Bitcoin todavía no se ha hecho."),
        h("div", { class: "actions no-print" },
          h("button", { type: "button", class: "btn secondary", onclick: () =>
            G.download(`certificado-${c.id}-r${c.revision}.json`, new Blob([G.recordFileText(cert.record)], { type: "application/json" })) },
            "Descargar archivo del certificado"),
          proof ? h("button", { type: "button", class: "btn secondary", onclick: () =>
            G.download(`certificado-${c.id}-r${c.revision}.json.ots`, new Blob([G.b64ToBytes(proof)], { type: "application/octet-stream" })) },
            "Descargar prueba .ots") : null),
        proof ? h("p", { class: "fine no-print" }, "Para comprobarlo sin depender de este sitio, abre ",
          h("a", { href: "https://opentimestamps.org", target: "_blank", rel: "noopener" }, "opentimestamps.org"),
          " y arrastra los dos archivos.") : null);
    }
    renderChain(cert);
    if (cert.ots_status === "pending") {
      G.call("certificates", { action: "ots_upgrade", code: cert.code }).then(renderChain).catch(() => {});
    }

    const qrUrl = G.verifyUrl(cert.code, publicBase);
    const img = (c.images || []).find((i) => i.kind === "front") || (c.images || [])[0];
    const facts = [
      ["Artista", c.artist], ["Año", c.year], ["Técnica", c.medium], ["Medidas", c.dimensions],
      ["Edición", c.edition], ["Referencia", c.id], ["Poseedor", c.holder], ["Emitido", G.formatDate(c.issued)],
      ["Revisión", String(c.revision)],
    ].filter(([, x]) => x);

    G.fill(root, 
      h("article", { class: "certificate" },
        h("p", { class: "print-only print-brand" }, G.siteName(s)),
        verdict,
        h("header", { class: "cert-head" },
          h("p", { class: "label" }, "Certificado de autenticidad"),
          h("h1", null, h("em", null, c.title), c.year ? ", " + c.year : ""),
          h("p", { class: "cert-artist" }, c.artist)),
        h("div", { class: "cert-body" },
          h("figure", null, img && G.photoUrl(img.src) ? h("img", { src: G.photoUrl(img.src), alt: c.title }) : null),
          h("dl", { class: "facts" }, facts.map(([k, x]) => [h("dt", null, k), h("dd", null, x)]))),
        c.description ? h("p", { class: "description" }, c.description) : null,
        h("section", null, h("h2", { class: "label" }, "Fotografías registradas de la pieza física"), photos),
        digital,
        h("section", null, h("h2", { class: "label" }, "Historia de propiedad al emitirse"),
          (c.provenance || []).length
            ? h("ol", { class: "provenance" }, c.provenance.map((p) => h("li", null, h("time", null, G.formatDate(p.date)), h("span", null, p.event))))
            : h("p", { class: "note" }, "Sin registros.")),
        h("section", null, h("h2", { class: "label" }, "Sello en Bitcoin"), chain),
        h("section", { class: "cert-seal" },
          h("div", null,
            h("h2", { class: "label" }, "Datos para verificar"),
            h("dl", { class: "facts mono" },
              h("dt", null, "Código"), h("dd", null, cert.code),
              h("dt", null, "Huella"), h("dd", null, cert.fingerprint),
              h("dt", null, "Llave"), h("dd", null, G.shortPrint(v.key ? v.key.fingerprint : "")),
              h("dt", null, "Firma"), h("dd", null, "Ed25519"),
              c.supersedes ? [h("dt", null, "Reemplaza a"), h("dd", null, G.shortPrint(c.supersedes))] : null)),
          h("figure", { class: "qr" }, G.qrSvg(qrUrl, 150), h("figcaption", { class: "fine" }, "Escanea para verificar"))),
        h("p", { class: "fine" }, "Este documento es válido mientras la verificación en ", publicBase.replace(/^https:\/\//, ""),
          " lo muestre como vigente. Al cambiar de dueño se emite una nueva revisión y esta queda reemplazada.")),
      h("div", { class: "actions no-print" },
        h("button", { type: "button", class: "btn", onclick: () => print() }, "Imprimir"),
        h("button", { type: "button", class: "btn secondary", onclick: () => G.download(`qr-${c.id}.svg`, G.qrSvgBlob(qrUrl)) }, "Descargar QR (SVG)"),
        h("button", { type: "button", class: "btn secondary", onclick: async () => G.download(`qr-${c.id}.png`, await G.qrPngBlob(qrUrl)) }, "Descargar QR (PNG)")),
      h("section", { class: "verify-tools no-print" },
        h("h2", { class: "label" }, "Trazabilidad de la obra"),
        h("dl", { class: "facts" },
          h("dt", null, "Poseedor actual"), h("dd", null, currentHolder),
          h("dt", null, "Estado"), h("dd", null, work.data ? G.WORK_STATUS[work.data.status] : "")),
        h("h3", null, "Historia de propiedad"),
        (events.data || []).length
          ? h("ol", { class: "provenance" }, events.data.map((e) => h("li", null, h("time", null, G.formatDate(e.happened_on)), h("span", null, e.event))))
          : h("p", { class: "note" }, "Sin registros."),
        h("h3", null, "Certificados emitidos"),
        h("ol", { class: "provenance" }, revisions.map((r) => h("li", null,
          h("time", null, G.formatDate(r.issued_on)),
          h("span", null, "Revisión " + r.revision + " · a nombre de " + r.holder_label + " · ",
            r.code === cert.code ? h("strong", null, "este certificado") : h("a", { href: "verify.html?c=" + r.code }, "ver"),
            r.revision === latest.revision ? " (vigente)" : ""))))));
  }

  /* ---------- registro público ---------- */

  async function showRegistry() {
    const q = h("input", { placeholder: "Código del certificado o referencia de la obra", autocomplete: "off" });
    const fileOut = h("div", { "aria-live": "polite" });
    const file = h("input", { type: "file", accept: ".json,application/json", onchange: () => checkFile(file.files[0], fileOut) });
    const table = h("div", null, h("p", { class: "note" }, "Cargando registro…"));
    G.fill(root, 
      h("h1", { class: "page-title" }, "Registro de obras"),
      h("p", { class: "lead" }, "Cada obra tiene un certificado firmado digitalmente por ", s.artist_name || "el artista",
        " y sellado en Bitcoin. Aquí se puede comprobar quién la posee hoy y toda su historia, sin datos personales."),
      h("form", { class: "row", onsubmit: (e) => {
        e.preventDefault();
        const v = q.value.trim();
        if (/^[a-f0-9]{16}$/i.test(v)) location.href = "verify.html?c=" + v.toLowerCase();
        else if (v) location.href = "verify.html?id=" + encodeURIComponent(v.toUpperCase());
      } }, h("label", { class: "field grow" }, h("span", null, "Buscar"), q), h("button", { class: "btn", type: "submit" }, "Verificar")),
      h("details", { class: "tool-box" }, h("summary", null, "Verificar un archivo de certificado (.json)"),
        h("label", { class: "field" }, h("span", null, "El archivo se revisa en tu navegador; no se sube."), file), fileOut),
      h("section", { class: "verify-tools" }, h("h2", { class: "label" }, "Obras certificadas"), table));

    const r = await sb.rpc("public_registry");
    const rows = r.data || [];
    G.fill(table, rows.length
      ? h("table", { class: "table" },
          h("thead", null, h("tr", null, ["Obra", "Poseedor actual", "Certificado", "Bitcoin"].map((t) => h("th", null, t)))),
          h("tbody", null, rows.map((w) => h("tr", null,
            h("td", null, h("a", { href: "work.html?id=" + encodeURIComponent(w.work_id) }, h("em", null, w.title)), w.year ? ", " + w.year : "", h("span", { class: "fine block" }, w.work_id)),
            h("td", null, w.holder_label),
            h("td", null, h("a", { href: "verify.html?c=" + w.code }, "Revisión " + w.revision), h("span", { class: "fine block" }, G.formatDate(w.issued_on))),
            h("td", null, w.ots_status === "confirmed" ? "Bloque " + w.ots_block : w.ots_status === "pending" ? "En proceso" : "—")))))
      : h("p", { class: "note" }, "Todavía no hay obras certificadas."));
  }

  async function checkFile(f, out) {
    clear(out);
    if (!f) return;
    let record;
    try { record = JSON.parse(await f.text()); } catch (e) {
      G.add(out, h("div", { class: "verdict bad" }, h("strong", null, "Archivo no válido"), "No es un archivo de certificado."));
      return;
    }
    const v = await G.verifyRecord(record, await G.keys());
    if (v.state !== "valid") {
      G.add(out, h("div", { class: "verdict bad" }, h("strong", null, "Certificado no válido"), REASONS[v.code] || "La firma no es válida."));
      return;
    }
    const fp = await G.fingerprint(record);
    const found = (await sb.from("certificates").select("code").eq("fingerprint", fp).maybeSingle()).data;
    G.add(out, found
      ? h("div", { class: "verdict ok" }, h("strong", null, "Firma válida"), "Este archivo es un certificado del registro. ",
          h("a", { href: "verify.html?c=" + found.code }, "Ver su estado"), ".")
      : h("div", { class: "verdict warn" }, h("strong", null, "Firma válida, pero no está en el registro"),
          "Lo firmó el artista, pero no corresponde a ningún certificado publicado."));
  }
})();
