// Resumen del mes (Dashboard Analítico V2, fase F1).
// Todos los cálculos salen del motor validado en F0 (src/lib/analytics.ts); aquí solo se decide qué mostrar.
import React, { useMemo } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AmountOverflowError, addCents, buildAnalytics, compareMonthToDate, lastTwelveMonths, monthStatus,
  type TicketInput, type Warning,
} from '../../lib/analytics';

/**
 * Lo que necesita el resumen de cada ticket (compatible con Expense de App.tsx).
 * rawUserName = usuario ORIGINAL de Neon (null si no tiene); nunca el sustituto «Principal».
 */
export interface MonthViewTicket {
  amount: number;
  date: string;
  category: string;
  merchant: string;
  rawUserName?: string | null;
}

export type CategoryStyle = Record<string, { color: string; icon: string }>;

// ---------- Modelo de la vista (puro, sin React) ----------

export interface MonthViewModel {
  monthLabel: string;              // «diciembre»
  today: number;
  budget: {
    spentCents: number;            // todo lo registrado con fecha de este mes (igual criterio que el indicador)
    limitCents: number | null;     // null si no hay un límite válido (> 0)
    remainingCents: number | null; // límite − gasto; negativo = superado
    afterToday: { cents: number; count: number }; // incluido en spentCents, con fecha posterior a hoy
  };
  comparison:
    | { kind: 'sin-referencia'; reason: 'antes-del-historial'; firstMonthLabel: string | null }
    | {
        kind: 'comparacion';
        throughDay: number;
        currentLabel: string; previousLabel: string;
        currentCents: number; previousCents: number;
        diffCents: number;
        pct: number | null;          // null: referencia sin registros o no positiva
        adjusted: boolean;           // tramo recortado por la distinta duración de los meses
        previousNoRecords: boolean;  // el mes anterior no tiene tickets en el tramo (dato desconocido, no 0 €)
        currentNoRecords: boolean;
        previousIsHistoryStart: boolean;
      };
  categories: {
    rows: { category: string; cents: number; share: number | null }[];
    totalCents: number;
    sharesShown: boolean;
    sharesHiddenReason: 'negativos' | 'total-no-positivo' | null;
  };
  invalidCount: number;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const monthName = (key: string) => format(new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1), 'MMMM', { locale: es });
const monthYear = (key: string) => format(new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1), 'MMMM yyyy', { locale: es });

/** Calcula el resumen del mes. Puede lanzar AmountOverflowError (importes fuera del rango exacto). */
export function computeMonthView(tickets: readonly MonthViewTicket[], monthlyLimit: number, today: Date): MonthViewModel {
  const input: TicketInput[] = tickets.map(t => ({ amount: t.amount, date: t.date, category: t.category, merchant: t.merchant, userName: t.rawUserName ?? null }));
  const a = buildAnalytics(input, today);
  const { current } = lastTwelveMonths(a);
  const recorded = current.recorded;

  // A. Presupuesto: mismo total que el indicador (todo lo registrado este mes)
  const limitCents = Number.isFinite(monthlyLimit) && monthlyLimit > 0 ? Math.round(monthlyLimit * 100) : null;
  const budget = {
    spentCents: recorded.totalCents,
    limitCents,
    remainingCents: limitCents === null ? null : addCents(limitCents, -recorded.totalCents, 'disponible'),
    afterToday: current.afterToday,
  };

  // B. Mismo tramo de días del mes anterior (el motor iguala los días y marca los ajustes)
  const cmp = compareMonthToDate(a, 1);
  const has = (w: Warning) => cmp.warnings.includes(w);
  const prevMonth = cmp.a.months[0];
  let comparison: MonthViewModel['comparison'];
  if (has('antes-del-historial')) {
    comparison = { kind: 'sin-referencia', reason: 'antes-del-historial', firstMonthLabel: a.firstMonth ? monthYear(a.firstMonth) : null };
  } else {
    const throughDay = cmp.b.throughDay as number;
    const previousNoRecords = monthStatus(a, prevMonth, throughDay) === 'sin-registros';
    const currentNoRecords = monthStatus(a, a.currentMonth, throughDay) === 'sin-registros';
    comparison = {
      kind: 'comparacion',
      throughDay,
      currentLabel: monthName(a.currentMonth),
      previousLabel: monthName(prevMonth),
      currentCents: cmp.b.totalCents,
      previousCents: cmp.a.totalCents,
      diffCents: cmp.total.diffCents,
      // Sin % si algún tramo es desconocido (sin registros) o la referencia no es positiva (devoluciones)
      pct: previousNoRecords || currentNoRecords || cmp.a.totalCents <= 0 ? null : cmp.total.pct,
      adjusted: has('tramo-ajustado'),
      previousNoRecords,
      currentNoRecords,
      previousIsHistoryStart: prevMonth === a.firstMonth,
    };
  }

  // C. Categorías del mes (mismo conjunto que el gasto registrado del apartado A)
  const hasNegative = recorded.byCategory.some(b => b.cents < 0);
  const totalPositive = recorded.totalCents > 0;
  const sharesShown = totalPositive && !hasNegative;
  const categories = {
    rows: recorded.byCategory.map(b => ({
      category: b.key as string,
      cents: b.cents,
      share: sharesShown ? (b.cents / recorded.totalCents) * 100 : null,
    })),
    totalCents: recorded.totalCents,
    sharesShown,
    sharesHiddenReason: recorded.byCategory.length === 0 || sharesShown ? null : hasNegative ? 'negativos' as const : 'total-no-positivo' as const,
  };

  return { monthLabel: monthName(a.currentMonth), today: a.currentDay, budget, comparison, categories, invalidCount: a.invalidCount };
}

