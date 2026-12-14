// Prueba de integración de /api/stores (api/stores.ts) con Geoapify SIMULADO (datos ficticios).
// Se intercepta globalThis.fetch: no hay red. La sesión se firma con un secreto de prueba.
// Uso: npx tsx api/_lib/stores-handler.test.ts      VERBOSE=1 para listar también las superadas.
import { createHmac, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const SECRET = randomBytes(32).toString('hex');
const FAKE_KEY = 'f'.repeat(32); // clave ficticia: comprobamos que nunca sale en respuestas ni registros
process.env.SESSION_SECRET = SECRET;
process.env.FAMILY_PASSWORD_HASH = `scrypt:${randomBytes(16).toString('base64')}:${randomBytes(64).toString('base64')}`;
process.env.ALLOWED_ORIGIN = 'https://prueba.invalid';
process.env.GEOAPIFY_API_KEY = FAKE_KEY;

const { default: handler, __resetStores, MAX_PROVIDER_BYTES, RATE_MAX, CREDIT_BUDGET_HOUR, CREDIT_BUDGET_DAY, PROVIDER_PAUSE_MS, placesCredits, __creditsSpent } = await import('../stores');

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

// La sesión se emite con el reloj vigente (también cuando una prueba lo simula): si no, al fijar una fecha anterior
// a la hora real la sesión parecería emitida en el futuro y se rechazaría.
const cookieNow = () => {
  const iat = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ v: 1, iat, exp: iat + 86400 })).toString('base64url');
  return `__Host-ig_session=${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
};

// ---------- Geoapify simulado ----------
const PID = (n: number) => `51${String(n).padStart(6, '0')}abcdef0123456789abcdef0123456789`;
const feat = (n: number, name: string, lat: number, lon: number, o: Record<string, unknown> = {}) => ({
  type: 'Feature', properties: { place_id: PID(n), name, street: 'Calle', housenumber: String(n), city: 'Tudela', iso3166_2: 'ES-NC', lat, lon,
    categories: ['commercial', 'commercial.supermarket'], datasource: { raw: { shop: 'supermarket' } }, ...o },
});
const FEATURES = [
  feat(1, 'Lidl', 42.06, -1.61), feat(2, 'ALDI', 42.05, -1.62), feat(3, 'Eroski', 42.07, -1.6),
  feat(4, 'Alcampo', 42.08, -1.64), feat(5, 'Alcampo', 42.0801, -1.64, { housenumber: '4' }), // misma dirección completa: duplicado
  feat(6, 'Decathlon Tudela', 42.07, -1.62), feat(7, 'Covirán', 42.0, -1.5), // no son de las nueve cadenas
  feat(8, 'Dia', 41.65, -0.88, { city: 'Zaragoza', iso3166_2: 'ES-AR' }),
  feat(9, 'Caprabo', 42.07, -1.6, { datasource: { raw: { shop: 'supermarket', brand: 'Caprabo', operator: 'Eroski' } } }), // otra enseña
  feat(10, 'Lidl', 42.061, -1.61, { datasource: { raw: { shop: 'supermarket', 'disused:shop': 'supermarket' } } }),        // cerrado
];
type Fake = (url: URL) => Promise<Response>;
const json = (b: unknown, status = 200): Fake => async () => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const places = (features: unknown[] = FEATURES): Fake => json({ type: 'FeatureCollection', features });
// Estructura de una respuesta REAL de Geoapify (la de Tudela, guardada en el piloto); nombre y centro de Corella ficticios.
const CORELLA_OK = { result_type: 'city', name: 'Corella', city: 'Corella', postcode: '31591', county: 'Ribera', state: 'Navarra', state_code: 'NC',
  iso3166_2: 'ES-NC', iso3166_2_sublevel: 'ES-NA', country_code: 'es', lat: 42.1149, lon: -1.7836, rank: { confidence: 1, confidence_city_level: 1, match_type: 'full_match' } };
const MADRID_BUILDING = { ...CORELLA_OK, result_type: 'building', name: 'Edificio Corella', city: 'Madrid', postcode: '28001', iso3166_2: 'ES-MD', iso3166_2_sublevel: undefined, lat: 40.42, lon: -3.7 };
let GEOCODE: unknown = { results: [CORELLA_OK] };
let fake: Fake = places();
// Autocompletado: estructura de las respuestas REALES guardadas (Tudela); nombres, ids y centros de prueba.
const CITY = (n: number, o: Record<string, unknown>) => ({ ...CORELLA_OK, place_id: PID(500 + n), ...o });
const AUTO_OK = { results: [
  CITY(1, { name: 'Castejón', city: 'Castejón', postcode: '31590', lat: 42.17, lon: -1.69 }),
  CITY(2, { name: 'Castejón', city: 'Castejón', postcode: '16500', iso3166_2: 'ES-CM', iso3166_2_sublevel: 'ES-CU', lat: 40.3, lon: -2.5 }),
  CITY(3, { result_type: 'building', name: 'Edificio Castejón', city: 'Madrid', postcode: '28001', iso3166_2: 'ES-MD', iso3166_2_sublevel: undefined, lat: 40.42, lon: -3.7 }),
  CITY(4, { result_type: 'street', name: 'Calle Castejón', city: 'Zaragoza', postcode: '50001', iso3166_2: 'ES-AR', iso3166_2_sublevel: 'ES-Z', lat: 41.65, lon: -0.88 }),
  CITY(5, { name: 'Castejón', city: 'Castejón', postcode: '50001', lat: 42.2, lon: -1.7 }), // provincia contradictoria
] };
let autocomplete: Fake = json(AUTO_OK);
let calls: URL[] = [];
globalThis.fetch = (async (input: unknown) => {
  const url = new URL(String((input as { url?: string })?.url ?? input));
  if (url.hostname !== 'api.geoapify.com') throw new Error(`red no permitida en la prueba: ${url.hostname}`);
  calls.push(url);
  if (url.pathname === '/v1/geocode/search') return json(GEOCODE)(url);
  if (url.pathname === '/v1/geocode/autocomplete') return autocomplete(url);
  return fake(url);
}) as typeof fetch;

// Registros capturados: no pueden contener la clave ni coordenadas.
const logs: string[] = [];
console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
console.warn = console.error;

// ---------- petición simulada ----------
interface Out { status: number; body: any }
let ipSeq = 0;
async function call(body: unknown, o: { method?: string; cookie?: string | null; origin?: string | null; type?: string; ip?: string } = {}): Promise<Out> {
  const headers: Record<string, string> = { host: 'prueba.invalid', 'x-forwarded-for': o.ip ?? `10.0.0.${ipSeq}` };
  if (o.cookie !== null) headers.cookie = o.cookie ?? cookieNow();
  if (o.origin !== null) headers.origin = o.origin ?? 'https://prueba.invalid';
  headers['content-type'] = o.type ?? 'application/json';
  const req = { method: o.method ?? 'POST', headers, body } as unknown as VercelRequest;
  const out: Out = { status: 0, body: null };
  const res = {
    setHeader() { return res; },
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
  } as unknown as VercelResponse;
  await handler(req, res);
  return out;
}
const reset = () => { __resetStores(); calls = []; fake = places(); ipSeq++; };

// ---------- seguridad ----------
reset();
eq('sin sesión → 401', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { cookie: null })).status, 401);
eq('sesión falsificada → 401', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { cookie: '__Host-ig_session=abc.def' })).status, 401);
eq('Origin ajeno → 403', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { origin: 'https://malicioso.invalid' })).status, 403);
eq('sin Origin → 403', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { origin: null })).status, 403);
eq('sin JSON → 415', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { type: 'text/plain' })).status, 415);
eq('GET → 405', (await call(null, { method: 'GET' })).status, 405);
eq('ninguna llamada al proveedor en peticiones rechazadas', calls.length, 0);

// ---------- validación ----------
for (const [name, body] of [
  ['operación desconocida', { op: 'otra', radius: 20, locality: 'bunuel' }],
  ['radio no permitido (30)', { op: 'stores', radius: 30, locality: 'bunuel' }],
  ['radio como texto', { op: 'stores', radius: '20', locality: 'bunuel' }],
  ['localidad fuera de la lista', { op: 'stores', radius: 20, locality: 'pamplona' }],
  ['texto libre como localidad', { op: 'stores', radius: 20, locality: 'Buñuel, Navarra' }],
  ['cuerpo no objeto', [1, 2]],
] as [string, unknown][]) eq(`${name} → 400`, (await call(body)).status, 400);
for (const [name, lat, lon] of [['3 decimales', '41.981', '-1.44'], ['número en vez de texto', 41.98, -1.44], ['fuera de España', '48.85', '2.35'], ['vacía', '', '']] as [string, unknown, unknown][]) {
  const r = await call({ op: 'stores', radius: 20, lat, lon });
  eq(`GPS ${name} → 400 location`, [r.status, r.body.code], [400, 'location']);
}
eq('sin llamadas al proveedor', calls.length, 0);

// ---------- localidad con centro conocido ----------
reset();
let r = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
eq('Buñuel 20 km → 200', r.status, 200);
eq('una sola llamada (places), sin geocodificar', calls.map(u => u.pathname), ['/v2/places']);
const u = calls[0];
eq('parámetros enviados a Geoapify', [u.searchParams.get('categories'), u.searchParams.get('filter'), u.searchParams.get('limit')],
  ['commercial.supermarket', 'circle:-1.444881,41.9797495,20000', '200']);
check('la clave va al proveedor', u.searchParams.get('apiKey') === FAKE_KEY);
eq('solo las nueve cadenas, sin duplicados, sin Caprabo ni cerrados', r.body.stores.map((s: any) => s.chain).sort(), ['alcampo', 'aldi', 'dia', 'eroski', 'lidl']);
eq('descartados contados (Decathlon, Covirán, Caprabo, Lidl cerrado)', r.body.others, 4);
eq('identidad de dirección incluida en la respuesta', ['streetKey', 'house', 'area'].map(k => k in r.body.stores[0]), [true, true, true]);
eq('no truncado', r.body.truncated, false);
eq('centro y margen', [r.body.center, r.body.marginKm], [{ lat: 41.9797495, lon: -1.444881 }, 0]);
eq('región por tienda', r.body.stores.find((s: any) => s.chain === 'dia').region, 'ES-AR');
check('la clave no aparece en la respuesta', !JSON.stringify(r.body).includes(FAKE_KEY));
r = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
eq('misma consulta → caché (sin nueva llamada)', [r.status, calls.length], [200, 1]);
await call({ op: 'stores', radius: 50, locality: 'bunuel' });
eq('otro radio → nueva llamada con 50 km', [calls.length, calls[1].searchParams.get('filter')], [2, 'circle:-1.444881,41.9797495,50000']);

// ---------- R2.2: cierre por fecha, evaluado con la fecha actual de la búsqueda ----------
{
  reset();
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 14, 11); // búsqueda el 14/12/2026
  fake = places([
    feat(30, 'Lidl', 42.06, -1.61, { datasource: { raw: { shop: 'supermarket', end_date: '2025-06-30' } } }),   // cerró en 2025
    feat(31, 'ALDI', 42.05, -1.62, { datasource: { raw: { shop: 'supermarket', end_date: '2027-06-30' } } }),   // cierre anunciado, aún abierto
    feat(32, 'Dia', 42.04, -1.63, { datasource: { raw: { shop: 'supermarket', 'disused:amenity': 'cafe' } } }), // fue un café: hoy supermercado
    feat(33, 'Eroski', 42.03, -1.64, { datasource: { raw: { shop: 'supermarket', 'disused:shop': 'supermarket' } } }), // supermercado cerrado
  ]);
  const rr = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
  Date.now = realNow;
  fake = places();
  eq('diciembre de 2026: Lidl con end_date 2025-06-30 descartado; ALDI (fin 2027) y Dia (café anterior) se conservan; Eroski cerrado descartado',
    [rr.status, rr.body.stores?.map((x: any) => x.chain).sort(), rr.body.others], [200, ['aldi', 'dia'], 2]);
}

// ---------- localidad sin centro: se geocodifica una vez ----------
reset();
r = await call({ op: 'stores', radius: 10, locality: 'corella' });
eq('Corella → geocodificación + places', [r.status, calls.map(x => x.pathname)], [200, ['/v1/geocode/search', '/v2/places']]);
eq('texto geocodificado: el de la lista, no del usuario', calls[0].searchParams.get('text'), 'Corella, Navarra, España');
await call({ op: 'stores', radius: 20, locality: 'corella' });
eq('el centro se reutiliza (sin geocodificar otra vez)', calls.map(x => x.pathname), ['/v1/geocode/search', '/v2/places', '/v2/places']);
eq('geocodificación solo de municipios y con varios candidatos', [calls[0].searchParams.get('type'), calls[0].searchParams.get('limit')], ['city', '5']);
eq('se usa el centro del municipio validado', [r.body.center], [{ lat: 42.1149, lon: -1.7836 }]);

// ---------- R2.2 defecto 3: la geocodificación debe ser el municipio pedido ----------
reset();
GEOCODE = { results: [MADRID_BUILDING] };
r = await call({ op: 'stores', radius: 10, locality: 'corella' });
eq('Corella → un edificio de Madrid: 502, sin buscar supermercados', [r.status, r.body.code, calls.map(x => x.pathname)], [502, 'provider-unavailable', ['/v1/geocode/search']]);
await call({ op: 'stores', radius: 10, locality: 'corella' });
eq('el rechazo no se guarda: la siguiente consulta vuelve a geocodificar', calls.map(x => x.pathname), ['/v1/geocode/search', '/v1/geocode/search']);
reset();
GEOCODE = { results: [MADRID_BUILDING, { ...CORELLA_OK, city: 'Tudela', name: 'Tudela' }, CORELLA_OK] };
r = await call({ op: 'stores', radius: 10, locality: 'corella' });
eq('primeros candidatos incorrectos, el tercero es Corella → se usa Corella', [r.status, r.body.center], [200, { lat: 42.1149, lon: -1.7836 }]);
reset();
for (const bad of [{}, { results: 'x' }, { results: [] }, { results: [{ ...CORELLA_OK, rank: { confidence: 0.3 } }] }]) {
  GEOCODE = bad;
  eq(`geocodificación inválida ${JSON.stringify(bad).slice(0, 40)} → 502`, (await call({ op: 'stores', radius: 10, locality: 'corella' })).status, 502);
}
GEOCODE = { results: [CORELLA_OK] };

// ---------- GPS ----------
reset();
r = await call({ op: 'stores', radius: 5, lat: '41.98', lon: '-1.44' });
eq('GPS → radio + 1,5 km de margen', [r.status, calls[0].searchParams.get('filter'), r.body.marginKm], [200, 'circle:-1.44,41.98,6500', 1.5]);

// ---------- resultados incompletos ----------
reset();
fake = places(Array.from({ length: 200 }, (_, i) => feat(100 + i, 'Dia', 41.6 + i * 0.001, -0.88, { iso3166_2: 'ES-AR' })));
r = await call({ op: 'stores', radius: 10, locality: 'zaragoza' });
eq('200 resultados → truncated (lista parcial)', [r.status, r.body.truncated], [200, true]);
reset();
fake = places([]);
r = await call({ op: 'stores', radius: 5, locality: 'bunuel' });
eq('sin resultados → 200 con lista vacía', [r.status, r.body.stores, r.body.others], [200, [], 0]);

// ---------- fallos del proveedor ----------
const failures: [string, Fake, number][] = [
  ['HTTP 500', json({ error: 'x' }, 500), 502],
  ['HTTP 401 (clave rechazada)', json({ error: 'x' }, 401), 503],
  ['HTTP 429 (cupo del plan; pausa, sin reintento)', json({ error: 'x' }, 429), 503],
  ['JSON no válido', async () => new Response('<html>', { status: 200 }), 502],
  ['sin features', json({ type: 'FeatureCollection' }), 502],
  ['red caída', async () => { throw new TypeError('fetch failed'); }, 503],
  ['tiempo agotado', async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }, 503],
  ['respuesta enorme sin Content-Length', async () => new Response(new ReadableStream({
    start(c) { const chunk = new Uint8Array(256 * 1024).fill(32); for (let i = 0; i < 12; i++) c.enqueue(chunk); c.close(); },
  }), { status: 200 }), 502],
  ['Content-Length excesivo', async () => new Response('{}', { status: 200, headers: { 'content-length': String(MAX_PROVIDER_BYTES + 1) } }), 502],
];
for (const [name, f, status] of failures) {
  reset(); fake = f;
  r = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
  eq(`proveedor: ${name} → ${status} provider-unavailable`, [r.status, r.body.code], [status, 'provider-unavailable']);
}
reset(); fake = json({ error: 'x' }, 500);
await call({ op: 'stores', radius: 20, locality: 'bunuel' });
fake = places();
r = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
eq('un fallo no se guarda en caché: el siguiente intento consulta de nuevo', [r.status, calls.length], [200, 2]);

// ---------- sin clave configurada ----------
reset();
delete process.env.GEOAPIFY_API_KEY;
r = await call({ op: 'stores', radius: 20, locality: 'bunuel' });
eq('sin GEOAPIFY_API_KEY → 503 not-configured, sin llamadas', [r.status, r.body.code, calls.length], [503, 'not-configured', 0]);
process.env.GEOAPIFY_API_KEY = FAKE_KEY;

// ---------- límites ----------
reset();
const ip = '10.9.9.9';
let last = 0;
let repeated = 0;
for (let i = 0; i < RATE_MAX + 10; i++) repeated = (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { ip })).status;
eq('repetir una zona ya en caché no cuenta para el límite (no gasta créditos)', [repeated, calls.length], [200, 1]);
reset();
for (let i = 0; i <= RATE_MAX; i++) last = (await call({ op: 'stores', radius: 20, lat: (41 + i / 100).toFixed(2), lon: '-1.44' }, { ip })).status;
eq(`más de ${RATE_MAX} zonas nuevas en 10 min desde una IP → 429`, [last, calls.length], [429, RATE_MAX]);
eq('otra IP no queda bloqueada', (await call({ op: 'stores', radius: 20, locality: 'bunuel' }, { ip: '10.9.9.10' })).status, 200);

// ---------- consultas simultáneas idénticas: una sola llamada ----------
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const slow = (f: Fake, ms = 60): Fake => async u => { await sleep(ms); return f(u); };
reset(); fake = slow(places());
let many = await Promise.all(Array.from({ length: 5 }, (_, i) => call({ op: 'stores', radius: 20, lat: '41.98', lon: '-1.44' }, { ip: `10.6.0.${i}` })));
eq('5 peticiones iguales a la vez → 1 llamada, 5 respuestas 200 idénticas',
  [calls.length, many.map(m => m.status), new Set(many.map(m => JSON.stringify(m.body))).size], [1, [200, 200, 200, 200, 200], 1]);
eq('después, la misma zona sale de la caché', [(await call({ op: 'stores', radius: 20, lat: '41.98', lon: '-1.44' })).status, calls.length], [200, 1]);
reset(); fake = slow(places());
many = await Promise.all([10, 20, 10, 20].map(r => call({ op: 'stores', radius: r, lat: '41.98', lon: '-1.44' })));
eq('radios distintos a la vez → una llamada por radio', [calls.length, many.map(m => m.body.radiusKm)], [2, [10, 20, 10, 20]]);
reset(); fake = slow(json({ error: 'x' }, 500));
many = await Promise.all(Array.from({ length: 3 }, () => call({ op: 'stores', radius: 20, locality: 'bunuel' })));
eq('fallo compartido → todas 502, una llamada', [many.map(m => m.status), calls.length], [[502, 502, 502], 1]);
fake = places();
eq('el fallo no queda en caché ni en curso: la siguiente vuelve a consultar', [(await call({ op: 'stores', radius: 20, locality: 'bunuel' })).status, calls.length], [200, 2]);
reset(); GEOCODE = { results: [CORELLA_OK] }; fake = slow(places());
many = await Promise.all([5, 10, 20].map(r => call({ op: 'stores', radius: r, locality: 'corella' })));
eq('localidad sin centro fijo, tres radios a la vez → una sola geocodificación',
  [many.map(m => m.status), calls.filter(u => u.pathname === '/v1/geocode/search').length], [[200, 200, 200], 1]);
reset(); autocomplete = slow(json(AUTO_OK));
many = await Promise.all(['Castejón', 'castejon', ' CASTEJÓN '].map(q => call({ op: 'localities', q })));
eq('municipios: la misma búsqueda a la vez → 1 llamada', [calls.length, many.map(m => m.body.results.length)], [1, [2, 2, 2]]);
autocomplete = json(AUTO_OK);
reset();
const ipRate = '10.5.5.5';
fake = slow(places());
many = await Promise.all(Array.from({ length: RATE_MAX + 5 }, () => call({ op: 'stores', radius: 50, lat: '42.00', lon: '-1.50' }, { ip: ipRate })));
eq('unirse a una consulta en curso no gasta el cupo de la IP', [many.every(m => m.status === 200), calls.length], [true, 1]);
fake = places();

// ---------- presupuesto de créditos por instancia ----------
eq('créditos de lugares: 1 por cada 20 resultados (mínimo 1)', [0, 1, 20, 21, 200].map(placesCredits), [1, 1, 1, 2, 10]);
const realNow = Date.now;
let clock = Date.parse('2026-12-14T10:00:00Z');
Date.now = () => clock;
const BIG = Array.from({ length: 200 }, (_, i) => FEATURES[i % FEATURES.length]);
let zone = 0;
const newZone = () => call({ op: 'stores', radius: 5, lat: (36 + (zone % 800) / 100).toFixed(2), lon: (-6 + Math.floor(zone++ / 800) / 100).toFixed(2) }, { ip: `10.4.${zone % 250}.${Math.floor(zone / 250)}` });
reset(); fake = places();
await newZone();
eq('respuesta pequeña: se reservan 10 y se ajusta a 1', __creditsSpent(clock), { hour: 1, day: 1 });
reset(); fake = places(BIG); zone = 0; // la primera zona (36.00, -6.00) queda en caché
let st: number[] = [];
for (let i = 0; i < CREDIT_BUDGET_HOUR / 10; i++) st.push((await newZone()).status);
const before = calls.length;
const over = await newZone();
eq(`presupuesto horario (${CREDIT_BUDGET_HOUR}) agotado → 503 sin llamar al proveedor`, [st.every(x => x === 200), over.status, over.body.code, calls.length - before], [true, 503, 'provider-unavailable', 0]);
eq('la caché sigue respondiendo con el presupuesto agotado', (await call({ op: 'stores', radius: 5, lat: '36.00', lon: '-6.00' }, { ip: '10.3.3.3' })).status, 200);
clock += 3_600_001;
eq('pasada la hora vuelve a consultar', (await newZone()).status, 200);
// Día: 300 + 300 + 300 + 100 = 1000 créditos en cuatro horas; el siguiente se rechaza aunque quede presupuesto horario.
for (let h = 0; h < 2; h++) { clock += 3_600_001; for (let i = 0; i < 30; i++) await newZone(); }
clock += 3_600_001;
for (let i = 0; i < 9; i++) await newZone();
const day = __creditsSpent(clock);
const overDay = await newZone();
eq(`presupuesto diario (${CREDIT_BUDGET_DAY}) agotado → 503 aunque quede presupuesto horario`, [day, overDay.status], [{ hour: 90, day: 1000 }, 503]);
clock += 86_400_001;
eq('al día siguiente vuelve a consultar', (await newZone()).status, 200);
reset(); fake = json({ error: 'x' }, 500);
await newZone();
eq('un fallo conserva la reserva (criterio prudente)', __creditsSpent(clock).hour, 10);

// ---------- HTTP 429 del proveedor: pausa sin reintentos ----------
reset(); fake = json({ message: 'limit' }, 429);
const r429 = await newZone();
eq('429 de Geoapify → 503 provider-unavailable, una sola llamada (sin reintento)', [r429.status, r429.body.code, calls.length], [503, 'provider-unavailable', 1]);
fake = places(); autocomplete = json(AUTO_OK);
const paused = [await newZone(), await call({ op: 'localities', q: 'Pamplona' })];
eq('durante la pausa: ni supermercados ni municipios llaman al proveedor', [paused.map(p => p.status), calls.length], [[503, 503], 1]);
clock += PROVIDER_PAUSE_MS + 1;
eq('pasada la pausa vuelve a consultar', [(await newZone()).status, calls.length], [200, 2]);
check('registro del 429 sin clave ni coordenadas', logs.some(l => l.includes('cupo-proveedor')));
Date.now = realNow;

// ---------- búsqueda libre de municipios (op 'localities') ----------
reset();
const L = (q: unknown, o = {}) => call({ op: 'localities', q }, o);
eq('sin sesión → 401', (await L('Castejón', { cookie: null })).status, 401);
eq('origen ajeno → 403', (await L('Castejón', { origin: 'https://otra.invalid' })).status, 403);
for (const q of ['', 'Ca', 'x'.repeat(61), 'Calle Mayor 3', '<b>', 42, null, undefined]) eq(`búsqueda ${JSON.stringify(q)?.slice(0, 20)} → 400 query`, [(await L(q)).status], [400]);
eq('búsquedas inválidas: sin llamadas al proveedor', calls.length, 0);
r = await L('  Castejón ');
eq('Castejón → 200; solo municipios inequívocos (sin edificio, calle ni provincia contradictoria)', [r.status, r.body.query, r.body.results.map((h: any) => `${h.name}|${h.province}|${h.region}`)],
  [200, 'Castejón', ['Castejón|ES-NA|ES-NC', 'Castejón|ES-CU|ES-CM']]);
eq('homónimos con provincia y comunidad para distinguirlos', r.body.results.map((h: any) => `${h.provinceName} (${h.regionName})`), ['Navarra (Navarra)', 'Cuenca (Castilla-La Mancha)']);
const ac = calls[0];
eq('parámetros del autocompletado', [ac.pathname, ac.searchParams.get('text'), ac.searchParams.get('type'), ac.searchParams.get('filter'), ac.searchParams.get('limit')],
  ['/v1/geocode/autocomplete', 'Castejón', 'city', 'countrycode:es', '10']);
await L('castejon');
eq('misma búsqueda (sin tildes ni mayúsculas) → caché, sin nueva llamada', calls.length, 1);
autocomplete = json({ results: [] });
r = await L('Zzyzx');
eq('sin resultados → 200 con lista vacía', [r.status, r.body.results], [200, []]);
reset();
autocomplete = json({ results: Array.from({ length: 10 }, (_, i) => CITY(20 + i, { name: 'Villanueva', city: 'Villanueva', lat: 36.5 + i * 0.6, lon: -2 - (i % 3) })) });
eq('como mucho 6 sugerencias', (await L('Villanueva')).body.results.length, 6);
for (const [name, f, status] of [
  ['HTTP 500', json({ error: 'x' }, 500), 502], ['HTTP 401 (clave)', json({}, 401), 503], ['JSON roto', async () => new Response('{', { status: 200 }), 502],
  ['sin results', json({ features: [] }), 502], ['red caída', async () => { throw new TypeError('fetch failed'); }, 503],
] as [string, Fake, number][]) {
  reset(); autocomplete = f;
  const x = await L('Castejón');
  eq(`fallo del proveedor (${name}) → ${status} provider-unavailable`, [x.status, x.body.code], [status, 'provider-unavailable']);
}
reset(); autocomplete = json({}, 500);
await L('Castejón'); autocomplete = json(AUTO_OK);
eq('un fallo no se guarda en caché', [(await L('Castejón')).status, calls.length], [200, 2]);
reset();
delete process.env.GEOAPIFY_API_KEY;
eq('sin clave → 503 not-configured, sin llamadas', [(await L('Castejón')).body.code, calls.length], ['not-configured', 0]);
process.env.GEOAPIFY_API_KEY = FAKE_KEY;
reset();
let lastL = 0;
for (let i = 0; i <= RATE_MAX; i++) lastL = (await L(`Castejón${'a'.repeat(i % 20)}${'e'.repeat(Math.floor(i / 20))}`, { ip: '10.7.7.7' })).status;
eq(`más de ${RATE_MAX} búsquedas nuevas desde una IP → 429`, lastL, 429);
// El centro del municipio elegido viaja como el GPS (2 decimales) y se busca con margen; las ofertas dependen de cada tienda.
reset();
r = await call({ op: 'stores', radius: 10, lat: '42.17', lon: '-1.69' });
eq('supermercados alrededor del municipio elegido: radio + margen', [r.status, calls[0].searchParams.get('filter')], [200, 'circle:-1.69,42.17,11500']);
check('las búsquedas no aparecen en los registros', logs.every(l => !/castej|villanueva|zzyzx/i.test(l)));
autocomplete = json(AUTO_OK);

// ---------- registros ----------
check('los registros no contienen la clave', logs.every(l => !l.includes(FAKE_KEY)), logs.slice(0, 3));
check('los registros no contienen coordenadas', logs.every(l => !/\d+\.\d{2,}/.test(l)), logs.filter(l => /\d+\.\d{2,}/.test(l)).slice(0, 3));
check('hay registros de error (tipo de error solamente)', logs.some(l => l.includes('[POST /api/stores]')));

console.log(`stores-handler: ${pass} OK, ${fail} FAIL`);
if (fail) process.exit(1);
