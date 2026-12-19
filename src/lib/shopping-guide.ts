// Compras R3: guía «dónde conviene comprar qué» y ofertas semanales automáticas (ALDI y Lidl, vía /api/offers).
//
// Tres tipos de información, siempre distinguidos en pantalla:
//  - Tendencia: guía general por categorías y cadenas, basada en el estudio de supermercados de la OCU (septiembre
//    de 2026, precios de abril y mayo de 2026) y en cómo vende cada cadena. Cambia una vez al año, no cada semana.
//  - Oferta de la semana: precio publicado por ALDI o Lidl en su web, con sus fechas. Se lee sola; nada que actualizar.
//  - Referencia orientativa: precio de Lidl de otra provincia cuando no hay precio publicado para la elegida.

import { localityById, PROVINCES, UNIPROVINCIAL, type AreaStore, type ChainId, type RegionCode } from '../../api/_lib/stores-data';
import {
  OFFER_CATEGORIES, pickHighlights, weekByCategory, madridDay, DEFAULT_PROVINCE,
  type WeeklyOffer, type OfferCategory, type OfferChain, type CategoryWeek,
} from '../../api/_lib/offers-data';
import type { ShopLocation } from './shopping';

export type { WeeklyOffer, OfferCategory, OfferChain, CategoryWeek };
export { pickHighlights, weekByCategory };

// ---------- fuentes de la guía general ----------

export const OCU_2026 = {
  label: 'Estudio de supermercados OCU 2026',
  detail: '101.520 precios en 690 establecimientos, tomados en abril y mayo de 2026; publicado el 25/09/2026.',
  url: 'https://www.ocu.org/organizacion/prensa/notas-de-prensa/2026/supermercados250926',
} as const;
export const OCU_2026_RANKING_URL = 'https://www.ocu.org/consumo-familia/supermercados/noticias/supermercados-mas-baratos-2026';
export const NAVARRA_NOTE_URL = 'https://orain.eus/es/actualidad/economia/2026/09/25/cav-navarra-las-comunidades-mas-caras-realizar-la-compra/';

export const CHAIN_NAMES: Record<ChainId, string> = {
  aldi: 'ALDI', lidl: 'Lidl', eroski: 'EROSKI', carrefour: 'Carrefour', mercadona: 'Mercadona', dia: 'DIA', alcampo: 'Alcampo', bm: 'BM', bonarea: 'bonÀrea',
};

/** Idea clave de la zona (estudio OCU 2026, recogido por Orain/EITB). */
export const AREA_SUMMARY = {
  text: 'En Navarra y el País Vasco la compra sale un 4 % más cara que en las comunidades más baratas. Las cadenas más baratas de la zona son Family Cash, Alcampo, Supeco, Lidl, Mercadona y ALDI.',
  source: 'OCU 2026, según Orain/EITB',
  url: NAVARRA_NOTE_URL,
};

// ---------- perfiles de cadena ----------

export type WeeklySource = 'automatica' | 'sin-fuente' | 'no-hace-folletos';

export interface ChainProfile {
  chain: ChainId;
  /** Resumen en una línea. */
  summary: string;
  strengths: string[];
  weaknesses: string[];
  /** ¿Puede la aplicación leer sus ofertas semanales sola? */
  weekly: WeeklySource;
  weeklyNote: string;
}

