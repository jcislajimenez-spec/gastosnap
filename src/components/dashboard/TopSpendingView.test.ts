// Pruebas de «Mayores gastos» (F4): rankings de tickets y establecimientos, períodos y marcado renderizado en servidor.
// Solo datos FICTICIOS y fechas controladas: "hoy" se fija en cada prueba; no se usa la red ni Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx src/components/dashboard/TopSpendingView.test.ts                  → zona horaria del sistema
//   npx tsx src/components/dashboard/TopSpendingView.test.ts Pacific/Auckland → otra zona horaria
//   VERBOSE=1 npx tsx src/components/dashboard/TopSpendingView.test.ts        → lista también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. La aplicación no importa este archivo.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TopSpendingView, { computeTopSpending, periodModel, periodLabel, topTickets, TopPanel, DEFAULT_PERIOD, type TopSpendingModel, type TopPeriod } from './TopSpendingView';
import { AmountOverflowError, normalizeTickets, type NormalizedTicket } from '../../lib/analytics';
import type { MonthViewTicket } from './MonthView';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HOY = new Date(2026, 11, 10, 12, 0, 0);
const T = (date: string, amount: number, merchant: string, category = 'Compras'): MonthViewTicket => ({ amount, date: `${date}T00:00:00.000Z`, category, merchant, rawUserName: 'Ana' });
const nb = (t: string) => t.replace(/ /g, ' ');
const render = (el: React.ReactElement) => nb(renderToStaticMarkup(el));
const panel = (m: TopSpendingModel, period: TopPeriod) => render(React.createElement(TopPanel, { m, period, onPeriod: () => {} }));
const view = (tk: MonthViewTicket[]) => render(React.createElement(TopSpendingView, { tickets: tk, today: HOY }));
const tCents = (m: TopSpendingModel, p: TopPeriod) => m[p].tickets.map(t => t.cents);
const mer = (m: TopSpendingModel, p: TopPeriod) => m[p].merchants.map(x => [x.label, x.cents, x.count]);
const liCount = (html: string, id: string) => (new RegExp(`data-testid="${id}"[^]*?</ol>`).exec(html)?.[0].match(/<li /g) ?? []).length;

// ---------- 1. Top 5 tickets ----------
{
  const tk = [
    T('2026-01-10', 120, 'A'), T('2026-02-10', 900.5, 'B'), T('2026-03-10', 45.99, 'C'), T('2026-04-10', 300, 'D'),
    T('2026-05-10', 1500, 'E'), T('2026-06-10', 0.01, 'F'), T('2026-07-10', 650, 'G'), T('2026-08-10', 75, 'H'),
  ];
  const m = computeTopSpending(tk, HOY);
  check('1: máximo 5, de mayor a menor importe', eq(tCents(m, 'doce'), [150000, 90050, 65000, 30000, 12000]));
  check('1: cada ticket con establecimiento, fecha y categoría', eq(m.doce.tickets[0], { cents: 150000, merchant: 'E', date: '2026-05-10', day: 10, month: '2026-05', category: 'Compras' }));
  const h = panel(m, 'doce');
  check('1: render → lista numerada de 5 filas con importe exacto', liCount(h, 'top-tickets') === 5 && h.includes('1500,00 €') && h.includes('900,50 €') && !h.includes('45,99 €'));
  check('1: fecha legible y categoría en la fila', h.includes('10 may 2026 · Compras'));
  check('1: período predeterminado «12 meses»', DEFAULT_PERIOD === 'doce' && view(tk).includes('data-period="doce"') && view(tk).includes('aria-pressed="true" data-testid="top-period-doce"'));
}

