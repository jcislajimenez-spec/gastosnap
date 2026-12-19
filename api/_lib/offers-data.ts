// Compras R3: ofertas semanales leídas automáticamente de las webs oficiales de ALDI y Lidl. Lógica pura y probada.
//
// Fuentes (públicas, sin clave): la página de ofertas de ALDI (www.aldi.es/ofertas.html, precios de la Península)
// y la de ofertas semanales de Lidl (www.lidl.es, precios por provincia). Ambas incluyen en el HTML los datos
// estructurados de cada producto: precio, precio anterior, promoción y fechas de vigencia. Aquí solo se leen esos
// datos; no se calcula ni se inventa ningún precio. Lo que no encaje con lo esperado se descarta.
//
// Solo cuentan como oferta los productos con una rebaja publicada por la propia cadena (precio anterior mayor o
// promoción del tipo «2.ª unidad»). El bazar (ropa, hogar, herramientas) no se incluye.

import { PROVINCES } from './stores-data.js';

export type OfferChain = 'aldi' | 'lidl';
export type OfferCategory = 'fruta-verdura' | 'carne-pescado' | 'basicos' | 'cafe-desayunos' | 'limpieza-higiene' | 'otros';
export const OFFER_CATEGORIES: OfferCategory[] = ['fruta-verdura', 'carne-pescado', 'basicos', 'cafe-desayunos', 'limpieza-higiene', 'otros'];

export interface WeeklyOffer {
  id: string;
  chain: OfferChain;
  title: string;
  brand: string | null;
  /** Formato publicado por la cadena («1 kg», «pack de 6»…). */
  format: string | null;
  /** Precio que se paga por una unidad (en promociones de varias unidades, el precio medio por unidad). */
  priceCents: number;
  /** Precio anterior publicado por la cadena; null si no lo publica. */
  previousCents: number | null;
  /** Rebaja sobre el precio anterior, en %, redondeada hacia abajo; null si no hay precio anterior. */
  discountPct: number | null;
  /** Texto de la promoción tal como lo publica la cadena («2ª ud al -50%», «2x1 €»…). */
  promo: string | null;
  /** true si el precio es la media al comprar varias unidades (2.ª unidad, 2x1…). */
  multiUnit: boolean;
  condition: 'ninguna' | 'lidl-plus';
  category: OfferCategory;
  /** Días naturales en hora peninsular, AAAA-MM-DD. */
  validFrom: string;
  validUntil: string;
  url: string;
  /** Ámbito del precio: «Península» (ALDI) o la provincia de Lidl. */
  scope: string;
  /** true si el precio de Lidl es el de otra provincia (no hay precio publicado para la elegida). */
  reference: boolean;
}

export const ALDI_URL = 'https://www.aldi.es/ofertas.html';
export const LIDL_URL = 'https://www.lidl.es/c/store/ofertas-semanales/a10089449';
export const DEFAULT_PROVINCE = 'ES-NA';

// ---------- utilidades ----------

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const madridFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Día natural (AAAA-MM-DD) en hora peninsular. */
export function madridDay(ms: number): string { return madridFmt.format(new Date(ms)); }

export const normalizeText = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const cents = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 10_000 ? Math.round(v * 100) : null;

const cleanText = (v: unknown, max = 120): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/<[^>]*>/g, ' ').replace(/[®™]/g, '').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

function discount(price: number, previous: number | null): number | null {
  if (previous === null || previous <= price) return null;
  return Math.floor(((previous - price) / previous) * 100);
}

const MULTI_RE = /(\d)\s*[ªa]\s*(ud|unidad)|\b\d\s*x\s*\d|\b2x1\b|3x2/i;

// ---------- categorías ----------

