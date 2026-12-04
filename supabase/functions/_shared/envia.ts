// Envia.com: validación de código postal, cotización, guía, cancelación y rastreo.
// Referencia: https://docs.envia.com (flujo nacional México).
//
// Detalles de la API que este módulo respeta:
//   * Los errores llegan con HTTP 200 y "meta": "error". Una respuesta sin
//     "meta" también es un error. Los de autenticación son texto plano.
//   * Estafeta "ground" se cotiza pero no se puede contratar (código 1172):
//     se prueba el siguiente servicio de la misma cotización.
//   * Si generar la guía no responde, la guía puede existir y estar cobrada:
//     no se reintenta a ciegas.

export class EnviaError extends Error {
  constructor(public code: string, message: string, public uncertain = false) {
    super(message);
  }
}

const QUOTE_ONLY = new Set(["estafeta:ground"]);

function apiHost(): string {
  return Deno.env.get("ENVIA_ENV") === "production" ? "https://api.envia.com" : "https://api-test.envia.com";
}

function token(): string {
  const t = Deno.env.get("ENVIA_API_TOKEN");
  if (!t) throw new EnviaError("CONFIG", "Los envíos todavía no están configurados (falta ENVIA_API_TOKEN).");
  return t;
}

export interface ZipInfo {
  state: string;
  city: string;
  suburbs: string[];
}

