// Pruebas de AHORRAR → Gastos recurrentes (src/lib/recurring.ts). Solo datos FICTICIOS; "hoy" fijo; sin red ni Neon.
// Uso: npx tsx src/lib/recurring.test.ts [ZonaHoraria]   (VERBOSE=1 lista también las superadas)
import * as R from './recurring';
import { AmountOverflowError } from './analytics';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const TODAY = new Date(2026, 11, 14, 12, 0, 0); // 14/12/2026 local
const NONE: R.Decisions = new Map();
const T = (date: string, amount: number, category: string, merchant: string) =>
  ({ date: `${date}T00:00:00.000Z`, amount, category, merchant, userName: 'Ana' });
const pad = (n: number) => String(n).padStart(2, '0');
/** n cobros cada `step` meses desde (y, m), día d. */
const series = (merchant: string, category: string, y: number, m: number, d: number, n: number, amount: number | ((i: number) => number), step = 1) =>
  Array.from({ length: n }, (_, i) => {
    const idx = y * 12 + (m - 1) + i * step;
    return T(`${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}-${pad(d)}`, typeof amount === 'number' ? amount : amount(i), category, merchant);
  });
const run = (tickets: unknown[], decisions: R.Decisions = NONE) => R.buildRecurring(tickets, TODAY, decisions);
const all = (m: R.RecurringModel) => [...m.confirmed, ...m.suggested, ...m.discarded];
const find = (m: R.RecurringModel, key: string) => all(m).find(i => i.key === key);
const conf = (key: string, f: R.Frequency = 'mensual'): R.Decisions => new Map([[key, { status: 'confirmada', frequency: f, date: '2026-12-14' }]]);

// ---------- 1. Clave de comercio ----------
check('S.A.U. se quita', R.recurringKeyOf('Movistar, S.A.U.') === 'movistar');
check('SL final se quita', R.recurringKeyOf('Gimnasio Sport SL') === 'gimnasio sport');
check('mayúsculas y espacios', R.recurringKeyOf('  NETFLIX   ') === 'netflix');
check('tildes iguales', R.recurringKeyOf('Telefónica') === R.recurringKeyOf('Telefonica'));
check('Iberdrola Clientes ≠ Iberdrola', R.recurringKeyOf('IBERDROLA CLIENTES SAU') === 'iberdrola clientes' && R.recurringKeyOf('Iberdrola') === 'iberdrola');
check('Netflix ≠ Netflix Premium', R.recurringKeyOf('Netflix') !== R.recurringKeyOf('Netflix Premium'));
check('«Casa» no pierde «sa»', R.recurringKeyOf('Casa') === 'casa');
check('palabra sola «SA» se conserva', R.recurringKeyOf('SA') === 'sa');
check('vacío → null', R.recurringKeyOf('  ') === null && R.recurringKeyOf(null) === null && R.recurringKeyOf('...') === null);
check('Seguros Bilbao SA ≠ Seguros Bilbaína', R.recurringKeyOf('Seguros Bilbao SA') !== R.recurringKeyOf('Seguros Bilbaína'));

