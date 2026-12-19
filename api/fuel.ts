import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireSession } from './_lib/session.js';
import {
  FUELS, isFuelKey, isRadius, parseSource, InvalidSource, stationsNear, municipalityCenter,
  searchMunicipalities, validCoords, sourceFreshness, historicalDay, maxAgeMs, SERVER_MARGIN_KM, EMERGENCY_MAX_MS,
  type Dataset, type FuelKey,
} from './_lib/fuel-data.js';

// R1 «Ahorrar»: lectura de precios oficiales de carburantes desde la fuente del Ministerio.
//
// Por qué hay intermediario (medido el 12/12/2026): la fuente permite CORS, pero el listado nacional de un
// producto pesa ~4,3 MB sin comprimir y tarda ~3,5 s; por provincia no se cubren las estaciones de provincias
// colindantes ni se puede ubicar una posición GPS. Aquí se descarga una vez por producto, se guarda en memoria
// unos minutos y el móvil recibe solo las estaciones de su zona.
//
// Ubicación: todas las consultas son POST con cuerpo JSON, para que ni las coordenadas (redondeadas a 2 decimales,
// ~1 km), ni el municipio, ni el texto buscado aparezcan en la URL. Este código no guarda ni registra ninguno de
// esos datos: los registros solo contienen el tipo de error.
//
// Vigencia: nunca se devuelven precios publicados hace más de 24 h, ni con fecha futura o no válida,
// tampoco desde la caché ni como copia de emergencia.
//
// Histórico de emergencia (desde el 17/12/2026 el listado actual llega «OK» pero vacío y, desde Vercel, a veces
// ni responde): si el listado actual falla por disponibilidad (vacío, sin respuesta, error de red o HTTP) y no hay
// copia actual de emergencia válida, se usa el histórico oficial del día anterior (EstacionesTerrestresHist), con
// las mismas validaciones y como mucho 48 h desde su fecha. La respuesta va marcada con historical = true.
// Tiempos (vercel.json fija maxDuration = 30 s para esta función):
//  - listado actual: hasta LIVE_TIMEOUT_MS (8 s);
//  - si a los HEDGE_MS (2,5 s) el actual aún no ha respondido, el histórico empieza a descargarse en paralelo
//    (hasta HIST_TIMEOUT_MS, 15 s): el peor caso termina hacia los 17,5 s, dentro del límite;
//  - si el actual llega bien, se usa él aunque el histórico ya esté descargado (prioridad de los datos actuales).
// El listado actual se vuelve a consultar cada FRESH_MS: en cuanto publica, se vuelve a él. El histórico se guarda
// aparte (histCache) y se revalida en cada uso con su fecha: ni la caché ni otra descarga lo hacen durar más de 48 h.

const SOURCE_BASE = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes';
const LIVE_TIMEOUT_MS = 8_000;
const HIST_TIMEOUT_MS = 15_000;
const HEDGE_MS = 2_500;
// El listado nacional real ocupa ~4,3 MB: el límite deja margen sin permitir respuestas desmesuradas.
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
// La fuente actualiza cada media hora.
const FRESH_MS = 10 * 60_000;
// Si la fuente falla se sirve la última copia válida, marcada como no actualizada, durante un máximo de 3 h
// desde su descarga (EMERGENCY_MAX_MS, el mismo límite que aplica la pantalla) y siempre que sus precios sigan vigentes.

interface CacheEntry { data: Dataset; fetchedAt: number; historical: boolean; day?: string }
const cache = new Map<FuelKey, CacheEntry>();      // solo listado actual
const histCache = new Map<FuelKey, CacheEntry>();  // solo histórico
// Último fallo de disponibilidad del listado actual: durante FRESH_MS se sirve el histórico vigente sin volver a
// esperar al actual (evita que cada consulta espere 8 s); pasado ese plazo se reintenta el actual.
const liveFailedAt = new Map<FuelKey, number>();
const inFlight = new Map<FuelKey, Promise<CacheEntry>>();
const inFlightHist = new Map<string, Promise<CacheEntry>>();

/** Solo para pruebas. */
export function __resetFuelCache() { cache.clear(); histCache.clear(); liveFailedAt.clear(); inFlight.clear(); inFlightHist.clear(); }

/** ¿Siguen vigentes los precios de esta copia (24 h; 48 h si es histórica)? */
const usable = (e: CacheEntry, now: number) => sourceFreshness(e.data.sourceDate, now, maxAgeMs(e.historical)) === 'ok';

class SourceUnavailable extends Error {
  // elapsedMs: tiempo desde el inicio de la descarga, solo para diagnóstico en los registros.
  constructor(public reason: string, public elapsedMs?: number) { super('Fuente no disponible'); this.name = 'SourceUnavailable'; }
}
class SourceOutdated extends Error {
  constructor(public reason: string) { super('Precios no vigentes'); this.name = 'SourceOutdated'; }
}

const errName = (e: unknown) => (e as { name?: string })?.name;

