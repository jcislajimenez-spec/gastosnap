// Guía de compras (R2.1, ampliada en R2.2 a nueve comercios): datos comprobados a mano y lógica pura.
// No hay actualización automática: cada oferta y cada pista lleva sus fechas y desaparece al caducar.
// Tres niveles: oferta comprobada, referencia orientativa y comercio sin precio reciente (sin importes).
// Fechas en días naturales de la hora peninsular (Europe/Madrid), sea cual sea la zona del móvil.

import {
  PENINSULA, REGIONS, PROVINCES, CHAIN_IDS, isRegionCode, isStoreRadius, localityById, normalizeLocalityQuery, DEFAULT_LOCALITY, DEFAULT_RADIUS,
  LOCALITY_MAX_RESULTS, type ChainId, type RegionCode, type AreaStore, type StorePlace, type StoreRadius, type LocalityHit,
} from '../../api/_lib/stores-data';

/** Día en que se comprobaron los datos de esta guía. */
export const CHECKED_ON = '2026-12-14';
/** EROSKI se revisó por última vez el 13/12/2026 (no se ha vuelto a comprobar). */
const EROSKI_CHECKED_ON = '2026-12-13';

// ---------- cadenas ----------
// Las tiendas concretas no se registran aquí: llegan de /api/stores (OpenStreetMap vía Geoapify) más el catálogo
// local de excepciones (api/_lib/stores-data.ts). Cada oferta declara a qué zona se aplica (coverage).

export type StoreId = ChainId;

export interface Store {
  id: StoreId;
  name: string;
  /** De dónde salen los precios o por qué no hay; breve. */
  priceNote: string;
  /** Lo que la propia cadena publica sobre ofertas, sin valoraciones nuestras. */
  offersNote: string;
  /** Web oficial de la cadena (buscador de tiendas o portada), válida en cualquier localidad. */
  url: string;
  /** Página oficial de su tienda de Tudela (revisada en R2.1); solo se enlaza si la tienda más cercana está en Tudela. */
  tudelaUrl?: string;
}

export const STORES: Record<StoreId, Store> = {
  aldi: {
    id: 'aldi', name: 'ALDI',
    priceNote: 'Precios para la Península publicados en su web; no confirman existencias.',
    offersNote: 'Folleto semanal de lunes a domingo, común a la Península.',
    url: 'https://www.aldi.es/encuentra-tu-supermercado.html',
    tudelaUrl: 'https://www.aldi.es/encuentra-tu-supermercado/encuentra-tu-supermercado/tudela/vial-transversal-2-s%2Fn/3604779.html',
  },
  lidl: {
    id: 'lidl', name: 'Lidl',
    priceNote: 'Precios para Navarra publicados en su web; no confirman existencias.',
    offersNote: 'Ofertas de lunes y viernes en su folleto; cupones en la app Lidl Plus.',
    url: 'https://www.lidl.es/',
    tudelaUrl: 'https://www.lidl.es/s/es-ES/tiendas/tudela/ctra-zaragoza-km-97/',
  },
  eroski: {
    id: 'eroski', name: 'EROSKI',
    priceNote: 'Solo la portada del folleto de EROSKI Tudela tiene precios legibles.',
    offersNote: 'Folleto de hipermercado quincenal y folletos especiales en la página de cada tienda.',
    url: 'https://www.eroski.es/',
    tudelaUrl: 'https://www.eroski.es/localizador-de-tiendas/hipermercado/navarra/tudela/eroski-tudela/',
  },
  carrefour: {
    id: 'carrefour', name: 'Carrefour',
    priceNote: 'Su web no permite consultar precios de forma reutilizable.',
    offersNote: 'Promociones y folletos de cada tienda en su página.',
    url: 'https://www.carrefour.es/',
    tudelaUrl: 'https://www.carrefour.es/tiendas-carrefour/hipermercados/carrefour/tudela.aspx',
  },
  mercadona: {
    id: 'mercadona', name: 'Mercadona',
    offersNote: 'No funciona por folletos: precios habituales en su tienda online.',
    priceNote: 'Su web no ofrece precios de forma reutilizable.', url: 'https://www.mercadona.es/',
  },
  dia: {
    id: 'dia', name: 'DIA',
    offersNote: 'Folletos y ofertas Club DIA en su web.',
    priceNote: 'Su web bloquea las consultas automáticas.', url: 'https://www.dia.es/',
  },
  alcampo: {
    id: 'alcampo', name: 'Alcampo',
    offersNote: 'Folletos y compra online en su web.',
    priceNote: 'Precios solo en su tienda online; sin comprobar.', url: 'https://www.alcampo.es/',
  },
  bm: {
    id: 'bm', name: 'BM Supermercados',
    offersNote: 'Folletos en su web.',
    priceNote: 'Sin folleto comprobado para una tienda de la zona.', url: 'https://www.bmsupermercados.es/',
  },
  bonarea: {
    id: 'bonarea', name: 'bonÀrea',
    offersNote: 'Tiendas y compra online en su web.',
    priceNote: 'Sin precios comprobados.', url: 'https://www.bonarea.com/es/',
  },
};

/** Orden de presentación: primero las cadenas con precios comprobables. */
export const STORE_ORDER: StoreId[] = CHAIN_IDS;

// ---------- categorías y orientación ----------

export type CategoryId = 'basicos' | 'carne-pescado' | 'cafe-desayunos' | 'fruta-verdura' | 'limpieza-higiene' | 'especiales';

export interface Category {
  id: CategoryId;
  label: string;
  /** Dónde merece la pena mirar. */
  where: string;
  /** Qué tipo de productos u ofertas buscar. */
  what: string;
  /** Qué condiciones comprobar. */
  check: string;
  /** ¿Desplazarse expresamente o aprovechar una visita habitual? */
  trip: string;
  stores: StoreId[];
}

