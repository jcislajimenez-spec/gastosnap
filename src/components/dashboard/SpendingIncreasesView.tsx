// Aumentos de gasto (Dashboard Analítico V2, fase F5). Sin gráficos, sin recomendaciones: solo hechos comprobables.
// Todo sale del motor validado en F0 (src/lib/analytics.ts), que no se modifica.
//
// Criterios:
// - Ventana: los 3 últimos meses completos (reciente) frente a los 3 inmediatamente anteriores (anterior), con
//   compareRecentBlocks(a, 3). Nunca el mes actual ni fechas posteriores a hoy (todos son meses ya terminados).
// - Solo hay resultados si (1) F0 los declara comparables, (2) los 6 meses tienen registros y (3) el primer mes del
//   historial es anterior a la ventana (podría estar incompleto). Si no: «Datos insuficientes para comparar».
// - Variación = diferencia EXACTA de los totales de cada bloque en céntimos (addCents). Se divide entre 3 solo para
//   mostrar la media mensual (Math.round: con divisor 3 nunca hay empate en ,5). Umbral: ≥ 10 €/mes ⇔ ≥ 3000 céntimos
//   en el bloque. Sin porcentaje mínimo. Porcentaje solo si el bloque anterior es positivo.
// - Devoluciones: restan dentro de su categoría y su establecimiento (sumas netas de F0).
// - Sin duplicados y sin cifras parciales: cada observación muestra SIEMPRE la variación neta completa de su categoría
//   o establecimiento (la misma que da F0). Se ordenan por aumento completo en euros y se eligen hasta 3; una entidad
//   que comparte algún ticket (de cualquiera de los dos bloques) con otra ya elegida queda fuera de la lista principal.
//   Nunca se recalculan aumentos parciales. En una categoría se muestra como desglose el establecimiento con mayor
//   aumento comprobable dentro de ella (solo tickets de ambos). Las observaciones no se suman: son variaciones de cada
//   entidad, no del gasto total, y puede haber bajadas que las compensen.
import React, { useMemo } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AmountOverflowError, addCents, aggregate, buildAnalytics, categoryShareChanges, change, compareRecentBlocks, monthStatus,
  type NormalizedTicket, type TicketInput,
} from '../../lib/analytics';
import { formatEuros, type MonthViewTicket } from './MonthView';

export const BLOCK_MONTHS = 3;
export const MAX_OBSERVATIONS = 3;
export const MIN_MONTHLY_CENTS = 1000;                              // 10 €/mes
export const MIN_BLOCK_CENTS = MIN_MONTHLY_CENTS * BLOCK_MONTHS;    // 30 € en el bloque de 3 meses

export type InsufficientReason = 'no-comparable' | 'mes-sin-registros' | 'inicio-historial';

export interface Contributor { merchant: string; diffCents: number }
export interface Observation {
  kind: 'categoria' | 'establecimiento';
  key: string;
  label: string;
  beforeCents: number;               // total neto completo del bloque anterior
  afterCents: number;                // total neto completo del bloque reciente
  diffCents: number;                 // afterCents − beforeCents, exacto
  pct: number | null;                // solo si beforeCents > 0
  contributor: Contributor | null;   // solo categorías: establecimiento con mayor aumento dentro de ella (≥ 10 €/mes)
}

export type IncreasesModel =
  | { status: 'insuficiente'; reason: InsufficientReason; previous: string[]; recent: string[] }
  | { status: 'ok'; previous: string[]; recent: string[]; observations: Observation[] };

/** Media mensual mostrada (redondeo explícito a céntimos). */
export const monthly = (blockCents: number) => Math.round(blockCents / BLOCK_MONTHS);

type Cand = { kind: Observation['kind']; key: string; label: string; match: (t: NormalizedTicket) => boolean };

/** Suma neta exacta (addCents) de los tickets que cumplen `f`. */
function sum(list: readonly NormalizedTicket[], f: (t: NormalizedTicket) => boolean): number {
  return list.reduce((s, t) => (f(t) ? addCents(s, t.cents, 'aumentos') : s), 0);
}

/**
 * Selección sin duplicados. `before`/`after`: tickets de cada bloque. `categories`: categorías de F0;
 * `merchants`: clave → etiqueta de F0. Puede lanzar AmountOverflowError.
 */