// ---------- 2. Frecuencias ----------
{
  const m = run(series('Netflix', 'Ocio', 2026, 1, 5, 12, 12.99));
  const i = find(m, 'netflix');
  check('mensual detectada y sugerida', i?.frequency === 'mensual' && i.status === 'sugerida', i);
  check('mensual: 12,99 €/mes, 155,88 €/año', i?.monthlyCents === 1299 && i.annualCents === 15588);
  check('sugerida no suma en totales', m.totalAnnualCents === 0 && m.countedInTotals === 0);
  check('evolución: 6 últimos cobros', i?.history.length === 6 && i.history[5].date === '2026-12-05');
}
{
  const amounts = [41.2, 38.75, 45.1, 36.4, 39.9, 44.05];
  const m = run(series('Aguas de Tudela', 'Suministros', 2025, 12, 20, 6, i => amounts[i], 2));
  const i = find(m, 'aguas de tudela');
  check('bimestral (Suministros, importes variables)', i?.frequency === 'bimestral' && i.variable, i);
  const yearAvg = Math.round((4120 + 3875 + 4510 + 3640 + 3990 + 4405) / 6); // los 6 cobros caen en los últimos 365 días
  check('Suministros: coste anual = media 12 meses × 6', i?.referenceCents === yearAvg && i.annualCents === yearAvg * 6, i?.referenceCents);
}
{
  const m = run([T('2026-03-01', 120, 'Seguros', 'Mutua Coche'), T('2026-06-01', 120, 'Seguros', 'Mutua Coche'), T('2026-09-01', 120, 'Seguros', 'Mutua Coche'), T('2026-12-01', 120, 'Seguros', 'Mutua Coche')]);
  const i = find(m, 'mutua coche');
  check('trimestral', i?.frequency === 'trimestral' && i.monthlyCents === 4000 && i.annualCents === 48000, i);
}
{
  const m = run([T('2025-03-10', 310.5, 'Seguros', 'Seguro Hogar Plus'), T('2026-03-12', 320.4, 'Seguros', 'Seguro Hogar Plus')]);
  const i = find(m, 'seguro hogar plus');
  check('anual con 2 cobros', i?.frequency === 'anual' && i.annualCents === 32040 && i.monthlyCents === 2670, i);
}
check('trimestral con solo 2 cobros no basta', !find(run([T('2026-06-01', 50, 'Seguros', 'X Seguros'), T('2026-09-01', 50, 'Seguros', 'X Seguros')]), 'x seguros'));
check('mensual con solo 2 cobros no basta', !find(run(series('Spotify', 'Ocio', 2026, 10, 3, 2, 10.99)), 'spotify'));
check('un solo ticket no es recurrente', all(run([T('2026-12-01', 9.99, 'Ocio', 'Disney')])).length === 0);

// ---------- 3. Meses sin registros ----------
{
  const t = series('Gimnasio Ribera', 'Salud', 2026, 1, 2, 12, 35).filter((_, i) => i !== 4 && i !== 8);
  const i = find(run(t), 'gimnasio ribera');
  check('mensual con 2 meses sin registro', i?.frequency === 'mensual' && i.missingPeriods === 2, i);
}
{
  const t = series('Gimnasio Ribera', 'Salud', 2026, 1, 2, 12, 35).filter((_, i) => i % 2 === 0 || i > 9);
  const i = find(run(t), 'gimnasio ribera');
  check('muchos huecos no se confunden con bimestral irregular', !i || i.frequency === 'bimestral' || i.frequency === 'mensual', i?.frequency);
}
{
  const dates = ['2026-01-04', '2026-01-20', '2026-03-02', '2026-03-30', '2026-05-11', '2026-07-30', '2026-08-04', '2026-10-15'];
  check('fechas irregulares no son recurrentes', !find(run(dates.map(d => T(d, 25, 'Hogar', 'Ferretería Ebro'))), 'ferreteria ebro'));
}

// ---------- 4. Importes ----------
check('importes muy variables (no Suministros) → no', !find(run(series('Tienda Online', 'Tecnología', 2026, 1, 10, 10, i => [20, 55, 31, 80, 12, 44, 19, 60, 25, 70][i])), 'tienda online'));
{
  const i = find(run(series('Netflix', 'Ocio', 2026, 1, 5, 10, i => (i < 6 ? 9.99 : 13.99))), 'netflix');
  check('una subida grande se tolera (serie sigue detectada)', i?.frequency === 'mensual', i);
}
check('dos saltos > 25 % → no', !find(run(series('Club', 'Ocio', 2026, 1, 5, 8, i => [10, 10, 14, 14, 10, 10, 10, 10][i])), 'club'));
check('salto > ×2 (no Suministros) → no', !find(run(series('Club', 'Ocio', 2026, 1, 5, 6, i => (i < 3 ? 10 : 25))), 'club'));
check('Suministros admite ×2,5', !!find(run(series('Luz Ribera', 'Suministros', 2026, 2, 8, 5, i => [40, 100, 45, 90, 50][i], 2)), 'luz ribera'));

