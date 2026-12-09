// Mayores gastos (Dashboard Analítico V2, fase F4): dos rankings compactos, sin gráficos.
// Todo sale del motor validado en F0 (src/lib/analytics.ts), que no se modifica: aquí solo se filtra y se ordena.
//
// Criterios:
// - Períodos: «12 meses» = los últimos 12 meses completos DENTRO del historial (sin el mes actual; si el historial
//   es más corto, solo los meses disponibles). «Mes actual» = días 1…hoy; los tickets posteriores a hoy no cuentan.
// - Tickets: solo importes positivos (una devolución no es una compra). Orden: importe ↓, fecha más reciente,
//   establecimiento (alfabético, es) y orden original. Máximo 5.
// - Establecimientos: aggregate().byMerchant de F0 (misma normalización de nombres: mayúsculas y espacios; misma
//   etiqueta: la forma escrita más frecuente; sumas con addCents). Las devoluciones restan dentro de su
//   establecimiento; se excluyen los de neto ≤ 0 y los tickets sin establecimiento (no son un establecimiento).
//   Orden de F0: neto ↓, nº de tickets ↓, nombre. Máximo 5.
// - Primer mes del historial: se incluye con su importe (puede estar incompleto) y se indica brevemente.
import React, { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { AmountOverflowError, aggregate, buildAnalytics, lastTwelveMonths, type NormalizedTicket, type TicketInput } from '../../lib/analytics';
import { formatEuros, type MonthViewTicket } from './MonthView';

export type TopPeriod = 'doce' | 'actual';
export const DEFAULT_PERIOD: TopPeriod = 'doce';
export const TOP_N = 5;

export interface TopTicket { cents: number; merchant: string | null; date: string; day: number; month: string; category: string }
export interface TopMerchant { key: string; label: string; cents: number; count: number }

export interface TopPeriodModel {
  months: string[];                 // meses cubiertos (vacío si no hay ninguno con información)
  throughDay: number | null;        // null = meses completos; N = días 1…N (mes actual)
  hasRecords: boolean;              // hay tickets válidos en el período
  includesHistoryStart: boolean;    // el período incluye el primer mes del historial (puede estar incompleto)
  tickets: TopTicket[];             // hasta 5, solo importes positivos
  merchants: TopMerchant[];         // hasta 5, solo netos positivos y con establecimiento
  noMerchant: { cents: number; count: number } | null;  // neto positivo de los tickets sin establecimiento
}

export interface TopSpendingModel { doce: TopPeriodModel; actual: TopPeriodModel; futureCount: number }

const monthDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
const pad = (n: number) => String(n).padStart(2, '0');

/** Los 5 tickets de mayor importe positivo, con desempate determinista. */
export function topTickets(list: readonly NormalizedTicket[], n = TOP_N): TopTicket[] {
  return list
    .map((t, i) => ({ t, i }))
    .filter(x => x.t.cents > 0)
    .sort((x, y) =>
      y.t.cents - x.t.cents
      || (y.t.month + pad(y.t.day)).localeCompare(x.t.month + pad(x.t.day))
      || (x.t.merchantKey === null ? 1 : 0) - (y.t.merchantKey === null ? 1 : 0)
      || x.t.merchantLabel.localeCompare(y.t.merchantLabel, 'es')
      || x.i - y.i)
    .slice(0, n)
    .map(({ t }) => ({
      cents: t.cents,
      merchant: t.merchantKey === null ? null : t.merchantLabel,
      date: `${t.month}-${pad(t.day)}`,
      day: t.day,
      month: t.month,
      category: t.category,
    }));
}

/** Período: ranking de tickets y de establecimientos (aggregate de F0; puede lanzar AmountOverflowError). */
export function periodModel(list: readonly NormalizedTicket[], months: string[], throughDay: number | null, firstMonth: string | null): TopPeriodModel {
  const agg = aggregate(list);
  const merchants = agg.byMerchant
    .filter(b => b.key !== null && b.cents > 0)
    .slice(0, TOP_N)
    .map(b => ({ key: b.key as string, label: b.label, cents: b.cents, count: b.count }));
  const none = agg.byMerchant.find(b => b.key === null);
  return {
    months,
    throughDay,
    hasRecords: list.length > 0,
    includesHistoryStart: firstMonth !== null && months.includes(firstMonth),
    tickets: topTickets(list),
    merchants,
    noMerchant: none && none.cents > 0 ? { cents: none.cents, count: none.count } : null,
  };
}

/** Puede lanzar AmountOverflowError (importes fuera del rango exacto). */
export function computeTopSpending(tickets: readonly MonthViewTicket[], today: Date): TopSpendingModel {
  const input: TicketInput[] = tickets.map(t => ({ amount: t.amount, date: t.date, category: t.category, merchant: t.merchant, userName: t.rawUserName ?? null }));
  const a = buildAnalytics(input, today);
  const { complete, current } = lastTwelveMonths(a);
  const doceMonths = complete.filter(s => s.status !== 'antes-del-historial').map(s => s.month);
  const doceList = doceMonths.flatMap(m => a.byMonth.get(m) ?? []);
  const actualList = (a.byMonth.get(current.month) ?? []).filter(t => t.day <= current.today);   // nunca días futuros
  return {
    doce: periodModel(doceList, doceMonths, null, a.firstMonth),
    actual: periodModel(actualList, [current.month], current.today, a.firstMonth),
    futureCount: a.afterTodayCount,
  };
}

// ---------- Presentación ----------

const shortMonth = (key: string) => format(monthDate(key), 'MMM yyyy', { locale: es });

/** «dic 2025 – nov 2026», «nov 2026» o «1–10 dic 2026». */
export function periodLabel(p: TopPeriodModel): string {
  if (p.months.length === 0) return '';
  if (p.throughDay !== null) return `${p.throughDay === 1 ? '1' : `1–${p.throughDay}`} ${shortMonth(p.months[0])}`;
  const first = shortMonth(p.months[0]), last = shortMonth(p.months[p.months.length - 1]);
  return p.months.length === 1 ? first : `${first} – ${last}`;
}

const ticketDate = (t: TopTicket) => format(new Date(Number(t.month.slice(0, 4)), Number(t.month.slice(5, 7)) - 1, t.day), 'd MMM yyyy', { locale: es });

const PERIODS: { id: TopPeriod; label: string }[] = [
  { id: 'doce', label: '12 meses' },
  { id: 'actual', label: 'Mes actual' },
];

function Rank({ n }: { n: number }) {
  return <span className="w-4 shrink-0 text-xs font-bold text-slate-300 tabular-nums">{n}</span>;
}

export function TopPanel({ m, period, onPeriod }: { m: TopSpendingModel; period: TopPeriod; onPeriod: (p: TopPeriod) => void }) {
  const p = m[period];
  const label = periodLabel(p);
  return (
    <div className="space-y-4" data-testid="top-spending" data-period={period}>
      <div className="space-y-1.5">
        <div className="flex bg-slate-100 rounded-lg p-0.5" role="group" aria-label="Período">
          {PERIODS.map(x => (
            <button
              key={x.id}
              onClick={() => onPeriod(x.id)}
              aria-pressed={period === x.id}
              data-testid={`top-period-${x.id}`}
              className={`flex-1 py-1 text-xs font-bold rounded-md ${period === x.id ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`}
            >
              {x.label}
            </button>
          ))}
        </div>
        {label && (
          <p className="text-[11px] text-slate-400" data-testid="top-period-label">
            {label}
            {period === 'doce' && p.months.length < 12 && ` · ${p.months.length === 1 ? '1 mes disponible' : `${p.months.length} meses disponibles`}`}
            {period === 'doce' && p.includesHistoryStart && p.hasRecords && <span className="text-amber-700" title="Primer mes del historial: puede no estar completo"> · incluye el 1.er mes, puede estar incompleto</span>}
          </p>
        )}
      </div>

      {!p.hasRecords ? (
        <p className="text-sm text-slate-500" data-testid="top-empty">
          {period === 'actual' ? 'Sin gastos registrados este mes hasta hoy.' : p.months.length === 0 ? 'Aún no hay meses completos registrados.' : 'Sin gastos registrados en este período.'}
        </p>
      ) : (
        <>
          <section className="space-y-1.5">
            <h3 className="text-xs font-bold text-slate-400 uppercase">Tickets</h3>
            {p.tickets.length === 0 ? (
              <p className="text-sm text-slate-500">Sin compras en este período.</p>
            ) : (
              <ol className="divide-y divide-slate-100" data-testid="top-tickets">
                {p.tickets.map((t, i) => (
                  <li key={i} className="flex items-center gap-2 py-1.5 min-w-0" data-cents={t.cents}>
                    <Rank n={i + 1} />
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm truncate ${t.merchant === null ? 'text-slate-400 italic' : 'text-slate-700 font-medium'}`} title={t.merchant ?? undefined}>{t.merchant ?? 'Sin establecimiento'}</p>
                      <p className="text-[11px] text-slate-400 truncate">{ticketDate(t)} · {t.category}</p>
                    </div>
                    <span className="text-sm font-bold text-slate-700 whitespace-nowrap tabular-nums">{formatEuros(t.cents)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold text-slate-400 uppercase">Establecimientos</h3>
            {p.merchants.length === 0 ? (
              <p className="text-sm text-slate-500">Sin establecimientos con gasto neto positivo.</p>
            ) : (
              <ol className="divide-y divide-slate-100" data-testid="top-merchants">
                {p.merchants.map((x, i) => (
                  <li key={x.key} className="flex items-center gap-2 py-1.5 min-w-0" data-key={x.key} data-cents={x.cents}>
                    <Rank n={i + 1} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-slate-700 font-medium truncate" title={x.label}>{x.label}</p>
                      <p className="text-[11px] text-slate-400">{x.count === 1 ? '1 ticket' : `${x.count} tickets`}</p>
                    </div>
                    <span className="text-sm font-bold text-slate-700 whitespace-nowrap tabular-nums">{formatEuros(x.cents)}</span>
                  </li>
                ))}
              </ol>
            )}
            {p.noMerchant && (
              <p className="text-[11px] text-slate-400" data-testid="top-no-merchant">
                {formatEuros(p.noMerchant.cents)} sin establecimiento ({p.noMerchant.count === 1 ? '1 ticket' : `${p.noMerchant.count} tickets`})
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default function TopSpendingView({ tickets, today }: { tickets: readonly MonthViewTicket[]; today?: Date }) {
  const [period, setPeriod] = useState<TopPeriod>(DEFAULT_PERIOD);
  const now = today ?? new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const result = useMemo(() => {
    try {
      return { model: computeTopSpending(tickets, now) };
    } catch (e) {
      console.error('[Mayores gastos]', e);
      return { error: e instanceof AmountOverflowError ? 'overflow' as const : 'other' as const };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, dayKey]);

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border space-y-4" data-testid="top-spending-view">
      <h2 className="font-bold">Mayores gastos</h2>
      {'error' in result ? (
        <p className="text-sm text-slate-500" role="alert">
          {result.error === 'overflow' ? 'Hay importes fuera del rango que la aplicación puede sumar con exactitud.' : 'No se han podido calcular los mayores gastos.'}
        </p>
      ) : (
        <TopPanel m={result.model} period={period} onPeriod={setPeriod} />
      )}
      {'model' in result && result.model.futureCount > 0 && (
        <p className="text-[11px] text-slate-400" data-testid="top-future">
          {result.model.futureCount === 1 ? '1 ticket con fecha posterior a hoy no se incluye.' : `${result.model.futureCount} tickets con fecha posterior a hoy no se incluyen.`}
        </p>
      )}
    </div>
  );
}
