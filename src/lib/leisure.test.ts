// Pruebas de AHORRAR → Restaurantes y ocio (src/lib/leisure.ts). Solo datos FICTICIOS; «hoy» fijo; sin red ni Neon.
// Uso: npx tsx src/lib/leisure.test.ts [ZonaHoraria]   (VERBOSE=1 lista también las superadas)
import * as L from './leisure';
import type { Decision, Decisions } from './recurring';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const TODAY = new Date(2026, 11, 16, 12, 0, 0); // 16/12/2026 local → recientes sep–nov, anteriores jun–ago
const NONE: Decisions = new Map();
const pad = (n: number) => String(n).padStart(2, '0');
const T = (date: string, amount: number, category = 'Restaurantes', merchant: string | null = 'Asador Ejemplo') =>
  ({ date: `${date}T00:00:00.000Z`, amount, category, merchant, userName: 'Ana' });
/** Un ticket de otra categoría en cada mes: el mes tiene registros aunque no haya restaurantes ni ocio. */
const base = (months: string[]) => months.map(m => T(`${m}-01`, 10, 'Alimentación', 'Súper Ejemplo'));
const M = (y: number, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${y}-${pad(from + i)}`);
const run = (t: unknown[], d: Decisions = NONE, today = TODAY) => L.buildLeisure(t, today, d);
const dec = (key: string, status: Decision['status']): Decisions => new Map([[key, { status, frequency: 'mensual', date: '2026-12-01' }]]);
/** `days` días con consumo en cada mes, a `amount`. */
const meals = (months: string[], days: number, amount: number, merchant = 'Asador Ejemplo') =>
  months.flatMap(m => Array.from({ length: days }, (_, i) => T(`${m}-${pad(i * 3 + 2)}`, amount, 'Restaurantes', merchant)));
const YEAR = M(2026, 1, 11);

// ---------- 1. Ejemplo completo ----------
const example = [...base(YEAR), ...meals(M(2026, 6, 8), 4, 30), ...meals(M(2026, 9, 11), 6, 32), ...M(2026, 6, 8).map(m => T(`${m}-20`, 42, 'Ocio', 'Cine Ejemplo')), ...M(2026, 9, 11).map(m => T(`${m}-20`, 45, 'Ocio', 'Cine Ejemplo'))];
{
  const m = run(example), r = m.recent!;
  check('media mensual: 192 + 45 = 237 €', r.monthlyRestaurantCents === 19200 && r.monthlyLeisureCents === 4500 && r.monthlyTotalCents === 23700, r);
  check('meses recientes: sep, oct, nov', eq(r.months, ['2026-09', '2026-10', '2026-11']) && r.monthsWithRecords === 3 && !r.includesHistoryStart);
  check('18 días con consumo a 32 €', r.restaurantDays === 18 && r.perDayCents === 3200);
  const c = m.change;
  check('variación total +225 € en 3 meses', c.status === 'ok' && c.totalDiffCents === 22500 && c.restaurantDiffCents === 21600 && c.leisureDiffCents === 900, c);
  check('reparto: 186 € por días y 30 € por importe', c.status === 'ok' && eq(c.split, { frequencyCents: 18600, amountCents: 3000 }));
  check('simulador: 32/384 y 64/768', eq(m.simulator?.options, [{ days: 1, allowed: true, monthlyCents: 3200, annualCents: 38400 }, { days: 2, allowed: true, monthlyCents: 6400, annualCents: 76800 }]) && m.simulator?.daysPerMonth === 6);
  check('12 meses: total y 11 meses cubiertos', m.year?.totalCents === 36000 + 57600 + 12600 + 13500 && m.year.months.length === 11 && m.year.monthsWithRecords === 11 && m.year.includesHistoryStart, m.year);
  check('establecimientos: importe, días y %', m.places.length === 2 && m.places[0].label === 'Asador Ejemplo' && m.places[0].cents === 93600 && m.places[0].days === 30 && Math.abs(m.places[0].sharePct + m.places[1].sharePct - 100) < 1e-9, m.places);
}

// ---------- 2. Días con consumo ----------
{
  const t = [...base(YEAR), T('2026-11-05', 20), T('2026-11-05', 8, 'Restaurantes', 'Café Ejemplo'), T('2026-11-06', 12)];
  check('varios tickets el mismo día = un día', run(t).recent?.restaurantDays === 2 && run(t).recent?.perDayCents === 2000);
  check('mismo número de día en meses distintos = dos días', run([...base(YEAR), T('2026-10-05', 20), T('2026-11-05', 20)]).recent?.restaurantDays === 2);
  check('Ocio no suma días de Restaurantes', run([...t, T('2026-11-09', 9, 'Ocio', 'Cine')]).recent?.restaurantDays === 2);
  check('día devuelto por completo no cuenta', run([...t, T('2026-11-06', -12)]).recent?.restaurantDays === 1);
  const places = run(t).places;
  check('el mismo día cuenta en cada establecimiento', places[0].days === 2 && places[1].days === 1);
}

// ---------- 3. Meses completos, en curso y sin registros ----------
check('el mes en curso no entra', run([...base(YEAR), T('2026-12-03', 500), T('2026-11-03', 10)]).recent?.restaurantCents === 1000 && run([...base(YEAR), T('2026-12-03', 500), T('2026-11-03', 10)]).year?.totalCents === 1000);
check('fechas futuras no entran', run([...base(YEAR), T('2027-01-03', 500)]).year?.totalCents === 0);
{
  const t = [...base(YEAR.filter(m => m !== '2026-10')), ...meals(['2026-09', '2026-11'], 4, 30)];
  const m = run(t);
  check('mes sin registros: la media usa los 2 meses conocidos', m.recent?.monthsWithRecords === 2 && m.recent.monthlyRestaurantCents === 12000, m.recent);
  check('mes sin registros: no se compara', eq(m.change, { status: 'insuficiente', reason: 'mes-sin-registros' }));
  check('mes sin registros: sin simulador', m.simulator === null);
  check('mes sin registros: se indica en los 12 meses', m.year?.months.length === 11 && m.year.monthsWithRecords === 10);
}
{
  const m = run([...base(YEAR), ...meals(['2026-09', '2026-11'], 3, 30)]);
  check('mes con otros tickets pero sin restaurantes: 0 € registrados, sí cuenta', m.recent?.monthsWithRecords === 3 && m.recent.monthlyRestaurantCents === 6000);
}
check('sin tickets', eq(run([]), { recent: null, year: null, change: { status: 'insuficiente', reason: 'sin-historial' }, simulator: null, places: [], noPlaceCents: 0, invalidCount: 0 }), run([]));
check('solo mes en curso: sin resumen', run([T('2026-12-03', 20)]).recent === null && run([T('2026-12-03', 20)]).year === null);
check('historial de 3 meses: sin comparación', eq(run([...base(M(2026, 9, 11)), ...meals(M(2026, 9, 11), 4, 20)]).change, { status: 'insuficiente', reason: 'sin-historial' }));
check('historial que empieza en la ventana: sin comparación', eq(run([...base(M(2026, 6, 11))]).change, { status: 'insuficiente', reason: 'inicio-historial' }));
check('inicio del historial dentro de los 3 meses: se indica', run([...base(M(2026, 10, 11))]).recent?.includesHistoryStart === true);
{
  const m = run([...base(YEAR)]);
  check('sin tickets de estas categorías: 0 € registrados y sin establecimientos', m.recent?.monthlyTotalCents === 0 && m.recent.perDayCents === null && m.places.length === 0 && m.simulator === null);
}
{
  const old = [...base([...M(2025, 10, 12), ...YEAR]), T('2025-11-10', 99), T('2025-12-10', 50)];
  check('12 meses: dic 2025–nov 2026, sin noviembre de 2025', run(old).year?.totalCents === 5000 && run(old).year?.months.length === 12 && !run(old).year?.includesHistoryStart);
}

// ---------- 4. Reparto exacto ----------
check('solo cambia la frecuencia', eq(L.splitChange(4, 12000, 6, 18000), { frequencyCents: 6000, amountCents: 0 }));
check('solo cambia el importe', eq(L.splitChange(4, 12000, 4, 14000), { frequencyCents: 0, amountCents: 2000 }));
check('menos días y más importe', eq(L.splitChange(6, 18000, 4, 16000), { frequencyCents: -7000, amountCents: 5000 }));
check('sin cambios', eq(L.splitChange(5, 10000, 5, 10000), { frequencyCents: 0, amountCents: 0 }));
{
  let exact = true, symmetric = true, s = 7;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  for (let i = 0; i < 5000; i++) {
    const [n0, n1, c0, c1] = [1 + rnd(90), 1 + rnd(90), 1 + rnd(5_000_000), 1 + rnd(5_000_000)];
    const a = L.splitChange(n0, c0, n1, c1), b = L.splitChange(n1, c1, n0, c0);
    if (a.frequencyCents + a.amountCents !== c1 - c0) exact = false;
    if (a.frequencyCents + b.frequencyCents !== 0 || a.amountCents + b.amountCents !== 0) symmetric = false;
  }
  check('5.000 casos: suma exacta al céntimo', exact);
  check('5.000 casos: simétrico al invertir los períodos', symmetric);
}
check('importes enormes: suma exacta', (() => { const r = L.splitChange(89, 9_000_000_000_001, 92, 8_999_999_999_998); return r.frequencyCents + r.amountCents === -3; })());
check('sin días en un período: error explícito', (() => { try { L.splitChange(0, 0, 3, 100); return false; } catch (e) { return e instanceof RangeError; } })());
{
  const c = run([...base(YEAR), ...meals(['2026-06'], 2, 30), ...meals(M(2026, 9, 11), 4, 30)]).change;
  check('menos de 3 días en un período: variación sí, causa no', c.status === 'ok' && c.split === null && c.restaurantDiffCents === 30000, c);
}

// ---------- 5. Simulador ----------
{
  const s = run([...base(YEAR), ...meals(M(2026, 9, 11), 1, 25)]).simulator;
  check('1 día al mes: quitar 1 sí, quitar 2 no', s?.options[0].allowed === true && s.options[0].monthlyCents === 2500 && s.options[1].allowed === false && s.options[1].monthlyCents === 0, s);
  const five = run([...base(YEAR), ...meals(['2026-09', '2026-10'], 2, 25), ...meals(['2026-11'], 1, 25)]).simulator;
  check('1,67 días al mes: quitar 2 no', five?.options[1].allowed === false && five.options[0].allowed);
  check('menos de 3 días en total: sin simulador', run([...base(YEAR), ...meals(['2026-09'], 2, 25)]).simulator === null);
  const all = run([...base(YEAR), ...meals(M(2026, 9, 11), 2, 33.33)]);
  check('nunca supera el gasto mensual', all.simulator!.options[1].monthlyCents <= all.recent!.monthlyRestaurantCents, all.simulator);
}

// ---------- 6. Pagos periódicos ----------
{
  const subs = YEAR.map(m => T(`${m}-05`, 12.99, 'Ocio', 'Netflix'));
  const t = [...example, ...subs];
  const plain = run(t), conf = run(t, dec('netflix', 'confirmada')), disc = run(t, dec('netflix', 'descartada'));
  check('sugerida (sin decisión): dentro de Ocio, sin distinguir', plain.recent?.periodicCents === 0 && plain.recent.leisureCents === 13500 + 3897);
  check('confirmada: mismo total y parte periódica identificada', conf.recent?.leisureCents === plain.recent?.leisureCents && conf.recent?.totalCents === plain.recent?.totalCents && conf.recent?.periodicCents === 3897 && conf.recent.monthlyPeriodicCents === 1299, conf.recent);
  check('descartada: igual que sin decisión', eq({ ...disc }, { ...plain }));
  check('la confirmación no cambia comparación total ni simulador', conf.change.status === 'ok' && plain.change.status === 'ok' && conf.change.totalDiffCents === plain.change.totalDiffCents && eq(conf.simulator, plain.simulator));
  check('establecimiento confirmado se marca', conf.places.find(p => p.key === 'netflix')?.periodic === true && plain.places.find(p => p.key === 'netflix')?.periodic === false);
  check('confirmada de otra categoría no cuenta en Ocio', run([...t, T('2026-11-03', 45, 'Tecnología', 'Movistar')], dec('movistar', 'confirmada')).recent?.periodicCents === 0);
}

// ---------- 7. Establecimientos ----------
{
  const t = [...base(YEAR), T('2026-10-01', 30, 'Restaurantes', 'Bar Río'), T('2026-10-02', 30, 'Restaurantes', 'BAR RIO, S.L.'), T('2026-10-03', 30, 'Restaurantes', 'Bar Río'),
    T('2026-10-04', 40, 'Restaurantes', 'Bar Río Ebro'), T('2026-10-05', 20, 'Ocio', 'Cine Uno'), T('2026-10-06', 10, 'Ocio', 'Cine Dos'), T('2026-10-07', 5, 'Restaurantes', null)];
  const m = run(t);
  check('mismo nombre con tildes, mayúsculas o S.L.: una serie con la etiqueta más usada', m.places[0].label === 'Bar Río' && m.places[0].cents === 9000 && m.places[0].days === 3, m.places);
  check('nombres parecidos no se unen', m.places[1].label === 'Bar Río Ebro' && m.places[1].cents === 4000);
  check('máximo 3', m.places.length === 3 && m.places[2].label === 'Cine Uno');
  check('sin comercio: en el total, no en la lista', m.noPlaceCents === 500 && m.year?.totalCents === 16500);
  check('% sobre Restaurantes y Ocio', Math.abs(m.places[0].sharePct - (9000 / 16500) * 100) < 1e-9);
  const both = run([...base(YEAR), T('2026-10-01', 30, 'Restaurantes', 'Club'), T('2026-10-01', 12, 'Ocio', 'Club')]).places[0];
  check('establecimiento en las dos categorías: una fila y un día', both.cents === 4200 && both.days === 1 && eq(both.categories, ['Restaurantes', 'Ocio']));
}

// ---------- 8. Año, datos no válidos y precisión ----------
{
  const feb = new Date(2026, 1, 10, 12);
  const t = [...base([...M(2025, 6, 12), '2026-01']), ...meals(M(2025, 8, 10), 3, 20), ...meals(['2025-11', '2025-12', '2026-01'], 3, 25)];
  const m = run(t, NONE, feb), c = m.change;
  check('ventana que cruza el año', eq(m.recent?.months, ['2025-11', '2025-12', '2026-01']) && c.status === 'ok' && c.restaurantDiffCents === 4500 && c.split?.amountCents === 4500, c);
}
{
  const bad: unknown[] = [null, 'x', T('2026-02-30', 20), T('05/11/2026', 20), T('2026-11-05', 20.005), T('2026-11-05', NaN), { ...T('2026-11-05', 1), amount: '20' }];
  const m = run([...example, ...bad]);
  check('datos no válidos: se cuentan aparte y no alteran nada', m.invalidCount === bad.length && eq({ ...m, invalidCount: 0 }, run(example)));
}
{
  const m = run([...base(YEAR), T('2026-09-02', 0.1), T('2026-09-02', 0.2), T('2026-10-02', 0.1), T('2026-11-02', 0.6)]);
  check('0,1 + 0,2 + 0,1 + 0,6 = 1,00 € exacto', m.recent?.restaurantCents === 100 && m.recent.monthlyRestaurantCents === 33 && m.recent.perDayCents === 33);
}
{
  const copy = JSON.stringify(example);
  run(example, dec('netflix', 'confirmada'));
  check('no modifica los tickets', JSON.stringify(example) === copy);
}

console.log(`\nleisure: ${pass} OK, ${fail} FAIL (TZ ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
process.exit(fail ? 1 : 0);
