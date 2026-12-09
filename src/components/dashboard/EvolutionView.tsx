// Evolución del gasto (Dashboard Analítico V2, fase F2): últimos 12 meses completos y resumen por años.
// Todos los cálculos salen del motor validado en F0 (src/lib/analytics.ts); aquí solo se decide qué mostrar.
//
// Criterios de presentación:
// - Un mes sin tickets dentro del historial es «sin registros»: se muestra como tal, nunca como 0 €,
//   no entra en la media y no se usa en ninguna comparación.
// - Los meses anteriores al primer ticket no tienen información y se agrupan en una sola línea.
// - El primer mes del historial se marca porque puede estar incompleto. Se muestra, pero no se usa como
//   referencia en comparaciones mensuales ni anuales, ni entra en la media (se explica cuando se excluye).
// - El mes actual va aparte y solo cuenta hasta hoy (los tickets con fecha posterior a hoy no se suman aquí).
// - No se muestra el límite mensual: no hay presupuestos mensuales históricos guardados.
import React, { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AmountOverflowError, addMonths, buildAnalytics, comparePeriods, compareYears, lastTwelveMonths, monthKey,
  monthStatus, monthlyAverage, yearlySummaries,
  type Analytics, type MonthStatus, type MonthSummary, type TicketInput, type YearSummary,
} from '../../lib/analytics';
import { formatEuros, formatEurosSigned, formatPct, type MonthViewTicket } from './MonthView';

// ---------- Modelo de la vista (puro, sin React) ----------

export type MonthChange =
  | { kind: 'valida'; diffCents: number; pct: number | null; prevLabel: string }
  | { kind: 'no-valida'; reason: 'sin-historial-previo' | 'anterior-sin-registros' | 'anterior-inicio-historial' | 'no-comparable'; prevLabel: string };

export interface MonthRow {
  month: string;                 // 'AAAA-MM'
  label: string;                 // «dic 2025»
  status: MonthStatus;
  cents: number | null;          // null salvo 'con-registros' (sin registros ≠ 0 €)
  count: number;
  isHistoryStart: boolean;
  change: MonthChange | null;    // frente al mes anterior; null si no aplica (sin importe o mes en curso)
}

export interface CurrentRow extends MonthRow {
  throughDay: number;            // hoy
  daysInMonth: number;
  afterToday: { cents: number; count: number }; // tickets de este mes con fecha posterior a hoy (no sumados)
}

export interface YearRow {
  year: number;
  isCurrentYear: boolean;
  totalCents: number | null;     // meses terminados (+ mes actual hasta hoy en el año en curso); null = sin registros
  monthsWithRecords: number;     // meses terminados con tickets
  currentMonthIncluded: boolean; // año en curso: el mes actual (hasta hoy) tiene tickets y se suma
  monthsBeforeHistory: number;   // meses terminados anteriores al primer ticket
  monthsWithoutRecords: number;  // meses terminados dentro del historial sin tickets
  containsHistoryStart: boolean;
  state: 'completo' | 'en-curso' | 'incompleto';
  months: MonthRow[];            // meses hasta el actual (sin futuros), del más antiguo al más reciente
}

export type YearComparison =
  | { kind: 'no-disponible'; reason: 'sin-ano-anterior' | 'sin-meses-comunes' | 'no-comparable'; prevYear: number; year: number; excluded: ExcludedMonths }
  | {
      kind: 'comparacion';
      prevYear: number; year: number;
      months: number[];          // meses (1–12) comparados: terminados y con registros en ambos años
      prevCents: number; curCents: number;
      diffCents: number;
      pct: number | null;        // null si la referencia no es positiva
      differentLength: boolean;  // febrero bisiesto frente a no bisiesto
      excluded: ExcludedMonths;
    };

export interface ExcludedMonths {
  notFinished: number[];         // aún no terminados en alguno de los dos años
  beforeHistory: number[];       // anteriores al primer ticket en alguno de los dos años
  withoutRecords: number[];      // sin tickets en alguno de los dos años
  historyStart: number[];        // primer mes con registros (puede estar incompleto) en alguno de los dos años
}

