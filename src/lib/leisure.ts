// AHORRAR → Restaurantes y ocio (R1). Motor puro y de solo lectura: no lee la red, el reloj ni el almacenamiento
// («hoy» y las confirmaciones de Recurrentes llegan como parámetro). Se apoya en el motor F0 (analytics.ts).
//
// Criterios:
// - Se analizan TODOS los tickets y después se filtran las dos categorías: así un mes con tickets pero sin
//   restaurantes es «0 € registrados», y un mes sin ningún ticket es «sin registros» (desconocido, nunca 0 €).
// - Solo meses completos; el mes en curso no entra. El primer mes del historial puede estar incompleto: se indica en
//   el resumen y no se usa para comparar.
// - Día con consumo = día con gasto neto positivo en Restaurantes, tenga uno o varios tickets. NO es una «salida».
// - Media mensual: entre los meses con registros de los 3 últimos (se indica cuántos son).
// - Variación: 3 últimos meses completos frente a los 3 anteriores, en totales de 3 meses (céntimos exactos, sin dividir).
// - Pagos periódicos: siguen dentro del gasto de Ocio; solo se indica qué parte corresponde a los CONFIRMADOS en
//   Recurrentes. Los sugeridos y los descartados no se distinguen.
import {
  addCents, buildAnalytics, compareRecentBlocks, lastTwelveMonths, monthStatus,
  type Analytics, type NormalizedTicket,
} from './analytics';
import { recurringKeyOf, type Decisions } from './recurring';

export const RESTAURANTS = 'Restaurantes';
export const LEISURE = 'Ocio';
export const BLOCK_MONTHS = 3;
export const MIN_DAYS = 3;        // días con consumo por período para explicar la causa o simular
export const TOP_PLACES = 3;
export const SIMULATOR_OPTIONS = [1, 2] as const;

// ---------- Aritmética exacta ----------

/** num / den redondeado al entero más cercano (mitades alejándose de 0). Exacta: BigInt, den > 0. */
function divRound(num: bigint, den: bigint): number {
  const abs = num < 0n ? -num : num;
  const q = (abs * 2n + den) / (den * 2n);
  return Number(num < 0n ? -q : q);
}

export interface Split { frequencyCents: number; amountCents: number }

/**
 * Reparto simétrico de la variación de n0 días y c0 céntimos a n1 días y c1 céntimos:
 *   frecuencia = (n1 − n0) × media de los dos importes por día;  importe = (p1 − p0) × media de los dos números de días.
 * La frecuencia se redondea al céntimo y el importe es el resto, así que suman SIEMPRE c1 − c0.
 */
export function splitChange(n0: number, c0: number, n1: number, c1: number): Split {
  if (n0 <= 0 || n1 <= 0) throw new RangeError('El reparto necesita días con consumo en ambos períodos');
  const [N0, C0, N1, C1] = [n0, c0, n1, c1].map(BigInt);
  const frequencyCents = divRound((N1 - N0) * (C0 * N1 + C1 * N0), 2n * N0 * N1);
  return { frequencyCents, amountCents: addCents(addCents(c1, -c0, 'variación'), -frequencyCents, 'reparto') };
}

// ---------- Totales de un período ----------

export interface Totals {
  restaurantCents: number;
  leisureCents: number;      // Ocio completo, pagos periódicos incluidos
  periodicCents: number;     // parte de leisureCents confirmada en Recurrentes
  totalCents: number;        // restaurantCents + leisureCents
  restaurantDays: number;
}

const inScope = (t: NormalizedTicket) => t.category === RESTAURANTS || t.category === LEISURE;
const keyOf = (t: NormalizedTicket) => recurringKeyOf(t.source.merchant);

/** Días con gasto neto positivo: varios tickets del mismo día cuentan una vez. */
export function daysWithSpending(list: readonly NormalizedTicket[]): number {
  const days = new Map<string, number>();
  for (const t of list) { const k = `${t.month}-${t.day}`; days.set(k, addCents(days.get(k) ?? 0, t.cents, 'día')); }
  return [...days.values()].filter(c => c > 0).length;
}