/** Datos de un código postal mexicano. null si no existe. No requiere token. */
export async function zipLookup(cp: string): Promise<ZipInfo | null> {
  if (!/^\d{5}$/.test(cp)) return null;
  const res = await fetch(`https://geocodes.envia.com/zipcode/MX/${cp}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new EnviaError("GEOCODES", "No se pudo validar el código postal. Intenta de nuevo.");
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) return null;
  const r = rows[0];
  const state = r?.state?.code?.["2digit"];
  if (!state) return null;
  const suburbs = new Set<string>();
  for (const row of rows) for (const s of row?.suburbs ?? []) if (typeof s === "string") suburbs.add(s);
  return { state, city: String(r.locality ?? ""), suburbs: [...suburbs].sort((a, b) => a.localeCompare(b, "es")) };
}

// deno-lint-ignore no-explicit-any
async function call(path: string, body: unknown, timeoutMs = 30000): Promise<any> {
  let res: Response;
  try {
    res = await fetch(apiHost() + path, {
      method: "POST",
      headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new EnviaError("TIMEOUT", "Envia no respondió a tiempo (" + (e as Error).name + ").", true);
  }
  const text = await res.text();
  // deno-lint-ignore no-explicit-any
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new EnviaError("NO_JSON", "Envia respondió algo inesperado (HTTP " + res.status + ").", true);
  }
  if (typeof j === "string") throw new EnviaError("AUTH", "Envia rechazó la credencial: " + j);
  if (j?.meta === "error") {
    const e = j.error ?? {};
    throw new EnviaError(String(e.code ?? "ERROR"), String(e.message || e.description || "Error de Envia."));
  }
  if (!j?.meta) {
    throw new EnviaError("UNMANAGED", "Envia devolvió un error sin formato" + (j?.reference ? " (ref. " + j.reference + ")" : "") + ".", true);
  }
  return j;
}

export interface Origin {
  origin_name: string; origin_company: string; origin_phone: string; origin_email: string;
  origin_street: string; origin_number: string; origin_district: string; origin_city: string;
  origin_state: string; origin_postal_code: string; origin_reference: string;
  carrier: string; preferred_service: string; insure: boolean;
}

export interface Destination {
  recipient: string; phone: string; email: string; street: string; number: string; interior: string;
  district: string; city: string; state: string; postal_code: string; reference: string;
}

export interface Parcel {
  price_mxn: number; weight_kg: number; length_cm: number; width_cm: number; height_cm: number;
}

function addresses(o: Origin, d: Destination) {
  const ref = [d.interior ? "Interior " + d.interior : "", d.reference].filter(Boolean).join(". ");
  return {
    origin: {
      name: o.origin_name, company: o.origin_company || undefined, phone: o.origin_phone,
      email: o.origin_email || undefined, street: o.origin_street, number: o.origin_number,
      district: o.origin_district, city: o.origin_city, state: o.origin_state, country: "MX",
      postalCode: o.origin_postal_code, reference: o.origin_reference || undefined,
    },
    destination: {
      name: d.recipient, phone: d.phone, email: d.email || undefined, street: d.street, number: d.number,
      district: d.district, city: d.city, state: d.state, country: "MX", postalCode: d.postal_code,
      reference: ref || undefined,
    },
  };
}

function packages(p: Parcel, insured: boolean) {
  return [{
    type: "box",
    content: "Obra de arte original",
    amount: 1,
    declaredValue: p.price_mxn,
    weight: Number(p.weight_kg),
    weightUnit: "KG",
    lengthUnit: "CM",
    dimensions: { length: p.length_cm, width: p.width_cm, height: p.height_cm },
    ...(insured ? { additionalServices: [{ service: "envia_insurance", data: { amount: String(p.price_mxn) } }] } : {}),
  }];
}

export interface Rate {
  carrier: string; service: string; label: string; estimate: string; price: number; currency: string;
}

/** Cotiza con la paquetería configurada. Devuelve los servicios contratables, del más barato al más caro. */
export async function rate(o: Origin, d: Destination, p: Parcel): Promise<Rate[]> {
  const j = await call("/ship/rate/", {
    ...addresses(o, d),
    packages: packages(p, o.insure),
    shipment: { type: 1, carrier: o.carrier },
  });
  // deno-lint-ignore no-explicit-any
  const rows: Rate[] = (Array.isArray(j.data) ? j.data : []).map((r: any) => ({
    carrier: String(r.carrier ?? o.carrier),
    service: String(r.service ?? ""),
    label: String(r.serviceDescription ?? r.service ?? ""),
    estimate: String(r.deliveryEstimate ?? ""),
    price: Number(r.totalPrice),
    currency: String(r.currency ?? ""),
  }));
  return rows
    .filter((r) => r.service && Number.isFinite(r.price) && r.price > 0 && r.currency === "MXN")
    .filter((r) => !QUOTE_ONLY.has(`${r.carrier}:${r.service}`))
    .sort((a, b) => a.price - b.price);
}

/** El servicio preferido si se ofrece; si no, el más barato. */
export function pick(rates: Rate[], preferred: string, exclude: string[] = []): Rate | null {
  const usable = rates.filter((r) => !exclude.includes(r.service));
  return usable.find((r) => r.service === preferred) ?? usable[0] ?? null;
}

export interface Label {
  carrier: string; service: string; trackingNumber: string; trackUrl: string; label: string; price: number;
}

/**
 * Genera la guía. Si el servicio resulta ser solo de cotización (1172),
 * vuelve a cotizar y prueba el siguiente, hasta 3 intentos.
 */
export async function generate(o: Origin, d: Destination, p: Parcel, service: string): Promise<Label> {
  const tried: string[] = [];
  let current: string | null = service;
  for (let attempt = 0; attempt < 3 && current; attempt++) {
    tried.push(current);
    try {
      const j = await call("/ship/generate/", {
        ...addresses(o, d),
        packages: packages(p, o.insure),
        shipment: { type: 1, carrier: o.carrier, service: current },
        settings: { printFormat: "PDF", printSize: "STOCK_4X6", currency: "MXN" },
      }, 60000);
      const r = Array.isArray(j.data) ? j.data[0] : j.data;
      if (!r?.trackingNumber || !r?.label) {
        throw new EnviaError("NO_LABEL", "Envia no devolvió número de guía.", true);
      }
      return {
        carrier: String(r.carrier ?? o.carrier), service: String(r.service ?? current),
        trackingNumber: String(r.trackingNumber), trackUrl: String(r.trackUrl ?? ""),
        label: String(r.label), price: Number(r.totalPrice ?? 0),
      };
    } catch (e) {
      if (!(e instanceof EnviaError) || e.code !== "1172") throw e;
      const next = pick(await rate(o, d, p), o.preferred_service, tried);
      current = next?.service ?? null;
    }
  }
  throw new EnviaError("NO_SERVICE", "Ningún servicio de la paquetería aceptó generar la guía.");
}

export async function cancel(carrier: string, trackingNumber: string): Promise<void> {
  await call("/ship/cancel/", { carrier, trackingNumber });
}

export interface Track {
  trackingNumber: string; status: string; trackUrl: string; deliveredAt: string | null;
}

export async function track(trackingNumber: string): Promise<Track | null> {
  const j = await call("/ship/generaltrack/", { trackingNumbers: [trackingNumber] });
  const r = Array.isArray(j.data) ? j.data.find((x: { trackingNumber?: string }) => x.trackingNumber === trackingNumber) ?? j.data[0] : null;
  if (!r) return null;
  return {
    trackingNumber: String(r.trackingNumber), status: String(r.status ?? ""),
    trackUrl: String(r.trackUrl ?? ""), deliveredAt: r.deliveredAt ?? null,
  };
}

/** Estado del pedido según el estado de Envia. null = no cambia. */
export function orderStatusFor(enviaStatus: string): "shipped" | "delivered" | null {
  const s = enviaStatus.toLowerCase();
  if (s === "delivered") return "delivered";
  if (["picked up", "shipped", "in transit", "out for delivery"].includes(s)) return "shipped";
  return null;
}
