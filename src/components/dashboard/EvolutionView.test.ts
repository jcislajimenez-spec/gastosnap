// Pruebas de la vista de evolución (F2): modelo puro y marcado renderizado en servidor.
// Solo datos FICTICIOS y fechas controladas: "hoy" se fija en cada prueba; no se usa la red ni Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx src/components/dashboard/EvolutionView.test.ts                  → zona horaria del sistema
//   npx tsx src/components/dashboard/EvolutionView.test.ts Pacific/Auckland → otra zona horaria
//   VERBOSE=1 npx tsx src/components/dashboard/EvolutionView.test.ts        → lista también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. La aplicación no importa este archivo.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import EvolutionView, { computeEvolution, monthsText, MonthlyPanel, YearlyPanel, chartPoints, chartDomain, limitToCents, overLimit, barLabel, limitLineLabel, CHART_HEIGHT, CHART_TOP, CHART_AXIS, type EvolutionModel } from './EvolutionView';
import { computeMonthView, type MonthViewTicket } from './MonthView';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0);
const T = (date: string, amount: number, category = 'Otros'): MonthViewTicket => ({ amount, date: `${date}T00:00:00.000Z`, category, merchant: 'Comercio', rawUserName: 'Ana' });
const key = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
/** Un ticket por mes entre dos meses (incluidos), salvo los indicados; importe = 100 € + índice. */
function monthly(from: [number, number], to: [number, number], skip: string[] = [], amount = (i: number) => 100 + i): MonthViewTicket[] {
  const out: MonthViewTicket[] = [];
  let [y, m] = from; let i = 0;
  while (y < to[0] || (y === to[0] && m <= to[1])) {
    const k = key(y, m);
    if (!skip.includes(k)) out.push(T(`${k}-10`, amount(i)));
    i++; m++; if (m === 13) { m = 1; y++; }
  }
  return out;
}
// Intl separa importe y € con espacio no separable (U+00A0): se normaliza para comparar textos
const nb = (t: string) => t.replace(/ /g, ' ');
const render = (el: React.ReactElement) => nb(renderToStaticMarkup(el));
/** Fila <li> de un mes en el HTML renderizado (no hay <li> anidados en las filas). */
const rowOf = (html: string, month: string) => new RegExp(`<li[^>]*data-month="${month}"[\\s\\S]*?</li>`).exec(html)?.[0] ?? '';
/** Texto visible sin etiquetas HTML. */
const txt = (html: string) => html.replace(/<[^>]+>/g, '');
const yearsHtml = (m: EvolutionModel, y: number) => render(React.createElement(YearlyPanel, { m, selected: y, onSelect: () => {} }));
const HOY = day(2026, 12, 9);

// ---------- 0 meses ----------
{
  const m = computeEvolution([], HOY);
  check('0: sin historial', !m.hasHistory && m.months.length === 0 && m.years.length === 0 && m.average.cents === null);
  const html = render(React.createElement(EvolutionView, { tickets: [], today: HOY }));
  check('0: mensaje vacío', html.includes('Aún no hay tickets para mostrar la evolución'));
  check('0: no muestra 0 €', !html.includes('0,00'));
}

// ---------- 3 meses de historial (sep–nov 2026) ----------
{
  const tk = [T('2026-09-03', 50), T('2026-09-20', 30), T('2026-10-05', 120), T('2026-11-11', 90.5)];
  const m = computeEvolution(tk, HOY);
  check('3: 9 meses antes del historial agrupados', eq(m.beforeHistory && { c: m.beforeHistory.count, f: m.beforeHistory.fromLabel, t: m.beforeHistory.toLabel }, { c: 9, f: 'dic 2025', t: 'ago 2026' }), m.beforeHistory);
  check('3: 3 filas mensuales', eq(m.months.map(r => r.month), ['2026-09', '2026-10', '2026-11']));
  check('3: importes', eq(m.months.map(r => r.cents), [8000, 12000, 9050]));
  check('3: sep es inicio', m.months[0].isHistoryStart && !m.months[1].isHistoryStart);
  check('3: sep sin comparación previa', m.months[0].change?.kind === 'no-valida' && (m.months[0].change as any).reason === 'sin-historial-previo');
  const oct = m.months[1].change;
  check('3: oct sin comparación (sep es el primer mes, posiblemente incompleto)', oct?.kind === 'no-valida' && oct.reason === 'anterior-inicio-historial', oct);
  const nov = m.months[2].change;
  check('3: nov vs oct −29,50 €', nov?.kind === 'valida' && nov.diffCents === -2950, nov);
  check('3: media de 2 meses (sin sep) = 105,25 €', m.average.monthsUsed === 2 && m.average.cents === 10525 && m.average.historyStartExcluded);
  check('3: el primer mes conserva su importe', m.months[0].cents === 8000 && m.months[0].status === 'con-registros');
  check('3: mes actual sin registros', m.current.status === 'sin-registros' && m.current.cents === null && m.current.throughDay === 9 && m.current.daysInMonth === 31);
  check('3: un único año (2026) en curso', m.years.length === 1 && m.years[0].year === 2026 && m.years[0].state === 'en-curso');
  check('3: 2026 total = 290,50 €, 3 meses con registros, 8 antes del historial', m.years[0].totalCents === 29050 && m.years[0].monthsWithRecords === 3 && m.years[0].monthsBeforeHistory === 8 && !m.years[0].currentMonthIncluded);
  check('3: sin año anterior para comparar', m.yearComparisons[2026].kind === 'no-disponible' && (m.yearComparisons[2026] as any).reason === 'sin-ano-anterior');
  const html = render(React.createElement(MonthlyPanel, { m }));
  check('V1a 3: sin línea de meses antes del historial', !html.includes('sin información') && !html.includes('before-history'));
  check('V1a 3: primer mes con su importe, sin marca «1.er mes» ni leyenda', rowOf(html, '2026-09').includes('80,00 €') && !html.includes('1.er mes') && !html.includes('detail-legend'));
  check('V1a 3: oct sin comparación → guion discreto, sin variación inventada', rowOf(html, '2026-10').includes('data-testid="no-change"') && !rowOf(html, '2026-10').includes('month-change') && !html.includes('Sin comparación ·'));
  check('V1a 3: media en una línea con los mismos 2 meses (105,25 €), sin explicaciones', txt(html).includes('Media de meses registrados · 2 meses') && /data-testid="average"[^]*?105,25 €/.test(html) && !html.includes('Calculada con') && !html.includes('No incluye'));
  check('3: render ya no dice «Media mensual»', !html.includes('Media mensual'));
  const curRow = /<li[^>]*data-month="2026-12"[\s\S]*?<\/li>/.exec(html)?.[0] ?? '';
  check('3: render mes actual sin registros (no 0 €)', curRow.includes('Sin registros') && !curRow.includes('€'), curRow.slice(0, 200));
  const yh = yearsHtml(m, 2026);
  check('3: render año sin comparación explicada', yh.includes('No se puede comparar: no hay registros de 2025'));
}

