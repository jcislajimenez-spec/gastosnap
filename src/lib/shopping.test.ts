// Pruebas de la guía de compras (R2.1 y R2.2). Ejecutar: npx tsx src/lib/shopping.test.ts
import {
  CATEGORIES, STORES, STORE_ORDER, OFFERS, LEADS, CHECKED_ON, madridDay, validity, isCompleteOffer, visibleOffers, visibleLeads,
  nextChangeMs, formatCents, formatUnitPrice, formatDay, expectedUnitCents, unitPriceConsistent, topOpportunities,
  categoryOffers, comparisons, storeRecommendation, storePriceState, secondUnitConsistent, secondUnitDeal, secondUnitText, type Offer,
  offersForArea, leadsForArea, nearestCovered, chainSummaries, storesRequest, parseStoresResponse, parseShopPrefs, formatKm, validCoverage,
  DEFAULT_SHOP_PREFS, SHOP_PREFS_KEY, localitiesRequest, parseLocalitiesResponse, localityLabel, exactOrigin, LOCALITY_DEBOUNCE_MS, chainLink,
} from './shopping';

let ok = 0, fail = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) ok++; else { fail++; console.log('FAIL', name, extra ?? ''); }
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

// Instantes de referencia (UTC). Madrid = UTC+1 en diciembre.
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

// ---------- datos del piloto ----------
eq('seis categorías', CATEGORIES.map(c => c.label), ['Básicos de alimentación', 'Carne y pescado', 'Café y desayunos', 'Fruta y verdura', 'Limpieza e higiene', 'Compras especiales y celebraciones']);
check('cada categoría responde las cuatro preguntas', CATEGORIES.every(c => [c.where, c.what, c.check, c.trip].every(t => t.trim().length > 20)));
check('cada categoría enlaza comercios conocidos', CATEGORIES.every(c => c.stores.length > 0 && c.stores.every(s => STORES[s])));
check('ninguna orientación afirma que una cadena es más barata o mejor', CATEGORIES.every(c => !/m[aá]s barat|mejor precio|mejor calidad|siempre/i.test(`${c.where} ${c.what} ${c.check} ${c.trip}`)));
eq('enlaces oficiales de los comercios (válidos en cualquier localidad)', STORE_ORDER.map(id => STORES[id].url), [
  'https://www.aldi.es/encuentra-tu-supermercado.html', 'https://www.lidl.es/', 'https://www.eroski.es/', 'https://www.carrefour.es/',
  'https://www.mercadona.es/', 'https://www.dia.es/', 'https://www.alcampo.es/', 'https://www.bmsupermercados.es/', 'https://www.bonarea.com/es/',
]);
eq('páginas de las tiendas de Tudela (revisadas en R2.1), aparte', STORE_ORDER.map(id => STORES[id].tudelaUrl ?? null), [
  'https://www.aldi.es/encuentra-tu-supermercado/encuentra-tu-supermercado/tudela/vial-transversal-2-s%2Fn/3604779.html',
  'https://www.lidl.es/s/es-ES/tiendas/tudela/ctra-zaragoza-km-97/',
  'https://www.eroski.es/localizador-de-tiendas/hipermercado/navarra/tudela/eroski-tudela/',
  'https://www.carrefour.es/tiendas-carrefour/hipermercados/carrefour/tudela.aspx',
  null, null, null, null, null,
]);
check('ningún enlace general de cadena apunta a una tienda de Tudela', STORE_ORDER.every(id => !/tudela/i.test(STORES[id].url)));
check('ALDI y Lidl no prometen existencias de sus ofertas', ['aldi', 'lidl'].every(id => /no confirman existencias/.test(STORES[id as 'aldi'].priceNote)));
check('desplazamiento: prioriza la visita habitual en todas', CATEGORIES.filter(c => c.id !== 'especiales').every(c => /visita habitual/.test(c.trip)));
check('desplazamiento: sin conclusiones de ahorro («compensa ir», «merece la pena desplazarse»)', CATEGORIES.every(c => !/compensa ir|compensa planificar|merece la pena desplazarse|acumula/i.test(c.trip)));
check('desplazamiento: menciona coste del viaje o cantidad necesaria', CATEGORIES.every(c => /viaje|cantidad|consumir|usar|gastar/i.test(c.trip)));
// Ninguna promoción sin trazabilidad se muestra como verificada: cada oferta cargada tiene ficha oficial estable y datos completos.
check('todas las ofertas cargadas tienen fuente estable y datos completos', OFFERS.every(isCompleteOffer), OFFERS.filter(o => !isCompleteOffer(o)).map(o => o.id));

// Oferta FICTICIA solo para probar la lógica (fuente con ruta estable de un dominio oficial).
const SAMPLE: Offer = {
  id: 'ficticia-1', store: 'aldi', zone: 'Península', category: 'fruta-verdura', product: 'Producto ficticio', brand: null,
  format: 'Malla de 2 kg', priceCents: 200, unitPriceCents: 100, unit: 'kg', previousCents: null,
  validFrom: '2026-12-14', validUntil: '2026-12-20', sourceUrl: 'https://www.aldi.es/producto/ficticio-123.html',
  conditions: 'Ejemplo de prueba.', checkedOn: CHECKED_ON,
  confidence: 'comprobada', quantity: { amount: 2000, base: 'g' }, condition: 'ninguna', habitual: true, equivalence: null, secondUnit: null,
  coverage: { regions: ['ES-NC'] },
};
const SAMPLES: Offer[] = [SAMPLE, { ...SAMPLE, id: 'ficticia-2' }, { ...SAMPLE, id: 'ficticia-3', category: 'carne-pescado' }];
check('la oferta ficticia completa es válida', isCompleteOffer(SAMPLE));
for (const u of ['https://www.aldi.es/ofertas.html', 'https://www.aldi.es/ofertas-proxima-semana.html', 'https://www.aldi.es/folleto.html', 'https://www.lidl.es/ofertas']) {
  check(`listado cambiante no acredita una oferta: ${u}`, !isCompleteOffer({ ...SAMPLE, sourceUrl: u }));
}

