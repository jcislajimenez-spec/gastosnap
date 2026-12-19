// Pruebas de src/lib/fuel.ts (comparación de gasolineras) con estaciones FICTICIAS.
// Uso: npx tsx src/lib/fuel.test.ts      VERBOSE=1 para listar también las superadas.
import { sourceInstantMs } from '../../api/_lib/fuel-data';
import {
  placeLine, distinctName, habitualLabel, parseLitersCenti, roundDiv, costCents, grossSavingCents, formatEuros, formatPrice, formatKm, formatLiters,
  mapsDirectionsUrl, appleMapsDirectionsUrl, googleMapsAppUrl, googleMapsLink, isAppleMobile, roundForServer, compareStations, parseFuelResponse, parsePrefs, DEFAULT_PREFS,
  formatSourceDate, sourceFreshness, sourceExpiresAtMs, stationsRequest, municipiosRequest, FAR_EXTRA_KM, distanceKm,
  priceValidity, EMERGENCY_MAX_MS, MAX_HISTORICAL_AGE_MS,
  type FuelStation,
} from './fuel';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
// Los textos de importe usan espacio indivisible antes de la unidad: en las expectativas se escribe un espacio normal.
const sp = (t: string) => t.replace(/\u00a0/g, ' ');

// ---------- litros ----------
eq('50 l', parseLitersCenti('50'), 5000);
eq('40 l', parseLitersCenti('40'), 4000);
eq('40,5 l', parseLitersCenti('40,5'), 4050);
eq('40.25 l', parseLitersCenti('40.25'), 4025);
eq('espacios', parseLitersCenti(' 45 '), 4500);
eq('3 decimales no', parseLitersCenti('40,125'), null);
eq('0 l no', parseLitersCenti('0'), null);
eq('0,5 l no', parseLitersCenti('0,5'), null);
eq('1 l sí', parseLitersCenti('1'), 100);
eq('150 l sí', parseLitersCenti('150'), 15000);
eq('151 l no', parseLitersCenti('151'), null);
eq('negativo no', parseLitersCenti('-40'), null);
eq('vacío no', parseLitersCenti(''), null);
eq('texto no', parseLitersCenti('cincuenta'), null);
eq('miles no', parseLitersCenti('1.000'), null);

// ---------- dinero exacto ----------
eq('roundDiv exacto', roundDiv(5000, 1000), 5);
eq('roundDiv mitad hacia arriba', roundDiv(2500, 1000), 3);
eq('roundDiv bajo la mitad', roundDiv(2499, 1000), 2);
eq('roundDiv negativo mitad', roundDiv(-2500, 1000), -3);
eq('roundDiv sin -0', Object.is(roundDiv(-1, 1000), 0), true);
eq('50 l a 1,599 = 79,95 €', costCents(1599, 5000), 7995);
eq('40 l a 1,599 = 63,96 €', costCents(1599, 4000), 6396);
eq('40,5 l a 1,455 = 58,93 € (58,9275 redondeado una vez)', costCents(1455, 4050), 5893);
eq('ahorro bruto 50 l (1,599 vs 1,459) = 7,00 €', grossSavingCents(1599, 1459, 5000), 700);
eq('ahorro bruto 40 l (1,599 vs 1,459) = 5,60 €', grossSavingCents(1599, 1459, 4000), 560);
eq('ahorro bruto 50 l (1,519 vs 1,489) = 1,50 €', grossSavingCents(1519, 1489, 5000), 150);
eq('ahorro bruto 40 l (1,519 vs 1,489) = 1,20 €', grossSavingCents(1519, 1489, 4000), 120);
// Caso de Codex: 45 l, 1,500 frente a 1,499. Costes mostrados 67,50 € y 67,46 € (67,455 redondeado una vez).
eq('Codex 45 l: coste referencia 67,50 €', costCents(1500, 4500), 6750);
eq('Codex 45 l: coste alternativa 67,46 €', costCents(1499, 4500), 6746);
eq('Codex 45 l: ahorro = resta de los costes mostrados (0,04 €)', grossSavingCents(1500, 1499, 4500), 4);
{
  // Coherencia en una muestra amplia: el ahorro siempre es la resta de los costes mostrados y nunca se aparta más
  // de 1 céntimo de (diferencia de precio × litros) calculada de forma exacta.
  let incoherent = 0, far = 0;
  for (let ref = 1300; ref <= 2100; ref += 13) for (let alt = ref - 120; alt <= ref; alt += 7) for (let l = 100; l <= 15000; l += 211) {
    const g = grossSavingCents(ref, alt, l);
    if (g !== costCents(ref, l) - costCents(alt, l)) incoherent++;
    if (Math.abs(g * 1000 - (ref - alt) * l) > 1000) far++;
  }
  eq('ahorro = resta de costes mostrados (muestra amplia)', incoherent, 0);
  eq('ahorro a menos de 1 céntimo del valor exacto (muestra amplia)', far, 0);
}
eq('precios iguales → 0', grossSavingCents(1500, 1500, 5000), 0);
eq('alternativa más cara → negativo', grossSavingCents(1500, 1520, 5000), -100);
// Contraste con aritmética BigInt en todos los precios y litros posibles de una muestra amplia
{
  let bad = 0;
  for (let p = 300; p <= 5000; p += 7) for (let l = 100; l <= 15000; l += 37) {
    const exact = BigInt(p) * BigInt(l);
    const want = Number((exact + 500n) / 1000n);
    if (costCents(p, l) !== want) bad++;
  }
  eq('coste = cálculo exacto con BigInt (muestra amplia)', bad, 0);
  // Coma flotante ingenua: 1,109 × 45 = 49,905 → debe ser 49,91, no 49,90
  eq('trampa de coma flotante 1,109 × 45 l', costCents(1109, 4500), 4991);
  eq('trampa de coma flotante 1,005 × 1 l', costCents(1005, 100), 101);
}