// ---------- Formato ----------

const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const eurSigned = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', signDisplay: 'exceptZero' });
const pctFmt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const shareFmt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
export const formatEuros = (cents: number) => eur.format(cents / 100);
export const formatEurosSigned = (cents: number) => eurSigned.format(cents / 100);
export const formatPct = (pct: number) => pctFmt.format(pct);

// ---------- Vista ----------

export default function MonthView({ tickets, monthlyLimit, categoryStyle, today }: {
  tickets: readonly MonthViewTicket[];
  monthlyLimit: number;
  categoryStyle: CategoryStyle;
  today?: Date;
}) {
  const now = today ?? new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const result = useMemo(() => {
    try {
      return { model: computeMonthView(tickets, monthlyLimit, now) };
    } catch (e) {
      console.error('[Resumen del mes]', e);
      return { error: e instanceof AmountOverflowError ? 'overflow' as const : 'other' as const };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, monthlyLimit, dayKey]);

  if ('error' in result) {
    return (
      <div className="bg-white rounded-2xl p-6 shadow-sm border" data-testid="month-view">
        <h2 className="font-bold mb-2">Resumen del mes</h2>
        <p className="text-sm text-slate-500" role="alert">
          {result.error === 'overflow'
            ? 'No se puede calcular el resumen: hay importes fuera del rango que la aplicación puede sumar con exactitud.'
            : 'No se ha podido calcular el resumen del mes.'}
        </p>
      </div>
    );
  }

  const { model: m } = result;
  const { budget, comparison: c, categories } = m;

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border space-y-5" data-testid="month-view">
      <h2 className="font-bold">Resumen de {m.monthLabel}</h2>

      {/* A. Presupuesto */}
      <section aria-label="Presupuesto" className="space-y-1">
        <div className="flex justify-between text-sm"><span className="text-slate-500">Gastado</span><span className="font-bold" data-testid="spent">{formatEuros(budget.spentCents)}</span></div>
        {budget.limitCents !== null ? (
          <>
            <div className="flex justify-between text-sm"><span className="text-slate-500">Límite</span><span className="font-bold">{formatEuros(budget.limitCents)}</span></div>
            {budget.remainingCents! >= 0 ? (
              <div className="flex justify-between text-sm"><span className="text-slate-500">Disponible</span><span className="font-bold text-[#156D52]" data-testid="remaining">{formatEuros(budget.remainingCents!)}</span></div>
            ) : (
              <div className="flex justify-between text-sm"><span className="text-[#B83B46] font-bold">Límite superado en</span><span className="font-bold text-[#B83B46]" data-testid="exceeded">{formatEuros(-budget.remainingCents!)}</span></div>
            )}
          </>
        ) : (
          <p className="text-xs text-slate-400">Sin límite mensual definido.</p>
        )}
        {budget.afterToday.count > 0 && (
          <p className="text-xs text-slate-400" data-testid="after-today">
            Incluye {formatEuros(budget.afterToday.cents)} de {budget.afterToday.count === 1 ? '1 ticket' : `${budget.afterToday.count} tickets`} con fecha posterior a hoy.
          </p>
        )}
      </section>

      {/* B. Comparación con el mes anterior */}
      <section aria-label="Comparación con el mes anterior" className="space-y-1 border-t border-slate-100 pt-4" data-testid="comparison">
        {c.kind === 'sin-referencia' ? (
          <>
            <h3 className="text-xs font-bold text-slate-400 uppercase">Frente al mes anterior</h3>
            <p className="text-sm text-slate-500">Sin referencia: los registros empiezan en {c.firstMonthLabel ?? 'este mes'}.</p>
          </>
        ) : (
          <>
            <h3 className="text-xs font-bold text-slate-400 uppercase">Del 1 al {c.throughDay}, frente a {c.previousLabel}</h3>
            <div className="flex justify-between text-sm"><span className="text-slate-500">{capitalize(c.currentLabel)}</span><span className="font-bold">{c.currentNoRecords ? 'Sin registros' : formatEuros(c.currentCents)}</span></div>
            <div className="flex justify-between text-sm"><span className="text-slate-500">{capitalize(c.previousLabel)}</span><span className="font-bold">{c.previousNoRecords ? 'Sin registros' : formatEuros(c.previousCents)}</span></div>
            {!c.previousNoRecords && !c.currentNoRecords && (
              <div className="flex justify-between text-sm" data-testid="difference">
                <span className="text-slate-500">Diferencia</span>
                <span className={c.diffCents > 0 ? 'font-bold text-[#B83B46]' : c.diffCents < 0 ? 'font-bold text-[#156D52]' : 'font-bold'}>
                  {formatEurosSigned(c.diffCents)}{c.pct !== null && ` (${pctFmt.format(c.pct)} %)`}
                </span>
              </div>
            )}
            {c.adjusted && <p className="text-xs text-slate-400">Comparación ajustada a los días 1–{c.throughDay}, porque {c.previousLabel} es más corto.</p>}
            {c.previousNoRecords && <p className="text-xs text-slate-400">No hay tickets de {c.previousLabel} en esos días: no se sabe si no hubo gasto o no se registró.</p>}
            {c.currentNoRecords && <p className="text-xs text-slate-400">Aún no hay tickets de {c.currentLabel} en esos días.</p>}
            {!c.previousNoRecords && !c.currentNoRecords && c.pct === null && <p className="text-xs text-slate-400">Sin porcentaje: el gasto de referencia no es positivo.</p>}
            {c.previousIsHistoryStart && <p className="text-xs text-slate-400">{capitalize(c.previousLabel)} es el primer mes con registros y puede estar incompleto.</p>}
          </>
        )}
      </section>

      {/* C. Categorías del mes */}
      <section aria-label="Categorías del mes" className="space-y-2 border-t border-slate-100 pt-4" data-testid="categories">
        <h3 className="text-xs font-bold text-slate-400 uppercase">Por categoría</h3>
        {categories.rows.length === 0 ? (
          <p className="text-sm text-slate-500">Aún no hay gastos este mes.</p>
        ) : (
          <ul className="space-y-2">
            {categories.rows.map(r => (
              <li key={r.category} className="text-sm">
                <div className="flex justify-between gap-3">
                  <span className="truncate">{categoryStyle[r.category]?.icon ?? '📦'} {r.category}</span>
                  <span className="font-bold whitespace-nowrap">
                    {formatEuros(r.cents)}
                    {r.share !== null && <span className="text-slate-400 font-medium"> · {shareFmt.format(r.share)} %</span>}
                  </span>
                </div>
                {r.share !== null && (
                  <div className="h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, r.share))}%`, backgroundColor: categoryStyle[r.category]?.color ?? '#9ca3af' }} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {categories.sharesHiddenReason === 'negativos' && <p className="text-xs text-slate-400">Hay devoluciones o importes negativos: no se muestran porcentajes.</p>}
        {categories.sharesHiddenReason === 'total-no-positivo' && <p className="text-xs text-slate-400">El total del mes no es positivo: no se muestran porcentajes.</p>}
      </section>

      {/* El aviso de tickets excluidos se muestra una sola vez, arriba del dashboard (App.tsx) */}
    </div>
  );
}