// ---------- 2/3. Establecimientos: neto acumulado y devoluciones ----------
{
  const tk = [
    T('2026-03-01', 100, 'Mercadona'), T('2026-04-01', 50, 'MERCADONA '), T('2026-05-01', 25.5, ' Mercadona'),  // misma clave F0; etiqueta = forma más frecuente
    T('2026-03-02', 400, 'Ikea'), T('2026-04-02', -150, 'Ikea'),                                                  // devolución resta
    T('2026-03-03', 80, 'Zara'), T('2026-04-03', -80, 'Zara'),                                                    // neto 0 → fuera
    T('2026-03-04', -30, 'Decathlon'),                                                                            // solo devolución → fuera
    T('2026-03-05', 60, 'Farmacia'), T('2026-03-06', 60, 'Bar Pepe'), T('2026-03-07', 10, 'Kiosco'), T('2026-03-08', 5, 'Panadería'),
  ];
  const m = computeTopSpending(tk, HOY);
  check('2: neto acumulado por establecimiento (Ikea 400 − 150)', mer(m, 'doce')[0][0] === 'Ikea' && mer(m, 'doce')[0][1] === 25000 && mer(m, 'doce')[0][2] === 2);
  check('2: normalización F0 (mayúsculas y espacios) → un solo «Mercadona» con 3 tickets', eq(mer(m, 'doce')[1], ['Mercadona', 17550, 3]));
  check('3: neto 0 y neto negativo no aparecen', !m.doce.merchants.some(x => ['zara', 'decathlon'].includes(x.key)));
  check('3: máximo 5 y empate 60/60 por nombre (Bar Pepe antes que Farmacia)', eq(mer(m, 'doce').map(x => x[0]), ['Ikea', 'Mercadona', 'Bar Pepe', 'Farmacia', 'Kiosco']));
  check('3: las devoluciones no aparecen como grandes compras', m.doce.tickets.every(t => t.cents > 0) && tCents(m, 'doce')[0] === 40000);
  const h = panel(m, 'doce');
  check('2: render → nombre, importe y nº de tickets', liCount(h, 'top-merchants') === 5 && h.includes('Mercadona</p><p class="text-[11px] text-muted">3 tickets') && h.includes('250,00 €'));
}

// ---------- 4. Tickets sin establecimiento ----------
{
  const tk = [T('2026-05-01', 500, ''), T('2026-05-02', 200, '   '), T('2026-05-03', 300, 'Ikea'), T('2026-05-04', -50, '')];
  const m = computeTopSpending(tk, HOY);
  check('4: siguen en el ranking de tickets (sin nombre inventado)', m.doce.tickets[0].merchant === null && m.doce.tickets[0].cents === 50000 && m.doce.tickets.filter(t => t.merchant === null).length === 2);
  check('4: no forman un establecimiento ficticio', eq(m.doce.merchants.map(x => x.key), ['ikea']));
  check('4: importe neto sin establecimiento indicado aparte (650 € · 3 tickets)', eq(m.doce.noMerchant, { cents: 65000, count: 3 }));
  const h = panel(m, 'doce');
  check('4: render → «Sin establecimiento» en la fila y nota discreta', h.includes('Sin establecimiento</p>') && h.includes('650,00 € sin establecimiento (3 tickets)') && !h.includes('(sin comercio)'));
  const neg = computeTopSpending([T('2026-05-01', -20, ''), T('2026-05-02', 10, 'Ikea')], HOY);
  check('4: sin establecimiento con neto ≤ 0 → sin nota', neg.doce.noMerchant === null && !panel(neg, 'doce').includes('top-no-merchant'));
}

// ---------- 5. Empates y menos de cinco ----------
{
  const tk = [T('2026-05-01', 100, 'Beta'), T('2026-06-01', 100, 'Alfa'), T('2026-06-01', 100, 'Gamma'), T('2026-06-01', 100, ''), T('2026-04-01', 200, 'Delta')];
  const m = computeTopSpending(tk, HOY);
  check('5: empate → más reciente primero; misma fecha → establecimiento alfabético; sin nombre al final', eq(m.doce.tickets.map(t => t.merchant), ['Delta', 'Alfa', 'Gamma', null, 'Beta']));
  const n = normalizeTickets([T('2026-06-01', 100, 'Alfa'), T('2026-06-01', 100, 'alfa')].map(t => ({ ...t, userName: null }))).tickets as NormalizedTicket[];
  const a = topTickets(n), b = topTickets(n);
  check('5: orden estable (resultado idéntico en cada cálculo)', eq(a, b) && a.length === 2);
  const pocos = computeTopSpending([T('2026-05-01', 10, 'A'), T('2026-05-02', 20, 'B')], HOY);
  const h = panel(pocos, 'doce');
  check('5: menos de 5 → solo los disponibles, sin filas vacías', pocos.doce.tickets.length === 2 && liCount(h, 'top-tickets') === 2 && liCount(h, 'top-merchants') === 2);
  const merTie = computeTopSpending([T('2026-05-01', 50, 'Zeta'), T('2026-05-02', 25, 'Alfa'), T('2026-05-03', 25, 'Alfa')], HOY);
  check('5: empate de establecimientos → más tickets primero (criterio F0)', eq(mer(merTie, 'doce').map(x => x[0]), ['Alfa', 'Zeta']));
}

