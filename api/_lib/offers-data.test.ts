// Pruebas de Compras R3: lectura de ofertas de ALDI y Lidl (api/_lib/offers-data.ts) y endpoint /api/offers.
// Páginas SIMULADAS con la misma estructura que las reales (datos ficticios). Sin red: se intercepta fetch.
// Uso: npx tsx api/_lib/offers-data.test.ts      VERBOSE=1 para listar también las superadas.
import { createHmac, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const SECRET = randomBytes(32).toString('hex');
process.env.SESSION_SECRET = SECRET;
process.env.FAMILY_PASSWORD_HASH = `scrypt:${randomBytes(16).toString('base64')}:${randomBytes(64).toString('base64')}`;
process.env.ALLOWED_ORIGIN = 'https://prueba.invalid';

const D = await import('./offers-data');
const H = await import('../offers');

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });
const throws = (name: string, f: () => unknown) => { try { f(); check(name, false, 'no lanzó'); } catch { check(name, true); } };

// ---------- ALDI simulado ----------
const promo = (from: string, until: string, price: number, strike: number | null, label: string | null, info = '') => ({
  validFromLocalDate: from, validUntilLocalDate: until, priceValue: price, strikePrice: strike === null ? undefined : { strikePriceValue: strike },
  basePrice: [{ basePriceAdditionalInformation: info }], priceTagLabels: label ? { promoText1: label } : {},
});
const aldiProduct = (name: string, lvl0: string | null, promos: unknown[], o: Record<string, unknown> = {}) => ({
  isAvailable: true, isRecall: false, name, brandName: null, salesUnit: '1 kg unidad', productSlug: `${name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}-123`,
  hierarchicalCategories: lvl0 ? { lvl0: [lvl0] } : undefined, promotionPrices: promos, ...o,
});
const W = ['2026-12-14', '2026-12-20'] as const;
const ALDI_MAP: Record<string, unknown> = {
  1: aldiProduct('Aguacates', 'Fruta y verdura', [promo(W[0], W[1], 1.69, 2.45, '-31%')]),
  2: aldiProduct('Capsulas de cafe con leche', 'Despensa', [promo(W[0], W[1], 2.47, 4.95, '2ª ud al -50%', '1ª unidad a 4,95 € 2ª unidad a 2,47 € PVP/medio 3,71 € PVP medio calculado 0,23 €.')]),
  3: aldiProduct('Kiwi', 'Fruta y verdura', [promo(W[0], W[1], 2.89, null, null)]),                    // sin rebaja: no es oferta
  4: aldiProduct('Jersey', null, [promo(W[0], W[1], 19.99, 24.99, '-20%')]),                            // bazar: fuera
  5: aldiProduct('Cerveza lager tostada', 'Bebidas alcohólicas', [promo(W[0], W[1], 0.79, 1.09, '-27%')]),
  6: aldiProduct('Lomo de cerdo', 'Carne fresca', [promo(W[0], W[1], 4.0, 5.0, '-20%'), promo('2026-12-21', '2026-12-27', 4.5, 5.0, '-10%')]),
  7: aldiProduct('Queso retirado', 'Quesos', [promo(W[0], W[1], 1, 2, '-50%')], { isRecall: true }),
  8: aldiProduct('Champu incoherente', 'Cuidado personal', [promo(W[0], W[1], 1.72, 3.45, '2ª ud al -50%', '1ª unidad a 3,45 € 2ª unidad a 1,72 € PVP/medio 9,99 €.')]),
  9: aldiProduct('Fecha mala', 'Despensa', [promo('2026-12-20', '2026-12-14', 1, 2, null), promo('14/12/2026', W[1], 1, 2, null)]),
  10: aldiProduct('Barra campesina', 'Panadería y bollería', [promo(W[0], W[1], 0.5, 0.62, '2x1 €')]),
  11: aldiProduct('Precio absurdo', 'Despensa', [promo(W[0], W[1], -3, 2, null), promo(W[0], W[1], 'x' as unknown as number, 2, null)]),
  12: aldiProduct('Script <b>raro</b>®', 'Despensa', [promo(W[0], W[1], 1, 1.5, null)], { productSlug: '../../evil' }),
};
const aldiHtml = (map: unknown = ALDI_MAP) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: { pageProps: { apiData: JSON.stringify([['OFFER_GET', { req: { region: 'pen' }, res: { algoliaDataMap: map, categories: [] } }]]) } },
}).replace(/</g, '\\u003c')}</script></html>`;

const aldi = D.parseAldiOffers(aldiHtml());
const byTitle = (t: string) => aldi.filter(o => o.title === t);
eq('ALDI: aguacates −31 %', byTitle('Aguacates').map(o => [o.priceCents, o.previousCents, o.discountPct, o.category, o.scope, o.promo]), [[169, 245, 31, 'fruta-verdura', 'Península', null]]);
const caps = byTitle('Capsulas de cafe con leche')[0];
check('ALDI 2.ª unidad: precio medio de las dos (no el de la segunda ni el «PVP medio calculado» por cápsula)', caps?.priceCents === 371 && caps.discountPct === 25 && caps.multiUnit && caps.promo === '2ª ud al -50%', caps);
eq('ALDI 2.ª unidad: categoría café y desayunos aunque ALDI la ponga en despensa', caps?.category, 'cafe-desayunos');
eq('ALDI: sin precio anterior ni promoción no es oferta', byTitle('Kiwi').length, 0);
eq('ALDI: bazar (sin categoría de alimentación) fuera', byTitle('Jersey').length, 0);
eq('ALDI: bebidas alcohólicas → otros', byTitle('Cerveza lager tostada')[0]?.category, 'otros');
eq('ALDI: una oferta por periodo publicado', byTitle('Lomo de cerdo').map(o => [o.validFrom, o.validUntil, o.discountPct]), [[W[0], W[1], 20], ['2026-12-21', '2026-12-27', 10]]);
eq('ALDI: producto retirado fuera', byTitle('Queso retirado').length, 0);
eq('ALDI: media publicada incoherente → descartada', byTitle('Champu incoherente').length, 0);
eq('ALDI: fechas invertidas o con otro formato → descartadas', byTitle('Fecha mala').length, 0);
const barra = byTitle('Barra campesina')[0];
check('ALDI 2x1: precio por unidad y aviso de varias unidades', barra?.priceCents === 50 && barra.multiUnit && barra.discountPct === 19, barra);
eq('ALDI: precios negativos o no numéricos descartados', byTitle('Precio absurdo').length, 0);
check('ALDI: enlace inseguro descartado', aldi.every(o => /^https:\/\/www\.aldi\.es\/producto\/[a-z0-9-]+\.html$/.test(o.url)));
throws('ALDI: página sin datos estructurados → error', () => D.parseAldiOffers('<html></html>'));
throws('ALDI: estructura distinta → error', () => D.parseAldiOffers(aldiHtml(null)));

// ---------- Lidl simulado ----------
const lp = (price: number, old: number | null, start: string, end: string, hl: string | null = null) => ({
  price: { price, oldPrice: old ?? undefined, startDate: start, endDate: end, packaging: { text: '1kg' } }, highlightText: hl ?? undefined,
});
const S1 = '2026-12-14T10:15:04.316Z', E1 = '2026-12-20T22:59:59Z'; // termina el domingo 20 a las 23:59 (hora peninsular)
const lidlGrid = (id: number, title: string, category: string, prices: Record<string, unknown>, regionsV2: Record<string, unknown>) => ({
  fullTitle: title, canonicalPath: `/p/${title.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}/p${id}`, category, regionsPrices: prices, regionsV2,
});
const R = (pid: string) => ({ 20: { regionName: 'Navarra', regionPriceId: pid }, 22: { regionName: 'Zaragoza', regionPriceId: '1' }, 30: { regionName: 'Vizcaya', regionPriceId: '1' } });
const LIDL = [
  lidlGrid(1, 'Mandarina malla 1 kg', 'F+V', { 1: { currentLidlPlusPrice: lp(1.39, 1.75, S1, '2026-12-21T22:59:59Z', '-20%') } }, R('1')),
  lidlGrid(2, 'Pina', 'F+V', { 1: { currentPrice: lp(0.89, 1.29, S1, E1) }, 2: { currentPrice: lp(0.99, 1.29, S1, E1) } }, R('2')),
  lidlGrid(3, 'Pechuga de pollo', 'Food', { 1: { currentPrice: lp(4.69, 5.96, S1, E1) } }, R('1')),
  lidlGrid(4, 'Taladro', 'Non Food', { 1: { currentPrice: lp(29.99, 39.99, S1, E1) } }, R('1')),        // bazar
  lidlGrid(5, 'Manzana Golden', 'Food', { 1: { currentPrice: lp(1.75, null, S1, E1) } }, R('1')),      // sin rebaja
  lidlGrid(6, 'Solo Zaragoza lejia', 'Food', { 1: { currentPrice: lp(0.85, 1.09, S1, E1) } }, { 22: { regionName: 'Zaragoza', regionPriceId: '1' } }),
];
const attr = (o: unknown) => JSON.stringify(o).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const lidlHtml = (items: unknown[] = LIDL) => `<html>${items.map(i => `<div data-grid-data="${attr(i)}"></div>`).join('')}<div data-grid-data="{roto"></div></html>`;
const items = D.parseLidlItems(lidlHtml());
eq('Lidl: bazar fuera; productos de alimentación leídos', items.map(i => i.title), ['Mandarina malla 1 kg', 'Pina', 'Pechuga de pollo', 'Manzana Golden', 'Solo Zaragoza lejia']);
const na = D.lidlOffersFor(items, 'ES-NA');
const nav = (t: string) => na.find(o => o.title === t);
check('Lidl Plus: condición y precio anterior', nav('Mandarina malla 1 kg')?.condition === 'lidl-plus' && nav('Mandarina malla 1 kg')?.discountPct === 20);
eq('Lidl: fin de oferta convertido a día peninsular', [nav('Mandarina malla 1 kg')?.validFrom, nav('Mandarina malla 1 kg')?.validUntil, nav('Pina')?.validUntil], ['2026-12-14', '2026-12-21', '2026-12-20']);
eq('Lidl: precio de la provincia (Navarra usa la tarifa 2)', nav('Pina')?.priceCents, 99);
eq('Lidl: sin rebaja no es oferta', nav('Manzana Golden'), undefined);
eq('Lidl: producto sin precio en Navarra no aparece en Navarra', nav('Solo Zaragoza lejia'), undefined);
eq('Lidl: ámbito Navarra, no referencia', [nav('Pina')?.scope, nav('Pina')?.reference], ['Navarra', false]);
const z = D.lidlOffersFor(items, 'ES-Z');
eq('Lidl Zaragoza: tarifa 1', z.find(o => o.title === 'Pina')?.priceCents, 89);
check('Lidl Zaragoza: lejía con precio de Zaragoza', z.some(o => o.title === 'Solo Zaragoza lejia' && !o.reference && o.category === 'limpieza-higiene'));
const bi = D.lidlOffersFor(items, 'ES-BI');
check('Lidl: «Vizcaya» de Lidl = Bizkaia', bi.some(o => o.title === 'Pina' && o.scope === 'Bizkaia' && !o.reference));
const ma = D.lidlOffersFor(items, 'ES-M');
check('Lidl: provincia sin precio → Navarra como referencia orientativa', ma.length > 0 && ma.every(o => o.reference && o.scope === 'Navarra'));
throws('Lidl: página sin productos → error', () => D.parseLidlItems('<html>cambio de diseño</html>'));

// ---------- categorías ----------
eq('categorías por nombre', ['Papel de cocina', 'Leche entera', 'Atún en aceite', 'Merluza empanada', 'Tomate cherry', 'Arroz redondo', 'Vino tinto', 'Tortilla de trigo', 'Frutos secos', 'Gambón austral', 'Tomate frito'].map(D.categoryByName),
  ['limpieza-higiene', 'cafe-desayunos', 'basicos', 'carne-pescado', 'fruta-verdura', 'basicos', 'otros', null, null, 'carne-pescado', 'basicos']);

// ---------- vigencia y selección ----------
const at = (iso: string) => Date.parse(iso);
const all = [...aldi, ...na];
const sunday = D.activeOffers(all, at('2026-12-20T22:30:00Z')); // domingo 20, 23:30 en Madrid
const monday = D.activeOffers(all, at('2026-12-20T23:00:00Z')); // lunes 21, 0:00 en Madrid
check('vigencia: el domingo 23:30 sigue vigente la oferta hasta el 20', sunday.some(o => o.title === 'Aguacates'));
check('vigencia: el lunes 0:00 ya no aparece (caducada)', !monday.some(o => o.title === 'Aguacates'));
check('vigencia: la oferta del 21 al 27 aparece el lunes', monday.some(o => o.title === 'Lomo de cerdo' && o.validFrom === '2026-12-21'));
check('vigencia: la oferta futura no aparece antes de empezar', !sunday.some(o => o.validFrom === '2026-12-21'));
check('vigencia: la de Lidl hasta el 21 sigue el lunes', monday.some(o => o.title === 'Mandarina malla 1 kg'));
eq('vigencia: duplicados exactos eliminados', D.activeOffers([aldi[0], aldi[0]], at('2026-12-18T12:00:00Z')).length, 1);

const week = D.activeOffers(all, at('2026-12-18T12:00:00Z'));
const hl = D.pickHighlights(week);
check('destacados: como mucho 6', hl.length <= 6 && hl.length >= 3, hl.length);
check('destacados: sin «otros» (bebidas, etc.)', hl.every(o => o.category !== 'otros'));
check('destacados: solo rebajas del 15 % o más', hl.every(o => (o.discountPct ?? 0) >= D.MIN_HIGHLIGHT_PCT));
check('destacados: como mucho 2 por categoría', Object.values(hl.reduce<Record<string, number>>((m, o) => ({ ...m, [o.category]: (m[o.category] ?? 0) + 1 }), {})).every(n => n <= 2));
eq('destacados: primero el de mayor interés', hl[0]?.title, 'Aguacates');
const many = Array.from({ length: 10 }, (_, i) => ({ ...week[0], id: `x${i}`, category: (['fruta-verdura', 'basicos', 'carne-pescado'] as const)[i % 3], discountPct: 40 }));
check('destacados: una sola cadena no ocupa más de 4 de 6', D.pickHighlights([...many, ...na.map(o => ({ ...o, discountPct: 16 }))]).filter(o => o.chain === 'aldi').length <= 4);
const wb = D.weekByCategory(week);
check('resumen por categoría: cuenta y mejor rebaja', wb.some(c => c.chain === 'aldi' && c.category === 'fruta-verdura' && c.count === 1 && c.bestPct === 31));

// ---------- endpoint /api/offers ----------
const cookie = () => {
  const iat = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ v: 1, iat, exp: iat + 86400 })).toString('base64url');
  return `__Host-ig_session=${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
};
let calls: { url: string; init: RequestInit }[] = [];
let aldiResp: (signal?: AbortSignal) => Promise<Response> = async () => new Response(aldiHtml(), { status: 200 });
let lidlResp: () => Promise<Response> = async () => new Response(lidlHtml(), { status: 200 });
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  calls.push({ url, init });
  if (url === D.ALDI_URL) return aldiResp(init.signal ?? undefined);
  if (url === D.LIDL_URL) return lidlResp();
  throw new Error(`red no permitida: ${url}`);
}) as typeof fetch;
const errors: string[] = [];
console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };

