// Guía de compras (R2.1, piloto): datos comprobados a mano y lógica pura de vigencia.
// No hay actualización automática: cada oferta y cada pista lleva sus fechas y desaparece al caducar.
// Fechas en días naturales de la hora peninsular (Europe/Madrid), sea cual sea la zona del móvil.

/** Día en que se comprobaron los datos de esta guía. */
export const CHECKED_ON = '2026-12-13';

// ---------- comercios ----------

export type StoreId = 'eroski-tudela' | 'carrefour-tudela' | 'lidl-tudela' | 'aldi-tudela';

export interface Store {
  id: StoreId;
  name: string;
  /** Dirección de la tienda; null si la fuente no es de una tienda concreta. */
  address: string | null;
  /** Horario tal como lo publica la cadena; null si no se ha podido comprobar. */
  hours: string | null;
  /** Lo que la propia cadena publica sobre ofertas, sin valoraciones nuestras. */
  offersNote: string;
  url: string;
}

export const STORES: Record<StoreId, Store> = {
  'eroski-tudela': {
    id: 'eroski-tudela',
    name: 'EROSKI Tudela',
    address: 'Ctra. Zaragoza s/n, Tudela',
    hours: 'Lunes a sábado, 9:00–21:30. Domingo cerrado.',
    offersNote: 'Folleto de hipermercado quincenal y folletos especiales en la página de la tienda.',
    url: 'https://www.eroski.es/localizador-de-tiendas/hipermercado/navarra/tudela/eroski-tudela/',
  },
  'carrefour-tudela': {
    id: 'carrefour-tudela',
    name: 'Carrefour Tudela',
    address: 'Ctra. Tudela–Tarazona, km 3, Tudela',
    hours: 'Lunes a sábado, 9:00–22:00. 24 y 31 de diciembre, hasta las 19:00.',
    offersNote: 'Promociones y folletos de la tienda en su página.',
    url: 'https://www.carrefour.es/tiendas-carrefour/hipermercados/carrefour/tudela.aspx',
  },
  'lidl-tudela': {
    id: 'lidl-tudela',
    name: 'Lidl Tudela',
    address: 'Ctra. Zaragoza, km 97, Tudela',
    hours: null,
    offersNote: 'Ofertas de lunes y viernes en su folleto; cupones en la app Lidl Plus.',
    url: 'https://www.lidl.es/s/es-ES/tiendas/tudela/ctra-zaragoza-km-97/',
  },
  'aldi-tudela': {
    id: 'aldi-tudela',
    name: 'ALDI Tudela',
    address: 'Vial Transversal 2 s/n, Tudela',
    hours: 'Lunes a sábado, 9:00–21:30. Domingo cerrado. Horarios especiales en festivos.',
    offersNote: 'Folleto semanal de lunes a domingo, común a la Península: no confirma existencias en esta tienda.',
    url: 'https://www.aldi.es/encuentra-tu-supermercado/encuentra-tu-supermercado/tudela/vial-transversal-2-s%2Fn/3604779.html',
  },
};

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
    stores: ['aldi-tudela', 'lidl-tudela', 'eroski-tudela', 'carrefour-tudela'],
  },
  {
    id: 'carne-pescado',
    label: 'Carne y pescado',
    where: 'Las secciones de carne y pescado de los folletos semanales, y los folletos de EROSKI y Carrefour.',
    what: 'Piezas que se puedan congelar en raciones cuando el precio por kilo baja.',
    check: 'En piezas «aprox.» el importe final depende del peso: mira el precio por kilo. Fecha de caducidad si piensas congelar.',
    trip: 'Aprovecha la visita habitual. Si la oferta está en otra tienda, cuenta el viaje y la cantidad que de verdad vais a congelar.',
    stores: ['aldi-tudela', 'lidl-tudela', 'eroski-tudela', 'carrefour-tudela'],
  },
  {
    id: 'cafe-desayunos',
    label: 'Café y desayunos',
    where: 'Folletos semanales y de quincena; el café, la leche y los cereales aguantan bien en casa.',
    what: 'Formatos grandes o packs de lo que ya consumís.',
    check: 'Precio por kg o litro del pack frente al envase suelto. Una promoción de segunda unidad solo ahorra si vais a consumir las dos.',
    trip: 'Aprovecha la visita habitual. Un pack grande solo compensa si lo vais a consumir antes de que caduque.',
    stores: ['aldi-tudela', 'lidl-tudela', 'eroski-tudela', 'carrefour-tudela'],
  },
  {
    id: 'fruta-verdura',
    label: 'Fruta y verdura',
    where: 'ALDI publica cada semana sus ofertas de fruta y verdura; Lidl, en su folleto de lunes y viernes.',
    what: 'Producto de temporada: en invierno, cítricos, brócoli, alcachofa.',
    check: 'Precio por kilo y si es a granel o en malla. El producto fresco dura poco: compra lo que vayáis a consumir esa semana.',
    trip: 'Aprovecha la visita habitual. Un viaje solo por fruta añade coste y la fruta dura poco: compra lo de la semana.',
    stores: ['aldi-tudela', 'lidl-tudela', 'eroski-tudela', 'carrefour-tudela'],
  },
  {
    id: 'limpieza-higiene',
    label: 'Limpieza e higiene',
    where: 'Folletos de hipermercado (EROSKI, Carrefour) y semanales (ALDI, Lidl).',
    what: 'Productos que no caducan pronto: detergente, papel, gel. Se puede comprar en cantidad cuando hay oferta.',
    check: 'Precio por lavado, litro o rollo. En «2.ª unidad» o «3×2», calcula el precio por unidad del total que te llevas.',
    trip: 'Aprovecha la visita habitual. Comprar más por un descuento solo ahorra si lo ibais a gastar igualmente.',
    stores: ['eroski-tudela', 'carrefour-tudela', 'aldi-tudela', 'lidl-tudela'],
  },
  {
    id: 'especiales',
    label: 'Compras especiales y celebraciones',
    where: 'Folletos especiales de temporada (Navidad, encargos, lotes) en la página de cada tienda.',
    what: 'Encargos con antelación y productos de fiesta comparando precio por kilo.',
    check: 'Plazos de encargo y horarios especiales (Carrefour Tudela cierra a las 19:00 el 24 y el 31 de diciembre). Un vale para otra compra no es un ahorro inmediato.',
    trip: 'Agrupa lo de la celebración en las visitas que ya tengáis previstas y cuenta el coste de cada viaje extra.',
    stores: ['eroski-tudela', 'carrefour-tudela', 'aldi-tudela', 'lidl-tudela'],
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
}

