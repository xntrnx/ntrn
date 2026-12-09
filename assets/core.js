/* core.js: compartido por todas las páginas. Conexión con Supabase, formato
   del certificado (idéntico a supabase/functions/_shared/cert.ts),
   verificación de firmas, códigos QR y utilidades de DOM. */
window.G = (function () {
  "use strict";

  const CFG = window.SITE || {};
  // Formato con el que se firman los certificados nuevos. Los firmados antes
  // (formato /2, que todavía nombraba al poseedor) se siguen verificando.
  const SCHEMA = "ntrn.certificate/3";
  const SCHEMAS = ["ntrn.certificate/2", SCHEMA];
  const te = new TextEncoder();
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  /* ---------- DOM ---------- */

  // Crea elementos sin innerHTML: ningún texto de la base se ejecuta como código.
  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (["value", "checked", "disabled", "hidden", "selected", "required"].includes(k)) n[k] = v;
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }
  // Como append, pero ignora null/false y aplana listas (append escribiría "null").
  function add(node, ...kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      node.append(kid.nodeType ? kid : String(kid));
    }
    return node;
  }
  const fill = (node, ...kids) => add(clear(node), ...kids);
  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }
  const $ = (id) => document.getElementById(id);
  const param = (k) => new URLSearchParams(location.search).get(k);

  // Ejecuta una acción con el botón deshabilitado y muestra el error si falla.
  async function busy(button, fn, label = "Procesando…") {
    const text = button ? button.textContent : "";
    if (button) { button.disabled = true; button.textContent = label; }
    try { return await fn(); }
    catch (e) { alert(e && e.message ? e.message : String(e)); }
    finally { if (button) { button.disabled = false; button.textContent = text; } }
  }

  function message(el, text, kind) {
    clear(el);
    if (!text) { el.hidden = true; return; }
    el.hidden = false;
    el.className = "msg" + (kind ? " " + kind : "");
    el.append(text);
  }

  function download(name, blob) {
    const a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ---------- bytes ---------- */

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }
  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  async function sha256Hex(data) {
    const buf = data instanceof Blob ? await data.arrayBuffer() : data;
    return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)));
  }
  // 16 caracteres en grupos de cuatro: fácil de leer en voz alta.
  const shortPrint = (h) => String(h || "").slice(0, 16).toUpperCase().match(/.{1,4}/g)?.join(" ") || "";

  /* ---------- formato del certificado ---------- */

  // Forma canónica: llaves ordenadas y solo enteros. El mismo certificado
  // da siempre exactamente los mismos bytes.
  function canonical(v) {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") {
      if (!Number.isSafeInteger(v)) throw new Error("Solo se permiten enteros en un certificado.");
      return v;
    }
    if (Array.isArray(v)) return v.map(canonical);
    if (typeof v === "object") {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = canonical(v[k]);
      return o;
    }
    throw new Error("Valor no permitido en un certificado.");
  }
  const canonicalString = (v) => JSON.stringify(canonical(v));
  // Bytes que firma el artista. El prefijo impide reutilizar la firma para otra cosa.
  const signedBytes = (cert) => {
    if (!SCHEMAS.includes(cert.schema)) throw new Error("Formato de certificado desconocido.");
    return te.encode(cert.schema + "\n" + canonicalString(cert));
  };
  // El archivo del certificado: lo que se sella en Bitcoin.
  const recordFileText = (record) => canonicalString({ certificate: record.certificate, signature: record.signature });
  const fingerprint = (record) => sha256Hex(te.encode(recordFileText(record)));
  const keyFingerprint = (pub) => sha256Hex(b64ToBytes(pub));

  /* Verifica un certificado firmado contra las llaves del sitio.
     { state: "valid" | "invalid" | "unsupported", code, key } */
  async function verifyRecord(record, keys) {
    const c = record && record.certificate;
    const s = record && record.signature;
    if (!c || !s || !SCHEMAS.includes(c.schema) || s.alg !== "Ed25519" ||
        typeof s.publicKey !== "string" || typeof s.value !== "string") {
      return { state: "invalid", code: "malformed" };
    }
    if (!window.crypto || !crypto.subtle) return { state: "unsupported" };
    const key = (keys || []).find((k) => k.public_key === s.publicKey);
    if (!key) return { state: "invalid", code: "unknown-key" };
    let ok;
    try {
      const pk = await crypto.subtle.importKey("raw", b64ToBytes(s.publicKey), { name: "Ed25519" }, false, ["verify"]);
      ok = await crypto.subtle.verify({ name: "Ed25519" }, pk, b64ToBytes(s.value), signedBytes(c));
    } catch (e) {
      if (e && e.name === "NotSupportedError") return { state: "unsupported" };
      return { state: "invalid", code: "malformed" };
    }
    if (!ok) return { state: "invalid", code: "bad-signature" };
    if (key.status === "revoked") return { state: "invalid", code: "revoked-key", key };
    return { state: "valid", key };
  }

  /* ---------- código QR (SVG, sin dependencias de red) ---------- */

  function qrSvg(text, size = 180) {
    const q = window.qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount(), m = 4, total = n + m * 2;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${total} ${total}`);
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Código QR: " + text);
    const bg = document.createElementNS(NS, "rect");
    bg.setAttribute("width", total); bg.setAttribute("height", total); bg.setAttribute("fill", "#fff");
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d); path.setAttribute("fill", "#000");
    svg.append(bg, path);
    return svg;
  }
  function qrSvgBlob(text) {
    const svg = qrSvg(text, 1024);
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  }
  async function qrPngBlob(text, px = 1200) {
    const img = new Image();
    const url = URL.createObjectURL(qrSvgBlob(text));
    await new Promise((ok, fail) => { img.onload = ok; img.onerror = fail; img.src = url; });
    const canvas = h("canvas", { width: px, height: px });
    canvas.getContext("2d").drawImage(img, 0, 0, px, px);
    URL.revokeObjectURL(url);
    return new Promise((ok) => canvas.toBlob(ok, "image/png"));
  }

  /* ---------- datos ---------- */

  let settingsCache = null;
  async function settings() {
    if (!settingsCache) {
      const { data } = await sb.from("shop_settings").select("*").maybeSingle();
      settingsCache = data || { site_name: "", artist_name: "", tagline: "", statement: "", contact_email: "", site_url: "", id_prefix: "OBRA" };
    }
    return settingsCache;
  }
  async function keys() {
    const { data, error } = await sb.from("signing_keys").select("*");
    if (error) throw error;
    return data || [];
  }
  const PHOTO_RE = /^[A-Z0-9-]+\/[a-z]+-[a-f0-9]{12}\.(jpg|png|webp)$/;
  const photoUrl = (path) => PHOTO_RE.test(path || "")
    ? `${CFG.supabaseUrl}/storage/v1/object/public/obras/${path}` : "";

  async function session() {
    const { data } = await sb.auth.getSession();
    return data.session;
  }
  let profileCache;
  async function profile(force) {
    if (profileCache !== undefined && !force) return profileCache;
    const s = await session();
    if (!s) return (profileCache = null);
    const { data } = await sb.from("profiles").select("*").eq("id", s.user.id).maybeSingle();
    return (profileCache = data || null);
  }

  // Llama a una función del servidor. Lanza Error con el mensaje en español.
  async function call(fn, body) {
    const s = await session();
    const headers = { "Content-Type": "application/json", apikey: CFG.supabaseKey };
    if (s) headers.Authorization = "Bearer " + s.access_token;
    let res;
    try {
      res = await fetch(`${CFG.supabaseUrl}/functions/v1/${fn}`, { method: "POST", headers, body: JSON.stringify(body) });
    } catch (e) {
      throw new Error("No hay conexión con el servidor. Revisa tu internet e intenta de nuevo.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "El servidor no respondió (" + res.status + ").");
      err.code = data.code || "";
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Lanza un Error legible si una consulta de Supabase falló.
  function must(r) {
    if (r.error) throw new Error(r.error.message || "No se pudo completar la operación.");
    return r.data;
  }

  /* ---------- formato ---------- */

  const mxn = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 0 });
  const money = (n) => mxn.format(Number(n) || 0) + " MXN";
  const fileSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
  function formatDate(iso) {
    if (!iso) return "";
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)) : new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: m ? "UTC" : undefined });
  }
  function formatDateTime(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleString("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function today() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());
  }

  const WORK_STATUS = {
    draft: "Borrador", available: "Disponible", reserved: "Apartada", sold: "Vendida", not_for_sale: "No está a la venta",
  };
  const ORDER_STATUS = {
    pending_payment: "Esperando pago", awaiting_payment: "Pago en efectivo pendiente", paid: "Pagado",
    label_failed: "Pagado · guía pendiente", label_created: "Preparando envío", shipped: "En camino",
    delivered: "Entregado", expired: "Venció sin pago", cancelled: "Cancelado", refunded: "Reembolsado",
  };
  // Lo que ve el comprador: los problemas internos de la guía no se le muestran.
  const BUYER_STATUS = { ...ORDER_STATUS, label_failed: "Preparando envío", paid: "Pagado · preparando envío" };
  const PHOTO_KINDS = [
    ["front", "Frente", "La obra completa, de frente, con luz pareja."],
    ["back", "Reverso", "La parte trasera completa: bastidor, etiquetas, marcas."],
    ["signature", "Firma", "Acercamiento a la firma del artista."],
    ["detail", "Detalle", "Acercamiento a la textura o un detalle característico."],
    ["side", "Canto", "Un lado de la pieza, para mostrar grosor y montaje."],
  ];
  // Estados de México con la clave de 2 letras que usan Envia y la base.
  const STATES = {
    AG: "Aguascalientes", BC: "Baja California", BS: "Baja California Sur", CM: "Campeche", CS: "Chiapas",
    CH: "Chihuahua", CX: "Ciudad de México", CO: "Coahuila", CL: "Colima", DG: "Durango", GT: "Guanajuato",
    GR: "Guerrero", HG: "Hidalgo", JA: "Jalisco", MI: "Michoacán", MO: "Morelos", EM: "Estado de México",
    NA: "Nayarit", NL: "Nuevo León", OA: "Oaxaca", PU: "Puebla", QT: "Querétaro", QR: "Quintana Roo",
    SL: "San Luis Potosí", SI: "Sinaloa", SO: "Sonora", TB: "Tabasco", TM: "Tamaulipas", TL: "Tlaxcala",
    VE: "Veracruz", YU: "Yucatán", ZA: "Zacatecas",
  };
  const PHOTO_LABEL = Object.fromEntries(PHOTO_KINDS.map(([k, l]) => [k, l]).concat([["extra", "Adicional"]]));

  /* Formulario de dirección en México. El código postal llena el estado, la
     ciudad y la lista de colonias (el servidor vuelve a validar todo). */
  function addressForm(pre = {}, opts = {}) {
    const input = (name, attrs = {}) => h("input", { name, value: pre[name] ?? "", autocomplete: attrs.ac, ...attrs, ac: null });
    const field = (label, control, cls = "") => h("label", { class: "field " + cls }, h("span", null, label), control);
    const recipient = input("recipient", { ac: "name", maxlength: 120, required: true });
    const phone = input("phone", { ac: "tel", inputmode: "tel", maxlength: 20, required: true, placeholder: "10 dígitos" });
    const cp = input("postal_code", { ac: "postal-code", inputmode: "numeric", maxlength: 5, pattern: "[0-9]{5}", required: true });
    const district = h("select", { name: "district", required: true }, h("option", { value: "" }, "Escribe el código postal"));
    const city = input("city", { ac: "address-level2", maxlength: 120, required: true });
    const state = h("input", { name: "state_name", readonly: true, value: STATES[pre.state] || "", tabindex: -1 });
    const street = input("street", { ac: "address-line1", maxlength: 120, required: true });
    const number = input("number", { maxlength: 20, required: true });
    const interior = input("interior", { maxlength: 20 });
    const reference = input("reference", { maxlength: 200, placeholder: "Entre calles, color de fachada…" });
    const note = h("p", { class: "fine", hidden: true });
    let stateCode = pre.state || "";
    let lastCp = "";

    async function lookup() {
      const v = cp.value.trim();
      if (!/^\d{5}$/.test(v) || v === lastCp) return;
      lastCp = v;
      note.hidden = true;
      fill(district, h("option", { value: "" }, "Buscando…"));
      try {
        const info = await call("account", { action: "zip_lookup", cp: v });
        stateCode = info.state;
        state.value = STATES[info.state] || info.state;
        if (!city.value || city.dataset.auto === "1") { city.value = info.city; city.dataset.auto = "1"; }
        fill(district, h("option", { value: "" }, "Elige la colonia"),
          info.suburbs.map((s) => h("option", { value: s, selected: s === pre.district }, s)));
      } catch (e) {
        stateCode = "";
        state.value = "";
        fill(district, h("option", { value: "" }, "Código postal no válido"));
        note.hidden = false;
        note.textContent = e.message;
      }
    }
    cp.addEventListener("input", lookup);
    city.addEventListener("input", () => { city.dataset.auto = "0"; });
    if (pre.postal_code) lookup();

    const node = h("div", { class: "address-form" },
      opts.noRecipient ? null : h("div", { class: "row" }, field("Nombre de quien recibe", recipient, "grow"), field("Teléfono", phone)),
      h("div", { class: "row" }, field("Código postal", cp), field("Colonia", district, "grow")),
      note,
      h("div", { class: "row" }, field("Ciudad o municipio", city, "grow"), field("Estado", state, "grow")),
      h("div", { class: "row" }, field("Calle", street, "grow"), field("Número exterior", number), field("Interior", interior)),
      field("Referencias para la paquetería", reference));
    return {
      node,
      read: () => ({
        recipient: recipient.value.trim(), phone: phone.value.trim(), postal_code: cp.value.trim(),
        district: district.value, city: city.value.trim(), state: stateCode, street: street.value.trim(),
        number: number.value.trim(), interior: interior.value.trim(), reference: reference.value.trim(),
      }),
    };
  }

  function siteBase() {
    return location.origin + location.pathname.replace(/[^/]*$/, "");
  }
  const verifyUrl = (code, base) => (base || siteBase()).replace(/\/?$/, "/") + "verify.html?c=" + code;
  // Solo se permiten regresos a páginas de este sitio.
  function safeNext(v) {
    return /^[a-z]+\.html(\?[A-Za-z0-9=&%._-]*)?$/.test(v || "") ? v : null;
  }

  /* ---------- encabezado y pie ---------- */

  const SITE_NAME = "unapausa galería";
  const siteName = (s) => ((s && s.site_name) || "").trim() || SITE_NAME;
  function storedName() {
    try { return localStorage.getItem("ntrn.site_name") || ""; } catch (e) { return ""; }
  }
  function hasStoredSession() {
    try { return Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k)); } catch (e) { return false; }
  }
  function drawChrome(current, name, isAdmin, signedIn) {
    const header = $("site-header");
    const footer = $("site-footer");
    if (header) {
      const link = (href, label, key) => h("a", { href, "aria-current": current === key ? "page" : null }, label);
      fill(header,
        h("a", { class: "wordmark", href: "index.html", "aria-label": name + ", inicio" }, name),
        h("nav", { "aria-label": "Principal" },
          link("index.html", "Obras", "works"),
          link("verify.html", "Registro", "verify"),
          isAdmin ? link("admin.html", "Admin", "admin") : null,
          link("cuenta.html", signedIn ? "Mi cuenta" : "Entrar", "account")));
    }
    if (footer) {
      fill(footer,
        h("p", null, "Cada obra se entrega con un certificado de autenticidad firmado digitalmente y sellado en Bitcoin. ",
          h("a", { href: "verify.html" }, "Verificar un certificado")),
        h("p", null, h("a", { href: "legal.html" }, "Aviso de privacidad y términos"), " · © " + new Date().getFullYear() + " " + name));
    }
  }

  // La cabecera se dibuja de inmediato y se completa al llegar los datos.
  let chromeCurrent;
  async function mountChrome(current) {
    chromeCurrent = current;
    drawChrome(current, storedName() || SITE_NAME, false, hasStoredSession());
    const s = await settings();
    const name = siteName(s);
    try { localStorage.setItem("ntrn.site_name", name); } catch (e) { /* sin almacenamiento */ }
    const p = await profile();
    drawChrome(current, name, !!(p && p.is_admin), !!p);
    if (document.title && !document.title.includes(name)) document.title = document.title + " · " + name;
    return s;
  }
  // Al entrar o salir, la cabecera cambia («Entrar» / «Mi cuenta» / «Admin»).
  sb.auth.onAuthStateChange((event) => {
    if (event !== "SIGNED_IN" && event !== "SIGNED_OUT") return;
    profileCache = undefined;
    if (chromeCurrent !== undefined) setTimeout(() => mountChrome(chromeCurrent), 0);
  });

  return {
    CFG, SCHEMA, sb, h, clear, $, param, busy, message, download,
    b64ToBytes, bytesToB64, hex, sha256Hex, shortPrint,
    add, fill, siteName,
    canonical, canonicalString, signedBytes, recordFileText, fingerprint, keyFingerprint, verifyRecord,
    qrSvg, qrSvgBlob, qrPngBlob,
    settings, keys, photoUrl, session, profile, call, must,
    money, fileSize, formatDate, formatDateTime, today,
    WORK_STATUS, ORDER_STATUS, BUYER_STATUS, PHOTO_KINDS, PHOTO_LABEL, STATES, addressForm,
    siteBase, verifyUrl, safeNext, mountChrome,
  };
})();
