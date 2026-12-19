// Pruebas de api/_lib/fuel-data.ts con estaciones FICTICIAS (formato del contrato oficial verificado).
// Uso: npx tsx api/_lib/fuel-data.test.ts      VERBOSE=1 para listar también las superadas.
import {
  parsePriceMilli, parseCoord, validCoords, parseSourceDate, parseSource, InvalidSource, distanceKm,
  stationsNear, municipalityCenter, searchMunicipalities, MAX_RESULTS, isRadius, isFuelKey, FUELS, sourceInstantMs, sourceFreshness,
  sourceExpiresAtMs, historicalDay, maxAgeMs, MAX_HISTORICAL_AGE_MS, MAX_SOURCE_AGE_MS,
} from './fuel-data';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => {
  cond ? pass++ : fail++;
  if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`);
};
const eq = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
const throws = (name: string, fn: () => unknown, reason?: string) => {
  try { fn(); check(name, false, 'no lanzó'); } catch (e) { check(name, e instanceof InvalidSource && (!reason || e.reason === reason), (e as InvalidSource).reason); }
};

// Estación ficticia con el formato real (cadenas y coma decimal)
let seq = 1000;
const raw = (o: Record<string, unknown> = {}) => ({
  'C.P.': '00000', 'Dirección': 'CALLE FICTICIA, 1', Horario: 'L-D: 24H', Latitud: '40,000000', Localidad: 'PUEBLO PRUEBA',
  'Longitud (WGS84)': '-3,000000', Margen: 'D', Municipio: 'Pueblo Prueba', PrecioProducto: '1,500', Provincia: 'PROVINCIA A',
  'Remisión': 'dm', 'Rótulo': 'ESTACIÓN FICTICIA', 'Tipo Venta': 'P', IDEESS: String(seq++), IDMunicipio: '1', IDProvincia: '01', IDCCAA: '01',
  ...o,
});
const source = (list: unknown[], o: Record<string, unknown> = {}) => ({ Fecha: '12/12/2026 19:00:41', ListaEESSPrecio: list, Nota: 'ficticia', ResultadoConsulta: 'OK', ...o });

// ---------- precios ----------
eq('precio 1,599', parsePriceMilli('1,599'), 1599);
eq('precio 1,5 → 1500', parsePriceMilli('1,5'), 1500);
eq('precio 1,59 → 1590', parsePriceMilli('1,59'), 1590);
eq('precio con espacios', parsePriceMilli(' 1,599 '), 1599);
eq('precio vacío', parsePriceMilli(''), null);
eq('precio cero', parsePriceMilli('0,000'), null);
eq('precio negativo', parsePriceMilli('-1,500'), null);
eq('precio con punto (no es el formato oficial)', parsePriceMilli('1.599'), null);
eq('precio con 4 decimales', parsePriceMilli('1,5999'), null);
eq('precio sin decimales', parsePriceMilli('2'), null);
eq('precio texto', parsePriceMilli('N/D'), null);
eq('precio numérico (no cadena)', parsePriceMilli(1.599), null);
eq('precio absurdo alto', parsePriceMilli('9,999'), null);
eq('precio absurdo bajo', parsePriceMilli('0,100'), null);
eq('precio límite inferior', parsePriceMilli('0,300'), 300);
eq('precio límite superior', parsePriceMilli('5,000'), 5000);

// ---------- coordenadas ----------
eq('latitud coma', parseCoord('39,211417'), 39.211417);
eq('longitud negativa', parseCoord('-1,539167'), -1.539167);
eq('coordenada con punto', parseCoord('39.211417'), null);
eq('coordenada vacía', parseCoord(''), null);
eq('coordenada null', parseCoord(null), null);
eq('coordenada doble coma', parseCoord('39,21,1'), null);
check('0,0 fuera de España', !validCoords(0, 0));
check('Madrid dentro', validCoords(40.4168, -3.7038));
check('Canarias dentro', validCoords(28.1, -15.4));
check('Melilla dentro', validCoords(35.29, -2.94));
check('Menorca dentro', validCoords(39.9, 4.27));
check('París fuera', !validCoords(48.85, 2.35));

// ---------- fecha de la fuente ----------
eq('fecha válida', parseSourceDate('12/12/2026 19:00:41'), '12/12/2026 19:00:41');
eq('fecha imposible 31/02', parseSourceDate('31/02/2026 10:00:00'), null);
eq('hora imposible', parseSourceDate('12/12/2026 25:00:00'), null);
eq('fecha ISO no admitida', parseSourceDate('2026-12-12T19:00:41'), null);
// Formato real observado el 13/12/2026 (Vercel cdg1 y local): hora sin cero a la izquierda antes de las 10
eq('Fecha oficial "13/12/2026 8:13:28" → aceptada y canónica', parseSourceDate('13/12/2026 8:13:28'), '13/12/2026 08:13:28');
eq('hora 0 de una cifra', parseSourceDate('14/12/2026 0:05:00'), '14/12/2026 00:05:00');
eq('hora 9 de una cifra', parseSourceDate('14/12/2026 9:59:59'), '14/12/2026 09:59:59');
eq('hora de dos cifras sin cambios', parseSourceDate('14/12/2026 10:00:00'), '14/12/2026 10:00:00');
eq('misma hora con y sin cero → mismo instante', sourceInstantMs('13/12/2026 8:13:28'), sourceInstantMs('13/12/2026 08:13:28'));
eq('13/12/2026 8:13:28 Madrid = 07:13:28 UTC', sourceInstantMs('13/12/2026 8:13:28'), Date.UTC(2026, 11, 13, 7, 13, 28));
eq('hora repetida sin cero (25/10 2:30) → la más antigua', sourceInstantMs('25/10/2026 2:30:00'), Date.UTC(2026, 9, 25, 0, 30));
eq('hora inexistente sin cero (29/03 2:30) → no válida', sourceInstantMs('29/03/2026 2:30:00'), null);
eq('sin cero: 24 h exactas → vigente', sourceFreshness('13/12/2026 8:13:28', Date.UTC(2026, 11, 14, 7, 13, 28)), 'ok');
eq('sin cero: 24 h + 1 s → caducada', sourceFreshness('13/12/2026 8:13:28', Date.UTC(2026, 11, 14, 7, 13, 29)), 'caducada');
eq('sin cero en 2020 → caducada', sourceFreshness('13/12/2020 8:13:28', Date.UTC(2026, 11, 13, 8)), 'caducada');
eq('sin cero en 2099 → futura', sourceFreshness('13/12/2099 8:13:28', Date.UTC(2026, 11, 13, 8)), 'futura');
// Lo que no se ha observado sigue rechazado (conservador)
for (const bad of ['1/12/2026 8:00:00', '13/1/2026 8:00:00', '13/12/2026 8:3:28', '13/12/2026 8:13:2', '13/12/2026 008:13:28', '13/12/2026 24:00:00', '13/12/26 8:13:28', '13/12/2026  8:13:28', '13/12/2026 8:13', '13/12/2026 -8:13:28'])
  eq(`sigue rechazada: ${JSON.stringify(bad)}`, parseSourceDate(bad), null);
eq('fecha vacía', parseSourceDate(''), null);

// ---------- histórico de emergencia: 48 h y día anterior en hora peninsular ----------
{
  const H = 3_600_000;
  const pub = sourceInstantMs('18/12/2026 0:00:00')!;   // formato real del histórico (hora de una cifra)
  eq('histórico: 0:00 peninsular = 23:00 UTC del día anterior', pub, Date.UTC(2026, 11, 17, 23));
  eq('histórico: 47 h → vigente con 48 h', sourceFreshness('18/12/2026 0:00:00', pub + 47 * H, MAX_HISTORICAL_AGE_MS), 'ok');
  eq('histórico: 48 h exactas → vigente', sourceFreshness('18/12/2026 0:00:00', pub + 48 * H, MAX_HISTORICAL_AGE_MS), 'ok');
  eq('histórico: 48 h + 1 s → caducado', sourceFreshness('18/12/2026 0:00:00', pub + 48 * H + 1000, MAX_HISTORICAL_AGE_MS), 'caducada');
  eq('histórico: 49 h → caducado', sourceFreshness('18/12/2026 0:00:00', pub + 49 * H, MAX_HISTORICAL_AGE_MS), 'caducada');
  eq('actual: sigue en 24 h (25 h → caducada)', sourceFreshness('18/12/2026 0:00:00', pub + 25 * H), 'caducada');
  eq('histórico futuro → futura', sourceFreshness('20/12/2026 0:00:00', pub + 30 * H, MAX_HISTORICAL_AGE_MS), 'futura');
  eq('histórico con fecha imposible → inválida', sourceFreshness('31/02/2026 0:00:00', pub, MAX_HISTORICAL_AGE_MS), 'invalida');
  eq('caducidad del histórico = fecha + 48 h', sourceExpiresAtMs('18/12/2026 0:00:00', MAX_HISTORICAL_AGE_MS), pub + 48 * H);
  eq('maxAgeMs', [maxAgeMs(false), maxAgeMs(true)], [MAX_SOURCE_AGE_MS, MAX_HISTORICAL_AGE_MS]);
  eq('día anterior (19/12 13:10 peninsular)', historicalDay(Date.UTC(2026, 11, 19, 12, 10)), '18-12-2026');
  eq('día peninsular, no UTC (19/12 00:30 peninsular = 18/12 23:30 UTC)', historicalDay(Date.UTC(2026, 11, 18, 23, 30)), '18-12-2026');
  eq('cambio de año', historicalDay(Date.UTC(2027, 0, 1, 9)), '31-12-2026');
  eq('1 de marzo de año no bisiesto', historicalDay(Date.UTC(2027, 2, 1, 9)), '28-02-2027');
  eq('1 de marzo de año bisiesto', historicalDay(Date.UTC(2028, 2, 1, 9)), '29-02-2028');
  eq('cambio a horario de verano (29/03/2027 00:30 CEST)', historicalDay(Date.UTC(2027, 2, 28, 22, 30)), '28-03-2027');
  eq('cambio a horario de invierno (01/11/2027 00:30 CET)', historicalDay(Date.UTC(2027, 9, 31, 23, 30)), '31-10-2027');
  // El histórico de ayer a las 0:00 tiene siempre entre 24 y 48 h a lo largo de hoy (también los días de 23 y 25 h)
  for (const now of [Date.UTC(2026, 11, 19, 0, 1), Date.UTC(2026, 11, 19, 22, 59), Date.UTC(2027, 2, 28, 21, 59), Date.UTC(2027, 9, 31, 21, 59)]) {
    const [d, m, y] = historicalDay(now).split('-');
    check(`histórico de ${d}/${m}/${y} vigente en todo el día siguiente`, sourceFreshness(`${d}/${m}/${y} 0:00:00`, now, MAX_HISTORICAL_AGE_MS) === 'ok');
  }
  // Día de 25 h (31/10/2027): en su última hora el histórico del 30/10 pasa de 48 h y se rechaza (no se estira el plazo)
  eq('31/10/2027 23:30 CET: histórico del 30/10 con más de 48 h → caducado', sourceFreshness('30/10/2027 0:00:00', Date.UTC(2027, 9, 31, 22, 30), MAX_HISTORICAL_AGE_MS), 'caducada');
}

// ---------- estructura ----------
throws('cuerpo no objeto', () => parseSource('hola'), 'no-object');
throws('ResultadoConsulta distinto de OK', () => parseSource(source([raw()], { ResultadoConsulta: 'Parametros de entrada incorrectos' })), 'resultado');
throws('sin fecha', () => parseSource(source([raw()], { Fecha: undefined })), 'fecha');
throws('fecha inválida', () => parseSource(source([raw()], { Fecha: '31/02/2026 10:00:00' })), 'fecha');
throws('lista ausente', () => parseSource(source([], { ListaEESSPrecio: null })), 'lista');
throws('lista vacía (incidencia 17/12/2026): razón propia, no volumen', () => parseSource(source([])), 'lista-vacia');
throws('lista enorme', () => parseSource(source(new Array(20_001).fill(0))), 'volumen');

{
  const d = parseSource(source([
    raw({ IDEESS: '1', PrecioProducto: '1,599', Latitud: '39,211417', 'Longitud (WGS84)': '-1,539167' }),
    raw({ IDEESS: '2', PrecioProducto: '' }),                       // sin precio
    raw({ IDEESS: '3', PrecioProducto: '0,000' }),                  // cero
    raw({ IDEESS: '4', PrecioProducto: '-1,2' }),                   // negativo
    raw({ IDEESS: '5', Latitud: '0,000000', 'Longitud (WGS84)': '0,000000' }), // coordenadas nulas (caso real)
    raw({ IDEESS: '6', Latitud: '' }),                              // sin coordenadas
    raw({ IDEESS: '7', 'Tipo Venta': 'R' }),                        // venta restringida
    raw({ IDEESS: '8', 'Rótulo': '   ' }),                          // sin nombre
    raw({ IDEESS: 'abc' }),                                         // id no numérico
    raw({ IDEESS: '9', PrecioProducto: '1,400' }),
    raw({ IDEESS: '9', PrecioProducto: '1,400' }),                  // duplicado idéntico → se queda uno
    raw({ IDEESS: '10', PrecioProducto: '1,400' }),
    raw({ IDEESS: '10', PrecioProducto: '1,300' }),                 // duplicado contradictorio → fuera ambos
    raw({ IDEESS: '11', 'Tipo Venta': undefined }),                 // sin tipo de venta → no se recomienda
    null, 'basura',
  ]));
  eq('estaciones válidas tras filtrar', d.stations.map(s => s.id), ['1', '9']);
  eq('estación 1: precio en milésimas', d.stations[0].priceMilli, 1599);
  eq('estación 1: coordenadas con coma convertidas', [d.stations[0].lat, d.stations[0].lon], [39.211417, -1.539167]);
  eq('descartadas contadas (8 inválidas + 1 duplicado idéntico + 2 contradictorias + 1 sin tipo de venta + 2 no objetos)', d.discarded, 14);
  eq('fecha de la fuente intacta', d.sourceDate, '12/12/2026 19:00:41');
}
{
  const d = parseSource(source([raw({ IDEESS: '1', 'Rótulo': 'A\u0000B\nC  ' + 'x'.repeat(300), 'Dirección': 42 })]));
  check('texto sin caracteres de control', !/[\u0000-\u001f]/.test(d.stations[0].name));
  check('texto acotado a 120', d.stations[0].name.length <= 120);
  eq('campo no textual → vacío', d.stations[0].address, '');
}

// ---------- distancias ----------
check('distancia cero', distanceKm(40, -3, 40, -3) === 0);
{
  const d = distanceKm(40, -3, 41, -3);
  check('1° de latitud ≈ 111,2 km', Math.abs(d - 111.2) < 0.1, d);
  check('simétrica', Math.abs(distanceKm(41, -3, 40, -3) - d) < 1e-9);
  // Madrid (Puerta del Sol) – Toledo (plaza de Zocodover): ~67 km en línea recta
  const mt = distanceKm(40.4169, -3.7035, 39.8581, -4.0226);
  check('Madrid–Toledo en línea recta ≈ 67 km', mt > 66 && mt < 69, mt);
}

// ---------- estaciones cercanas y provincias colindantes ----------
{
  // Centro junto a una frontera provincial ficticia: hay estaciones a ambos lados
  const ds = parseSource(source([
    raw({ IDEESS: '1', Latitud: '40,000000', 'Longitud (WGS84)': '-3,010000', Provincia: 'PROVINCIA A', IDMunicipio: '1' }),
    raw({ IDEESS: '2', Latitud: '40,000000', 'Longitud (WGS84)': '-2,950000', Provincia: 'PROVINCIA B', IDMunicipio: '2', Municipio: 'Otro Pueblo' }),
    raw({ IDEESS: '3', Latitud: '40,300000', 'Longitud (WGS84)': '-3,000000', Provincia: 'PROVINCIA C', IDMunicipio: '3', Municipio: 'Lejano' }),
  ]));
  const near = stationsNear(ds.stations, 40, -2.98, 5, 0);
  eq('provincias colindantes: ambas dentro de 5 km', near.stations.map(s => s.province).sort(), ['PROVINCIA A', 'PROVINCIA B']);
  eq('ordenadas por distancia', near.stations.map(s => s.id), ['1', '2'].sort((a, b) =>
    distanceKm(40, -2.98, 40, a === '1' ? -3.01 : -2.95) - distanceKm(40, -2.98, 40, b === '1' ? -3.01 : -2.95)));
  eq('la lejana (33 km) queda fuera de 30 km', stationsNear(ds.stations, 40, -2.98, 30, 0).stations.length, 2);
  eq('la lejana entra con margen suficiente', stationsNear(ds.stations, 40, -2.98, 30, 5).stations.length, 3);
  const c = municipalityCenter(ds.stations, '2');
  eq('centro del municipio = su gasolinera', c && [c.lat, c.lon, c.municipality, c.province], [40, -2.95, 'Otro Pueblo', 'PROVINCIA B']);
  eq('municipio sin gasolineras → null', municipalityCenter(ds.stations, '999'), null);
}
{
  const many = parseSource(source(Array.from({ length: MAX_RESULTS + 50 }, (_, i) =>
    raw({ IDEESS: String(i + 1), Latitud: `40,${String(i).padStart(4, '0')}00` }))));
  const near = stationsNear(many.stations, 40, -3, 30, 0);
  eq('acotado a MAX_RESULTS', near.stations.length, MAX_RESULTS);
  check('marcado como truncado', near.truncated);
  check('se quedan las más cercanas', near.stations.every(s => s.lat <= 40 + (MAX_RESULTS - 1) / 10000 + 1e-9));
}
{
  const a = parseSource(source([raw({ IDEESS: '1', Latitud: '40,000000' })]));
  const b = parseSource(source([raw({ IDEESS: '1', Latitud: '40,000000' })]));
  eq('cálculo determinista', stationsNear(a.stations, 40, -3, 5, 0), stationsNear(b.stations, 40, -3, 5, 0));
}

// ---------- municipios ----------
{
  const ds = parseSource(source([
    raw({ IDEESS: '1', IDMunicipio: '10', Municipio: 'Rozas de Madrid (Las)', Provincia: 'MADRID' }),
    raw({ IDEESS: '2', IDMunicipio: '10', Municipio: 'Rozas de Madrid (Las)', Provincia: 'MADRID' }),
    raw({ IDEESS: '3', IDMunicipio: '20', Municipio: 'Ávila', Provincia: 'ÁVILA' }),
    raw({ IDEESS: '4', IDMunicipio: '30', Municipio: 'Villanueva', Provincia: 'PROVINCIA A' }),
    raw({ IDEESS: '5', IDMunicipio: '31', Municipio: 'Villanueva', Provincia: 'PROVINCIA B' }),
    raw({ IDEESS: '6', IDMunicipio: '40', Municipio: 'Villanueva de la Cañada', Provincia: 'MADRID' }),
  ]));
  eq('«las rozas» encuentra «Rozas de Madrid (Las)»', searchMunicipalities(ds.stations, 'las rozas').map(m => [m.id, m.stations]), [['10', 2]]);
  eq('sin tildes: «avila»', searchMunicipalities(ds.stations, 'avila').map(m => m.id), ['20']);
  const v = searchMunicipalities(ds.stations, 'villanueva');
  eq('mismo nombre en dos provincias: dos resultados distinguibles', v.filter(m => m.municipality === 'Villanueva').map(m => m.province), ['PROVINCIA A', 'PROVINCIA B']);
  eq('provincia en la búsqueda desambigua', searchMunicipalities(ds.stations, 'villanueva provincia b').map(m => m.id), ['31']);
  eq('«cañada» con eñe', searchMunicipalities(ds.stations, 'cañada').map(m => m.id), ['40']);
  eq('una letra no busca', searchMunicipalities(ds.stations, 'v'), []);
  eq('sin coincidencias', searchMunicipalities(ds.stations, 'zzzz'), []);
  eq('máximo de resultados', searchMunicipalities(ds.stations, 'villanueva', 1).length, 1);
}

// ---------- parámetros ----------
check('radios admitidos', [5, 10, 20, 30].every(isRadius) && !isRadius(15) && !isRadius(0) && !isRadius(NaN));
check('combustibles admitidos', isFuelKey('goa') && isFuelKey('g95e5') && !isFuelKey('g98') && !isFuelKey(undefined));
eq('ID oficial Gasóleo A habitual', FUELS.goa.id, '4');
eq('ID oficial Gasolina 95 E5', FUELS.g95e5.id, '1');

console.log(`\nfuel-data: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