export interface EvolutionModel {
  hasHistory: boolean;           // hay tickets con fecha de hoy o anterior
  onlyFutureTickets: boolean;    // hay tickets, pero todos con fecha posterior a hoy
  firstMonthLabel: string | null;
  beforeHistory: { fromLabel: string; toLabel: string; count: number } | null; // dentro de los 12 meses mostrados
  months: MonthRow[];            // meses completos dentro del historial (máx. 12), del más antiguo al más reciente
  current: CurrentRow;
  // Media del gasto registrado: solo meses completos con registros, sin el primer mes del historial
  average: { cents: number | null; monthsUsed: number; emptyMonthsExcluded: number; historyStartExcluded: boolean };
  maxCents: number;              // escala de las barras (importes positivos)
  years: YearRow[];              // del más reciente al más antiguo
  yearComparisons: Record<number, YearComparison>;
  futureDatedCount: number;      // tickets con fecha posterior a hoy (no entran en la evolución)
}

const monthDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
const shortLabel = (key: string) => format(monthDate(key), 'MMM yyyy', { locale: es });
const longLabel = (key: string) => format(monthDate(key), 'MMMM yyyy', { locale: es });
const monthAbbr = (m: number) => format(new Date(2000, m - 1, 1), 'MMM', { locale: es });

/** «ene–mar, may, jul–sep» */
export function monthsText(months: readonly number[]): string {
  const sorted = [...months].sort((x, y) => x - y);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j === i ? monthAbbr(sorted[i]) : j === i + 1 ? `${monthAbbr(sorted[i])}, ${monthAbbr(sorted[j])}` : `${monthAbbr(sorted[i])}–${monthAbbr(sorted[j])}`);
    i = j;
  }
  return parts.join(', ');
}

/** Mes completo frente al mes anterior (motor F0). Solo es válida si ambos tienen registros. */
function changeVsPrevious(a: Analytics, month: string): MonthChange {
  const prev = addMonths(month, -1);
  const prevLabel = format(monthDate(prev), 'MMM', { locale: es });
  const prevStatus = monthStatus(a, prev);
  if (prevStatus === 'antes-del-historial') return { kind: 'no-valida', reason: 'sin-historial-previo', prevLabel };
  if (prevStatus === 'sin-registros') return { kind: 'no-valida', reason: 'anterior-sin-registros', prevLabel };
  // El primer mes puede estar incompleto (p. ej. un único ticket del día 30): no sirve de referencia
  if (prev === a.firstMonth) return { kind: 'no-valida', reason: 'anterior-inicio-historial', prevLabel };
  const cmp = comparePeriods(a, { months: [prev] }, { months: [month] });
  if (!cmp.comparable) return { kind: 'no-valida', reason: 'no-comparable', prevLabel };
  return {
    kind: 'valida',
    diffCents: cmp.total.diffCents,
    pct: cmp.a.totalCents > 0 ? cmp.total.pct : null,
    prevLabel,
  };
}

function monthRow(a: Analytics, s: MonthSummary, withChange: boolean): MonthRow {
  const hasRecords = s.status === 'con-registros';
  return {
    month: s.month,
    label: shortLabel(s.month),
    status: s.status,
    cents: hasRecords ? s.totalCents : null,
    count: s.count,
    isHistoryStart: s.isHistoryStart,
    change: withChange && hasRecords && s.isComplete ? changeVsPrevious(a, s.month) : null,
  };
}

function currentRow(a: Analytics): CurrentRow {
  const { current } = lastTwelveMonths(a);
  const s = current.toDate; // días 1…hoy
  return {
    ...monthRow(a, s, false),
    throughDay: current.today,
    daysInMonth: current.daysInMonth,
    afterToday: current.afterToday,
  };
}

