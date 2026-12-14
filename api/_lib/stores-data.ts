// R2.2 «Comprar mejor» — supermercados cercanos: lógica pura compartida por /api/stores y el navegador.
// Este archivo NO es una ruta (prefijo "_"). Sin red, sin React, sin claves.
//
// Fuente: Geoapify Places (datos de OpenStreetMap), categoría commercial.supermarket. OpenStreetMap no es un
// inventario completo: puede faltar alguna tienda y hay negocios mal etiquetados. Por eso:
//  - solo se conservan las nueve cadenas reconocidas (lo demás se cuenta, no se muestra);
//  - se descartan los cerrados, los que no son supermercados y los que tienen marca, operador y nombre contradictorios;
//  - solo se unen dos registros si hay evidencia de que son el mismo local (dirección completa, o nombre y calle con
//    el punto y el contorno del mismo edificio); la cercanía por sí sola nunca basta;
//  - hay un catálogo local de excepciones comprobadas para tiendas que la fuente no encuentre.
// Distancias en línea recta (haversine), nunca por carretera.

import { distanceKm, validCoords } from './fuel-data.js';

export { distanceKm };

// ---------- cadenas ----------

export type ChainId = 'aldi' | 'lidl' | 'eroski' | 'carrefour' | 'mercadona' | 'dia' | 'alcampo' | 'bm' | 'bonarea';
export const CHAIN_IDS: ChainId[] = ['aldi', 'lidl', 'eroski', 'carrefour', 'mercadona', 'dia', 'alcampo', 'bm', 'bonarea'];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Se comparan con la marca (brand), el operador y el nombre de OpenStreetMap, sin tildes.
// DIA solo con nombres propios de la cadena: «Día Jesús y Mila» (tienda local) no es DIA.
// Caprabo pertenece al grupo EROSKI pero tiene otra enseña y otros precios: no se asimila.
const CHAIN_RULES: [ChainId, RegExp][] = [
  ['mercadona', /\bmercadona\b/],
  ['lidl', /\blidl\b/],
  ['aldi', /\baldi\b/],
  ['eroski', /\beroski\b/],
  ['carrefour', /\bcarrefour\b/],
  ['alcampo', /\b(mi )?alcampo\b|^simply( market| city)?$/],
  ['bonarea', /\bbon ?area\b/],
  ['bm', /^(supermercados? )?bm( urban| supermercados)?$/],
  ['dia', /^(maxi |la plaza de )?dia( market| ?%| maxi)?$/],
];

/** Cadena de un establecimiento según su marca, operador o nombre; null si no es ninguna de las nueve. */
export function chainOf(texts: readonly (string | null | undefined)[]): ChainId | null {
  for (const raw of texts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const t = fold(raw);
    for (const [id, rx] of CHAIN_RULES) if (rx.test(t)) return id;
  }
  return null;
}

/**
 * Cadena según las etiquetas de OpenStreetMap. Decide la marca (brand); sin marca, el nombre. El operador solo confirma.
 * Una marca ajena (Caprabo, Covirán…) nunca se asimila, aunque el operador o el nombre digan otra cosa, y cualquier
 * contradicción entre marca, operador y nombre descarta el establecimiento. Un operador que no es una de las nueve
 * (franquiciado, razón social) no contradice nada.
 */
export function chainFromTags(brand: string | null, operator: string | null, name: string | null): ChainId | null {
  const b = brand ? chainOf([brand]) : null;
  if (brand && !b) return null;
  const n = name ? chainOf([name]) : null;
  const o = operator ? chainOf([operator]) : null;
  const chain = b ?? n;
  if (!chain || (n && n !== chain) || (o && o !== chain)) return null;
  return chain;
}

// ---------- cierres explícitos ----------

// Prefijos de ciclo de vida de OSM aplicados a la actividad de supermercado: ese supermercado ya no funciona (o aún no).
// Solo cuentan si se refieren al supermercado («disused:shop=supermarket»). Una actividad anterior distinta
// («disused:amenity=cafe», «disused:shop=convenience»), «was:», «old_name» o «check_date» son historia, no un cierre.
const CLOSED_LIFECYCLE = /^(disused|abandoned|demolished|removed|razed|destroyed|construction|proposed|planned):shop$/;
const CLOSED_FLAG = /^(disused|abandoned|demolished|construction)$/;
const CLOSED_NAME = /\b(cerrad[oa]|closed)\b/;