// ---------- 5. Falsos positivos: supermercados, gasolineras, restaurantes ----------
{
  const weekly = Array.from({ length: 40 }, (_, i) => { const d = new Date(Date.UTC(2026, 2, 2 + i * 7)); return T(d.toISOString().slice(0, 10), 60 + (i % 5) * 7.35, 'Alimentación', 'Mercadona'); });
  check('supermercado semanal → no', all(run(weekly)).length === 0);
}
check('supermercado mensual estable en Hogar → no (por nombre)', all(run(series('MERCADONA S.A.', 'Hogar', 2026, 1, 3, 12, 150))).length === 0);
check('comercio de Alimentación mensual estable → no (categoría)', all(run(series('Frutas Pepe', 'Alimentación', 2026, 1, 3, 12, 40))).length === 0);
check('gasolinera mensual → no', all(run(series('Repsol Buñuel', 'Transporte', 2026, 1, 15, 12, 60))).length === 0);
check('gasolinera mal clasificada en Otros → no (por nombre)', all(run(series('Estación Cepsa', 'Otros', 2026, 1, 15, 12, 60))).length === 0);
check('restaurante mensual en Ocio → no (por nombre)', all(run(series('Bar Manolo', 'Ocio', 2026, 1, 20, 12, 30))).length === 0);
check('«Lidl» dentro de otro nombre → no', all(run(series('Lidl Tudela', 'Otros', 2026, 1, 20, 12, 30))).length === 0);
check('«Día» con tilde → no', all(run(series('Día', 'Hogar', 2026, 1, 20, 12, 30))).length === 0);
{
  // Serie con mayoría de tickets en categoría excluida
  const t = series('Amazon', 'Compras', 2026, 1, 7, 12, 14.99).map((x, i) => (i < 4 ? { ...x, category: 'Tecnología' } : x));
  check('mayoría de tickets en Compras → no', all(run(t)).length === 0);
}

// ---------- 6. Nombres parecidos pero distintos ----------
{
  const m = run([...series('Iberdrola', 'Suministros', 2026, 2, 10, 6, 60, 2), ...series('Iberdrola Clientes', 'Suministros', 2026, 3, 1, 5, 30, 2)]);
  check('dos series separadas, sin fusionar', !!find(m, 'iberdrola') && !!find(m, 'iberdrola clientes') && find(m, 'iberdrola')!.chargeCount === 6 && find(m, 'iberdrola clientes')!.chargeCount === 5);
}
{
  const m = run([...series('Netflix', 'Ocio', 2026, 1, 5, 12, 12.99), T('2026-11-20', 17.99, 'Ocio', 'Netflix Premium'), T('2026-12-10', 17.99, 'Ocio', 'Netflix Premium')]);
  check('Netflix Premium no se mezcla con Netflix', find(m, 'netflix')?.chargeCount === 12 && !find(m, 'netflix premium'));
}