// ---------- formato ----------
eq('euros con miles', sp(formatEuros(123456)), '1.234,56 €');
eq('euros pequeños', sp(formatEuros(5)), '0,05 €');
eq('euros negativos', sp(formatEuros(-150)), '−1,50 €');
eq('euros cero', sp(formatEuros(0)), '0,00 €');
eq('precio 1,599', sp(formatPrice(1599)), '1,599 €/l');
eq('precio 1,050', sp(formatPrice(1050)), '1,050 €/l');
eq('litros enteros', formatLiters(5000), '50');
eq('litros 40,5', formatLiters(4050), '40,5');
eq('litros 40,25', formatLiters(4025), '40,25');
eq('litros 40,05', formatLiters(4005), '40,05');
// Caso de Codex: el texto escrito se valida entero, nunca se recorta ni se corrige
eq('Codex «100.999» → error (no 100,99)', parseLitersCenti('100.999'), null);
eq('«100,999» → error', parseLitersCenti('100,999'), null);
eq('«100.99» sí', parseLitersCenti('100.99'), 10099);
eq('«40,50» sí', parseLitersCenti('40,50'), 4050);
eq('«0040» → error de formato (más de 3 cifras)', parseLitersCenti('0040'), null);
eq('texto larguísimo → error', parseLitersCenti('4'.repeat(50)), null);
eq('km', sp(formatKm(2.345)), '2,3 km');
eq('km muy cerca', sp(formatKm(0.05)), 'menos de 0,1 km');
eq('km 12', sp(formatKm(12)), '12,0 km');

// ---------- dirección ----------
eq('dirección con coma final', placeLine('CALLE JOSE PAULETE, ', 'MADRID'), 'CALLE JOSE PAULETE, MADRID');
eq('dirección sin localidad', placeLine('CALLE X, 1', ''), 'CALLE X, 1');
eq('sin dirección', placeLine('', 'MADRID'), 'MADRID');
eq('ambas vacías', placeLine(' , ', ''), '');
check('importes con espacio indivisible (no se parten en dos líneas)', formatEuros(700).endsWith('\u00a0€') && formatPrice(1539).includes('\u00a0') && formatKm(4.9).includes('\u00a0'));

// ---------- nombres distinguibles ----------
{
  const base = { address: 'CALLE A, 1', municipality: 'X', province: 'P', schedule: '', lat: 40, lon: -3, priceMilli: 1500 };
  const a = { ...base, id: '1', name: 'BALLENOIL', locality: 'MAJADAHONDA' };
  const b = { ...base, id: '2', name: 'BALLENOIL', locality: 'ROZAS DE MADRID (LAS)', address: 'CALLE B, 7' };
  const c = { ...base, id: '3', name: 'BALLENOIL', locality: 'MAJADAHONDA', address: 'CALLE C, 2, ' };
  const r = { ...base, id: '4', name: 'REPSOL', locality: 'MAJADAHONDA' };
  eq('rótulos distintos: solo el nombre', distinctName(a, r), 'BALLENOIL');
  eq('mismo rótulo, otra localidad: con localidad', [distinctName(a, b), distinctName(b, a)], ['BALLENOIL (MAJADAHONDA)', 'BALLENOIL (ROZAS DE MADRID (LAS))']);
  eq('mismo rótulo y localidad: con dirección', [distinctName(a, c), distinctName(c, a)], ['BALLENOIL (CALLE A, 1)', 'BALLENOIL (CALLE C, 2)']);
  eq('sin otra estación', distinctName(a, null), 'BALLENOIL');
  eq('habitual guardada con localidad', habitualLabel(a), 'BALLENOIL (MAJADAHONDA)');
}

// ---------- ubicación y enlaces ----------
eq('posición al servidor: 2 decimales', roundForServer(40.416775), '40.42');
eq('posición negativa al servidor', roundForServer(-3.703790), '-3.70');
eq('enlace Google Maps', mapsDirectionsUrl(39.211417, -1.539167),
  'https://www.google.com/maps/dir/?api=1&destination=39.211417,-1.539167&travelmode=driving');