/** Fin de un periodo de end_date ("2024", "2024-05" o "2024-05-31"), en ms UTC; null si no es una fecha clara. */
function endDateMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(v.trim());
  if (!m) return null;
  const y = +m[1], mo = m[2] ? +m[2] : 12, d = m[3] ? +m[3] : 0;
  if (mo < 1 || mo > 12) return null;
  return m[3] ? Date.UTC(y, mo - 1, d, 23, 59, 59) : Date.UTC(y, mo, 0, 23, 59, 59);
}

/** Cierre explícito según OpenStreetMap: etiqueta de ciclo de vida, horario «closed», fecha de fin pasada o nombre. */
export function isClosed(raw: Record<string, unknown>, name: string, nowMs: number): boolean {
  for (const [k, v] of Object.entries(raw)) {
    if (CLOSED_LIFECYCLE.test(k) && typeof v === 'string' && v.trim().toLowerCase() === 'supermarket') return true;
    if (CLOSED_FLAG.test(k) && v === 'yes') return true;
  }
  const oh = typeof raw.opening_hours === 'string' ? raw.opening_hours.trim().toLowerCase() : '';
  if (oh === 'closed' || oh === 'off') return true; // «Su off» (cerrado el domingo) no es un cierre
  const end = endDateMs(raw.end_date);
  if (end !== null && end < nowMs) return true;
  return CLOSED_NAME.test(fold(name));
}

// ---------- comunidades autónomas (ISO 3166-2:ES) ----------

export const REGIONS = {
  'ES-AN': 'Andalucía', 'ES-AR': 'Aragón', 'ES-AS': 'Asturias', 'ES-CB': 'Cantabria', 'ES-CL': 'Castilla y León',
  'ES-CM': 'Castilla-La Mancha', 'ES-CT': 'Cataluña', 'ES-EX': 'Extremadura', 'ES-GA': 'Galicia', 'ES-MD': 'Madrid',
  'ES-MC': 'Murcia', 'ES-NC': 'Navarra', 'ES-PV': 'País Vasco', 'ES-RI': 'La Rioja', 'ES-VC': 'Comunidad Valenciana',
  'ES-IB': 'Illes Balears', 'ES-CN': 'Canarias', 'ES-CE': 'Ceuta', 'ES-ML': 'Melilla',
} as const;
export type RegionCode = keyof typeof REGIONS;
export const isRegionCode = (v: unknown): v is RegionCode => typeof v === 'string' && Object.prototype.hasOwnProperty.call(REGIONS, v);
/** Comunidades de la Península (ámbito «Península» de algunas cadenas). */
export const PENINSULA: RegionCode[] = ['ES-AN', 'ES-AR', 'ES-AS', 'ES-CB', 'ES-CL', 'ES-CM', 'ES-CT', 'ES-EX', 'ES-GA', 'ES-MD', 'ES-MC', 'ES-NC', 'ES-PV', 'ES-RI', 'ES-VC'];
/** Comunidades con una sola provincia: la comunidad ya identifica la provincia. */
export const UNIPROVINCIAL: RegionCode[] = ['ES-AS', 'ES-CB', 'ES-MD', 'ES-MC', 'ES-NC', 'ES-RI', 'ES-IB'];

// ---------- establecimientos ----------

export interface StorePlace {
  /** place_id de Geoapify, o «cat-…» para el catálogo local de excepciones. */
  id: string;
  chain: ChainId;
  name: string;
  /** Calle y número, para mostrar. */
  street: string | null;
  /** Identidad de la dirección: calle normalizada (sin tildes ni mayúsculas) y número; null si no constan. */
  streetKey: string | null;
  house: string | null;
  /** true si OpenStreetMap lo dibuja como contorno de edificio; false si es un punto. */
  area: boolean;
  city: string | null;
  region: RegionCode | null;
  lat: number;
  lon: number;
  source: 'geoapify' | 'catalogo';
}

/** Clave comparable de una calle: sin tildes, mayúsculas, puntuación ni espacios repetidos. */
export const streetKeyOf = (street: string | null): string | null => {
  if (!street) return null;
  const k = fold(street).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return k || null;
};
/** Número de portal comparable ("3", "3b"); "s/n" y vacíos → null (no acredita dirección). */
export const houseOf = (v: string | null): string | null => {
  if (!v) return null;
  const k = fold(v).replace(/\s+/g, '');
  return /^\d{1,5}[a-z]?$/.test(k) ? k : null;
};