export function selectObservations(
  before: readonly NormalizedTicket[], after: readonly NormalizedTicket[],
  categories: readonly string[], merchants: ReadonlyMap<string, string>,
): Observation[] {
  const all = [...before, ...after];
  const cands: Cand[] = [
    ...categories.map(c => ({ kind: 'categoria' as const, key: c, label: c, match: (t: NormalizedTicket) => t.category === c })),
    ...[...merchants].map(([k, label]) => ({ kind: 'establecimiento' as const, key: k, label, match: (t: NormalizedTicket) => t.merchantKey === k })),
  ];
  // 1) Variación completa de cada entidad, 2) umbral, 3) orden por euros (empate: categoría, luego nombre)
  const ranked = cands
    .map(c => { const b = sum(before, c.match), a = sum(after, c.match); return { c, b, a, d: addCents(a, -b, 'aumentos') }; })
    .filter(x => x.d >= MIN_BLOCK_CENTS)
    .sort((x, y) => y.d - x.d
      || (x.c.kind === y.c.kind ? 0 : x.c.kind === 'categoria' ? -1 : 1)
      || x.c.label.localeCompare(y.c.label, 'es'));
  // 4) Hasta 3, saltando las que comparten tickets (de cualquier bloque) con una ya elegida
  const picked: Cand[] = [];
  const out: Observation[] = [];
  for (const { c, b, a, d } of ranked) {
    if (out.length >= MAX_OBSERVATIONS) break;
    if (picked.some(p => all.some(t => p.match(t) && c.match(t)))) continue;
    let contributor: Contributor | null = null;
    if (c.kind === 'categoria') {
      for (const [k, label] of merchants) {
        const inBoth = (t: NormalizedTicket) => c.match(t) && t.merchantKey === k;
        const md = addCents(sum(after, inBoth), -sum(before, inBoth), 'aumentos');
        if (md >= MIN_BLOCK_CENTS && (!contributor || md > contributor.diffCents || (md === contributor.diffCents && label.localeCompare(contributor.merchant, 'es') < 0))) {
          contributor = { merchant: label, diffCents: md };
        }
      }
    }
    picked.push(c);
    out.push({ kind: c.kind, key: c.key, label: c.label, beforeCents: b, afterCents: a, diffCents: d, pct: b > 0 ? change(b, a).pct : null, contributor });
  }
  return out;
}

/** Puede lanzar AmountOverflowError. */
export function computeIncreases(tickets: readonly MonthViewTicket[], today: Date): IncreasesModel {
  const input: TicketInput[] = tickets.map(t => ({ amount: t.amount, date: t.date, category: t.category, merchant: t.merchant, userName: t.rawUserName ?? null }));
  const a = buildAnalytics(input, today);
  const cmp = compareRecentBlocks(a, BLOCK_MONTHS);
  const previous = cmp.a.months, recent = cmp.b.months;
  const six = [...previous, ...recent];
  const insufficient = (reason: InsufficientReason): IncreasesModel => ({ status: 'insuficiente', reason, previous, recent });
  if (!cmp.comparable) return insufficient('no-comparable');
  if (six.some(m => monthStatus(a, m) !== 'con-registros')) return insufficient('mes-sin-registros');
  if (a.firstMonth === null || a.firstMonth >= previous[0]) return insufficient('inicio-historial');

  const before = previous.flatMap(m => a.byMonth.get(m) ?? []);
  const after = recent.flatMap(m => a.byMonth.get(m) ?? []);
  // Comprobación cruzada con F0: los totales del bloque coinciden con los de compareRecentBlocks
  if (aggregate(before).totalCents !== cmp.a.totalCents || aggregate(after).totalCents !== cmp.b.totalCents) throw new Error('Bloques inconsistentes con F0');
  const categories = categoryShareChanges(cmp.a, cmp.b).map(x => x.category);
  const merchants = new Map<string, string>();
  for (const b of [...cmp.b.byMerchant, ...cmp.a.byMerchant]) if (b.key !== null && !merchants.has(b.key)) merchants.set(b.key, b.label);
  const observations = selectObservations(before, after, categories, merchants);
  // Comprobación cruzada con F0: cada observación coincide con los totales de su categoría o establecimiento
  const f0 = (agg: typeof cmp.a, o: Observation) => (o.kind === 'categoria' ? agg.byCategory : agg.byMerchant).find(x => x.key === o.key)?.cents ?? 0;
  if (observations.some(o => f0(cmp.a, o) !== o.beforeCents || f0(cmp.b, o) !== o.afterCents)) throw new Error('Observación inconsistente con F0');
  return { status: 'ok', previous, recent, observations };
}

