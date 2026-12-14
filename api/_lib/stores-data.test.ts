// Pruebas de la lógica de supermercados cercanos (api/_lib/stores-data.ts). Datos ficticios; sin red.
// Uso: npx tsx api/_lib/stores-data.test.ts      VERBOSE=1 para listar también las superadas.
import {
  normalizeLocalityQuery, localityFromResult, dedupeLocalities, provinceFromPostcode, PROVINCES, REGIONS, UNIPROVINCIAL, LOCALITY_MAX_RESULTS,
  chainOf, chainFromTags, isClosed, placeFromFeature, dedupe, sameStore, streetKeyOf, houseOf, acceptGeocode, storesInArea,
  catalogPlaces, validCatalogStore, isStoreRadius, localityById,
  LOCALITIES, DEFAULT_LOCALITY, DEFAULT_RADIUS, STORE_RADII_KM, STORE_EXCEPTIONS, PENINSULA, distanceKm,
  type StorePlace, type CatalogStore,
} from './stores-data';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

// ---------- cadenas: nombres reales vistos en OpenStreetMap ----------
const cases: [string[], string | null][] = [
  [['Mercadona'], 'mercadona'], [['Lidl'], 'lidl'], [['ALDI'], 'aldi'], [['Eroski City'], 'eroski'], [['Carrefour Express'], 'carrefour'],
  [['Alcampo'], 'alcampo'], [['Mi Alcampo'], 'alcampo'], [['Simply Market'], 'alcampo'],
  [['BonÀrea'], 'bonarea'], [['Bon Area'], 'bonarea'], [['BM'], 'bm'], [['BM Urban'], 'bm'], [['Supermercado BM'], 'bm'],
  [['Dia'], 'dia'], [['DIA'], 'dia'], [['La Plaza de DIA'], 'dia'], [['Maxi Dia'], 'dia'], [['Dia Market'], 'dia'],
  // no son ninguna de las nueve cadenas (o son otra enseña): se descartan
  [['Día Jesús y Mila'], null], [['Caprabo'], null], [['Covirán'], null], [['Decathlon Tudela'], null], [['Aceite Artajo'], null],
  [['Metalistas Perez'], null], [['Bazar Murchante'], null], [['Diagonal Market'], null], [['BMW'], null], [[''], null],
  // la marca manda sobre el nombre
  [['Lidl', 'Supermercado del barrio'], 'lidl'],
];
for (const [texts, want] of cases) eq(`cadena de «${texts.join(' / ')}»`, chainOf(texts), want);

// ---------- resultados de Geoapify ----------
const PID = (n: number) => `51${String(n).padStart(6, '0')}abcdef0123456789abcdef0123456789`;
const feat = (n: number, o: Record<string, unknown> = {}, raw: Record<string, unknown> = {}) => ({
  type: 'Feature', properties: { place_id: PID(n), name: 'Lidl', street: 'Calle Ficticia', housenumber: '3', city: 'Pueblo',
    iso3166_2: 'ES-NC', lat: 42.0, lon: -1.6, categories: ['commercial', 'commercial.supermarket'],
    datasource: { sourcename: 'openstreetmap', raw: { shop: 'supermarket', ...raw } }, ...o },
});
eq('resultado completo', placeFromFeature(feat(1)), { id: PID(1), chain: 'lidl', name: 'Lidl', street: 'Calle Ficticia, 3', streetKey: 'calle ficticia', house: '3', area: false, city: 'Pueblo', region: 'ES-NC', lat: 42, lon: -1.6, source: 'geoapify' });
eq('dibujado como edificio → area', placeFromFeature(feat(12, { categories: ['building', 'building.commercial', 'commercial', 'commercial.supermarket'] }))?.area, true);
eq('sin número de calle', placeFromFeature(feat(2, { housenumber: undefined }))?.street, 'Calle Ficticia');
eq('marca de OSM manda: «Super Pepe» con brand Dia → dia', placeFromFeature(feat(3, { name: 'Super Pepe' }, { brand: 'Dia' }))?.chain, 'dia');
eq('negocio mal etiquetado (Decathlon) → descartado', placeFromFeature(feat(4, { name: 'Decathlon Tudela' })), null);
eq('sin nombre → descartado', placeFromFeature(feat(5, { name: undefined })), null);
eq('sin identificador válido → descartado', placeFromFeature(feat(6, { place_id: 'x' })), null);
eq('coordenadas fuera de España → descartado', placeFromFeature(feat(7, { lat: 48.85, lon: 2.35 })), null);
eq('coordenadas no numéricas → descartado', placeFromFeature(feat(8, { lat: '42' })), null);
eq('comunidad desconocida → región null (no se inventa)', placeFromFeature(feat(9, { iso3166_2: 'ES-XX' }))?.region, null);
eq('texto saneado y acotado', placeFromFeature(feat(10, { name: 'Lidl <b>\n Centro</b>' + 'x'.repeat(300) }))?.name.length, 120);
check('sin etiquetas HTML en el texto', !/[<>]/.test(placeFromFeature(feat(11, { name: 'Lidl <script>' }))!.name));
eq('basura → null', [placeFromFeature(null), placeFromFeature({}), placeFromFeature({ properties: 3 })], [null, null, null]);