const KW: [OfferCategory, RegExp][] = [
  ['otros', /\b(cerveza|vino|cava|champan|licor|vermouth|vermut|whisky|ginebra|ron|sidra|tonica|refresco)\b/],
  ['limpieza-higiene', /\b(lejia|detergente|suavizante|lavavajillas|friegasuelos|limpia\w*|papel higienico|papel de cocina|servilleta\w*|film|aluminio|bolsas? de basura|champu|gel|desodorante|dentifric\w*|pasta dental|cepillo de dientes|panal\w*|toallitas?|compresas?|jabon|wc|mascarilla capilar|crema (facial|corporal|de manos)|colonia)\b/],
  ['cafe-desayunos', /\b(cafe|capsulas?|leche|cacao|cereales?|galletas?|magdalenas?|tostadas|mermelada|infusion\w*|colacao|batido|bebida vegetal|zumo)\b/],
  ['basicos', /\b(tomate frito|atun|conservas?|caldo)\b/],
  ['carne-pescado', /\b(pollo|pechugas?|cerdo|lomo|ternera|vacuno|cordero|pavo|hamburguesas?|burger|carne|salchichas?|longaniza|costillas?|solomillo|chuletas?|albondigas?|merluza|salmon|bacalao|langostinos?|gambas?|gambon\w*|calamar\w*|rabas|pescado|marisco|mejillon\w*|sepia|dorada|lubina|kebab|delicias del mar)\b/],
  ['fruta-verdura', /\b(naranjas?|mandarinas?|manzanas?|peras?|platanos?|uvas?|kiwis?|limon\w*|aguacates?|tomates?|lechugas?|iceberg|pepinos?|pimientos?|cebollas?|patatas?|zanahorias?|berenjenas?|calabac\w*|brocoli|coliflor|alcachofas?|setas?|champi\w*|melon|sandia|pina|fresas?|cerezas?|caquis?|frutas?|verduras?|ensalada|granada|puerros?|judias verdes)\b/],
  ['basicos', /\b(aceite|arroz|pasta|macarron\w*|espaguetis?|legumbres?|garbanzos?|lentejas?|alubias?|harina|azucar|huevos?|pan|barra|yogur\w*|mantequilla)\b/],
];

/** Categoría por el nombre del producto; null si no se reconoce. */
export function categoryByName(title: string): OfferCategory | null {
  const t = normalizeText(title);
  for (const [cat, re] of KW) if (re.test(t)) return cat;
  return null;
}

const ALDI_LVL0: Record<string, OfferCategory> = {
  'fruta y verdura': 'fruta-verdura', 'carne fresca': 'carne-pescado', pescado: 'carne-pescado',
  despensa: 'basicos', 'lacteos y huevos': 'basicos', 'panaderia y bolleria': 'basicos',
  'cafe, cacao e infusiones': 'cafe-desayunos', 'limpieza y hogar': 'limpieza-higiene', 'cuidado personal': 'limpieza-higiene',
};

/** ALDI: categoría de su web; sin categoría de alimentación ni droguería (bazar) → null. */
export function aldiCategory(lvl0: string | null, title: string): OfferCategory | null {
  if (!lvl0) return null;
  const l = normalizeText(lvl0);
  if (l.startsWith('bebidas')) return 'otros';
  const base = ALDI_LVL0[l];
  const byName = categoryByName(title);
  if (base === 'basicos' && byName === 'cafe-desayunos') return byName;
  if (base) return base;
  // Congelados, bebidas, quesos, aperitivos, gourmet…: por el nombre si es reconocible; si no, «otros».
  return byName ?? 'otros';
}

/** Lidl: «F+V» es fruta y verdura; «Food», por el nombre; cualquier otra categoría es bazar → null. */
export function lidlCategory(category: string | null, title: string): OfferCategory | null {
  if (!category) return null;
  const c = normalizeText(category);
  if (c === 'f+v') return 'fruta-verdura';
  if (c === 'food' || c === 'drinks' || c === 'drugstore' || c === 'near food') return categoryByName(title) ?? 'otros';
  return null;
}

// ---------- ALDI ----------

const NEXT_DATA_RE = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/;

interface AldiPromo { validFromLocalDate?: unknown; validUntilLocalDate?: unknown; priceValue?: unknown; strikePrice?: { strikePriceValue?: unknown };
  basePrice?: { basePriceAdditionalInformation?: unknown }[]; priceTagLabels?: { promoText1?: unknown } }

