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
import EvolutionView, { computeEvolution, monthsText, MonthlyPanel, YearlyPanel, type EvolutionModel } from './EvolutionView';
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
const render = (el: React.ReactElement) => renderToStaticMarkup(el);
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
  check('3: render línea de antes del historial', html.includes('dic 2025 – ago 2026: sin información'));
  check('3: render aviso de primer mes', html.includes('Primer mes con registros: puede estar incompleto'));
  check('3: render explica la falta de comparación de oct', html.includes('Sin comparación: sep es el primer mes con registros y puede estar incompleto'));
  check('3: render media con su alcance y exclusión', html.includes('Media del gasto registrado en meses con registros') && html.includes('Calculada con 2 meses completos con registros') && html.includes('No incluye septiembre 2026: es el primer mes'));
  check('3: render ya no dice «Media mensual»', !html.includes('Media mensual'));
  check('3: render mes actual sin registros (no 0 €)', html.includes('Sin registros') && !html.includes('0,00 €'));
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
  check('>12: render sin límite mensual', !/l[íi]mite/i.test(html));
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
  check('devoluciones: render explica falta de %', html.includes('sin %: la referencia no es positiva'));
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
  check('C4: render indica meses sin registros sin estimarlos', html.includes('No incluye 2 meses sin registros: no estima el gasto que no se registró') && html.includes('No incluye mayo 2026'));
  // Solo el primer mes completo: media sin datos utilizables, explicada
  const solo = computeEvolution([T('2026-11-30', 5)], HOY);
  check('C4: solo el primer mes → media no disponible', solo.average.cents === null && solo.average.monthsUsed === 0 && solo.average.historyStartExcluded);
  const sh = render(React.createElement(MonthlyPanel, { m: solo }));
  check('C4: render media no disponible explicada', sh.includes('No hay meses completos con registros que se puedan usar') && sh.includes('No incluye noviembre 2026'));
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

console.log(`Zona ${Intl.DateTimeFormat().resolvedOptions().timeZone} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
