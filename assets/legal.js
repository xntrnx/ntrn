/* legal.js: completa el aviso con los datos del responsable guardados en Ajustes. */
(async function () {
  "use strict";
  const s = await G.mountChrome("legal");
  const values = s;
  for (const el of document.querySelectorAll("[data-s]")) {
    const v = String(values[el.dataset.s] || "").trim();
    if (v) el.textContent = v;
  }
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