// ---------- Exactamente 12 meses (dic 2025 – nov 2026) ----------
{
  const tk = monthly([2025, 12], [2026, 11]);
  const m = computeEvolution(tk, HOY);
  check('12: sin meses antes del historial', m.beforeHistory === null && m.months.length === 12);
  check('12: todas con importe; ene sin comparación (dic es inicio), el resto válidas', m.months.every(r => r.cents !== null) && (m.months[1].change as any)?.reason === 'anterior-inicio-historial' && m.months.slice(2).every(r => r.change?.kind === 'valida'));
  check('12: media de 11 meses (sin dic 2025) = 106,00 €', m.average.monthsUsed === 11 && m.average.cents === 10600 && m.average.historyStartExcluded);
  check('12: 2025 incompleto (11 meses antes del historial, contiene el inicio)', eq(m.years.map(y => [y.year, y.state]), [[2026, 'en-curso'], [2025, 'incompleto']]) && m.years[1].monthsBeforeHistory === 11 && m.years[1].containsHistoryStart);
  const c = m.yearComparisons[2026];
  check('12: 2026 vs 2025 sin meses comunes', c.kind === 'no-disponible' && c.reason === 'sin-meses-comunes', c);
  check('12: exclusiones explicadas', eq(c.excluded, { notFinished: [12], beforeHistory: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], withoutRecords: [], historyStart: [] }), c.excluded);
  const yh = yearsHtml(m, 2026);
  check('12: render explica falta de meses comunes', yh.includes('no hay ningún mes terminado con registros en los dos años') && yh.includes('ene–nov') && yh.includes('Fuera por no haber terminado aún: dic'));
  check('12: render marca 2025 incompleto', yh.includes('data-year="2025" data-state="incompleto"'));
}

// ---------- Más de 12 meses con huecos (mar 2024 – dic 2026) ----------
{
  const skip = ['2025-06', '2026-04'];
  const tk = [...monthly([2024, 3], [2026, 11], skip), T('2026-12-02', 40), T('2026-12-20', 999)];
  const m = computeEvolution(tk, HOY);
  check('>12: 12 filas, sin antes del historial', m.months.length === 12 && m.beforeHistory === null && m.months[0].month === '2025-12');
  const abr = m.months.find(r => r.month === '2026-04')!;
  check('>12: abril sin registros (no 0 €)', abr.status === 'sin-registros' && abr.cents === null && abr.change === null);
  const may = m.months.find(r => r.month === '2026-05')!;
  check('>12: mayo sin comparación (abril sin registros)', may.change?.kind === 'no-valida' && (may.change as any).reason === 'anterior-sin-registros');
  check('>12: media de 11 meses (excluye abril)', m.average.monthsUsed === 11 && m.average.emptyMonthsExcluded === 1 && !m.average.historyStartExcluded);
  const expAvg = m.months.filter(r => r.cents !== null).reduce((s, r) => s + (r.cents as number), 0) / 11;
  check('>12: media correcta', m.average.cents === expAvg);
  // Mes actual parcial
  check('>12: mes actual hasta hoy = 40 € (excluye el día 20)', m.current.cents === 4000 && m.current.afterToday.count === 1 && m.current.afterToday.cents === 99900 && m.futureDatedCount === 1);
  // Años
  check('>12: años 2026, 2025, 2024', eq(m.years.map(y => y.year), [2026, 2025, 2024]));
  const y25 = m.years[1], y24 = m.years[2], y26 = m.years[0];
  check('>12: 2025 incompleto por 1 mes sin registros', y25.state === 'incompleto' && y25.monthsWithoutRecords === 1 && y25.monthsWithRecords === 11 && !y25.containsHistoryStart);
  check('>12: 2024 incompleto (2 antes del historial, contiene inicio)', y24.state === 'incompleto' && y24.monthsBeforeHistory === 2 && y24.containsHistoryStart && y24.monthsWithRecords === 10);
  const sum = (y: number, months: number[]) => tk.filter(t => months.some(mm => t.date.startsWith(key(y, mm)))).reduce((s, t) => s + Math.round(t.amount * 100), 0);
  check('>12: total 2026 = meses terminados + diciembre hasta hoy', y26.totalCents === sum(2026, [1, 2, 3, 5, 6, 7, 8, 9, 10, 11]) + 4000 && y26.currentMonthIncluded);
  check('>12: total 2025 = suma de sus tickets', y25.totalCents === sum(2025, [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]));
  check('>12: detalle 2026 sin meses futuros', y26.months.length === 12 && y26.months[11].month === '2026-12' && y26.months[11].cents === 4000);
  const c26 = m.yearComparisons[2026];
  const same = [1, 2, 3, 5, 7, 8, 9, 10, 11];
  check('>12: 2026 vs 2025 solo meses comunes con registros', c26.kind === 'comparacion' && eq(c26.months, same), c26);
  if (c26.kind === 'comparacion') {
    check('>12: totales 2026 vs 2025', c26.curCents === sum(2026, same) && c26.prevCents === sum(2025, same) && c26.diffCents === c26.curCents - c26.prevCents);
    check('>12: exclusiones 2026 vs 2025', eq(c26.excluded, { notFinished: [12], beforeHistory: [], withoutRecords: [4, 6], historyStart: [] }), c26.excluded);
    check('>12: % calculado', c26.pct !== null && Math.abs(c26.pct - (c26.diffCents / c26.prevCents) * 100) < 1e-9);
  }
  const c25 = m.yearComparisons[2025];
  check('>12: 2025 vs 2024 desde abril (marzo 2024 es el inicio), sin junio', c25.kind === 'comparacion' && eq(c25.months, [4, 5, 7, 8, 9, 10, 11, 12]) && eq(c25.excluded, { notFinished: [], beforeHistory: [1, 2], withoutRecords: [6], historyStart: [3] }), c25);
  check('>12: 2024 sin año anterior', m.yearComparisons[2024].kind === 'no-disponible');
  const html = render(React.createElement(EvolutionView, { tickets: tk, today: HOY }));
  check('>12: render por defecto en meses', html.includes('data-testid="evolution-monthly"') && !html.includes('data-testid="evolution-yearly"'));
  check('>12: render abril «Sin registros»', /data-month="2026-04" data-status="sin-registros"/.test(html));
  check('>12: render nota de fecha posterior', html.includes('1 ticket con fecha posterior a hoy no se incluye en la evolución'));
  check('>12: sin límite → sin referencia ni excesos y sin texto explicativo (V1a)', !html.includes('Límite actual') && !html.includes('data-testid="limit-legend"') && !html.includes('data-over="si"') && !html.includes('Sin límite mensual definido'));
  const yh = yearsHtml(m, 2025);
  check('>12: render detalle 2025 y comparación', yh.includes('data-testid="year-detail" data-year="2025"') && yh.includes('2025 frente a 2024') && yh.includes('abr, may, jul–dic') && yh.includes('Fuera por ser el primer mes con registros, que puede estar incompleto: mar'));
  check('>12: render 2025 marcado como seleccionado', /aria-pressed="true"[^>]*data-year="2025"/.test(yh));
}