const MAX_TEXT = 120;
const clean = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, MAX_TEXT) : null;
};

/**
 * Convierte un resultado de Geoapify en establecimiento; null si falta lo esencial, no es un supermercado,
 * está cerrado o no es inequívocamente una de las nueve cadenas.
 */
export function placeFromFeature(feature: unknown, nowMs: number = Date.now()): StorePlace | null {
  const p = (feature as { properties?: Record<string, unknown> })?.properties;
  if (!p || typeof p !== 'object') return null;
  const id = typeof p.place_id === 'string' && /^[0-9a-f]{20,200}$/i.test(p.place_id) ? p.place_id : null;
  const lat = typeof p.lat === 'number' ? p.lat : NaN;
  const lon = typeof p.lon === 'number' ? p.lon : NaN;
  if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || !validCoords(lat, lon)) return null;
  const raw = ((p.datasource as { raw?: Record<string, unknown> })?.raw ?? {}) as Record<string, unknown>;
  // Solo supermercados: la categoría de Geoapify y la etiqueta shop de OSM deben coincidir; un mercado o un bazar no.
  const categories = Array.isArray(p.categories) ? p.categories : [];
  if (!categories.includes('commercial.supermarket') || raw.shop !== 'supermarket' || raw.amenity != null) return null;
  const name = clean(p.name) ?? clean(raw.name);
  if (!name) return null;
  const chain = chainFromTags(clean(raw.brand), clean(raw.operator), name);
  if (!chain || isClosed(raw, name, nowMs)) return null;
  const street = clean(p.street);
  const num = clean(p.housenumber);
  return {
    id, chain, name,
    street: street ? (num ? `${street}, ${num}` : street) : null,
    streetKey: streetKeyOf(street),
    house: houseOf(num),
    area: categories.includes('building') || raw.building != null,
    city: clean(p.city) ?? clean(p.town) ?? clean(p.village),
    region: isRegionCode(p.iso3166_2) ? p.iso3166_2 : null,
    lat, lon, source: 'geoapify',
  };
}

/** Tope: dos registros más separados nunca son el mismo local, aunque coincida la dirección. */
export const DUPLICATE_M = 120;
/** El punto y el contorno de edificio del mismo local quedan a pocos metros. */
export const SAME_BUILDING_M = 30;

/**
 * ¿Son el mismo local? Hace falta evidencia de identidad, no solo cercanía (vale también para el catálogo):
 *  - misma cadena, misma calle y mismo número de portal, a menos de DUPLICATE_M; o
 *  - misma cadena, mismo nombre y misma calle, uno dibujado como punto y otro como edificio, a menos de SAME_BUILDING_M.
 * Dos locales de la misma cadena en calles distintas, o en la misma calle sin número, se conservan los dos.
 */
export function sameStore(a: StorePlace, b: StorePlace): boolean {
  if (a.chain !== b.chain || !a.streetKey || a.streetKey !== b.streetKey) return false;
  const m = distanceKm(a.lat, a.lon, b.lat, b.lon) * 1000;
  if (m >= DUPLICATE_M) return false;
  if (a.house && b.house) return a.house === b.house;
  return !a.house && !b.house && a.area !== b.area && m < SAME_BUILDING_M && fold(a.name) === fold(b.name);
}

/** Elimina duplicados acreditados conservando, por orden: el del catálogo local, el que tiene número y el de menor id. */
export function dedupe(places: readonly StorePlace[]): StorePlace[] {
  const score = (s: StorePlace) => (s.source === 'catalogo' ? 0 : 2) + (s.house ? 0 : 1);
  const sorted = [...places].sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id));
  const kept: StorePlace[] = [];
  for (const s of sorted) {
    if (kept.some(k => sameStore(k, s))) continue;
    kept.push(s);
  }
  return kept;
}

// ---------- catálogo local de excepciones ----------

/** Tienda comprobada en el localizador oficial de su cadena que OpenStreetMap no recoge. */
export interface CatalogStore extends Omit<StorePlace, 'source'> {
  /** Ficha oficial de la tienda (localizador de la cadena). */
  sourceUrl: string;
  /** AAAA-MM-DD */
  checkedOn: string;
}