// ---------- R2.2 defecto 1: enseña, cierres y categoría ----------
const brand = (b: string | null, o: string | null, n: string | null) => chainFromTags(b, o, n);
eq('Caprabo con operador Eroski → descartado (no se convierte en EROSKI)', brand('Caprabo', 'Eroski', 'Caprabo'), null);
eq('marca Caprabo con nombre «Eroski» → descartado', brand('Caprabo', null, 'Eroski'), null);
eq('marca Alcampo con operador DIA% → conflicto, descartado', brand('Alcampo', 'DIA%', 'Alcampo'), null);
eq('marca Lidl con nombre «Mercadona» → conflicto, descartado', brand('Lidl', null, 'Mercadona'), null);
eq('marca Eroski, operador franquiciado (razón social) → EROSKI', brand('Eroski', 'Peninsulaco S.L.', 'Eroski City'), 'eroski');
eq('sin marca: decide el nombre; operador coherente → DIA', brand(null, 'Dia', 'Dia'), 'dia');
eq('sin marca ni nombre de cadena: el operador solo no basta', brand(null, 'Mercadona S.A.', 'Supermercado'), null);
eq('marca DIA% (sin espacio) → DIA', brand('DIA%', null, 'Dia'), 'dia');
eq('marca Simply con nombre Simply Market → Alcampo', brand('Simply', 'Simply', 'Simply Market'), 'alcampo');
eq('Caprabo como feature completo → descartado', placeFromFeature(feat(20, { name: 'Caprabo' }, { brand: 'Caprabo', operator: 'Eroski' })), null);
const NOW = Date.UTC(2026, 11, 14, 11);
eq('cierres explícitos → descartado', [
  { 'disused:shop': 'supermarket' }, { 'abandoned:shop': 'supermarket' }, { 'demolished:shop': 'supermarket' }, { 'construction:shop': 'supermarket' },
  { disused: 'yes' }, { opening_hours: 'closed' }, { opening_hours: 'off' }, { end_date: '2025-06-30' }, { end_date: '2025' },
].map(r => isClosed(r, 'Lidl', NOW)), [true, true, true, true, true, true, true, true, true]);
eq('etiquetas históricas o normales → NO es un cierre', [
  { 'was:shop': 'convenience' }, { 'was:name': 'Caprabo' }, { old_name: 'Dia' }, { 'disused:amenity': '' }, { 'disused:building': 'yes' },
  { opening_hours: 'Mo-Sa 09:00-21:30; Su off' }, { opening_hours: 'PH off' }, { end_date: '2027-01-31' }, { end_date: 'pronto' },
  { check_date: '2020-01-01' }, { disused: 'no' },
].map(r => isClosed(r, 'Lidl', NOW)), [false, false, false, false, false, false, false, false, false, false, false]);
eq('actividad anterior cerrada (no es el supermercado) → NO es un cierre', [
  { shop: 'supermarket', 'disused:amenity': 'cafe' }, { shop: 'supermarket', 'abandoned:amenity': 'bar' }, { shop: 'supermarket', 'disused:shop': 'convenience' },
  { shop: 'supermarket', 'demolished:amenity': 'fuel' }, { shop: 'supermarket', 'construction:amenity': 'restaurant' },
].map(r => isClosed(r, 'Dia', NOW)), [false, false, false, false, false]);
eq('el propio supermercado cerrado o abandonado → cierre', [
  { 'disused:shop': 'supermarket' }, { shop: 'supermarket', 'abandoned:shop': 'supermarket' }, { 'removed:shop': 'supermarket' }, { 'razed:shop': 'Supermarket ' },
].map(r => isClosed(r, 'Dia', NOW)), [true, true, true, true]);
eq('feature: supermercado que antes fue café → se conserva', placeFromFeature(feat(28, { name: 'Dia' }, { 'disused:amenity': 'cafe' }), NOW)?.chain, 'dia');
eq('feature: supermercado abandonado → descartado', placeFromFeature(feat(29, { name: 'Dia' }, { 'abandoned:shop': 'supermarket' }), NOW), null);
eq('nombre «Dia (cerrado)» → cierre; «Dia» → no', [isClosed({}, 'Dia (cerrado)', NOW), isClosed({}, 'Dia', NOW)], [true, false]);
eq('feature cerrado → descartado', placeFromFeature(feat(21, {}, { 'disused:shop': 'supermarket' }), NOW), null);
eq('feature con historia (was:shop) → se conserva', placeFromFeature(feat(22, {}, { 'was:shop': 'convenience' }), NOW)?.chain, 'lidl');
eq('fin de vigencia futura → se conserva', placeFromFeature(feat(23, {}, { end_date: '2027-06-30' }), NOW)?.chain, 'lidl');
eq('categoría incompatible: shop=general → descartado', placeFromFeature(feat(24, {}, { shop: 'general' })), null);
eq('categoría incompatible: mercado municipal (amenity=marketplace) → descartado', placeFromFeature(feat(25, {}, { amenity: 'marketplace' })), null);
eq('sin categoría commercial.supermarket → descartado', placeFromFeature(feat(26, { categories: ['commercial', 'commercial.food_and_drink'] })), null);
eq('sin categorías → descartado', placeFromFeature(feat(27, { categories: undefined })), null);