// ---------- Presentación ----------

const md = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
/** «sep–nov 2026» o «nov 2025–ene 2026». */
export function blockLabel(months: readonly string[]): string {
  const f = md(months[0]), l = md(months[months.length - 1]);
  return f.getFullYear() === l.getFullYear()
    ? `${format(f, 'MMM', { locale: es })}–${format(l, 'MMM yyyy', { locale: es })}`
    : `${format(f, 'MMM yyyy', { locale: es })}–${format(l, 'MMM yyyy', { locale: es })}`;
}
const pctFmt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const perMonth = (cents: number) => `${formatEuros(cents)}/mes`;

export function IncreasesPanel({ m }: { m: IncreasesModel }) {
  if (m.status === 'insuficiente') {
    return <p className="text-sm text-slate-500" data-testid="increases-insufficient" data-reason={m.reason}>Datos insuficientes para comparar</p>;
  }
  return (
    <div className="space-y-3" data-testid="increases">
      <p className="text-[11px] text-slate-400" data-testid="increases-window">{blockLabel(m.recent)} frente a {blockLabel(m.previous)} · media mensual</p>
      {m.observations.length === 0 ? (
        <p className="text-sm text-slate-500" data-testid="increases-none">Sin aumentos de 10 €/mes o más</p>
      ) : (
        <ol className="divide-y divide-slate-100" data-testid="increases-list">
          {m.observations.map((o, i) => (
            <li key={`${o.kind}:${o.key}`} className="flex gap-2 py-2 min-w-0" data-kind={o.kind} data-key={o.key} data-diff={o.diffCents}>
              <span className="w-4 shrink-0 text-xs font-bold text-slate-300 tabular-nums pt-0.5">{i + 1}</span>
              <div className="flex-1 min-w-0 space-y-0.5">
                <div className="flex items-baseline justify-between gap-2 min-w-0">
                  <p className="text-sm font-medium text-slate-700 truncate" title={o.label}>{o.label}</p>
                  <span className="text-sm font-bold text-slate-800 whitespace-nowrap tabular-nums">+{perMonth(monthly(o.diffCents))}</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  <span className="text-slate-400" data-testid="increases-kind">{o.kind === 'categoria' ? 'Categoría' : 'Establecimiento'} · </span>
                  De {formatEuros(monthly(o.beforeCents))} a {perMonth(monthly(o.afterCents))}
                  {o.pct !== null ? ` · +${pctFmt.format(o.pct)} %` : o.beforeCents === 0 ? ' · Nuevo aumento' : ''}
                </p>
                {o.contributor && (
                  <p className="text-[11px] text-slate-500" data-testid="increases-contributor">
                    {o.contributor.merchant} contribuye con +{perMonth(monthly(o.contributor.diffCents))}
                    {o.contributor.diffCents > o.diffCents && <span data-testid="increases-offset">; otras bajadas en la categoría lo compensan en parte</span>}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {m.observations.length > 0 && (
        <p className="text-[10px] text-slate-400" data-testid="increases-note">Variación de cada categoría o establecimiento, no del gasto total. Medias redondeadas al céntimo.</p>
      )}
    </div>
  );
}

export default function SpendingIncreasesView({ tickets, today }: { tickets: readonly MonthViewTicket[]; today?: Date }) {
  const now = today ?? new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const result = useMemo(() => {
    try {
      return { model: computeIncreases(tickets, now) };
    } catch (e) {
      console.error('[Aumentos]', e);
      return { error: e instanceof AmountOverflowError ? 'overflow' as const : 'other' as const };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, dayKey]);
  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border space-y-4" data-testid="spending-increases-view">
      <h2 className="font-bold">Aumentos de gasto</h2>
      {'error' in result ? (
        <p className="text-sm text-slate-500" role="alert">
          {result.error === 'overflow' ? 'Hay importes fuera del rango que la aplicación puede sumar con exactitud.' : 'No se han podido calcular los aumentos de gasto.'}
        </p>
      ) : (
        <IncreasesPanel m={result.model} />
      )}
    </div>
  );
}