/** Vacío a propósito: todavía no hay ninguna tienda comprobada que falte en la fuente. Solo se añaden con ficha oficial. */
export const STORE_EXCEPTIONS: CatalogStore[] = [];

const OFFICIAL_STORE_HOSTS: Record<ChainId, string[]> = {
  aldi: ['www.aldi.es'], lidl: ['www.lidl.es'], eroski: ['www.eroski.es'], carrefour: ['www.carrefour.es'],
  mercadona: ['www.mercadona.es', 'info.mercadona.es'], dia: ['www.dia.es'], alcampo: ['www.alcampo.es'],
  bm: ['www.bmsupermercados.es'], bonarea: ['www.bonarea.com'],
};

export function validCatalogStore(s: CatalogStore): boolean {
  let host = '';
  try { const u = new URL(s.sourceUrl); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* no válida */ }
  return /^cat-[a-z0-9-]{3,60}$/.test(s.id) && CHAIN_IDS.includes(s.chain) && !!clean(s.name) && validCoords(s.lat, s.lon)
    && !!s.streetKey && streetKeyOf(s.streetKey) === s.streetKey && (s.house === null || houseOf(s.house) === s.house)
    && OFFICIAL_STORE_HOSTS[s.chain].includes(host) && /^\d{4}-\d{2}-\d{2}$/.test(s.checkedOn) && (s.region === null || isRegionCode(s.region));
}

export const catalogPlaces = (list: readonly CatalogStore[] = STORE_EXCEPTIONS): StorePlace[] =>
  list.filter(validCatalogStore).map(({ sourceUrl: _u, checkedOn: _c, ...s }) => ({ ...s, source: 'catalogo' as const }));

// ---------- zona elegida ----------

export interface AreaStore extends StorePlace { distanceKm: number }

/** Establecimientos a `radiusKm` o menos del origen (fuente + catálogo), sin duplicados, del más cercano al más lejano. */
export function storesInArea(found: readonly StorePlace[], origin: { lat: number; lon: number }, radiusKm: number,
  catalog: readonly StorePlace[] = catalogPlaces()): AreaStore[] {
  return dedupe([...catalog, ...found])
    .map(s => ({ ...s, distanceKm: distanceKm(origin.lat, origin.lon, s.lat, s.lon) }))
    .filter(s => s.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id));
}

// ---------- localidades y radios ----------

export const STORE_RADII_KM = [5, 10, 20, 50] as const;
export type StoreRadius = typeof STORE_RADII_KM[number];
export const isStoreRadius = (v: unknown): v is StoreRadius => typeof v === 'number' && (STORE_RADII_KM as readonly number[]).includes(v);

export interface Locality {
  id: string;
  label: string;
  /** Texto que se geocodifica (solo desde esta lista: nunca texto libre del usuario). */
  query: string;
  /** Centro ya geocodificado por Geoapify (14/12/2026); null: se geocodifica la primera vez y se guarda en memoria. */
  center: { lat: number; lon: number } | null;
  /** Lo que debe devolver la geocodificación: municipio, comunidad, provincia (ISO 3166-2) y prefijo postal. */
  expect: { name: string; region: RegionCode; province: string; postcodePrefix: string };
}

export const LOCALITIES: Locality[] = [
  { id: 'bunuel', label: 'Buñuel', query: 'Buñuel, Navarra, España', center: { lat: 41.9797495, lon: -1.444881 }, expect: { name: 'Buñuel', region: 'ES-NC', province: 'ES-NA', postcodePrefix: '31' } },
  { id: 'tudela', label: 'Tudela', query: 'Tudela, Navarra, España', center: { lat: 42.078314, lon: -1.638662 }, expect: { name: 'Tudela', region: 'ES-NC', province: 'ES-NA', postcodePrefix: '31' } },
  { id: 'corella', label: 'Corella', query: 'Corella, Navarra, España', center: null, expect: { name: 'Corella', region: 'ES-NC', province: 'ES-NA', postcodePrefix: '31' } },
  { id: 'cintruenigo', label: 'Cintruénigo', query: 'Cintruénigo, Navarra, España', center: null, expect: { name: 'Cintruénigo', region: 'ES-NC', province: 'ES-NA', postcodePrefix: '31' } },
  { id: 'lodosa', label: 'Lodosa', query: 'Lodosa, Navarra, España', center: null, expect: { name: 'Lodosa', region: 'ES-NC', province: 'ES-NA', postcodePrefix: '31' } },
  { id: 'zaragoza', label: 'Zaragoza', query: 'Zaragoza, Aragón, España', center: { lat: 41.6521342, lon: -0.8809428 }, expect: { name: 'Zaragoza', region: 'ES-AR', province: 'ES-Z', postcodePrefix: '50' } },
  { id: 'madrid', label: 'Madrid', query: 'Madrid, España', center: { lat: 40.416782, lon: -3.703507 }, expect: { name: 'Madrid', region: 'ES-MD', province: 'ES-M', postcodePrefix: '28' } },
];