check('enlace sin comas decimales ni clave', !/destination=[^&]*,[^&]*,/.test(mapsDirectionsUrl(40.5, -3.25)) && !/key=/.test(mapsDirectionsUrl(40.5, -3.25)));
eq('enlace con 6 decimales fijos', mapsDirectionsUrl(40.5, -3.25), 'https://www.google.com/maps/dir/?api=1&destination=40.500000,-3.250000&travelmode=driving');
// Mapas de Apple (R1.1)
eq('Mapas iPhone: latitud +, longitud −', appleMapsDirectionsUrl(39.211417, -1.539167), 'https://maps.apple.com/?daddr=39.211417,-1.539167&dirflg=d');
eq('Mapas iPhone: longitud + (Cataluña)', appleMapsDirectionsUrl(41.387917, 2.169919), 'https://maps.apple.com/?daddr=41.387917,2.169919&dirflg=d');
eq('Mapas iPhone: Canarias', appleMapsDirectionsUrl(28.123456, -15.4362), 'https://maps.apple.com/?daddr=28.123456,-15.436200&dirflg=d');
eq('Mapas iPhone: 6 decimales fijos y redondeo', appleMapsDirectionsUrl(40.5, -3.2500004), 'https://maps.apple.com/?daddr=40.500000,-3.250000&dirflg=d');
{
  const u = new URL(appleMapsDirectionsUrl(40.416912, -3.703524));
  check('Mapas iPhone: HTTPS en maps.apple.com', u.protocol === 'https:' && u.hostname === 'maps.apple.com');
  eq('Mapas iPhone: solo destino y modo coche', [...u.searchParams.keys()].sort(), ['daddr', 'dirflg']);
  eq('Mapas iPhone: modo conducción', u.searchParams.get('dirflg'), 'd');
  check('Mapas iPhone: destino con punto decimal y una sola coma', /^-?\d+\.\d{6},-?\d+\.\d{6}$/.test(u.searchParams.get('daddr')!));
  check('Mapas iPhone: sin origen (lo decide la app) ni claves', !u.searchParams.has('saddr') && !/key|token|api/i.test(u.search));
  const g = new URL(mapsDirectionsUrl(40.416912, -3.703524));
  check('Google Maps: sin origen (lo decide la app), modo coche', !g.searchParams.has('origin') && g.searchParams.get('travelmode') === 'driving');
  check('ambos enlaces apuntan al mismo destino', g.searchParams.get('destination') === u.searchParams.get('daddr'));
}

// ---------- R1.2: app de Google Maps en iOS ----------
{
  const UA = {
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    iphonePwa: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
    ipadOs: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  };
  eq('URL nativa exacta', googleMapsAppUrl(39.211417, -1.539167), 'comgooglemaps://?saddr=&daddr=39.211417,-1.539167&directionsmode=driving');
  eq('URL nativa: 6 decimales fijos y longitud +', googleMapsAppUrl(41.5, 2.1699194), 'comgooglemaps://?saddr=&daddr=41.500000,2.169919&directionsmode=driving');
  {
    const n = new URL(googleMapsAppUrl(28.123456, -15.4362));
    check('nativa: esquema comgooglemaps', n.protocol === 'comgooglemaps:');
    eq('nativa: parámetros exactos', [...n.searchParams.keys()], ['saddr', 'daddr', 'directionsmode']);
    eq('nativa: origen vacío = ubicación actual', n.searchParams.get('saddr'), '');
    eq('nativa: destino', n.searchParams.get('daddr'), '28.123456,-15.436200');
    eq('nativa: en coche', n.searchParams.get('directionsmode'), 'driving');
    check('nativa: sin claves ni App Store', !/key|token|api|apps\.apple|itunes/i.test(googleMapsAppUrl(28.123456, -15.4362)));
  }
  check('iPhone Safari → iOS', isAppleMobile({ userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5 }));
  check('iPhone app de pantalla de inicio → iOS', isAppleMobile({ userAgent: UA.iphonePwa, platform: 'iPhone', maxTouchPoints: 5 }));
  check('iPhone Chrome → iOS', isAppleMobile({ userAgent: UA.iphoneChrome, platform: 'iPhone', maxTouchPoints: 5 }));
  check('iPad con iPadOS (se presenta como Mac, táctil) → iOS', isAppleMobile({ userAgent: UA.ipadOs, platform: 'MacIntel', maxTouchPoints: 5 }));
  check('Mac → no iOS', !isAppleMobile({ userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 0 }));
  check('Windows → no iOS', !isAppleMobile({ userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 0 }));
  check('Windows táctil → no iOS', !isAppleMobile({ userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 10 }));
  check('Android → no iOS', !isAppleMobile({ userAgent: UA.android, platform: 'Linux armv8l', maxTouchPoints: 5 }));
  check('sin datos → no iOS', !isAppleMobile({ userAgent: '' }));
  const lat = 40.416912, lon = -3.703524;
  eq('iPhone → app nativa en la misma ventana', googleMapsLink(lat, lon, { userAgent: UA.iphonePwa, platform: 'iPhone', maxTouchPoints: 5 }),
    { href: 'comgooglemaps://?saddr=&daddr=40.416912,-3.703524&directionsmode=driving', newTab: false });
  eq('ordenador → web HTTPS actual en pestaña nueva', googleMapsLink(lat, lon, { userAgent: UA.windows, platform: 'Win32' }),
    { href: mapsDirectionsUrl(lat, lon), newTab: true });
  eq('Android → web HTTPS actual (Android ya abre la app)', googleMapsLink(lat, lon, { userAgent: UA.android, maxTouchPoints: 5 }).href, mapsDirectionsUrl(lat, lon));
  eq('enlace web sin cambios', mapsDirectionsUrl(lat, lon), 'https://www.google.com/maps/dir/?api=1&destination=40.416912,-3.703524&travelmode=driving');
  eq('Apple Maps sin cambios', appleMapsDirectionsUrl(lat, lon), 'https://maps.apple.com/?daddr=40.416912,-3.703524&dirflg=d');
  check('nativa y web, mismo destino', new URL(googleMapsAppUrl(lat, lon)).searchParams.get('daddr') === new URL(mapsDirectionsUrl(lat, lon)).searchParams.get('destination'));
}