export const CHAIN_PROFILES: Record<ChainId, ChainProfile> = {
  aldi: {
    chain: 'aldi', summary: 'Descuento con marca propia y ofertas semanales fuertes en frescos.',
    strengths: ['Bajó precios en 2026: −1,4 % la cesta general y −2,9 % los frescos, la mayor bajada en frescos del estudio OCU.',
      'Ofertas semanales de fruta, verdura y carne, con el mismo precio en toda la Península.'],
    weaknesses: ['Surtido más corto: menos marcas de fabricante entre las que elegir.'],
    weekly: 'automatica', weeklyNote: 'Ofertas leídas automáticamente de aldi.es.',
  },
  lidl: {
    chain: 'lidl', summary: 'La cadena que más ha mejorado en el ranking de 2026.',
    strengths: ['En el estudio OCU 2026 es la opción más barata en 60 localidades, frente a 18 el año anterior.',
      'Bajó un 4,7 % la cesta económica y un 1,2 % los frescos.'],
    weaknesses: ['Muchas ofertas exigen la app Lidl Plus (gratuita).', 'Surtido más corto que un hipermercado.'],
    weekly: 'automatica', weeklyNote: 'Ofertas leídas automáticamente de lidl.es, con precio de tu provincia.',
  },
  mercadona: {
    chain: 'mercadona', summary: 'Precio estable todo el año, sin depender de ofertas.',
    strengths: ['Bajó un 5,6 % la cesta económica y duplicó las localidades donde es la opción más barata (OCU 2026).',
      'Su marca propia (Hacendado, Deliplus, Bosque Verde) cubre casi toda la compra.'],
    weaknesses: ['No hace folletos ni ofertas semanales: no hay oportunidades puntuales que aprovechar.'],
    weekly: 'no-hace-folletos', weeklyNote: 'No publica ofertas semanales: su política es mantener el precio estable.',
  },
  alcampo: {
    chain: 'alcampo', summary: 'Hipermercado entre los más baratos de España, con gran surtido.',
    strengths: ['Índice 103 en el estudio OCU 2026, a solo tres puntos de la cadena más barata. Es de las más baratas de Navarra y el País Vasco.',
      'Gran surtido, también de marcas de fabricante.'],
    weaknesses: ['Sus frescos subieron un 6,6 %, la mayor subida entre las cadenas del estudio.',
      'Su ventaja es «menos firme» que otros años, según la OCU.'],
    weekly: 'sin-fuente', weeklyNote: 'Su web no permite leer las ofertas automáticamente.',
  },
  carrefour: {
    chain: 'carrefour', summary: 'Hipermercado con muchas promociones; el precio depende mucho del formato.',
    strengths: ['Carrefour Market bajó un 12,4 % la cesta económica, la mayor bajada del estudio OCU 2026.',
      'Promociones frecuentes (2.ª unidad, 3x2) y Club Carrefour.'],
    weaknesses: ['Carrefour Express (proximidad) tuvo la mayor subida en marcas de fabricante (+6,1 %): no conviene para la compra grande.'],
    weekly: 'sin-fuente', weeklyNote: 'Su web bloquea la lectura automática de ofertas.',
  },
  eroski: {
    chain: 'eroski', summary: 'Cooperativa muy presente en Navarra, con folleto quincenal y Club EROSKI.',
    strengths: ['Folleto quincenal y descuentos personalizados con la tarjeta Club EROSKI.'],
    weaknesses: ['Eroski Center tuvo la segunda mayor subida en frescos (+6,3 %, OCU 2026).'],
    weekly: 'sin-fuente', weeklyNote: 'Su folleto no se puede leer automáticamente como datos.',
  },
  dia: {
    chain: 'dia', summary: 'Proximidad con descuentos personalizados en Club Dia.',
    strengths: ['Cupones y descuentos en la app Club Dia.'],
    weaknesses: ['El resumen público del estudio OCU 2026 no da datos de DIA.'],
    weekly: 'sin-fuente', weeklyNote: 'Su web bloquea la lectura automática de ofertas.',
  },
  bm: {
    chain: 'bm', summary: 'Supermercado de proximidad; en 2026 fue la gran cadena que más subió.',
    strengths: ['Tiendas de proximidad, cómodas para compras pequeñas.'],
    weaknesses: ['BM Urban tuvo la mayor subida de las grandes cadenas: +5,1 % la cesta general y +6,5 % la económica. Fue una de las dos que subió por encima de la inflación (OCU 2026).'],
    weekly: 'sin-fuente', weeklyNote: 'Sin una fuente de ofertas que se pueda leer automáticamente.',
  },
  bonarea: {
    chain: 'bonarea', summary: 'Produce y vende su propia carne y charcutería, sin intermediarios.',
    strengths: ['Elabora buena parte de lo que vende (carne, charcutería, lácteos), con marca propia.'],
    weaknesses: ['Pocas tiendas fuera de Cataluña, Aragón y su entorno.', 'El resumen público del estudio OCU 2026 no da datos de bonÀrea.'],
    weekly: 'sin-fuente', weeklyNote: 'Sin una fuente de ofertas que se pueda leer automáticamente.',
  },
};

// ---------- dónde conviene comprar qué ----------

export interface CategoryPick { chain: ChainId; why: string }
export interface CategoryGuide {
  id: Exclude<OfferCategory, 'otros'>;
  label: string;
  /** Respuesta corta: dónde mirar primero. */
  answer: string;
  picks: CategoryPick[];
  /** Qué evitar, si hay datos para decirlo. */
  avoid: string | null;
  /** Dato o consejo práctico con fuente. */
  tip: string;
}