function yearRow(a: Analytics, y: YearSummary, current: CurrentRow): YearRow {
  const monthsBeforeHistory = y.completeMonths - y.monthsInHistory;
  const monthsWithoutRecords = y.monthsInHistory - y.monthsWithRecords;
  const containsHistoryStart = a.firstMonth !== null && a.firstMonth.startsWith(`${String(y.year).padStart(4, '0')}-`);
  const currentMonthIncluded = y.isCurrentYear && current.status === 'con-registros';
  const agg = y.isCurrentYear ? y.toDate : y.completeMonthsTotal;
  const state: YearRow['state'] = y.isCurrentYear ? 'en-curso'
    : monthsBeforeHistory > 0 || monthsWithoutRecords > 0 || containsHistoryStart ? 'incompleto' : 'completo';
  return {
    year: y.year,
    isCurrentYear: y.isCurrentYear,
    totalCents: agg.count > 0 ? agg.totalCents : null,
    monthsWithRecords: y.monthsWithRecords,
    currentMonthIncluded,
    monthsBeforeHistory,
    monthsWithoutRecords,
    containsHistoryStart,
    state,
    months: y.months
      .filter(m => m.month <= a.currentMonth)
      .map(m => (m.isCurrent ? current : monthRow(a, m, false))),
  };
}

/** Año frente al anterior, solo con meses terminados y con registros en ambos (motor F0). */
function yearComparison(a: Analytics, year: number, firstYear: number): YearComparison {
  const prevYear = year - 1;
  const empty: ExcludedMonths = { notFinished: [], beforeHistory: [], withoutRecords: [], historyStart: [] };
  if (prevYear < firstYear) return { kind: 'no-disponible', reason: 'sin-ano-anterior', prevYear, year, excluded: empty };
  const cy = compareYears(a, prevYear, year);
  const both = (m: number) => monthStatus(a, monthKey(prevYear, m)) === 'con-registros' && monthStatus(a, monthKey(year, m)) === 'con-registros';
  const isStart = (m: number) => monthKey(prevYear, m) === a.firstMonth || monthKey(year, m) === a.firstMonth;
  const candidates = cy.monthsCompared.filter(m => !isStart(m));
  const months = candidates.filter(both);
  const excluded: ExcludedMonths = {
    notFinished: cy.excluded.filter(e => e.reason === 'mes-no-terminado').map(e => e.month),
    beforeHistory: cy.excluded.filter(e => e.reason === 'sin-informacion').map(e => e.month),
    withoutRecords: candidates.filter(m => !both(m)),
    historyStart: cy.monthsCompared.filter(isStart),
  };
  if (months.length === 0) return { kind: 'no-disponible', reason: 'sin-meses-comunes', prevYear, year, excluded };
  const cmp = comparePeriods(a, { months: months.map(m => monthKey(prevYear, m)) }, { months: months.map(m => monthKey(year, m)) });
  if (!cmp.comparable) return { kind: 'no-disponible', reason: 'no-comparable', prevYear, year, excluded };
  return {
    kind: 'comparacion',
    prevYear, year, months,
    prevCents: cmp.a.totalCents,
    curCents: cmp.b.totalCents,
    diffCents: cmp.total.diffCents,
    pct: cmp.a.totalCents > 0 ? cmp.total.pct : null,
    differentLength: cmp.warnings.includes('duracion-distinta'),
    excluded,
  };
}