// ---------- comparación ----------
// Origen ficticio en (40, -3). 0,01° de longitud a esta latitud ≈ 0,85 km.
const O = { lat: 40, lon: -3 };
const st = (id: string, priceMilli: number, dLonDeg: number, o: Partial<FuelStation> = {}): FuelStation => ({
  id, name: `Estación ${id}`, address: 'Calle ficticia', locality: 'Pueblo', municipality: 'Pueblo', province: 'Prueba',
  schedule: 'L-D: 24H', lat: 40, lon: -3 + dLonDeg, priceMilli, ...o,
});

{
  const c = compareStations([], O, 10, 5000, null);
  eq('sin estaciones → none', c.recommendation.kind, 'none');
  eq('sin estaciones: sin referencia', c.reference, null);
}
{
  const c = compareStations([st('1', 1500, 0.2)], O, 10, 5000, null); // ~17 km, fuera de 10
  eq('única estación fuera del radio → none', c.recommendation.kind, 'none');
}
{
  const c = compareStations([st('1', 1500, 0.01)], O, 10, 5000, null);
  eq('una sola estación → single', c.recommendation.kind, 'single');
}
{
  // Referencia = la más cercana (1,599 a ~0,9 km); la más barata 1,459 a ~2,6 km
  const list = [st('near', 1599, 0.01), st('cheap', 1459, 0.03), st('mid', 1529, 0.05), st('x', 1609, 0.06)];
  const c50 = compareStations(list, O, 10, 5000, null);
  const r = c50.recommendation;
  eq('referencia por defecto: la más cercana', [c50.reference?.id, c50.referenceKind], ['near', 'cercana']);
  check('recomendación: más barata', r.kind === 'cheaper' && r.best.id === 'cheap' && r.reference.id === 'near');
  eq('ahorro bruto 50 l = 7,00 €', r.kind === 'cheaper' && r.savingsCents, 700);
  const c40 = compareStations(list, O, 10, 4000, null);
  eq('ahorro bruto 40 l = 5,60 €', c40.recommendation.kind === 'cheaper' && c40.recommendation.savingsCents, 560);
  eq('sin aviso de distancia (≈1,7 km más)', r.kind === 'cheaper' && r.far, false);
  eq('orden por precio', c50.cheapest.map(s => s.id), ['cheap', 'mid', 'near', 'x']);
}
{
  // Más barata bastante más lejos: aviso práctico, sin afirmar ahorro neto
  const c = compareStations([st('near', 1599, 0.005), st('far', 1450, 0.1)], O, 10, 5000, null);
  const r = c.recommendation;
  check('aviso de lejanía', r.kind === 'cheaper' && r.far && r.extraKm >= FAR_EXTRA_KM, r);
}
{
  // Empates: la referencia ya es la más barata
  const c = compareStations([st('near', 1450, 0.01), st('b', 1450, 0.03), st('c', 1500, 0.04)], O, 10, 5000, null);
  check('referencia más barata con empate', c.recommendation.kind === 'reference-cheapest' && c.recommendation.tiedOthers === 1, c.recommendation);
}
{
  const c = compareStations([st('near', 1400, 0.01), st('b', 1450, 0.03)], O, 10, 5000, null);
  check('referencia más barata sin empate', c.recommendation.kind === 'reference-cheapest' && c.recommendation.tiedOthers === 0);
}
{
  // Empate de precio entre alternativas: gana la más cercana
  const c = compareStations([st('near', 1600, 0.005), st('lejos', 1450, 0.08), st('cerca', 1450, 0.03)], O, 10, 5000, null);
  eq('empate de precio: primero la más cercana', c.cheapest.map(s => s.id).slice(0, 2), ['cerca', 'lejos']);
}
{
  // Más barata por litro pero sin diferencia en céntimos para esos litros: no se anuncia un ahorro de 0,00 €
  const c = compareStations([st('near', 1500, 0.01), st('b', 1499, 0.03)], O, 10, 100, null);
  eq('1 l a 1,500 frente a 1,499 → sin ahorro en céntimos', [c.recommendation.kind, grossSavingCents(1500, 1499, 100)], ['negligible', 0]);
  const c45 = compareStations([st('near', 1500, 0.01), st('b', 1499, 0.03)], O, 10, 4500, null);
  check('Codex 45 l: recomendación con 0,04 €', c45.recommendation.kind === 'cheaper' && c45.recommendation.savingsCents === 4);
}
{
  // Habitual elegida
  const list = [st('near', 1599, 0.01), st('hab', 1549, 0.04), st('cheap', 1459, 0.05)];
  const c = compareStations(list, O, 10, 5000, 'hab');
  eq('referencia habitual', [c.reference?.id, c.referenceKind, c.habitualMissing], ['hab', 'habitual', false]);
  eq('ahorro frente a la habitual (1,549 vs 1,459) × 50 = 4,50 €', c.recommendation.kind === 'cheaper' && c.recommendation.savingsCents, 450);
  // Codex: cualquier estación del radio puede ser habitual, aunque no esté entre las 5 más baratas
  const many = [st('near', 1599, 0.005), ...Array.from({ length: 7 }, (_, i) => st(`c${i}`, 1400 + i, 0.01 * (i + 2))), st('cara', 1800, 0.05)];
  const cc = compareStations(many, O, 10, 5000, 'cara');
  check('habitual fuera de las 5 más baratas', !cc.cheapest.some(s => s.id === 'cara') && cc.reference?.id === 'cara' && cc.referenceKind === 'habitual');
  check('la lista de elección incluye todas las del radio', cc.within.length === 9 && cc.within.some(s => s.id === 'cara'));
  const away = compareStations(list, O, 10, 5000, 'no-esta');
  eq('habitual fuera de la zona (de viaje) → la más cercana, avisado', [away.reference?.id, away.referenceKind, away.habitualMissing], ['near', 'cercana', true]);
}
{
  // Más de 5: solo 5 alternativas
  const list = Array.from({ length: 9 }, (_, i) => st(String(i), 1500 + i * 10, 0.01 * (i + 1)));
  eq('máximo 5 alternativas', compareStations(list, O, 30, 5000, null).cheapest.length, 5);
}
{
  // Radio exacto en el navegador (el servidor envía con margen)
  const edge = st('edge', 1400, 0);
  edge.lon = -3 + 10.4 / (111.32 * Math.cos((40 * Math.PI) / 180));
  const d = distanceKm(40, -3, edge.lat, edge.lon);
  const c = compareStations([st('a', 1500, 0.01), edge], O, 10, 5000, null);
  check('estación a ~10,4 km queda fuera de 10 km', d > 10 && !c.within.some(s => s.id === 'edge'), d);
  check('y dentro de 20 km', compareStations([st('a', 1500, 0.01), edge], O, 20, 5000, null).within.some(s => s.id === 'edge'));
}
{
  // Cambio de ubicación: el mismo conjunto da otra referencia
  const list = [st('w', 1500, -0.02), st('e', 1550, 0.02)];
  eq('origen al oeste', compareStations(list, { lat: 40, lon: -3.02 }, 10, 5000, null).nearest?.id, 'w');
  eq('origen al este', compareStations(list, { lat: 40, lon: -2.98 }, 10, 5000, null).nearest?.id, 'e');
}

