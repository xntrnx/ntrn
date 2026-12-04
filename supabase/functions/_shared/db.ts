// Cliente de servidor y autenticación del usuario que llama.
import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2.119.0";
import { HttpError } from "./http.ts";

function secretKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const k = JSON.parse(keys).default;
      if (k) return k;
    } catch { /* usa la llave anterior */ }
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!legacy) throw new Error("Falta la llave secreta de Supabase.");
  return legacy;
}

let client: SupabaseClient | null = null;

/** Cliente con la llave secreta: ignora RLS. Solo para el servidor. */
export function db(): SupabaseClient {
  client ??= createClient(Deno.env.get("SUPABASE_URL")!, secretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

/** El usuario que llama, a partir de su sesión de Supabase Auth. */
export async function requireUser(req: Request): Promise<User> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token || token.startsWith("sb_") || token.split(".").length !== 3) {
    throw new HttpError(401, "Inicia sesión para continuar.");
  }
  const { data, error } = await db().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Tu sesión venció. Vuelve a iniciar sesión.");
  return data.user;
}

export async function requireAdmin(req: Request): Promise<User> {
  const user = await requireUser(req);
  const { data } = await db().from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  if (!data?.is_admin) throw new HttpError(403, "Solo el administrador puede hacer esto.");
  return user;
}

/** Lanza si la consulta falló; devuelve los datos. */
// deno-lint-ignore no-explicit-any
export function ok<T>(r: { data: T; error: any }, what = "la base de datos"): T {
  if (r.error) {
    console.error(what, r.error);
    throw new HttpError(500, "No se pudo consultar " + what + ".");
  }
  return r.data;
}

/** Mensajes para los errores que lanzan las funciones de la base. */
const DB_MESSAGES: Record<string, [number, string]> = {
  OBRA_NO_DISPONIBLE: [409, "Esta obra ya no está disponible."],
  OBRA_SIN_PRECIO: [409, "Esta obra todavía no tiene precio."],
  CERTIFICADO_DESACTUALIZADO: [409, "El certificado de esta obra se está actualizando. Intenta más tarde."],
  PERFIL_INCOMPLETO: [400, "Completa tu nombre y teléfono en tu cuenta antes de comprar."],
  AVISO_NO_ACEPTADO: [400, "Acepta el aviso de privacidad en tu cuenta antes de comprar."],
  DIRECCION_INVALIDA: [400, "Elige una dirección de envío de tu cuenta."],
};

// deno-lint-ignore no-explicit-any
export function dbError(error: any): HttpError {
  const msg = String(error?.message ?? "");
  for (const [code, [status, text]] of Object.entries(DB_MESSAGES)) {
    if (msg.includes(code)) return new HttpError(status, text, code);
  }
  console.error(error);
  return new HttpError(400, msg || "No se pudo completar la operación.");
}

export function siteUrl(settings: { site_url: string }): string {
  const u = (settings.site_url || "").trim();
  if (!/^https:\/\/[^\s]+$/.test(u)) throw new HttpError(500, "Falta la dirección del sitio en Ajustes.");
  return u.endsWith("/") ? u : u + "/";
}