// ---------- 6/7. Mes actual, doce meses cerrados, futuros e inválidos ----------
{
  const tk = [
    T('2025-11-30', 9999, 'Fuera'),                   // más de 12 meses completos atrás
    T('2025-12-01', 10, 'Dic25'), T('2026-11-30', 20, 'Nov26'),
    T('2026-12-01', 30, 'Hoy1'), T('2026-12-10', 40, 'Hoy10'),  // mes actual hasta hoy
    T('2026-12-11', 5000, 'Futuro'), T('2027-01-02', 6000, 'Futuro2'),
    { amount: Number.NaN, date: '2026-06-01T00:00:00.000Z', category: 'Compras', merchant: 'Inválido', rawUserName: null },
    { amount: 10.001, date: '2026-06-01T00:00:00.000Z', category: 'Compras', merchant: 'Inválido', rawUserName: null },
    { amount: 50, date: '2026-13-01', category: 'Compras', merchant: 'Inválido', rawUserName: null },
  ];
  const m = computeTopSpending(tk, HOY);
  check('6: 12 meses = dic 2025 … nov 2026 (sin el mes actual)', m.doce.months.length === 12 && m.doce.months[0] === '2025-12' && m.doce.months[11] === '2026-11');
  check('6: 12 meses no incluye noviembre 2025 ni diciembre 2026', eq(m.doce.tickets.map(t => t.merchant), ['Nov26', 'Dic25']));
  check('6: mes actual = días 1…10', m.actual.throughDay === 10 && eq(m.actual.tickets.map(t => t.merchant), ['Hoy10', 'Hoy1']));
  check('7: tickets posteriores a hoy fuera de ambos períodos y contados aparte', !JSON.stringify(m).includes('Futuro') && m.futureCount === 2);
  check('7: tickets inválidos excluidos (F0)', !JSON.stringify(m).includes('Inválido'));
  check('6: etiquetas de período breves', periodLabel(m.doce) === 'dic 2025 – nov 2026' && periodLabel(m.actual) === '1–10 dic 2026');
  const h = view(tk);
  check('7: aviso discreto de tickets posteriores a hoy', h.includes('2 tickets con fecha posterior a hoy no se incluyen.'));
  check('6: render mes actual', panel(m, 'actual').includes('data-period="actual"') && panel(m, 'actual').includes('1–10 dic 2026') && panel(m, 'actual').includes('40,00 €'));
}

