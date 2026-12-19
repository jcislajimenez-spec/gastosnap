// R1 «Ahorrar» — cálculos puros de la comparación de gasolineras (sin React ni red).
//
// Dinero sin coma flotante: precios en milésimas de euro por litro (enteros, como los publica la fuente),
// litros en centilitros (enteros) y resultados en céntimos, redondeados UNA sola vez al final.
// Distancias: aproximadas en línea recta (haversine). No hay distancia por carretera ni coste de trayecto.
// Ahorro BRUTO = (precio de referencia − precio alternativo) × litros. Nunca se presenta como ahorro neto.

import {
  distanceKm, isFuelKey, isRadius, parseSourceDate, sourceFreshness, sourceExpiresAtMs, FUELS, RADII_KM,
  MAX_SOURCE_AGE_MS, MAX_HISTORICAL_AGE_MS, FUTURE_TOLERANCE_MS, EMERGENCY_MAX_MS, maxAgeMs, type FuelKey, type Freshness,
} from '../../api/_lib/fuel-data';

export { FUELS, RADII_KM, distanceKm, sourceFreshness, sourceExpiresAtMs, MAX_SOURCE_AGE_MS, MAX_HISTORICAL_AGE_MS, FUTURE_TOLERANCE_MS, EMERGENCY_MAX_MS, type FuelKey, type Freshness };

export interface FuelStation {
  id: string;
  name: string;
  address: string;
  locality: string;
  municipality: string;
  province: string;
  schedule: string;
  lat: number;
  lon: number;
  priceMilli: number;
}

export interface FuelResponse {
  sourceDate: string;
  fetchedAt: string;
  stale: boolean;
  /** Histórico oficial de emergencia (el listado actual del Ministerio está vacío): precios orientativos. */
  historical: boolean;
  fuel: FuelKey;
  radiusKm: number;
  center: { lat: number; lon: number; municipality?: string; province?: string };
  truncated: boolean;
  stations: FuelStation[];
}

export interface MunicipalityHit { id: string; municipality: string; province: string; stations: number }

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.length <= max ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Valida la respuesta de /api/fuel?op=stations. Estaciones con datos fuera de rango se descartan. */
export function parseFuelResponse(body: unknown): FuelResponse | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const sourceDate = parseSourceDate(str(b.sourceDate, 19)); // validada y en forma canónica
  const fetchedAt = str(b.fetchedAt, 40);
  if (fetchedAt && !Number.isFinite(Date.parse(fetchedAt))) return null;
  const radiusKm = num(b.radiusKm);
  const c = b.center as Record<string, unknown> | null;
  if (!sourceDate || !fetchedAt || !isFuelKey(b.fuel) || radiusKm === null || !isRadius(radiusKm)) return null;
  if (!c || typeof c !== 'object' || num(c.lat) === null || num(c.lon) === null) return null;
  if (!Array.isArray(b.stations) || b.stations.length > 1000) return null;
  const seen = new Set<string>();
  const conflicting = new Set<string>();
  const stations: FuelStation[] = [];
  for (const raw of b.stations) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    const id = str(s.id, 12), name = str(s.name), lat = num(s.lat), lon = num(s.lon), priceMilli = num(s.priceMilli);
    if (!id || !/^\d+$/.test(id) || !name || lat === null || lon === null || priceMilli === null) continue;
    if (!Number.isInteger(priceMilli) || priceMilli < 300 || priceMilli > 5000) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (seen.has(id)) {
      // Duplicado: igual que en el servidor, si contradice al primero se descartan los dos.
      const prev = stations.find(x => x.id === id);
      if (prev && (prev.priceMilli !== priceMilli || prev.lat !== lat || prev.lon !== lon)) conflicting.add(id);
      continue;
    }
    seen.add(id);
    stations.push({
      id, name, lat, lon, priceMilli,
      address: str(s.address) ?? '', locality: str(s.locality) ?? '', municipality: str(s.municipality) ?? '',
      province: str(s.province) ?? '', schedule: str(s.schedule) ?? '',
    });
  }
  return {
    sourceDate, fetchedAt, stale: b.stale === true, historical: b.historical === true, fuel: b.fuel, radiusKm, truncated: b.truncated === true,
    stations: stations.filter(s => !conflicting.has(s.id)),
    center: {
      lat: c.lat as number, lon: c.lon as number,
      municipality: str(c.municipality) ?? undefined, province: str(c.province) ?? undefined,
    },
  };
}

// ---------- dinero ----------

export const LITERS_DEFAULT = '50';
export const MIN_LITERS_CENTI = 100;     // 1 l
export const MAX_LITERS_CENTI = 15_000;  // 150 l