/** Confianza mínima de Geoapify para aceptar un municipio (las respuestas reales guardadas dan 1). */
export const GEOCODE_MIN_CONFIDENCE = 0.9;

/**
 * Centro de un resultado de geocodificación SOLO si es el municipio pedido: tipo «city», país España, nombre exacto
 * (sin tildes ni mayúsculas), comunidad y provincia. La provincia se acredita con el código ISO de provincia, con el
 * prefijo del código postal o, en comunidades uniprovinciales, con la propia comunidad. Ante cualquier duda: null.
 */
export function acceptGeocode(r: unknown, loc: Locality): { lat: number; lon: number } | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  if (x.result_type !== 'city' || x.country_code !== 'es' || x.iso3166_2 !== loc.expect.region) return null;
  const name = typeof x.city === 'string' ? x.city : typeof x.name === 'string' ? x.name : '';
  if (!name || fold(name) !== fold(loc.expect.name)) return null;
  const sub = typeof x.iso3166_2_sublevel === 'string' ? x.iso3166_2_sublevel : null;
  const postcode = typeof x.postcode === 'string' ? x.postcode : null;
  if (sub !== null && sub !== loc.expect.province) return null;
  if (postcode !== null && !postcode.startsWith(loc.expect.postcodePrefix)) return null;
  if (sub === null && postcode === null && !UNIPROVINCIAL.includes(loc.expect.region)) return null; // provincia sin acreditar
  const rank = (x.rank ?? {}) as Record<string, unknown>;
  if (typeof rank.confidence !== 'number' || rank.confidence < GEOCODE_MIN_CONFIDENCE) return null;
  if (rank.confidence_city_level !== undefined && (typeof rank.confidence_city_level !== 'number' || rank.confidence_city_level < GEOCODE_MIN_CONFIDENCE)) return null;
  const lat = x.lat, lon = x.lon;
  return typeof lat === 'number' && typeof lon === 'number' && validCoords(lat, lon) ? { lat, lon } : null;
}
export const DEFAULT_LOCALITY = 'bunuel';
export const DEFAULT_RADIUS: StoreRadius = 20;
export const localityById = (id: unknown) => (typeof id === 'string' ? LOCALITIES.find(l => l.id === id) ?? null : null);

/** Margen del servidor con GPS: el navegador envía la posición redondeada a 2 decimales (hasta ~0,8 km de error). */
export const GPS_MARGIN_KM = 1.5;
/** Máximo de resultados pedidos al proveedor por consulta (1 crédito + 1 por cada 20 devueltos: como mucho 11). */
export const PROVIDER_LIMIT = 200;

// ---------- búsqueda libre de municipios ----------
//
// El usuario escribe un municipio; el servidor pide a Geoapify (autocompletado, solo tipo «city», solo España) unos
// pocos candidatos y aquí se aceptan únicamente los que son inequívocamente un municipio identificado: nombre que
// contiene lo escrito, comunidad válida y provincia acreditada y coherente con la comunidad. Los homónimos se
// distinguen por provincia y comunidad; nunca se elige uno automáticamente: decide el usuario.