// ---------- respuesta del servidor ----------
const okResp = (o: Record<string, unknown> = {}) => ({
  sourceDate: '12/12/2026 19:00:41', fetchedAt: '2026-12-12T18:01:00.000Z', stale: false, fuel: 'goa', radiusKm: 10,
  center: { lat: 40, lon: -3 }, truncated: false, stations: [st('1', 1500, 0.01)], ...o,
});
check('respuesta válida', parseFuelResponse(okResp()) !== null);
eq('respuesta no objeto', parseFuelResponse('x'), null);
eq('sin fecha de la fuente', parseFuelResponse(okResp({ sourceDate: undefined })), null);
eq('fecha de la fuente imposible', parseFuelResponse(okResp({ sourceDate: '31/02/2026 10:00:00' })), null);
eq('combustible desconocido', parseFuelResponse(okResp({ fuel: 'g98' })), null);
eq('radio no admitido', parseFuelResponse(okResp({ radiusKm: 15 })), null);
eq('sin centro', parseFuelResponse(okResp({ center: null })), null);
eq('estaciones no lista', parseFuelResponse(okResp({ stations: {} })), null);
{
  const r = parseFuelResponse(okResp({ stations: [
    st('1', 1500, 0.01), st('1', 1400, 0.02), st('2', 0, 0.01), st('3', -1500, 0.01), st('4', 1500.5, 0.01),
    { ...st('5', 1500, 0.01), lat: 'x' }, st('6', 99999, 0.01), st('abc', 1500, 0.01), null,
  ] }));
  eq('duplicado contradictorio e inválidas descartadas en el cliente', r?.stations.map(s => s.id), []);
  const same = parseFuelResponse(okResp({ stations: [st('1', 1500, 0.01), st('1', 1500, 0.01), st('2', 1450, 0.02)] }));
  eq('duplicado idéntico: se queda uno', same?.stations.map(s => s.id), ['1', '2']);
}
eq('stale se respeta', parseFuelResponse(okResp({ stale: true }))?.stale, true);
eq('stale solo con true literal', parseFuelResponse(okResp({ stale: 'yes' }))?.stale, false);
eq('histórico se respeta', parseFuelResponse(okResp({ historical: true }))?.historical, true);
eq('histórico solo con true literal (por defecto, actual)', [parseFuelResponse(okResp({ historical: 'yes' }))?.historical, parseFuelResponse(okResp())?.historical], [false, false]);
{
  // Histórico de emergencia: 48 h desde su fecha (18/12/2026 0:00 peninsular = 17/12 23:00 UTC)
  const H = 3_600_000, pub = Date.UTC(2026, 11, 17, 23);
  const h = { sourceDate: '18/12/2026 00:00:00', stale: false, fetchedAt: new Date(pub + 30 * H).toISOString(), historical: true };
  eq('pantalla, histórico de 47 h → válido hasta fecha + 48 h', priceValidity(h, pub + 47 * H), { state: 'ok', deadline: pub + MAX_HISTORICAL_AGE_MS });
  eq('pantalla, histórico de 48 h + 1 ms → retirado', priceValidity(h, pub + 48 * H + 1).state, 'caducada');
  eq('pantalla, histórico de 49 h → retirado', priceValidity(h, pub + 49 * H).state, 'caducada');
  eq('pantalla, la misma fecha sin marca de histórico: 24 h', priceValidity({ ...h, historical: false }, pub + 25 * H).state, 'caducada');
  eq('pantalla, histórico con fecha futura → retirado', priceValidity({ ...h, sourceDate: '20/12/2026 00:00:00' }, pub + 30 * H).state, 'futura');
  eq('pantalla, copia de emergencia de un histórico: el primero de los dos límites', priceValidity({ ...h, stale: true }, pub + 31 * H).deadline, pub + 33 * H);
}