/** Ofertas de ALDI (precios de la Península). Lanza un error si la página no tiene la estructura esperada. */
export function parseAldiOffers(html: string): WeeklyOffer[] {
  const m = NEXT_DATA_RE.exec(html);
  if (!m) throw new Error('aldi-sin-datos');
  const nd = JSON.parse(m[1]);
  const api = JSON.parse(nd?.props?.pageProps?.apiData ?? 'null');
  const entry = Array.isArray(api) ? api.find((a: unknown) => Array.isArray(a) && a[0] === 'OFFER_GET') : null;
  const map = entry?.[1]?.res?.algoliaDataMap;
  if (!map || typeof map !== 'object') throw new Error('aldi-sin-ofertas');
  const out: WeeklyOffer[] = [];
  for (const [key, p] of Object.entries(map as Record<string, Record<string, unknown>>)) {
    if (!p || typeof p !== 'object' || p.isRecall === true || p.isAvailable === false) continue;
    const title = cleanText(p.name);
    const slug = typeof p.productSlug === 'string' && /^[a-z0-9-]{3,150}$/.test(p.productSlug) ? p.productSlug : null;
    if (!title || !slug) continue;
    const lvl0 = ((p.hierarchicalCategories as { lvl0?: unknown[] } | undefined)?.lvl0 ?? [])[0];
    const category = aldiCategory(typeof lvl0 === 'string' ? lvl0 : null, title);
    if (!category) continue;
    const promos = Array.isArray(p.promotionPrices) ? p.promotionPrices as AldiPromo[] : [];
    for (const pr of promos) {
      const from = pr.validFromLocalDate, until = pr.validUntilLocalDate;
      if (typeof from !== 'string' || typeof until !== 'string' || !DAY_RE.test(from) || !DAY_RE.test(until) || from > until) continue;
      const shown = cents(pr.priceValue);
      if (shown === null) continue;
      const previous = cents(pr.strikePrice?.strikePriceValue);
      const label = cleanText(pr.priceTagLabels?.promoText1, 40);
      const promo = label && MULTI_RE.test(label) ? label : null;
      const info = cleanText(pr.basePrice?.[0]?.basePriceAdditionalInformation, 200) ?? '';
      // «2.ª unidad»: ALDI muestra el precio de la segunda unidad. Se usa la media de las dos que publica en el texto.
      const two = /1ª unidad a (\d+,\d{2}) €\s*2ª unidad a (\d+,\d{2}) €/i.exec(info);
      const listed = /PVP\/medio (\d+,\d{2}) €/i.exec(info);
      const toCents = (t: string) => Math.round(parseFloat(t.replace(',', '.')) * 100);
      let price = shown;
      if (two) {
        price = Math.round((toCents(two[1]) + toCents(two[2])) / 2);
        if (listed && Math.abs(toCents(listed[1]) - price) > 1) continue; // datos incoherentes
      }
      const multiUnit = !!two || (!!promo && MULTI_RE.test(promo));
      if (multiUnit && !two && previous !== null && shown < previous * 0.75) continue; // promoción sin media publicada: ambigua
      const pct = discount(price, previous);
      if (pct === null && !(promo && MULTI_RE.test(promo))) continue; // sin rebaja publicada
      out.push({
        id: `aldi-${key}-${from}`, chain: 'aldi', title, brand: cleanText(p.brandName, 60), format: cleanText(p.salesUnit, 40),
        priceCents: price, previousCents: previous, discountPct: pct, promo, multiUnit, condition: 'ninguna', category,
        validFrom: from, validUntil: until, url: `https://www.aldi.es/producto/${slug}.html`, scope: 'Península', reference: false,
      });
    }
  }
  return out;
}

// ---------- Lidl ----------

interface LidlPrice { price?: unknown; oldPrice?: unknown; startDate?: unknown; endDate?: unknown; packaging?: { text?: unknown };
  discount?: { deletedPrice?: unknown } }
