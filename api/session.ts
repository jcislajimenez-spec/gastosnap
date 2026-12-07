import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleSession } from './_lib/session.js';

// GET    → estado de la sesión (200 / 401)
// POST   → login con { password }
// DELETE → cierre de sesión en este dispositivo
export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleSession(req, res);
}