// ---------- vigencia de los precios ----------
eq('fecha legible', formatSourceDate('12/12/2026 19:00:41'), '12/12/2026 a las 19:00');
{
  // 12/12/2026 19:00:41 en Madrid (invierno, UTC+1) = 18:00:41 UTC
  const pub = Date.UTC(2026, 11, 12, 18, 0, 41);
  eq('instante de caducidad = publicación + 24 h', sourceExpiresAtMs('12/12/2026 19:00:41'), pub + 24 * 3600_000);
  eq('recién publicada', sourceFreshness('12/12/2026 19:00:41', pub + 30 * 60_000), 'ok');
  eq('23 h 59 min', sourceFreshness('12/12/2026 19:00:41', pub + 24 * 3600_000 - 60_000), 'ok');
  eq('24 h y 1 s → caducada', sourceFreshness('12/12/2026 19:00:41', pub + 24 * 3600_000 + 1000), 'caducada');
  eq('Codex: publicada en 2020 → caducada', sourceFreshness('12/12/2020 19:00:41', pub), 'caducada');
  eq('Codex: publicada en 2099 → futura', sourceFreshness('12/12/2099 19:00:41', pub), 'futura');
  eq('5 min en el futuro (desfase de relojes) → admitida', sourceFreshness('12/12/2026 19:05:41', pub), 'ok');
  eq('11 min en el futuro → futura', sourceFreshness('12/12/2026 19:11:42', pub), 'futura');
  eq('fecha imposible → inválida', sourceFreshness('31/02/2026 10:00:00', pub), 'invalida');
  eq('formato ajeno → inválida', sourceFreshness('2026-12-12T19:00:41', pub), 'invalida');
  // Verano (UTC+2): 01/07/2026 12:00:00 en Madrid = 10:00 UTC
  eq('verano: hora peninsular UTC+2', sourceExpiresAtMs('01/07/2026 12:00:00'), Date.UTC(2026, 6, 1, 10) + 24 * 3600_000);
  // Cambio de hora de primavera (29/03/2026): 01:59 y 03:00 son instantes consecutivos
  eq('cambio de hora de primavera', (sourceExpiresAtMs('29/03/2026 03:00:00')! - sourceExpiresAtMs('29/03/2026 01:59:00')!) / 60_000, 1);
}