/** Provincias (ISO 3166-2:ES) con su nombre y la comunidad a la que pertenecen. */
export const PROVINCES: Record<string, { name: string; region: RegionCode }> = {
  'ES-C': { name: 'A Coruña', region: 'ES-GA' }, 'ES-VI': { name: 'Araba/Álava', region: 'ES-PV' }, 'ES-AB': { name: 'Albacete', region: 'ES-CM' },
  'ES-A': { name: 'Alicante', region: 'ES-VC' }, 'ES-AL': { name: 'Almería', region: 'ES-AN' }, 'ES-O': { name: 'Asturias', region: 'ES-AS' },
  'ES-AV': { name: 'Ávila', region: 'ES-CL' }, 'ES-BA': { name: 'Badajoz', region: 'ES-EX' }, 'ES-PM': { name: 'Illes Balears', region: 'ES-IB' },
  'ES-B': { name: 'Barcelona', region: 'ES-CT' }, 'ES-BI': { name: 'Bizkaia', region: 'ES-PV' }, 'ES-BU': { name: 'Burgos', region: 'ES-CL' },
  'ES-CC': { name: 'Cáceres', region: 'ES-EX' }, 'ES-CA': { name: 'Cádiz', region: 'ES-AN' }, 'ES-S': { name: 'Cantabria', region: 'ES-CB' },
  'ES-CS': { name: 'Castellón', region: 'ES-VC' }, 'ES-CR': { name: 'Ciudad Real', region: 'ES-CM' }, 'ES-CO': { name: 'Córdoba', region: 'ES-AN' },
  'ES-CU': { name: 'Cuenca', region: 'ES-CM' }, 'ES-SS': { name: 'Gipuzkoa', region: 'ES-PV' }, 'ES-GI': { name: 'Girona', region: 'ES-CT' },
  'ES-GR': { name: 'Granada', region: 'ES-AN' }, 'ES-GU': { name: 'Guadalajara', region: 'ES-CM' }, 'ES-H': { name: 'Huelva', region: 'ES-AN' },
  'ES-HU': { name: 'Huesca', region: 'ES-AR' }, 'ES-J': { name: 'Jaén', region: 'ES-AN' }, 'ES-LO': { name: 'La Rioja', region: 'ES-RI' },
  'ES-GC': { name: 'Las Palmas', region: 'ES-CN' }, 'ES-LE': { name: 'León', region: 'ES-CL' }, 'ES-L': { name: 'Lleida', region: 'ES-CT' },
  'ES-LU': { name: 'Lugo', region: 'ES-GA' }, 'ES-M': { name: 'Madrid', region: 'ES-MD' }, 'ES-MA': { name: 'Málaga', region: 'ES-AN' },
  'ES-MU': { name: 'Murcia', region: 'ES-MC' }, 'ES-NA': { name: 'Navarra', region: 'ES-NC' }, 'ES-OR': { name: 'Ourense', region: 'ES-GA' },
  'ES-P': { name: 'Palencia', region: 'ES-CL' }, 'ES-PO': { name: 'Pontevedra', region: 'ES-GA' }, 'ES-SA': { name: 'Salamanca', region: 'ES-CL' },
  'ES-TF': { name: 'Santa Cruz de Tenerife', region: 'ES-CN' }, 'ES-SG': { name: 'Segovia', region: 'ES-CL' }, 'ES-SE': { name: 'Sevilla', region: 'ES-AN' },
  'ES-SO': { name: 'Soria', region: 'ES-CL' }, 'ES-T': { name: 'Tarragona', region: 'ES-CT' }, 'ES-TE': { name: 'Teruel', region: 'ES-AR' },
  'ES-TO': { name: 'Toledo', region: 'ES-CM' }, 'ES-V': { name: 'Valencia', region: 'ES-VC' }, 'ES-VA': { name: 'Valladolid', region: 'ES-CL' },
  'ES-ZA': { name: 'Zamora', region: 'ES-CL' }, 'ES-Z': { name: 'Zaragoza', region: 'ES-AR' },
  // Ciudades autónomas: la «provincia» es la propia ciudad.
  'ES-CE': { name: 'Ceuta', region: 'ES-CE' }, 'ES-ML': { name: 'Melilla', region: 'ES-ML' },
};

/** Dos primeras cifras del código postal → provincia (01 Álava … 52 Melilla). */
const POSTCODE_PROVINCE = ['VI', 'AB', 'A', 'AL', 'AV', 'BA', 'PM', 'B', 'BU', 'CC', 'CA', 'CS', 'CR', 'CO', 'C', 'CU', 'GI', 'GR', 'GU', 'SS', 'H', 'HU',
  'J', 'LE', 'L', 'LO', 'LU', 'M', 'MA', 'MU', 'NA', 'OR', 'O', 'P', 'GC', 'PO', 'SA', 'TF', 'S', 'SG', 'SE', 'SO', 'T', 'TE', 'TO', 'V', 'VA', 'BI',
  'ZA', 'Z', 'CE', 'ML'];
