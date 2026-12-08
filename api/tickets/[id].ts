import type { VercelRequest, VercelResponse } from '@vercel/node';
import { neon } from '@neondatabase/serverless';
import { requireSession } from '../_lib/session.js';
import { parseTicketFields } from '../_lib/tickets-validation.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    const data = parseTicketFields(req.body);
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
