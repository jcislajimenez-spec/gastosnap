// Precios de carburantes (R1 «Ahorrar»): lectura y validación de la fuente oficial del Ministerio.
// Funciones puras, sin dependencias: las usa api/fuel.ts y se prueban con datos ficticios.
//
// Contrato verificado el 12/12/2026 en
//   https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/FiltroProducto/{IDProducto}
// { Fecha: "12/12/2026 19:00:41", ListaEESSPrecio: [...], Nota: "...", ResultadoConsulta: "OK" }
// Cada estación trae cadenas: "PrecioProducto": "1,599", "Latitud": "39,211417", "Longitud (WGS84)": "-1,539167",
// "IDEESS", "Rótulo", "Dirección", "Localidad", "Municipio", "IDMunicipio", "Provincia", "IDProvincia",
// "Horario", "Tipo Venta" (P = venta al público, R = restringida a socios).
// Nada se completa ni se inventa: lo que no cumple el formato se descarta.

/** Productos ofrecidos en R1 y su IDProducto oficial (Listados/ProductosPetroliferos). */
export const FUELS = {
  goa: { id: '4', label: 'Gasóleo A' },
  g95e5: { id: '1', label: 'Gasolina 95 E5' },
} as const;
export type FuelKey = keyof typeof FUELS;

export const isFuelKey = (v: unknown): v is FuelKey => v === 'goa' || v === 'g95e5';

export const RADII_KM = [5, 10, 20, 30] as const;
export const isRadius = (v: number) => (RADII_KM as readonly number[]).includes(v);

/** Estación normalizada. El precio va en milésimas de euro por litro (entero): sin coma flotante. */
export interface Station {
  id: string;
  name: string;
  address: string;
  locality: string;
  municipality: string;
  municipalityId: string;
  province: string;
  schedule: string;
  lat: number;
  lon: number;
  priceMilli: number;
}

export interface Dataset {
  /** Fecha publicada por la fuente, tal cual (hora peninsular): "12/12/2026 19:00:41". */
  sourceDate: string;
  stations: Station[];
  /** Estaciones descartadas por datos inválidos o contradictorios (solo para diagnóstico, sin contenido). */
  discarded: number;
}

// Límites de plausibilidad. Fuera de ellos el dato se descarta, no se corrige.
export const MIN_PRICE_MILLI = 300;   // 0,300 €/l
export const MAX_PRICE_MILLI = 5000;  // 5,000 €/l
// Caja que contiene la Península, Baleares, Canarias, Ceuta y Melilla.
const LAT_MIN = 27.4, LAT_MAX = 44.0, LON_MIN = -18.5, LON_MAX = 4.6;
const MAX_TEXT = 120;
const MAX_STATIONS = 20_000;

export class InvalidSource extends Error {
  constructor(public reason: string) { super('Fuente de precios no válida'); this.name = 'InvalidSource'; }
}

/** "1,599" → 1599. Exactamente unidades, coma y 1-3 decimales; cualquier otra forma → null. */
export function parsePriceMilli(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,2}),(\d{1,3})$/.exec(raw.trim());
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number(m[2].padEnd(3, '0'));
  return milli >= MIN_PRICE_MILLI && milli <= MAX_PRICE_MILLI ? milli : null;
}

/** "-1,539167" → -1.539167. Solo coma decimal, como publica la fuente. */
export function parseCoord(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(-?\d{1,3}),(\d{1,8})$/.exec(raw.trim());
  if (!m) return null;
  const v = Number(`${m[1]}.${m[2]}`);
  return Number.isFinite(v) ? v : null;
}

export function validCoords(lat: number, lon: number): boolean {
  return lat >= LAT_MIN && lat <= LAT_MAX && lon >= LON_MIN && lon <= LON_MAX;
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

// Formato oficial "dd/MM/yyyy H:mm:ss": la hora se publica SIN cero a la izquierda antes de las 10
// (observado el 13/12/2026: "13/12/2026 8:13:28"). Día, mes, minutos y segundos llevan siempre 2 cifras.
const SOURCE_DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/;

/**
 * Fecha publicada válida (día de calendario y hora reales) o null.
 * Se devuelve en forma canónica con la hora a 2 cifras ("13/12/2026 08:13:28"): mismo instante, un solo formato.
 */
export function parseSourceDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = SOURCE_DATE_RE.exec(raw.trim());
  if (!m) return null;
  const [d, mo, y, h, mi, s] = m.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59 || s > 59) return null;
  return `${m[1]}/${m[2]}/${m[3]} ${String(h).padStart(2, '0')}:${m[5]}:${m[6]}`;
}