/** Lee el cuerpo contando bytes: al superar el límite cancela la lectura (no depende de Content-Length). */
async function readLimited(res: Response, limit: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let received = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel().catch(() => {});
        throw new InvalidSource('demasiado-grande');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** Descarga y valida una respuesta de la fuente (mismas comprobaciones para el listado actual y el histórico). */
async function fetchSource(url: string, historical: boolean, timeoutMs: number): Promise<CacheEntry> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // Sin cabeceras de respuesta dentro del plazo: conexión o servidor lentos (o bloqueados).
    throw new SourceUnavailable(errName(e) === 'TimeoutError' ? 'timeout-respuesta' : 'network', Date.now() - started);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new SourceUnavailable(`http-${res.status}`, Date.now() - started);
  }
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_SOURCE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new InvalidSource('demasiado-grande');
  }
  let text: string;
  try {
    text = await readLimited(res, MAX_SOURCE_BYTES);
  } catch (e) {
    if (e instanceof InvalidSource) throw e;
    // La respuesta empezó a llegar, pero la descarga del cuerpo no terminó dentro del plazo.
    throw new SourceUnavailable(errName(e) === 'TimeoutError' ? 'timeout-lectura' : 'lectura', Date.now() - started);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new InvalidSource('json'); }
  let data: Dataset;
  try { data = parseSource(body); } catch (e) {
    // Listado vacío: la fuente no está sirviendo precios (no son datos incorrectos).
    if (e instanceof InvalidSource && e.reason === 'lista-vacia') throw new SourceUnavailable(historical ? 'historico-vacio' : 'lista-vacia');
    throw e;
  }
  const fresh = sourceFreshness(data.sourceDate, Date.now(), maxAgeMs(historical));
  if (fresh !== 'ok') throw new SourceOutdated(historical ? `historico-${fresh}` : fresh);
  return { data, fetchedAt: Date.now(), historical };
}

const download = (fuel: FuelKey) => fetchSource(`${SOURCE_BASE}/EstacionesTerrestres/FiltroProducto/${FUELS[fuel].id}`, false, LIVE_TIMEOUT_MS);

/** Histórico oficial del día anterior (una descarga a la vez por producto y día). */
function downloadHistorical(fuel: FuelKey, day: string): Promise<CacheEntry> {
  const key = `${fuel}:${day}`;
  let p = inFlightHist.get(key);
  if (!p) {
    p = fetchSource(`${SOURCE_BASE}/EstacionesTerrestresHist/FiltroProducto/${day}/${FUELS[fuel].id}`, true, HIST_TIMEOUT_MS).finally(() => inFlightHist.delete(key));
    inFlightHist.set(key, p);
  }
  return p;
}

const reasonOf = (e: unknown) => {
  const x = e as { reason?: string; elapsedMs?: number };
  return `${errName(e) ?? 'Error'} ${x.reason ?? ''}${x.elapsedMs !== undefined ? ` ${x.elapsedMs} ms` : ''}`.trim();
};

/**
 * Histórico oficial vigente: el de memoria si sigue dentro de 48 h; si no, el del día anterior (una descarga
 * compartida). Si esa descarga falla pero el de memoria sigue vigente, se usa ese.
 */
async function getHistorical(fuel: FuelKey): Promise<CacheEntry> {
  const now = Date.now();
  const day = historicalDay(now);
  const held = histCache.get(fuel);
  if (held && !usable(held, now)) histCache.delete(fuel);
  if (held && held.day === day && usable(held, now)) return held;
  try {
    const entry = { ...(await downloadHistorical(fuel, day)), day };
    histCache.set(fuel, entry);
    return entry;
  } catch (e) {
    const cur = histCache.get(fuel);
    if (cur && usable(cur, Date.now())) return cur;
    throw e;
  }
}

/**
 * Listado actual vigente o recién descargado. Si falla: copia actual de emergencia (≤ 3 h) o, si el fallo es de
 * disponibilidad, el histórico oficial (≤ 48 h). Datos no válidos (InvalidSource) o precios caducados de la fuente
 * actual no activan el histórico.
 */