/** "50", "40,5", "40.25" → centilitros. Como mucho 2 decimales; fuera de 1-150 l → null. */
export function parseLitersCenti(input: string): number | null {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  const v = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return v >= MIN_LITERS_CENTI && v <= MAX_LITERS_CENTI ? v : null;
}

/** División entera redondeando la mitad hacia fuera del cero (solo enteros: exacta). */
export function roundDiv(n: number, d: number): number {
  const sign = n < 0 ? -1 : 1;
  const a = Math.abs(n);
  let q = Math.floor(a / d);
  if ((a - q * d) * 2 >= d) q += 1;
  return sign * q === 0 ? 0 : sign * q;
}

/** Coste del repostaje en céntimos: milésimas €/l × centilitros = 1e-5 €, redondeado una vez. */
export const costCents = (priceMilli: number, litersCenti: number) => roundDiv(priceMilli * litersCenti, 1000);

/**
 * Ahorro bruto en céntimos (positivo = la alternativa es más barata).
 * Criterio: es exactamente la diferencia entre los dos costes que se muestran, cada uno calculado con aritmética
 * entera y redondeado una sola vez al céntimo (mitad hacia arriba). Así la cifra nunca contradice la resta que
 * puede hacer el usuario; frente a (diferencia de precio × litros) sin redondear, se aparta como mucho 1 céntimo.
 * Ejemplo: 45 l a 1,500 = 67,50 € y a 1,499 = 67,46 € (67,455) → ahorro bruto 0,04 €.
 */
export const grossSavingCents = (referenceMilli: number, altMilli: number, litersCenti: number) =>
  costCents(referenceMilli, litersCenti) - costCents(altMilli, litersCenti);

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** 123456 → "1.234,56 €" (formato español, miles agrupados; espacio indivisible antes de €). */
export function formatEuros(cents: number): string {
  const sign = cents < 0 ? '−' : '';
  const a = Math.abs(cents);
  return `${sign}${group(Math.floor(a / 100))},${String(a % 100).padStart(2, '0')}\u00a0€`;
}

/** 1599 → "1,599 €/l", con las tres cifras que publica la fuente. */
export const formatPrice = (milli: number) => `${Math.floor(milli / 1000)},${String(milli % 1000).padStart(3, '0')}\u00a0€/l`;

export const formatLiters = (centi: number) =>
  centi % 100 === 0 ? `${centi / 100}` : `${Math.floor(centi / 100)},${String(centi % 100).padStart(2, '0').replace(/0$/, '')}`;

/** Distancia ya aproximada: una cifra decimal; por debajo de 100 m no se finge precisión. */
export function formatKm(km: number): string {
  if (km < 0.1) return 'menos de 0,1\u00a0km';
  return `${(Math.round(km * 10) / 10).toFixed(1).replace('.', ',')}\u00a0km`;
}

/** Dirección y localidad en una línea; la fuente a veces deja comas o espacios al final ("CALLE X, "). */
export function placeLine(address: string, locality: string): string {
  const tidy = (t: string) => t.replace(/[\s,]+$/, '').replace(/^[\s,]+/, '');
  return [tidy(address), tidy(locality)].filter(Boolean).join(', ');
}

/**
 * Nombre para un texto que compara dos estaciones: si comparten rótulo («BALLENOIL» frente a «BALLENOIL»)
 * se añade la localidad y, si también coincide, la dirección, para que sean distinguibles.
 */
export function distinctName(s: FuelStation, other: FuelStation | null): string {
  if (!other || other.id === s.id || other.name !== s.name) return s.name;
  if (s.locality && s.locality !== other.locality) return `${s.name} (${s.locality})`;
  const addr = placeLine(s.address, '');
  return addr ? `${s.name} (${addr})` : s.name;
}

/** Nombre guardado de la habitual: rótulo y localidad (hay muchos rótulos repetidos). */
export const habitualLabel = (s: FuelStation) => (s.locality ? `${s.name} (${placeLine('', s.locality)})` : s.name).slice(0, 120);

// ---------- ubicación y enlaces ----------

/** Posición que viaja al servidor: 2 decimales (~1 km). La precisa se queda en el navegador. */
export const roundForServer = (v: number) => v.toFixed(2);

export const mapsDirectionsUrl = (lat: number, lon: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lon.toFixed(6)}&travelmode=driving`;

/**
 * App de Google Maps en iOS (esquema documentado por Google): saddr vacío = ubicación actual,
 * daddr = coordenadas de la gasolinera, en coche. Sin clave. Si la app no está instalada, iOS
 * no puede abrir el enlace (no se redirige a la App Store ni se intenta instalar nada).
 */
export const googleMapsAppUrl = (lat: number, lon: number) =>
  `comgooglemaps://?saddr=&daddr=${lat.toFixed(6)},${lon.toFixed(6)}&directionsmode=driving`;