// ---------- R2.2 defecto 4: duplicados solo con evidencia de identidad ----------
const P = (id: string, chain: StorePlace['chain'], lat: number, lon: number, o: Partial<StorePlace> = {}): StorePlace =>
  ({ id, chain, name: chain, street: 'Calle Mayor, 3', streetKey: 'calle mayor', house: '3', area: false, city: 'Pueblo', region: 'ES-NC', lat, lon, source: 'geoapify', ...o });
const near = 0.0005; // ~55 m en latitud
eq('misma dirección completa a ~55 m → uno', dedupe([P('a', 'alcampo', 42, -1.6), P('b', 'alcampo', 42 + near, -1.6)]).length, 1);
eq('misma dirección pero a ~220 m → dos', dedupe([P('a', 'alcampo', 42, -1.6), P('b', 'alcampo', 42 + 4 * near, -1.6)]).length, 2);
eq('cadenas distintas en el mismo punto → dos', dedupe([P('a', 'dia', 42, -1.6), P('b', 'eroski', 42, -1.6)]).length, 2);
eq('solo cercanía (mismo punto, calles distintas) → dos', dedupe([P('a', 'dia', 42, -1.6), P('b', 'dia', 42, -1.6, { street: 'Calle Otra', streetKey: 'calle otra' })]).length, 2);
eq('misma calle, números distintos → dos', dedupe([P('a', 'dia', 42, -1.6), P('b', 'dia', 42, -1.6, { house: '5' })]).length, 2);
eq('misma calle sin número, dos puntos → dos', dedupe([P('a', 'dia', 42, -1.6, { house: null }), P('b', 'dia', 42, -1.6, { house: null })]).length, 2);
eq('misma calle, uno con número y otro sin él → dos', dedupe([P('a', 'dia', 42, -1.6), P('b', 'dia', 42, -1.6, { house: null })]).length, 2);
eq('mismo nombre y calle, punto + edificio a 11 m → uno', dedupe([P('a', 'eroski', 42, -1.6, { house: null }), P('b', 'eroski', 42.0001, -1.6, { house: null, area: true })]).length, 1);
eq('mismo nombre y calle, punto + edificio a ~55 m → dos', dedupe([P('a', 'eroski', 42, -1.6, { house: null }), P('b', 'eroski', 42 + near, -1.6, { house: null, area: true })]).length, 2);
eq('punto + edificio, misma calle pero otro nombre → dos', dedupe([P('a', 'alcampo', 42, -1.6, { house: null }), P('b', 'alcampo', 42.0001, -1.6, { house: null, area: true, name: 'Simply Market' })]).length, 2);
eq('sin calle: nunca se unen', dedupe([P('a', 'dia', 42, -1.6, { street: null, streetKey: null, house: null }), P('b', 'dia', 42, -1.6, { street: null, streetKey: null, house: null })]).length, 2);
eq('se conserva el que tiene número… (misma dirección: los dos lo tienen) → el de menor id', dedupe([P('b', 'dia', 42, -1.6), P('a', 'dia', 42, -1.6)]).map(s => s.id), ['a']);
eq('catálogo: con la misma dirección sustituye al registro de OSM', dedupe([P('a', 'dia', 42, -1.6), P('cat-x', 'dia', 42, -1.6, { source: 'catalogo' })]).map(s => s.id), ['cat-x']);
eq('catálogo: sin la misma dirección NO elimina el registro cercano', dedupe([P('a', 'dia', 42, -1.6, { street: 'Calle Otra, 3', streetKey: 'calle otra' }), P('cat-x', 'dia', 42, -1.6, { source: 'catalogo' })]).length, 2);
eq('claves de dirección', [streetKeyOf('Calle de Meléndez Valdés'), streetKeyOf('  CALLE  de  meléndez-valdés '), houseOf('3 B'), houseOf('s/n'), houseOf('S/N'), houseOf('km 97')],
  ['calle de melendez valdes', 'calle de melendez valdes', '3b', null, null, null]);