// ---------- 7. Variaciones ----------
{
  const m = run(series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 11 ? 45 : 49.5)));
  const v = find(m, 'movistar')?.variation;
  check('una subida aislada = aumento del importe, sin anualizar', v?.kind === 'aumento-importe' && v.diffCents === 450 && v.annualImpactCents === null && v.pct === 10, v);
}
{
  const m = run(series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 10 ? 45 : 49.5)));
  const v = find(m, 'movistar')?.variation;
  check('subida repetida = posible subida de tarifa, anualizada', v?.kind === 'posible-subida-tarifa' && v.diffCents === 450 && v.annualImpactCents === 5400, v);
  check('alerta de subida de tarifa', m.alerts.some(a => a.kind === 'posible-subida-tarifa' && a.key === 'movistar'));
}
{
  const v = find(run(series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 10 ? 45 : i === 10 ? 49.5 : 55))), 'movistar')?.variation;
  check('dos subidas distintas seguidas no son una tarifa estable → aumento sin anualizar', v?.kind === 'aumento-importe' && v.annualImpactCents === null, v);
}
{
  const amounts = [50, 52, 48, 51, 49, 70];
  const v = find(run(series('Luz Ribera', 'Suministros', 2026, 1, 8, 6, i => amounts[i], 2)), 'luz ribera')?.variation;
  check('Suministros: factura mayor = aumento del importe, nunca tarifa', v?.kind === 'aumento-importe' && v.annualImpactCents === null, v);
}
{
  const amounts = [50, 52, 48, 51, 72, 70];
  const v = find(run(series('Luz Ribera', 'Suministros', 2025, 12, 8, 6, i => amounts[i], 2)), 'luz ribera')?.variation;
  check('Suministros: subida repetida = aumento de suministro, ni tarifa ni ahorro, sin anualizar', v?.kind === 'aumento-suministro' && v.annualImpactCents === null, v);
}
check('umbral: +10 % y +2 € justos → sí', R.isRise(2000, 2200));
check('umbral: +9,99 % → no', !R.isRise(2000, 2199));
check('umbral: +10 % pero 1 € → no', !R.isRise(1000, 1100));
check('umbral: referencia 0 → no', !R.isRise(0, 500));
check('bajada no es aviso', find(run(series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 11 ? 45 : 39))), 'movistar')?.variation === null);
check('variación con menos de 3 cobros → null', R.detectVariation([1000, 2000], 12, false) === null);

// ---------- 8. Duplicados ----------
{
  const t = [...series('Spotify', 'Ocio', 2026, 1, 3, 12, 10.99), T('2026-11-05', 10.99, 'Ocio', 'Spotify')];
  const m = run(t);
  const i = find(m, 'spotify');
  check('duplicado real: misma cuota 2 días después', i?.duplicates.length === 1 && i.duplicates[0].second.date === '2026-11-05' && i.frequency === 'mensual', i?.duplicates);
  check('el duplicado no cuenta como cobro', i?.chargeCount === 12);
  check('aviso de duplicado el primero', m.alerts[0]?.kind === 'duplicado');
}
{
  const m = run([...series('Spotify', 'Ocio', 2026, 1, 3, 12, 10.99), ...series('Disney Plus', 'Ocio', 2026, 1, 3, 12, 10.99)]);
  check('dos servicios distintos con igual importe y fecha no son duplicado', m.alerts.every(a => a.kind !== 'duplicado') && m.suggested.length === 2);
}
{
  const t = [...series('Spotify', 'Ocio', 2026, 1, 3, 12, 10.99), T('2026-11-05', 25, 'Ocio', 'Spotify')];
  check('mismo proveedor, importe distinto → no es duplicado', !find(run(t), 'spotify')?.duplicates.length);
}
{
  const t = [...series('Spotify', 'Ocio', 2026, 1, 3, 12, 10.99), T('2026-11-12', 10.99, 'Ocio', 'Spotify')];
  check('9 días después ya no es duplicado', !find(run(t), 'spotify')?.duplicates.length);
}
{
  const t = [...series('Spotify', 'Ocio', 2025, 1, 3, 23, 10.99), T('2025-02-04', 10.99, 'Ocio', 'Spotify')];
  check('duplicado de hace más de 12 meses no se avisa', find(run(t), 'spotify')?.duplicates.length === 0);
}
{
  const t = series('Club', 'Ocio', 2026, 1, 3, 8, 20).flatMap(x => [x, { ...x, date: x.date.replace(/-03T/, '-05T') }]);
  check('demasiados duplicados → no es una cuota', !find(run(t), 'club'));
}
check('similarAmounts 5 %', R.similarAmounts(10000, 9500) && !R.similarAmounts(10000, 9400) && R.similarAmounts(500, 550));

