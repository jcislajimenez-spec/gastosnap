// Prueba de integración del endpoint POST /api/ocr (api/ocr.ts) con Gemini SIMULADO.
// Se intercepta globalThis.fetch: no hay red, ni clave real, ni foto real (JPEG mínimo ficticio).
// La sesión se firma con un secreto de prueba generado en el propio test.
//
// Uso (desde la raíz del proyecto):
//   npx tsx api/_lib/ocr-handler.test.ts            VERBOSE=1 para listar también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. Vercel no lo publica (carpeta con prefijo "_").
import { createHmac, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const SECRET = randomBytes(32).toString('hex');
process.env.SESSION_SECRET = SECRET;
process.env.FAMILY_PASSWORD_HASH = `scrypt:${randomBytes(16).toString('base64')}:${randomBytes(64).toString('base64')}`;
process.env.ALLOWED_ORIGIN = 'https://prueba.invalid';
process.env.GEMINI_SERVER_KEY = 'clave-ficticia-de-prueba';

const { default: handler } = await import('../ocr');

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };

// Cookie de sesión válida (mismo formato que api/_lib/session.ts)
const iat = Math.floor(Date.now() / 1000);
const payload = Buffer.from(JSON.stringify({ v: 1, iat, exp: iat + 3600 })).toString('base64url');
const COOKIE = `__Host-ig_session=${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;

// JPEG mínimo ficticio (cabecera FFD8FF + relleno): no es una foto real
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]).toString('base64');

// ---------- Gemini simulado ----------
type Fake = () => Promise<Response>;
let fake: Fake = async () => { throw new Error('sin simulación'); };
let geminiCalls = 0;
let lastPrompt = '';
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String((input as { url?: string })?.url ?? input);
  if (!url.includes('generativelanguage.googleapis.com')) return realFetch(input as RequestInfo, init);
  geminiCalls++;
  try { lastPrompt = JSON.stringify(JSON.parse(String(init?.body ?? '{}'))); } catch { lastPrompt = ''; }
  return fake();
}) as typeof fetch;
const geminiText = (text: string): Fake => async () =>
  new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const geminiJson = (obj: unknown) => geminiText(JSON.stringify(obj));
const geminiHttp = (status: number): Fake => async () =>
  new Response(JSON.stringify({ error: { code: status, message: 'simulado', status: 'SIMULATED' } }), { status, headers: { 'Content-Type': 'application/json' } });

// ---------- Petición / respuesta mínimas ----------
async function call(body: unknown, opts: { cookie?: boolean; method?: string } = {}) {
  const req = {
    method: opts.method ?? 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://prueba.invalid', ...(opts.cookie === false ? {} : { cookie: COOKIE }) },
    body,
  } as unknown as VercelRequest;
  let status = 200; let json: any = null;
  const res = {
    setHeader() { return res; },
    status(s: number) { status = s; return res; },
    json(j: unknown) { json = j; return res; },
  } as unknown as VercelResponse;
  const errors: string[] = [];
  const origErr = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); };
  try { await handler(req, res); } finally { console.error = origErr; }
  return { status, json, logs: errors.join('\n') };
}
const ok = { image: JPEG, mimeType: 'image/jpeg' };

// ---------- 1. Lecturas ----------
fake = geminiJson({ merchant: 'Frutería Ficticia', amount: 12.5, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Alimentación' });
let r = await call(ok);
check('lectura completa → 200', r.status === 200 && r.json.merchant === 'Frutería Ficticia' && r.json.amount === 12.5 && r.json.dateRaw === '10/12/2026', r);
check('las instrucciones piden la fecha impresa y no inventar', lastPrompt.includes('dateRaw') && /No inventes/.test(lastPrompt));
check('el esquema no obliga a ningún campo', /"required":\[\]/.test(lastPrompt), lastPrompt.slice(0, 0));

fake = geminiJson({ merchant: 'Bar Inventado', amount: 3.2, dateRaw: '31/02/26', date: '2026-02-31', category: 'Restaurantes' });
r = await call(ok);
check('fecha imposible → 200 parcial (antes: 502 y todo perdido)', r.status === 200 && r.json.merchant === 'Bar Inventado' && r.json.amount === 3.2 && r.json.date === '' && r.json.dateWarnings.includes('no-reconocida'), r);

fake = geminiJson({ merchant: 'Bar Inventado', amount: null, dateRaw: '10/12/26', date: '2025-12-10', category: 'Restaurantes' });
r = await call(ok);
check('año 26 normalizado como 2025 → 2026 con avisos; importe null', r.status === 200 && r.json.date === '2026-12-10' && r.json.amount === null && r.json.dateWarnings.join() === 'anio-2-cifras,discrepancia', r);

fake = geminiJson({ merchant: 'Bar Inventado', amount: 0, dateRaw: '10/12', date: '2026-12-10' });
r = await call(ok);
check('sin año e importe 0 → fecha vacía e importe null', r.status === 200 && r.json.date === '' && r.json.amount === null && r.json.dateWarnings.includes('sin-anio'), r);

// Defectos de la auditoría de Codex, a través del endpoint
fake = geminiJson({ merchant: 'Tienda X', amount: 1.005, dateRaw: 'Fecha compra: 10/12/2026; Fecha devolución: 10/12/2025', date: '2026-12-10', category: 'Juguetes' });
r = await call(ok);
check('endpoint: 1.005 → null, dos fechas → vacía, categoría desconocida → vacía; comercio conservado',
  r.status === 200 && r.json.amount === null && r.json.date === '' && r.json.dateWarnings.includes('ambigua') && r.json.category === '' && r.json.merchant === 'Tienda X', r);
fake = geminiJson({ merchant: 'Tienda X', amount: 8.784, dateRaw: '10/12/2026' });
r = await call(ok);
check('endpoint: 8.784 → null (sin redondeo)', r.status === 200 && r.json.amount === null, r);

// ---------- 2. Fallos de lectura → 422 unreadable ----------
fake = geminiJson({});
r = await call(ok);
check('respuesta sin datos → 422 unreadable', r.status === 422 && r.json.code === 'unreadable', r);
fake = geminiText('esto no es JSON');
r = await call(ok);
check('JSON inválido → 422 unreadable', r.status === 422 && r.json.code === 'unreadable', r);
fake = geminiText('');
r = await call(ok);
check('texto vacío → 422 unreadable', r.status === 422 && r.json.code === 'unreadable', r);
fake = geminiJson([{ merchant: 'A' }]);
r = await call(ok);
check('array → 422 unreadable', r.status === 422 && r.json.code === 'unreadable', r);

// ---------- 3. Fallos del servicio → 502 service ----------
for (const s of [429, 500, 503]) {
  fake = geminiHttp(s);
  r = await call(ok);
  check(`Gemini HTTP ${s} → 502 service`, r.status === 502 && r.json.code === 'service', r);
}
fake = async () => { throw Object.assign(new Error('timeout simulado'), { name: 'TimeoutError' }); };
r = await call(ok);
check('tiempo agotado → 502 service', r.status === 502 && r.json.code === 'service', r);
fake = async () => { throw new TypeError('fetch failed'); };
r = await call(ok);
check('red caída → 502 service', r.status === 502 && r.json.code === 'service', r);

// ---------- 4. Fallos de imagen (sin llamar a Gemini) ----------
const before = geminiCalls;
r = await call({ image: JPEG, mimeType: 'image/gif' });
check('formato no admitido → 415 image-format', r.status === 415 && r.json.code === 'image-format', r);
r = await call({ image: Buffer.from('GIF89a-ficticio-relleno').toString('base64'), mimeType: 'image/jpeg' });
check('contenido que no es JPEG → 415 image-format', r.status === 415 && r.json.code === 'image-format', r);
r = await call({ image: '', mimeType: 'image/jpeg' });
check('imagen vacía → 400 image-invalid', r.status === 400 && r.json.code === 'image-invalid', r);
r = await call({ image: 'no*es*base64', mimeType: 'image/jpeg' });
check('base64 inválido → 400 image-invalid', r.status === 400 && r.json.code === 'image-invalid', r);
r = await call({ image: 'A'.repeat(4 * 1024 * 1024 + 4), mimeType: 'image/jpeg' });
check('imagen demasiado grande → 413 image-too-large', r.status === 413 && r.json.code === 'image-too-large', r);
check('los fallos de imagen no llaman a Gemini', geminiCalls === before);

// ---------- 5. Sesión y método ----------
r = await call(ok, { cookie: false });
check('sin sesión → 401 (sin llamar a Gemini)', r.status === 401 && geminiCalls === before, r);
r = await call(ok, { method: 'GET' });
check('GET → 405', r.status === 405, r);
delete process.env.GEMINI_SERVER_KEY;
r = await call(ok);
check('sin clave → 503 unavailable', r.status === 503 && r.json.code === 'unavailable', r);
process.env.GEMINI_SERVER_KEY = 'clave-ficticia-de-prueba';

// ---------- 6. Registros sin datos sensibles ----------
fake = geminiJson({ merchant: 'COMERCIO-SECRETO', amount: 'IMPORTE-SECRETO' });
r = await call(ok);
const logs1 = r.logs;
fake = geminiText('TEXTO-DEL-TICKET-SECRETO');
r = await call(ok);
const logs2 = r.logs;
fake = geminiHttp(429);
r = await call(ok);
const all = [logs1, logs2, r.logs].join('\n');
check('los registros no contienen clave, imagen ni texto del ticket',
  !all.includes('clave-ficticia') && !all.includes(JPEG.slice(0, 20)) && !all.includes('SECRETO'), all);
check('ninguna respuesta de error incluye el texto del ticket', !JSON.stringify(r.json).includes('SECRETO'));

globalThis.fetch = realFetch;
console.log(`\nocr-handler: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
