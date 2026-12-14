import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireSession } from './_lib/session.js';
import { validCoords } from './_lib/fuel-data.js';
import {
  acceptGeocode, normalizeLocalityQuery, localityFromResult, dedupeLocalities, LOCALITY_PROVIDER_LIMIT, type LocalityHit,
  isStoreRadius, localityById, placeFromFeature, dedupe, GPS_MARGIN_KM, PROVIDER_LIMIT, type StorePlace,
} from './_lib/stores-data.js';

// R2.2 «Comprar mejor»: supermercados cercanos mediante Geoapify (datos de OpenStreetMap).
//
// Por qué hay intermediario: la clave de Geoapify no puede ir en el navegador. Este endpoint la guarda en el
// servidor (variable GEOAPIFY_API_KEY), exige sesión familiar y Origin propio (requireSession), limita las
// peticiones por IP y por instancia, acota tiempo y tamaño de la respuesta, valida cada resultado y guarda en
// memoria 24 h lo consultado (la documentación de Geoapify permite guardar resultados).
//
// Ubicación: siempre en el cuerpo (POST), nunca en la URL. Con GPS llegan coordenadas redondeadas a 2 decimales
// (~1 km); se envían así a Geoapify, que es un tercero. Este código no las registra: los registros solo
// contienen el tipo de error. La caché en memoria usa esas coordenadas redondeadas como clave y se pierde al
// reiniciarse la instancia. No hay base de datos.
//
// Dos operaciones (POST, mismo control de sesión y origen):
//  - op 'stores': supermercados alrededor de una localidad de la lista, del GPS o del centro de un municipio buscado
//    (el navegador envía ese centro redondeado a 2 decimales, por la misma vía que el GPS).
//  - op 'localities': sugerencias de municipios para lo escrito. El texto no se registra. Solo municipios
//    inequívocos (ver localityFromResult); el usuario elige uno, nunca se toma el primero automáticamente.
//
// Límites: el control de consultas y de créditos es por instancia y en memoria; NO es un límite global garantizado
// (se pierde al reiniciarse la instancia y se multiplica si hay varias). El límite externo real es el cupo diario del
// plan Free de Geoapify: al agotarlo responde 429 y aquí se deja de llamar durante una hora, sin reintentos.
// Consultas idénticas simultáneas comparten una sola llamada al proveedor (en la misma instancia).

const PROVIDER = 'https://api.geoapify.com';
export const PROVIDER_TIMEOUT_MS = 8_000;
export const MAX_PROVIDER_BYTES = 2 * 1024 * 1024; // 200 resultados reales ocupan ~0,4 MB
export const CACHE_MS = 24 * 60 * 60_000;
const MAX_CACHE_ENTRIES = 300;
// Límite por IP (ventana deslizante) y presupuesto de créditos del proveedor por instancia.
export const RATE_WINDOW_MS = 10 * 60_000;
export const RATE_MAX = 30;
export const CREDIT_BUDGET_HOUR = 300;
export const CREDIT_BUDGET_DAY = 1000;
/** Pausa tras un 429 de Geoapify (cupo del plan agotado o exceso de ritmo). */
export const PROVIDER_PAUSE_MS = 60 * 60_000;
/** Créditos: geocodificación y autocompletado, 1; lugares, 1 por cada 20 resultados (mínimo 1). */
export const placesCredits = (n: number) => Math.max(1, Math.ceil(n / 20));
const MAX_PLACES_CREDITS = placesCredits(PROVIDER_LIMIT);

class ProviderError extends Error {
  constructor(public reason: string, public status: 502 | 503 = 503) { super('Proveedor no disponible'); this.name = 'ProviderError'; }
}