// ---------- 9. Decisiones ----------
{
  const t = [...series('Netflix', 'Ocio', 2026, 1, 5, 12, 12.99), ...series('Movistar', 'Tecnología', 2026, 1, 1, 12, 45)];
  const d = R.withDecision(R.withDecision(NONE, 'netflix', { status: 'confirmada', frequency: 'mensual', date: '2026-12-14' }), 'movistar', { status: 'descartada', frequency: 'mensual', date: '2026-12-14' });
  const m = run(t, d);
  check('confirmada en su lista', m.confirmed.length === 1 && m.confirmed[0].key === 'netflix');
  check('descartada aparte', m.discarded.length === 1 && m.discarded[0].key === 'movistar' && m.suggested.length === 0);
  check('totales solo con confirmadas', m.totalAnnualCents === 15588 && m.totalMonthlyCents === 1299 && m.countedInTotals === 1);
  const back = R.parseDecisions(R.serializeDecisions(d));
  check('guardar y leer conserva las decisiones', eq([...back], [...d]));
  check('volver a sugerida', run(t, R.withDecision(d, 'movistar', null)).suggested.some(i => i.key === 'movistar'));
  check('withDecision no modifica la original', d.size === 2 && R.withDecision(d, 'x', null).size === 2);
  // descartada no genera avisos
  const t2 = [...series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 10 ? 45 : 49.5))];
  check('descartada no genera avisos', run(t2, d).alerts.length === 0);
}
{
  const p = R.parseDecisions;
  check('null / vacío', p(null).size === 0 && p('').size === 0);
  check('JSON dañado', p('{no json').size === 0);
  check('versión distinta', p('{"v":2,"d":{"netflix":{"s":"confirmada","f":"mensual","t":"2026-12-01"}}}').size === 0);
  check('lista no objeto', p('{"v":1,"d":[1,2]}').size === 0 && p('[]').size === 0 && p('"x"').size === 0);
  const mixed = p(JSON.stringify({ v: 1, d: {
    netflix: { s: 'confirmada', f: 'mensual', t: '2026-12-01' },
    'NETFLIX': { s: 'confirmada', f: 'mensual', t: '2026-12-01' },     // clave no normalizada
    spotify: { s: 'auto', f: 'mensual', t: '2026-12-01' },             // estado desconocido
    disney: { s: 'descartada', f: 'semanal', t: '2026-12-01' },        // frecuencia desconocida
    hbo: { s: 'descartada', f: 'anual', t: '2026-02-30' },             // fecha imposible
    movistar: { s: 'descartada', f: 'anual', t: '2026-02-03' },
    __proto__x: 'basura',
  } }));
  check('entradas inválidas descartadas una a una', eq([...mixed.keys()].sort(), ['movistar', 'netflix']), [...mixed.keys()]);
  const big: Record<string, unknown> = {};
  for (let i = 0; i < 600; i++) big[`serv ${i}`] = { s: 'descartada', f: 'mensual', t: '2026-12-01' };
  check('máximo 500 decisiones', p(JSON.stringify({ v: 1, d: big })).size === 500);
  check('texto enorme se ignora', p('x'.repeat(300_000)).size === 0);
}
{
  // Confirmada que deja de cumplir el patrón: sigue visible para revisarla
  const t = [...series('Gimnasio Ribera', 'Salud', 2026, 1, 2, 3, 35), T('2026-04-20', 35, 'Salud', 'Gimnasio Ribera'), T('2026-04-25', 80, 'Salud', 'Gimnasio Ribera')];
  const m = run(t, conf('gimnasio ribera'));
  const i = find(m, 'gimnasio ribera');
  check('confirmada fuera de patrón: visible, patternOk=false', i?.status === 'confirmada' && i.patternOk === false, i?.patternOk);
}

// ---------- 10. Inactivas ----------
{
  const t = series('Revista Mensual', 'Educación', 2025, 6, 10, 10, 6); // último cobro: 2026-03
  check('patrón antiguo no se sugiere', !find(run(t), 'revista mensual'));
  const m = run(t, conf('revista mensual'));
  const i = find(m, 'revista mensual');
  check('confirmada sin cobros recientes: visible pero no suma', i?.active === false && m.totalAnnualCents === 0 && m.countedInTotals === 0);
}
{
  const i = find(run([T('2025-03-10', 310.5, 'Seguros', 'Seguro Hogar Plus'), T('2026-03-12', 320.4, 'Seguros', 'Seguro Hogar Plus')]), 'seguro hogar plus');
  check('anual cobrado hace 9 meses sigue activo', i?.active === true);
}

