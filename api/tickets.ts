import type { VercelRequest, VercelResponse } from '@vercel/node';
import { neon } from '@neondatabase/serverless';
import { requireSession } from './_lib/session.js';
import { parseTicketCreate } from './_lib/tickets-validation.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireSession(req, res)) return;
  const sql = neon(process.env.DATABASE_URL!);

  if (req.method === 'GET') {
    try {
      const tickets = await sql`SELECT * FROM tickets ORDER BY date DESC`;
      return res.status(200).json(tickets);
    } catch (error) {
      console.error('[GET /api/tickets]', error);
      return res.status(500).json({ error: 'Error cargando tickets' });
    }
  }

  if (req.method === 'POST') {
    // Se valida antes de consultar Neon. id, created_at y user_id del cliente se ignoran.
    const data = parseTicketCreate(req.body);
    if (!data) {
      return res.status(400).json({ error: 'Datos del ticket no válidos' });
    }

    try {
      const result = await sql`
        INSERT INTO tickets (description, amount, date, category, user_name, user_id)
        VALUES (${data.description}, ${data.amount}, ${data.date}, ${data.category}, ${data.user_name}, ${null})
        RETURNING *
      `;

      return res.status(200).json(result[0]);
    } catch (error) {
      console.error('[POST /api/tickets]', error);
      return res.status(500).json({ error: 'Error guardando ticket' });
    }
  }

  return res.status(405).json({ error: 'Método no permitido' });
}