export interface DeviceHints { userAgent: string; platform?: string; maxTouchPoints?: number }

/**
 * ¿iPhone, iPod o iPad? Solo orienta el tipo de enlace; no detecta si Google Maps está instalado.
 * El iPad con iPadOS se presenta como Mac: se reconoce por la pantalla táctil (un Mac no la tiene).
 */
export function isAppleMobile({ userAgent, platform = '', maxTouchPoints = 0 }: DeviceHints): boolean {
  if (/\b(iPhone|iPod|iPad)\b/.test(userAgent)) return true;
  return (platform === 'MacIntel' || /\bMacintosh\b/.test(userAgent)) && maxTouchPoints > 1;
}

/** Enlace «Google Maps»: la app en iOS (misma ventana); la web en el resto (pestaña nueva). */
export function googleMapsLink(lat: number, lon: number, device: DeviceHints): { href: string; newTab: boolean } {
  return isAppleMobile(device)
    ? { href: googleMapsAppUrl(lat, lon), newTab: false }
    : { href: mapsDirectionsUrl(lat, lon), newTab: true };
}

/** Mapas de Apple: ruta en coche (dirflg=d) desde la ubicación que decida la app de mapas; sin clave. */
export const appleMapsDirectionsUrl = (lat: number, lon: number) =>
  `https://maps.apple.com/?daddr=${lat.toFixed(6)},${lon.toFixed(6)}&dirflg=d`;

// ---------- fecha de la fuente ----------

export type PriceState = Freshness | 'emergencia-caducada';

/**
 * ¿Se pueden mostrar recomendaciones con estos datos en nowMs? Exige a la vez:
 *  1. precios publicados hace como mucho 24 h, o 48 h si son históricos de emergencia (y fecha válida, no futura);
 *  2. si es una copia de emergencia (stale), descargada hace como mucho 3 h (fetchedAt).
 * `deadline`: primer instante en que dejará de ser válida (para retirar la recomendación sin interacción).
 */
export function priceValidity(
  data: { sourceDate: string; stale: boolean; fetchedAt: string; historical?: boolean },
  nowMs: number,
): { state: PriceState; deadline: number | null } {
  const maxAge = maxAgeMs(data.historical === true);
  const fresh = sourceFreshness(data.sourceDate, nowMs, maxAge);
  if (fresh !== 'ok') return { state: fresh, deadline: null };
  const sourceDeadline = sourceExpiresAtMs(data.sourceDate, maxAge)!;
  if (!data.stale) return { state: 'ok', deadline: sourceDeadline };
  const fetched = Date.parse(data.fetchedAt);
  if (!Number.isFinite(fetched) || fetched - nowMs > FUTURE_TOLERANCE_MS) return { state: 'invalida', deadline: null };
  if (nowMs - fetched > EMERGENCY_MAX_MS) return { state: 'emergencia-caducada', deadline: null };
  return { state: 'ok', deadline: Math.min(sourceDeadline, fetched + EMERGENCY_MAX_MS) };
}

export function formatSourceDate(sourceDate: string): string {
  const m = /^(\d{2}\/\d{2}\/\d{4}) (\d{2}:\d{2})/.exec(sourceDate);
  return m ? `${m[1]} a las ${m[2]}` : sourceDate;
}

// ---------- comparación ----------

export interface RankedStation extends FuelStation { distanceKm: number }

export type ReferenceKind = 'habitual' | 'cercana';

export type Recommendation =
  | { kind: 'none' }
  | { kind: 'single'; station: RankedStation }
  | { kind: 'cheaper'; best: RankedStation; reference: RankedStation; savingsCents: number; extraKm: number; far: boolean }
  /** Más barata por litro, pero para esos litros la diferencia no llega a un céntimo. */
  | { kind: 'negligible'; best: RankedStation; reference: RankedStation }
  | { kind: 'reference-cheapest'; reference: RankedStation; tiedOthers: number };

export interface Comparison {
  /** Estaciones con precio dentro del radio, por distancia. */
  within: RankedStation[];
  nearest: RankedStation | null;
  reference: RankedStation | null;
  referenceKind: ReferenceKind | null;
  /** La habitual elegida no está entre los resultados (p. ej. de viaje): se usa la más cercana. */
  habitualMissing: boolean;
  /** Hasta 5, de menor a mayor precio (empate: la más cercana). */
  cheapest: RankedStation[];
  recommendation: Recommendation;
}