// ---------- 11. Tickets no válidos ----------
{
  const base = series('Netflix', 'Ocio', 2026, 1, 5, 12, 12.99);
  const bad: unknown[] = [null, 7, 'x', T('2026-02-30', 12.99, 'Ocio', 'Netflix'), T('15/11/2026', 12.99, 'Ocio', 'Netflix'), T('2026-11-20', 12.999, 'Ocio', 'Netflix'),
    { date: '2026-11-21', amount: '12.99', category: 'Ocio', merchant: 'Netflix' }, T('2026-11-22', NaN, 'Ocio', 'Netflix'),
    T('2026-12-20', 12.99, 'Ocio', 'Netflix'), T('2026-11-23', -12.99, 'Ocio', 'Netflix'), T('2026-11-24', 0, 'Ocio', 'Netflix'), T('2026-11-25', 12.99, 'Ocio', '   ')];
  const m = run([...base, ...bad]);
  const i = find(m, 'netflix');
  check('tickets no válidos, futuros, ≤ 0 y sin comercio se ignoran', m.ignoredTickets === bad.length && i?.chargeCount === 12 && i.duplicates.length === 0, m.ignoredTickets);
  check('entrada vacía', eq(run([]), { confirmed: [], suggested: [], discarded: [], alerts: [], totalMonthlyCents: 0, totalAnnualCents: 0, countedInTotals: 0, ignoredTickets: 0 }));
  const copy = JSON.stringify(base);
  run(base, conf('netflix'));
  check('no modifica los tickets', JSON.stringify(base) === copy);
}

// ---------- 12. Cambio de año y precisión ----------
{
  const t = ['2025-10-31', '2025-11-30', '2025-12-31', '2026-01-30', '2026-03-02', '2026-03-31'].map(d => T(d, 7.1, 'Ocio', 'Prensa Digital'));
  const i = find(run(t, conf('prensa digital')), 'prensa digital');
  check('sin cobros desde marzo: no se sugiere', !find(run(t), 'prensa digital'));
  check('mensual cruzando el año (31/12 → 30/01)', i?.frequency === 'mensual' && i.patternOk && i.chargeCount === 6 && i.missingPeriods === 0 && !i.active, i);
}
{
  const t = [T('2024-12-28', 99.99, 'Seguros', 'Asistencia Viaje Anual'), T('2025-12-30', 99.99, 'Seguros', 'Asistencia Viaje Anual')];
  check('anual cruzando el año: sigue activo', find(run(t, conf('asistencia viaje anual', 'anual')), 'asistencia viaje anual')?.active === true);
}
{
  // 0,10 + 0,20 + … en céntimos: total exacto
  const t = [...series('A Uno', 'Ocio', 2026, 3, 1, 10, 0.1), ...series('B Dos', 'Ocio', 2026, 3, 2, 10, 0.2), ...series('C Tres', 'Ocio', 2026, 3, 4, 10, 0.3)];
  const d = new Map<string, R.Decision>(['a uno', 'b dos', 'c tres'].map(k => [k, { status: 'confirmada', frequency: 'mensual', date: '2026-12-14' }]));
  const m = run(t, d);
  check('suma exacta en céntimos (0,1+0,2+0,3)', m.totalAnnualCents === 720 && m.totalMonthlyCents === 60, m.totalAnnualCents);
}
{
  const t = series('Bimestral Raro', 'Seguros', 2026, 1, 5, 6, 10.01, 2);
  const i = find(run(t, conf('bimestral raro', 'bimestral')), 'bimestral raro');
  check('mensual equivalente redondeado (10,01 × 6 / 12)', i?.annualCents === 6006 && i.monthlyCents === 501, i);
}
{
  const t = series('Grande', 'Seguros', 2026, 1, 5, 12, 9_999_999.99);
  const i = find(run(t, conf('grande')), 'grande');
  check('importes máximos: exactos, sin desbordar', i?.annualCents === 999_999_999 * 12);
  check('AmountOverflowError existe para desbordes', new AmountOverflowError('x') instanceof RangeError);
}