// Las 20 parejas reales del piloto (14/12/2026): misma cadena a menos de 120 m. Antes se unían todas.
type Side = [string, string | null, string | null, boolean];
const REAL_PAIRS: [StorePlace['chain'], number, Side, Side, string][] = [
["bm", 40.7, ["BM", "Pasaje San Francisco", null, false], ["Supermercado BM", "Calle La Sardina", null, true], "Alfaro"],
["dia", 89.6, ["Dia", "Costanilla de los Ángeles", "6", false], ["Dia", "Calle de Campomanes", "6", false], "Madrid"],
["alcampo", 112.9, ["Alcampo", "Calle de Atocha", "80", false], ["Mi Alcampo", "Calle de Fúcar", null, false], "Madrid"],
["dia", 109.9, ["Dia Market", "Calle de Sagasta", "18", false], ["Dia", "Calle de Manuel Silvela", "9", false], "Madrid"],
["mercadona", 15.6, ["Mercadona", "Paseo de los Melancólicos", "30", true], ["Mercadona", "Paseo de los Melancólicos", "30", false], "Madrid"],
["alcampo", 1.3, ["Simply Market", "Calle de Meléndez Valdés", null, false], ["Alcampo", "Calle de Meléndez Valdés", null, false], "Madrid"],
["alcampo", 109.0, ["Alcampo", "Calle Tomás Borrás", null, false], ["Alcampo", "Calle Alonso Carbonell", "3", false], "Madrid"],
["alcampo", 17.7, ["Alcampo", "Calle Florida", null, false], ["Alcampo", "Calle Miraflores", "15", false], "Zaragoza"],
["alcampo", 89.4, ["Alcampo", "Calle de la Salina", null, false], ["Alcampo", "Paseo de María Agustín", null, false], "Zaragoza"],
["alcampo", 105.9, ["Alcampo", "Paseo de María Agustín", null, false], ["Alcampo", "Plaza de Emilio Alfaro Gracia", null, false], "Zaragoza"],
["mercadona", 63.1, ["Mercadona", "Calle Monasterio de Samos", null, false], ["Mercadona", "Calle del Monasterio de Poblet", "10", false], "Zaragoza"],
["dia", 50.6, ["La Plaza de DIA", "Calle de Santa Teresa de Jesús", null, false], ["La Plaza de DIA", "Calle de Félix Latassa", "25", false], "Zaragoza"],
["dia", 75.3, ["La Plaza de DIA", "Calle de Santa Teresa de Jesús", null, false], ["Dia", "Calle San Juan de la Cruz", null, false], "Zaragoza"],
["eroski", 16.5, ["Eroski", "Calle Nicanor Villa", null, true], ["Eroski", "Calle Nicanor Villa", null, false], "Zaragoza"],
["alcampo", 23.0, ["Alcampo", "Calle de Leopoldo Romeo", null, true], ["Alcampo", "Calle Rodrigo Rebolledo", null, false], "Zaragoza"],
["alcampo", 56.1, ["Alcampo", "Calle Batalla de Arapiles", null, false], ["Alcampo", "Avenida de Pablo Gargallo", "98", false], "Zaragoza"],
["alcampo", 75.3, ["Alcampo", "Avenida de Madrid", null, false], ["Simply Market", "Calle de Julián Sanz Ibáñez", null, false], "Zaragoza"],
["mercadona", 80.1, ["Mercadona", "Calle de Agustina Atienza Cobos", null, false], ["Mercadona", "Avenida de Madrid", null, false], "Zaragoza"],
["alcampo", 69.7, ["Alcampo", "Calle de la Vía", null, false], ["Alcampo", "Calle Embarcadero", null, false], "Zaragoza"],
["alcampo", 23.0, ["Alcampo", "Calle Eugenio Lucas", "1", true], ["Alcampo", "Calle Eugenio Lucas", "1", true], "Zaragoza"],
];
const fromSide = (id: string, chain: StorePlace['chain'], [name, street, num, area]: Side, lat: number): StorePlace =>
  ({ id, chain, name, street, streetKey: streetKeyOf(street), house: houseOf(num), area, city: 'X', region: null, lat, lon: -1, source: 'geoapify' });
const merged = REAL_PAIRS.filter(([chain, m, a, b]) => sameStore(fromSide('a', chain, a, 42), fromSide('b', chain, b, 42 + m / 111195)))
  .map(([, , a, b, city]) => `${city}: ${a[0]} ${a[1]} ${a[2] ?? ''} = ${b[0]} ${b[1]} ${b[2] ?? ''}`.replace(/\s+/g, ' ').trim());
eq('parejas reales: solo se unen las 3 con identidad acreditada; las otras 17 se conservan', merged, [
  'Madrid: Mercadona Paseo de los Melancólicos 30 = Mercadona Paseo de los Melancólicos 30',
  'Zaragoza: Eroski Calle Nicanor Villa = Eroski Calle Nicanor Villa',
  'Zaragoza: Alcampo Calle Eugenio Lucas 1 = Alcampo Calle Eugenio Lucas 1',
]);

// ---------- zona: radio en línea recta ----------
const O = { lat: 42, lon: -1.6 };
const kmNorth = (km: number) => 42 + km / 111.195; // 1° de latitud ≈ 111,195 km (R = 6371,0088 km)
const ring = [P('r4', 'lidl', kmNorth(4.9), -1.6), P('r6', 'aldi', kmNorth(5.1), -1.6), P('r19', 'dia', kmNorth(19.9), -1.6), P('r21', 'bm', kmNorth(20.1), -1.6), P('r49', 'eroski', kmNorth(49.9), -1.6), P('r51', 'carrefour', kmNorth(50.1), -1.6)];
eq('5 km', storesInArea(ring, O, 5, []).map(s => s.id), ['r4']);
eq('10 km', storesInArea(ring, O, 10, []).map(s => s.id), ['r4', 'r6']);
eq('20 km', storesInArea(ring, O, 20, []).map(s => s.id), ['r4', 'r6', 'r19']);
eq('50 km', storesInArea(ring, O, 50, []).map(s => s.id), ['r4', 'r6', 'r19', 'r21', 'r49']);
check('distancia incluida y ordenada', storesInArea(ring, O, 50, []).every((s, i, a) => i === 0 || a[i - 1].distanceKm <= s.distanceKm));
check('distancia = haversine', Math.abs(storesInArea(ring, O, 5, [])[0].distanceKm - distanceKm(O.lat, O.lon, kmNorth(4.9), -1.6)) < 1e-9);
eq('sin tiendas → lista vacía', storesInArea([], O, 50, []), []);
const catalogStore: CatalogStore = { id: 'cat-bm-ficticio', chain: 'bm', name: 'BM ficticio', street: 'Calle Mayor', streetKey: 'calle mayor', house: null, area: false, city: 'Pueblo', region: 'ES-NC',
  lat: kmNorth(3), lon: -1.6, sourceUrl: 'https://www.bmsupermercados.es/tienda-ficticia', checkedOn: '2026-12-14' };
