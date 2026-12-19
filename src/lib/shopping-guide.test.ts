// Pruebas de la guía de Compras R3 (src/lib/shopping-guide.ts). Datos ficticios. Uso: npx tsx src/lib/shopping-guide.test.ts
import {
  CATEGORY_GUIDE, CHAIN_PROFILES, CHAIN_NAMES, OCU_2026, AREA_SUMMARY, offersUrl, provinceOf, parseOffersResponse, stillValid,
  weekInsights, categoryWeek, topInCategory, type WeeklyOffer,
} from './shopping-guide';
import { CHAIN_IDS, type AreaStore } from '../../api/_lib/stores-data';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

// ---------- contenido de la guía ----------
eq('perfil para las nueve cadenas', Object.keys(CHAIN_PROFILES).sort(), [...CHAIN_IDS].sort());
check('cada perfil tiene puntos fuertes, débiles y nota de ofertas', Object.values(CHAIN_PROFILES).every(p => p.strengths.length > 0 && p.weaknesses.length > 0 && p.weeklyNote.length > 0 && p.summary.length > 0));
eq('ofertas automáticas solo donde hay fuente real (ALDI y Lidl)', Object.values(CHAIN_PROFILES).filter(p => p.weekly === 'automatica').map(p => p.chain).sort(), ['aldi', 'lidl']);
eq('Mercadona: no hace folletos', CHAIN_PROFILES.mercadona.weekly, 'no-hace-folletos');
eq('cinco categorías de la guía, sin repetir', [...new Set(CATEGORY_GUIDE.map(g => g.id))].length, 5);
check('cada categoría: respuesta, 2–4 cadenas recomendadas y un dato', CATEGORY_GUIDE.every(g => g.answer && g.picks.length >= 2 && g.picks.length <= 4 && g.tip && g.picks.every(p => CHAIN_IDS.includes(p.chain) && p.why.length > 10)));
check('sin cadenas repetidas dentro de una categoría', CATEGORY_GUIDE.every(g => new Set(g.picks.map(p => p.chain)).size === g.picks.length));
check('fuentes HTTPS de la OCU y de la zona', OCU_2026.url.startsWith('https://www.ocu.org/') && AREA_SUMMARY.url.startsWith('https://'));
const allText = JSON.stringify([CATEGORY_GUIDE, CHAIN_PROFILES]);
check('la guía no promete ahorros garantizados', !/garantiz|siempre (es|sale) m[aá]s barat/i.test(allText));

// ---------- provincia de la zona ----------
eq('provincia: Buñuel → Navarra', provinceOf({ kind: 'locality', id: 'bunuel' }, null), 'ES-NA');
eq('provincia: Zaragoza → Zaragoza', provinceOf({ kind: 'locality', id: 'zaragoza' }, null), 'ES-Z');
const place = { id: 'x', name: 'Logroño', province: 'ES-LO', region: 'ES-RI', provinceName: 'La Rioja', regionName: 'La Rioja', lat: 42.46, lon: -2.44 };
eq('provincia: municipio buscado', provinceOf({ kind: 'place', place } as never, null), 'ES-LO');
const store = (region: string | null) => ({ id: 's', chain: 'lidl', name: 'Lidl', street: null, streetKey: null, house: null, area: false, city: null, region, lat: 0, lon: 0, source: 'geoapify', distanceKm: 1 }) as AreaStore;
eq('provincia GPS: comunidad uniprovincial (La Rioja)', provinceOf({ kind: 'gps', lat: 42.4, lon: -2.4 }, [store('ES-RI')]), 'ES-LO');
eq('provincia GPS: comunidad con varias provincias → Navarra por defecto', provinceOf({ kind: 'gps', lat: 41.6, lon: -0.9 }, [store('ES-AR')]), 'ES-NA');
eq('provincia GPS: sin tiendas → Navarra por defecto', provinceOf({ kind: 'gps', lat: 41.6, lon: -0.9 }, null), 'ES-NA');
eq('URL: solo la provincia, codificada', offersUrl('ES-NA'), '/api/offers?province=ES-NA');