// ---------- 8. Primer mes histórico y meses sin registros ----------
{
  const tk = [T('2026-08-20', 100, 'Primero'), T('2026-10-05', 50, 'Octubre')];   // septiembre y noviembre sin registros
  const m = computeTopSpending(tk, HOY);
  check('8: historial corto → solo los meses disponibles (ago–nov 2026), sin meses inventados', eq(m.doce.months, ['2026-08', '2026-09', '2026-10', '2026-11']));
  check('8: el primer mes conserva su importe', m.doce.tickets[0].merchant === 'Primero' && m.doce.tickets[0].cents === 10000 && m.doce.includesHistoryStart);
  const h = panel(m, 'doce');
  check('8: etiqueta «4 meses disponibles» y nota breve del 1.er mes', h.includes('ago 2026 – nov 2026 · 4 meses disponibles') && h.includes('incluye el 1.er mes, puede estar incompleto'));
  check('8: mes actual sin tickets → estado vacío sencillo', !m.actual.hasRecords && panel(m, 'actual').includes('Sin gastos registrados este mes hasta hoy.'));
  check('8: la nota del 1.er mes no se repite en «Mes actual»', !panel(m, 'actual').includes('1.er mes'));
  const soloActual = computeTopSpending([T('2026-12-03', 15, 'Hoy')], HOY);
  check('8: sin meses completos → «Aún no hay meses completos registrados.»', soloActual.doce.months.length === 0 && panel(soloActual, 'doce').includes('Aún no hay meses completos registrados.'));
  check('8: sin tickets → estado vacío en ambos períodos', view([]).includes('Aún no hay meses completos registrados.') && panel(computeTopSpending([], HOY), 'actual').includes('Sin gastos registrados este mes hasta hoy.'));
  const devol = computeTopSpending([T('2026-10-05', -50, 'Ikea')], HOY);
  check('8: solo devoluciones → mensajes breves en ambas listas', panel(devol, 'doce').includes('Sin compras en este período.') && panel(devol, 'doce').includes('Sin establecimientos con gasto neto positivo.'));
  check('8: un solo mes completo disponible', periodLabel(computeTopSpending([T('2026-11-05', 5, 'X')], HOY).doce) === 'nov 2026');
}

// ---------- 9. Actualización tras crear, editar y borrar ----------
{
  const base = [T('2026-10-10', 100, 'Ikea'), T('2026-11-10', 50, 'Zara')];
  const alta = computeTopSpending([...base, T('2026-11-15', 400, 'Apple')], HOY);
  check('9: alta → nuevo ticket y establecimiento primeros', alta.doce.tickets[0].merchant === 'Apple' && alta.doce.merchants[0].label === 'Apple');
  const edit = computeTopSpending([T('2026-10-10', 100, 'Ikea'), T('2026-11-10', 150, 'Zara')], HOY);
  check('9: edición → Zara 150 € adelanta a Ikea', eq(mer(edit, 'doce').map(x => x[0]), ['Zara', 'Ikea']));
  const borr = computeTopSpending([T('2026-10-10', 100, 'Ikea')], HOY);
  check('9: borrado → Zara desaparece de ambos rankings', !JSON.stringify(borr).includes('Zara'));
  const src = [T('2026-10-10', 100, 'Ikea')];
  const copy = JSON.stringify(src);
  computeTopSpending(src, HOY);
  check('9: los tickets originales no se modifican', JSON.stringify(src) === copy);
}

// ---------- Sumas protegidas (F0) ----------
{
  const n = (cents: number, merchant: string): NormalizedTicket => ({ cents, month: '2026-10', year: 2026, day: 1, category: 'Compras', person: null, merchantKey: merchant.toLowerCase(), merchantLabel: merchant, source: {} as never } as unknown as NormalizedTicket);
  let thrown: unknown = null;
  try { periodModel([n(Number.MAX_SAFE_INTEGER - 5, 'A'), n(10, 'A')], ['2026-10'], null, null); } catch (e) { thrown = e; }
  check('sumas: fuera del rango exacto → AmountOverflowError (addCents de F0)', thrown instanceof AmountOverflowError);
}

{
  // V1b.3.2: períodos, fechas, posiciones y notas en text-muted (solo presentación)
  const h = view([T('2026-11-10', 120, 'Mercadona'), { ...T('2026-11-12', 80, 'x'), merchant: null }, T('2026-10-10', 60, 'Ikea')]);
  check('V1b.3: posiciones y encabezados en text-muted', h.includes('w-4 shrink-0 text-xs font-bold text-muted tabular-nums">1') && h.includes('text-xs font-bold text-muted uppercase">Tickets') && h.includes('text-xs font-bold text-muted uppercase">Establecimientos'));
  check('V1b.3: «Sin establecimiento» en text-muted cursiva', h.includes('text-muted italic'));
  check('V1b.3: sin text-slate-300/400 en Mayores', !/text-slate-[34]00/.test(h));
}

console.log(`Zona ${Intl.DateTimeFormat().resolvedOptions().timeZone} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