// ---------- día de Madrid ----------
eq('13/12 a las 22:59 UTC sigue siendo 13 en Madrid', madridDay(at(2026, 12, 13, 22, 59)), '2026-12-13');
eq('13/12 a las 23:00 UTC ya es 14 en Madrid', madridDay(at(2026, 12, 13, 23, 0)), '2026-12-14');
eq('verano: 21:59 UTC es el mismo día', madridDay(at(2026, 7, 1, 21, 59)), '2026-07-01');
eq('verano: 22:00 UTC es el día siguiente', madridDay(at(2026, 7, 1, 22, 0)), '2026-07-02');

// ---------- vigencia ----------
const o = { validFrom: '2026-12-14', validUntil: '2026-12-20' };
eq('el día antes → próxima', validity(o, at(2026, 12, 13)), 'proxima');
eq('primer día → vigente', validity(o, at(2026, 12, 14, 0, 0)), 'vigente');
eq('último día a las 23:59 de Madrid → vigente', validity(o, at(2026, 12, 20, 22, 59)), 'vigente');
eq('al acabar el último día de Madrid → caducada', validity(o, at(2026, 12, 20, 23, 0)), 'caducada');
eq('una semana después → caducada', validity(o, at(2026, 12, 27)), 'caducada');
eq('fecha imposible → inválida', validity({ validFrom: '2026-02-30', validUntil: '2026-03-01' }, at(2026, 2, 1)), 'invalida');
eq('fin antes del inicio → inválida', validity({ validFrom: '2026-12-20', validUntil: '2026-12-14' }, at(2026, 12, 15)), 'invalida');
eq('formato no admitido → inválida', validity({ validFrom: '14/12/2026', validUntil: '20/12/2026' }, at(2026, 12, 15)), 'invalida');

// ---------- ofertas visibles ----------
eq('13/12: las 3 se ven como próximas', visibleOffers(SAMPLES, at(2026, 12, 13)).map(x => x.state), ['proxima', 'proxima', 'proxima']);
eq('datos reales a 22/12: ninguna oferta visible (todas caducadas)', visibleOffers(OFFERS, at(2026, 12, 22)).length, 0);
eq('15/12: las 3 vigentes', visibleOffers(SAMPLES, at(2026, 12, 15)).map(x => x.state), ['vigente', 'vigente', 'vigente']);
eq('21/12: ninguna (caducadas, no se muestran)', visibleOffers(SAMPLES, at(2026, 12, 21)).length, 0);
eq('filtro por categoría: fruta y verdura', visibleOffers(SAMPLES, at(2026, 12, 15), 'fruta-verdura').length, 2);
eq('filtro por categoría: carne y pescado', visibleOffers(SAMPLES, at(2026, 12, 15), 'carne-pescado').map(x => x.offer.id), ['ficticia-3']);
eq('categoría sin ofertas → lista vacía', visibleOffers(SAMPLES, at(2026, 12, 15), 'limpieza-higiene').length, 0);
eq('sin ofertas cargadas → lista vacía', visibleOffers([], at(2026, 12, 15)).length, 0);
{
  const base = SAMPLE;
  const bad = (p: Partial<Offer>) => ({ ...base, id: 'x', ...p }) as Offer;
  const cases: [string, Offer][] = [
    ['sin precio', bad({ priceCents: 0 })],
    ['precio negativo', bad({ priceCents: -100 })],
    ['precio con decimales de céntimo', bad({ priceCents: 1.5 })],
    ['sin producto', bad({ product: '  ' })],
    ['sin formato', bad({ format: '' })],
    ['sin zona', bad({ zone: '' })],
    ['sin condiciones', bad({ conditions: '' })],
    ['unidad sin precio unitario', bad({ unitPriceCents: null })],
    ['fuente no oficial', bad({ sourceUrl: 'https://www.ejemplo.com/aldi' })],
    ['listado semanal como fuente', bad({ sourceUrl: 'https://www.aldi.es/ofertas-proxima-semana.html' })],
    ['fuente sin https', bad({ sourceUrl: 'http://www.aldi.es/producto/ficticio-123.html' })],
    ['fechas imposibles', bad({ validUntil: '2026-13-01' })],
    ['comercio desconocido', bad({ store: 'otro' as never })],
  ];
  for (const [name, x] of cases) {
    check(`oferta incompleta no se muestra: ${name}`, !isCompleteOffer(x) && visibleOffers([x], at(2026, 12, 15)).length === 0);
  }
  const ancient = bad({ validFrom: '2026-12-07', validUntil: '2026-12-13' });
  eq('oferta antigua completa: visible solo hasta su último día', [visibleOffers([ancient], at(2026, 12, 13)).length, visibleOffers([ancient], at(2026, 12, 14)).length], [1, 0]);
}

// ---------- pistas ----------
eq('13/12: pistas visibles (EROSKI quincenal, Navidad, Lidl y ALDI próximas)', visibleLeads(LEADS, at(2026, 12, 13)).map(x => `${x.lead.id}:${x.state}`), [
  'eroski-hiper-quincenal-2026-12:vigente', 'eroski-navidad-2026:vigente', 'lidl-alimentacion-2026-12-14:proxima', 'aldi-semanal-51-2026:proxima',
]);
eq('folleto ALDI con URL fechada y estable', LEADS.find(l => l.id === 'aldi-semanal-51-2026')?.sourceUrl, 'https://www.aldi.es/folleto/semanal-51-2026.html');
eq('17/12: el folleto quincenal ya no aparece', visibleLeads(LEADS, at(2026, 12, 17)).map(x => x.lead.id), ['eroski-navidad-2026', 'lidl-alimentacion-2026-12-14', 'aldi-semanal-51-2026']);
eq('7/1/2027: no queda ninguna pista', visibleLeads(LEADS, at(2027, 1, 7)).length, 0);
eq('pistas de celebraciones', visibleLeads(LEADS, at(2026, 12, 13), 'especiales').map(x => x.lead.id), ['eroski-navidad-2026']);
check('pistas sin importes', LEADS.every(l => !/\d+[,.]\d{2}|€/.test(`${l.title} ${l.note}`)));