// ---------- respuesta del servidor ----------
const offer = (o: Partial<WeeklyOffer> = {}): WeeklyOffer => ({
  id: 'aldi-1', chain: 'aldi', title: 'Aguacates', brand: null, format: '420 g', priceCents: 169, previousCents: 245, discountPct: 31, promo: null,
  multiUnit: false, condition: 'ninguna', category: 'fruta-verdura', validFrom: '2026-12-14', validUntil: '2026-12-20',
  url: 'https://www.aldi.es/producto/aguacates-1.html', scope: 'Península', reference: false, ...o,
});
const body = (offers: unknown[]) => ({ province: 'ES-NA', provinceName: 'Navarra', sources: [{ chain: 'aldi', ok: true, fetchedAt: null, url: 'x' }], offers });
eq('respuesta válida', parseOffersResponse(body([offer()]))?.offers.length, 1);
eq('respuesta sin estructura → null', [parseOffersResponse(null), parseOffersResponse({ offers: 'x' })], [null, null]);
const bad = [
  offer({ url: 'https://evil.example/x' }), offer({ url: 'https://www.lidl.es/p/x/p1' }), offer({ chain: 'dia' as never }),
  offer({ priceCents: -1 }), offer({ priceCents: 1.5 }), offer({ validFrom: '2026-12-21' }), offer({ validUntil: '20/12/2026' }),
  offer({ category: 'bazar' as never }), offer({ discountPct: 120 }), offer({ title: '' }), offer({ condition: 'tarjeta' as never }),
];
eq('ofertas mal formadas, con enlaces ajenos o fechas inválidas → descartadas', parseOffersResponse(body(bad))?.offers.length, 0);

// ---------- vigencia en el móvil ----------
const at = (iso: string) => Date.parse(iso);
eq('vigente el domingo 20 a las 23:30 (Madrid)', stillValid([offer()], at('2026-12-20T22:30:00Z')).length, 1);
eq('caducada el lunes 21 a las 0:00 (Madrid)', stillValid([offer()], at('2026-12-20T23:00:00Z')).length, 0);
eq('futura: no aparece antes de empezar', stillValid([offer({ validFrom: '2026-12-21', validUntil: '2026-12-27' })], at('2026-12-20T12:00:00Z')).length, 0);

// ---------- conclusiones ----------
const fv = [1, 2, 3].map(i => offer({ id: `a${i}`, title: `Fruta ${i}`, discountPct: 10 * i }));
const lidl = [offer({ id: 'l1', chain: 'lidl', category: 'carne-pescado', discountPct: 20, url: 'https://www.lidl.es/p/x/p1' })];
eq('conclusión con 3 o más ofertas en una categoría', weekInsights([...fv, ...lidl]), ['ALDI destaca esta semana en fruta y verdura: 3 ofertas, hasta −30 %.']);
eq('sin conclusión con menos de 3', weekInsights(lidl), []);
eq('«otros» no genera conclusiones', weekInsights([1, 2, 3].map(i => offer({ id: `o${i}`, category: 'otros' }))), []);
eq('resumen de categoría', categoryWeek([...fv, ...lidl], 'fruta-verdura').map(c => [c.chain, c.count, c.bestPct]), [['aldi', 3, 30]]);
eq('mejores de la categoría por rebaja', topInCategory(fv, 'fruta-verdura', 2).map(o => o.id), ['a3', 'a2']);
const clean = [1, 2, 3, 4].map(i => offer({ id: `c${i}`, category: 'limpieza-higiene' }));
eq('alimentación antes que limpieza aunque tenga menos ofertas', weekInsights([...clean, ...fv])[0].includes('fruta y verdura'), true);
eq('nombres de cadena para las nueve', Object.keys(CHAIN_NAMES).length, 9);

console.log(`shopping-guide: ${pass} OK, ${fail} FAIL`);
if (fail) process.exit(1);