function totalsOf(list: readonly NormalizedTicket[], confirmed: ReadonlySet<string>): Totals {
  const sum = (f: (t: NormalizedTicket) => boolean) => list.reduce((s, t) => (f(t) ? addCents(s, t.cents, 'restaurantes y ocio') : s), 0);
  const restaurantCents = sum(t => t.category === RESTAURANTS);
  const leisureCents = sum(t => t.category === LEISURE);
  return {
    restaurantCents, leisureCents,
    periodicCents: sum(t => t.category === LEISURE && confirmed.has(keyOf(t) ?? '')),
    totalCents: addCents(restaurantCents, leisureCents, 'restaurantes y ocio'),
    restaurantDays: daysWithSpending(list.filter(t => t.category === RESTAURANTS)),
  };
}

// ---------- Modelo ----------

export interface RecentSummary extends Totals {
  months: string[];                // los 3 últimos meses completos
  monthsWithRecords: number;       // los que entran en la media (1…3)
  includesHistoryStart: boolean;
  monthlyRestaurantCents: number;
  monthlyLeisureCents: number;
  monthlyPeriodicCents: number;
  monthlyTotalCents: number;       // suma de las dos medias mostradas
  perDayCents: number | null;      // importe medio por día con consumo en Restaurantes
}

export interface YearSummary extends Totals {
  months: string[];                // meses completos dentro del historial (máximo 12)
  monthsWithRecords: number;
  includesHistoryStart: boolean;
}

export type InsufficientReason = 'sin-historial' | 'mes-sin-registros' | 'inicio-historial';

export type ChangeModel =
  | { status: 'insuficiente'; reason: InsufficientReason }
  | {
      status: 'ok';
      previousMonths: string[]; recentMonths: string[];
      previous: Totals; recent: Totals;
      totalDiffCents: number; restaurantDiffCents: number; leisureDiffCents: number;
      split: Split | null;         // null = menos de MIN_DAYS días con consumo en algún período
    };

export interface SimulatorOption { days: number; allowed: boolean; monthlyCents: number; annualCents: number }
export interface Simulator { daysPerMonth: number; perDayCents: number; options: SimulatorOption[] }

export interface Place {
  key: string;
  label: string;
  cents: number;
  days: number;
  sharePct: number;                // % del total de Restaurantes y Ocio del mismo período
  categories: string[];
  periodic: boolean;               // confirmado en Recurrentes
}

export interface LeisureModel {
  recent: RecentSummary | null;    // null = ninguno de los 3 últimos meses tiene registros
  year: YearSummary | null;        // null = aún no hay meses completos con registros
  change: ChangeModel;
  simulator: Simulator | null;     // null = faltan meses con registros o días con consumo
  places: Place[];                 // período de `year`
  noPlaceCents: number;            // gasto neto sin establecimiento, incluido en el total
  invalidCount: number;
}

const ticketsOf = (a: Analytics, months: readonly string[]) => months.flatMap(m => a.byMonth.get(m) ?? []).filter(inScope);
const withRecords = (a: Analytics, months: readonly string[]) => months.filter(m => monthStatus(a, m) === 'con-registros').length;
const perMonth = (cents: number, months: number) => divRound(BigInt(cents), BigInt(months));

function recentSummary(a: Analytics, months: string[], confirmed: ReadonlySet<string>): RecentSummary | null {
  const n = withRecords(a, months);
  if (n === 0) return null;
  const t = totalsOf(ticketsOf(a, months), confirmed);
  const monthlyRestaurantCents = perMonth(t.restaurantCents, n);
  const monthlyLeisureCents = perMonth(t.leisureCents, n);
  return {
    ...t, months, monthsWithRecords: n,
    includesHistoryStart: a.firstMonth !== null && months.includes(a.firstMonth),
    monthlyRestaurantCents, monthlyLeisureCents,
    monthlyPeriodicCents: perMonth(t.periodicCents, n),
    monthlyTotalCents: addCents(monthlyRestaurantCents, monthlyLeisureCents, 'media'),
    perDayCents: t.restaurantDays > 0 && t.restaurantCents > 0 ? divRound(BigInt(t.restaurantCents), BigInt(t.restaurantDays)) : null,
  };
}