eq('catálogo local: se añade la tienda que falta', storesInArea(ring, O, 5, catalogPlaces([catalogStore])).map(s => s.id), ['cat-bm-ficticio', 'r4']);
check('catálogo: exige ficha oficial de su cadena', validCatalogStore(catalogStore) && !validCatalogStore({ ...catalogStore, sourceUrl: 'https://www.openstreetmap.org/node/1' })
  && !validCatalogStore({ ...catalogStore, sourceUrl: 'http://www.bmsupermercados.es/x' }) && !validCatalogStore({ ...catalogStore, checkedOn: 'ayer' }));
check('catálogo: exige dirección identificable', !validCatalogStore({ ...catalogStore, streetKey: null }) && !validCatalogStore({ ...catalogStore, streetKey: 'Calle Mayor' })
  && !validCatalogStore({ ...catalogStore, house: 's/n' }));
eq('catálogo inválido no entra', catalogPlaces([{ ...catalogStore, sourceUrl: 'https://ejemplo.invalid/x' }]), []);
eq('catálogo real: vacío (ninguna tienda comprobada que falte en la fuente)', STORE_EXCEPTIONS.length, 0);

// ---------- localidades y radios ----------
eq('radios', STORE_RADII_KM, [5, 10, 20, 50]);
check('radio válido', isStoreRadius(5) && isStoreRadius(50) && !isStoreRadius(30) && !isStoreRadius('20') && !isStoreRadius(NaN));
eq('por defecto: Buñuel, 20 km', [DEFAULT_LOCALITY, DEFAULT_RADIUS, localityById(DEFAULT_LOCALITY)?.label], ['bunuel', 20, 'Buñuel']);
eq('localidades', LOCALITIES.map(l => l.label), ['Buñuel', 'Tudela', 'Corella', 'Cintruénigo', 'Lodosa', 'Zaragoza', 'Madrid']);
check('centros conocidos dentro de España; el resto se geocodifica (null)', LOCALITIES.every(l => l.center === null || (l.center.lat > 36 && l.center.lat < 44 && l.center.lon > -10 && l.center.lon < 4)));
eq('localidad desconocida o texto libre → null', [localityById('pamplona'), localityById('Buñuel'), localityById(3)], [null, null, null]);
eq('Península: 15 comunidades, sin islas, Ceuta ni Melilla', [PENINSULA.length, ['ES-IB', 'ES-CN', 'ES-CE', 'ES-ML'].some(r => (PENINSULA as string[]).includes(r))], [15, false]);

// ---------- R2.2 defecto 3: la geocodificación debe ser el municipio pedido ----------
// Campos de las respuestas REALES de Geoapify guardadas en el piloto (14/12/2026).
const REAL_GEOCODE: Record<string, Record<string, unknown>> = {
  bunuel: { result_type: 'city', name: 'Buñuel', city: 'Buñuel', postcode: '31540', county: 'Ribera', state: 'Navarra', state_code: 'NC', iso3166_2: 'ES-NC', iso3166_2_sublevel: 'ES-NA', country_code: 'es', lat: 41.9797495, lon: -1.444881, rank: { confidence: 1, confidence_city_level: 1, match_type: 'full_match' } },
  tudela: { result_type: 'city', name: 'Tudela', city: 'Tudela', postcode: '31500', county: 'Ribera', state: 'Navarra', state_code: 'NC', iso3166_2: 'ES-NC', iso3166_2_sublevel: 'ES-NA', country_code: 'es', lat: 42.078314, lon: -1.638662, rank: { confidence: 1, confidence_city_level: 1, match_type: 'full_match' } },
  zaragoza: { result_type: 'city', name: 'Zaragoza', city: 'Zaragoza', postcode: '50001', county: 'Zaragoza', state: 'Aragón', state_code: 'AR', iso3166_2: 'ES-AR', iso3166_2_sublevel: 'ES-Z', country_code: 'es', lat: 41.6521342, lon: -0.8809428, rank: { confidence: 1, confidence_city_level: 1, match_type: 'full_match' } },
  madrid: { result_type: 'city', name: 'Madrid', city: 'Madrid', state: 'Comunidad de Madrid', state_code: 'MD', iso3166_2: 'ES-MD', country_code: 'es', lat: 40.416782, lon: -3.703507, rank: { confidence: 1, confidence_city_level: 1, match_type: 'full_match' } },
};
for (const id of Object.keys(REAL_GEOCODE)) {
  const loc = localityById(id)!;
  eq(`geocodificación real de ${loc.label}: aceptada, mismo centro que el guardado`, acceptGeocode(REAL_GEOCODE[id], loc), loc.center);
}
const corella = localityById('corella')!;
const corellaOk = { ...REAL_GEOCODE.tudela, name: 'Corella', city: 'Corella', postcode: '31591', lat: 42.1149, lon: -1.7836 }; // estructura real; centro ficticio
check('Corella con estructura real correcta → aceptada', acceptGeocode(corellaOk, corella) !== null);
const edificioMadrid = { ...REAL_GEOCODE.madrid, result_type: 'building', name: 'Edificio Corella', city: 'Madrid', postcode: '28001' };
eq('pedir Corella y recibir un edificio de Madrid → rechazado', acceptGeocode(edificioMadrid, corella), null);
eq('resultados que no son Corella → todos rechazados', [
  { ...corellaOk, result_type: 'street' }, { ...corellaOk, result_type: 'postcode' }, { ...corellaOk, name: 'Corera', city: 'Corera' },
  { ...corellaOk, city: 'Tudela', name: 'Tudela' }, { ...corellaOk, iso3166_2: 'ES-RI' }, { ...corellaOk, iso3166_2_sublevel: 'ES-LO' },
  { ...corellaOk, postcode: '26540' }, { ...corellaOk, country_code: 'fr' }, { ...corellaOk, rank: { confidence: 0.5 } },
  { ...corellaOk, rank: { confidence: 1, confidence_city_level: 0.4 } }, { ...corellaOk, rank: undefined }, { ...corellaOk, lat: 48.85, lon: 2.35 },
  { ...corellaOk, lat: '42.1' }, null, 'Corella',
].map(r => acceptGeocode(r, corella)), Array(15).fill(null));
eq('nombre con otra grafía de tildes/mayúsculas → aceptado', acceptGeocode({ ...corellaOk, city: 'CORELLA', name: 'CORELLA' }, corella) !== null, true);
eq('provincia sin acreditar en comunidad pluriprovincial → rechazado', acceptGeocode({ ...REAL_GEOCODE.zaragoza, iso3166_2_sublevel: undefined, postcode: undefined }, localityById('zaragoza')!), null);
eq('Zaragoza con provincia de Huesca → rechazado', acceptGeocode({ ...REAL_GEOCODE.zaragoza, iso3166_2_sublevel: 'ES-HU' }, localityById('zaragoza')!), null);
check('todas las localidades declaran municipio, comunidad, provincia y prefijo postal',
  LOCALITIES.every(l => l.expect.name === l.label && /^ES-[A-Z]{1,2}$/.test(l.expect.province) && /^\d{2}$/.test(l.expect.postcodePrefix)));