/** A partir de esta diferencia en línea recta se avisa de que la más barata está bastante más lejos. */
export const FAR_EXTRA_KM = 3;
export const TOP_N = 5;

const byDistance = (a: RankedStation, b: RankedStation) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id);
const byPrice = (a: RankedStation, b: RankedStation) => a.priceMilli - b.priceMilli || byDistance(a, b);

export function compareStations(
  stations: FuelStation[],
  origin: { lat: number; lon: number },
  radiusKm: number,
  litersCenti: number,
  habitualId: string | null,
): Comparison {
  const within = stations
    .map(s => ({ ...s, distanceKm: distanceKm(origin.lat, origin.lon, s.lat, s.lon) }))
    .filter(s => s.distanceKm <= radiusKm)
    .sort(byDistance);
  const nearest = within[0] ?? null;
  const habitual = habitualId ? within.find(s => s.id === habitualId) ?? null : null;
  const reference = habitual ?? nearest;
  const referenceKind: ReferenceKind | null = habitual ? 'habitual' : nearest ? 'cercana' : null;
  const cheapest = [...within].sort(byPrice).slice(0, TOP_N);

  let recommendation: Recommendation;
  if (!reference || within.length === 0) recommendation = { kind: 'none' };
  else if (within.length === 1) recommendation = { kind: 'single', station: reference };
  else {
    const best = cheapest[0];
    const savingsCents = grossSavingCents(reference.priceMilli, best.priceMilli, litersCenti);
    if (best.priceMilli < reference.priceMilli && savingsCents > 0) {
      const extraKm = best.distanceKm - reference.distanceKm;
      recommendation = { kind: 'cheaper', best, reference, extraKm, far: extraKm >= FAR_EXTRA_KM, savingsCents };
    } else if (best.priceMilli < reference.priceMilli) {
      recommendation = { kind: 'negligible', best, reference };
    } else {
      recommendation = {
        kind: 'reference-cheapest', reference,
        tiedOthers: within.filter(s => s.id !== reference.id && s.priceMilli === reference.priceMilli).length,
      };
    }
  }
  return {
    within, nearest, reference, referenceKind, cheapest, recommendation,
    habitualMissing: !!habitualId && !habitual,
  };
}

// ---------- peticiones (ubicación solo en el cuerpo, nunca en la URL) ----------

export type FuelLocation =
  | { kind: 'gps'; lat: number; lon: number }
  | { kind: 'municipio'; id: string; municipality: string; province: string };

export const FUEL_ENDPOINT = '/api/fuel';

const postJson = (payload: Record<string, unknown>): { url: string; init: RequestInit } => ({
  url: FUEL_ENDPOINT,
  init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
});

/** Consulta de estaciones: la posición GPS viaja redondeada a 2 decimales y solo en el cuerpo. */
export function stationsRequest(location: FuelLocation, fuel: FuelKey, radiusKm: number) {
  return location.kind === 'gps'
    ? postJson({ op: 'stations', fuel, radius: radiusKm, lat: roundForServer(location.lat), lon: roundForServer(location.lon) })
    : postJson({ op: 'stations', fuel, radius: radiusKm, municipio: location.id });
}

export const MAX_SEARCH_LENGTH = 60;
export const municipiosRequest = (fuel: FuelKey, q: string) => postJson({ op: 'municipios', fuel, q });

// ---------- preferencias (sin coordenadas) ----------

export const PREFS_KEY = 'isla-ahorrar-v1';

export interface FuelPrefs {
  fuel: FuelKey;
  radiusKm: number;
  liters: string;
  habitual: { id: string; name: string } | null;
}

export const DEFAULT_PREFS: FuelPrefs = { fuel: 'goa', radiusKm: 10, liters: LITERS_DEFAULT, habitual: null };

/** Lee preferencias guardadas; cualquier valor inesperado vuelve al valor por defecto. Nunca hay ubicación. */
export function parsePrefs(raw: string | null): FuelPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    const h = p.habitual as Record<string, unknown> | null | undefined;
    return {
      fuel: isFuelKey(p.fuel) ? p.fuel : DEFAULT_PREFS.fuel,
      radiusKm: typeof p.radiusKm === 'number' && isRadius(p.radiusKm) ? p.radiusKm : DEFAULT_PREFS.radiusKm,
      liters: typeof p.liters === 'string' && parseLitersCenti(p.liters) !== null ? p.liters : DEFAULT_PREFS.liters,
      habitual: h && typeof h.id === 'string' && /^\d{1,10}$/.test(h.id) && typeof h.name === 'string'
        ? { id: h.id, name: h.name.slice(0, 120) } : null,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}