/** Calcula la evolución. Puede lanzar AmountOverflowError (importes fuera del rango exacto). */
export function computeEvolution(tickets: readonly MonthViewTicket[], today: Date): EvolutionModel {
  const input: TicketInput[] = tickets.map(t => ({ amount: t.amount, date: t.date, category: t.category, merchant: t.merchant, userName: t.rawUserName ?? null }));
  const a = buildAnalytics(input, today);
  const { complete } = lastTwelveMonths(a);

  const pre = complete.filter(m => m.status === 'antes-del-historial');
  const inHistory = complete.filter(m => m.status !== 'antes-del-historial');
  const months = inHistory.map(m => monthRow(a, m, true));
  const current = currentRow(a);

  // Media: solo meses completos CON registros (los meses sin registros no se toman como 0 €) y sin el primer
  // mes del historial, que puede estar incompleto
  const avg = monthlyAverage(complete, { excludeEmpty: true, excludeHistoryStart: true });

  const positives = [...months.map(m => m.cents), current.cents, avg.averageCents].filter((c): c is number => c !== null && c > 0);

  const summaries = yearlySummaries(a);
  const firstYear = summaries.length ? summaries[0].year : 0;
  const years = summaries.map(y => yearRow(a, y, current)).reverse();
  const yearComparisons: Record<number, YearComparison> = {};
  for (const y of summaries) yearComparisons[y.year] = yearComparison(a, y.year, firstYear);

  return {
    hasHistory: a.tickets.length > a.afterTodayCount,
    onlyFutureTickets: a.tickets.length > 0 && a.tickets.length === a.afterTodayCount,
    firstMonthLabel: a.firstMonth ? longLabel(a.firstMonth) : null,
    beforeHistory: pre.length ? { fromLabel: shortLabel(pre[0].month), toLabel: shortLabel(pre[pre.length - 1].month), count: pre.length } : null,
    months,
    current,
    average: {
      cents: avg.averageCents,
      monthsUsed: avg.monthsUsed,
      emptyMonthsExcluded: inHistory.filter(m => m.status === 'sin-registros').length,
      historyStartExcluded: complete.some(m => m.isHistoryStart && m.status === 'con-registros'),
    },
    maxCents: positives.length ? Math.max(...positives) : 0,
    years,
    yearComparisons,
    futureDatedCount: a.afterTodayCount,
  };
}

// ---------- Vista ----------

const changeClass = (diff: number) => (diff > 0 ? 'text-red-600' : diff < 0 ? 'text-emerald-600' : 'text-slate-500');
const ticketsText = (n: number) => (n === 1 ? '1 ticket' : `${n} tickets`);
const monthsCount = (n: number) => (n === 1 ? '1 mes' : `${n} meses`);

function Bar({ cents, max, highlight }: { cents: number; max: number; highlight?: boolean }) {
  const width = max > 0 && cents > 0 ? Math.max(2, Math.min(100, (cents / max) * 100)) : 0;
  return (
    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
      <div className={highlight ? 'h-full rounded-full bg-indigo-500' : 'h-full rounded-full bg-slate-400'} style={{ width: `${width}%` }} />
    </div>
  );
}

function MonthLine({ row, max, current }: { row: MonthRow; max: number; current?: CurrentRow; key?: string }) {
  const ch = row.change;
  return (
    <li className="text-sm" data-testid="month-row" data-month={row.month} data-status={row.status}>
      <div className="flex items-center gap-2">
        <span className="w-16 shrink-0 text-slate-500 capitalize">{row.label}</span>
        <div className="flex-1 min-w-0">
          {row.cents !== null ? (
            <Bar cents={row.cents} max={max} highlight={!!current} />
          ) : (
            <div className="h-2 rounded-full border border-dashed border-slate-300" aria-hidden="true" />
          )}
        </div>
        <span className="w-24 shrink-0 text-right font-bold whitespace-nowrap">
          {row.cents !== null ? formatEuros(row.cents) : <span className="text-slate-400 font-medium text-xs">Sin registros</span>}
        </span>
      </div>
      <div className="pl-[4.5rem] text-xs text-slate-400 space-y-0.5">
        {current && <p>En curso: del 1 al {current.throughDay} de {current.daysInMonth} días.</p>}
        {ch?.kind === 'valida' && (
          <p data-testid="month-change">
            <span className={changeClass(ch.diffCents)}>{formatEurosSigned(ch.diffCents)}{ch.pct !== null && ` (${formatPct(ch.pct)} %)`}</span> frente a {ch.prevLabel}
            {ch.pct === null && ' · sin %: la referencia no es positiva'}
          </p>
        )}
        {ch?.kind === 'no-valida' && ch.reason === 'anterior-sin-registros' && <p>Sin comparación: {ch.prevLabel} no tiene registros.</p>}
        {ch?.kind === 'no-valida' && ch.reason === 'anterior-inicio-historial' && <p data-testid="no-change-history-start">Sin comparación: {ch.prevLabel} es el primer mes con registros y puede estar incompleto.</p>}
        {row.isHistoryStart && <p className="text-amber-700">Primer mes con registros: puede estar incompleto.</p>}
      </div>
    </li>
  );
}