// ---------- búsqueda libre de municipios ----------
eq('texto: válido y normalizado', ['Pamplona', '  San   Adrián ', "L'Hospitalet", 'Pamplona/Iruña', 'Castejón de Sos', 'Sta. Cruz'].map(normalizeLocalityQuery),
  ['Pamplona', 'San Adrián', "L'Hospitalet", 'Pamplona/Iruña', 'Castejón de Sos', 'Sta. Cruz']);
eq('texto: vacío, corto, largo o con caracteres no admitidos → null', ['', '  ', 'Pa', 'x'.repeat(61), 'Calle Mayor 3', '<script>', 'Tudela%', '-Tudela', 42, null, 'a'.repeat(500)].map(normalizeLocalityQuery),
  Array(11).fill(null));
eq('provincia por código postal', ['31500', '50001', '26540', '28001', '01001', '52001', '53001', '00000', '3150', 'abcde', 31500].map(provinceFromPostcode),
  ['ES-NA', 'ES-Z', 'ES-LO', 'ES-M', 'ES-VI', 'ES-ML', null, null, null, null, null]);
check('provincias: 50 + Ceuta y Melilla, cada una en una comunidad válida', Object.keys(PROVINCES).length === 52 && Object.values(PROVINCES).every(p => p.region in REGIONS));
check('comunidades uniprovinciales: una sola provincia cada una', UNIPROVINCIAL.every(r => Object.values(PROVINCES).filter(p => p.region === r).length === 1));
// Estructura REAL del piloto (geocodificaciones guardadas); place_id ficticio.
const withId = (r: Record<string, unknown>, n: number) => ({ ...r, place_id: PID(100 + n) });
eq('resultado real de Tudela → municipio con provincia y comunidad', localityFromResult(withId(REAL_GEOCODE.tudela, 1), 'Tude'),
  { id: PID(101), name: 'Tudela', province: 'ES-NA', provinceName: 'Navarra', region: 'ES-NC', regionName: 'Navarra', lat: 42.078314, lon: -1.638662 });