export interface LidlRegionPrice { priceCents: number; previousCents: number | null; validFrom: string; validUntil: string; plus: boolean; promo: string | null; format: string | null }
export interface LidlItem { id: string; title: string; url: string; category: OfferCategory; regions: Record<string, LidlRegionPrice> }

const GRID_RE = /data-grid-data="([^"]*)"/g;
const decodeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function lidlPrice(v: { price?: LidlPrice; highlightText?: unknown } | undefined, plus: boolean): LidlRegionPrice | null {
  const p = v?.price;
  const price = cents(p?.price);
  if (!p || price === null || typeof p.startDate !== 'string' || typeof p.endDate !== 'string') return null;
  const s = Date.parse(p.startDate), e = Date.parse(p.endDate);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s > e) return null;
  const previous = cents(p.oldPrice) ?? cents(p.discount?.deletedPrice);
  const hl = cleanText(v?.highlightText, 40);
  return { priceCents: price, previousCents: previous, validFrom: madridDay(s), validUntil: madridDay(e), plus,
    promo: hl && MULTI_RE.test(hl) ? hl : null, format: cleanText(p.packaging?.text, 40) };
}

/** Productos de la página de ofertas semanales de Lidl con sus precios por provincia (nombre normalizado de Lidl). */
export function parseLidlItems(html: string): LidlItem[] {
  const out: LidlItem[] = [];
  let m: RegExpExecArray | null;
  let grids = 0;
  GRID_RE.lastIndex = 0;
  while ((m = GRID_RE.exec(html))) {
    grids++;
    let g: Record<string, unknown>;
    try { g = JSON.parse(decodeAttr(m[1])); } catch { continue; }
    const title = cleanText(g.fullTitle ?? g.title);
    const path = typeof g.canonicalPath === 'string' && /^\/p\/[a-z0-9-]+\/p\d+$/.test(g.canonicalPath) ? g.canonicalPath : null;
    const category = title ? lidlCategory(typeof g.category === 'string' ? g.category : null, title) : null;
    if (!title || !path || !category) continue;
    const prices = (g.regionsPrices ?? {}) as Record<string, { currentPrice?: { price?: LidlPrice; highlightText?: unknown }; currentLidlPlusPrice?: { price?: LidlPrice; highlightText?: unknown } }>;
    const regions: Record<string, LidlRegionPrice> = {};
    for (const r of Object.values((g.regionsV2 ?? {}) as Record<string, { regionName?: unknown; regionPriceId?: unknown }>)) {
      if (typeof r?.regionName !== 'string' || typeof r.regionPriceId !== 'string') continue;
      const rp = prices[r.regionPriceId];
      const chosen = lidlPrice(rp?.currentPrice, false) ?? lidlPrice(rp?.currentLidlPlusPrice, true);
      if (chosen) regions[normalizeText(r.regionName)] = chosen;
    }
    if (Object.keys(regions).length) out.push({ id: `lidl-${path.split('/p')[2] ?? path}`, title, url: `https://www.lidl.es${path}`, category, regions });
  }
  if (grids === 0) throw new Error('lidl-sin-datos');
  return out;
}

// Nombres de provincia de Lidl que no coinciden con los de la aplicación.
const LIDL_ALIAS: Record<string, string> = { 'ES-BI': 'vizcaya', 'ES-SS': 'guipuzcoa', 'ES-VI': 'alava', 'ES-PM': 'palma de mallorca', 'ES-BA': 'badajoz' };

export function lidlRegionKey(province: string): string | null {
  const p = PROVINCES[province];
  if (!p) return null;
  return LIDL_ALIAS[province] ?? normalizeText(p.name);
}