export const CATEGORY_GUIDE: CategoryGuide[] = [
  {
    id: 'basicos', label: 'Aceite, arroz, pasta y despensa',
    answer: 'La marca propia de Mercadona, Lidl, ALDI o Alcampo.',
    picks: [
      { chain: 'mercadona', why: 'Precio estable y la mayor bajada de cesta económica entre las grandes (−5,6 %).' },
      { chain: 'lidl', why: 'Cesta económica −4,7 % y la más barata en 60 localidades.' },
      { chain: 'alcampo', why: 'Entre las cadenas más baratas (índice 103), también en marcas de fabricante.' },
      { chain: 'aldi', why: 'Marca propia y ofertas semanales de despensa.' },
    ],
    avoid: 'La compra grande en tiendas de proximidad: Carrefour Express (+6,1 % en marcas) y BM Urban (+6,5 % en cesta económica) fueron las que más subieron.',
    tip: 'La marca propia subió un 0,8 % en un año y la de fabricante un 2 % (OCU 2026). Compara siempre el precio por kilo o litro.',
  },
  {
    id: 'cafe-desayunos', label: 'Café, leche, chocolate y desayunos',
    answer: 'Marca propia en el día a día; marcas de fabricante solo con promociones de 2.ª unidad.',
    picks: [
      { chain: 'mercadona', why: 'Marca propia amplia a precio estable.' },
      { chain: 'aldi', why: 'Promociones frecuentes de 2.ª unidad en café y cápsulas en su folleto semanal.' },
      { chain: 'lidl', why: 'Marca propia y ofertas semanales.' },
    ],
    avoid: null,
    tip: 'Desde 2021 el café ha subido un 142 % y el chocolate con leche un 101 % (OCU 2026): aquí es donde más se nota elegir bien.',
  },
  {
    id: 'fruta-verdura', label: 'Fruta y verdura',
    answer: 'ALDI y Lidl, que bajaron sus frescos y tienen ofertas semanales.',
    picks: [
      { chain: 'aldi', why: 'Frescos −2,9 % en un año, la mayor bajada del estudio, y ofertas de fruta y verdura cada semana.' },
      { chain: 'lidl', why: 'Frescos −1,2 % y ofertas semanales de fruta y verdura.' },
    ],
    avoid: 'Alcampo (+6,6 %) y Eroski Center (+6,3 %) fueron los que más subieron en frescos.',
    tip: 'En un año, los tomates subieron un 33 % y los limones un 25 %; los plátanos de Canarias bajaron un 23 % (OCU 2026). Compra lo de temporada y lo que vayáis a consumir esa semana.',
  },
  {
    id: 'carne-pescado', label: 'Carne, pescado y congelados',
    answer: 'Ofertas semanales de ALDI y Lidl para congelar; bonÀrea para carne, si hay tienda cerca.',
    picks: [
      { chain: 'aldi', why: 'Frescos a la baja y ofertas semanales de carne y pescado.' },
      { chain: 'lidl', why: 'Ofertas semanales de carne y pescado, con precio de tu provincia.' },
      { chain: 'bonarea', why: 'Vende su propia carne, sin intermediarios.' },
    ],
    avoid: null,
    tip: 'En un año, el pescado subió un 8,6 % y la carne un 3,7 % (OCU 2026). Cuando baje el precio por kilo, compra en cantidad y congela en raciones.',
  },
  {
    id: 'limpieza-higiene', label: 'Limpieza, higiene y hogar',
    answer: 'Marca propia de los descuentos; las marcas de fabricante, con 2.ª unidad o 3x2.',
    picks: [
      { chain: 'aldi', why: 'Muchas promociones de 2.ª unidad en droguería e higiene.' },
      { chain: 'lidl', why: 'Marca propia barata y ofertas semanales.' },
      { chain: 'carrefour', why: 'Promociones 3x2 y de 2.ª unidad en marcas de fabricante.' },
    ],
    avoid: null,
    tip: 'No caduca: compra en cantidad cuando haya promoción. Compara el precio por lavado, litro o rollo, no por envase.',
  },
];

export const CATEGORY_LABEL: Record<OfferCategory, string> = {
  basicos: 'despensa', 'cafe-desayunos': 'café y desayunos', 'fruta-verdura': 'fruta y verdura',
  'carne-pescado': 'carne y pescado', 'limpieza-higiene': 'limpieza e higiene', otros: 'otros productos',
};

// ---------- ofertas: petición, respuesta y conclusiones ----------

export const OFFERS_ENDPOINT = '/api/offers';
export const offersUrl = (province: string) => `${OFFERS_ENDPOINT}?province=${encodeURIComponent(province)}`;

/** Provincia de la zona elegida (para el precio provincial de Lidl). Con GPS, solo si la comunidad es uniprovincial. */
export function provinceOf(location: ShopLocation, area: readonly AreaStore[] | null): string {
  if (location.kind === 'locality') return localityById(location.id)?.expect.province ?? DEFAULT_PROVINCE;
  if (location.kind === 'place') return PROVINCES[location.place.province] ? location.place.province : DEFAULT_PROVINCE;
  const region = area?.find(s => s.region)?.region ?? null;
  return (region && provinceOfRegion(region)) ?? DEFAULT_PROVINCE;
}