// ---------- Cambio de año: hoy 15 ene 2027 ----------
{
  const tk = [...monthly([2026, 1], [2026, 12]), T('2027-01-03', 25)];
  const m = computeEvolution(tk, day(2027, 1, 15));
  check('año nuevo: 12 meses = ene–dic 2026', m.months.length === 12 && m.months[0].month === '2026-01' && m.months[11].month === '2026-12');
  check('año nuevo: 2027 en curso con solo enero hasta hoy', m.years[0].year === 2027 && m.years[0].state === 'en-curso' && m.years[0].totalCents === 2500 && m.years[0].monthsWithRecords === 0 && m.years[0].currentMonthIncluded && m.years[0].months.length === 1);
  check('año nuevo: 2026 incompleto solo por contener el inicio', m.years[1].state === 'incompleto' && m.years[1].containsHistoryStart && m.years[1].monthsWithRecords === 12);
  const c = m.yearComparisons[2027];
  check('año nuevo: 2027 vs 2026 no comparable (ningún mes terminado)', c.kind === 'no-disponible' && c.reason === 'sin-meses-comunes' && c.excluded.notFinished.length === 12);
  check('año nuevo: diciembre vs noviembre válido', m.months[11].change?.kind === 'valida');
  check('año nuevo: febrero sin comparación (enero 2026 es el inicio)', (m.months[1].change as any)?.reason === 'anterior-inicio-historial');
}

// ---------- Febrero bisiesto y referencia no positiva ----------
{
  const tk = [...monthly([2023, 1], [2024, 12]), T('2025-01-10', 10)];
  const m = computeEvolution(tk, day(2025, 3, 1));
  const c = m.yearComparisons[2024];
  check('bisiesto: 2024 vs 2023 con feb–dic (enero 2023 es el inicio) y aviso de febrero', c.kind === 'comparacion' && eq(c.months, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) && c.differentLength && eq(c.excluded.historyStart, [1]), c);
  const c25 = m.yearComparisons[2025];
  check('bisiesto: 2025 vs 2024 solo enero (feb sin registros en 2025)', c25.kind === 'comparacion' && eq(c25.months, [1]) && eq(c25.excluded.withoutRecords, [2]));

  const neg = [T('2026-09-05', 50), T('2026-10-05', 20), T('2026-10-06', -20), T('2026-11-05', 30)];
  const n = computeEvolution(neg, HOY);
  const oct = n.months.find(r => r.month === '2026-10')!;
  const nov = n.months.find(r => r.month === '2026-11')!;
  check('devoluciones: octubre neto 0 € con registros', oct.status === 'con-registros' && oct.cents === 0);
  check('devoluciones: nov vs oct sin % (referencia 0)', nov.change?.kind === 'valida' && nov.change.pct === null && nov.change.diffCents === 3000);
  const html = render(React.createElement(MonthlyPanel, { m: n }));
  check('devoluciones: nov +30,00 € vs oct en euros, sin % ni «sin %» (V1a)', rowOf(html, '2026-11').includes('+30,00 €') && rowOf(html, '2026-11').includes('vs oct') && !html.includes('%'));
}

// ---------- Actualización tras crear, editar y borrar ----------
{
  let tk = [T('2026-09-05', 80), T('2026-10-05', 100), T('2026-11-05', 200)];
  const base = computeEvolution(tk, HOY);
  tk = [...tk, T('2026-11-20', 50)];                                       // crear
  const created = computeEvolution(tk, HOY);
  tk = tk.map(t => (t.date.startsWith('2026-10-05') ? { ...t, amount: 150 } : t)); // editar importe
  const edited = computeEvolution(tk, HOY);
  tk = tk.map(t => (t.amount === 50 ? { ...t, date: '2026-08-15T00:00:00.000Z' } : t)); // editar fecha (cambia de mes)
  const moved = computeEvolution(tk, HOY);
  tk = tk.filter(t => !t.date.startsWith('2026-11'));                              // borrar
  const deleted = computeEvolution(tk, HOY);
  const nov = (m: EvolutionModel) => m.months.find(r => r.month === '2026-11')!;
  check('crear: noviembre 200 → 250 €', nov(base).cents === 20000 && nov(created).cents === 25000);
  check('editar importe: octubre 150 € y cambio nov vs oct = +100 €', edited.months.find(r => r.month === '2026-10')!.cents === 15000 && (nov(edited).change as any).diffCents === 10000);
  check('editar fecha: agosto pasa a ser el inicio', moved.months[0].month === '2026-08' && moved.months[0].isHistoryStart && nov(moved).cents === 20000);
  check('editar fecha: septiembre deja de ser inicio y ya no compara con agosto', !moved.months[1].isHistoryStart && (moved.months[1].change as any)?.reason === 'anterior-inicio-historial' && moved.months[2].change?.kind === 'valida');
  check('borrar: noviembre pasa a «sin registros»', nov(deleted).status === 'sin-registros' && nov(deleted).cents === null && deleted.average.monthsUsed === 2 && deleted.average.emptyMonthsExcluded === 1);
}