async function getDataset(fuel: FuelKey): Promise<{ entry: CacheEntry; stale: boolean }> {
  const now = Date.now();
  const cached = cache.get(fuel);
  const cachedUsable = !!cached && usable(cached, now);
  if (cached && !cachedUsable) cache.delete(fuel);
  if (cached && cachedUsable && now - cached.fetchedAt < FRESH_MS) return { entry: cached, stale: false };
  const failedAt = liveFailedAt.get(fuel);
  const held = histCache.get(fuel);
  if (failedAt !== undefined && now - failedAt < FRESH_MS && held && usable(held, now)) return { entry: held, stale: false };
  let p = inFlight.get(fuel);
  if (!p) {
    p = download(fuel).finally(() => inFlight.delete(fuel));
    inFlight.set(fuel, p);
  }
  // Si el actual tarda, el histórico se va descargando a la vez (la descarga es compartida por producto y día).
  let hist: Promise<CacheEntry> | null = null;
  const startHist = () => {
    if (!hist) { hist = getHistorical(fuel); hist.catch(() => {}); }
    return hist;
  };
  const hedge = setTimeout(startHist, HEDGE_MS);
  try {
    const entry = await p;
    cache.set(fuel, entry);
    liveFailedAt.delete(fuel);
    return { entry, stale: false };
  } catch (e) {
    clearTimeout(hedge);
    const later = Date.now();
    if (e instanceof SourceUnavailable) liveFailedAt.set(fuel, later);
    // La copia de emergencia se vuelve a comprobar ahora: puede haber caducado mientras se esperaba.
    if (cached && later - cached.fetchedAt <= EMERGENCY_MAX_MS && usable(cached, later)) {
      console.warn('[POST /api/fuel] fuente no disponible, se sirve copia anterior:', reasonOf(e));
      return { entry: cached, stale: true };
    }
    if (!(e instanceof SourceUnavailable)) throw e;
    try {
      const entry = await startHist();
      console.warn(`[POST /api/fuel] listado actual no disponible (${reasonOf(e)}): se sirve el histórico oficial del ${entry.data.sourceDate.slice(0, 10)}`);
      return { entry, stale: false };
    } catch (he) {
      console.error(`[POST /api/fuel] sin datos oficiales: actual ${reasonOf(e)}; histórico ${reasonOf(he)}`);
      throw he;
    }
  } finally {
    clearTimeout(hedge);
  }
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

  let body: Record<string, unknown>;
  try {
    const b = req.body as unknown;
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('cuerpo');
    body = b as Record<string, unknown>;
  } catch {
    return res.status(400).json({ error: 'Petición no válida', code: 'params' });
  }

  const op = body.op;
  const fuel = body.fuel;
  if (!isFuelKey(fuel)) return res.status(400).json({ error: 'Combustible no válido', code: 'params' });

  let center: { lat: number; lon: number } | null = null;
  let radius = 0;
  let municipio = '';
  let q = '';
  if (op === 'stations') {
    radius = typeof body.radius === 'number' ? body.radius : NaN;
    if (!isRadius(radius)) return res.status(400).json({ error: 'Radio no válido', code: 'params' });
    if (body.municipio !== undefined) {
      if (typeof body.municipio !== 'string' || !/^\d{1,6}$/.test(body.municipio)) {
        return res.status(400).json({ error: 'Municipio no válido', code: 'params' });
      }
      municipio = body.municipio;
    } else {
      const lat = parseRoundedCoord(body.lat);
      const lon = parseRoundedCoord(body.lon);
      if (lat === null || lon === null || !validCoords(lat, lon)) {
        return res.status(400).json({ error: 'Ubicación fuera de España o no válida', code: 'location' });
      }
      center = { lat, lon };
    }
  } else if (op === 'municipios') {
    q = typeof body.q === 'string' ? body.q.trim() : '';
    if (q.length < 2 || q.length > 60) return res.status(400).json({ error: 'Búsqueda no válida', code: 'params' });
  } else {
    return res.status(400).json({ error: 'Operación no válida', code: 'params' });
  }

  let data: Dataset, fetchedAt: number, stale: boolean, historical: boolean;
  try {
    const r = await getDataset(fuel);
    ({ data, fetchedAt, historical } = r.entry);
    stale = r.stale;
  } catch (e) {
    const reason = (e as { reason?: string }).reason ?? 'error';
    const ms = (e as { elapsedMs?: number }).elapsedMs;
    console.error('[POST /api/fuel]', errName(e), reason, ...(typeof ms === 'number' ? [`${ms} ms`] : []));
    if (e instanceof SourceOutdated) {
      return res.status(503).json({ error: 'La fuente oficial no ofrece precios vigentes', code: 'source-outdated' });
    }
    if (e instanceof InvalidSource) return res.status(502).json({ error: 'La fuente oficial ha enviado datos no válidos', code: 'source-invalid' });
    return res.status(503).json({ error: 'La fuente oficial de precios no responde', code: 'source-unavailable' });
  }

  const meta = { sourceDate: data.sourceDate, fetchedAt: new Date(fetchedAt).toISOString(), stale, historical };

  if (op === 'municipios') {
    return res.status(200).json({ ...meta, municipios: searchMunicipalities(data.stations, q) });
  }

  let label: { municipality: string; province: string } | null = null;
  if (municipio) {
    const c = municipalityCenter(data.stations, municipio);
    if (!c) return res.status(404).json({ error: 'No hay gasolineras con precio en ese municipio', code: 'no-center' });
    center = { lat: c.lat, lon: c.lon };
    label = { municipality: c.municipality, province: c.province };
  }
  const near = stationsNear(data.stations, center!.lat, center!.lon, radius, municipio ? 0 : SERVER_MARGIN_KM);
  return res.status(200).json({
    ...meta,
    fuel,
    radiusKm: radius,
    center: { ...center!, ...(label ?? {}) },
    truncated: near.truncated,
    stations: near.stations.map(s => ({
      id: s.id, name: s.name, address: s.address, locality: s.locality, municipality: s.municipality,
      province: s.province, schedule: s.schedule, lat: s.lat, lon: s.lon, priceMilli: s.priceMilli,
    })),
  });
}