// Orientación práctica, sin afirmar que una cadena sea más barata o mejor: no hay datos que lo demuestren.
export const CATEGORIES: Category[] = [
  {
    id: 'basicos',
    label: 'Básicos de alimentación',
    where: 'Los folletos semanales de ALDI y Lidl (cambian cada lunes) y el folleto quincenal de EROSKI.',
    what: 'Despensa que se guarda bien: aceite, legumbres, pasta, arroz, conservas. Compara marca propia y de fabricante por precio por kilo o litro.',
    check: 'Precio por kg o litro, no solo el precio del envase. Si la oferta exige app o tarjeta, o es de segunda unidad.',
    trip: 'Aprovecha la visita habitual. Antes de ir a propósito, suma el coste del viaje y compra solo lo que vayáis a usar.',
    stores: ['aldi', 'lidl', 'eroski', 'carrefour'],
  },
  {
    id: 'carne-pescado',
    label: 'Carne y pescado',
    where: 'Las secciones de carne y pescado de los folletos semanales, y los folletos de EROSKI y Carrefour.',
    what: 'Piezas que se puedan congelar en raciones cuando el precio por kilo baja.',
    check: 'En piezas «aprox.» el importe final depende del peso: mira el precio por kilo. Fecha de caducidad si piensas congelar.',
    trip: 'Aprovecha la visita habitual. Si la oferta está en otra tienda, cuenta el viaje y la cantidad que de verdad vais a congelar.',
    stores: ['aldi', 'lidl', 'eroski', 'carrefour'],
  },
  {
    id: 'cafe-desayunos',
    label: 'Café y desayunos',
    where: 'Folletos semanales y de quincena; el café, la leche y los cereales aguantan bien en casa.',
    what: 'Formatos grandes o packs de lo que ya consumís.',
    check: 'Precio por kg o litro del pack frente al envase suelto. Una promoción de segunda unidad solo ahorra si vais a consumir las dos.',
    trip: 'Aprovecha la visita habitual. Un pack grande solo compensa si lo vais a consumir antes de que caduque.',
    stores: ['aldi', 'lidl', 'eroski', 'carrefour'],
  },
  {
    id: 'fruta-verdura',
    label: 'Fruta y verdura',
    where: 'ALDI publica cada semana sus ofertas de fruta y verdura; Lidl, en su folleto de lunes y viernes.',
    what: 'Producto de temporada: en invierno, cítricos, brócoli, alcachofa.',
    check: 'Precio por kilo y si es a granel o en malla. El producto fresco dura poco: compra lo que vayáis a consumir esa semana.',
    trip: 'Aprovecha la visita habitual. Un viaje solo por fruta añade coste y la fruta dura poco: compra lo de la semana.',
    stores: ['aldi', 'lidl', 'eroski', 'carrefour'],
  },
  {
    id: 'limpieza-higiene',
    label: 'Limpieza e higiene',
    where: 'Folletos de hipermercado (EROSKI, Carrefour) y semanales (ALDI, Lidl).',
    what: 'Productos que no caducan pronto: detergente, papel, gel. Se puede comprar en cantidad cuando hay oferta.',
    check: 'Precio por lavado, litro o rollo. En «2.ª unidad» o «3×2», calcula el precio por unidad del total que te llevas.',
    trip: 'Aprovecha la visita habitual. Comprar más por un descuento solo ahorra si lo ibais a gastar igualmente.',
    stores: ['eroski', 'carrefour', 'aldi', 'lidl'],
  },
  {
    id: 'especiales',
    label: 'Compras especiales y celebraciones',
    where: 'Folletos especiales de temporada (Navidad, encargos, lotes) en la página de cada tienda.',
    what: 'Encargos con antelación y productos de fiesta comparando precio por kilo.',
    check: 'Plazos de encargo y horarios especiales (Carrefour Tudela cierra a las 19:00 el 24 y el 31 de diciembre). Un vale para otra compra no es un ahorro inmediato.',
    trip: 'Agrupa lo de la celebración en las visitas que ya tengáis previstas y cuenta el coste de cada viaje extra.',
    stores: ['eroski', 'carrefour', 'aldi', 'lidl'],
  },
];

// ---------- ofertas y pistas ----------

export interface Offer {
  id: string;
  store: StoreId;
  /** Tienda o zona a la que se aplica el precio, tal como lo indica la fuente. */
  zone: string;
  category: CategoryId;
  product: string;
  /** null si la fuente no indica marca (habitual en fruta y verdura). */
  brand: string | null;
  format: string;
  /** Precio anunciado, en céntimos. */
  priceCents: number;
  /** Precio por unidad de referencia, en céntimos; null si no corresponde. */
  unitPriceCents: number | null;
  unit: 'kg' | 'l' | 'ud' | null;
  /** Precio anterior que publica la cadena, en céntimos; no es un ahorro garantizado. */
  previousCents: number | null;
  validFrom: string;   // AAAA-MM-DD, inclusive
  validUntil: string;  // AAAA-MM-DD, inclusive
  sourceUrl: string;
  conditions: string;
  checkedOn: string;
  /** comprobada: producto, precio, condiciones y vigencia contrastados en la fuente oficial.
   *  orientativa: precio publicado con fuente y fecha, sin confirmación para una tienda concreta. */
  confidence: 'comprobada' | 'orientativa';
  /** Cantidad inequívoca del envase (g, ml o unidades) para comprobar el precio normalizado; null si es aproximada. */
  quantity: { amount: number; base: 'g' | 'ml' | 'ud' } | null;
  /** ninguna; app (precio con Lidl Plus: previousCents es el precio sin la app); segunda-unidad (precio de la 1.ª). */
  condition: 'ninguna' | 'app' | 'segunda-unidad';
  /** Producto de compra habitual (no capricho): sirve para ordenar, no para afirmar que es buena oferta. */
  habitual: boolean;
  /** Productos equivalentes comparables por precio normalizado comparten esta clave. */
  equivalence: string | null;
  /** Solo con condition 'segunda-unidad': descuento anunciado de la 2.ª unidad, su importe publicado y si admite
   *  combinar productos distintos (entonces el importe real depende de la combinación elegida). */
  secondUnit: { discountPct: number; priceCents: number; combinable: boolean } | null;
  /** Zona en la que se aplica el precio; solo se muestra si hay una tienda de la cadena en la zona elegida. */
  coverage: Coverage;
}

/** Zona a la que se aplica un precio: comunidades (ISO 3166-2) o municipios concretos (en minúsculas, sin tildes). */
/**
 * Dónde vale un precio: comunidades, municipios o tiendas concretas del catálogo local (ids «cat-…» con ficha oficial).
 * `stores: []` = precio de una tienda concreta que aún no está identificada: no se asigna a ningún establecimiento.
 */
export type Coverage = { regions: readonly RegionCode[] } | { municipalities: readonly string[] } | { stores: readonly string[] };

export interface Lead {
  id: string;
  store: StoreId;
  coverage: Coverage;
  categories: CategoryId[];
  title: string;
  validFrom: string;
  validUntil: string;
  sourceUrl: string;
  note: string;
}

// Ofertas comprobadas en las fichas oficiales (una URL estable por producto).
// ALDI: Especial XXL (12 al 15/12) y folleto semanal (14 al 20/12), precios de la Península; leídos el 14/12/2026 de la
// página pública de ofertas, con precio, formato, precio unitario y vigencia contrastados (sin ninguna inconsistencia).
// Lidl: precios para Navarra, del 14 al 20/12 (algunas al 21); vistos el 13/12 y reconfirmados el 14/12 en cada ficha.
// EROSKI: portada del folleto Hiper quincenal (tiendas adheridas, sin confirmar Tudela): solo referencia orientativa.
const ALDI = (slug: string) => `https://www.aldi.es/producto/${slug}.html`;
const LIDL = (path: string) => `https://www.lidl.es/p/${path}`;
const EROSKI_FOLLETO = 'https://folletos.eroski.es/eroski/hipermercados/hiper/esp/web-1qdiciembre2026esperoski-folleto-eroski-hiper-quincenal/';
type OfferData = Omit<Offer, 'checkedOn' | 'zone' | 'confidence' | 'secondUnit'> & Partial<Pick<Offer, 'zone' | 'confidence' | 'secondUnit' | 'checkedOn'>>;
const g = (amount: number) => ({ amount, base: 'g' as const });
const ml = (amount: number) => ({ amount, base: 'ml' as const });
const ud = (amount: number) => ({ amount, base: 'ud' as const });
const PEN: Coverage = { regions: PENINSULA };
const NAVARRA: Coverage = { regions: ['ES-NC'] };
// Los precios de EROSKI salen del folleto Hiper publicado para el hipermercado EROSKI Tudela (Ctra. Zaragoza s/n).
// Solo valen en ese hipermercado, que todavía no está identificado con ficha oficial y coordenadas comprobadas en el
// catálogo local: hasta entonces no se asignan a ninguna tienda (ni a un EROSKI City ni a otro EROSKI de Tudela).
// Cuando exista la ficha, su id «cat-…» va aquí.
const EROSKI_HIPER_TUDELA: Coverage = { stores: [] };
// Los folletos se muestran como referencia separada (un enlace, sin precios atribuidos a una tienda) si en la zona
// hay algún EROSKI de Tudela.
const EROSKI_FOLLETO_TUDELA: Coverage = { municipalities: ['tudela'] };
const XXL = { validFrom: '2026-12-12', validUntil: '2026-12-15', zone: 'Península', coverage: PEN, condition: 'ninguna' as const, equivalence: null };
const LIDL_WEEK = { validFrom: '2026-12-14', validUntil: '2026-12-20', zone: 'Navarra', coverage: NAVARRA, equivalence: null };
const LIDL_PLUS = 'Precio con la app Lidl Plus (gratuita). Sin la app se paga el precio indicado como «sin Lidl Plus».';
const ALDI_NOTE = 'Especial XXL. Precio anterior según ALDI.';
const ALDI_WEEK = { validFrom: '2026-12-14', validUntil: '2026-12-20', zone: 'Península', coverage: PEN, condition: 'ninguna' as const, equivalence: null };
const ALDI_WEEK_NOTE = 'Folleto semanal de ALDI. Precio anterior según ALDI.';
const ALDI_WEEK_PLAIN = 'Folleto semanal de ALDI.';
/** Piezas de peso aproximado: el importe final depende del peso; se cita el precio por kilo que publica ALDI. */
const aprox = (perKg: string, prev: boolean) => `${perKg} €/kg según ALDI; pieza de peso aproximado: el importe final depende del peso. ${prev ? ALDI_WEEK_NOTE : ALDI_WEEK_PLAIN}`;
const LIDL_NOTE = 'Precio anterior según Lidl.';

