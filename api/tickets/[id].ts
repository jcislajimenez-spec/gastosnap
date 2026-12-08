import type { VercelRequest, VercelResponse } from '@vercel/node';
import { neon } from '@neondatabase/serverless';
import { requireSession } from '../_lib/session.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CATEGORIES = [
  'Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud',
  'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros',
];

// Fecha real de calendario en formato AAAA-MM-DD (rechaza 2026-02-30, 2026-13-01…).
function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// Solo los cuatro campos editables. Devuelve null si algo no es válido.
function parseTicketUpdate(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;

  if (typeof b.description !== 'string') return null;
  const description = b.description.trim();
  if (description.length > 120) return null;

  const amount = b.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount >= 1e7) return null;
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return null; // máximo 2 decimales

  if (typeof b.date !== 'string' || !isCalendarDate(b.date)) return null;

  if (typeof b.category !== 'string' || !CATEGORIES.includes(b.category)) return null;

  return { description, amount, date: b.date, category: b.category };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireSession(req, res)) return;
  const sql = neon(process.env.DATABASE_URL!);

  if (req.method === 'DELETE') {
    try {
      const { id } = req.query;

      await sql`
        DELETE FROM tickets
        WHERE id = ${id}
      `;

      return res.status(200).json({ ok: true });
    } catch (error) {
      console.error('[DELETE /api/tickets/[id]]', error);
      return res.status(500).json({ error: 'Error borrando ticket' });
    }
  }

  if (req.method === 'PUT') {
    const { id } = req.query;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      return res.status(400).json({ error: 'Identificador no válido' });
    }
    const data = parseTicketUpdate(req.body);
    if (!data) {
      return res.status(400).json({ error: 'Datos del ticket no válidos' });
    }

    try {
      // user_name, user_id y created_at no se modifican
      const result = await sql`
        UPDATE tickets
        SET description = ${data.description},
            amount = ${data.amount},
            date = ${data.date},
            category = ${data.category}
        WHERE id = ${id}
        RETURNING *
      `;

      if (result.length === 0) {
        return res.status(404).json({ error: 'Ticket no encontrado' });
      }
      return res.status(200).json(result[0]);
    } catch (error) {
      console.error('[PUT /api/tickets/[id]]', error);
      return res.status(500).json({ error: 'Error actualizando ticket' });
    }
  }

  return res.status(405).json({ error: 'Método no permitido' });
}