function provinceOfRegion(region: RegionCode): string | null {
  if (!UNIPROVINCIAL.includes(region)) return null;
  return Object.keys(PROVINCES).find(k => PROVINCES[k].region === region) ?? null;
}

export interface SourceStatus { chain: OfferChain; ok: boolean; fetchedAt: string | null; url: string }
export interface OffersResponse { province: string; provinceName: string; sources: SourceStatus[]; offers: WeeklyOffer[] }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isStr = (v: unknown, max = 200) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNullStr = (v: unknown, max = 200) => v === null || isStr(v, max);
const isCents = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1_000_000;
const OFFICIAL = /^https:\/\/www\.(aldi|lidl)\.es\//;

function validOffer(o: unknown): o is WeeklyOffer {
  if (!o || typeof o !== 'object') return false;
  const x = o as Record<string, unknown>;
  return isStr(x.id) && (x.chain === 'aldi' || x.chain === 'lidl') && isStr(x.title) && isNullStr(x.brand) && isNullStr(x.format)
    && isCents(x.priceCents) && (x.previousCents === null || isCents(x.previousCents))
    && (x.discountPct === null || (typeof x.discountPct === 'number' && x.discountPct >= 0 && x.discountPct < 100))
    && isNullStr(x.promo, 60) && typeof x.multiUnit === 'boolean' && (x.condition === 'ninguna' || x.condition === 'lidl-plus')
    && OFFER_CATEGORIES.includes(x.category as OfferCategory) && typeof x.validFrom === 'string' && DAY.test(x.validFrom)
    && typeof x.validUntil === 'string' && DAY.test(x.validUntil) && x.validFrom <= x.validUntil
    && typeof x.url === 'string' && OFFICIAL.test(x.url) && x.url.startsWith(`https://www.${x.chain}.es/`)
    && isStr(x.scope, 60) && typeof x.reference === 'boolean';
}

/** Valida la respuesta de /api/offers; descarta las ofertas mal formadas. null si la estructura no es la esperada. */
export function parseOffersResponse(body: unknown): OffersResponse | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.province !== 'string' || !Array.isArray(b.sources) || !Array.isArray(b.offers)) return null;
  const sources = b.sources.filter((s): s is SourceStatus => !!s && typeof s === 'object'
    && ((s as SourceStatus).chain === 'aldi' || (s as SourceStatus).chain === 'lidl') && typeof (s as SourceStatus).ok === 'boolean');
  return { province: b.province, provinceName: typeof b.provinceName === 'string' ? b.provinceName : '', sources, offers: b.offers.filter(validOffer) };
}

/** Vuelve a filtrar por fecha en el móvil: si la pantalla sigue abierta, una oferta que caduca desaparece. */
export function stillValid(offers: readonly WeeklyOffer[], nowMs: number): WeeklyOffer[] {
  const today = madridDay(nowMs);
  return offers.filter(o => o.validFrom <= today && o.validUntil >= today);
}

/** Frases de conclusión: en qué destaca cada cadena esta semana (al menos 3 ofertas en una categoría cotidiana, alimentación primero). */
export function weekInsights(offers: readonly WeeklyOffer[], max = 3): string[] {
  const order: OfferCategory[] = ['fruta-verdura', 'carne-pescado', 'basicos', 'cafe-desayunos', 'limpieza-higiene'];
  // Primero la compra de alimentación; dentro de cada categoría, la cadena con más ofertas.
  return weekByCategory(offers).filter(c => c.category !== 'otros' && c.count >= 3)
    .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || b.count - a.count).slice(0, max).map(c =>
    `${CHAIN_NAMES[c.chain]} destaca esta semana en ${CATEGORY_LABEL[c.category]}: ${c.count} ofertas${c.bestPct ? `, hasta −${c.bestPct} %` : ''}.`);
}

/** Resumen de la semana para una categoría de la guía. */
export function categoryWeek(offers: readonly WeeklyOffer[], category: OfferCategory): CategoryWeek[] {
  return weekByCategory(offers).filter(c => c.category === category);
}

/** Mejores ofertas de una categoría (máximo 3). */
export function topInCategory(offers: readonly WeeklyOffer[], category: OfferCategory, max = 3): WeeklyOffer[] {
  return offers.filter(o => o.category === category && (o.discountPct ?? 0) > 0)
    .sort((a, b) => (b.discountPct ?? 0) - (a.discountPct ?? 0) || a.priceCents - b.priceCents).slice(0, max);
}