export function MonthlyPanel({ m }: { m: EvolutionModel }) {
  const c = m.current;
  return (
    <div className="space-y-4" data-testid="evolution-monthly">
      <section aria-label="Últimos 12 meses completos" className="space-y-2">
        <h3 className="text-xs font-bold text-slate-400 uppercase">Últimos 12 meses completos</h3>
        {m.beforeHistory && (
          <p className="text-xs text-slate-400" data-testid="before-history">
            {m.beforeHistory.count === 1 ? m.beforeHistory.fromLabel : `${m.beforeHistory.fromLabel} – ${m.beforeHistory.toLabel}`}: sin información (antes del primer ticket, {m.firstMonthLabel}).
          </p>
        )}
        {m.months.length === 0 ? (
          <p className="text-sm text-slate-500">Todavía no hay ningún mes completo con historial.</p>
        ) : (
          <ul className="space-y-3">{m.months.map(r => <MonthLine key={r.month} row={r} max={m.maxCents} />)}</ul>
        )}
      </section>

      <section aria-label="Media del gasto registrado en meses con registros" className="border-t border-slate-100 pt-3 space-y-1" data-testid="average">
        <div className="flex justify-between items-start gap-3 text-sm">
          <span className="text-slate-500">Media del gasto registrado en meses con registros</span>
          <span className="font-bold whitespace-nowrap">{m.average.cents !== null ? formatEuros(m.average.cents) : '—'}</span>
        </div>
        <div className="text-xs text-slate-400 space-y-0.5">
          <p>
            {m.average.monthsUsed === 0
              ? 'No hay meses completos con registros que se puedan usar.'
              : `Calculada con ${monthsCount(m.average.monthsUsed)} completo${m.average.monthsUsed === 1 ? '' : 's'} con registros.`}
          </p>
          {m.average.historyStartExcluded && <p>No incluye {m.firstMonthLabel}: es el primer mes con registros y puede estar incompleto.</p>}
          {m.average.emptyMonthsExcluded > 0 && <p>No incluye {monthsCount(m.average.emptyMonthsExcluded)} sin registros: no estima el gasto que no se registró.</p>}
        </div>
      </section>

      <section aria-label="Mes actual" className="border-t border-slate-100 pt-3 space-y-2" data-testid="current-month">
        <h3 className="text-xs font-bold text-slate-400 uppercase">Mes actual</h3>
        {c.status === 'antes-del-historial' ? (
          <p className="text-sm text-slate-500">Sin registros hasta hoy.</p>
        ) : (
          <ul><MonthLine row={c} max={m.maxCents} current={c} /></ul>
        )}
        {c.afterToday.count > 0 && (
          <p className="text-xs text-slate-400">No se suman {formatEuros(c.afterToday.cents)} de {ticketsText(c.afterToday.count)} con fecha posterior a hoy.</p>
        )}
      </section>
    </div>
  );
}

