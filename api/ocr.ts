import type { VercelRequest, VercelResponse } from '@vercel/node';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { requireSession } from './_lib/session.js';

// Lectura de tickets con Gemini desde el servidor.
// La clave (GEMINI_SERVER_KEY) solo existe aquí: nunca llega al navegador.
// La foto se procesa en memoria y no se guarda ni se registra.

const MODEL = 'gemini-3-flash-preview';
// Por debajo de 60 s: el máximo de Vercel Hobby incluso sin Fluid compute.
const GEMINI_TIMEOUT_MS = 55_000;

// 3 MB de imagen = ~4 MB en base64: por debajo del límite de 4,5 MB de Vercel.
// El cliente reduce las fotos a JPEG de ~0,2-0,8 MB; el margen cubre el envío del original
// cuando el navegador no puede reducirla (p. ej. HEIC fuera de Safari).
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

const CATEGORIES = [
  'Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud',
  'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros',
];

const PROMPT =
  'Analiza este ticket de compra. Extrae la siguiente información en formato JSON: el nombre del comercio (merchant), el importe total como número (amount), la fecha en formato YYYY-MM-DD (date), y una categoría sugerida (category) que debe ser una de las siguientes: Alimentación, Restaurantes, Transporte, Ocio, Suministros, Compras, Salud, Educación, Hogar, Mascotas, Viajes, Seguros, Tecnología, Otros.';

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    merchant: { type: Type.STRING, description: 'Nombre del comercio' },
    amount: { type: Type.NUMBER, description: 'Importe total del ticket' },
    date: { type: Type.STRING, description: 'Fecha de la compra en formato YYYY-MM-DD' },
    category: { type: Type.STRING, description: 'Categoría sugerida (Alimentación, Restaurantes, Transporte, Ocio, Suministros, Compras, Salud, Educación, Hogar, Mascotas, Viajes, Seguros, Tecnología, Otros)' },
  },
  required: ['merchant', 'amount', 'date', 'category'],
};

// Comprueba que el contenido real coincide con el formato declarado.
function matchesSignature(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  switch (mime) {
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/png':
      return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    case 'image/heic':
    case 'image/heif':
      return buf.toString('ascii', 4, 8) === 'ftyp' &&
        ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(buf.toString('ascii', 8, 12));
    default:
      return false;
  }
}

// Respuesta de Gemini que no cumple el esquema: se trata como fallo de lectura (formulario manual).
// Solo guarda el nombre del campo, nunca su valor.
class InvalidOcrResponse extends Error {
  constructor(public field: string) { super(`Respuesta inválida: ${field}`); this.name = 'InvalidOcrResponse'; }
}

// Fecha real de calendario en formato AAAA-MM-DD (rechaza 2026-02-30, 2026-13-01…).
function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// Valida la estructura y los tipos; solo se permiten normalizaciones menores
// (espacios y longitud del comercio, redondeo a céntimos, categoría fuera de lista → Otros).
function validate(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InvalidOcrResponse('estructura');
  const r = raw as Record<string, unknown>;

  if (typeof r.merchant !== 'string') throw new InvalidOcrResponse('merchant');
  const merchant = r.merchant.trim().slice(0, 120);

  if (typeof r.amount !== 'number' || !Number.isFinite(r.amount) || r.amount < 0 || r.amount >= 1e7) {
    throw new InvalidOcrResponse('amount');
  }
  const amount = Math.round(r.amount * 100) / 100;

  if (typeof r.date !== 'string' || !isCalendarDate(r.date.trim())) throw new InvalidOcrResponse('date');
  const date = r.date.trim();

  if (typeof r.category !== 'string') throw new InvalidOcrResponse('category');
  const category = CATEGORIES.includes(r.category.trim()) ? r.category.trim() : 'Otros';

  return { merchant, amount, date, category };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireSession(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const apiKey = process.env.GEMINI_SERVER_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'Lectura automática no disponible' });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const { image, mimeType } = body;

  if (typeof mimeType !== 'string' || !ALLOWED_MIME.has(mimeType)) {
    return res.status(415).json({ error: 'Formato de imagen no admitido' });
  }
  if (typeof image !== 'string' || image.length === 0) {
    return res.status(400).json({ error: 'Imagen no válida' });
  }
  if (image.length > MAX_BASE64_LENGTH) {
    return res.status(413).json({ error: 'Imagen demasiado grande' });
  }
  if (image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    return res.status(400).json({ error: 'Imagen no válida' });
  }

  const bytes = Buffer.from(image, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) {
    return res.status(413).json({ error: 'Imagen demasiado grande' });
  }
  if (!matchesSignature(bytes, mimeType)) {
    return res.status(415).json({ error: 'Formato de imagen no admitido' });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [{ inlineData: { mimeType, data: image } }, PROMPT],
      config: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        // Leer cuatro campos no necesita razonamiento largo: reduce la latencia (mismo modelo)
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      },
    });

    const text = response.text;
    if (!text) throw new Error('Respuesta vacía');
    return res.status(200).json(validate(JSON.parse(text)));
  } catch (error) {
    // Solo el tipo, el código o el campo: ni la imagen, ni la clave, ni el texto del ticket.
    const e = error as { name?: string; status?: number; field?: string };
    console.error('[POST /api/ocr] Gemini falló', e?.name ?? 'Error', e?.status ?? e?.field ?? '');
    return res.status(502).json({ error: 'No se ha podido leer el ticket' });
  }
}
