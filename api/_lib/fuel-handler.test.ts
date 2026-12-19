// Prueba de integración de /api/fuel (api/fuel.ts) con la fuente oficial SIMULADA (datos ficticios).
// Se intercepta globalThis.fetch: no hay red. La sesión se firma con un secreto de prueba.
// Uso: npx tsx api/_lib/fuel-handler.test.ts      VERBOSE=1 para listar también las superadas.
import { createHmac, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const SECRET = randomBytes(32).toString('hex');
process.env.SESSION_SECRET = SECRET;
process.env.FAMILY_PASSWORD_HASH = `scrypt:${randomBytes(16).toString('base64')}:${randomBytes(64).toString('base64')}`;
process.env.ALLOWED_ORIGIN = 'https://prueba.invalid';

const { default: handler, __resetFuelCache, MAX_SOURCE_BYTES } = await import('../fuel');

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};

// Reloj controlado (caché y vigencia). Empieza en la hora real; la sesión de prueba dura 800 días
// para poder situar el reloj en los cambios de hora de 2027.
let clock = Date.now();
Date.now = () => clock;
const iat = Math.floor(clock / 1000);
const payload = Buffer.from(JSON.stringify({ v: 1, iat, exp: iat + 800 * 86400 })).toString('base64url');
const COOKIE = `__Host-ig_session=${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;

/** Fecha con el formato de la fuente (hora peninsular) para un instante dado. */
function madridStamp(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

// ---------- fuente simulada ----------
const raw = (id: string, price: string, lat: string, lon: string, o: Record<string, unknown> = {}) => ({
  'Dirección': 'CALLE FICTICIA, 1', Horario: 'L-D: 24H', Latitud: lat, Localidad: 'PUEBLO', 'Longitud (WGS84)': lon,
  Municipio: 'Pueblo Prueba', PrecioProducto: price, Provincia: 'PROVINCIA A', 'Rótulo': `ESTACIÓN ${id}`,
  'Tipo Venta': 'P', IDEESS: id, IDMunicipio: '77', IDProvincia: '01', ...o,
});
const LIST = [
  raw('1', '1,599', '40,000000', '-3,010000'),
  raw('2', '1,459', '40,000000', '-2,960000', { Provincia: 'PROVINCIA B', IDMunicipio: '88', Municipio: 'Otro' }),
  raw('3', '1,500', '41,000000', '-3,000000', { IDMunicipio: '99', Municipio: 'Lejano' }),
];
/** Fuente publicada hace `ageMin` minutos respecto al reloj de la prueba. */
const source = (ageMin = 5, o: Record<string, unknown> = {}) => ({
  Fecha: madridStamp(clock - ageMin * 60_000), Nota: 'ficticia', ResultadoConsulta: 'OK', ListaEESSPrecio: LIST, ...o,
});
type Fake = (url?: string, init?: RequestInit) => Promise<Response>;
const json = (b: unknown | (() => unknown), status = 200): Fake => async () =>
  new Response(JSON.stringify(typeof b === 'function' ? (b as () => unknown)() : b), { status, headers: { 'Content-Type': 'application/json' } });
let fake: Fake = json(() => source());
let sourceCalls = 0;
let lastUrl = '';
const urls: string[] = [];
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String((input as { url?: string })?.url ?? input);
  if (!url.startsWith('https://energia.serviciosmin.gob.es/')) throw new Error(`red no permitida en la prueba: ${url}`);
  sourceCalls++;
  lastUrl = url;
  urls.push(url);
  return fake(url, init);
}) as typeof fetch;

const REAL = { error: console.error, warn: console.warn, log: console.log };

async function call(body: unknown, opts: { cookie?: boolean; method?: string; origin?: string; contentType?: string } = {}) {
  const req = {
    method: opts.method ?? 'POST',
    url: '/api/fuel',
    headers: {
      ...(opts.origin === '' ? {} : { origin: opts.origin ?? 'https://prueba.invalid' }),
      'content-type': opts.contentType ?? 'application/json',
      ...(opts.cookie === false ? {} : { cookie: COOKIE }),
    },
    query: {},
    body,
  } as unknown as VercelRequest;
  let status = 200; let resBody: any = null; const headers: Record<string, string> = {};
  const res = {
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; return res; },
    status(s: number) { status = s; return res; },
    json(j: unknown) { resBody = j; return res; },
  } as unknown as VercelResponse;
  // Captura de registros. Con llamadas simultáneas se restauran siempre las funciones ORIGINALES
  // (guardar «la anterior» en cada llamada dejaría la consola capturada al terminar).
  const logs: string[] = [];
  const sink = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  console.error = sink; console.warn = sink; console.log = sink;
  try { await handler(req, res); } finally { console.error = REAL.error; console.warn = REAL.warn; console.log = REAL.log; }
  return { status, body: resBody, headers, logs: logs.join('\n') };
}
const gps = { op: 'stations', fuel: 'goa', radius: 10, lat: '40.00', lon: '-2.98' };

// ---------- protección ----------
{
  const r = await call(gps, { cookie: false });
  check('sin sesión → 401', r.status === 401);
  check('sin sesión no consulta la fuente', sourceCalls === 0);
  check('no-store', r.headers['cache-control'] === 'no-store');
  check('GET → 405 (ya no se admiten consultas por URL)', (await call(undefined, { method: 'GET' })).status === 405);
  check('POST sin JSON → 415', (await call('op=stations', { contentType: 'text/plain' })).status === 415);
  check('POST desde otro origen → 403', (await call(gps, { origin: 'https://otro.invalid' })).status === 403);
  check('POST sin origen → 403', (await call(gps, { origin: '' })).status === 403);
  check('nada de lo anterior consulta la fuente', sourceCalls === 0);
}

// ---------- parámetros ----------
for (const [name, b, code] of [
  ['cuerpo vacío', null, 'params'],
  ['cuerpo lista', [gps], 'params'],
  ['combustible desconocido', { ...gps, fuel: 'g98' }, 'params'],
  ['radio no admitido', { ...gps, radius: 15 }, 'params'],
  ['radio como texto', { ...gps, radius: '10' }, 'params'],
  ['operación desconocida', { ...gps, op: 'todo' }, 'params'],
  ['latitud con 6 decimales (debe llegar redondeada)', { ...gps, lat: '40.416775' }, 'location'],
  ['latitud numérica (solo texto redondeado)', { ...gps, lat: 40.0 }, 'location'],
  ['coordenadas fuera de España', { ...gps, lat: '48.85', lon: '2.35' }, 'location'],
  ['sin coordenadas', { op: 'stations', fuel: 'goa', radius: 10 }, 'location'],
  ['municipio no numérico', { op: 'stations', fuel: 'goa', radius: 10, municipio: '../x' }, 'params'],
  ['búsqueda de 1 letra', { op: 'municipios', fuel: 'goa', q: 'a' }, 'params'],
  ['búsqueda demasiado larga', { op: 'municipios', fuel: 'goa', q: 'a'.repeat(61) }, 'params'],
] as const) {
  const r = await call(b);
  check(`400: ${name}`, r.status === 400 && r.body?.code === code, r);
}
check('los parámetros inválidos no consultan la fuente', sourceCalls === 0);

// ---------- lectura correcta ----------
{
  const r = await call(gps);
  check('200 con estaciones', r.status === 200 && Array.isArray(r.body?.stations), r);
  check('consulta solo el producto pedido (Gasóleo A = 4)', lastUrl.endsWith('/EstacionesTerrestres/FiltroProducto/4'), lastUrl);
  check('provincias colindantes incluidas', r.body?.stations?.map((s: any) => s.province).sort().join() === 'PROVINCIA A,PROVINCIA B');
  check('la lejana (111 km) no se envía', !r.body?.stations?.some((s: any) => s.id === '3'));
  check('no marcado como antiguo', r.body?.stale === false);
  check('sin registros en una lectura correcta', r.logs === '');
  const n = sourceCalls;
  await call(gps);
  check('segunda consulta servida desde caché', sourceCalls === n);
  await call({ ...gps, fuel: 'g95e5' });
  check('otro combustible: otra descarga (Gasolina 95 E5 = 1)', sourceCalls === n + 1 && lastUrl.endsWith('/FiltroProducto/1'));
  await call({ ...gps, radius: 30 });
  check('cambio de radio: misma caché', sourceCalls === n + 1);
}

// ---------- municipios ----------
{
  const r = await call({ op: 'municipios', fuel: 'goa', q: 'otro' });
  check('búsqueda de municipio', r.status === 200 && r.body.municipios?.[0]?.id === '88', r.body);
  const m = await call({ op: 'stations', fuel: 'goa', radius: 5, municipio: '88' });
  check('estaciones por municipio con su centro', m.status === 200 && m.body.center.municipality === 'Otro', m.body?.center);
  const none = await call({ op: 'stations', fuel: 'goa', radius: 5, municipio: '12345' });
  check('municipio sin gasolineras → 404 no-center', none.status === 404 && none.body.code === 'no-center');
}

// ---------- vigencia de los precios publicados (casos de Codex) ----------
for (const [name, src, code] of [
  ['publicada en 2020', () => ({ ...source(), Fecha: '12/12/2020 10:00:00' }), 'source-outdated'],
  ['publicada en 2099', () => ({ ...source(), Fecha: '12/12/2099 10:00:00' }), 'source-outdated'],
  ['publicada hace 24 h y 1 min', () => source(24 * 60 + 1), 'source-outdated'],
  ['publicada 20 min en el futuro', () => source(-20), 'source-outdated'],
  ['fecha imposible', () => ({ ...source(), Fecha: '31/02/2026 10:00:00' }), 'source-invalid'],
  ['sin fecha', () => ({ ...source(), Fecha: '' }), 'source-invalid'],
] as const) {
  __resetFuelCache();
  fake = json(src);
  const r = await call(gps);
  check(`sin recomendación: ${name} → ${code}`, r.status !== 200 && r.body?.code === code && !r.body?.stations, r.body);
}
{
  __resetFuelCache();
  fake = json(() => source(23 * 60 + 50));
  check('publicada hace 23 h 50 min → admitida', (await call(gps)).status === 200);
  __resetFuelCache();
  fake = json(() => source(-5));
  check('5 min en el futuro (desfase de relojes) → admitida', (await call(gps)).status === 200);
}
{
  // Caché fresca (descargada hace 5 min) cuyos precios dejan de estar vigentes: no se devuelve
  __resetFuelCache();
  fake = json(() => source(23 * 60 + 58));
  await call(gps);
  const n = sourceCalls;
  clock += 5 * 60_000; // ahora publicada hace 24 h 3 min, descargada hace 5 min
  fake = json({}, 503);
  const r = await call(gps);
  check('caché caducada por publicación: se intenta descargar de nuevo', urls.slice(-2).some(u => u.includes('/EstacionesTerrestres/FiltroProducto/')) && sourceCalls > n);
  check('…y si la fuente falla, no se sirve la copia caducada', r.status === 503 && !r.body.stations, r.body);
  fake = json(() => source(24 * 60 + 30));
  const again = await call(gps);
  check('si la fuente sigue publicando precios caducados → source-outdated', again.status === 503 && again.body.code === 'source-outdated');
  fake = json(() => source());
  check('la fuente publica precios nuevos → 200', (await call(gps)).status === 200);
}

// ---------- cambios de hora en el servidor (casos de Codex, con fechas de 2027 posteriores a la sesión) ----------
{
  const savedClock = clock;
  const at = (ms: number, fecha: string) => { clock = ms; __resetFuelCache(); fake = json(() => ({ ...source(), Fecha: fecha })); return call(gps); };
  // 31/10/2027: 03:00 CEST → 02:00 CET (02:00-02:59 se repite)
  const r1 = await at(Date.UTC(2027, 10, 1, 1, 0), '31/10/2027 02:30:00');
  check('hora repetida, 24 h 30 min desde la 1.ª ocurrencia → 503 source-outdated', r1.status === 503 && r1.body?.code === 'source-outdated', r1.body);
  const r2 = await at(Date.UTC(2027, 10, 1, 0, 30), '31/10/2027 02:30:00');
  check('hora repetida, exactamente 24 h → 200', r2.status === 200, r2.body);
  // 28/03/2027: 02:00 CET → 03:00 CEST (02:00-02:59 no existe)
  const r3 = await at(Date.UTC(2027, 2, 28, 3, 0), '28/03/2027 02:30:00');
  check('hora inexistente → 503 source-outdated, sin precios', r3.status === 503 && r3.body?.code === 'source-outdated' && !r3.body?.stations, r3.body);
  const r4 = await at(Date.UTC(2027, 2, 28, 3, 0), '28/03/2027 03:00:00');
  check('justo después del salto (03:00 CEST) → 200', r4.status === 200, r4.body);
  clock = savedClock;
  __resetFuelCache();
  fake = json(() => source());
}

// ---------- formato oficial con hora de una cifra (InvalidSource fecha en el Preview, 13/12/2026) ----------
{
  const savedClock = clock;
  clock = Date.UTC(2027, 0, 15, 7, 20); // 08:20 en Madrid
  __resetFuelCache();
  fake = json(() => ({ ...source(), Fecha: '15/01/2027 8:13:28' }));
  const r = await call(gps);
  check('Fecha "15/01/2027 8:13:28" → 200 con fecha canónica', r.status === 200 && r.body.sourceDate === '15/01/2027 08:13:28' && r.body.stations?.length > 0, r.body);
  clock = Date.UTC(2027, 0, 16, 7, 13, 29); // 24 h + 1 s después
  __resetFuelCache();
  const r2 = await call(gps);
  check('la misma Fecha a las 24 h + 1 s → 503 source-outdated', r2.status === 503 && r2.body?.code === 'source-outdated', r2.body);
  clock = savedClock;
  __resetFuelCache();
  fake = json(() => source());
}

// ---------- copia de emergencia: límites exactos de 3 h ----------
{
  for (const [name, extra, ok] of [['2 h 59 min', -60_000, true], ['exactamente 3 h', 0, true], ['3 h + 1 ms', 1, false]] as const) {
    __resetFuelCache();
    fake = json(() => source(1));
    await call(gps);
    const fetchedAt = clock;
    clock = fetchedAt + 3 * 60 * 60_000 + extra;
    fake = json({}, 503);
    const r = await call(gps);
    check(`copia de emergencia a ${name} → ${ok ? '200 stale' : '503'}`, ok ? (r.status === 200 && r.body.stale === true) : (r.status === 503 && !r.body.stations), r.status);
  }
  fake = json(() => source());
  __resetFuelCache();
}

// ---------- copia de emergencia ----------
{
  __resetFuelCache();
  fake = json(() => source(5));
  await call(gps);
  clock += 11 * 60_000; // caché de más de 10 min, precios publicados hace 16 min
  fake = json({}, 503);
  const r = await call(gps);
  check('fuente caída: copia anterior vigente, marcada stale', r.status === 200 && r.body.stale === true, r.body?.stale);
  check('aviso registrado sin ubicación', r.logs.includes('copia anterior') && !r.logs.includes('40.00') && !r.logs.includes('2.98'));
  clock += 3 * 60 * 60_000; // copia descargada hace más de 3 h
  check('copia de más de 3 h → 503', (await call(gps)).status === 503);
}
{
  // Copia descargada hace 1 h (dentro de 3 h) pero con precios publicados hace más de 24 h → no se sirve
  __resetFuelCache();
  fake = json(() => source(23 * 60 + 30));
  await call(gps);
  clock += 60 * 60_000;
  fake = json({}, 503);
  const r = await call(gps);
  check('copia de emergencia con precios caducados → 503', r.status === 503 && !r.body.stations, r.body);
  fake = json(() => source());
  await call(gps);
}

// ---------- fallos de la fuente ----------
{
  __resetFuelCache();
  fake = json({ error: 'x' }, 503);
  const r = await call(gps);
  check('fuente 503 sin copia → 503 source-unavailable', r.status === 503 && r.body.code === 'source-unavailable', r);
  check('registro sin ubicación', !r.logs.includes('40.00') && !r.logs.includes('-2.98') && r.logs.includes('http-503'), r.logs);

  __resetFuelCache();
  fake = async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; };
  const t = await call(gps);
  check('tiempo de espera agotado → 503', t.status === 503 && t.logs.includes('timeout'), t.logs);
  check('timeout antes de la respuesta → motivo «timeout-respuesta» y tiempo, sin ubicación', t.logs.includes('timeout-respuesta') && / \d+ ms/.test(t.logs) && !/40\.4|-3\.7/.test(t.logs), t.logs);
  // La fuente responde pero el cuerpo se corta por el plazo a mitad de la descarga
  __resetFuelCache();
  fake = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"Fecha":"')); c.error(Object.assign(new Error('timeout'), { name: 'TimeoutError' })); },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const tl = await call(gps);
  check('timeout durante la descarga → 503 con motivo «timeout-lectura»', tl.status === 503 && tl.body?.code === 'source-unavailable' && tl.logs.includes('timeout-lectura'), tl.logs);

  __resetFuelCache();
  fake = async () => { throw new TypeError('fetch failed'); };
  check('sin conexión → 503', (await call(gps)).status === 503);

  __resetFuelCache();
  fake = async () => new Response('<html>Service Unavailable</html>', { status: 200 });
  check('HTML en vez de JSON → 502 source-invalid', (await call(gps)).body?.code === 'source-invalid');

  __resetFuelCache();
  fake = json(() => ({ ...source(), ResultadoConsulta: 'Parametros de entrada incorrectos' }));
  check('ResultadoConsulta no OK → 502', (await call(gps)).status === 502);
}

// ---------- límite de descarga (caso de Codex) ----------
{
  // Content-Length anunciado excesivo: no se lee el cuerpo
  __resetFuelCache();
  let pulledDeclared = 0;
  fake = async () => new Response(new ReadableStream({ pull(c) { pulledDeclared++; c.enqueue(new Uint8Array(1024)); } }),
    { status: 200, headers: { 'content-length': String(MAX_SOURCE_BYTES + 1) } });
  const r1 = await call(gps);
  check('Content-Length excesivo → 502 sin leer el cuerpo', r1.status === 502 && r1.body.code === 'source-invalid' && pulledDeclared <= 2, pulledDeclared);

  // Sin Content-Length y flujo infinito: la lectura se corta al superar el límite
  __resetFuelCache();
  const CHUNK = 1024 * 1024;
  let pulled = 0, cancelled = false;
  fake = async () => new Response(new ReadableStream({
    pull(c) { pulled++; c.enqueue(new Uint8Array(CHUNK).fill(0x20)); },
    cancel() { cancelled = true; },
  }), { status: 200 });
  const r2 = await call(gps);
  const maxChunks = Math.ceil(MAX_SOURCE_BYTES / CHUNK) + 3;
  check('sin Content-Length y sobredimensionada → 502', r2.status === 502 && r2.body.code === 'source-invalid', r2.body);
  check('se deja de leer al superar el límite', pulled <= maxChunks, { pulled, maxChunks });
  check('el flujo se cancela (recursos liberados)', cancelled);

  // Por debajo del límite sigue funcionando (respuesta válida en trozos pequeños, sin Content-Length)
  __resetFuelCache();
  const text = JSON.stringify(source());
  fake = async () => {
    const bytes = new TextEncoder().encode(text);
    let i = 0;
    return new Response(new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); c.enqueue(bytes.slice(i, i + 7)); i += 7; } }), { status: 200 });
  };
  const r3 = await call(gps);
  check('respuesta válida en trozos, sin Content-Length → 200 (acentos intactos)', r3.status === 200 && r3.body.stations.some((s: any) => s.name === 'ESTACIÓN 1'), r3.status);
}

// ---------- descargas simultáneas ----------
{
  __resetFuelCache();
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  fake = async () => { await gate; return json(() => source())(); };
  const n = sourceCalls;
  const p = Promise.all([call(gps), call(gps), call(gps)]);
  release();
  const rs = await p;
  check('tres consultas a la vez → una sola descarga', sourceCalls === n + 1 && rs.every(r => r.status === 200), sourceCalls - n);
}

// ---------- histórico de emergencia (listado actual «OK» pero vacío, 17/12/2026) ----------
{
  const H = 60 * 60_000;
  const empty = () => source(5, { ListaEESSPrecio: [] });
  /** Histórico publicado hace `ageH` horas (o con la Fecha indicada). */
  const hist = (ageH: number, o: Record<string, unknown> = {}) => ({ ...source(ageH * 60), Nota: 'histórico ficticio', ...o });
  /** Cada URL con su respuesta: listado actual o histórico. */
  const route = (now: Fake, past: Fake): Fake => async url => (url?.includes('/EstacionesTerrestresHist/') ? past(url) : now(url));
  const histCalls = (from: number) => urls.slice(from).filter(u => u.includes('/EstacionesTerrestresHist/')).length;
  const yesterday = () => {
    const [d, m, y] = madridStamp(clock).slice(0, 10).split('/').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d - 1));
    return `${String(t.getUTCDate()).padStart(2, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${t.getUTCFullYear()}`;
  };
  const reset = (f: Fake) => { __resetFuelCache(); fake = f; return urls.length; };

  let u = reset(route(json(() => source()), json(() => hist(30))));
  let r = await call(gps);
  check('histórico: el listado actual válido se usa sin consultar el histórico', r.status === 200 && r.body.historical === false && histCalls(u) === 0, r.body?.historical);

  u = reset(route(json(empty), json(() => hist(30))));
  r = await call(gps);
  check('histórico: listado actual vacío → 200 con el histórico, marcado', r.status === 200 && r.body.historical === true && r.body.stale === false && r.body.stations?.length === 2, r.body);
  check('histórico: consulta el día anterior peninsular y Gasóleo A (4)', urls.at(-1) === `https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestresHist/FiltroProducto/${yesterday()}/4`, urls.at(-1));
  check('histórico: primero el actual y después el histórico', urls.length - u === 2 && urls[u].includes('/EstacionesTerrestres/FiltroProducto/4'));
  check('histórico: aviso registrado sin ubicación', r.logs.includes('histórico oficial') && !r.logs.includes('40.00'));
  const g = await call({ ...gps, fuel: 'g95e5' });
  check('histórico: Gasolina 95 E5 (1)', g.status === 200 && g.body.historical === true && urls.at(-1)!.endsWith(`/FiltroProducto/${yesterday()}/1`), urls.at(-1));

  for (const [name, h, ok, code] of [
    ['47 h', () => hist(47), true, ''],
    ['49 h', () => hist(49), false, 'source-outdated'],
    ['fecha futura', () => hist(-1), false, 'source-outdated'],
    ['fecha imposible', () => hist(30, { Fecha: '31/02/2026 0:00:00' }), false, 'source-invalid'],
    ['ResultadoConsulta con error', () => hist(30, { ResultadoConsulta: 'Parametros de entrada incorrectos' }), false, 'source-invalid'],
  ] as const) {
    reset(route(json(empty), json(h)));
    const x = await call(gps);
    check(`histórico de ${name} → ${ok ? '200' : code}`, ok ? x.status === 200 && x.body.historical === true : x.body?.code === code && !x.body?.stations, x.body);
  }
  for (const [name, h] of [
    ['HTTP 400 (día no publicado)', json({ ResultadoConsulta: 'Parametros de entrada incorrectos' }, 400)],
    ['vacío', json(() => hist(30, { ListaEESSPrecio: [] }))],
    ['sin respuesta', (async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }) as Fake],
  ] as const) {
    reset(route(json(empty), h));
    const x = await call(gps);
    check(`histórico ${name} → 503 source-unavailable, sin precios`, x.status === 503 && x.body?.code === 'source-unavailable' && !x.body?.stations, x.body);
  }

  reset(route(json(empty), json(() => hist(30, { ListaEESSPrecio: [
    ...LIST,
    raw('1', '1,399', '40,000000', '-3,010000'),                       // duplicado contradictorio de 1
    raw('4', '1,300', '40,000000', '-3,000000', { 'Tipo Venta': 'R' }),  // venta restringida
    raw('5', '0,000', '40,000000', '-3,000000'),                       // precio imposible
    raw('6', '1,400', '0,000000', '0,000000'),                         // fuera de España
  ] }))));
  r = await call(gps);
  check('histórico: duplicados, restringidas e inválidas descartadas', r.status === 200 && r.body.stations.map((s: any) => s.id).join() === '2', r.body?.stations?.map((s: any) => s.id));

  // Caché y recuperación automática
  u = reset(route(json(empty), json(() => hist(30))));
  await call(gps);
  const n0 = urls.length;
  await call(gps);
  check('histórico en caché: sin descargas durante 10 min', urls.length === n0);
  clock += 11 * 60_000;
  r = await call(gps);
  check('a los 10 min se reintenta el actual; sigue vacío → mismo histórico, sin descargarlo otra vez', r.body?.historical === true && urls.length === n0 + 1 && histCalls(n0) === 0, urls.slice(n0));
  clock += 11 * 60_000;
  fake = route(json(() => source()), json(() => hist(30)));
  r = await call(gps);
  check('vuelve el listado actual → funcionamiento normal automáticamente', r.status === 200 && r.body.historical === false, r.body?.historical);

  // Sin prolongar la vigencia: la misma Fecha sigue contando aunque se vuelva a descargar
  const fixed = madridStamp(clock - (47 * 60 + 55) * 60_000);
  reset(route(json(empty), json(() => hist(0, { Fecha: fixed }))));
  check('histórico de 47 h 55 min → 200', (await call(gps)).status === 200);
  clock += 11 * 60_000;
  r = await call(gps);
  check('11 min después (48 h 6 min): ni caché ni nueva descarga lo prolongan → 503', r.status === 503 && r.body?.code === 'source-outdated' && !r.body.stations, r.body);

  // Copia actual de emergencia: tiene prioridad y conserva sus límites
  u = reset(json(() => source(5)));
  await call(gps);
  clock += 11 * 60_000;
  const n1 = urls.length;
  fake = route(json(empty), json(() => hist(30)));
  r = await call(gps);
  check('listado vacío con copia actual vigente: se sirve la copia (stale), no el histórico', r.status === 200 && r.body.stale === true && r.body.historical === false && histCalls(n1) === 0, r.body);
  clock += 3 * 60 * 60_000;
  r = await call(gps);
  check('copia de más de 3 h: entonces sí el histórico', r.status === 200 && r.body.historical === true && r.body.stale === false, r.body);

  // Solo un listado VACÍO activa el histórico
  u = reset(route(json({}, 503), json(() => hist(30))));
  r = await call(gps);
  check('actual con HTTP 503, sin copia → histórico', r.status === 200 && r.body.historical === true && histCalls(u) === 1, r.body);
  u = reset(route((async () => { throw new TypeError('fetch failed'); }) as Fake, json(() => hist(30))));
  r = await call(gps);
  check('actual con error de red → histórico', r.status === 200 && r.body.historical === true, r.body);
  u = reset(route(json(() => source(24 * 60 + 30)), json(() => hist(30))));
  r = await call(gps);
  check('actual con precios caducados (no es caída) → source-outdated, sin histórico', r.body?.code === 'source-outdated' && histCalls(u) === 0, r.body);
  u = reset(route(json(() => source(5, { ListaEESSPrecio: new Array(20_001).fill(0) })), json(() => hist(30))));
  r = await call(gps);
  check('más de 20.000 registros sigue siendo source-invalid, sin histórico', r.status === 502 && r.body?.code === 'source-invalid' && histCalls(u) === 0, r.body);

  // Simultáneas: una descarga del actual y una del histórico
  u = reset(route(json(empty), json(() => hist(30))));
  const rs = await Promise.all([call(gps), call(gps), call(gps)]);
  check('tres consultas a la vez → 1 actual + 1 histórico', rs.every(x => x.status === 200 && x.body.historical) && urls.length - u === 2 && histCalls(u) === 1, urls.slice(u));
  fake = json(() => source());
  __resetFuelCache();
}

// ---------- Vercel: el listado actual no responde (timeout-respuesta 8 s, registros del 19/12/2026) ----------
// Tiempos REALES (AbortSignal.timeout): la fuente simulada solo contesta al cancelarse la petición.
// AbortSignal.timeout no mantiene vivo el proceso (en Vercel lo mantiene la petición abierta): se simula aquí.
const keepAlive = setInterval(() => {}, 1000);
{
  const H = 60 * 60_000;
  const hist = (ageH: number) => ({ ...source(ageH * 60), Nota: 'histórico ficticio' });
  const hang: Fake = (_u, init) => new Promise((_, rej) => {
    init?.signal?.addEventListener('abort', () => rej(init.signal!.reason ?? Object.assign(new Error('t'), { name: 'TimeoutError' })));
  });
  const delayed = (ms: number, f: Fake): Fake => async (u, i) => { await new Promise(r => setTimeout(r, ms)); return f(u, i); };
  const route = (now: Fake, past: Fake): Fake => async (url, init) => (url?.includes('/EstacionesTerrestresHist/') ? past(url, init) : now(url, init));
  const isHist = (x: string) => x.includes('/EstacionesTerrestresHist/');
  const reset = (f: Fake) => { __resetFuelCache(); fake = f; return urls.length; };
  const timed = async (b: unknown) => { const t = performance.now(); const r = await call(b); return { r, ms: performance.now() - t }; };

  let u = reset(route(hang, json(() => hist(30))));
  let { r, ms } = await timed(gps);
  check('actual sin respuesta → histórico tras el timeout de 8 s', r.status === 200 && r.body.historical === true && ms >= 7900 && ms < 9500, Math.round(ms));
  check('…el histórico se pidió en paralelo (a los 2,5 s), una sola vez', urls.slice(u).filter(isHist).length === 1);
  check('…registro con causa y milisegundos, sin ubicación', r.logs.includes('timeout-respuesta') && r.logs.includes('histórico oficial') && !r.logs.includes('40.00'), r.logs);

  // Caché de fallos: durante 10 min no se vuelve a esperar al actual
  const n0 = urls.length;
  ({ r, ms } = await timed(gps));
  check('siguiente consulta: histórico al instante, sin reintentar el actual', r.body?.historical === true && urls.length === n0 && ms < 500, { ms: Math.round(ms), calls: urls.length - n0 });
  const g = await timed({ ...gps, fuel: 'g95e5' });
  check('otro combustible: su propio intento y su histórico (Gasolina 95 E5)', g.r.status === 200 && g.r.body.historical === true && urls.at(-1)!.endsWith('/1'), urls.at(-1));
  clock += 11 * 60_000;
  fake = route(json(() => source()), json(() => hist(30)));
  r = await call(gps);
  check('a los 10 min se reintenta el actual y, si responde, vuelve el modo normal', r.status === 200 && r.body.historical === false && r.body.stale === false, r.body?.historical);
  fake = route(hang, json(() => hist(30)));
  clock += 11 * 60_000;
  ({ r } = await timed(gps));
  check('actual de nuevo caído tras 10 min con copia actual < 3 h → copia actual (stale), no histórico', r.status === 200 && r.body.stale === true && r.body.historical === false, r.body);

  // Actual lento pero válido: tiene prioridad aunque el histórico ya se haya descargado
  u = reset(route(delayed(3_500, json(() => source())), json(() => hist(30))));
  ({ r, ms } = await timed(gps));
  check('actual lento (3,5 s) pero válido → se usa el actual', r.status === 200 && r.body.historical === false, r.body?.historical);
  check('…el histórico se descargó en paralelo, pero no se muestra', urls.slice(u).filter(isHist).length === 1);

  // Histórico con fecha fija: ni la caché ni otra descarga lo hacen durar más de 48 h
  const fixed = madridStamp(clock - (47 * 60 + 55) * 60_000);
  u = reset(route(hang, json(() => ({ ...hist(0), Fecha: fixed }))));
  r = await call(gps);
  check('histórico de 47 h 55 min servido', r.status === 200 && r.body.historical === true, r.body?.code);
  clock += 6 * 60_000; // 48 h 1 min, dentro de los 10 min sin reintento del actual
  ({ r, ms } = await timed(gps));
  check('a las 48 h 1 min, el de memoria ya no se sirve', r.status === 503 && r.body?.code === 'source-outdated' && !r.body.stations, r.body);
  clock += 11 * 60_000;
  r = await call(gps);
  check('…ni volviéndolo a descargar con la misma fecha', r.status === 503 && r.body?.code === 'source-outdated' && !r.body.stations, r.body);

  // Los dos sin respuesta: error claro, sin precios, dentro del límite de 30 s
  u = reset(route(hang, hang));
  ({ r, ms } = await timed(gps));
  check('actual e histórico sin respuesta → 503 source-unavailable, sin precios', r.status === 503 && r.body?.code === 'source-unavailable' && !r.body.stations, r.body);
  check('…en menos de 30 s (2,5 s + 15 s de histórico)', ms >= 17_000 && ms < 19_500, Math.round(ms));
  check('…registro con las dos causas', r.logs.includes('sin datos oficiales') && r.logs.includes('actual SourceUnavailable timeout-respuesta') && r.logs.includes('histórico SourceUnavailable timeout-respuesta'), r.logs);

  // Histórico válido descargándose mientras otras consultas esperan: una sola descarga de cada
  u = reset(route(hang, delayed(500, json(() => hist(30)))));
  const rs = await Promise.all([call(gps), call(gps), call(gps)]);
  check('tres consultas a la vez con el actual caído → 1 actual + 1 histórico', rs.every(x => x.status === 200 && x.body.historical) && urls.length - u === 2, urls.slice(u));
  fake = json(() => source());
  __resetFuelCache();
  clearInterval(keepAlive);
}

console.log(`\nfuel-handler: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
