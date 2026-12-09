/* gallery.js: página principal. Obras publicadas y contacto. */
(async function () {
  "use strict";
  const { h, clear, $ } = G;
  const s = await G.mountChrome("works");
  document.title = s.artist_name ? s.artist_name + " · " + G.siteName(s) : G.siteName(s);

  G.add($("intro"), 
    h("h1", null, s.artist_name || "Obras"),
    s.tagline ? h("p", { class: "tagline" }, s.tagline) : null,
    s.statement ? h("p", { class: "statement" }, s.statement) : null);

  const rows = [];
  if (s.contact_email) rows.push(["Correo", h("a", { href: "mailto:" + s.contact_email }, s.contact_email)]);
  if (s.contact_phone) rows.push(["Teléfono", s.contact_phone]);
  if (s.instagram) rows.push(["Instagram", h("a", { href: "https://instagram.com/" + encodeURIComponent(s.instagram), rel: "noopener" }, "@" + s.instagram)]);
  if (s.location) rows.push(["Estudio", s.location]);
  G.add($("contact-body"), 
    h("p", { class: "lead" },
      "Las obras disponibles se compran aquí mismo: creas tu cuenta, eliges la dirección de envío y pagas con tarjeta. ",
      "La pieza viaja asegurada dentro de México con su certificado de autenticidad."),
    h("dl", { class: "facts" }, rows.map(([k, v]) => [h("dt", null, k), h("dd", null, v)])));

  const grid = $("grid");
  const r = await G.sb.from("works")
    .select("id, title, year, medium, dimensions, price_mxn, status, sort_order, published_at, work_photos(path, kind, position)")
    .neq("status", "draft")
    .order("sort_order").order("published_at", { ascending: false, nullsFirst: false });
  if (r.error) {
    G.fill(grid, h("p", { class: "note" }, "No se pudieron cargar las obras. Intenta de nuevo más tarde."));
    return;
  }
  const works = r.data;

  function priceLabel(w) {
    if (w.status === "available") return w.price_mxn ? G.money(w.price_mxn) : "Precio a consultar";
    return G.WORK_STATUS[w.status] || "";
  }

  function card(w) {
    const front = (w.work_photos || []).find((p) => p.kind === "front") || (w.work_photos || [])[0];
    const src = front ? G.photoUrl(front.path) : "";
    return h("a", { class: "card", href: "work.html?id=" + encodeURIComponent(w.id) },
      h("span", { class: "card-image" }, src ? h("img", { src, alt: w.title, loading: "lazy", decoding: "async" }) : null),
      h("span", { class: "card-caption" },
        h("span", { class: "card-title" }, h("em", null, w.title), w.year ? ", " + w.year : ""),
        w.medium ? h("span", null, w.medium) : null,
        w.dimensions ? h("span", null, w.dimensions) : null,
        h("span", { class: "card-price" }, priceLabel(w))));
  }

  function render(mode) {
    const list = mode === "available" ? works.filter((w) => w.status === "available") : works;
    clear(grid);
    $("works-count").textContent = "Obras (" + list.length + ")";
    if (!list.length) {
      G.add(grid, h("p", { class: "note" }, works.length ? "No hay obras disponibles por ahora." : "Todavía no hay obras publicadas."));
      return;
    }
    G.add(grid, ...list.map(card));
  }

  const filter = $("filter");
  if (works.some((w) => w.status === "available") && works.some((w) => w.status !== "available")) {
    filter.hidden = false;
    filter.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-filter]");
      if (!b) return;
      for (const x of filter.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
      render(b.dataset.filter);
    });
  }
  render("all");
})();