// ---------- Escenarios de la auditoría de Codex ----------
{
  // C1: primer ticket el 30/11/2025 y gasto en noviembre de 2026 (antes: +2.900 %)
  const tk = [T('2025-11-30', 10), T('2025-12-10', 200), T('2026-01-10', 250), T('2026-11-15', 300)];
  const m = computeEvolution(tk, HOY);
  const c = m.yearComparisons[2026];
  check('C1: 2026 vs 2025 no usa nov 2025 (inicio) → sin meses comunes', c.kind === 'no-disponible' && c.reason === 'sin-meses-comunes' && eq(c.excluded.historyStart, [11]), c);
  const dic = m.months.find(r => r.month === '2025-12')!;
  check('C1: dic 2025 sin comparación frente a nov 2025 (antes +1.900 %)', dic.change?.kind === 'no-valida' && dic.change.reason === 'anterior-inicio-historial', dic.change);
  const y25 = m.years.find(y => y.year === 2025)!;
  check('C1: nov 2025 sigue en el histórico con su importe', y25.months.find(r => r.month === '2025-11')!.cents === 1000 && y25.totalCents === 21000);
  check('C1: el ticket original no cambia', tk[0].amount === 10 && tk[0].date === '2025-11-30T00:00:00.000Z');
  const yh = yearsHtml(m, 2026);
  check('C1: render explica la exclusión del primer mes', yh.includes('Fuera por ser el primer mes con registros, que puede estar incompleto: nov') && !yh.includes('2900') && !yh.includes('2.900'));
  // Con más historia, el mismo noviembre se compara normalmente
  const tk2 = [T('2025-10-01', 50), ...tk];
  const c2 = computeEvolution(tk2, HOY).yearComparisons[2026];
  check('C1: si el inicio es otro mes, nov 2025 sí se compara', c2.kind === 'comparacion' && eq(c2.months, [11]) && c2.prevCents === 1000 && eq(c2.excluded.historyStart, [10]));
}
{
  // C1/C4: media con primer mes incompleto y meses sin registros
  const tk = [T('2026-05-31', 5), T('2026-06-10', 100), T('2026-08-10', 200), T('2026-10-10', 300), T('2026-11-10', 400)];
  const m = computeEvolution(tk, HOY);
  check('C4: media = (100+200+300+400)/4 = 250 €, sin mayo ni meses vacíos', m.average.cents === 25000 && m.average.monthsUsed === 4 && m.average.historyStartExcluded && m.average.emptyMonthsExcluded === 2);
  const html = render(React.createElement(MonthlyPanel, { m }));
  check('C4: render media de 4 meses = 250,00 €, sin párrafos (V1a)', txt(html).includes('Media de meses registrados · 4 meses') && /data-testid="average"[^]*?250,00 €/.test(html) && !html.includes('No incluye'));
  check('C4: los meses sin registros siguen sin importe', rowOf(html, '2026-07').includes('Sin registros') && !rowOf(html, '2026-07').includes('€'));
  // Solo el primer mes completo: media sin datos utilizables, explicada
  const solo = computeEvolution([T('2026-11-30', 5)], HOY);
  check('C4: solo el primer mes → media no disponible', solo.average.cents === null && solo.average.monthsUsed === 0 && solo.average.historyStartExcluded);
  const sh = render(React.createElement(MonthlyPanel, { m: solo }));
  check('C4: render media no disponible → «—», nunca 0 € (V1a)', txt(sh).includes('Media de meses registrados · 0 meses') && /data-testid="average"[^]*?>—</.test(sh) && !/data-testid="average"[^]*?0,00 €[^]*?data-testid="current-month"/.test(sh));
}
{
  // C3: único ticket futuro (01/01/2027 con hoy 09/12/2026)
  const tk = [T('2027-01-01', 50)];
  const m = computeEvolution(tk, HOY);
  check('C3: sin historial hasta hoy y marcado como solo futuro', !m.hasHistory && m.onlyFutureTickets && m.years.length === 0 && m.futureDatedCount === 1);
  const html = render(React.createElement(EvolutionView, { tickets: tk, today: HOY }));
  check('C3: render estado vacío explicativo', html.includes('Solo hay tickets con fecha posterior a hoy') && !html.includes('evolution-monthly') && !html.includes('evolution-yearly'));
  // Ticket futuro dentro del año en curso (hoy 9 mar 2026, ticket 1 may 2026)
  const m2 = computeEvolution([T('2026-05-01', 50)], day(2026, 3, 9));
  check('C3: futuro dentro del año en curso → mismo estado vacío', !m2.hasHistory && m2.onlyFutureTickets);
  // Mezcla de pasado y futuro: hay historial
  const m3 = computeEvolution([T('2026-11-05', 20), T('2027-01-01', 50)], HOY);
  check('C3: pasado + futuro → historial normal', m3.hasHistory && !m3.onlyFutureTickets && m3.years.length === 1 && m3.futureDatedCount === 1);
}