const DATA: OfferData[] = [
  // ---- ALDI (comprobadas) ----
  { ...XXL, id: 'aldi-atun-xxl', store: 'aldi', category: 'basicos', product: 'Atún en aceite de girasol', brand: 'Sal de Plata', format: '8 latas × 52 g escurrido', priceCents: 419, unitPriceCents: 1007, unit: 'kg', previousCents: 465, quantity: g(416), habitual: true, sourceUrl: ALDI('atun-en-aceite-de-girasol-xxl-600055400'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-maiz-xxl', store: 'aldi', category: 'basicos', product: 'Maíz dulce', brand: 'All Seasons', format: '570 g escurrido', priceCents: 169, unitPriceCents: 296, unit: 'kg', previousCents: 202, quantity: g(570), habitual: false, sourceUrl: ALDI('maiz-dulce-xxl-601514500'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-wraps-xxl', store: 'aldi', category: 'basicos', product: 'Wraps de trigo', brand: "Trader Joe's", format: '744 g', priceCents: 209, unitPriceCents: 281, unit: 'kg', previousCents: 239, quantity: g(744), habitual: false, equivalence: 'tortillas-trigo', sourceUrl: ALDI('wraps-de-trigo-xxl-601377500'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-fuet-xxl', store: 'aldi', category: 'carne-pescado', product: 'Fuet extra', brand: 'La Tabla', format: '3 × 150 g', priceCents: 399, unitPriceCents: 887, unit: 'kg', previousCents: 457, quantity: g(450), habitual: false, sourceUrl: ALDI('fuet-extra-xxl-600781800'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-jamon-xxl', store: 'aldi', category: 'carne-pescado', product: 'Jamón serrano loncheado', brand: 'La Tabla', format: '2 × 180 g', priceCents: 499, unitPriceCents: 1386, unit: 'kg', previousCents: 575, quantity: g(360), habitual: false, sourceUrl: ALDI('jamon-serrano-xxl-600950100'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-avena', store: 'aldi', category: 'cafe-desayunos', product: 'Copos de avena gruesos', brand: 'Golden Bridge', format: '1 kg', priceCents: 129, unitPriceCents: 129, unit: 'kg', previousCents: null, quantity: g(1000), habitual: true, sourceUrl: ALDI('copos-de-avena-gruesos-601827300'), conditions: 'Especial XXL, sin rebaja anunciada.' },
  { ...XXL, id: 'aldi-cafe-grano', store: 'aldi', category: 'cafe-desayunos', product: 'Café en grano Espresso cremoso', brand: 'Barissimo', format: '1,2 kg', priceCents: 1029, unitPriceCents: 858, unit: 'kg', previousCents: 1139, quantity: g(1200), habitual: true, sourceUrl: ALDI('cafe-en-grano-espresso-cremoso-601500000'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-capsulas', store: 'aldi', category: 'cafe-desayunos', product: 'Cápsulas de café Colombia', brand: 'Barissimo', format: '50 cápsulas', priceCents: 699, unitPriceCents: 14, unit: 'ud', previousCents: 913, quantity: ud(50), habitual: true, sourceUrl: ALDI('capsulas-de-cafe-colombia-xxl-602164100'), conditions: `${ALDI_NOTE} Comprueba la compatibilidad con tu cafetera.` },
  { ...XXL, id: 'aldi-confitura', store: 'aldi', category: 'cafe-desayunos', product: 'Confitura de fresa', brand: 'Grandessa', format: '750 g', priceCents: 179, unitPriceCents: 239, unit: 'kg', previousCents: 218, quantity: g(750), habitual: false, sourceUrl: ALDI('confitura-de-fresa-xxl-601692700'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-bolsas', store: 'aldi', category: 'limpieza-higiene', product: 'Bolsas de basura perfumadas', brand: 'Esselt', format: '30 bolsas', priceCents: 169, unitPriceCents: 6, unit: 'ud', previousCents: 218, quantity: ud(30), habitual: true, sourceUrl: ALDI('bolsas-perfumadas-xxl-601297800'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-estropajos', store: 'aldi', category: 'limpieza-higiene', product: 'Estropajos con esponja', brand: 'Esselt', format: '10 unidades', priceCents: 199, unitPriceCents: 20, unit: 'ud', previousCents: 283, quantity: ud(10), habitual: true, sourceUrl: ALDI('estropajos-con-esponja-xxl-600985900'), conditions: ALDI_NOTE },
  { ...XXL, id: 'aldi-bayeta', store: 'aldi', category: 'limpieza-higiene', product: 'Bayeta de microfibra', brand: 'Spontex', format: '4 unidades', priceCents: 299, unitPriceCents: 75, unit: 'ud', previousCents: 662, quantity: ud(4), habitual: true, sourceUrl: ALDI('bayeta-de-microfibra-xxl-601234500'), conditions: `${ALDI_NOTE} Descuento alto: cómprala solo si la necesitas.` },
  // ---- ALDI, folleto semanal del 14 al 20/12 (comprobadas) ----
  { ...ALDI_WEEK, id: 'aldi-naranjas', store: 'aldi', category: 'fruta-verdura', product: 'Naranjas de mesa', brand: null, format: 'Malla de 2 kg', priceCents: 209, unitPriceCents: 105, unit: 'kg', previousCents: 289, quantity: g(2000), habitual: true, sourceUrl: ALDI('naranjas-de-mesa-602302000'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-tomate-pera', store: 'aldi', category: 'fruta-verdura', product: 'Tomate pera', brand: null, format: 'Precio por kg (a granel)', priceCents: 159, unitPriceCents: 159, unit: 'kg', previousCents: 199, quantity: g(1000), habitual: true, sourceUrl: ALDI('tomate-pera-989400'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-banana', store: 'aldi', category: 'fruta-verdura', product: 'Banana', brand: null, format: 'Precio por kg (a granel)', priceCents: 105, unitPriceCents: 105, unit: 'kg', previousCents: 135, quantity: g(1000), habitual: true, sourceUrl: ALDI('banana-982900'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-patata', store: 'aldi', category: 'fruta-verdura', product: 'Patata especial para freír', brand: null, format: '3 kg', priceCents: 439, unitPriceCents: 146, unit: 'kg', previousCents: null, quantity: g(3000), habitual: true, sourceUrl: ALDI('patata-especial-para-freir-990900'), conditions: ALDI_WEEK_PLAIN },
  { ...ALDI_WEEK, id: 'aldi-brocoli', store: 'aldi', category: 'fruta-verdura', product: 'Brócoli', brand: null, format: 'Aprox. 500 g', priceCents: 79, unitPriceCents: null, unit: null, previousCents: 109, quantity: null, habitual: true, sourceUrl: ALDI('brocoli-989700'), conditions: aprox('1,58', true) },
  { ...ALDI_WEEK, id: 'aldi-jamoncitos', store: 'aldi', category: 'carne-pescado', product: 'Jamoncitos de pollo', brand: null, format: 'Aprox. 750 g', priceCents: 245, unitPriceCents: null, unit: null, previousCents: 281, quantity: null, habitual: true, sourceUrl: ALDI('jamoncitos-de-pollo-747300'), conditions: aprox('3,27', true) },
  { ...ALDI_WEEK, id: 'aldi-albondigas', store: 'aldi', category: 'carne-pescado', product: 'Albóndigas de cerdo', brand: null, format: '800 g', priceCents: 418, unitPriceCents: 523, unit: 'kg', previousCents: null, quantity: g(800), habitual: true, sourceUrl: ALDI('albondigas-de-cerdo-600200000'), conditions: ALDI_WEEK_PLAIN },
  { ...ALDI_WEEK, id: 'aldi-cinta-lomo', store: 'aldi', category: 'carne-pescado', product: 'Cinta de lomo de cerdo', brand: null, format: 'Aprox. 1,1 kg', priceCents: 505, unitPriceCents: null, unit: null, previousCents: null, quantity: null, habitual: true, sourceUrl: ALDI('cinta-de-lomo-de-cerdo-744200'), conditions: aprox('4,59', false) },
  { ...ALDI_WEEK, id: 'aldi-salmon', store: 'aldi', category: 'carne-pescado', product: 'Escalopines de salmón', brand: null, format: 'Aprox. 300 g', priceCents: 599, unitPriceCents: null, unit: null, previousCents: 735, quantity: null, habitual: false, sourceUrl: ALDI('escalopines-de-salmon-601562900'), conditions: aprox('19,99', true) },
  { ...ALDI_WEEK, id: 'aldi-aove', store: 'aldi', category: 'basicos', product: 'Aceite de oliva virgen extra', brand: 'Coosur', format: '1 l', priceCents: 469, unitPriceCents: 469, unit: 'l', previousCents: 629, quantity: ml(1000), habitual: true, sourceUrl: ALDI('aceite-de-oliva-virgen-extra-602031000'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-sofrito', store: 'aldi', category: 'basicos', product: 'Sofrito de tomate y cebolla', brand: 'Gallina Blanca', format: '325 g', priceCents: 169, unitPriceCents: 520, unit: 'kg', previousCents: 225, quantity: g(325), habitual: true, sourceUrl: ALDI('sofrito-mixto-de-tomate-y-cebolla-601363901'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-capsulas-lor', store: 'aldi', category: 'cafe-desayunos', product: 'Cápsulas de café Colombia', brand: "L'OR", format: '20 cápsulas', priceCents: 689, unitPriceCents: 34, unit: 'ud', previousCents: 765, quantity: ud(20), habitual: true, sourceUrl: ALDI('capsulas-de-cafe-colombia-601058500'), conditions: ALDI_WEEK_NOTE },
  { ...ALDI_WEEK, id: 'aldi-desodorante', store: 'aldi', category: 'limpieza-higiene', product: 'Desodorante en espray', brand: 'Rexona', format: '200 ml (4 variedades)', priceCents: 246, unitPriceCents: 1230, unit: 'l', previousCents: 289, quantity: ml(200), habitual: true, sourceUrl: ALDI('desodorante-en-espray-invisible-ice-fresh-289003'), conditions: `${ALDI_WEEK_NOTE} Mismo precio en las variedades Invisible ice fresh, Cobalt dry, Invisible B&W y Shower fresh.` },
  { ...ALDI_WEEK, id: 'aldi-champu', store: 'aldi', category: 'limpieza-higiene', product: 'Champú XXL', brand: 'Timotei', format: '600 ml', priceCents: 399, unitPriceCents: 665, unit: 'l', previousCents: 499, quantity: ml(600), habitual: true, sourceUrl: ALDI('champu-xxl-602096000'), conditions: ALDI_WEEK_NOTE },
  // ---- Lidl (comprobadas, región Navarra) ----
  { ...LIDL_WEEK, id: 'lidl-tomate-cherry', store: 'lidl', category: 'fruta-verdura', product: 'Tomate cherry en rama', brand: null, format: '300 g', priceCents: 199, unitPriceCents: 663, unit: 'kg', previousCents: 279, quantity: g(300), condition: 'ninguna', habitual: true, validUntil: '2026-12-21', sourceUrl: LIDL('tomate-cherry-rama/p11151084'), conditions: LIDL_NOTE },
  { ...LIDL_WEEK, id: 'lidl-setas', store: 'lidl', category: 'fruta-verdura', product: 'Mezcla de setas', brand: 'Freshona', format: '450 g', priceCents: 119, unitPriceCents: 264, unit: 'kg', previousCents: 149, quantity: g(450), condition: 'app', habitual: true, sourceUrl: LIDL('freshona-mezcla-de-setas/p11114712'), conditions: LIDL_PLUS },
  { ...LIDL_WEEK, id: 'lidl-melon', store: 'lidl', category: 'fruta-verdura', product: 'Melón piel de sapo', brand: null, format: 'Precio por kg', priceCents: 189, unitPriceCents: 189, unit: 'kg', previousCents: null, quantity: g(1000), condition: 'ninguna', habitual: true, validUntil: '2026-12-21', sourceUrl: LIDL('melon-piel-de-sapo/p11150906'), conditions: 'Precio por kilo; sin rebaja anunciada.' },
  { ...LIDL_WEEK, id: 'lidl-berenjena', store: 'lidl', category: 'fruta-verdura', product: 'Berenjena', brand: null, format: 'Precio por kg', priceCents: 179, unitPriceCents: 179, unit: 'kg', previousCents: null, quantity: g(1000), condition: 'ninguna', habitual: true, validUntil: '2026-12-21', sourceUrl: LIDL('berenjena/p11151046'), conditions: 'Precio por kilo; sin rebaja anunciada.' },
  { ...LIDL_WEEK, id: 'lidl-pechuga-ajillo', store: 'lidl', category: 'carne-pescado', product: 'Pechuga de pollo al ajillo', brand: 'Realvalle', format: 'Aprox. 750 g', priceCents: 469, unitPriceCents: null, unit: null, previousCents: 596, quantity: null, condition: 'ninguna', habitual: true, sourceUrl: LIDL('realvalle-pechuga-de-pollo-al-ajillo/p11138095'), conditions: `${LIDL_NOTE} Peso aproximado: el precio por kg no se puede calcular con exactitud.` },
  { ...LIDL_WEEK, id: 'lidl-longaniza', store: 'lidl', category: 'carne-pescado', product: 'Longaniza fresca de cerdo', brand: 'Realvalle', format: '500 g', priceCents: 245, unitPriceCents: 490, unit: 'kg', previousCents: 279, quantity: g(500), condition: 'app', habitual: false, sourceUrl: LIDL('realvalle-longaniza-fresca-de-cerdo/p11138190'), conditions: LIDL_PLUS },
  { ...LIDL_WEEK, id: 'lidl-merluza', store: 'lidl', category: 'carne-pescado', product: 'Filete de merluza empanado', brand: null, format: '230 g', priceCents: 299, unitPriceCents: 1300, unit: 'kg', previousCents: 359, quantity: g(230), condition: 'ninguna', habitual: false, sourceUrl: LIDL('filete-de-merluza-empanado/p11008121'), conditions: LIDL_NOTE },
  { ...LIDL_WEEK, id: 'lidl-queso-burgos', store: 'lidl', category: 'basicos', product: 'Queso fresco mini burgos', brand: null, format: '4 × 62,5 g', priceCents: 89, unitPriceCents: 356, unit: 'kg', previousCents: 109, quantity: g(250), condition: 'app', habitual: true, sourceUrl: LIDL('queso-mini-burgos/p11137312001'), conditions: LIDL_PLUS },
  { ...LIDL_WEEK, id: 'lidl-tortilla-trigo', store: 'lidl', category: 'basicos', product: 'Tortillas de trigo', brand: 'Tastino', format: '320 g', priceCents: 75, unitPriceCents: 234, unit: 'kg', previousCents: 89, quantity: g(320), condition: 'app', habitual: false, equivalence: 'tortillas-trigo', sourceUrl: LIDL('tastino-tortilla-de-trigo/p11008376'), conditions: LIDL_PLUS },
  { ...LIDL_WEEK, id: 'lidl-lejia', store: 'lidl', category: 'limpieza-higiene', product: 'Lejía con detergente', brand: null, format: '2 l', priceCents: 85, unitPriceCents: 43, unit: 'l', previousCents: 109, quantity: ml(2000), condition: 'ninguna', habitual: true, sourceUrl: LIDL('lejia-con-detergente/p12178495'), conditions: LIDL_NOTE },
  // ---- EROSKI (orientativas: portada del folleto, tiendas adheridas) ----
  { id: 'eroski-langostino', store: 'eroski', zone: 'Tiendas adheridas', coverage: EROSKI_HIPER_TUDELA, confidence: 'orientativa', checkedOn: EROSKI_CHECKED_ON, category: 'especiales', product: 'Langostino crudo 24/40 piezas', brand: 'Pescanova', format: 'Caja de 800 g', priceCents: 1275, unitPriceCents: 1594, unit: 'kg', previousCents: null, quantity: g(800), condition: 'segunda-unidad', secondUnit: { discountPct: 70, priceCents: 382, combinable: false }, habitual: false, equivalence: null, validFrom: '2026-11-26', validUntil: '2026-12-16', sourceUrl: EROSKI_FOLLETO, conditions: 'Si se vende en mostrador, esa sección terminó el 09/12.' },
  { id: 'eroski-turron', store: 'eroski', zone: 'Tiendas adheridas', coverage: EROSKI_HIPER_TUDELA, confidence: 'orientativa', checkedOn: EROSKI_CHECKED_ON, category: 'especiales', product: 'Turrón de Jijona o de Alicante', brand: 'EROSKI', format: '250 g', priceCents: 290, unitPriceCents: 1160, unit: 'kg', previousCents: null, quantity: g(250), condition: 'segunda-unidad', secondUnit: { discountPct: 70, priceCents: 87, combinable: true }, habitual: false, equivalence: null, validFrom: '2026-11-26', validUntil: '2026-12-16', sourceUrl: EROSKI_FOLLETO, conditions: '' },
  { id: 'eroski-bonito', store: 'eroski', zone: 'Tiendas adheridas', coverage: EROSKI_HIPER_TUDELA, confidence: 'orientativa', checkedOn: EROSKI_CHECKED_ON, category: 'basicos', product: 'Bonito en aceite de oliva', brand: 'EROSKI', format: '400 g', priceCents: 845, unitPriceCents: 2113, unit: 'kg', previousCents: null, quantity: g(400), condition: 'segunda-unidad', secondUnit: { discountPct: 50, priceCents: 422, combinable: false }, habitual: false, equivalence: null, validFrom: '2026-11-26', validUntil: '2026-12-16', sourceUrl: EROSKI_FOLLETO, conditions: '' },
];

/** Ofertas cargadas. Sin actualización automática: se retiran solas al acabar su último día. */
// En las promociones de 2.ª unidad, las cifras del texto se calculan a partir de los importes estructurados
// (nunca se escriben a mano): `conditions` solo aporta la nota sin cifras.
export const OFFERS: Offer[] = DATA.map(o => {
  const offer = { zone: '', confidence: 'comprobada', secondUnit: null, checkedOn: CHECKED_ON, ...o } as Offer;
  const text = secondUnitText(offer);
  return text ? { ...offer, conditions: `${text} ${offer.conditions}`.trim() } : offer;
});

/**
 * Folletos y campañas con fechas, sin precio concreto comprobado.
 * EROSKI solo publica «válido hasta»: como inicio se usa el día en que se vio vigente (EROSKI_CHECKED_ON).
 */
export const LEADS: Lead[] = [
  { id: 'eroski-hiper-quincenal-2026-12', store: 'eroski', coverage: EROSKI_FOLLETO_TUDELA, categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto EROSKI Hiper quincenal', validFrom: EROSKI_CHECKED_ON, validUntil: '2026-12-16',
    sourceUrl: STORES['eroski'].tudelaUrl!, note: 'Publicado para EROSKI Tudela. Casi todos sus precios están en imágenes: solo se han leído los de la portada.' },
  { id: 'eroski-navidad-2026', store: 'eroski', coverage: EROSKI_FOLLETO_TUDELA, categories: ['especiales'],
    title: 'Especial EROSKI Encargos Navidad y Lotes y Cestas', validFrom: EROSKI_CHECKED_ON, validUntil: '2027-01-06',
    sourceUrl: STORES['eroski'].tudelaUrl!, note: 'Folletos de EROSKI Tudela. Revisa los plazos de encargo en la tienda.' },
  { id: 'lidl-alimentacion-2026-12-14', store: 'lidl', coverage: NAVARRA, categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto de alimentación de Lidl, 14 al 20 de diciembre', validFrom: '2026-12-14', validUntil: '2026-12-20',
    sourceUrl: 'https://www.lidl.es/l/folletos/folleto-alimentacion-14-12-14-12-16-20-12-26-0ae2d2/ar/0',
    note: 'Lidl selecciona ofertas por tienda: elige la tuya en su web. Precios no comprobados.' },
  { id: 'aldi-semanal-51-2026', store: 'aldi', coverage: PEN, categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto semanal de ALDI, 14 al 20 de diciembre', validFrom: '2026-12-14', validUntil: '2026-12-20',
    sourceUrl: 'https://www.aldi.es/folleto/semanal-51-2026.html',
    note: 'Folleto común a la Península, en imágenes: precios no comprobados. Confirma existencias en tu tienda.' },
];

// ---------- vigencia ----------

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Día natural en Madrid (AAAA-MM-DD) para un instante. */
export function madridDay(nowMs: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(nowMs)).map(x => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

function realDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export type Validity = 'proxima' | 'vigente' | 'caducada' | 'invalida';

/** Vigencia por días naturales de Madrid; ambos extremos incluidos. */
export function validity(item: { validFrom: string; validUntil: string }, nowMs: number): Validity {
  if (!realDay(item.validFrom) || !realDay(item.validUntil) || item.validFrom > item.validUntil) return 'invalida';
  const today = madridDay(nowMs);
  if (today > item.validUntil) return 'caducada';
  if (today < item.validFrom) return 'proxima';
  return 'vigente';
}

const OFFICIAL_HOSTS = ['www.eroski.es', 'folletos.eroski.es', 'www.carrefour.es', 'www.lidl.es', 'www.aldi.es',
  'www.mercadona.es', 'www.dia.es', 'www.alcampo.es', 'www.bmsupermercados.es', 'www.bonarea.com'];
const officialUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && OFFICIAL_HOSTS.includes(x.hostname); } catch { return false; } };
/** Listados que cambian o redirigen cada semana: no sirven para acreditar un precio concreto. */
const UNSTABLE_PAGES = ['/ofertas.html', '/ofertas-proxima-semana.html', '/folleto.html', '/ofertas', '/folletos'];
const stableSource = (u: string) => { try { return officialUrl(u) && !UNSTABLE_PAGES.includes(new URL(u).pathname); } catch { return false; } };

const UNIT_OF_BASE = { g: 'kg', ml: 'l', ud: 'ud' } as const;

/** Precio normalizado en céntimos, redondeado al céntimo (medio céntimo hacia arriba). */
export function expectedUnitCents(priceCents: number, q: { amount: number; base: 'g' | 'ml' | 'ud' }): number {
  return Math.round(q.base === 'ud' ? priceCents / q.amount : (priceCents * 1000) / q.amount);
}

/** El precio normalizado cargado debe coincidir con el calculado a partir del precio y la cantidad. */
export function unitPriceConsistent(o: Offer): boolean {
  if (o.quantity === null) return o.unit === null && o.unitPriceCents === null;
  const q = o.quantity;
  return Number.isInteger(q.amount) && q.amount > 0 && o.unit === UNIT_OF_BASE[q.base]
    && o.unitPriceCents === expectedUnitCents(o.priceCents, q);
}

/** El importe publicado de la 2.ª unidad debe corresponder al descuento anunciado
 *  (se admite el redondeo o el truncado al céntimo que usan los folletos). Sin esa condición, no debe haber datos. */
export function secondUnitConsistent(o: Offer): boolean {
  if (o.condition !== 'segunda-unidad') return o.secondUnit === null;
  const s = o.secondUnit;
  if (!s || !Number.isInteger(s.discountPct) || s.discountPct <= 0 || s.discountPct >= 100
    || !Number.isInteger(s.priceCents) || s.priceCents <= 0 || typeof s.combinable !== 'boolean') return false;
  const exact = (o.priceCents * (100 - s.discountPct)) / 100;
  return s.priceCents === Math.floor(exact) || s.priceCents === Math.round(exact);
}

/** Lo que cuesta comprando 2 unidades IGUALES: total, media por unidad y precio normalizado efectivo.
 *  Si la promoción admite combinar productos de distinto precio, estas cifras valen solo para 2 iguales. */
export function secondUnitDeal(o: Offer): { totalCents: number; averageCents: number; effectiveUnitCents: number | null } | null {
  if (o.condition !== 'segunda-unidad' || !o.secondUnit) return null;
  const totalCents = o.priceCents + o.secondUnit.priceCents;
  return {
    totalCents,
    averageCents: Math.round(totalCents / 2),
    effectiveUnitCents: o.quantity ? expectedUnitCents(totalCents, { ...o.quantity, amount: o.quantity.amount * 2 }) : null,
  };
}

/** Texto calculado de una promoción de 2.ª unidad; null si no es de 2.ª unidad o sus datos no cuadran. */
export function secondUnitText(o: Offer): string | null {
  const d = secondUnitDeal(o);
  if (!d || !o.secondUnit || !secondUnitConsistent(o)) return null;
  const s = o.secondUnit;
  const unitTxt = d.effectiveUnitCents !== null && o.unit ? `; ${euro(d.effectiveUnitCents)}/${o.unit === 'ud' ? 'unidad' : o.unit}` : '';
  const buy = s.combinable ? 'Comprando 2 iguales' : 'Comprando 2';
  const mix = s.combinable ? ' Combinables: si mezclas productos de distinto precio, el importe depende de la combinación.' : '';
  return `2.ª unidad al −${s.discountPct} % (${euro(s.priceCents)}). ${buy}: ${euro(d.totalCents)} (${euro(d.averageCents)}/ud de media${unitTxt}).${mix}`;
}

/** Cobertura no vacía y con comunidades o municipios bien formados. */
export function validCoverage(c: Coverage | undefined): boolean {
  if (!c) return false;
  if ('regions' in c) return c.regions.length > 0 && c.regions.every(isRegionCode);
  if ('stores' in c) return c.stores.every(id => /^cat-[a-z0-9-]{3,60}$/.test(id));
  return c.municipalities.length > 0 && c.municipalities.every(m => /^[a-z][a-z -]{1,60}$/.test(m));
}

/** Una oferta solo se muestra si tiene todos los datos exigidos, una fuente oficial y cálculos coherentes. */
export function isCompleteOffer(o: Offer): boolean {
  const positive = (n: number | null) => n !== null && Number.isInteger(n) && n > 0;
  return !!STORES[o.store] && !!o.zone.trim() && !!o.product.trim() && !!o.format.trim()
    && (o.confidence === 'comprobada' || o.confidence === 'orientativa')
    && unitPriceConsistent(o)
    && secondUnitConsistent(o)
    && validCoverage(o.coverage)
    && (o.previousCents === null || o.previousCents > o.priceCents)
    && positive(o.priceCents)
    && (o.unit === null ? o.unitPriceCents === null : positive(o.unitPriceCents))
    && (o.previousCents === null || positive(o.previousCents))
    && stableSource(o.sourceUrl) && !!o.conditions.trim() && realDay(o.checkedOn)
    && validity(o, Date.UTC(2000, 0, 1)) !== 'invalida';
}

export interface VisibleOffer { offer: Offer; state: 'proxima' | 'vigente' }
export interface VisibleLead { lead: Lead; state: 'proxima' | 'vigente' }

/** Ofertas verificadas que se pueden mostrar ahora: completas y no caducadas. Primero las vigentes. */
export function visibleOffers(offers: readonly Offer[], nowMs: number, category?: CategoryId): VisibleOffer[] {
  return offers
    .filter(o => (!category || o.category === category) && isCompleteOffer(o))
    .map(o => ({ offer: o, state: validity(o, nowMs) }))
    .filter((x): x is VisibleOffer => x.state === 'vigente' || x.state === 'proxima')
    .sort((a, b) => (a.state === b.state ? 0 : a.state === 'vigente' ? -1 : 1) || a.offer.validUntil.localeCompare(b.offer.validUntil));
}

// ---------- selección, comparaciones y estado de cada comercio ----------

// Orden: vigentes antes que próximas; sin condiciones; compra habitual; con precio anterior publicado; precio final.
// El tamaño del descuento NO ordena: un descuento grande no es por sí solo una buena compra.
const rank = (x: VisibleOffer) => [x.state === 'vigente' ? 0 : 1, x.offer.confidence === 'comprobada' ? 0 : 1,
  x.offer.condition === 'ninguna' ? 0 : 1, x.offer.habitual ? 0 : 1, x.offer.previousCents !== null ? 0 : 1, x.offer.priceCents];
const byRank = (a: VisibleOffer, b: VisibleOffer) => {
  const x = rank(a), y = rank(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return a.offer.id.localeCompare(b.offer.id);
};

const productKey = (o: Offer) => `${o.store}|${o.product.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()}`;

/** Hay en la misma cadena, a la vez, el mismo producto (mismo nombre y unidad) con menor precio unitario y sin condiciones. */
function cheaperTwin(x: VisibleOffer, pool: readonly VisibleOffer[]): boolean {
  const o = x.offer;
  if (o.unitPriceCents === null || o.unit === null) return false;
  return pool.some(y => y.offer.id !== o.id && y.state === x.state && y.offer.condition === 'ninguna' && productKey(y.offer) === productKey(o)
    && y.offer.unit === o.unit && y.offer.unitPriceCents !== null && y.offer.unitPriceCents < o.unitPriceCents!);
}

/** Hasta `max` oportunidades generales: solo ofertas comprobadas, una por categoría. No se destaca una variante más
 *  cara del mismo producto de la misma cadena (p. ej. 20 cápsulas a 0,34 €/ud si hay 50 a 0,14 €/ud). */
export function topOpportunities(offers: readonly Offer[], nowMs: number, max = 5): VisibleOffer[] {
  const seen = new Set<CategoryId>();
  const out: VisibleOffer[] = [];
  const pool = visibleOffers(offers, nowMs).filter(v => v.offer.confidence === 'comprobada');
  for (const x of [...pool].sort(byRank)) {
    if (seen.has(x.offer.category) || cheaperTwin(x, pool)) continue;
    seen.add(x.offer.category);
    out.push(x);
    if (out.length === max) break;
  }
  return out;
}

/** Hasta `max` ofertas de una categoría (comprobadas antes que orientativas). */
export function categoryOffers(offers: readonly Offer[], nowMs: number, category: CategoryId, max = 5): VisibleOffer[] {
  return visibleOffers(offers, nowMs, category).sort(byRank).slice(0, max);
}

export interface Comparison { key: string; unit: 'kg' | 'l' | 'ud'; items: VisibleOffer[]; diffCents: number }

/** Comparaciones solo entre productos declarados equivalentes, visibles a la vez, de comercios distintos y con la misma unidad. */
/** Solo se comparan ofertas comprobadas, vigentes HOY las dos, sin condiciones (ni app ni 2.ª unidad) y con precio
 *  regional (no ligado a una tienda concreta). El ámbito lo garantiza quien llama: pasa solo las ofertas aplicables a
 *  la zona elegida (offersForArea), así que las dos tienen una tienda de su cadena en esa zona. */
const comparable = (x: VisibleOffer) => x.state === 'vigente' && x.offer.confidence === 'comprobada'
  && x.offer.condition === 'ninguna' && 'regions' in x.offer.coverage;

export function comparisons(offers: readonly Offer[], nowMs: number, category?: CategoryId): Comparison[] {
  const groups = new Map<string, VisibleOffer[]>();
  for (const x of visibleOffers(offers, nowMs, category)) {
    const k = x.offer.equivalence;
    if (!k || !comparable(x) || x.offer.unitPriceCents === null || x.offer.unit === null) continue;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  const out: Comparison[] = [];
  for (const [key, items] of groups) {
    const unit = items[0].offer.unit!;
    if (items.length < 2 || items.some(i => i.offer.unit !== unit) || new Set(items.map(i => i.offer.store)).size < 2) continue;
    const sorted = [...items].sort((a, b) => a.offer.unitPriceCents! - b.offer.unitPriceCents!);
    out.push({ key, unit, items: sorted, diffCents: sorted[sorted.length - 1].offer.unitPriceCents! - sorted[0].offer.unitPriceCents! });
  }
  return out;
}

/** Recomendación de comercio solo si concentra al menos 3 de las oportunidades generales vigentes. */
export function storeRecommendation(top: readonly VisibleOffer[]): { store: StoreId; count: number } | null {
  const counts = new Map<StoreId, number>();
  for (const x of top) if (x.state === 'vigente') counts.set(x.offer.store, (counts.get(x.offer.store) ?? 0) + 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 3 ? { store: best[0], count: best[1] } : null;
}

export type PriceState = 'comprobada' | 'orientativa' | 'sin-precio';

/** Nivel de información de un comercio ahora mismo: si sus ofertas caducan, pasa a «sin precio reciente». */
export function storePriceState(store: StoreId, offers: readonly Offer[], nowMs: number): PriceState {
  const v = visibleOffers(offers, nowMs).filter(x => x.offer.store === store);
  if (v.some(x => x.offer.confidence === 'comprobada')) return 'comprobada';
  if (v.some(x => x.offer.confidence === 'orientativa')) return 'orientativa';
  return 'sin-precio';
}

/** Pistas que se pueden mostrar ahora (con fuente oficial y no caducadas). */
export function visibleLeads(leads: readonly Lead[], nowMs: number, category?: CategoryId): VisibleLead[] {
  return leads
    .filter(l => (!category || l.categories.includes(category)) && officialUrl(l.sourceUrl) && !!STORES[l.store])
    .map(l => ({ lead: l, state: validity(l, nowMs) }))
    .filter((x): x is VisibleLead => x.state === 'vigente' || x.state === 'proxima');
}

/** Primer instante (ms) en que cambiará lo visible: inicio o fin de alguna oferta o pista. null si nada cambia. */
export function nextChangeMs(items: readonly { validFrom: string; validUntil: string }[], nowMs: number): number | null {
  const today = madridDay(nowMs);
  let best: number | null = null;
  for (const it of items) {
    const v = validity(it, nowMs);
    const day = v === 'proxima' ? it.validFrom : v === 'vigente' ? addDay(it.validUntil) : null;
    if (!day || day <= today) continue;
    const ms = madridMidnightMs(day);
    if (ms > nowMs && (best === null || ms < best)) best = ms;
  }
  return best;
}

function addDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Medianoche de Madrid de ese día, como instante UTC (CET +1 h o CEST +2 h). */
function madridMidnightMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  for (const off of [1, 2]) {
    const t = Date.UTC(y, m - 1, d) - off * 3_600_000;
    if (madridDay(t) === day && madridDay(t - 1) !== day) return t;
  }
  return Date.UTC(y, m - 1, d) - 3_600_000;
}

// ---------- formato ----------

// Declaración de función (elevada): la usan los textos calculados al construir OFFERS, más arriba.
function euro(cents: number): string {
  return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
}
export const formatCents = euro;
export const formatUnitPrice = (cents: number, unit: 'kg' | 'l' | 'ud') => `${euro(cents)}/${unit === 'ud' ? 'unidad' : unit}`;

/** "2026-12-20" → "20/12/2026". */
export const formatDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

// ---------- zona elegida (localidad o GPS + radio) ----------

const foldText = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** ¿Hay en la zona una tienda de la cadena a la que se aplique esa cobertura? */
export function storeCovered(s: StorePlace, chain: StoreId, c: Coverage): boolean {
  if (s.chain !== chain) return false;
  if ('regions' in c) return s.region !== null && c.regions.includes(s.region);
  if ('stores' in c) return s.source === 'catalogo' && c.stores.includes(s.id); // tienda concreta identificada
  return s.city !== null && c.municipalities.includes(foldText(s.city));
}

/** Tienda más cercana de la zona en la que se aplica la oferta o el folleto; null si no hay ninguna. */
export function nearestCovered<T extends { store: StoreId; coverage: Coverage }>(item: T, area: readonly AreaStore[]): AreaStore | null {
  return area.find(s => storeCovered(s, item.store, item.coverage)) ?? null; // el área viene ordenada por distancia
}

/** Solo las ofertas con una tienda de su cadena en la zona y dentro de su cobertura (Lidl Navarra no vale en Aragón). */
export const offersForArea = (offers: readonly Offer[], area: readonly AreaStore[]) => offers.filter(o => nearestCovered(o, area) !== null);
export const leadsForArea = (leads: readonly Lead[], area: readonly AreaStore[]) => leads.filter(l => nearestCovered(l, area) !== null);

export interface ChainSummary { chain: StoreId; stores: AreaStore[]; state: PriceState }

/** Las nueve cadenas, con sus tiendas en la zona y el nivel de precio con las ofertas aplicables a esa zona. */
export function chainSummaries(area: readonly AreaStore[], areaOffers: readonly Offer[], nowMs: number): ChainSummary[] {
  return STORE_ORDER.map(chain => ({ chain, stores: area.filter(s => s.chain === chain), state: storePriceState(chain, areaOffers, nowMs) }));
}

export interface ChainLink { url: string; local: boolean }

/**
 * Enlace de la cadena para la zona elegida. La página de la tienda de Tudela solo se usa si la tienda más cercana
 * de la cadena está en Tudela y es la única de esa cadena en Tudela dentro de la zona (no hay duda de cuál es);
 * en cualquier otro caso, la web oficial de la cadena. Nunca se enlaza una tienda de otra localidad.
 */
export function chainLink(chain: StoreId, stores: readonly AreaStore[]): ChainLink {
  const store = STORES[chain];
  const inTudela = stores.filter(s => s.chain === chain && s.city !== null && foldText(s.city) === 'tudela');
  const [nearest] = stores.filter(s => s.chain === chain);
  if (store.tudelaUrl && nearest && inTudela.length === 1 && inTudela[0] === nearest) return { url: store.tudelaUrl, local: true };
  return { url: store.url, local: false };
}

export const regionName = (r: RegionCode | null) => (r ? REGIONS[r] : null);

/** "13,6 km" (una cifra decimal; en línea recta). */
export const formatKm = (km: number) => `${(Math.round(km * 10) / 10).toFixed(1).replace('.', ',')}\u00a0km`;

// ---------- petición y respuesta de /api/stores ----------

/**
 * Zona elegida: localidad de la lista, GPS (solo en memoria) o un municipio buscado y elegido por el usuario.
 * Las ofertas nunca se atribuyen por esta elección: dependen de la comunidad o municipio de cada establecimiento.
 */
export type ShopLocation = { kind: 'locality'; id: string } | { kind: 'gps'; lat: number; lon: number } | { kind: 'place'; place: LocalityHit };
export const STORES_ENDPOINT = '/api/stores';

/** Centro exacto para medir distancias en el navegador (GPS o municipio buscado); null: el que devuelva el servidor. */
export const exactOrigin = (l: ShopLocation): { lat: number; lon: number } | null =>
  l.kind === 'gps' ? { lat: l.lat, lon: l.lon } : l.kind === 'place' ? { lat: l.place.lat, lon: l.place.lon } : null;

/** La ubicación viaja solo en el cuerpo; GPS y municipio buscado, redondeados a 2 decimales (el servidor añade margen). */
export function storesRequest(location: ShopLocation, radiusKm: StoreRadius): { url: string; init: RequestInit } {
  const point = exactOrigin(location);
  const payload = point
    ? { op: 'stores', radius: radiusKm, lat: point.lat.toFixed(2), lon: point.lon.toFixed(2) }
    : { op: 'stores', radius: radiusKm, locality: (location as { id: string }).id };
  return { url: STORES_ENDPOINT, init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } };
}

export interface StoresResponse { center: { lat: number; lon: number }; radiusKm: StoreRadius; truncated: boolean; others: number; stores: StorePlace[] }

/** Valida la respuesta del servidor; null si no es válida. Descarta tiendas mal formadas. */
export function parseStoresResponse(body: unknown): StoresResponse | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object') return null;
  const c = b.center as { lat?: unknown; lon?: unknown } | undefined;
  if (!c || typeof c.lat !== 'number' || typeof c.lon !== 'number' || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  if (!isStoreRadius(b.radiusKm) || !Array.isArray(b.stores)) return null;
  const stores = b.stores.filter((s): s is StorePlace => {
    const x = s as Partial<StorePlace>;
    return !!x && typeof x.id === 'string' && CHAIN_IDS.includes(x.chain as ChainId) && typeof x.name === 'string'
      && typeof x.lat === 'number' && typeof x.lon === 'number' && Number.isFinite(x.lat) && Number.isFinite(x.lon)
      && (x.region === null || isRegionCode(x.region)) && (x.city === null || typeof x.city === 'string')
      && (x.street === null || typeof x.street === 'string') && (x.source === 'geoapify' || x.source === 'catalogo')
      && (x.streetKey === null || typeof x.streetKey === 'string') && (x.house === null || typeof x.house === 'string')
      && typeof x.area === 'boolean';
  }).slice(0, 300);
  return { center: { lat: c.lat, lon: c.lon }, radiusKm: b.radiusKm, truncated: b.truncated === true,
    others: typeof b.others === 'number' && b.others >= 0 ? Math.floor(b.others) : 0, stores };
}

// ---------- búsqueda libre de municipios ----------

/** Espera tras la última pulsación antes de consultar (no se consulta por cada tecla). */
export const LOCALITY_DEBOUNCE_MS = 450;
export { normalizeLocalityQuery };

/** Petición de sugerencias; null si lo escrito no es una búsqueda válida (no se consulta). */
export function localitiesRequest(raw: string): { url: string; init: RequestInit; query: string } | null {
  const query = normalizeLocalityQuery(raw);
  if (!query) return null;
  return { url: STORES_ENDPOINT, query, init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'localities', q: query }) } };
}

/** Valida la respuesta de sugerencias; null si no es válida. Descarta entradas mal formadas o incoherentes. */
export function parseLocalitiesResponse(body: unknown): { query: string; results: LocalityHit[] } | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || typeof b.query !== 'string' || !Array.isArray(b.results)) return null;
  const results = b.results.filter((h): h is LocalityHit => {
    const x = h as Partial<LocalityHit> | null;
    return !!x && typeof x.id === 'string' && typeof x.name === 'string' && !!x.name && typeof x.province === 'string'
      && !!PROVINCES[x.province] && isRegionCode(x.region) && PROVINCES[x.province].region === x.region
      && typeof x.lat === 'number' && typeof x.lon === 'number' && Number.isFinite(x.lat) && Number.isFinite(x.lon)
      && x.lat > 27 && x.lat < 44.5 && x.lon > -18.5 && x.lon < 4.6;
  }).slice(0, LOCALITY_MAX_RESULTS).map(h => ({ ...h, provinceName: PROVINCES[h.province].name, regionName: REGIONS[h.region] }));
  return { query: b.query, results };
}

/** «Corella · Navarra» o, si la provincia no coincide con la comunidad, «Calatayud · Zaragoza (Aragón)». */
export const localityLabel = (h: LocalityHit) =>
  h.provinceName === h.regionName ? `${h.name} · ${h.provinceName}` : `${h.name} · ${h.provinceName} (${h.regionName})`;

// ---------- preferencias (sin coordenadas) ----------

export const SHOP_PREFS_KEY = 'isla-compras-v1';
export interface ShopPrefs { locality: string; radiusKm: StoreRadius }
export const DEFAULT_SHOP_PREFS: ShopPrefs = { locality: DEFAULT_LOCALITY, radiusKm: DEFAULT_RADIUS };

/** Lee preferencias guardadas; cualquier valor inesperado vuelve al valor por defecto. Nunca hay coordenadas. */
export function parseShopPrefs(raw: string | null): ShopPrefs {
  if (!raw) return DEFAULT_SHOP_PREFS;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    return {
      locality: localityById(p.locality) ? (p.locality as string) : DEFAULT_SHOP_PREFS.locality,
      radiusKm: isStoreRadius(p.radiusKm) ? p.radiusKm : DEFAULT_SHOP_PREFS.radiusKm,
    };
  } catch {
    return DEFAULT_SHOP_PREFS;
  }
}
