// Pruebas del motor de Combustible que se ejecuta en el navegador (src/lib/fuel-source.ts).
// Fuente oficial SIMULADA con datos ficticios: red, reloj, hora del servidor y almacenamiento son inyectados.
// Uso: npx tsx src/lib/fuel-source.test.ts      VERBOSE=1 para listar también las superadas.
import {
  FuelSource, SOURCE_REQUEST_INIT, MAX_SOURCE_BYTES, FRESH_MS, errorCode, liveUrl, historicalUrl, formatMegabytes,
  type HistStore, type FuelProgress,
} from './fuel-source';
import { parseFuelResponse, compareStations } from './fuel';
import { EMERGENCY_MAX_MS } from '../../api/_lib/fuel-data';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

const H = 3_600_000, MIN = 60_000;

/** Fecha con el formato de la fuente (hora peninsular, hora sin cero inicial) para un instante. */
function madridStamp(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${Number(p.hour)}:${p.minute}:${p.second}`;
}

// ---------- fuente simulada ----------
const raw = (id: string, price: string, lat: string, lon: string, o: Record<string, unknown> = {}) => ({
  'Dirección': 'CALLE FICTICIA, 1', Horario: 'L-D: 24H', Latitud: lat, Localidad: 'PUEBLO', 'Longitud (WGS84)': lon,
  Municipio: 'Pueblo Prueba', PrecioProducto: price, Provincia: 'PROVINCIA A', 'Rótulo': `ESTACIÓN ${id}`,
  'Tipo Venta': 'P', IDEESS: id, IDMunicipio: '77', IDProvincia: '01', ...o,
});
// Dos provincias ficticias: la 2 está a ~4,3 km de la 1, al otro lado de un límite provincial.
const LIST = [
  raw('1', '1,599', '40,000000', '-3,010000'),
  raw('2', '1,459', '40,000000', '-2,960000', { Provincia: 'PROVINCIA B', IDMunicipio: '88', Municipio: 'Otro Pueblo' }),
  raw('3', '1,500', '41,000000', '-3,000000', { IDMunicipio: '99', Municipio: 'Lejano' }),
  raw('4', '1,100', '40,000100', '-3,010100', { 'Tipo Venta': 'R' }),           // venta restringida
  raw('5', '9,999', '40,000200', '-3,010200'),                                  // precio imposible
  raw('6', '1,400', '40,000300', '-3,010300'), raw('6', '1,300', '40,000300', '-3,010300'), // duplicado contradictorio
];

let device = Date.UTC(2026, 11, 19, 12, 0);      // reloj del dispositivo
let skew = 0;                                     // hora del servidor = dispositivo + skew
let serverOk = true;
const now = () => device + skew;                  // hora real (la del servidor)

type Route = (url: string, init: RequestInit) => Promise<Response>;
const json = (b: unknown, status = 200) => {
  const text = JSON.stringify(b);
  return new Response(text, { status, headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } });
};
const liveBody = (ageMin = 5, list: unknown[] = LIST) => ({ Fecha: madridStamp(now() - ageMin * MIN), Nota: 'ficticia', ResultadoConsulta: 'OK', ListaEESSPrecio: list });
const emptyBody = () => liveBody(1, []);
/** Histórico del día pedido en la URL, fechado a las 0:00 de ese día como hace la fuente. */
const histBodyFor = (url: string, list: unknown[] = LIST) => {
  const m = /Hist\/FiltroProducto\/(\d{2})-(\d{2})-(\d{4})\//.exec(url)!;
  return { Fecha: `${m[1]}/${m[2]}/${m[3]} 0:00:00`, Nota: 'ficticia', ResultadoConsulta: 'OK', ListaEESSPrecio: list };
};
const hang = (init: RequestInit) => new Promise<Response>((_, reject) => {
  init.signal?.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError')));
});

let live: Route = async () => json(liveBody());
let hist: Route = async url => json(histBodyFor(url));
const calls: { url: string; init: RequestInit }[] = [];
const fakeFetch = async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  if (!url.startsWith('https://energia.serviciosmin.gob.es/')) throw new Error(`red no permitida en la prueba: ${url}`);
  return url.includes('EstacionesTerrestresHist/') ? hist(url, init) : live(url, init);
};
const liveCalls = () => calls.filter(c => !c.url.includes('Hist/')).length;
const histCalls = () => calls.filter(c => c.url.includes('Hist/')).length;

function memoryStore(): HistStore & { data: Map<string, { day: string; text: string }> } {
  const data = new Map<string, { day: string; text: string }>();
  return {
    data,
    async get(f) { return data.get(f) ?? null; },
    async put(f, day, text) { data.set(f, { day, text }); },
    async delete(f) { data.delete(f); },
  };
}

const progress: FuelProgress[] = [];
function fresh(opts: { store?: HistStore | null } = {}) {
  calls.length = 0;
  progress.length = 0;
  return new FuelSource({
    fetch: fakeFetch,
    deviceNow: () => device,
    serverDate: async () => (serverOk ? { dateMs: Math.floor((device + skew) / 1000) * 1000, rttMs: 40 } : null),
    store: opts.store ?? null,
    onProgress: p => progress.push(p),
    timeouts: { headersMs: 120, stallMs: 120 },
  });
}
const reset = (at = Date.UTC(2026, 11, 19, 12, 0)) => {
  device = at; skew = 0; serverOk = true;
  live = async () => json(liveBody());
  hist = async url => json(histBodyFor(url));
};
const GPS = { kind: 'gps' as const, lat: 40, lon: -3 };
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return errorCode(e); } };

// ---------- listado actual válido: se usa sin consultar el histórico (los dos combustibles) ----------
for (const fuel of ['goa', 'g95e5'] as const) {
  reset();
  const s = fresh();
  const r = await s.stations(fuel, GPS, 10);
  eq(`${fuel}: actual válido → no es histórico`, [r.historical, r.stale], [false, false]);
  eq(`${fuel}: URL del producto correcto`, calls.map(c => c.url), [liveUrl(fuel)]);
  eq(`${fuel}: sin consultar el histórico`, histCalls(), 0);
  eq(`${fuel}: estaciones válidas en 10 km (restringida, precio imposible y duplicado contradictorio descartados)`, r.stations.map(x => x.id), ['1', '2']);
  check(`${fuel}: la respuesta pasa la validación de la pantalla`, parseFuelResponse(r) !== null);
}
eq('IDs oficiales: Gasóleo A = 4, Gasolina 95 E5 = 1', [liveUrl('goa').endsWith('/4'), liveUrl('g95e5').endsWith('/1')], [true, true]);

// ---------- límites provinciales: el listado es nacional ----------
{
  reset();
  const r = await fresh().stations('goa', { kind: 'gps', lat: 40, lon: -2.985 }, 5);
  eq('posición entre dos provincias: estaciones de ambas', r.stations.map(x => x.province).sort(), ['PROVINCIA A', 'PROVINCIA B']);
}

// ---------- municipio y búsqueda nacional ----------
{
  reset();
  const s = fresh();
  const hits = await s.municipios('goa', 'otro');
  eq('búsqueda de municipios', hits.map(h => [h.id, h.municipality, h.province]), [['88', 'Otro Pueblo', 'PROVINCIA B']]);
  const r = await s.stations('goa', { kind: 'municipio', id: '77', municipality: 'Pueblo Prueba', province: 'PROVINCIA A' }, 10);
  eq('municipio: centro oficial y etiqueta', [r.center.municipality, r.center.province, r.center.lat], ['Pueblo Prueba', 'PROVINCIA A', 40]);
  eq('una sola descarga para búsqueda y consulta', liveCalls(), 1);
  eq('municipio sin gasolineras → no-center', await codeOf(s.stations('goa', { kind: 'municipio', id: '12345', municipality: 'X', province: 'Y' }, 10)), 'no-center');
  eq('ubicación fuera de España → location', await codeOf(s.stations('goa', { kind: 'gps', lat: 48.85, lon: 2.35 }, 10)), 'location');
  eq('radio no admitido → params', await codeOf(s.stations('goa', GPS, 15)), 'params');
  eq('búsqueda de 1 letra → params', await codeOf(s.municipios('goa', 'a')), 'params');
  eq('id de municipio no numérico → params', await codeOf(s.stations('goa', { kind: 'municipio', id: '1 OR 1', municipality: 'X', province: 'Y' }, 10)), 'params');
  const c = compareStations(r.stations, r.center, 10, 5000, null);
  check('la comparación y la habitual siguen funcionando con el resultado', c.cheapest.length > 0 && c.reference !== null);
}

// ---------- privacidad: peticiones al Ministerio ----------
{
  reset();
  const s = fresh();
  await s.stations('goa', { kind: 'gps', lat: 40.012345, lon: -3.006789 }, 10);
  await s.municipios('goa', 'pueblo prueba');
  live = async () => json(emptyBody());
  device += FRESH_MS + 1;
  await s.stations('g95e5', GPS, 10);
  check('solo se contacta con la fuente oficial', calls.every(c => c.url.startsWith('https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/')));
  check('URLs sin parámetros, coordenadas ni texto buscado', calls.every(c => !c.url.includes('?') && !/40[.,]01|3[.,]00|pueblo/i.test(c.url)), calls.map(c => c.url));
  check('URLs exactas: producto y, en el histórico, solo el día', calls.every(c => /\/EstacionesTerrestres\/FiltroProducto\/[14]$|\/EstacionesTerrestresHist\/FiltroProducto\/\d{2}-\d{2}-\d{4}\/[14]$/.test(c.url)));
  check('GET simple sin cabeceras propias (evita la petición OPTIONS que la fuente rechaza)', calls.every(c => c.init.method === 'GET' && c.init.headers === undefined && c.init.body === undefined));
  check('sin credenciales ni cookies, sin Referer, sin caché HTTP, sin redirecciones', calls.every(c =>
    c.init.credentials === 'omit' && c.init.referrerPolicy === 'no-referrer' && c.init.cache === 'no-store' && c.init.redirect === 'error' && c.init.mode === 'cors'));
  eq('opciones comunes congeladas', Object.isFrozen(SOURCE_REQUEST_INIT), true);
}

// ---------- listado actual vacío → histórico del día anterior ----------
{
  reset(Date.UTC(2026, 11, 19, 12, 0));
  live = async () => json(emptyBody());
  const s = fresh();
  const r = await s.stations('goa', GPS, 10);
  eq('actual vacío → histórico', [r.historical, r.sourceDate], [true, '18/12/2026 00:00:00']);
  eq('histórico pedido: día anterior en hora peninsular', calls.map(c => c.url)[1], historicalUrl('goa', '18-12-2026'));
  check('progreso con total declarado', progress.some(p => p.historical && p.total !== null && p.loaded === p.total));
  check('la pantalla lo valida como histórico', parseFuelResponse(r)?.historical === true);
}

// ---------- vigencia del histórico: 47 h aceptado, 49 h rechazado, sin prolongación ----------
{
  // 19/12 a las 23:00 (Madrid, CET): pide el del 18, fechado el 18 a las 0:00 → 47 h.
  reset(Date.UTC(2026, 11, 19, 22, 0));
  live = async () => json(emptyBody());
  const store = memoryStore();
  const s = fresh({ store });
  const r = await s.stations('goa', GPS, 10);
  eq('histórico de 47 h: aceptado', [r.historical, r.sourceDate], [true, '18/12/2026 00:00:00']);
  eq('guardado en el dispositivo para ese día', store.data.get('goa')?.day, '18-12-2026');
  // 21/12 a las 0:00 (Madrid): el del 18 tiene 72 h; el del 20 aún no se ha publicado y el del 19 tampoco está.
  device = Date.UTC(2026, 11, 20, 0, 0); // 20/12 1:00 Madrid → pide el del 19; falla; el del 18 tiene 49 h
  hist = async () => { throw new TypeError('Failed to fetch'); };
  eq('histórico de 49 h en memoria/dispositivo: rechazado aunque no haya otro', await codeOf(s.stations('goa', GPS, 10)), 'source-unavailable');
  eq('el guardado caducado se borra', store.data.has('goa'), false);
  // Misma fecha publicada vuelta a descargar: no se reinicia la vigencia.
  reset(Date.UTC(2026, 11, 20, 0, 30));
  live = async () => json(emptyBody());
  hist = async () => json({ Fecha: '18/12/2026 0:00:00', Nota: '', ResultadoConsulta: 'OK', ListaEESSPrecio: LIST });
  eq('histórico de otro día distinto al pedido: rechazado (no es el solicitado)', await codeOf(fresh().stations('goa', GPS, 10)), 'source-invalid');
}
{
  // Madrugada: el histórico del día anterior aún no está publicado. El de dos días antes ya supera las 48 h.
  reset(Date.UTC(2026, 11, 19, 12, 0));
  live = async () => json(emptyBody());
  const store = memoryStore();
  await fresh({ store }).stations('goa', GPS, 10);           // guarda el del 18
  device = Date.UTC(2026, 11, 19, 23, 30);                    // 20/12 0:30 Madrid → pide el del 19, aún no publicado
  hist = async () => json({}, 400);
  eq('madrugada sin el nuevo histórico: el del 18 (48,5 h) no se usa → sin precios', await codeOf(fresh({ store }).stations('goa', GPS, 10)), 'source-unavailable');
}

// ---------- fechas no válidas o futuras ----------
{
  reset();
  live = async () => json(emptyBody());
  hist = async () => json({ Fecha: '31/02/2026 0:00:00', Nota: '', ResultadoConsulta: 'OK', ListaEESSPrecio: LIST });
  eq('histórico con fecha imposible: rechazado', await codeOf(fresh().stations('goa', GPS, 10)), 'source-invalid');
  live = async () => json(liveBody(-60));
  eq('actual con fecha 1 h en el futuro: rechazado', await codeOf(fresh().stations('goa', GPS, 10)), 'source-outdated');
  live = async () => json(liveBody(24 * 60 + 1));
  const s = fresh();
  eq('actual publicado hace 24 h y 1 min: rechazado', await codeOf(s.stations('goa', GPS, 10)), 'source-outdated');
  eq('… y un actual caducado NO activa el histórico', histCalls(), 0);
  live = async () => json(liveBody(24 * 60 - 1));
  eq('actual publicado hace 23 h 59 min: aceptado', await codeOf(fresh().stations('goa', GPS, 10)), 'ok');
  live = async () => json({ Fecha: 'ayer', ResultadoConsulta: 'OK', ListaEESSPrecio: LIST });
  eq('actual con fecha sin formato: datos no válidos, sin histórico', [await codeOf(fresh().stations('goa', GPS, 10)), histCalls()], ['source-invalid', 0]);
  live = async () => new Response('<html>mantenimiento</html>', { status: 200 });
  eq('respuesta que no es JSON: datos no válidos', await codeOf(fresh().stations('goa', GPS, 10)), 'source-invalid');
}

// ---------- caída de la fuente ----------
{
  reset();
  live = async () => { throw new TypeError('Failed to fetch'); };
  hist = async () => { throw new TypeError('Failed to fetch'); };
  eq('actual e histórico inaccesibles: error claro, sin precios', await codeOf(fresh().stations('goa', GPS, 10)), 'source-unavailable');
  live = async () => json({}, 503);
  hist = async url => json(histBodyFor(url));
  eq('actual con HTTP 503 → histórico', (await fresh().stations('goa', GPS, 10)).historical, true);
  live = async (_u, init) => hang(init);
  const t0 = Date.now();
  const r = await fresh().stations('goa', GPS, 10);
  eq('actual sin respuesta (plazo de cabeceras) → histórico', r.historical, true);
  check('… sin esperar más del plazo', Date.now() - t0 < 1000, Date.now() - t0);
  // Descarga que empieza y se para: se abandona por inactividad.
  live = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"Fecha":')); } }), { status: 200 });
  eq('descarga parada → histórico', (await fresh().stations('goa', GPS, 10)).historical, true);
  hist = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')); } }), { status: 200 });
  eq('las dos paradas → fuente no disponible', await codeOf(fresh().stations('goa', GPS, 10)), 'source-unavailable');
  hist = async () => json({ Fecha: '18/12/2026 0:00:00', ResultadoConsulta: 'OK', ListaEESSPrecio: [] });
  eq('histórico vacío también → fuente no disponible', await codeOf(fresh().stations('goa', GPS, 10)), 'source-unavailable');
}

// ---------- tamaño limitado ----------
{
  reset();
  live = async () => new Response('{}', { status: 200, headers: { 'Content-Length': String(MAX_SOURCE_BYTES + 1) } });
  eq('Content-Length excesivo: datos no válidos', await codeOf(fresh().stations('goa', GPS, 10)), 'source-invalid');
  const MB = new Uint8Array(1024 * 1024).fill(32);
  let sent = 0;
  live = async () => new Response(new ReadableStream({ pull(c) { sent++; c.enqueue(MB); } }), { status: 200 });
  eq('flujo sin fin: se corta al superar el límite', await codeOf(fresh().stations('goa', GPS, 10)), 'source-invalid');
  check('… sin leer mucho más del límite', sent <= Math.ceil(MAX_SOURCE_BYTES / MB.length) + 2, sent);
}

// ---------- copia actual de emergencia: conserva sus límites ----------
{
  reset();
  const s = fresh();
  await s.stations('goa', GPS, 10);
  live = async () => { throw new TypeError('Failed to fetch'); };
  device += FRESH_MS + 1;
  const r = await s.stations('goa', GPS, 10);
  eq('actual caído 10 min después: copia actual marcada como no actualizada', [r.stale, r.historical], [true, false]);
  eq('… sin descargar el histórico', histCalls(), 0);
  device += EMERGENCY_MAX_MS; // más de 3 h desde la descarga
  const r2 = await s.stations('goa', GPS, 10);
  eq('pasadas 3 h: la copia ya no se usa, se pasa al histórico', [r2.stale, r2.historical], [false, true]);
}

// ---------- caché, recuperación automática y descargas compartidas ----------
{
  reset();
  live = async () => json(emptyBody());
  const s = fresh();
  await s.stations('goa', GPS, 10);
  eq('primera consulta: actual + histórico', [liveCalls(), histCalls()], [1, 1]);
  device += 5 * MIN;
  await s.stations('goa', GPS, 20);
  await s.municipios('goa', 'pueblo');
  eq('durante 10 min no se vuelve a esperar al actual ni se repite el histórico', [liveCalls(), histCalls()], [1, 1]);
  device += 5 * MIN + 1;
  live = async () => json(liveBody());
  const r = await s.stations('goa', GPS, 10);
  eq('pasados 10 min se reintenta el actual y, si publica, se vuelve a él', [r.historical, liveCalls()], [false, 2]);
  device += 5 * MIN;
  await s.stations('goa', GPS, 10);
  eq('actual en caché 10 min', liveCalls(), 2);
}
{
  reset();
  live = async () => json(emptyBody());
  let histStarted = 0;
  hist = async url => { histStarted++; await new Promise(r => setTimeout(r, 30)); return json(histBodyFor(url)); };
  const s = fresh();
  const all = await Promise.all([s.stations('goa', GPS, 10), s.stations('goa', GPS, 20), s.municipios('goa', 'pueblo'), s.stations('goa', GPS, 5)]);
  eq('4 consultas simultáneas: 1 descarga del actual y 1 del histórico', [liveCalls(), histStarted], [1, 1]);
  check('… y todas reciben datos', all.every(Boolean));
  await s.stations('g95e5', GPS, 10);
  eq('el otro producto tiene su propia caché', [liveCalls(), histStarted], [2, 2]);
}

// ---------- histórico guardado en el dispositivo ----------
{
  reset();
  live = async () => json(emptyBody());
  const store = memoryStore();
  await fresh({ store }).stations('goa', GPS, 10);
  const s2 = fresh({ store });          // otra visita el mismo día (memoria vacía)
  const r = await s2.stations('goa', GPS, 10);
  eq('mismo día: se usa el guardado, sin volver a descargar 4 MB', [r.historical, histCalls()], [true, 0]);
  store.data.set('goa', { day: '18-12-2026', text: '{"roto"' });
  const s3 = fresh({ store });
  const r3 = await s3.stations('goa', GPS, 10);
  eq('guardado corrupto: se descarta y se descarga de nuevo', [r3.historical, histCalls()], [true, 1]);
  eq('un guardado por producto', [...store.data.keys()], ['goa']);
  const broken: HistStore = { get: async () => { throw new Error('sin espacio'); }, put: async () => { throw new Error('sin espacio'); }, delete: async () => {} };
  eq('almacenamiento que falla: funciona igual sin guardar', (await fresh({ store: broken }).stations('goa', GPS, 10)).historical, true);
}

// ---------- hora fiable ----------
{
  reset();
  serverOk = false;
  eq('sin hora del servidor: no se dan precios por válidos', await codeOf(fresh().stations('goa', GPS, 10)), 'clock');
  eq('… y ni siquiera se descarga', calls.length, 0);
  reset();
  skew = -3 * 24 * H;                                   // el móvil va 3 días adelantado
  const r = await fresh().stations('goa', GPS, 10);
  check('reloj del móvil 3 días adelantado: vigencia con la hora del servidor', r.historical === false && Math.abs(r.clockOffsetMs - skew) < 1500, r.clockOffsetMs);
  reset();
  skew = 2 * 24 * H;                                    // el móvil va 2 días atrasado
  live = async () => json(emptyBody());
  const r2 = await fresh().stations('goa', GPS, 10);
  eq('reloj del móvil atrasado: pide el histórico del día anterior REAL', r2.sourceDate, madridStamp(now() - 24 * H).replace(/ .*/, ' 00:00:00'));
  reset();
  const s = fresh();
  await s.stations('goa', GPS, 10);
  serverOk = false;
  device += 15 * MIN;
  eq('si una comprobación posterior falla se mantiene el desfase ya medido', await codeOf(s.stations('goa', GPS, 10)), 'ok');
}

// ---------- cambios de día, de año y de hora ----------
{
  const cases: [string, number, string][] = [
    ['1 de enero 0:30 (Madrid) → 31/12 del año anterior', Date.UTC(2026, 11, 31, 23, 30), '31-12-2026'],
    ['cambio a horario de verano, 29/03/2027 0:30 CEST', Date.UTC(2027, 2, 28, 22, 30), '28-03-2027'],
    ['cambio a horario de invierno, 31/10/2027 22:30 CET (47,5 h)', Date.UTC(2027, 9, 31, 21, 30), '30-10-2027'],
    ['medianoche exacta en Madrid', Date.UTC(2026, 11, 19, 23, 0), '19-12-2026'],
  ];
  for (const [name, at, day] of cases) {
    reset(at);
    live = async () => json(emptyBody());
    const r = await fresh().stations('goa', GPS, 10);
    eq(`${name}: día pedido`, calls[1]?.url.split('/').slice(-2)[0], day);
    check(`${name}: aceptado`, r.historical === true);
  }
}

{
  // El día de 25 horas, la última hora supera las 48 h desde el 30/10 a las 0:00 (CEST): se rechaza.
  reset(Date.UTC(2027, 9, 31, 22, 30));
  live = async () => json(emptyBody());
  eq('31/10/2027 23:30 CET: histórico del 30/10 con 48,5 h → rechazado', await codeOf(fresh().stations('goa', GPS, 10)), 'source-outdated');
}

eq('tamaño legible', formatMegabytes(4_482_805), '4,3 MB');

console.log(`\nfuel-source: ${pass} OK, ${fail} FAIL`);
if (fail) process.exit(1);
