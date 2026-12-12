import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireSession } from './_lib/session.js';
import {
  FUELS, isFuelKey, isRadius, parseSource, InvalidSource, stationsNear, municipalityCenter,
  searchMunicipalities, validCoords, sourceFreshness, SERVER_MARGIN_KM, EMERGENCY_MAX_MS, type Dataset, type FuelKey,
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

const SOURCE_BASE = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes';
const SOURCE_TIMEOUT_MS = 8_000;
// El listado nacional real ocupa ~4,3 MB: el límite deja margen sin permitir respuestas desmesuradas.
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
// La fuente actualiza cada media hora.
const FRESH_MS = 10 * 60_000;
// Si la fuente falla se sirve la última copia válida, marcada como no actualizada, durante un máximo de 3 h
// desde su descarga (EMERGENCY_MAX_MS, el mismo límite que aplica la pantalla) y siempre que sus precios sigan vigentes.

interface CacheEntry { data: Dataset; fetchedAt: number }
const cache = new Map<FuelKey, CacheEntry>();
const inFlight = new Map<FuelKey, Promise<CacheEntry>>();

/** Solo para pruebas. */
export function __resetFuelCache() { cache.clear(); inFlight.clear(); }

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

async function download(fuel: FuelKey): Promise<CacheEntry> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`${SOURCE_BASE}/EstacionesTerrestres/FiltroProducto/${FUELS[fuel].id}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
  } catch (e) {
    // Sin cabeceras de respuesta dentro del plazo: conexión o servidor lentos (o bloqueados).
    throw new SourceUnavailable(errName(e) === 'TimeoutError' ? 'timeout-respuesta' : 'network', Date.now() - started);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new SourceUnavailable(`http-${res.status}`);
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
  const data = parseSource(body);
  const fresh = sourceFreshness(data.sourceDate, Date.now());
  if (fresh !== 'ok') throw new SourceOutdated(fresh);
  return { data, fetchedAt: Date.now() };
}

/** Copia vigente o recién descargada; si la descarga falla, la última válida y vigente con stale = true. */
async function getDataset(fuel: FuelKey): Promise<{ entry: CacheEntry; stale: boolean }> {
  const now = Date.now();
  const cached = cache.get(fuel);
  const cachedUsable = !!cached && sourceFreshness(cached.data.sourceDate, now) === 'ok';
  if (cached && !cachedUsable) cache.delete(fuel);
  if (cached && cachedUsable && now - cached.fetchedAt < FRESH_MS) return { entry: cached, stale: false };
  let p = inFlight.get(fuel);
  if (!p) {
    p = download(fuel).finally(() => inFlight.delete(fuel));
    inFlight.set(fuel, p);
  }
  try {
    const entry = await p;
    cache.set(fuel, entry);
    return { entry, stale: false };
  } catch (e) {
    // La copia de emergencia se vuelve a comprobar ahora: puede haber caducado mientras se esperaba.
    const later = Date.now();
    if (cached && cachedUsable && later - cached.fetchedAt <= EMERGENCY_MAX_MS && sourceFreshness(cached.data.sourceDate, later) === 'ok') {
      console.warn('[POST /api/fuel] fuente no disponible, se sirve copia anterior:', (e as { reason?: string }).reason ?? 'error');
      return { entry: cached, stale: true };
    }
    throw e;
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

  let data: Dataset, fetchedAt: number, stale: boolean;
  try {
    const r = await getDataset(fuel);
    ({ data, fetchedAt } = r.entry);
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

  const meta = { sourceDate: data.sourceDate, fetchedAt: new Date(fetchedAt).toISOString(), stale };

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
