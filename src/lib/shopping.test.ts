// Pruebas de la guía de compras (R2.1). Ejecutar: npx tsx src/lib/shopping.test.ts
import {
  CATEGORIES, STORES, OFFERS, LEADS, CHECKED_ON, madridDay, validity, isCompleteOffer, visibleOffers, visibleLeads,
  nextChangeMs, formatCents, formatUnitPrice, formatDay, type Offer,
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
eq('enlaces oficiales de los comercios', Object.values(STORES).map(s => s.url), [
  'https://www.eroski.es/localizador-de-tiendas/hipermercado/navarra/tudela/eroski-tudela/',
  'https://www.carrefour.es/tiendas-carrefour/hipermercados/carrefour/tudela.aspx',
  'https://www.lidl.es/s/es-ES/tiendas/tudela/ctra-zaragoza-km-97/',
  'https://www.aldi.es/encuentra-tu-supermercado/encuentra-tu-supermercado/tudela/vial-transversal-2-s%2Fn/3604779.html',
]);
eq('ALDI Tudela identificada', [STORES['aldi-tudela'].name, STORES['aldi-tudela'].address], ['ALDI Tudela', 'Vial Transversal 2 s/n, Tudela']);
check('ALDI Tudela no promete existencias de ofertas nacionales', /no confirma existencias/.test(STORES['aldi-tudela'].offersNote));
check('desplazamiento: prioriza la visita habitual en todas', CATEGORIES.filter(c => c.id !== 'especiales').every(c => /visita habitual/.test(c.trip)));
check('desplazamiento: sin conclusiones de ahorro («compensa ir», «merece la pena desplazarse»)', CATEGORIES.every(c => !/compensa ir|compensa planificar|merece la pena desplazarse|acumula/i.test(c.trip)));
check('desplazamiento: menciona coste del viaje o cantidad necesaria', CATEGORIES.every(c => /viaje|cantidad|consumir|usar|gastar/i.test(c.trip)));
// Ninguna promoción sin trazabilidad se muestra como verificada.
eq('ofertas verificadas en el piloto (las de ALDI no tienen fuente estable)', OFFERS.length, 0);
check('todas las ofertas cargadas tienen fuente estable y datos completos', OFFERS.every(isCompleteOffer));

// Oferta FICTICIA solo para probar la lógica (fuente con ruta estable de un dominio oficial).
const SAMPLE: Offer = {
  id: 'ficticia-1', store: 'aldi-tudela', zone: 'Península', category: 'fruta-verdura', product: 'Producto ficticio', brand: null,
  format: 'Malla de 2 kg', priceCents: 200, unitPriceCents: 100, unit: 'kg', previousCents: null,
  validFrom: '2026-12-14', validUntil: '2026-12-20', sourceUrl: 'https://www.aldi.es/producto/ficticio-123.html',
  conditions: 'Ejemplo de prueba.', checkedOn: CHECKED_ON,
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
eq('datos reales: ninguna oferta visible', visibleOffers(OFFERS, at(2026, 12, 15)).length, 0);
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

// ---------- formato ----------
eq('euros', formatCents(209), '2,09 €');
eq('precio por kg', formatUnitPrice(105, 'kg'), '1,05 €/kg');
eq('precio por unidad', formatUnitPrice(30, 'ud'), '0,30 €/unidad');
eq('día', formatDay('2026-12-20'), '20/12/2026');

console.log(`shopping: ${ok} OK, ${fail} FAIL`);
if (fail) process.exit(1);