function changeModel(a: Analytics, confirmed: ReadonlySet<string>): ChangeModel {
  const cmp = compareRecentBlocks(a, BLOCK_MONTHS);
  const previousMonths = cmp.a.months, recentMonths = cmp.b.months;
  if (!cmp.comparable) return { status: 'insuficiente', reason: 'sin-historial' };
  if (withRecords(a, [...previousMonths, ...recentMonths]) < 2 * BLOCK_MONTHS) return { status: 'insuficiente', reason: 'mes-sin-registros' };
  if (a.firstMonth === null || a.firstMonth >= previousMonths[0]) return { status: 'insuficiente', reason: 'inicio-historial' };
  const previous = totalsOf(ticketsOf(a, previousMonths), confirmed);
  const recent = totalsOf(ticketsOf(a, recentMonths), confirmed);
  const explainable = [previous, recent].every(p => p.restaurantDays >= MIN_DAYS && p.restaurantCents > 0);
  return {
    status: 'ok', previousMonths, recentMonths, previous, recent,
    totalDiffCents: addCents(recent.totalCents, -previous.totalCents, 'variación'),
    restaurantDiffCents: addCents(recent.restaurantCents, -previous.restaurantCents, 'variación'),
    leisureDiffCents: addCents(recent.leisureCents, -previous.leisureCents, 'variación'),
    split: explainable ? splitChange(previous.restaurantDays, previous.restaurantCents, recent.restaurantDays, recent.restaurantCents) : null,
  };
}

/** Impacto de k días menos al mes con el importe medio observado. Nunca más días de los habituales. */
function simulatorOf(r: RecentSummary | null): Simulator | null {
  if (!r || r.monthsWithRecords < BLOCK_MONTHS || r.restaurantDays < MIN_DAYS || r.perDayCents === null) return null;
  return {
    daysPerMonth: r.restaurantDays / BLOCK_MONTHS,
    perDayCents: r.perDayCents,
    options: SIMULATOR_OPTIONS.map(days => {
      const allowed = days * BLOCK_MONTHS <= r.restaurantDays;
      const monthlyCents = allowed ? divRound(BigInt(days) * BigInt(r.restaurantCents), BigInt(r.restaurantDays)) : 0;
      return { days, allowed, monthlyCents, annualCents: monthlyCents * 12 };
    }),
  };
}

function placesOf(list: readonly NormalizedTicket[], totalCents: number, confirmed: ReadonlySet<string>): { places: Place[]; noPlaceCents: number } {
  const groups = new Map<string, NormalizedTicket[]>();
  let noPlaceCents = 0;
  for (const t of list) {
    const key = keyOf(t);
    if (key === null) { noPlaceCents = addCents(noPlaceCents, t.cents, 'sin establecimiento'); continue; }
    const g = groups.get(key);
    if (g) g.push(t); else groups.set(key, [t]);
  }
  const places = [...groups].map(([key, g]): Place => {
    const labels = new Map<string, number>();
    for (const t of g) labels.set(t.merchantLabel, (labels.get(t.merchantLabel) ?? 0) + 1);
    const cents = g.reduce((s, t) => addCents(s, t.cents, 'establecimiento'), 0);
    return {
      key, cents,
      label: [...labels].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'es'))[0][0], // la forma más escrita
      days: daysWithSpending(g),
      sharePct: totalCents > 0 ? (cents / totalCents) * 100 : 0,
      categories: [RESTAURANTS, LEISURE].filter(c => g.some(t => t.category === c)),
      periodic: confirmed.has(key),
    };
  });
  return {
    places: places.filter(p => p.cents > 0).sort((x, y) => y.cents - x.cents || y.days - x.days || x.label.localeCompare(y.label, 'es')).slice(0, TOP_PLACES),
    noPlaceCents,
  };
}

/** Puede lanzar AmountOverflowError (importes imposibles en la app real). */
export function buildLeisure(input: readonly unknown[], today: Date, decisions: Decisions): LeisureModel {
  const a = buildAnalytics(input, today);
  const confirmed = new Set([...decisions].filter(([, d]) => d.status === 'confirmada').map(([k]) => k));
  const { complete } = lastTwelveMonths(a);
  const months = complete.filter(m => m.status !== 'antes-del-historial').map(m => m.month);
  const yearTickets = ticketsOf(a, months);
  const yearRecords = withRecords(a, months);
  const year: YearSummary | null = yearRecords === 0 ? null : {
    ...totalsOf(yearTickets, confirmed), months, monthsWithRecords: yearRecords,
    includesHistoryStart: a.firstMonth !== null && months.includes(a.firstMonth),
  };
  const recent = recentSummary(a, complete.slice(-BLOCK_MONTHS).map(m => m.month), confirmed);
  return {
    recent, year,
    change: changeModel(a, confirmed),
    simulator: simulatorOf(recent),
    ...placesOf(yearTickets, year?.totalCents ?? 0, confirmed),
    invalidCount: a.invalidCount,
  };
}