// ---------- 13. Avisos ----------
{
  const t = [
    ...series('Spotify', 'Ocio', 2026, 1, 3, 12, 10.99), T('2026-11-05', 10.99, 'Ocio', 'Spotify'),
    ...series('Movistar', 'Tecnología', 2026, 1, 1, 12, i => (i < 10 ? 45 : 49.5)),
    ...series('Seguro Moto', 'Seguros', 2026, 1, 9, 12, i => (i < 11 ? 20 : 25)),
    ...series('Agua', 'Suministros', 2025, 12, 8, 6, i => [50, 52, 48, 51, 72, 70][i], 2),
  ];
  const m = run(t);
  check('máximo 3 avisos', m.alerts.length === 3, m.alerts.map(a => a.kind));
  check('orden: duplicado, tarifa, aumento de suministro', eq(m.alerts.map(a => a.kind), ['duplicado', 'posible-subida-tarifa', 'aumento-suministro']));
  check('ningún aviso se clasifica como ahorro', !JSON.stringify(m).includes('ahorro'));
}

// ---------- 14. Evolución resumida ----------
{
  const H = (...cents: number[]): R.Charge[] => cents.map((c, i) => ({ date: `2026-${pad(i + 1)}-05`, cents: c }));
  const S = R.summarizeHistory;
  check('evolución: un cobro → null', S(H(1000), false) === null && S([], false) === null);
  check('evolución: todos iguales', eq(S(H(1299, 1299, 1299), false), { kind: 'igual', count: 3 }));
  check('evolución: un cambio relevante con su fecha', eq(S(H(4500, 4500, 4950, 4950), false), { kind: 'cambio', fromCents: 4500, toCents: 4950, since: '2026-03-05', relevant: true }));
  check('evolución: bajada relevante', eq(S(H(4500, 3900), false), { kind: 'cambio', fromCents: 4500, toCents: 3900, since: '2026-02-05', relevant: true }));
  check('evolución: cambio pequeño visible pero no relevante', eq(S(H(1299, 1399), false), { kind: 'cambio', fromCents: 1299, toCents: 1399, since: '2026-02-05', relevant: false }));
  check('evolución: varios cambios → rango', eq(S(H(4500, 4950, 4500), false), { kind: 'rango', minCents: 4500, maxCents: 4950, count: 3 }));
  check('evolución: Suministros con un cambio → rango', eq(S(H(4000, 5000), true), { kind: 'rango', minCents: 4000, maxCents: 5000, count: 2 }));
  check('evolución: Suministros de cuota fija → iguales', S(H(4000, 4000), true)?.kind === 'igual');
  check('cambio relevante: umbrales 10 % y 2 €', R.isRelevantChange(2000, 2200) && R.isRelevantChange(2000, 1800) && !R.isRelevantChange(2000, 2199) && !R.isRelevantChange(1000, 1100) && !R.isRelevantChange(0, 500));
  check('changePct', R.changePct(4500, 4950) === 10 && R.changePct(4500, 3900) === -13.3);
}

// ---------- 15. Reglas internas ----------
check('classifyGaps', eq(R.classifyGaps([30, 61, 15, 31], R.freqRule('mensual')), { inBand: 2, missing: 1, irregular: 1 }));
check('detectFrequency elige la franja con más intervalos', R.detectFrequency([60, 61, 59, 62], 5)?.rule.id === 'bimestral');
check('stableAmounts', R.stableAmounts([1000, 1000, 1300, 1300], false) && !R.stableAmounts([1000, 1300, 1000, 1300], false) && R.stableAmounts([1000, 2900], true));
check('todayIso local', R.todayIso(TODAY) === '2026-12-14');

console.log(`\nrecurring: ${pass} OK, ${fail} FAIL (TZ ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
process.exit(fail ? 1 : 0);