export const provinceFromPostcode = (pc: unknown): string | null => {
  if (typeof pc !== 'string' || !/^\d{5}$/.test(pc)) return null;
  const code = POSTCODE_PROVINCE[Number(pc.slice(0, 2)) - 1];
  return code ? `ES-${code}` : null;
};
const singleProvince = (r: RegionCode): string | null => {
  const list = Object.keys(PROVINCES).filter(p => PROVINCES[p].region === r);
  return list.length === 1 ? list[0] : null;
};

/** Texto de búsqueda: 3–60 caracteres de letras, espacios, guion, apóstrofo, punto o barra. */
export const LOCALITY_QUERY_MIN = 3;
export const LOCALITY_QUERY_MAX = 60;
/** Candidatos pedidos al proveedor y sugerencias devueltas como mucho. */
export const LOCALITY_PROVIDER_LIMIT = 10;
export const LOCALITY_MAX_RESULTS = 6;

/** Normaliza lo escrito (espacios) y lo valida; null si no es una búsqueda admisible. */
export function normalizeLocalityQuery(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > LOCALITY_QUERY_MAX * 2) return null;
  const q = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (q.length < LOCALITY_QUERY_MIN || q.length > LOCALITY_QUERY_MAX) return null;
  if (!/^[\p{L}\p{M}][\p{L}\p{M} '’.\-/]*$/u.test(q)) return null;
  return q;
}

/** Un municipio elegible: lo que ve el usuario para distinguir homónimos y el centro que se usará para buscar. */
export interface LocalityHit {
  /** place_id de Geoapify. */
  id: string;
  name: string;
  province: string;
  provinceName: string;
  region: RegionCode;
  regionName: string;
  lat: number;
  lon: number;
}

/**
 * Candidato del autocompletado → municipio, solo si es inequívoco: tipo «city», España, nombre que contiene lo
 * escrito, coordenadas en España, comunidad válida y provincia acreditada (código ISO de provincia, prefijo postal
 * o comunidad uniprovincial) y coherente con la comunidad. Edificios, calles, códigos postales o datos
 * contradictorios → null.
 */
export function localityFromResult(r: unknown, query: string): LocalityHit | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  if (x.result_type !== 'city' || x.country_code !== 'es') return null;
  const id = typeof x.place_id === 'string' && /^[0-9a-f]{20,200}$/i.test(x.place_id) ? x.place_id : null;
  const name = clean(x.city) ?? clean(x.name);
  if (!id || !name || !fold(name).includes(fold(query))) return null;
  if (!isRegionCode(x.iso3166_2)) return null;
  const region = x.iso3166_2;
  // Provincia: iso3166_2_sublevel o, si falta (habitual en el autocompletado real), county_code («CU» → ES-CU).
  // Si vienen los dos y no coinciden, o county_code no tiene formato de provincia, se rechaza.
  const isoSub = typeof x.iso3166_2_sublevel === 'string' ? x.iso3166_2_sublevel : null;
  const cc = x.county_code;
  if (cc != null && (typeof cc !== 'string' || !/^[A-Z]{1,2}$/.test(cc))) return null;
  const byCounty = typeof cc === 'string' ? `ES-${cc}` : null;
  if (isoSub !== null && byCounty !== null && isoSub !== byCounty) return null;
  const sub = isoSub ?? byCounty;
  const byPostcode = provinceFromPostcode(x.postcode);
  if (sub !== null && !PROVINCES[sub]) return null;
  if (sub !== null && byPostcode !== null && sub !== byPostcode) return null;
  const province = sub ?? byPostcode ?? singleProvince(region);
  if (!province || PROVINCES[province].region !== region) return null;
  const lat = x.lat, lon = x.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !validCoords(lat, lon)) return null;
  return { id, name, province, provinceName: PROVINCES[province].name, region, regionName: REGIONS[region], lat, lon };
}

/** Quita repetidos del mismo municipio (mismo nombre y provincia a menos de 5 km); conserva el orden del proveedor. */
export function dedupeLocalities(hits: readonly LocalityHit[]): LocalityHit[] {
  const kept: LocalityHit[] = [];
  for (const h of hits) {
    if (kept.some(k => k.province === h.province && fold(k.name) === fold(h.name) && distanceKm(k.lat, k.lon, h.lat, h.lon) < 5)) continue;
    kept.push(h);
  }
  return kept.slice(0, LOCALITY_MAX_RESULTS);
}