function YearComparisonBlock({ cmp }: { cmp: YearComparison }) {
  const ex = cmp.excluded;
  const exclusions = (
    <>
      {ex.notFinished.length > 0 && <p>Fuera por no haber terminado aún: {monthsText(ex.notFinished)}.</p>}
      {ex.beforeHistory.length > 0 && <p>Fuera por ser anteriores al primer ticket: {monthsText(ex.beforeHistory)}.</p>}
      {ex.withoutRecords.length > 0 && <p>Fuera por no tener registros en alguno de los dos años: {monthsText(ex.withoutRecords)}.</p>}
      {ex.historyStart.length > 0 && <p data-testid="excluded-history-start">Fuera por ser el primer mes con registros, que puede estar incompleto: {monthsText(ex.historyStart)}.</p>}
    </>
  );
  return (
    <section aria-label="Comparación con el año anterior" className="border-t border-slate-100 pt-3 space-y-1" data-testid="year-comparison" data-kind={cmp.kind}>
      <h3 className="text-xs font-bold text-slate-400 uppercase">{cmp.year} frente a {cmp.prevYear}</h3>
      {cmp.kind === 'no-disponible' ? (
        <div className="text-xs text-slate-400 space-y-0.5">
          <p className="text-sm text-slate-500">
            {cmp.reason === 'sin-ano-anterior'
              ? `No se puede comparar: no hay registros de ${cmp.prevYear}.`
              : cmp.reason === 'sin-meses-comunes'
                ? 'No se puede comparar: no hay ningún mes terminado con registros en los dos años.'
                : 'No se puede comparar con la información disponible.'}
          </p>
          {exclusions}
        </div>
      ) : (
        <>
          <p className="text-xs text-slate-500">Mismos meses en ambos años: {monthsText(cmp.months)}.</p>
          <div className="flex justify-between text-sm"><span className="text-slate-500">{cmp.year}</span><span className="font-bold">{formatEuros(cmp.curCents)}</span></div>
          <div className="flex justify-between text-sm"><span className="text-slate-500">{cmp.prevYear}</span><span className="font-bold">{formatEuros(cmp.prevCents)}</span></div>
          <div className="flex justify-between text-sm" data-testid="year-difference">
            <span className="text-slate-500">Diferencia</span>
            <span className={`font-bold ${changeClass(cmp.diffCents)}`}>{formatEurosSigned(cmp.diffCents)}{cmp.pct !== null && ` (${formatPct(cmp.pct)} %)`}</span>
          </div>
          <div className="text-xs text-slate-400 space-y-0.5">
            {cmp.pct === null && <p>Sin porcentaje: el gasto de referencia no es positivo.</p>}
            {cmp.differentLength && <p>Febrero no tiene los mismos días en los dos años.</p>}
            {exclusions}
          </div>
        </>
      )}
    </section>
  );
}

export function YearlyPanel({ m, selected, onSelect }: { m: EvolutionModel; selected: number; onSelect: (y: number) => void }) {
  const y = m.years.find(r => r.year === selected) ?? m.years[0];
  const max = Math.max(0, ...y.months.map(r => r.cents ?? 0));
  return (
    <div className="space-y-4" data-testid="evolution-yearly">
      <ul className="space-y-2" aria-label="Años">
        {m.years.map(r => (
          <li key={r.year}>
            <button
              onClick={() => onSelect(r.year)}
              aria-pressed={r.year === y.year}
              data-testid="year-row" data-year={r.year} data-state={r.state}
              className={`w-full text-left rounded-xl border px-3 py-2 ${r.year === y.year ? 'border-indigo-300 bg-indigo-50' : 'border-slate-100 bg-white'}`}
            >
              <div className="flex justify-between items-center gap-2 text-sm">
                <span className="font-bold">{r.year}
                  {r.state !== 'completo' && (
                    <span className={`ml-2 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${r.state === 'en-curso' ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-100 text-amber-800'}`}>
                      {r.state === 'en-curso' ? 'En curso' : 'Incompleto'}
                    </span>
                  )}
                </span>
                <span className="font-bold whitespace-nowrap">{r.totalCents !== null ? formatEuros(r.totalCents) : <span className="text-xs text-slate-400 font-medium">Sin registros</span>}</span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {r.isCurrentYear ? 'Terminados con registros' : 'Meses con registros'}: {r.monthsWithRecords}
                {r.currentMonthIncluded && ' + mes actual hasta hoy'}
                {r.monthsWithoutRecords > 0 && ` · ${monthsCount(r.monthsWithoutRecords)} sin registros`}
                {r.monthsBeforeHistory > 0 && ` · ${monthsCount(r.monthsBeforeHistory)} antes del primer ticket`}
                {r.containsHistoryStart && ' · el primer mes puede estar incompleto'}
              </p>
            </button>
          </li>
        ))}
      </ul>

      <section aria-label={`Meses de ${y.year}`} className="border-t border-slate-100 pt-3 space-y-2" data-testid="year-detail" data-year={y.year}>
        <h3 className="text-xs font-bold text-slate-400 uppercase">Meses de {y.year}</h3>
        {y.monthsBeforeHistory > 0 && <p className="text-xs text-slate-400">Los meses anteriores a {m.firstMonthLabel} no tienen información y no se muestran.</p>}
        <ul className="space-y-3">
          {y.months.filter(r => r.status !== 'antes-del-historial').map(r => (
            <MonthLine key={r.month} row={r} max={max} current={r.month === m.current.month ? m.current : undefined} />
          ))}
        </ul>
        {y.isCurrentYear && <p className="text-xs text-slate-400">El año aún no ha terminado: el mes actual se cuenta hasta hoy.</p>}
      </section>

      <YearComparisonBlock cmp={m.yearComparisons[y.year]} />
    </div>
  );
}