/** Ofertas de Lidl para la provincia; si un producto no tiene precio allí, el de Navarra como referencia. */
export function lidlOffersFor(items: readonly LidlItem[], province: string): WeeklyOffer[] {
  const key = lidlRegionKey(province) ?? 'navarra';
  const provinceName = PROVINCES[province]?.name ?? 'Navarra';
  const out: WeeklyOffer[] = [];
  for (const it of items) {
    let rp = it.regions[key];
    let reference = false;
    if (!rp && key !== 'navarra' && it.regions.navarra) { rp = it.regions.navarra; reference = true; }
    if (!rp) continue;
    const pct = discount(rp.priceCents, rp.previousCents);
    if (pct === null && !rp.promo) continue;
    out.push({
      id: `${it.id}-${rp.validFrom}`, chain: 'lidl', title: it.title, brand: null, format: rp.format, priceCents: rp.priceCents,
      previousCents: rp.previousCents, discountPct: pct, promo: rp.promo, multiUnit: !!rp.promo, condition: rp.plus ? 'lidl-plus' : 'ninguna',
      category: it.category, validFrom: rp.validFrom, validUntil: rp.validUntil, url: it.url,
      scope: reference ? 'Navarra' : provinceName, reference,
    });
  }
  return out;
}

// ---------- vigencia y selección ----------

/** Solo las ofertas vigentes hoy (hora peninsular). Una oferta caducada nunca se devuelve. */
export function activeOffers(offers: readonly WeeklyOffer[], nowMs: number): WeeklyOffer[] {
  const today = madridDay(nowMs);
  const seen = new Set<string>();
  return offers.filter(o => {
    if (o.validFrom > today || o.validUntil < today) return false;
    const k = `${o.chain}|${normalizeText(o.title)}|${o.priceCents}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const CATEGORY_WEIGHT: Record<OfferCategory, number> = {
  'fruta-verdura': 8, 'carne-pescado': 8, basicos: 8, 'cafe-desayunos': 6, 'limpieza-higiene': 4, otros: -100,
};
export const MIN_HIGHLIGHT_PCT = 15;

/** Puntuación de interés: rebaja publicada + peso de la categoría (lo cotidiano antes que lo ocasional). */
export function offerScore(o: WeeklyOffer): number {
  const pct = o.discountPct ?? 0;
  return pct + CATEGORY_WEIGHT[o.category] - (o.condition === 'lidl-plus' ? 3 : 0) - (o.reference ? 5 : 0);
}

/** Destacados: pocas ofertas de compra cotidiana con rebaja clara, variadas en categoría y cadena. */
export function pickHighlights(offers: readonly WeeklyOffer[], max = 6): WeeklyOffer[] {
  const pool = offers.filter(o => o.category !== 'otros' && (o.discountPct ?? 0) >= MIN_HIGHLIGHT_PCT)
    .sort((a, b) => offerScore(b) - offerScore(a) || a.priceCents - b.priceCents || a.id.localeCompare(b.id));
  const out: WeeklyOffer[] = [];
  const perCat = new Map<OfferCategory, number>();
  const perChain = new Map<OfferChain, number>();
  for (const o of pool) {
    if (out.length >= max) break;
    if ((perCat.get(o.category) ?? 0) >= 2 || (perChain.get(o.chain) ?? 0) >= Math.ceil(max * 2 / 3)) continue;
    out.push(o);
    perCat.set(o.category, (perCat.get(o.category) ?? 0) + 1);
    perChain.set(o.chain, (perChain.get(o.chain) ?? 0) + 1);
  }
  return out;
}

export interface CategoryWeek { chain: OfferChain; category: OfferCategory; count: number; bestPct: number | null }

/** Ofertas vigentes por cadena y categoría, de más a menos. */
export function weekByCategory(offers: readonly WeeklyOffer[]): CategoryWeek[] {
  const m = new Map<string, CategoryWeek>();
  for (const o of offers) {
    const k = `${o.chain}|${o.category}`;
    const c = m.get(k) ?? { chain: o.chain, category: o.category, count: 0, bestPct: null };
    c.count++;
    if (o.discountPct !== null && (c.bestPct === null || o.discountPct > c.bestPct)) c.bestPct = o.discountPct;
    m.set(k, c);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || (b.bestPct ?? 0) - (a.bestPct ?? 0) || a.chain.localeCompare(b.chain));
}