interface Result { center: { lat: number; lon: number }; places: StorePlace[]; others: number; truncated: boolean }
const cache = new Map<string, { at: number; value: Result }>();
const localityCache = new Map<string, { at: number; value: LocalityHit[] }>();
const centers = new Map<string, { lat: number; lon: number }>();
const hits = new Map<string, number[]>();
let ledger: { at: number; credits: number }[] = [];
let pausedUntil = 0;
const inflight = new Map<string, Promise<unknown>>();

/** Solo para pruebas. */
export function __resetStores() { cache.clear(); localityCache.clear(); centers.clear(); hits.clear(); ledger = []; pausedUntil = 0; inflight.clear(); }
/** Solo para pruebas: créditos anotados en la última hora y en el último día. */
export function __creditsSpent(now = Date.now()) {
  const sum = (ms: number) => ledger.filter(e => now - e.at < ms).reduce((t, e) => t + e.credits, 0);
  return { hour: sum(3_600_000), day: sum(86_400_000) };
}

/** Una sola llamada en curso por clave: quien llega mientras tanto espera el mismo resultado (o el mismo error). */
function shared<T>(key: string, run: () => Promise<T>): { promise: Promise<T> } {
  const current = inflight.get(key) as Promise<T> | undefined;
  if (current) return { promise: current };
  const promise = run().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return { promise };
}

function clientIp(req: VercelRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || (req.headers['x-real-ip'] as string) || 'unknown';
}