async function call(query: Record<string, string>, o: { method?: string; auth?: boolean } = {}) {
  const req = { method: o.method ?? 'GET', query, headers: o.auth === false ? {} : { cookie: cookie() } } as unknown as VercelRequest;
  let status = 0, body: any = null;
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; return res; }, status: (s: number) => { status = s; return res; },
    json: (b: unknown) => { body = b; return res; }, end: () => res } as unknown as VercelResponse;
  await H.default(req, res);
  return { status, body, headers };
}

const realNow = Date.now;
Date.now = () => at('2026-12-18T12:00:00Z');
H._resetOffersCache();
let r = await call({}, { auth: false });
eq('endpoint: sin sesión → 401', r.status, 401);
eq('endpoint: sin sesión no se descarga nada', calls.length, 0);
r = await call({ province: 'ES-XX' });
eq('endpoint: provincia desconocida → 400', [r.status, r.body?.code], [400, 'params']);
r = await call({ province: 'ES-NA' }, { method: 'POST' });
check('endpoint: solo GET', r.status === 405 || r.status === 403 || r.status === 415, r.status);
calls = [];
r = await call({ province: 'ES-NA' });
eq('endpoint: 200 y fuentes correctas', [r.status, r.body.sources.map((s: { chain: string; ok: boolean }) => [s.chain, s.ok])], [200, [['aldi', true], ['lidl', true]]]);
check('endpoint: ofertas de las dos cadenas', r.body.offers.some((o: { chain: string }) => o.chain === 'aldi') && r.body.offers.some((o: { chain: string }) => o.chain === 'lidl'));
eq('endpoint: no-store (respuesta de sesión)', r.headers['cache-control'], 'no-store');
check('endpoint: peticiones GET anónimas, sin cookies ni datos personales', calls.length === 2 && calls.every(c => c.init.method === 'GET' && c.init.credentials === 'omit'
  && !JSON.stringify(c.init.headers).toLowerCase().includes('cookie') && /^IslaGastos\//.test((c.init.headers as Record<string, string>)['User-Agent'])));
check('endpoint: la provincia no viaja a ALDI ni a Lidl', calls.every(c => !c.url.includes('ES-NA') && !c.url.includes('?')));
calls = [];
await call({ province: 'ES-Z' });
eq('endpoint: caché de 3 h (otra provincia sin volver a descargar)', calls.length, 0);
Date.now = () => at('2026-12-18T12:00:00Z') + H.FRESH_MS + 1;
aldiResp = async () => new Response('fallo', { status: 503 });
calls = [];
r = await call({ province: 'ES-NA' });
check('endpoint: ALDI falla → se usa lo último leído (menos de 24 h)', calls.length === 2 && r.body.sources[0].ok && r.body.offers.some((o: { chain: string }) => o.chain === 'aldi'));
check('endpoint: el registro solo contiene el tipo de error', errors.some(e => e === 'offers aldi: http-503'));
Date.now = () => at('2026-12-18T12:00:00Z') + H.STALE_MAX_MS + 1;
r = await call({ province: 'ES-NA' });
check('endpoint: pasadas 24 h sin poder leer ALDI → ALDI no disponible, Lidl sí', !r.body.sources[0].ok && r.body.sources[1].ok
  && r.body.offers.every((o: { chain: string }) => o.chain === 'lidl'));
Date.now = () => at('2026-12-21T09:00:00Z');
H._resetOffersCache();
aldiResp = async () => new Response(aldiHtml(), { status: 200 });
lidlResp = async () => { throw new Error('ECONNRESET'); };
r = await call({ province: 'ES-NA' });
check('endpoint: la caché nunca alarga la vigencia (el lunes no hay ofertas hasta el 20)', r.body.offers.every((o: { validUntil: string }) => o.validUntil >= '2026-12-21'));
check('endpoint: Lidl caído → no disponible, sin romper ALDI', !r.body.sources[1].ok && r.body.offers.length > 0);
H._resetOffersCache();
aldiResp = async () => new Response('<html>nuevo diseño</html>', { status: 200 });
r = await call({ province: 'ES-NA' });
check('endpoint: cambio de diseño de la web → cadena no disponible, sin ofertas inventadas', !r.body.sources[0].ok && r.body.offers.every((o: { chain: string }) => o.chain !== 'aldi'));
H._resetOffersCache();
aldiResp = signal => new Promise((_, rej) => signal?.addEventListener('abort', () => rej(new DOMException('abort', 'AbortError')))); // no responde nunca (como fetch, se corta al abortar)
const slow = call({ province: 'ES-NA' });
const t0 = realNow();
r = await slow;
check('endpoint: una web que no responde se corta a los 8 s', !r.body.sources[0].ok && realNow() - t0 < H.SOURCE_TIMEOUT_MS + 2_000, realNow() - t0);
H._resetOffersCache();
aldiResp = async () => new Response(aldiHtml(), { status: 200 });
r = await call({ province: 'ES-TF' });
check('endpoint: Canarias → sin ALDI (sus precios son de la Península)', r.body.offers.every((o: { chain: string }) => o.chain !== 'aldi'));
H._resetOffersCache();
let n = 0;
aldiResp = async () => { n++; await new Promise(res => setTimeout(res, 50)); return new Response(aldiHtml(), { status: 200 }); };
await Promise.all([call({ province: 'ES-NA' }), call({ province: 'ES-Z' }), call({ province: 'ES-NA' })]);
eq('endpoint: consultas simultáneas comparten una descarga', n, 1);
Date.now = realNow;

console.log(`offers-data: ${pass} OK, ${fail} FAIL`);
if (fail) process.exit(1);