// ---------- vigencia de los precios publicados ----------
//
// La fuente publica la fecha en hora peninsular (Europe/Madrid) y actualiza cada media hora.
// Criterio: solo se recomienda con precios publicados hace como mucho 24 h. Una fecha futura solo se admite
// dentro de 10 min (desfase entre relojes de la fuente y del servidor o del móvil). Fuera de eso: no se recomienda.
// La conversión usa siempre la zona Europe/Madrid (Intl), nunca la zona del servidor ni del móvil:
// - Hora inexistente (cambio a horario de verano, p. ej. 29/03/2026 02:30): no existió → fecha no válida.
// - Hora repetida (cambio a horario de invierno, p. ej. 25/10/2026 02:30, que ocurre dos veces): se toma el
//   instante MÁS ANTIGUO de los dos posibles, para que la vigencia de 24 h nunca se prolongue.
export const MAX_SOURCE_AGE_MS = 24 * 60 * 60_000;
// Emergencia (incidencia del 17/12/2026: el listado actual llega con ResultadoConsulta OK y ListaEESSPrecio vacía).
// Solo entonces se usa el histórico oficial del día anterior, que la fuente fecha a las 0:00 de ese día: se admite
// hasta 48 h desde esa fecha, en hora peninsular. La caché y las nuevas descargas no amplían ese plazo.
export const MAX_HISTORICAL_AGE_MS = 48 * 60 * 60_000;
export const FUTURE_TOLERANCE_MS = 10 * 60_000;

const MADRID_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** Hora de pared de Madrid en un instante, expresada como si fuera UTC (para comparar campo a campo). */
function madridWallMs(instant: number): number {
  const p = Object.fromEntries(MADRID_FMT.formatToParts(new Date(instant)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
}

/** Desfases que ha tenido la hora peninsular: CET (+1 h) y CEST (+2 h). */
const MADRID_OFFSETS_MS = [2 * 3_600_000, 1 * 3_600_000];

/**
 * "12/12/2026 19:00:41" (hora peninsular) → instante UTC en ms.
 * Se prueban los dos desfases posibles y se aceptan solo los que, devueltos a Madrid, dan exactamente la misma hora.
 * Ninguno → hora inexistente (null). Dos → hora repetida: el más antiguo (el que se ordena primero).
 */
export function sourceInstantMs(sourceDate: string): number | null {
  const s = parseSourceDate(sourceDate);
  if (!s) return null;
  const [d, mo, y, h, mi, se] = SOURCE_DATE_RE.exec(s)!.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, se);
  const valid = MADRID_OFFSETS_MS.map(off => wall - off).filter(t => madridWallMs(t) === wall).sort((a, b) => a - b);
  return valid.length ? valid[0] : null;
}

/** Copia de emergencia (fuente caída): utilizable como mucho 3 h desde su descarga, y solo con precios vigentes. */
export const EMERGENCY_MAX_MS = 3 * 60 * 60_000;

export type Freshness = 'ok' | 'caducada' | 'futura' | 'invalida';

/** Antigüedad máxima admitida: 24 h los precios actuales, 48 h los históricos de emergencia. */
export const maxAgeMs = (historical: boolean) => (historical ? MAX_HISTORICAL_AGE_MS : MAX_SOURCE_AGE_MS);

/** ¿Se puede recomendar con estos precios en el instante nowMs? */
export function sourceFreshness(sourceDate: string, nowMs: number, maxAge = MAX_SOURCE_AGE_MS): Freshness {
  const t = sourceInstantMs(sourceDate);
  if (t === null) return 'invalida';
  if (t - nowMs > FUTURE_TOLERANCE_MS) return 'futura';
  if (nowMs - t > maxAge) return 'caducada';
  return 'ok';
}

/** Instante en que los precios dejan de ser vigentes (null si la fecha no es válida). */
export function sourceExpiresAtMs(sourceDate: string, maxAge = MAX_SOURCE_AGE_MS): number | null {
  const t = sourceInstantMs(sourceDate);
  return t === null ? null : t + maxAge;
}

/**
 * Día del histórico más reciente que publica la fuente: el día ANTERIOR al de hoy en hora peninsular, como
 * "dd-mm-aaaa" (formato de EstacionesTerrestresHist). La fuente rechaza el día actual.
 */
export function historicalDay(nowMs: number): string {
  const p = Object.fromEntries(MADRID_FMT.formatToParts(new Date(nowMs)).map(x => [x.type, x.value]));
  const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day - 1));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}-${two(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
}

/** Convierte la respuesta oficial en un Dataset; si la estructura no es la esperada lanza InvalidSource. */
export function parseSource(body: unknown): Dataset {
  if (!body || typeof body !== 'object') throw new InvalidSource('no-object');
  const b = body as Record<string, unknown>;
  if (b.ResultadoConsulta !== 'OK') throw new InvalidSource('resultado');
  const sourceDate = parseSourceDate(b.Fecha);
  if (!sourceDate) throw new InvalidSource('fecha');
  const list = b.ListaEESSPrecio;
  if (!Array.isArray(list)) throw new InvalidSource('lista');
  // Vacía: la fuente responde pero no publica estaciones (no es un problema de formato). Ver api/fuel.ts.
  if (list.length === 0) throw new InvalidSource('lista-vacia');
  if (list.length > MAX_STATIONS) throw new InvalidSource('volumen');

  const byId = new Map<string, Station>();
  const conflicting = new Set<string>();
  let discarded = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') { discarded++; continue; }
    const r = item as Record<string, unknown>;
    const id = typeof r.IDEESS === 'string' && /^\d{1,10}$/.test(r.IDEESS.trim()) ? r.IDEESS.trim() : null;
    const priceMilli = parsePriceMilli(r.PrecioProducto);
    const lat = parseCoord(r.Latitud);
    const lon = parseCoord(r['Longitud (WGS84)']);
    const municipalityId = typeof r.IDMunicipio === 'string' && /^\d{1,6}$/.test(r.IDMunicipio.trim()) ? r.IDMunicipio.trim() : '';
    const name = cleanText(r['Rótulo']);
    // Venta restringida (R): solo para socios. No se recomienda a un usuario cualquiera.
    const publicSale = r['Tipo Venta'] === 'P';
    if (!id || priceMilli === null || lat === null || lon === null || !validCoords(lat, lon) || !name || !publicSale) {
      discarded++;
      continue;
    }
    const st: Station = {
      id, name, priceMilli, lat, lon, municipalityId,
      address: cleanText(r['Dirección']),
      locality: cleanText(r.Localidad),
      municipality: cleanText(r.Municipio),
      province: cleanText(r.Provincia),
      schedule: cleanText(r.Horario),
    };
    const prev = byId.get(id);
    if (!prev) { byId.set(id, st); continue; }
    // Duplicado: si coincide en precio y posición se queda uno; si se contradice, se descartan ambos.
    discarded++;
    if (prev.priceMilli !== st.priceMilli || prev.lat !== st.lat || prev.lon !== st.lon) conflicting.add(id);
  }
  for (const id of conflicting) { byId.delete(id); discarded++; }
  return { sourceDate, stations: [...byId.values()], discarded };
}