// ---------- cambios de hora (casos de Codex), en Europe/Madrid sea cual sea la zona del proceso ----------
check(`zona del proceso: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`, true);
{
  const H = 3_600_000;
  // Octubre 2026: el 25/10 a las 03:00 CEST se vuelve a las 02:00 CET → 02:00-02:59 ocurre dos veces
  eq('Codex A1: 25/10/2026 02:30 (repetida) → el instante más antiguo (00:30 UTC, CEST)', sourceInstantMs('25/10/2026 02:30:00'), Date.UTC(2026, 9, 25, 0, 30));
  eq('Codex A1: consulta 26/10/2026 01:00 UTC (24 h 30 min) → caducada', sourceFreshness('25/10/2026 02:30:00', Date.UTC(2026, 9, 26, 1, 0)), 'caducada');
  eq('hora repetida: exactamente 24 h → vigente (límite inclusivo)', sourceFreshness('25/10/2026 02:30:00', Date.UTC(2026, 9, 26, 0, 30)), 'ok');
  eq('hora repetida: 24 h + 1 ms → caducada', sourceFreshness('25/10/2026 02:30:00', Date.UTC(2026, 9, 26, 0, 30) + 1), 'caducada');
  eq('hora repetida 02:00:00 → 00:00 UTC', sourceInstantMs('25/10/2026 02:00:00'), Date.UTC(2026, 9, 25, 0, 0));
  eq('hora repetida 02:59:59 → 00:59:59 UTC', sourceInstantMs('25/10/2026 02:59:59'), Date.UTC(2026, 9, 25, 0, 59, 59));
  eq('antes del cambio 01:59:59 (CEST) → 23:59:59 UTC del día anterior', sourceInstantMs('25/10/2026 01:59:59'), Date.UTC(2026, 9, 24, 23, 59, 59));
  eq('después del cambio 03:00:00 (CET) → 02:00 UTC', sourceInstantMs('25/10/2026 03:00:00'), Date.UTC(2026, 9, 25, 2, 0));
  check('la vigencia nunca supera 24 h reales en la hora repetida', ['02:00:00', '02:15:00', '02:30:00', '02:59:59'].every(t => {
    const pub = sourceInstantMs(`25/10/2026 ${t}`)!;
    // la publicación real pudo ser la 1.ª o la 2.ª ocurrencia; con la más antigua la caducidad nunca llega tarde
    return sourceExpiresAtMs(`25/10/2026 ${t}`)! <= pub + 24 * H && sourceExpiresAtMs(`25/10/2026 ${t}`)! <= pub + H + 24 * H;
  }));
  // Marzo 2026: el 29/03 a las 02:00 CET se pasa a las 03:00 CEST → 02:00-02:59 no existe
  eq('Codex A2: 29/03/2026 02:30 (inexistente) → no válida', sourceInstantMs('29/03/2026 02:30:00'), null);
  eq('Codex A2: inexistente → sin recomendación', sourceFreshness('29/03/2026 02:30:00', Date.UTC(2026, 2, 29, 12)), 'invalida');
  eq('inexistente 02:00:00 → no válida', sourceInstantMs('29/03/2026 02:00:00'), null);
  eq('inexistente 02:59:59 → no válida', sourceInstantMs('29/03/2026 02:59:59'), null);
  eq('antes del salto 01:59:59 (CET) → 00:59:59 UTC', sourceInstantMs('29/03/2026 01:59:59'), Date.UTC(2026, 2, 29, 0, 59, 59));
  eq('después del salto 03:00:00 (CEST) → 01:00 UTC', sourceInstantMs('29/03/2026 03:00:00'), Date.UTC(2026, 2, 29, 1, 0));
  eq('día del salto: 24 h exactas → vigente', sourceFreshness('29/03/2026 03:00:00', Date.UTC(2026, 2, 30, 1, 0)), 'ok');
  eq('día del salto: 24 h + 1 s → caducada', sourceFreshness('29/03/2026 03:00:00', Date.UTC(2026, 2, 30, 1, 0, 1)), 'caducada');
  // Fechas ordinarias y cambio de año
  eq('invierno ordinario (UTC+1)', sourceInstantMs('12/12/2026 19:00:41'), Date.UTC(2026, 11, 12, 18, 0, 41));
  eq('verano ordinario (UTC+2)', sourceInstantMs('01/07/2026 12:00:00'), Date.UTC(2026, 6, 1, 10, 0, 0));
  eq('cambio de año: 31/12/2026 23:30 → 22:30 UTC', sourceInstantMs('31/12/2026 23:30:00'), Date.UTC(2026, 11, 31, 22, 30));
  eq('cambio de año: 24 h exactas → vigente', sourceFreshness('31/12/2026 23:30:00', Date.UTC(2027, 0, 1, 22, 30)), 'ok');
  eq('cambio de año: 24 h + 1 s → caducada', sourceFreshness('31/12/2026 23:30:00', Date.UTC(2027, 0, 1, 22, 30, 1)), 'caducada');
  eq('cambio de año: publicada el 01/01/2027 00:10 vista el 31/12 a las 23:05 UTC (5 min antes) → admitida', sourceFreshness('01/01/2027 00:10:00', Date.UTC(2026, 11, 31, 23, 5)), 'ok');
}

// ---------- formato oficial con hora de una cifra ----------
{
  const resp = parseFuelResponse({ sourceDate: '13/12/2026 8:13:28', fetchedAt: new Date(Date.UTC(2026, 11, 13, 7, 20)).toISOString(), stale: false,
    fuel: 'goa', radiusKm: 10, center: { lat: 40, lon: -3 }, truncated: false, stations: [] });
  eq('respuesta con "13/12/2026 8:13:28" → aceptada y canónica', resp?.sourceDate, '13/12/2026 08:13:28');
  eq('texto de pantalla', formatSourceDate(resp!.sourceDate), '13/12/2026 a las 08:13');
  check('respuesta con fecha no válida sigue rechazada', parseFuelResponse({ sourceDate: '13/12/2026 8:3:28', fetchedAt: new Date().toISOString(), stale: false,
    fuel: 'goa', radiusKm: 10, center: { lat: 40, lon: -3 }, truncated: false, stations: [] }) === null);
}