export default function EvolutionView({ tickets, today }: { tickets: readonly MonthViewTicket[]; today?: Date }) {
  const now = today ?? new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const result = useMemo(() => {
    try {
      return { model: computeEvolution(tickets, now) };
    } catch (e) {
      console.error('[Evolución]', e);
      return { error: e instanceof AmountOverflowError ? 'overflow' as const : 'other' as const };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, dayKey]);
  const [mode, setMode] = useState<'meses' | 'anos'>('meses');
  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  if ('error' in result) {
    return (
      <div className="bg-white rounded-2xl p-6 shadow-sm border" data-testid="evolution-view">
        <h2 className="font-bold mb-2">Evolución del gasto</h2>
        <p className="text-sm text-slate-500" role="alert">
          {result.error === 'overflow'
            ? 'No se puede calcular la evolución: hay importes fuera del rango que la aplicación puede sumar con exactitud.'
            : 'No se ha podido calcular la evolución del gasto.'}
        </p>
      </div>
    );
  }

  const { model: m } = result;
  const year = selectedYear !== null && m.years.some(r => r.year === selectedYear) ? selectedYear : m.years[0]?.year;
  const tab = (id: 'meses' | 'anos', label: string) => (
    <button
      onClick={() => setMode(id)}
      aria-pressed={mode === id}
      data-testid={`tab-${id}`}
      className={`flex-1 py-1.5 text-xs font-bold rounded-lg ${mode === id ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border space-y-4" data-testid="evolution-view">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-bold">Evolución del gasto</h2>
        <div className="flex bg-slate-100 rounded-xl p-1 w-36 shrink-0" role="group" aria-label="Agrupar por">
          {tab('meses', 'Meses')}
          {tab('anos', 'Años')}
        </div>
      </div>

      {!m.hasHistory ? (
        <p className="text-sm text-slate-500" data-testid="evolution-empty">
          {m.onlyFutureTickets
            ? 'Solo hay tickets con fecha posterior a hoy. La evolución se mostrará cuando haya gastos con fecha de hoy o anterior.'
            : 'Aún no hay tickets para mostrar la evolución.'}
        </p>
      ) : mode === 'meses' ? (
        <MonthlyPanel m={m} />
      ) : year === undefined ? (
        <p className="text-sm text-slate-500" data-testid="years-empty">No hay ningún año con registros hasta hoy.</p>
      ) : (
        <YearlyPanel m={m} selected={year} onSelect={setSelectedYear} />
      )}

      {m.futureDatedCount > 0 && (
        <p className="text-xs text-slate-400" data-testid="future-dated">
          {ticketsText(m.futureDatedCount)} con fecha posterior a hoy no se incluye{m.futureDatedCount === 1 ? '' : 'n'} en la evolución.
        </p>
      )}
    </div>
  );
}