export interface Lead {
  id: string;
  store: StoreId;
  categories: CategoryId[];
  title: string;
  validFrom: string;
  validUntil: string;
  sourceUrl: string;
  note: string;
}

/**
 * Ofertas con precio acreditado por una fuente oficial estable (una página que muestre el producto, el precio y las fechas).
 * Vacío a 13/12/2026: las ofertas de ALDI solo se veían en páginas de listado que cambian cada semana
 * y su folleto fechado es de imágenes, así que no quedan acreditadas. Se muestran como pista, sin importes.
 */
export const OFFERS: Offer[] = [];

/**
 * Folletos y campañas con fechas, sin precio concreto comprobado.
 * EROSKI solo publica «válido hasta»: como inicio se usa el día en que se vio vigente (CHECKED_ON).
 */
export const LEADS: Lead[] = [
  { id: 'eroski-hiper-quincenal-2026-12', store: 'eroski-tudela', categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto EROSKI Hiper quincenal', validFrom: CHECKED_ON, validUntil: '2026-12-16',
    sourceUrl: STORES['eroski-tudela'].url, note: 'Publicado para EROSKI Tudela. Sus precios están en imágenes: no se han comprobado.' },
  { id: 'eroski-navidad-2026', store: 'eroski-tudela', categories: ['especiales'],
    title: 'Especial EROSKI Encargos Navidad y Lotes y Cestas', validFrom: CHECKED_ON, validUntil: '2027-01-06',
    sourceUrl: STORES['eroski-tudela'].url, note: 'Folletos de EROSKI Tudela. Revisa los plazos de encargo en la tienda.' },
  { id: 'lidl-alimentacion-2026-12-14', store: 'lidl-tudela', categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto de alimentación de Lidl, 14 al 20 de diciembre', validFrom: '2026-12-14', validUntil: '2026-12-20',
    sourceUrl: 'https://www.lidl.es/l/folletos/folleto-alimentacion-14-12-14-12-16-20-12-26-0ae2d2/ar/0',
    note: 'Lidl selecciona ofertas por tienda: elige Tudela en su web. Precios no comprobados.' },
  { id: 'aldi-semanal-51-2026', store: 'aldi-tudela', categories: ['basicos', 'carne-pescado', 'cafe-desayunos', 'fruta-verdura', 'limpieza-higiene'],
    title: 'Folleto semanal de ALDI, 14 al 20 de diciembre', validFrom: '2026-12-14', validUntil: '2026-12-20',
    sourceUrl: 'https://www.aldi.es/folleto/semanal-51-2026.html',
    note: 'Folleto común a la Península, en imágenes: precios no comprobados. Confirma existencias en ALDI Tudela.' },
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

const OFFICIAL_HOSTS = ['www.eroski.es', 'www.carrefour.es', 'www.lidl.es', 'www.aldi.es'];
const officialUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && OFFICIAL_HOSTS.includes(x.hostname); } catch { return false; } };
/** Listados que cambian o redirigen cada semana: no sirven para acreditar un precio concreto. */
const UNSTABLE_PAGES = ['/ofertas.html', '/ofertas-proxima-semana.html', '/folleto.html', '/ofertas', '/folletos'];
const stableSource = (u: string) => { try { return officialUrl(u) && !UNSTABLE_PAGES.includes(new URL(u).pathname); } catch { return false; } };

/** Una oferta solo es «verificada» si tiene todos los datos exigidos y una fuente oficial. */
export function isCompleteOffer(o: Offer): boolean {
  const positive = (n: number | null) => n !== null && Number.isInteger(n) && n > 0;
  return !!STORES[o.store] && !!o.zone.trim() && !!o.product.trim() && !!o.format.trim()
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

const euro = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
export const formatCents = euro;
export const formatUnitPrice = (cents: number, unit: 'kg' | 'l' | 'ud') => `${euro(cents)}/${unit === 'ud' ? 'unidad' : unit}`;

/** "2026-12-20" → "20/12/2026". */
export const formatDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
