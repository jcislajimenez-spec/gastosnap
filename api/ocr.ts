import type { VercelRequest, VercelResponse } from '@vercel/node';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { requireSession } from './_lib/session.js';
import { buildOcrResult, todayInSpain, UnreadableOcrResponse } from './_lib/ocr-result.js';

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

// Lectura parcial: ningún campo es obligatorio. Gemini deja vacío lo que no ve con claridad
// y transcribe la fecha tal como está impresa (dateRaw); la fecha final se calcula en el servidor
// a partir de lo impreso (api/_lib/ocr-result.ts), nunca se completa con el año actual.
const PROMPT =
  'Analiza este ticket de compra español y devuelve JSON con: el nombre del comercio (merchant), ' +
  'el importe total como número (amount), la fecha copiada EXACTAMENTE como aparece impresa en el ticket, ' +
  'con sus mismas cifras y separadores, sin completar ni corregir nada (dateRaw; por ejemplo "12/03/26"), ' +
  'esa misma fecha en formato YYYY-MM-DD (date) y una categoría sugerida (category) que debe ser una de las siguientes: ' +
  'Alimentación, Restaurantes, Transporte, Ocio, Suministros, Compras, Salud, Educación, Hogar, Mascotas, Viajes, Seguros, Tecnología, Otros. ' +
  'En los tickets españoles la fecha va con el día primero (DD/MM/AA o DD/MM/AAAA). ' +
  'No inventes ni supongas nada: si un dato no se lee con claridad, deja el texto vacío ("") o el importe en null. ' +
  'Si el año no aparece o no se lee, no lo completes: deja date vacío y copia en dateRaw solo lo que se ve.';

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    merchant: { type: Type.STRING, description: 'Nombre del comercio; vacío si no se lee' },
    amount: { type: Type.NUMBER, nullable: true, description: 'Importe total del ticket; null si no se lee' },
    dateRaw: { type: Type.STRING, description: 'Fecha copiada tal como aparece impresa en el ticket; vacío si no hay' },
    date: { type: Type.STRING, description: 'La misma fecha en formato YYYY-MM-DD; vacío si falta el año o no se lee' },
    category: { type: Type.STRING, description: 'Categoría sugerida (Alimentación, Restaurantes, Transporte, Ocio, Suministros, Compras, Salud, Educación, Hogar, Mascotas, Viajes, Seguros, Tecnología, Otros)' },
  },
  required: [],
  propertyOrdering: ['merchant', 'amount', 'dateRaw', 'date', 'category'],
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireSession(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido', code: 'method' });
  }

  const apiKey = process.env.GEMINI_SERVER_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'Lectura automática no disponible', code: 'unavailable' });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const { image, mimeType } = body;

  if (typeof mimeType !== 'string' || !ALLOWED_MIME.has(mimeType)) {
    return res.status(415).json({ error: 'Formato de imagen no admitido', code: 'image-format' });
  }
  if (typeof image !== 'string' || image.length === 0) {
    return res.status(400).json({ error: 'Imagen no válida', code: 'image-invalid' });
  }
  if (image.length > MAX_BASE64_LENGTH) {
    return res.status(413).json({ error: 'Imagen demasiado grande', code: 'image-too-large' });
  }
  if (image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    return res.status(400).json({ error: 'Imagen no válida', code: 'image-invalid' });
  }

  const bytes = Buffer.from(image, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) {
    return res.status(413).json({ error: 'Imagen demasiado grande', code: 'image-too-large' });
  }
  if (!matchesSignature(bytes, mimeType)) {
    return res.status(415).json({ error: 'Formato de imagen no admitido', code: 'image-format' });
  }

  // 1) Llamada a Gemini: un fallo aquí es del servicio (red, tiempo de espera, cuota, error HTTP).
  let text: string | undefined;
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
    text = response.text;
  } catch (error) {
    // Solo el tipo y el código: ni la imagen, ni la clave, ni el texto del ticket.
    const e = error as { name?: string; status?: number };
    console.error('[POST /api/ocr] Gemini falló', e?.name ?? 'Error', e?.status ?? '');
    return res.status(502).json({ error: 'Servicio de lectura no disponible', code: 'service' });
  }

  // 2) Interpretación: una respuesta vacía o sin nada aprovechable es un fallo de lectura.
  //    Los campos dudosos se devuelven vacíos sin descartar los demás (lectura parcial).
  try {
    if (!text) throw new UnreadableOcrResponse('sin-texto');
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new UnreadableOcrResponse('json'); }
    return res.status(200).json(buildOcrResult(parsed, todayInSpain()));
  } catch (error) {
    const reason = error instanceof UnreadableOcrResponse ? error.reason : (error as { name?: string })?.name ?? 'Error';
    console.error('[POST /api/ocr] Lectura no aprovechable', reason);
    return res.status(422).json({ error: 'No se ha podido leer el ticket', code: 'unreadable' });
  }
}
