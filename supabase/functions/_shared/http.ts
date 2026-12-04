// Respuestas, CORS y manejo de errores comunes a todas las funciones.

export const cors: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Error con un mensaje apto para mostrarse al usuario. */
export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "") {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
  });
}

// deno-lint-ignore no-explicit-any
type Body = Record<string, any>;

/** Envuelve una función POST con CORS, lectura del cuerpo y errores. */
export function handler(fn: (req: Request, body: Body) => Promise<unknown>) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
    try {
      let body: Body;
      try {
        body = await req.json();
      } catch {
        throw new HttpError(400, "La solicitud no es válida.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new HttpError(400, "La solicitud no es válida.");
      }
      const out = await fn(req, body);
      return out instanceof Response ? out : json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      console.error(e);
      return json({ error: "Ocurrió un error. Intenta de nuevo en unos minutos." }, 500);
    }
  };
}

export function str(v: unknown, max = 500): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