eq('resultado real de Zaragoza → provincia de Zaragoza, Aragón', [localityFromResult(withId(REAL_GEOCODE.zaragoza, 2), 'zaragoza')].map(h => h && [h.provinceName, h.regionName]), [['Zaragoza', 'Aragón']]);
eq('resultado real de Madrid (sin código de provincia ni postal) → comunidad uniprovincial', localityFromResult(withId(REAL_GEOCODE.madrid, 3), 'Madrid')?.province, 'ES-M');
eq('resultado real de Buñuel buscando «bunuel» (sin tilde) → aceptado', localityFromResult(withId(REAL_GEOCODE.bunuel, 4), 'bunuel')?.name, 'Buñuel');
const tud = withId(REAL_GEOCODE.tudela, 5);
eq('candidatos que no son el municipio buscado → rechazados', [
  { ...tud, result_type: 'building' }, { ...tud, result_type: 'street' }, { ...tud, result_type: 'postcode' }, { ...tud, result_type: 'county' },
  { ...tud, country_code: 'fr' }, { ...tud, place_id: 'x' }, { ...tud, city: undefined, name: undefined },
  { ...tud, iso3166_2: 'ES-XX' }, { ...tud, iso3166_2_sublevel: 'ES-XX' },
  { ...tud, iso3166_2_sublevel: 'ES-Z' },                    // provincia de otra comunidad
  { ...tud, postcode: '50001' },                             // código postal de otra provincia
  { ...tud, iso3166_2: 'ES-AR', iso3166_2_sublevel: undefined, postcode: undefined }, // pluriprovincial sin provincia acreditada
  { ...tud, lat: 48.85, lon: 2.35 }, { ...tud, lat: '42' }, null, 'Tudela',
].map(r => localityFromResult(r, 'Tudela')), Array(16).fill(null));
eq('nombre que no contiene lo escrito → rechazado (no se hace pasar por la población pedida)', localityFromResult(tud, 'Corella'), null);
// Homónimos (estructura real, valores ficticios): se conservan los dos, distinguidos por provincia y comunidad.
const homonimos = [
  localityFromResult({ ...tud, place_id: PID(201), name: 'Castejón', city: 'Castejón', postcode: '31590', iso3166_2_sublevel: 'ES-NA', lat: 42.17, lon: -1.69 }, 'Castejón'),
  localityFromResult({ ...tud, place_id: PID(202), name: 'Castejón', city: 'Castejón', postcode: '16500', iso3166_2: 'ES-CM', iso3166_2_sublevel: 'ES-CU', lat: 40.3, lon: -2.5 }, 'Castejón'),
  localityFromResult({ ...tud, place_id: PID(203), name: 'Castejón', city: 'Castejón', postcode: '31590', iso3166_2_sublevel: 'ES-NA', lat: 42.171, lon: -1.691 }, 'Castejón'), // repetido
];
eq('homónimos: dos municipios distintos, repetido quitado, orden del proveedor', dedupeLocalities(homonimos.filter(h => h !== null)).map(h => `${h.name} · ${h.provinceName} (${h.regionName})`),
  ['Castejón · Navarra (Navarra)', 'Castejón · Cuenca (Castilla-La Mancha)']);
eq('como mucho 6 sugerencias', dedupeLocalities(Array.from({ length: 10 }, (_, i) => ({ ...homonimos[0]!, id: PID(300 + i), lat: 36 + i }))).length, LOCALITY_MAX_RESULTS);