// ---------- R2: límite mensual sobre barras verticales ----------
{
  const LIM = 600;
  const tk = [T('2026-08-10', 100), T('2026-09-10', 420), T('2026-10-10', 710), T('2026-11-10', 530)];
  const m = computeEvolution(tk, HOY, LIM);
  const row = (k: string) => m.months.find(r => r.month === k)!;
  check('R2.1: límite 600 € en céntimos', m.limitCents === 60000);
  check('R2.1: 420 € no supera, 710 € supera en 110 €, 530 € no supera', row('2026-09').overLimitCents === null && row('2026-10').overLimitCents === 11000 && row('2026-11').overLimitCents === null);
  const pts = chartPoints([...m.months, m.current], m.current.month);
  check('R2.1: puntos = ago–nov + diciembre actual (sin meses antes del historial)', eq(pts.map(p => p.month), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']) && pts[4].current && pts[4].euros === null);
  check('R2.1: solo octubre en rojo', eq(pts.map(p => p.over), [false, false, true, false, false]));
  const dom = chartDomain(pts, m.limitCents);
  check('R2.2: escala común (0 … 710 × 1,15) y la línea a 600 cae dentro, por debajo de 710', dom[0] === 0 && Math.abs(dom[1] - 816.5) < 1e-9 && 600 < 710 && 600 / dom[1] > 0.7 && 600 / dom[1] < 0.75);
  const html = render(React.createElement(MonthlyPanel, { m }));
  check('V1a R2.1: referencia única «Límite actual: 600 €»', (html.match(/Límite actual: 600 €/g) || []).length === 1 && !html.includes('Límite mensual actual'));
  check('V1a R2.1: sin párrafo permanente sobre el historial de límites', !html.includes('No existe un historial de límites') && !html.includes('El límite mostrado es el actual'));
  check('R2.1: indicación textual del exceso', html.includes('+110,00 € sobre límite') && /data-month="2026-10" data-status="con-registros" data-over="si"/.test(html));
  check('R2.1: se conservan importes, variaciones y el guion sin comparación', html.includes('710,00 €') && html.includes('vs sep') && rowOf(html, '2026-09').includes('data-testid="no-change"'));
  // Cambio de límite
  const m800 = computeEvolution(tk, HOY, 800);
  check('R2.8: con límite 800 € octubre ya no supera', m800.limitCents === 80000 && m800.months.every(r => r.overLimitCents === null));
  const m400 = computeEvolution(tk, HOY, 400);
  check('R2.8: con límite 400 € superan sep, oct y nov', eq(m400.months.map(r => r.overLimitCents), [null, 2000, 31000, 13000]));
}
{
  // Igual al límite y un céntimo por encima
  const tk = [T('2026-09-10', 300), T('2026-10-10', 600), T('2026-11-10', 600.01)];
  const m = computeEvolution(tk, HOY, 600);
  check('R2.3: exactamente 600,00 € no supera', m.months[1].overLimitCents === null);
  check('R2.4: 600,01 € supera en 1 céntimo', m.months[2].overLimitCents === 1);
  check('R2.4: render «+0,01 € sobre límite»', render(React.createElement(MonthlyPanel, { m })).includes('+0,01 € sobre límite'));
  check('R2.3: comparación en céntimos sin errores de coma flotante', overLimit(60000, limitToCents(600)) === null && overLimit(60001, limitToCents(600.00)) === 1 && limitToCents(0.1 + 0.2) === 30);
}
{
  // Sin registros y saldo neto cero
  const tk = [T('2026-08-10', 100), T('2026-10-05', 50), T('2026-10-06', -50), T('2026-11-10', 700)];
  const m = computeEvolution(tk, HOY, 600);
  const pts = chartPoints([...m.months, m.current], m.current.month);
  const sep = pts.find(p => p.month === '2026-09')!, oct = pts.find(p => p.month === '2026-10')!;
  check('R2.5: septiembre sin registros → sin barra (null), no 0 €, no supera', sep.euros === null && !sep.over);
  check('R2.5: octubre neto 0 € → barra de 0 €, no supera', oct.euros === 0 && !oct.over);
  check('R2.5: noviembre 700 € supera', pts.find(p => p.month === '2026-11')!.over);
}
{
  // Mes actual con tickets posteriores a hoy
  const m = computeEvolution([T('2026-11-10', 100), T('2026-12-04', 590), T('2026-12-20', 50)], HOY, 600);
  check('R2.6: mes actual cuenta hasta hoy (590 €) y no supera aunque lo registrado sea 640 €', m.current.cents === 59000 && m.current.overLimitCents === null && m.current.afterToday.cents === 5000);
  const m2 = computeEvolution([T('2026-11-10', 100), T('2026-12-04', 650), T('2026-12-20', 50)], HOY, 600);
  check('R2.6: mes actual que ya supera hasta hoy', m2.current.overLimitCents === 5000);
  const html = render(React.createElement(MonthlyPanel, { m: m2 }));
  check('V1a R2.6: mes actual «· hasta hoy» y «+50,00 € sobre límite» sin repetirlo', rowOf(html, '2026-12').includes(' · hasta hoy') && rowOf(html, '2026-12').includes('+50,00 € sobre límite') && !html.includes('sobre límite hasta hoy'));
  const pts = chartPoints([...m2.months, m2.current], m2.current.month);
  check('R2.6: el mes actual se marca como actual en el gráfico', pts[pts.length - 1].current && pts[pts.length - 1].over && pts[pts.length - 1].euros === 650);
}
{
  // Límites extremos y gastos muy elevados
  const tk = [T('2026-10-10', 420), T('2026-11-10', 9999999.99)];
  const alto = computeEvolution(tk, HOY, 50000000);
  check('R2.7: límite muy alto → nada supera y la escala incluye el límite', alto.months.every(r => r.overLimitCents === null) && Math.abs(chartDomain(chartPoints(alto.months, alto.current.month), alto.limitCents)[1] - 57500000) < 1e-6);
  const bajo = computeEvolution(tk, HOY, 0.01);
  check('R2.7: límite de 1 céntimo → superan todos los meses con gasto', bajo.limitCents === 1 && bajo.months.every(r => r.overLimitCents !== null));
  const enorme = computeEvolution(tk, HOY, 600);
  check('R2.7: gasto enorme supera y la escala lo incluye', enorme.months[1].overLimitCents === 999999999 - 60000 && chartDomain(chartPoints(enorme.months, enorme.current.month), 60000)[1] > 9999999);
  check('R2.7: etiquetas cortas legibles', nb(barLabel(420)) === '420 €' && nb(barLabel(9999999.99)) === '10 M €' && nb(barLabel(12345)) === '12,3 mil €');
  check('R2.4: etiqueta con céntimos cuando el redondeo la confundiría con el límite', nb(barLabel(600.01, 600)) === '600,01 €' && nb(barLabel(599.99, 600)) === '599,99 €' && nb(barLabel(600, 600)) === '600 €' && nb(barLabel(710, 600)) === '710 €');
  check('R2: límites no válidos no dibujan línea', [0, -5, NaN, Infinity, undefined, '600' as any, 0.004].every(v => limitToCents(v) === null) && limitToCents(600) === 60000 && limitToCents(599.99) === 59999);
  const sinLimite = computeEvolution(tk, HOY, 0);
  check('R2: límite 0 → limitCents null y nada en rojo', sinLimite.limitCents === null && sinLimite.months.every(r => r.overLimitCents === null));
  // Devoluciones: escala con negativos
  const dNeg = chartDomain([{ month: 'x', label: 'x', euros: -50, over: false, current: false }], 60000);
  check('R2.7: escala con un mes negativo (margen abajo para su etiqueta)', Math.abs(dNeg[0] - (-128)) < 1e-9 && Math.abs(dNeg[1] - 697.5) < 1e-9, dNeg);
}
{
  // Detalle de un año: conserva la referencia; los totales anuales no se comparan
  const skip = ['2025-06'];
  const tk = monthly([2024, 3], [2026, 11], skip, i => (i % 3 === 0 ? 650 : 400));
  const m = computeEvolution(tk, HOY, 600);
  const y25 = m.years.find(y => y.year === 2025)!;
  check('R2.9: detalle 2025 marca los meses > 600 €', y25.months.filter(r => r.overLimitCents !== null).length === y25.months.filter(r => (r.cents ?? 0) > 60000).length && y25.months.some(r => r.overLimitCents !== null));
  check('R2.9: el detalle del año incluye junio sin registros sin marcarlo', y25.months.find(r => r.month === '2025-06')!.cents === null && y25.months.find(r => r.month === '2025-06')!.overLimitCents === null);
  const yh = yearsHtml(m, 2025);
  check('V1a R2.9: detalle del año con la referencia del límite y el aviso anual', yh.includes('Límite actual: 600 €') && !yh.includes('No existe un historial de límites mensuales') && yh.includes('El total anual no se compara con el límite'));
  check('R2.9: las filas de años no llevan marca de exceso', !/data-testid="year-row"[^>]*data-over/.test(yh) && !/data-testid="year-row"[^]*?sobre límite[^]*?data-testid="year-detail"/.test(yh));
  check('R2.9: vista de 12 meses con 13 puntos (12 + actual)', chartPoints([...m.months, m.current], m.current.month).length === 13);
}

// ---------- Correcciones R2 tras la auditoría de Codex ----------
{
  // C1: meses de 0 €, −600 € y 700 € con límite 600 €
  const pts: any[] = [
    { month: 'a', label: 'a', euros: 0, over: false, current: false },
    { month: 'b', label: 'b', euros: -600, over: false, current: false },
    { month: 'c', label: 'c', euros: 700, over: true, current: false },
  ];
  const [lo, hi] = chartDomain(pts, 60000);
  // Área de barras: alto − margen superior − eje (los valores reales del gráfico). La etiqueta negativa va 12 px bajo la barra.
  const plot = CHART_HEIGHT - CHART_TOP - CHART_AXIS, pxPerEuro = plot / (hi - lo);
  const negBarBottomPx = (hi - (-600)) * pxPerEuro;            // desde el borde superior del área
  check('C1: el mínimo de la escala deja hueco bajo −600 €', lo < -600 && Math.abs(lo - (-600 - 1300 * 0.12)) < 1e-9, [lo, hi]);
  check('C1: la etiqueta de −600 € cabe dentro del área (≥ 14 px bajo la barra)', plot - negBarBottomPx >= 14, plot - negBarBottomPx);
  check('C1: 700 € y el límite siguen dentro con margen arriba', hi > 700 && Math.abs(hi - (700 + 1300 * 0.15)) < 1e-9);
  const m = computeEvolution([T('2026-08-10', 100), T('2026-09-10', 0), T('2026-10-10', -600), T('2026-11-10', 700)], HOY, 600);
  const p = chartPoints(m.months, m.current.month);
  check('C1: 0 € y −600 € no superan; 700 € sí', eq(p.map(x => [x.euros, x.over]), [[100, false], [0, false], [-600, false], [700, true]]));
  check('C1: escala sin datos → [0, 1]', eq(chartDomain([], null), [0, 1]));
}
{
  // C2: ticket válido de 10 € y otro de 0,001 € → excluido y contado (el aviso lo muestra App.tsx en Dashboard y Análisis)
  const m = computeEvolution([T('2026-11-05', 10), T('2026-11-06', 0.001)], HOY, 600);
  check('C2: el ticket de 0,001 € no se suma (noviembre = 10 €)', m.months.find(r => r.month === '2026-11')!.cents === 1000);
}
{
  // C3: límites extremos
  check('C3: 1e308 no es un límite válido (antes Infinity)', limitToCents(1e308) === null);
  check('C3: límites gigantes sin céntimos exactos tampoco', limitToCents(1e14) === null && limitToCents(Number.MAX_VALUE) === null);
  check('C3: límites normales y grandes pero exactos siguen funcionando', limitToCents(600) === 60000 && limitToCents(600.49) === 60049 && limitToCents(1e12) === 1e14);
  const m = computeEvolution([T('2026-11-05', 10)], HOY, 1e308);
  const d = chartDomain(chartPoints(m.months, m.current.month), m.limitCents);
  check('C3: con 1e308 no hay línea ni referencia y la escala es finita', m.limitCents === null && d.every(Number.isFinite) && !render(React.createElement(MonthlyPanel, { m })).includes('limit-legend'));
}
{
  // C4: límite 600,49 €
  const lc = limitToCents(600.49)!;
  check('C4: referencia exacta «Límite actual: 600,49 €»', nb(limitLineLabel(lc)) === 'Límite actual: 600,49 €');
  check('C4: límites enteros siguen breves', nb(limitLineLabel(60000)) === 'Límite actual: 600 €' && nb(limitLineLabel(1234500)) === 'Límite actual: 12.345 €');
  const m = computeEvolution([T('2026-09-10', 599.99), T('2026-10-10', 600), T('2026-11-10', 600.01)], HOY, 600.49);
  check('C4: con 600,49 € ninguno de 599,99/600/600,01 supera', m.months.every(r => r.overLimitCents === null));
  check('C4: referencia principal exacta', render(React.createElement(MonthlyPanel, { m })).includes('Límite actual: 600,49 €'));
  check('C4: etiquetas de barra exactas junto a 600,49 €', nb(barLabel(600, 600.49)) === '600,00 €' && nb(barLabel(600.49, 600.49)) === '600,49 €' && nb(barLabel(599.99, 600.49)) === '599,99 €');
  // 599,99 / 600 / 600,01 con límite 600
  const m600 = computeEvolution([T('2026-09-10', 599.99), T('2026-10-10', 600), T('2026-11-10', 600.01)], HOY, 600);
  check('C4: con 600 € solo 600,01 € supera (1 céntimo)', eq(m600.months.map(r => r.overLimitCents), [null, null, 1]));
  check('C4: etiquetas 599,99 / 600 / 600,01 frente a 600', nb(barLabel(599.99, 600)) === '599,99 €' && nb(barLabel(600, 600)) === '600 €' && nb(barLabel(600.01, 600)) === '600,01 €');
}

// ---------- Tickets no válidos y utilidades ----------
{
  const tk = [T('2026-11-05', 10), { ...T('2026-11-06', 5), date: 'mal' }, { ...T('2026-11-06', 0.001) }];
  const m = computeEvolution(tk as MonthViewTicket[], HOY);
  check('no válidos: no cuentan', m.months.find(r => r.month === '2026-11')!.cents === 1000);
  check('monthsText', monthsText([1, 2, 3, 5, 7, 8]) === 'ene–mar, may, jul, ago' && monthsText([12]) === 'dic' && monthsText([]) === '');
}

// ---------- F1 sin cambios de comportamiento ----------
{
  const tk = [T('2026-11-05', 100, 'Comida'), T('2026-12-03', 40, 'Comida'), T('2026-12-08', 10, 'Ocio'), T('2026-12-20', 5, 'Ocio')];
  const v = computeMonthView(tk, 500, HOY);
  check('F1: presupuesto incluye fecha posterior', v.budget.spentCents === 5500 && v.budget.remainingCents === 44500 && v.budget.afterToday.count === 1);
  check('F1: comparación 1–9 dic vs nov', v.comparison.kind === 'comparacion' && v.comparison.currentCents === 5000 && v.comparison.previousCents === 10000 && !v.comparison.previousNoRecords && v.comparison.diffCents === -5000);
}

{
  // Limpieza del detalle: orden, formato compacto y leyenda única
  const LIM = 600;
  const tk = [T('2026-08-10', 100), T('2026-09-10', 420), T('2026-10-10', 710), T('2026-11-10', 530), T('2026-12-04', 650)];
  const m = computeEvolution(tk, HOY, LIM);
  const html = render(React.createElement(MonthlyPanel, { m }));
  const order = [...html.matchAll(/data-testid="month-row" data-month="([\d-]+)"/g)].map(x => x[1]);
  check('D1: detalle de meses completos de más reciente a más antiguo; el mes actual va aparte, al final', eq(order, ['2026-11', '2026-10', '2026-09', '2026-08', '2026-12']), order);
  check('D1: el gráfico sigue en orden cronológico', eq(chartPoints([...m.months, m.current], m.current.month).map(p => p.month), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']));
  check('D2: exceso breve y exacto en céntimos', html.includes('+110,00 € sobre límite<') && (html.match(/data-testid="over-limit"/g) || []).length === 2 && rowOf(html, '2026-12').includes('+50,00 € sobre límite<'));
  check('D2: sin exceso no hay indicación (nov 530 €, sep 420 €)', /data-month="2026-11" data-status="con-registros" data-over="no"(?:(?!data-month=)[^])*$|data-month="2026-11" data-status="con-registros" data-over="no"(?:(?!data-month=|over-limit)[^])*data-month=/.test(html) && /data-month="2026-09" data-status="con-registros" data-over="no"(?:(?!data-month=|over-limit)[^])*data-month=/.test(html));
  check('V1a D3: variaciones en euros con signo menos tipográfico, sin %', rowOf(html, '2026-11').includes('−180,00 €') && rowOf(html, '2026-11').includes('vs oct') && rowOf(html, '2026-10').includes('+290,00 €') && rowOf(html, '2026-10').includes('vs sep') && !html.includes('%'));
  check('D3: colores de la variación (bajada verde, subida roja)', html.includes('text-[#156D52]">−180,00 €') && html.includes('text-[#B83B46]">+290,00 €'));
  const list = html.slice(html.indexOf('data-testid="month-list"'), html.indexOf('data-testid="average"'));
  check('D3: desaparecen las frases largas por mes (listado)', list.length > 0 && !list.includes('Supera el límite mensual actual en') && !/frente a [a-z]{3}\b/.test(list) && !list.includes('es el primer mes con registros y puede estar incompleto'));
  check('V1a D4: sin leyenda de colores ni explicaciones', !html.includes('detail-legend') && !['gasto superior al límite mensual actual', 'baja el gasto', '>Sin comparación', 'Sin comparación ·', '1.er mes', 'sin %', 'Sin registros»'].some(t => html.includes(t)));
  check('V1a D4: sin advertencia permanente del límite', !html.includes('El límite mostrado es el actual'));
  check('D5: el primer mes conserva su importe y no sirve de referencia', rowOf(html, '2026-08').includes('100,00 €') && !rowOf(html, '2026-08').includes('month-change') && rowOf(html, '2026-09').includes('data-testid="no-change"'));
  // Mes sin registros
  const e = render(React.createElement(MonthlyPanel, { m: computeEvolution([T('2026-08-10', 100), T('2026-09-10', 200), T('2026-11-10', 300)], HOY, LIM) }));
  check('D5: mes sin registros: «Sin registros», sin importe ni variación; el siguiente, guion', rowOf(e, '2026-10').includes('data-status="sin-registros"') && rowOf(e, '2026-10').includes('Sin registros') && !rowOf(e, '2026-10').includes('€') && rowOf(e, '2026-11').includes('data-testid="no-change"') && !rowOf(e, '2026-11').includes('month-change'));
  check('D4: la leyenda solo lleva lo que aparece (sin exceso → sin línea de rojo)', !e.includes('gasto superior al límite mensual actual'));
  // Vista Años
  const yh = render(React.createElement(YearlyPanel, { m, selected: 2026, onSelect: () => {} }));
  const yOrder = [...yh.matchAll(/data-testid="month-row" data-month="([\d-]+)"/g)].map(x => x[1]);
  check('D6: Años: meses del año de más reciente a más antiguo', eq(yOrder, ['2026-12', '2026-11', '2026-10', '2026-09', '2026-08']), yOrder);
  check('V1a D6: Años: exceso breve, sin leyenda y referencia única del límite', yh.includes('+110,00 € sobre límite') && rowOf(yh, '2026-12').includes('+50,00 € sobre límite') && rowOf(yh, '2026-12').includes(' · hasta hoy') && !yh.includes('detail-legend') && (yh.match(/Límite actual: 600 €/g) || []).length === 1);
}

{
  // V1a: limpieza visual de General. Solo cambia la presentación: los datos son los mismos que antes.
  const skip = ['2026-04'];
  const tk = [...monthly([2025, 9], [2026, 11], skip, i => (i % 4 === 0 ? 720 : 450)), T('2026-12-03', 610), T('2026-12-20', 80)];
  const m = computeEvolution(tk, HOY, 600);
  const html = render(React.createElement(EvolutionView, { tickets: tk, monthlyLimit: 600, today: HOY }));
  const gone = ['Últimos 12 meses completos', 'Desliza el gráfico', 'Mes completo<', 'Supera el límite<', 'Detalle de meses completos', 'En curso: del',
    'No se suman', 'Calculada con', 'No incluye', 'No existe un historial', 'Sin límite mensual definido', 'detail-legend', 'sin información', '1.er mes', 'sin %', 'sobre límite hasta hoy'];
  check('V1a: desaparecen todos los textos explicativos', gone.every(t => !html.includes(t)), gone.filter(t => html.includes(t)));
  check('V1a: una sola referencia del límite', (html.match(/Límite actual: 600 €/g) || []).length === 1);
  check('V1a: el aviso de tickets con fecha posterior se mantiene (una sola vez)', (html.match(/con fecha posterior a hoy/g) || []).length === 1 && html.includes('1 ticket con fecha posterior a hoy no se incluye'));
  check('V1a: abril sin registros sigue sin importe (no 0 €)', rowOf(html, '2026-04').includes('Sin registros') && !rowOf(html, '2026-04').includes('€'));
  check('V1a: mayo tras un mes sin registros → guion, sin variación', rowOf(html, '2026-05').includes('data-testid="no-change"') && !rowOf(html, '2026-05').includes('month-change'));
  check('V1a: el mes actual cuenta hasta hoy (610 €) y marca el exceso de 10 €', m.current.cents === 61000 && rowOf(html, '2026-12').includes('610,00 €') && rowOf(html, '2026-12').includes('+10,00 € sobre límite'));
  check('V1a: etiquetas de meses completas («Noviembre 2026» con capitalize)', rowOf(html, '2026-11').includes('noviembre 2026') && rowOf(html, '2026-11').includes('capitalize'));
  const valid = m.months.filter(r => r.change?.kind === 'valida').length;
  check('V1a: cada variación válida del modelo aparece en el detalle', (html.match(/data-testid="month-change"/g) || []).length === valid && valid > 0);
  check('V1a: media con los mismos meses que el modelo', txt(html).includes(`Media de meses registrados · ${m.average.monthsUsed} meses`));
}

{
  // V1b.2: la muestra de la referencia usa el mismo rojo profundo que la línea del límite (solo presentación)
  const m = computeEvolution([T('2026-10-10', 710), T('2026-11-10', 530)], HOY, 600);
  const html = render(React.createElement(MonthlyPanel, { m }));
  check('V1b.2: muestra del límite en #952631, discontinua', /border-dashed" style="border-color:#952631"/.test(html), html.match(/border-dashed[^>]*>/)?.[0]);
  check('V1b.2: el exceso sigue calculándose igual (710 € → +110 €)', m.months.find(r => r.month === '2026-10')!.overLimitCents === 11000 && m.months.find(r => r.month === '2026-11')!.overLimitCents === null);
}

{
  // V1b.2.3: rojo #B83B46 y verde #156D52 en los indicadores; el neutro sigue neutro (solo presentación)
  const m = computeEvolution([T('2026-07-10', 300), T('2026-08-10', 500), T('2026-09-10', 500), T('2026-10-10', 710), T('2026-11-10', 530)], HOY, 600);
  const html = render(React.createElement(MonthlyPanel, { m }));
  check('V1b.2.3: variación nula en neutro (sep = ago, 0,00 €)', rowOf(html, '2026-09').includes('text-slate-500">0,00 €</span> <span class="text-muted">vs ago'), rowOf(html, '2026-09'));
  check('V1b.2.3: importe del mes con exceso en rojo nuevo', rowOf(html, '2026-10').includes('text-[#B83B46]">710,00 €'));
  check('V1b.2.3: «sobre límite» en rojo nuevo', /text-\[#B83B46\] font-bold whitespace-nowrap" data-testid="over-limit">\+110,00 € sobre límite/.test(html));
  check('V1b.2.3: mes sin exceso, importe neutro', rowOf(html, '2026-11').includes('text-slate-800">530,00 €'));
  check('V1b.2.3: sin clases roja y verde anteriores', !/text-(red|emerald)-600/.test(html));
  const yearCmp = (mar2025: number) => {
    const y = yearsHtml(computeEvolution([T('2025-02-10', 100), T('2025-03-10', mar2025), T('2025-04-10', 300), T('2026-03-10', 500), T('2026-04-10', 300)], HOY, 600), 2026);
    return y.slice(y.indexOf('data-testid="year-comparison"'));
  };
  const up = yearCmp(400), down = yearCmp(600), same = yearCmp(500);
  check('V1b.2.3: subida anual en rojo nuevo (+100,00 €, +14,3 %)', up.includes('font-bold text-[#B83B46]">+100,00 € (+14,3 %)'), txt(up).slice(0, 300));
  check('V1b.2.3: bajada anual en verde nuevo (-100,00 €, -11,1 %)', down.includes('font-bold text-[#156D52]">-100,00 € (-11,1 %)'), txt(down).slice(0, 300));
  check('V1b.2.3: sin diferencia anual, neutro', same.includes('font-bold text-slate-500">0,00 €'), txt(same).slice(0, 300));
  check('V1b.2.3: Años sin clases roja y verde anteriores', ![up, down, same].some(h => /text-(red|emerald)-600/.test(h)));

  // V1b.3.1: textos secundarios en text-muted (#5E6472); los indicadores conservan sus colores
  check('V1b.3.1: «vs mes» y guion sin comparación en text-muted', rowOf(html, '2026-10').includes('<span class="text-muted">vs sep') && rowOf(html, '2026-07').includes('class="text-muted" data-testid="no-change"'));
  check('V1b.3.1: sin text-slate-300/400 en Meses ni Años', !/text-slate-[34]00/.test(html) && ![up, down, same].some(h => /text-slate-[34]00/.test(h)) && !/text-slate-[34]00/.test(yearsHtml(m, 2026)));
  check('V1b.3.1: encabezado anual y exclusiones en text-muted', up.includes('text-xs font-bold text-muted uppercase">2026 frente a 2025') && up.includes('text-xs text-muted space-y-0.5'));
  check('V1b.3.1: indicadores intactos (rojo, verde, neutro)', up.includes('text-[#B83B46]">+100,00 €') && down.includes('text-[#156D52]">-100,00 €') && same.includes('text-slate-500">0,00 €'));
}

console.log(`Zona ${Intl.DateTimeFormat().resolvedOptions().timeZone} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