const EARTH_RADIUS_KM = 6371.0088;
const toRad = (d: number) => (d * Math.PI) / 180;

/** Distancia aproximada en línea recta (haversine), en km. No es distancia por carretera. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Margen al filtrar en el servidor: el navegador envía la posición redondeada a 2 decimales
 * (hasta ~0,8 km de error); el cálculo exacto del radio lo hace el navegador con su posición.
 */
export const SERVER_MARGIN_KM = 1.5;
export const MAX_RESULTS = 400;

export function stationsNear(stations: Station[], lat: number, lon: number, radiusKm: number, marginKm: number) {
  const limit = radiusKm + marginKm;
  const near = stations
    .map(s => ({ s, d: distanceKm(lat, lon, s.lat, s.lon) }))
    .filter(x => x.d <= limit)
    .sort((a, b) => a.d - b.d || a.s.id.localeCompare(b.s.id));
  return { stations: near.slice(0, MAX_RESULTS).map(x => x.s), truncated: near.length > MAX_RESULTS };
}

/**
 * Centro de un municipio: la fuente no publica coordenadas de municipios, así que se usa el punto medio
 * de sus propias gasolineras (coordenadas oficiales). Sin gasolineras válidas → null (no se inventa).
 */
export function municipalityCenter(stations: Station[], municipalityId: string) {
  const own = stations.filter(s => s.municipalityId === municipalityId);
  if (own.length === 0) return null;
  const lat = own.reduce((t, s) => t + s.lat, 0) / own.length;
  const lon = own.reduce((t, s) => t + s.lon, 0) / own.length;
  return { lat, lon, municipality: own[0].municipality, province: own[0].province, count: own.length };
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]/g, ' ');

/** Búsqueda de municipios con gasolineras: todas las palabras escritas deben aparecer (sin tildes). */
export function searchMunicipalities(stations: Station[], query: string, max = 20) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.join('').length < 2) return [];
  const index = new Map<string, { id: string; municipality: string; province: string; stations: number }>();
  for (const s of stations) {
    if (!s.municipalityId || !s.municipality) continue;
    const e = index.get(s.municipalityId);
    if (e) e.stations++;
    else index.set(s.municipalityId, { id: s.municipalityId, municipality: s.municipality, province: s.province, stations: 1 });
  }
  const hits = [...index.values()].filter(m => {
    const hay = fold(`${m.municipality} ${m.province}`).split(/\s+/);
    return words.every(w => hay.some(h => h.startsWith(w)));
  });
  const q = words.join(' ');
  hits.sort((a, b) => {
    const pa = fold(a.municipality).startsWith(q) ? 0 : 1;
    const pb = fold(b.municipality).startsWith(q) ? 0 : 1;
    return pa - pb || a.municipality.localeCompare(b.municipality, 'es') || a.province.localeCompare(b.province, 'es');
  });
  return hits.slice(0, max);
}