// ---------- autocompletado REAL (Geoapify, 14/12/2026: Corella, Castejón, Pamplona; campos copiados tal cual) ----------
// El autocompletado real no trae iso3166_2_sublevel y casi nunca código postal: la provincia llega en county_code.
const REAL_AUTOCOMPLETE: Record<string, Record<string, unknown>[]> = {"Corella":[{"place_id":"5130945d7a45a1fcbf594bd70231bf0e4540f00101f9019f3d050000000000c00208920307436f72656c6c61","result_type":"city","country_code":"es","name":"Corella","city":"Corella","postcode":"31591","county":"Ribera","state":"Navarra","state_code":"NC","iso3166_2":"ES-NC","lat":42.1152097,"lon":-1.7893729}],"Castejón":[{"place_id":"51328111ead877df3f59db1bd71aa5414540f00101f901ee44050000000000c0020892031043617374656ac3b36e20646520536f73","result_type":"city","country_code":"es","name":"Castejón de Sos","city":"Castejón de Sos","postcode":"22465","county":"Huesca","county_code":"HU","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":42.5128511,"lon":0.4916899},{"place_id":"5134e895fc992b04c059e71890bdde304440f00101f901e12e050000000000c0020892030943617374656ac3b36e","result_type":"city","country_code":"es","name":"Castejón","city":"Castejón","county":"Cuenca","county_code":"CU","state":"Castilla-La Mancha","state_code":"CM","iso3166_2":"ES-CM","lat":40.3817975,"lon":-2.5212898},{"place_id":"517f89d3a46f0dfbbf59a52435fe8e154540f00101f9010e34050000000000c0020892030943617374656ac3b36e","result_type":"city","country_code":"es","name":"Castejón","city":"Castejón","county":"Ribera","state":"Navarra","state_code":"NC","iso3166_2":"ES-NC","lat":42.1684263,"lon":-1.6907803},{"place_id":"5145da21591bbecebf59c7f484251ecf4440f00101f901eb44050000000000c0020892031543617374656ac3b36e206465204d6f6e6567726f73","result_type":"city","country_code":"es","name":"Castejón de Monegros","city":"Castejón de Monegros","county":"Huesca","county_code":"HU","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":41.6181075,"lon":-0.2401766},{"place_id":"5199373dde9a2ac43f596a38c02731fb4440f00101f901ec44050000000000c0020892031443617374656ac3b36e2064656c205075656e7465","result_type":"city","country_code":"es","name":"Castejón del Puente","city":"Castejón del Puente","county":"Huesca","county_code":"HU","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":41.9624376,"lon":0.1575502},{"place_id":"51db60f25025d4f6bf590696c8aaad7f4440f00101f9019147050000000000c0020892031343617374656ac3b36e20646520546f726e6f73","result_type":"city","country_code":"es","name":"Castejón de Tornos","city":"Castejón de Tornos","county":"Teruel","county_code":"TE","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":40.9974874,"lon":-1.4267934},{"place_id":"51c272dfc5564b06c05969e04735ec774440f00101f901e633050000000000c0020892031443617374656ac3b36e2064652048656e61726573","result_type":"city","country_code":"es","name":"Castejón de Henares","city":"Castejón de Henares","county":"Guadalajara","county_code":"GU","state":"Castilla-La Mancha","state_code":"CM","iso3166_2":"ES-CM","lat":40.936896,"lon":-2.7867866},{"place_id":"5166005e55acd0efbf5928075850bdfd4440f00101f901c537050000000000c0020892031643617374656ac3b36e2064652056616c64656a617361","result_type":"city","country_code":"es","name":"Castejón de Valdejasa","city":"Castejón de Valdejasa","postcode":"50612","county":"Zaragoza","county_code":"Z","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":41.9823399,"lon":-0.9942228},{"place_id":"518e869d7301f9fcbf594a57fa1a93a74440f00101f901c637050000000000c0020892031643617374656ac3b36e206465206c61732041726d6173","result_type":"city","country_code":"es","name":"Castejón de las Armas","city":"Castejón de las Armas","county":"Zaragoza","county_code":"Z","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":41.3091768,"lon":-1.8107924},{"place_id":"51d91c8c7d6e2dfabf59e9d1f99573974440f00101f901c337050000000000c0020892031343617374656ac3b36e20646520416c61726261","result_type":"city","country_code":"es","name":"Castejón de Alarba","city":"Castejón de Alarba","county":"Zaragoza","county_code":"Z","state":"Aragón","state_code":"AR","iso3166_2":"ES-AR","lat":41.1832149,"lon":-1.6360917}],"Pamplona":[{"place_id":"517cbf2c488e6ffabf590ce71a6668684540f00101f9015141050000000000c0020892030850616d706c6f6e61","result_type":"city","country_code":"es","name":"Pamplona","city":"Pamplona","county":"Comarca de Pamplona","state":"Navarra","state_code":"NC","iso3166_2":"ES-NC","iso3166_2_sublevel":"ES-NA","lat":42.815686,"lon":-1.6522353}]};
const realHits = (q: string) => dedupeLocalities(REAL_AUTOCOMPLETE[q].map(r => localityFromResult(r, q)).filter((h): h is NonNullable<typeof h> => h !== null));
const lbl = (h: { name: string; provinceName: string; regionName: string }) => `${h.name} · ${h.provinceName} (${h.regionName})`;
eq('real Corella → Corella, Navarra', realHits('Corella').map(lbl), ['Corella · Navarra (Navarra)']);
eq('real Pamplona → Pamplona, Navarra', realHits('Pamplona').map(lbl), ['Pamplona · Navarra (Navarra)']);
eq('real Castejón: los 10 resultados son municipios válidos (ninguno se pierde)',
  REAL_AUTOCOMPLETE['Castejón'].map(r => localityFromResult(r, 'Castejón')?.province ?? null),
  ['ES-HU', 'ES-CU', 'ES-NA', 'ES-HU', 'ES-HU', 'ES-TE', 'ES-GU', 'ES-Z', 'ES-Z', 'ES-Z']);
eq('real Castejón: 6 sugerencias en el orden del proveedor', realHits('Castejón').map(lbl), [
  'Castejón de Sos · Huesca (Aragón)', 'Castejón · Cuenca (Castilla-La Mancha)', 'Castejón · Navarra (Navarra)',
  'Castejón de Monegros · Huesca (Aragón)', 'Castejón del Puente · Huesca (Aragón)', 'Castejón de Tornos · Teruel (Aragón)']);
const homon = realHits('Castejón').filter(h => h.name === 'Castejón');
eq('real Castejón: Navarra y Cuenca diferenciados (id, provincia, comunidad, centro)',
  [homon.length, new Set(homon.map(h => h.id)).size, homon.map(h => `${h.province}|${h.region}`).sort(), distanceKm(homon[0].lat, homon[0].lon, homon[1].lat, homon[1].lon) > 100],
  [2, 2, ['ES-CU|ES-CM', 'ES-NA|ES-NC'], true]);
const cue = REAL_AUTOCOMPLETE['Castejón'][1];
eq('county_code: inexistente, de otra comunidad, mal formado o contradictorio → rechazado', [
  { ...cue, county_code: 'XX' }, { ...cue, county_code: 'NA' }, { ...cue, county_code: 'Z' }, { ...cue, county_code: 'cu' }, { ...cue, county_code: 7 },
  { ...cue, iso3166_2_sublevel: 'ES-GU' },             // dos provincias distintas
  { ...cue, postcode: '19001' },                       // código postal de Guadalajara
  { ...cue, county_code: undefined },                  // pluriprovincial sin provincia acreditada
].map(r => localityFromResult(r, 'Castejón')), Array(8).fill(null));
eq('county_code coherente con sublevel y código postal → aceptado', localityFromResult({ ...cue, iso3166_2_sublevel: 'ES-CU', postcode: '16500' }, 'Castejón')?.province, 'ES-CU');

console.log(`stores-data: ${pass} OK, ${fail} FAIL`);
if (fail) process.exit(1);