// ---------- próximo cambio (para retirar sin recargar) ----------
eq('13/12 mediodía → próximo cambio: medianoche del 14 en Madrid (23:00 UTC del 13)', nextChangeMs([...SAMPLES, ...LEADS], at(2026, 12, 13)), at(2026, 12, 13, 23, 0));
eq('15/12 → fin del folleto quincenal (medianoche del 17)', nextChangeMs([...SAMPLES, ...LEADS], at(2026, 12, 15)), at(2026, 12, 16, 23, 0));
eq('18/12 → fin de las ofertas (medianoche del 21)', nextChangeMs([...SAMPLES, ...LEADS], at(2026, 12, 18)), at(2026, 12, 20, 23, 0));
eq('8/1/2027 → nada cambia', nextChangeMs([...SAMPLES, ...LEADS], at(2027, 1, 8)), null);
eq('verano: medianoche de Madrid = 22:00 UTC', nextChangeMs([{ validFrom: '2026-07-02', validUntil: '2026-07-05' }], at(2026, 7, 1)), at(2026, 7, 1, 22, 0));

// ---------- R2.2: nueve comercios y tres niveles ----------
eq('nueve cadenas', STORE_ORDER.map(id => STORES[id].name), ['ALDI', 'Lidl', 'EROSKI', 'Carrefour', 'Mercadona', 'DIA', 'Alcampo', 'BM Supermercados', 'bonÀrea']);
check('cada comercio aparece una vez y existe', new Set(STORE_ORDER).size === 9 && STORE_ORDER.every(id => STORES[id]?.id === id) && Object.keys(STORES).length === 9);
check('sin tiendas inventadas: las cadenas no guardan direcciones (las tiendas llegan de la fuente o del catálogo)', STORE_ORDER.every(id => !('address' in STORES[id])));
check('cada comercio explica de dónde salen sus precios', STORE_ORDER.every(id => STORES[id].priceNote.trim().length > 10));
const D14 = at(2026, 12, 14), D13 = at(2026, 12, 13), D16 = at(2026, 12, 16), D17 = at(2026, 12, 17), D21 = at(2026, 12, 21);
eq('14/12: estado de cada comercio', STORE_ORDER.map(id => storePriceState(id, OFFERS, D14)),
  ['comprobada', 'comprobada', 'orientativa', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio']);
eq('13/12: Lidl aún no tiene ofertas vigentes, pero sí próximas (se muestran como próximas)', storePriceState('lidl', OFFERS, D13), 'comprobada');
eq('16/12: caduca el Especial XXL, pero ALDI sigue con su folleto semanal (hasta el 20)', storePriceState('aldi', OFFERS, D16), 'comprobada');
eq('16/12: ninguna oferta XXL (12–15/12) sigue visible', visibleOffers(OFFERS, D16).filter(x => x.offer.validUntil === '2026-12-15').length, 0);
eq('21/12: ALDI caduca del todo → sin precio reciente', storePriceState('aldi', OFFERS, D21), 'sin-precio');
eq('21/12: ninguna oferta de ALDI visible', visibleOffers(OFFERS, D21).filter(x => x.offer.store === 'aldi').length, 0);
eq('17/12: EROSKI caduca → sin precio reciente', storePriceState('eroski', OFFERS, D17), 'sin-precio');
eq('22/12: todos sin precio reciente', STORE_ORDER.map(id => storePriceState(id, OFFERS, at(2026, 12, 22))).every(s => s === 'sin-precio'), true);
check('solo ALDI, Lidl y EROSKI tienen importes', OFFERS.every(o => ['aldi', 'lidl', 'eroski'].includes(o.store)));
check('EROSKI solo como referencia orientativa', OFFERS.filter(o => o.store === 'eroski').every(o => o.confidence === 'orientativa'));
check('ALDI y Lidl comprobadas, con ficha de producto', OFFERS.filter(o => o.store !== 'eroski').every(o => o.confidence === 'comprobada' && /\/(producto|p)\//.test(new URL(o.sourceUrl).pathname)));

// Precios normalizados: comprobación matemática independiente (precio ÷ cantidad) de cada oferta cargada.
for (const o of OFFERS) {
  if (!o.quantity) { check(`${o.id}: sin cantidad exacta → sin precio normalizado`, o.unit === null && o.unitPriceCents === null); continue; }
  const exact = o.quantity.base === 'ud' ? o.priceCents / o.quantity.amount : o.priceCents / (o.quantity.amount / 1000);
  check(`${o.id}: precio normalizado ${o.unitPriceCents} = ${exact.toFixed(2)} redondeado`, Math.abs(o.unitPriceCents! - exact) <= 0.5 + 1e-9, exact);
}
eq('normalizado: 10,29 € / 1,2 kg = 8,58 €/kg (8,575 hacia arriba)', expectedUnitCents(1029, { amount: 1200, base: 'g' }), 858);
eq('normalizado: 0,85 € / 2 l = 0,43 €/l', expectedUnitCents(85, { amount: 2000, base: 'ml' }), 43);
eq('normalizado: 6,99 € / 50 cápsulas = 0,14 €/unidad', expectedUnitCents(699, { amount: 50, base: 'ud' }), 14);
check('precio normalizado incoherente (AOVE 5 l a 18,95 € con 4,14 €/l) → oferta rechazada',
  !isCompleteOffer({ ...SAMPLE, priceCents: 1895, quantity: { amount: 5000, base: 'ml' }, unit: 'l', unitPriceCents: 414 }));
check('unidad que no corresponde a la cantidad → rechazada', !unitPriceConsistent({ ...SAMPLE, unit: 'l' }));
check('peso aproximado con precio por kg → rechazada', !isCompleteOffer({ ...SAMPLE, quantity: null }));
check('precio anterior menor que el actual → rechazada', !isCompleteOffer({ ...SAMPLE, previousCents: 150 }));
check('nivel de confianza desconocido → rechazada', !isCompleteOffer({ ...SAMPLE, confidence: 'segura' as never }));

// Oportunidades generales
const top14 = topOpportunities(OFFERS, D14);
eq('14/12: cinco oportunidades, una por categoría (orden: sin condiciones, habitual, con precio anterior, precio final)',
  top14.map(x => x.offer.id), ['aldi-brocoli', 'lidl-lejia', 'aldi-sofrito', 'aldi-jamoncitos', 'aldi-capsulas']);
// Misma cadena y mismo producto: no se destaca la variante más cara por precio unitario mientras la otra esté vigente.
check('14/12: cápsulas Colombia → las de 0,14 €/ud (XXL), no las de 0,34 €/ud', top14.some(x => x.offer.id === 'aldi-capsulas') && !top14.some(x => x.offer.id === 'aldi-capsulas-lor'));
eq('16/12: caducadas las XXL, las cápsulas que quedan sí se destacan', topOpportunities(OFFERS, D16).find(x => x.offer.category === 'cafe-desayunos')?.offer.id, 'aldi-capsulas-lor');
check('variante más cara: solo frente a la misma cadena y unidad', topOpportunities([
  { ...SAMPLE, id: 'a1', store: 'aldi', product: 'Café', priceCents: 300, unitPriceCents: 150 },
  { ...SAMPLE, id: 'l1', store: 'lidl', product: 'Café', priceCents: 200, unitPriceCents: 100, coverage: { regions: ['ES-NC'] } },
], D14).length === 1 && topOpportunities([{ ...SAMPLE, id: 'a2', store: 'aldi', product: 'Café' }], D14).length === 1);
check('14/12: cinco categorías distintas', new Set(top14.map(x => x.offer.category)).size === 5);
check('oportunidades: solo comprobadas y no caducadas', [D13, D14, D16, D21].every(t => topOpportunities(OFFERS, t).every(x => x.offer.confidence === 'comprobada' && x.state !== undefined && validity(x.offer, t) !== 'caducada')));
check('oportunidades: el descuento grande no manda (la bayeta −55 % no es la de limpieza)', !top14.some(x => x.offer.id === 'aldi-bayeta'));
check('oportunidades: a igualdad, sin condiciones antes que con app o 2.ª unidad', top14.every(x => x.offer.condition === 'ninguna'));
eq('16/12: sin XXL de ALDI; quedan ALDI semanal y Lidl', topOpportunities(OFFERS, D16).map(x => x.offer.id), ['aldi-brocoli', 'lidl-lejia', 'aldi-sofrito', 'aldi-jamoncitos', 'aldi-capsulas-lor']);
check('16/12: ninguna oportunidad con vigencia acabada el 15', topOpportunities(OFFERS, D16).every(x => x.offer.validUntil >= '2026-12-16'));
eq('21/12: solo lo que sigue vigente (tomate, melón y berenjena hasta el 21)', topOpportunities(OFFERS, D21).map(x => x.offer.id), ['lidl-tomate-cherry']);
eq('22/12: ninguna oportunidad', topOpportunities(OFFERS, at(2026, 12, 22)).length, 0);
eq('13/12: las próximas de Lidl se muestran detrás de las vigentes', topOpportunities(OFFERS, D13).map(x => x.state), ['vigente', 'vigente', 'vigente', 'vigente', 'proxima']);

// Por categoría
check('máximo cinco por categoría', CATEGORIES.every(c => categoryOffers(OFFERS, D14, c.id).length <= 5));
eq('14/12 celebraciones: solo referencias orientativas de EROSKI', categoryOffers(OFFERS, D14, 'especiales').map(x => x.offer.confidence), ['orientativa', 'orientativa']);
eq('14/12 básicos: las comprobadas antes que la orientativa', categoryOffers(OFFERS, D14, 'basicos').map(x => x.offer.confidence).indexOf('orientativa'), -1);
eq('14/12 básicos: la referencia orientativa solo aparece si quedan huecos (hay 5 comprobadas)', categoryOffers(OFFERS, D14, 'basicos').length, 5);
eq('16/12 básicos: sin XXL; el bonito orientativo de EROSKI entra detrás de las comprobadas', categoryOffers(OFFERS, D16, 'basicos').map(x => x.offer.id), ['aldi-sofrito', 'aldi-aove', 'lidl-queso-burgos', 'lidl-tortilla-trigo', 'eroski-bonito']);
eq('21/12 básicos: sin ALDI ni Lidl (fin el 20) → vacía', categoryOffers(OFFERS, D21, 'basicos').map(x => x.offer.id), []);

// Comparaciones
const cmp14 = comparisons(OFFERS, D14);
// Codex: la tortilla de Lidl solo cuesta 2,34 €/kg con Lidl Plus → no se compara con los wraps de ALDI (precio libre).
eq('14/12: sin comparación (tortilla de Lidl solo con Lidl Plus)', cmp14.length, 0);
// Codex: el 13/12 la de Lidl aún no había empezado → nunca se compara una oferta próxima.
eq('13/12: nunca con ofertas próximas', comparisons(OFFERS, D13).length, 0);
{
  const A: Offer = { ...SAMPLE, id: 'ca', equivalence: 'e', zone: 'Península' };
  const B: Offer = { ...SAMPLE, id: 'cb', store: 'lidl', equivalence: 'e', zone: 'Navarra', priceCents: 300, unitPriceCents: 150 };
  const T = at(2026, 12, 15);
  eq('base: dos comprobadas, vigentes a la vez, sin condiciones, ámbitos de la guía → 1 comparación',
    comparisons([A, B], T).map(c => [c.items.map(i => i.offer.id), c.diffCents]), [[['ca', 'cb'], 50]]);
  eq('una próxima → 0', comparisons([A, { ...B, validFrom: '2026-12-16', validUntil: '2026-12-20' }], T).length, 0);
  eq('vigencias que no coinciden hoy (una caducada) → 0', comparisons([A, { ...B, validFrom: '2026-12-10', validUntil: '2026-12-14' }], T).length, 0);
  eq('una con Lidl Plus → 0', comparisons([A, { ...B, condition: 'app', previousCents: 350 }], T).length, 0);
  eq('una de 2.ª unidad → 0', comparisons([A, { ...B, condition: 'segunda-unidad', secondUnit: { discountPct: 50, priceCents: 150, combinable: false } }], T).length, 0);
  eq('una orientativa → 0', comparisons([A, { ...B, confidence: 'orientativa' }], T).length, 0);
  eq('precio ligado a tiendas concretas (no regional) → 0', comparisons([A, { ...B, zone: 'Tiendas adheridas', coverage: { municipalities: ['tudela'] } }], T).length, 0);
}
eq('16/12: sin comparación (ALDI caducada)', comparisons(OFFERS, D16).length, 0);
check('comparación: nunca entre comercios iguales ni unidades distintas', comparisons([
  { ...SAMPLE, id: 'c1', equivalence: 'x' }, { ...SAMPLE, id: 'c2', equivalence: 'x', priceCents: 300, unitPriceCents: 150 },
  { ...SAMPLE, id: 'c3', store: 'lidl', equivalence: 'y', quantity: { amount: 2, base: 'ud' }, unit: 'ud', unitPriceCents: 100 },
  { ...SAMPLE, id: 'c4', equivalence: 'y' },
], at(2026, 12, 15)).length === 0);
check('comparación: productos sin clave de equivalencia nunca se comparan', comparisons(OFFERS, D14).every(c => c.items.every(i => i.offer.equivalence === c.key)));

// ---------- 2.ª unidad: importes estructurados y calculados (hallazgo de Codex) ----------
const off = (id: string) => OFFERS.find(o => o.id === id)!;
eq('turrón: comprando 2 → 3,77 €, media 1,89 €, 7,54 €/kg (antes decía 7,56)', secondUnitDeal(off('eroski-turron')), { totalCents: 377, averageCents: 189, effectiveUnitCents: 754 });
eq('bonito: 12,67 €, media 6,34 €, 15,84 €/kg (antes decía 15,85)', secondUnitDeal(off('eroski-bonito')), { totalCents: 1267, averageCents: 634, effectiveUnitCents: 1584 });
eq('langostino: 16,57 €, media 8,29 €, 10,36 €/kg', secondUnitDeal(off('eroski-langostino')), { totalCents: 1657, averageCents: 829, effectiveUnitCents: 1036 });
const flat = (id: string) => off(id).conditions.replace(/\u00a0/g, ' ');
check('turrón: el texto muestra la cifra calculada, no la errónea', flat('eroski-turron').includes('7,54 €/kg') && !flat('eroski-turron').includes('7,56'), flat('eroski-turron'));
check('bonito: el texto muestra 15,84 €/kg', flat('eroski-bonito').includes('15,84 €/kg') && !flat('eroski-bonito').includes('15,85'), flat('eroski-bonito'));
check('langostino: total, media y €/kg calculados y nota del mostrador', ['16,57 €', '8,29 €/ud', '10,36 €/kg', '09/12'].every(t => flat('eroski-langostino').includes(t)), flat('eroski-langostino'));
check('combinables: cifras solo para 2 iguales y aviso de que la mezcla cambia el importe',
  flat('eroski-turron').includes('Comprando 2 iguales') && flat('eroski-turron').includes('depende de la combinación'));
check('no combinables: sin aviso de combinación', !flat('eroski-bonito').includes('combinación'));
check('2.ª unidad que no corresponde al descuento → rechazada', !isCompleteOffer({ ...off('eroski-langostino'), secondUnit: { discountPct: 70, priceCents: 300, combinable: false } }));
check('2.ª unidad: se admite truncado o redondeo del medio céntimo (3,82 o 3,83), nada más',
  [382, 383].every(c => secondUnitConsistent({ ...off('eroski-langostino'), secondUnit: { discountPct: 70, priceCents: c, combinable: false } }))
  && [381, 384].every(c => !secondUnitConsistent({ ...off('eroski-langostino'), secondUnit: { discountPct: 70, priceCents: c, combinable: false } })));
check('2.ª unidad sin datos → rechazada', !isCompleteOffer({ ...off('eroski-turron'), secondUnit: null }));
check('descuento imposible (0 % o 100 %) → rechazada', [0, 100].every(p => !secondUnitConsistent({ ...off('eroski-turron'), secondUnit: { discountPct: p, priceCents: 87, combinable: true } })));
check('datos de 2.ª unidad en una oferta sin esa condición → rechazada', !isCompleteOffer({ ...SAMPLE, secondUnit: { discountPct: 50, priceCents: 100, combinable: false } }));
eq('sin 2.ª unidad → sin cálculo ni texto', [secondUnitDeal(SAMPLE), secondUnitText(SAMPLE)], [null, null]);
check('EROSKI sigue siendo solo referencia orientativa (nunca oportunidad destacada)',
  OFFERS.filter(o => o.store === 'eroski').every(o => o.confidence === 'orientativa')
  && [D13, D14, D16].every(t => topOpportunities(OFFERS, t).every(x => x.offer.store !== 'eroski')));

// Recomendación de comercio
eq('14/12: ALDI concentra 4 de las 5 oportunidades vigentes', storeRecommendation(top14), { store: 'aldi', count: 4 });
eq('16/12: ALDI (semanal) concentra 4 de 5', storeRecommendation(topOpportunities(OFFERS, D16)), { store: 'aldi', count: 4 });
eq('13/12: ALDI concentra 4 oportunidades vigentes (la de Lidl aún es próxima y no cuenta)', storeRecommendation(topOpportunities(OFFERS, D13)), { store: 'aldi', count: 4 });
eq('21/12: una sola oportunidad → sin recomendación', storeRecommendation(topOpportunities(OFFERS, D21)), null);
eq('sin oportunidades → sin recomendación', storeRecommendation([]), null);

// Retirada automática al caducar (sin recargar)
eq('14/12 → próximo cambio: fin del Especial XXL (medianoche del 16)', nextChangeMs([...OFFERS, ...LEADS], D14), at(2026, 12, 15, 23, 0));

// ---------- R2.2: zona elegida (cobertura geográfica de cada oferta) ----------
{
  type AS = import('../../api/_lib/stores-data').AreaStore;
  const st = (id: string, chain: AS['chain'], region: AS['region'], city: string, km: number): AS =>
    ({ id, chain, name: chain, street: null, streetKey: null, house: null, area: false, city, region, lat: 42, lon: -1.6, source: 'geoapify', distanceKm: km });
  const navarra = [st('a1', 'aldi', 'ES-NC', 'Tudela', 17.2), st('l1', 'lidl', 'ES-NC', 'Tudela', 13.6), st('e1', 'eroski', 'ES-NC', 'Tudela', 13.5), st('m1', 'mercadona', 'ES-NC', 'Tudela', 17)];
  const aragon = [st('a2', 'aldi', 'ES-AR', 'Utebo', 3), st('l2', 'lidl', 'ES-AR', 'Utebo', 3), st('e2', 'eroski', 'ES-AR', 'Ainzón', 5)];
  const rioja = [st('e3', 'eroski', 'ES-RI', 'Alfaro', 4), st('l3', 'lidl', 'ES-RI', 'Alfaro', 4)];
  const ids = (o: readonly Offer[]) => new Set(o.map(x => x.store));
  check('todas las ofertas tienen cobertura válida', OFFERS.every(o => validCoverage(o.coverage)) && LEADS.every(l => validCoverage(l.coverage)));
  eq('Navarra (Tudela): ALDI Península y Lidl Navarra se aplican; EROSKI Hiper no (tienda sin identificar)', [...ids(offersForArea(OFFERS, navarra))].sort(), ['aldi', 'lidl']);
  // R2.2 defecto 2: los precios del folleto Hiper no se atribuyen a EROSKI City ni a otro EROSKI de Tudela.
  const tudelaEroski = [st('ec', 'eroski', 'ES-NC', 'Tudela', 3.6), st('ep', 'eroski', 'ES-NC', 'Tudela', 3.5), st('ea', 'eroski', 'ES-NC', 'Tudela', 6.2)].map((x, i) => ({ ...x, name: ['Eroski City', 'Eroski', 'Eroski'][i] }));
  eq('EROSKI City y otros EROSKI de Tudela: ninguna referencia del Hiper', offersForArea(OFFERS, tudelaEroski).length, 0);
  check('las tres referencias del Hiper: sin tienda asignada (no se inventa id)', OFFERS.filter(o => o.store === 'eroski').every(o => 'stores' in o.coverage && o.coverage.stores.length === 0), OFFERS.filter(o => o.store === 'eroski').map(o => o.coverage));
  check('siguen siendo ofertas completas (datos y cálculos intactos)', OFFERS.filter(o => o.store === 'eroski').length === 3 && OFFERS.filter(o => o.store === 'eroski').every(isCompleteOffer));
  eq('el folleto de EROSKI se mantiene como referencia separada en Tudela', leadsForArea(LEADS, tudelaEroski).map(l => l.id), ['eroski-hiper-quincenal-2026-12', 'eroski-navidad-2026']);
  eq('resumen con solo EROSKI de Tudela: EROSKI sin precio reciente', chainSummaries(tudelaEroski, offersForArea(OFFERS, tudelaEroski), D14).find(c => c.chain === 'eroski')!.state, 'sin-precio');
  // Cuando exista una ficha oficial en el catálogo, solo esa tienda recibe los precios.
  const hiperOffer = { ...OFFERS.find(o => o.id === 'eroski-bonito')!, coverage: { stores: ['cat-eroski-prueba'] } } as Offer;
  const hiperCat = { ...st('cat-eroski-prueba', 'eroski', 'ES-NC', 'Tudela', 6), source: 'catalogo' as const };
  eq('cobertura por tienda: solo la ficha del catálogo con ese id', [
    nearestCovered(hiperOffer, [...tudelaEroski, hiperCat])?.id, nearestCovered(hiperOffer, tudelaEroski),
    nearestCovered(hiperOffer, [{ ...hiperCat, source: 'geoapify' as const }]), nearestCovered(hiperOffer, [{ ...hiperCat, id: 'cat-otra-tienda' }]),
  ], ['cat-eroski-prueba', null, null, null]);
  eq('cobertura por tienda: ids válidos', [validCoverage({ stores: [] }), validCoverage({ stores: ['cat-eroski-prueba'] }), validCoverage({ stores: ['eroski-tudela'] }), validCoverage({ stores: [''] })], [true, true, false, false]);
  eq('Aragón: ALDI (Península) sí; Lidl (precio de Navarra) no; EROSKI (folleto de Tudela) no', [...ids(offersForArea(OFFERS, aragon))], ['aldi']);
  eq('La Rioja (Alfaro): ni Lidl Navarra ni EROSKI Tudela', offersForArea(OFFERS, rioja).length, 0);
  eq('Canarias: ALDI Península no se aplica', offersForArea(OFFERS, [st('a9', 'aldi', 'ES-CN', 'Las Palmas', 2)]).length, 0);
  eq('tienda sin comunidad conocida: no se presupone cobertura', offersForArea(OFFERS, [st('a8', 'aldi', null, 'Tudela', 2)]).length, 0);
  eq('zona sin ninguna tienda: ninguna oferta', offersForArea(OFFERS, []).length, 0);
  eq('Buñuel a 5 km (sin supermercados): ninguna oferta ni folleto', [offersForArea(OFFERS, []).length, leadsForArea(LEADS, []).length], [0, 0]);
  eq('folletos: en Aragón solo el de ALDI', leadsForArea(LEADS, aragon).map(l => l.store), ['aldi']);
  // R2.2 cierre: enlaces geográficos. Nunca se enlaza la tienda de Tudela si la zona elegida no la tiene como más cercana.
  const tudelaLidl = STORES.lidl.tudelaUrl!, lidlWeb = STORES.lidl.url;
  eq('enlace: Tudela con una sola tienda de la cadena y la más cercana → su página', chainLink('lidl', navarra), { url: tudelaLidl, local: true });
  eq('enlace: Zaragoza (Utebo) → web oficial, no la tienda de Tudela', chainLink('lidl', aragon), { url: lidlWeb, local: false });
  eq('enlace: Madrid → web oficial', chainLink('aldi', [st('a5', 'aldi', 'ES-MD', 'Madrid', 1)]), { url: STORES.aldi.url, local: false });
  eq('enlace: la más cercana en Utebo aunque haya otra en Tudela → web oficial', chainLink('lidl', [st('l9', 'lidl', 'ES-AR', 'Utebo', 1), ...navarra]), { url: lidlWeb, local: false });
  eq('enlace: dos tiendas de la cadena en Tudela (no se sabe cuál) → web oficial', chainLink('eroski', tudelaEroski), { url: STORES.eroski.url, local: false });
  eq('folletos de EROSKI Tudela: enlazan la página de EROSKI Tudela, no la portada', LEADS.filter(l => l.store === 'eroski').map(l => l.sourceUrl), [STORES.eroski.tudelaUrl, STORES.eroski.tudelaUrl]);
  check('folletos de cobertura regional: sin instrucciones ligadas a Tudela', LEADS.filter(l => 'regions' in l.coverage).every(l => !/tudela/i.test(`${l.title} ${l.note}`)));
  eq('enlace: sin tiendas en la zona → web oficial', chainLink('aldi', []), { url: STORES.aldi.url, local: false });
  eq('enlace: tienda sin localidad → web oficial', chainLink('aldi', [{ ...st('a7', 'aldi', 'ES-NC', 'x', 1), city: null }]), { url: STORES.aldi.url, local: false });
  eq('enlace: «TUDELA» sin distinguir mayúsculas → su página', chainLink('aldi', [st('a6', 'aldi', 'ES-NC', 'TUDELA', 2)]).local, true);
  eq('enlace: cadena sin página local (Mercadona en Tudela) → web oficial', chainLink('mercadona', navarra), { url: STORES.mercadona.url, local: false });
  eq('enlace: otras cadenas de la zona no influyen', chainLink('aldi', [st('l8', 'lidl', 'ES-AR', 'Utebo', 0.5), st('a1', 'aldi', 'ES-NC', 'Tudela', 17)]).local, true);
  check('enlaces: siempre https y de la web oficial de la cadena', STORE_ORDER.every(id => [navarra, aragon, []].every(a => {
    const u = new URL(chainLink(id, a).url); return u.protocol === 'https:' && u.hostname === new URL(STORES[id].url).hostname;
  })));
  eq('tienda más cercana con cobertura', nearestCovered(OFFERS.find(o => o.store === 'lidl')!, [st('l9', 'lidl', 'ES-AR', 'Utebo', 1), ...navarra])?.id, 'l1');
  const sum = chainSummaries(navarra, offersForArea(OFFERS, navarra), D14);
  eq('resumen: las nueve cadenas siempre presentes', sum.map(c => c.chain), STORE_ORDER);
  eq('resumen Navarra 14/12: estados (EROSKI sin precio: Hiper sin identificar)', sum.map(c => c.state), ['comprobada', 'comprobada', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio', 'sin-precio']);
  eq('resumen: tiendas por cadena', sum.map(c => c.stores.length), [1, 1, 1, 0, 1, 0, 0, 0, 0]);
  eq('resumen Aragón: Lidl con tienda pero sin precio aplicable', chainSummaries(aragon, offersForArea(OFFERS, aragon), D14).find(c => c.chain === 'lidl')!.state, 'sin-precio');
  // Comparaciones solo con ofertas aplicables a la zona: una de Lidl Navarra no se compara en Aragón.
  const lidlTwin: Offer = { ...SAMPLE, id: 'lidl-gemela', store: 'lidl', zone: 'Navarra', equivalence: 'g', coverage: { regions: ['ES-NC'] } };
  const aldiTwin: Offer = { ...SAMPLE, id: 'aldi-gemela', store: 'aldi', zone: 'Península', equivalence: 'g', priceCents: 300, unitPriceCents: 150, coverage: { regions: ['ES-AR', 'ES-NC'] } };
  const T = at(2026, 12, 15);
  eq('comparación en Navarra (ambas aplicables)', comparisons(offersForArea([lidlTwin, aldiTwin], navarra), T).length, 1);
  eq('sin comparación en Aragón (la de Lidl no se aplica)', comparisons(offersForArea([lidlTwin, aldiTwin], aragon), T).length, 0);
  eq('oportunidades en Aragón 14/12: solo ALDI', [...new Set(topOpportunities(offersForArea(OFFERS, aragon), D14).map(x => x.offer.store))], ['aldi']);
  check('caducidad: en Navarra el 16/12 ya no queda ninguna XXL de ALDI', topOpportunities(offersForArea(OFFERS, navarra), D16).every(x => x.offer.validUntil !== '2026-12-15'));
  eq('caducidad: en Navarra el 21/12 ya no queda ALDI', [...new Set(topOpportunities(offersForArea(OFFERS, navarra), D21).map(x => x.offer.store))], ['lidl']);
  eq('caducidad: en Aragón el 21/12 no queda ninguna oferta', topOpportunities(offersForArea(OFFERS, aragon), D21).length, 0);
}

// ---------- R2.2: petición, respuesta y preferencias ----------
{
  const g = storesRequest({ kind: 'gps', lat: 41.979812, lon: -1.444519 }, 20);
  eq('GPS: URL sin coordenadas', g.url, '/api/stores');
  eq('GPS: coordenadas redondeadas a 2 decimales, en el cuerpo', JSON.parse(String(g.init.body)), { op: 'stores', radius: 20, lat: '41.98', lon: '-1.44' });
  eq('localidad: solo el identificador', JSON.parse(String(storesRequest({ kind: 'locality', id: 'bunuel' }, 5).init.body)), { op: 'stores', radius: 5, locality: 'bunuel' });
  const okStore = { id: 'x1', chain: 'lidl', name: 'Lidl', street: null, streetKey: null, house: null, area: false, city: 'Tudela', region: 'ES-NC', lat: 42, lon: -1.6, source: 'geoapify' };
  const resp = parseStoresResponse({ center: { lat: 42, lon: -1.6 }, radiusKm: 20, truncated: false, others: 3,
    stores: [okStore, { ...okStore, id: 'x2', chain: 'otra' }, { ...okStore, id: 'x3', lat: 'a' }, { ...okStore, id: 'x4', region: 'ES-XX' }, null,
      { ...okStore, id: 'x5', area: 'no' }, { ...okStore, id: 'x6', house: 3 }, { ...okStore, id: 'x7', streetKey: undefined }] });
  eq('respuesta válida; tiendas mal formadas descartadas', [resp?.stores.map(s => s.id), resp?.others], [['x1'], 3]);
  eq('respuesta sin centro o con radio no permitido → null', [parseStoresResponse({ radiusKm: 20, stores: [] }), parseStoresResponse({ center: { lat: 1, lon: 1 }, radiusKm: 30, stores: [] }), parseStoresResponse(null)], [null, null, null]);
  // ---- búsqueda libre de municipios ----
  const hit = { id: 'p1', name: 'Castejón', province: 'ES-NA', provinceName: 'Navarra', region: 'ES-NC' as const, regionName: 'Navarra', lat: 42.168912, lon: -1.689433 };
  const pr = storesRequest({ kind: 'place', place: hit }, 50);
  eq('municipio elegido: solo centro redondeado y radio (ni nombre, ni provincia, ni comunidad)', JSON.parse(String(pr.init.body)), { op: 'stores', radius: 50, lat: '42.17', lon: '-1.69' });
  eq('municipio elegido: distancias desde su centro exacto', exactOrigin({ kind: 'place', place: hit }), { lat: 42.168912, lon: -1.689433 });
  eq('localidad de la lista: el centro lo da el servidor', exactOrigin({ kind: 'locality', id: 'bunuel' }), null);
  eq('radios 5/10/20/50 con municipio elegido', [5, 10, 20, 50].map(r => JSON.parse(String(storesRequest({ kind: 'place', place: hit }, r as 5).init.body)).radius), [5, 10, 20, 50]);
  const lr = localitiesRequest('  Castejón  ');
  eq('petición de sugerencias: texto normalizado, en el cuerpo, misma URL', [lr?.url, lr?.query, JSON.parse(String(lr?.init.body))], ['/api/stores', 'Castejón', { op: 'localities', q: 'Castejón' }]);
  eq('sin consulta si el texto no es válido', ['', 'Ca', 'x'.repeat(61), 'Calle 3'].map(localitiesRequest), [null, null, null, null]);
  check('espera breve entre pulsaciones', LOCALITY_DEBOUNCE_MS >= 300 && LOCALITY_DEBOUNCE_MS <= 800);
  const pl = parseLocalitiesResponse({ query: 'Castejón', results: [hit, { ...hit, id: 'p2', province: 'ES-CU', region: 'ES-CM' }, { ...hit, id: 'p3', province: 'ES-Z' },
    { ...hit, id: 'p4', lat: 48.85, lon: 2.35 }, { ...hit, id: 'p5', province: 'ES-XX' }, { ...hit, id: 'p6', name: '' }, null] });
  eq('respuesta de sugerencias: descarta incoherentes (provincia de otra comunidad, fuera de España…)', pl?.results.map(h => h.id), ['p1', 'p2']);
  eq('nombres de provincia y comunidad tomados de las tablas, no del servidor', pl?.results.map(h => localityLabel(h)), ['Castejón · Navarra', 'Castejón · Cuenca (Castilla-La Mancha)']);
  eq('respuesta de sugerencias inválida → null', [parseLocalitiesResponse(null), parseLocalitiesResponse({ results: [] }), parseLocalitiesResponse({ query: 'x', results: 3 })], [null, null, null]);
  // La localidad declarada no atribuye ofertas: solo cuentan las tiendas encontradas y su comunidad.
  const navarraDeclarada = { kind: 'place' as const, place: hit };
  check('elegir un municipio de Navarra no hace aplicables ofertas de Navarra con tiendas de La Rioja',
    JSON.stringify(Object.keys(JSON.parse(String(storesRequest(navarraDeclarada, 20).init.body)))) === '["op","radius","lat","lon"]');

  eq('preferencias por defecto', [SHOP_PREFS_KEY, parseShopPrefs(null), DEFAULT_SHOP_PREFS], ['isla-compras-v1', { locality: 'bunuel', radiusKm: 20 }, { locality: 'bunuel', radiusKm: 20 }]);
  eq('preferencias válidas', parseShopPrefs('{"locality":"tudela","radiusKm":50}'), { locality: 'tudela', radiusKm: 50 });
  eq('preferencias corruptas o con coordenadas → por defecto y sin coordenadas', [parseShopPrefs('{"locality":"marte","radiusKm":30,"lat":41.9}'), parseShopPrefs('no json')],
    [{ locality: 'bunuel', radiusKm: 20 }, { locality: 'bunuel', radiusKm: 20 }]);
  eq('distancia formateada', [formatKm(13.56), formatKm(0.04), formatKm(49.85)].map(t => t.replace('\u00a0', ' ')), ['13,6 km', '0,0 km', '49,9 km']);
}

// ---------- formato ----------
eq('euros', formatCents(209), '2,09 €');
eq('precio por kg', formatUnitPrice(105, 'kg'), '1,05 €/kg');
eq('precio por unidad', formatUnitPrice(30, 'ud'), '0,30 €/unidad');
eq('día', formatDay('2026-12-20'), '20/12/2026');

console.log(`shopping: ${ok} OK, ${fail} FAIL`);
if (fail) process.exit(1);