function rateLimited(ip: string, now: number): boolean {
  const list = (hits.get(ip) ?? []).filter(t => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear(); // cota de memoria
  return false;
}

/** Lee el cuerpo contando bytes y corta al superar el límite (no depende de Content-Length). */
async function readLimited(res: Response, limit: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > limit) { await res.body?.cancel().catch(() => {}); throw new ProviderError('demasiado-grande', 502); }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let received = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) { await reader.cancel().catch(() => {}); throw new ProviderError('demasiado-grande', 502); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/**
 * Llamada al proveedor con presupuesto de créditos: se reserva el máximo posible antes de llamar y, si responde bien,
 * se ajusta al coste real. Un fallo conserva la reserva (criterio prudente). Sin reintentos automáticos.
 */
async function provider(path: string, params: Record<string, string>, key: string, maxCredits = 1, costOf: (body: unknown) => number = () => 1): Promise<unknown> {
  const now = Date.now();
  if (now < pausedUntil) throw new ProviderError('cupo-proveedor-pausa');
  ledger = ledger.filter(e => now - e.at < 86_400_000);
  const spent = __creditsSpent(now);
  if (spent.hour + maxCredits > CREDIT_BUDGET_HOUR || spent.day + maxCredits > CREDIT_BUDGET_DAY) throw new ProviderError('presupuesto-instancia');
  const entry = { at: now, credits: maxCredits };
  ledger.push(entry);
  const url = new URL(PROVIDER + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('apiKey', key); // la URL con la clave nunca se registra
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (e) {
    throw new ProviderError((e as { name?: string })?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    if (res.status === 429) { pausedUntil = Date.now() + PROVIDER_PAUSE_MS; throw new ProviderError('cupo-proveedor'); }
    throw new ProviderError(`http-${res.status}`, res.status === 401 || res.status === 403 ? 503 : 502);
  }
  let text: string;
  try { text = await readLimited(res, MAX_PROVIDER_BYTES); }
  catch (e) { if (e instanceof ProviderError) throw e; throw new ProviderError('lectura'); }
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new ProviderError('json', 502); }
  entry.credits = Math.min(maxCredits, Math.max(1, costOf(body)));
  return body;
}

async function localityCenter(id: string, key: string): Promise<{ lat: number; lon: number }> {
  const loc = localityById(id)!;
  if (loc.center) return loc.center;
  const known = centers.get(id);
  if (known) return known;
  return shared(`center:${id}`, () => geocodeLocality(id, key)).promise;
}

async function geocodeLocality(id: string, key: string): Promise<{ lat: number; lon: number }> {
  const loc = localityById(id)!;
  // Solo municipios (type=city) y como mucho 5 candidatos; se acepta únicamente el que coincide con la localidad
  // pedida (nombre, comunidad, provincia, confianza). Nunca se sustituye por otra; si no hay coincidencia, error y sin caché.
  const body = await provider('/v1/geocode/search', { text: loc.query, type: 'city', lang: 'es', limit: '5', filter: 'countrycode:es', format: 'json' }, key);
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new ProviderError('geocodificacion', 502);
  const hit = results.slice(0, 5).map(r => acceptGeocode(r, loc)).find(c => c !== null) ?? null;
  if (!hit) throw new ProviderError('geocodificacion-no-coincide', 502);
  centers.set(id, hit);
  return hit;
}

async function searchPlaces(center: { lat: number; lon: number }, radiusKm: number, key: string): Promise<Omit<Result, 'center'>> {
  const body = await provider('/v2/places', {
    categories: 'commercial.supermarket',
    filter: `circle:${center.lon},${center.lat},${Math.round(radiusKm * 1000)}`,
    bias: `proximity:${center.lon},${center.lat}`,
    limit: String(PROVIDER_LIMIT), lang: 'es',
  }, key, MAX_PLACES_CREDITS, b => placesCredits(Array.isArray((b as { features?: unknown })?.features) ? (b as { features: unknown[] }).features.length : 0));
  const features = (body as { features?: unknown })?.features;
  if (!Array.isArray(features)) throw new ProviderError('formato', 502);
  // La fecha de la búsqueda decide los cierres por end_date (nunca el índice que .map pasa como segundo argumento).
  const now = Date.now();
  const parsed = features.slice(0, PROVIDER_LIMIT).map(f => placeFromFeature(f, now));
  const places = dedupe(parsed.filter((p): p is StorePlace => p !== null));
  return { places, others: parsed.filter(p => p === null).length, truncated: features.length >= PROVIDER_LIMIT };
}

/** Sugerencias de municipios para lo escrito (autocompletado de Geoapify, solo municipios de España). */
async function searchLocalities(query: string, key: string): Promise<LocalityHit[]> {
  const body = await provider('/v1/geocode/autocomplete', {
    text: query, type: 'city', lang: 'es', limit: String(LOCALITY_PROVIDER_LIMIT), filter: 'countrycode:es', format: 'json',
  }, key);
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new ProviderError('formato', 502);
  return dedupeLocalities(results.slice(0, LOCALITY_PROVIDER_LIMIT).map(r => localityFromResult(r, query)).filter((h): h is LocalityHit => h !== null));
}

async function handleLocalities(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
  const query = normalizeLocalityQuery(body.q);
  if (!query) return res.status(400).json({ error: 'Escribe entre 3 y 60 letras', code: 'query' });
  const key = process.env.GEOAPIFY_API_KEY?.trim();
  if (!key) {
    console.error('[POST /api/stores] GEOAPIFY_API_KEY ausente');
    return res.status(503).json({ error: 'Búsqueda de supermercados no configurada', code: 'not-configured' });
  }
  const now = Date.now();
  const cacheKey = query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const cached = localityCache.get(cacheKey);
  let results: LocalityHit[];
  if (cached && now - cached.at < CACHE_MS) {
    results = cached.value;
  } else {
    const flightKey = `q:${cacheKey}`;
    if (!inflight.has(flightKey) && rateLimited(clientIp(req), now)) return res.status(429).json({ error: 'Demasiadas consultas. Espera unos minutos.', code: 'rate-limited' });
    try {
      results = await shared(flightKey, async () => {
        const found = await searchLocalities(query, key);
        if (localityCache.size >= MAX_CACHE_ENTRIES) localityCache.delete(localityCache.keys().next().value as string);
        localityCache.set(cacheKey, { at: Date.now(), value: found });
        return found;
      }).promise;
    } catch (e) {
      // Sin el texto buscado: solo el tipo de error.
      console.error('[POST /api/stores localities]', (e as { name?: string })?.name, e instanceof ProviderError ? e.reason : 'error');
      const status = e instanceof ProviderError ? e.status : 503;
      return res.status(status).json({ error: 'El servicio de localidades no responde', code: 'provider-unavailable' });
    }
  }
  return res.status(200).json({ query, source: 'OpenStreetMap (Geoapify)', results });
}

/** Coordenada como texto con como mucho 2 decimales (el navegador ya la redondea). */
function parseRoundedCoord(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^-?\d{1,3}(\.\d{1,2})?$/.test(raw)) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // POST: requireSession exige además Origin de la propia aplicación y cuerpo JSON.
  if (!requireSession(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido', code: 'method' });

  const b = req.body as unknown;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: 'Petición no válida', code: 'params' });
  const body = b as Record<string, unknown>;
  if (body.op === 'localities') return handleLocalities(req, res, body);
  if (body.op !== 'stores') return res.status(400).json({ error: 'Operación no válida', code: 'params' });
  if (!isStoreRadius(body.radius)) return res.status(400).json({ error: 'Radio no válido', code: 'params' });
  const radius = body.radius;

  let localityId: string | null = null;
  let gps: { lat: number; lon: number } | null = null;
  if (body.locality !== undefined) {
    if (!localityById(body.locality)) return res.status(400).json({ error: 'Localidad no válida', code: 'params' });
    localityId = body.locality as string;
  } else {
    const lat = parseRoundedCoord(body.lat), lon = parseRoundedCoord(body.lon);
    if (lat === null || lon === null || !validCoords(lat, lon)) return res.status(400).json({ error: 'Ubicación fuera de España o no válida', code: 'location' });
    gps = { lat, lon };
  }

  const now = Date.now();

  const key = process.env.GEOAPIFY_API_KEY?.trim();
  if (!key) {
    console.error('[POST /api/stores] GEOAPIFY_API_KEY ausente');
    return res.status(503).json({ error: 'Búsqueda de supermercados no configurada', code: 'not-configured' });
  }

  const cacheKey = localityId ? `loc:${localityId}:${radius}` : `gps:${gps!.lat.toFixed(2)},${gps!.lon.toFixed(2)}:${radius}`;
  const cached = cache.get(cacheKey);
  let value: Result;
  if (cached && now - cached.at < CACHE_MS) {
    value = cached.value;
  } else {
    // Solo cuentan las consultas que llegan al proveedor: repetir una zona ya consultada, o unirse a una consulta
    // idéntica en curso, no gasta créditos ni cupo de la IP.
    const running = inflight.has(cacheKey);
    if (!running && rateLimited(clientIp(req), now)) return res.status(429).json({ error: 'Demasiadas consultas. Espera unos minutos.', code: 'rate-limited' });
    try {
      value = await shared(cacheKey, async () => {
        const center = localityId ? await localityCenter(localityId, key) : gps!;
        const found = await searchPlaces(center, radius + (gps ? GPS_MARGIN_KM : 0), key);
        const v: Result = { center, ...found };
        if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
        cache.set(cacheKey, { at: Date.now(), value: v });
        return v;
      }).promise;
    } catch (e) {
      const reason = e instanceof ProviderError ? e.reason : 'error';
      console.error('[POST /api/stores]', (e as { name?: string })?.name, reason);
      const status = e instanceof ProviderError ? e.status : 503;
      return res.status(status).json({ error: 'El servicio de supermercados no responde', code: 'provider-unavailable' });
    }
  }

  return res.status(200).json({
    radiusKm: radius,
    center: value.center,
    // Con GPS el navegador recalcula la distancia exacta con su posición; aquí se incluye el margen.
    marginKm: gps ? GPS_MARGIN_KM : 0,
    truncated: value.truncated,
    others: value.others,
    source: 'OpenStreetMap (Geoapify)',
    stores: value.places,
  });
}
