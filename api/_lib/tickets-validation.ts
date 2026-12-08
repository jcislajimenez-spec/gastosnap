// Reglas de validación de tickets compartidas por POST /api/tickets y PUT /api/tickets/[id].
// Este archivo NO es una ruta: Vercel ignora los archivos con prefijo "_" dentro de /api.

export const CATEGORIES = [
  'Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud',
  'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros',
];

export type TicketFields = { description: string; amount: number; date: string; category: string };

// Fecha real de calendario en formato AAAA-MM-DD (rechaza 2026-02-30, 2026-13-01…).
export function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// Solo los cuatro campos editables. Devuelve null si algo no es válido.
export function parseTicketFields(body: unknown): TicketFields | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;

  if (typeof b.description !== 'string') return null;
  const description = b.description.trim();
  if (description.length > 120) return null;

  const amount = b.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount >= 1e7) return null;
  // Máximo 2 decimales: el importe debe ser exactamente el número de céntimos entero / 100.
  // Exacto en coma flotante (la división redondea al double más cercano, que es el que produce
  // JSON para "8.78"); rechaza también importes diminutos como 0.000000001.
  if (Math.round(amount * 100) / 100 !== amount) return null;

  if (typeof b.date !== 'string' || !isCalendarDate(b.date)) return null;

  if (typeof b.category !== 'string' || !CATEGORIES.includes(b.category)) return null;

  return { description, amount, date: b.date, category: b.category };
}

// Alta: los cuatro campos más el usuario (obligatorio, 1–40 caracteres; la familia se define en
// cada móvil, así que no hay lista cerrada). id, created_at y user_id del cliente se ignoran.
export function parseTicketCreate(body: unknown): (TicketFields & { user_name: string }) | null {
  const fields = parseTicketFields(body);
  if (!fields) return null;
  const raw = (body as Record<string, unknown>).user_name;
  if (typeof raw !== 'string') return null;
  const user_name = raw.trim();
  if (user_name.length < 1 || user_name.length > 40) return null;
  return { ...fields, user_name };
}