// ---------- copia de emergencia en pantalla (caso de Codex) ----------
{
  const H = 3_600_000, M = 60_000;
  const pubTxt = '12/12/2026 19:00:00'; // 18:00 UTC
  const pub = Date.UTC(2026, 11, 12, 18, 0);
  const fetched = new Date(Date.UTC(2026, 11, 12, 18, 0)).toISOString();
  const stale = { sourceDate: pubTxt, stale: true, fetchedAt: fetched };
  eq('Codex B: copia descargada a las 18:00 UTC, vista a las 22:00 UTC → retirada', priceValidity(stale, Date.UTC(2026, 11, 12, 22, 0)).state, 'emergencia-caducada');
  eq('copia: 2 h 59 min → válida', priceValidity(stale, pub + 3 * H - M).state, 'ok');
  eq('copia: exactamente 3 h → válida (límite inclusivo)', priceValidity(stale, pub + 3 * H).state, 'ok');
  eq('copia: 3 h + 1 ms → retirada', priceValidity(stale, pub + 3 * H + 1).state, 'emergencia-caducada');
  eq('copia: el límite programado es fetchedAt + 3 h', priceValidity(stale, pub + H).deadline, pub + EMERGENCY_MAX_MS);
  eq('respuesta fresca (no copia): solo cuenta la publicación', priceValidity({ ...stale, stale: false }, Date.UTC(2026, 11, 12, 22, 0)), { state: 'ok', deadline: pub + 24 * H });
  // Copia reciente pero con precios a punto de cumplir 24 h: manda el límite que antes llegue
  const oldPub = { sourceDate: '11/12/2026 20:00:00', stale: true, fetchedAt: new Date(Date.UTC(2026, 11, 12, 18, 0)).toISOString() }; // publicada 11/12 19:00 UTC
  eq('copia reciente con precios de 23 h: límite = publicación + 24 h', priceValidity(oldPub, Date.UTC(2026, 11, 12, 18, 30)).deadline, Date.UTC(2026, 11, 12, 19, 0));
  eq('…y pasado ese límite se retira aunque la copia tenga < 3 h', priceValidity(oldPub, Date.UTC(2026, 11, 12, 19, 0) + 1).state, 'caducada');
  eq('copia con fetchedAt no válido → retirada', priceValidity({ ...stale, fetchedAt: 'ayer' }, pub + M).state, 'invalida');
  eq('copia con fetchedAt muy en el futuro → retirada', priceValidity({ ...stale, fetchedAt: new Date(pub + 2 * H).toISOString() }, pub + M).state, 'invalida');
  eq('precios caducados: sin límite pendiente', priceValidity({ ...stale, stale: false }, pub + 25 * H), { state: 'caducada', deadline: null });
  check('respuesta con fetchedAt no válido se rechaza al leerla', parseFuelResponse({
    sourceDate: pubTxt, fetchedAt: 'no-es-fecha', stale: true, fuel: 'goa', radiusKm: 10, center: { lat: 40, lon: -3 }, truncated: false, stations: [],
  }) === null);
}

// ---------- peticiones: la ubicación nunca va en la URL ----------
{
  const g = stationsRequest({ kind: 'gps', lat: 40.416912, lon: -3.703524 }, 'goa', 10);
  eq('GPS: POST al endpoint sin parámetros', [g.url, g.init.method], ['/api/fuel', 'POST']);
  check('GPS: URL sin «?» ni coordenadas', !g.url.includes('?') && !g.url.includes('40'));
  eq('GPS: cuerpo con posición redondeada a 2 decimales', JSON.parse(String(g.init.body)), { op: 'stations', fuel: 'goa', radius: 10, lat: '40.42', lon: '-3.70' });
  check('GPS: la posición precisa no sale del navegador', !String(g.init.body).includes('40.4169') && !String(g.init.body).includes('3.7035'));
  eq('GPS: cabecera JSON', (g.init.headers as Record<string, string>)['Content-Type'], 'application/json');
  const m = stationsRequest({ kind: 'municipio', id: '4354', municipality: 'Madrid', province: 'MADRID' }, 'g95e5', 20);
  eq('municipio: POST sin parámetros en la URL', [m.url, JSON.parse(String(m.init.body))], ['/api/fuel', { op: 'stations', fuel: 'g95e5', radius: 20, municipio: '4354' }]);
  const q = municipiosRequest('goa', 'las rozas');
  eq('búsqueda: el texto va en el cuerpo', [q.url, JSON.parse(String(q.init.body)).q], ['/api/fuel', 'las rozas']);
}

// ---------- preferencias (nunca coordenadas) ----------
eq('sin preferencias → por defecto', parsePrefs(null), DEFAULT_PREFS);
eq('sugerencia inicial 50 l', DEFAULT_PREFS.liters, '50');
eq('JSON roto → por defecto', parsePrefs('{'), DEFAULT_PREFS);
{
  const p = parsePrefs(JSON.stringify({ fuel: 'g95e5', radiusKm: 20, liters: '40', habitual: { id: '123', name: 'X' }, lat: 40.4, lon: -3.7 }));
  eq('preferencias válidas', p, { fuel: 'g95e5', radiusKm: 20, liters: '40', habitual: { id: '123', name: 'X' } });
  check('las coordenadas nunca pasan a las preferencias', !('lat' in p) && !('lon' in p));
  eq('valores no válidos → por defecto', parsePrefs(JSON.stringify({ fuel: 'x', radiusKm: 7, liters: '999', habitual: { id: '<b>', name: 1 } })), DEFAULT_PREFS);
}

console.log(`\nfuel (cliente): ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
