// Motor de análisis histórico de Isla Gastos (fase F0).
// Funciones puras: no leen la red, el reloj ni el almacenamiento. "Hoy" siempre se recibe como parámetro.
//
// Criterios:
// - Fecha de un ticket = fecha de calendario AAAA-MM-DD tal como la guarda Neon. Formatos aceptados (los que
//   usa la app): 'AAAA-MM-DD' y 'AAAA-MM-DDT00:00:00.000Z' (DATE serializado por la API). Nunca se convierte
//   de zona horaria, así que un ticket no cambia de día ni de mes según el dispositivo.
// - Importes en céntimos enteros (sumas exactas). Solo se aceptan importes finitos, con 2 decimales como máximo
//   y valor absoluto menor de 10 000 000 €, como valida el servidor. Los demás se apartan e informan.
// - Un período cubre un mes entero o los días 1…N de cada uno de sus meses.
// - Un mes "completo" es un mes anterior al actual y cubierto entero. Nada recortado ni el mes en curso lo es.
// - Historial = desde el primer mes con tickets. Antes no hay información ("antes-del-historial"). Dentro del
//   historial, un tramo sin tickets es "sin-registros": no se sabe si fue 0 € o no se registró. Un tramo con
//   tickets cuyo total es 0 € sí es un gasto conocido de 0 € ("con-registros").
// - El primer mes del historial se marca como inicio: no se sabe si está completo (se avisa, no se excluye).
// - Sin recomendaciones ni umbrales de ahorro.

// ---------- Tipos ----------

/** Lo mínimo que necesita el motor; coincide con los campos de Expense en App.tsx. */
export interface TicketInput {
  amount: number;
  date: string;
  category: string;
  merchant?: string | null;
  userName?: string | null;  // null, vacío o solo espacios = sin asignar
}

export interface NormalizedTicket {
  cents: number;
  month: string;             // 'AAAA-MM'
  year: number;
  day: number;
  category: string;
  person: string | null;     // null = sin asignar
  merchantKey: string | null;// null = sin comercio
  merchantLabel: string;
  source: TicketInput;       // referencia al original (no se modifica)
}

export type InvalidReason =
  | 'ticket-no-valido'
  | 'fecha-no-valida'
  | 'importe-no-numerico'
  | 'importe-fuera-de-rango'
  | 'importe-mas-de-2-decimales';

export interface InvalidTicket { ticket: unknown; reason: InvalidReason }

export interface Bucket { key: string | null; label: string; cents: number; count: number }

export interface Aggregate {
  totalCents: number;
  count: number;
  byCategory: Bucket[];      // ordenados de mayor a menor importe
  byPerson: Bucket[];
  byMerchant: Bucket[];
}

export type MonthStatus = 'antes-del-historial' | 'sin-registros' | 'con-registros' | 'futuro';

export interface MonthSummary extends Aggregate {
  month: string;
  throughDay: number;        // días cubiertos: 1…throughDay
  daysInMonth: number;
  coversWholeMonth: boolean;
  status: MonthStatus;       // del tramo cubierto, no del mes entero
  isHistoryStart: boolean;   // primer mes con tickets: puede estar incompleto (no se puede saber)
  isCurrent: boolean;
  isPastMonth: boolean;      // mes anterior al actual
  isComplete: boolean;       // mes anterior al actual Y cubierto entero
  includesFutureDays: boolean; // el tramo llega más allá de hoy
}

export type ChangeKind = 'sube' | 'baja' | 'igual' | 'nuevo' | 'desaparece';

export interface Change {
  fromCents: number;
  toCents: number;
  diffCents: number;         // variación absoluta
  pct: number | null;        // variación relativa en %; null si el valor de partida es 0
  kind: ChangeKind;
}

export type Warning =
  | 'inicio-historial'       // se usa el primer mes del historial (puede estar incompleto)
  | 'sin-registros'          // algún tramo no tiene tickets (gasto desconocido, no necesariamente 0 €)
  | 'antes-del-historial'    // algún mes es anterior al primer ticket: no hay información
  | 'mes-en-curso'           // se pide el mes actual entero (aún no ha terminado)
  | 'dias-futuros'           // el tramo incluye días posteriores a hoy
  | 'futuro'                 // algún mes es posterior al actual
  | 'periodos-distintos'     // distinto número de meses o distinto tramo de días
  | 'tramo-ajustado'         // se ha recortado el tramo a un número de días común a todos los meses
  | 'duracion-distinta';     // meses enteros de distinta duración (p. ej. marzo frente a febrero): informativo

export interface Period { months: string[]; throughDay?: number }

export interface PeriodResult extends Aggregate {
  months: string[];
  throughDay: number | null; // null = meses enteros
  days: number;              // días naturales cubiertos
}

export interface PeriodComparison {
  a: PeriodResult;
  b: PeriodResult;
  total: Change;
  comparable: boolean;       // solo true si ambos períodos son equivalentes y tienen información
  warnings: Warning[];
}

export interface CategoryShareChange {
  category: string;
  change: Change;
  shareA: number | null;     // peso sobre el total del período A, en %
  shareB: number | null;
  ppChange: number | null;   // variación del peso, en puntos porcentuales
}

// ---------- Fechas y meses ----------

// Formatos reales: 'AAAA-MM-DD' (formulario, API de escritura) y 'AAAA-MM-DDT00:00:00.000Z' (lectura de la API).
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/;

/** Fecha de calendario del ticket, o null si el formato o la fecha no son válidos. */
export function parseTicketDate(date: unknown): { year: number; month: number; day: number } | null {
  const m = typeof date === 'string' ? DATE_RE.exec(date) : null;
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(monthKey(year, month))) return null;
  return { year, month, day };
}

export function monthKey(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function splitMonth(key: string): [number, number] {
  return [Number(key.slice(0, 4)), Number(key.slice(5, 7))];
}

/** Mes desplazado n meses (n puede ser negativo). */
export function addMonths(key: string, n: number): string {
  const [y, m] = splitMonth(key);
  const idx = y * 12 + (m - 1) + n;
  return monthKey(Math.floor(idx / 12), (((idx % 12) + 12) % 12) + 1);
}

/** Días del mes (tiene en cuenta los años bisiestos). */
export function daysInMonth(key: string): number {
  const [y, m] = splitMonth(key);
  const d = new Date(0);
  d.setUTCFullYear(y, m, 0); // día 0 del mes siguiente = último día de este mes
  return d.getUTCDate();
}

/** Meses desde `from` hasta `to`, ambos incluidos. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = from; k <= to; k = addMonths(k, 1)) out.push(k);
  return out;
}

/** Fecha local del dispositivo ("hoy") como mes y día. */
export function todayParts(today: Date): { month: string; day: number } {
  return { month: monthKey(today.getFullYear(), today.getMonth() + 1), day: today.getDate() };
}

// ---------- Importes ----------

/** Límite por ticket, igual que el servidor: |importe| < 10 000 000 €. */
export const MAX_ABS_AMOUNT = 1e7;

/**
 * Importe en céntimos enteros (8.78 → 878), o null si no es un número finito, está fuera de rango o tiene más
 * de 2 decimales. Exacto en coma flotante: el importe debe ser exactamente céntimos / 100.
 */
export function toCents(amount: unknown): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  if (Math.abs(amount) >= MAX_ABS_AMOUNT) return null;
  const cents = Math.round(amount * 100);
  return cents / 100 === amount ? cents : null;
}

export function centsToEuros(cents: number): number {
  return cents / 100;
}

function amountProblem(amount: unknown): InvalidReason | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return 'importe-no-numerico';
  if (Math.abs(amount) >= MAX_ABS_AMOUNT) return 'importe-fuera-de-rango';
  return toCents(amount) === null ? 'importe-mas-de-2-decimales' : null;
}

// ---------- Normalización ----------

/** Clave de agrupación de comercios: solo mayúsculas/minúsculas y espacios. No fusiona nombres distintos. */
export function merchantKeyOf(merchant: string | null | undefined): string | null {
  const k = (typeof merchant === 'string' ? merchant : '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
  return k === '' ? null : k;
}

/** Persona: el nombre tal como está guardado (sin espacios sobrantes); null si no hay usuario. */
export function personOf(userName: string | null | undefined): string | null {
  const p = (typeof userName === 'string' ? userName : '').trim();
  return p === '' ? null : p;
}

export const UNASSIGNED_LABEL = 'Sin asignar';
export const NO_MERCHANT_LABEL = '(sin comercio)';

/**
 * Prepara los tickets. Los no válidos se devuelven aparte con el motivo y no cuentan en ningún cálculo.
 * Los objetos originales no se modifican.
 */
export function normalizeTickets(input: readonly unknown[]): { tickets: NormalizedTicket[]; invalid: InvalidTicket[] } {
  const tickets: NormalizedTicket[] = [];
  const invalid: InvalidTicket[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') { invalid.push({ ticket: raw, reason: 'ticket-no-valido' }); continue; }
    const t = raw as TicketInput;
    const d = parseTicketDate(t.date);
    if (!d) { invalid.push({ ticket: raw, reason: 'fecha-no-valida' }); continue; }
    const problem = amountProblem(t.amount);
    if (problem) { invalid.push({ ticket: raw, reason: problem }); continue; }
    const merchantKey = merchantKeyOf(t.merchant);
    tickets.push({
      cents: toCents(t.amount) as number,
      month: monthKey(d.year, d.month),
      year: d.year,
      day: d.day,
      category: typeof t.category === 'string' && t.category !== '' ? t.category : 'Otros',
      person: personOf(t.userName),
      merchantKey,
      merchantLabel: merchantKey === null ? NO_MERCHANT_LABEL : (t.merchant as string).trim().replace(/\s+/g, ' '),
      source: t,
    });
  }
  return { tickets, invalid };
}

// ---------- Agregación ----------

/** Error explícito cuando una suma en céntimos dejaría de ser un entero exacto (|x| > 2^53 − 1). */
export class AmountOverflowError extends RangeError {
  constructor(where: string) { super(`Importe fuera del rango exacto de enteros (${where})`); this.name = 'AmountOverflowError'; }
}

/**
 * Suma de céntimos comprobada. Si ambos sumandos y el resultado son enteros seguros, la suma en coma flotante
 * es exacta; en cualquier otro caso se lanza AmountOverflowError en lugar de devolver una cifra incorrecta.
 * Se comprueba en cada paso, no solo al final: una suma intermedia fuera de rango puede volver al rango
 * con un valor ya incorrecto (p. ej. MAX + 2 − 2).
 */
export function addCents(a: number, b: number, where = 'suma'): number {
  const r = a + b;
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || !Number.isSafeInteger(r)) throw new AmountOverflowError(where);
  return r;
}

type Acc = Map<string | null, { cents: number; count: number; labels: Map<string, number> }>;

function addTo(map: Acc, key: string | null, label: string, cents: number) {
  let e = map.get(key);
  if (!e) { e = { cents: 0, count: 0, labels: new Map() }; map.set(key, e); }
  e.cents = addCents(e.cents, cents, 'desglose'); e.count += 1;
  e.labels.set(label, (e.labels.get(label) ?? 0) + 1);
}

function toBuckets(map: Acc): Bucket[] {
  return [...map.entries()]
    .map(([key, e]) => {
      // Etiqueta: la forma escrita más frecuente (a igualdad, la primera en orden alfabético)
      const label = [...e.labels.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))[0][0];
      return { key, label, cents: e.cents, count: e.count };
    })
    .sort((a, b) => b.cents - a.cents || b.count - a.count || a.label.localeCompare(b.label, 'es'));
}

/** Totales, número de tickets y desglose por categoría, persona y comercio. */
export function aggregate(tickets: readonly NormalizedTicket[]): Aggregate {
  const cat: Acc = new Map(), per: Acc = new Map(), mer: Acc = new Map();
  let totalCents = 0;
  for (const t of tickets) {
    totalCents = addCents(totalCents, t.cents, 'total');
    addTo(cat, t.category, t.category, t.cents);
    addTo(per, t.person, t.person ?? UNASSIGNED_LABEL, t.cents);
    addTo(mer, t.merchantKey, t.merchantLabel, t.cents);
  }
  return { totalCents, count: tickets.length, byCategory: toBuckets(cat), byPerson: toBuckets(per), byMerchant: toBuckets(mer) };
}

/** Tickets agrupados por mes ('AAAA-MM'). */
export function groupByMonth(tickets: readonly NormalizedTicket[]): Map<string, NormalizedTicket[]> {
  const m = new Map<string, NormalizedTicket[]>();
  for (const t of tickets) { const a = m.get(t.month); a ? a.push(t) : m.set(t.month, [t]); }
  return m;
}

/** Tickets agrupados por año. */
export function groupByYear(tickets: readonly NormalizedTicket[]): Map<number, NormalizedTicket[]> {
  const m = new Map<number, NormalizedTicket[]>();
  for (const t of tickets) { const a = m.get(t.year); a ? a.push(t) : m.set(t.year, [t]); }
  return m;
}

// ---------- Historial ----------

export interface Analytics {
  tickets: NormalizedTicket[];
  invalid: InvalidTicket[];
  invalidCount: number;        // tickets excluidos del análisis
  byMonth: Map<string, NormalizedTicket[]>;
  firstMonth: string | null;   // primer mes con tickets (inicio del historial)
  currentMonth: string;
  currentDay: number;
  afterTodayCount: number;     // tickets con fecha posterior a hoy (mismo mes o meses siguientes)
}

/** Punto de entrada: prepara los datos una sola vez para el resto de funciones. */
export function buildAnalytics(input: readonly unknown[], today: Date): Analytics {
  const { tickets, invalid } = normalizeTickets(input);
  const { month: currentMonth, day: currentDay } = todayParts(today);
  const byMonth = groupByMonth(tickets);
  let firstMonth: string | null = null;
  let afterTodayCount = 0;
  for (const t of tickets) {
    if (firstMonth === null || t.month < firstMonth) firstMonth = t.month;
    if (t.month > currentMonth || (t.month === currentMonth && t.day > currentDay)) afterTodayCount++;
  }
  return { tickets, invalid, invalidCount: invalid.length, byMonth, firstMonth, currentMonth, currentDay, afterTodayCount };
}

function checkDay(throughDay: number | undefined) {
  if (throughDay !== undefined && !(Number.isInteger(throughDay) && throughDay >= 1 && throughDay <= 31)) {
    throw new RangeError('throughDay debe ser un día entre 1 y 31');
  }
}

function ticketsInTramo(a: Analytics, month: string, throughDay: number): NormalizedTicket[] {
  return (a.byMonth.get(month) ?? []).filter(t => t.day <= throughDay);
}

/** Estado de un tramo (días 1…throughDay; por defecto el mes entero). */
export function monthStatus(a: Analytics, month: string, throughDay?: number): MonthStatus {
  checkDay(throughDay);
  if (month > a.currentMonth) return 'futuro';
  if (a.firstMonth === null || month < a.firstMonth) return 'antes-del-historial';
  const last = Math.min(throughDay ?? 31, daysInMonth(month));
  return ticketsInTramo(a, month, last).length > 0 ? 'con-registros' : 'sin-registros';
}

function includesFutureDays(a: Analytics, month: string, lastDay: number): boolean {
  return month > a.currentMonth || (month === a.currentMonth && lastDay > a.currentDay);
}

/**
 * Resumen de un mes; con throughDay solo cuenta los días 1…throughDay (si el mes es más corto, hasta su último día).
 * Un resumen recortado nunca se marca como mes completo.
 */
export function monthSummary(a: Analytics, month: string, throughDay?: number): MonthSummary {
  checkDay(throughDay);
  const dim = daysInMonth(month);
  const last = Math.min(throughDay ?? dim, dim);
  const coversWholeMonth = last === dim;
  const isPastMonth = month < a.currentMonth;
  return {
    month,
    throughDay: last,
    daysInMonth: dim,
    coversWholeMonth,
    status: monthStatus(a, month, last),
    isHistoryStart: month === a.firstMonth,
    isCurrent: month === a.currentMonth,
    isPastMonth,
    isComplete: isPastMonth && coversWholeMonth,
    includesFutureDays: includesFutureDays(a, month, last),
    ...aggregate(ticketsInTramo(a, month, last)),
  };
}

/** Serie mensual entre dos meses, ambos incluidos (también los meses sin tickets). Meses enteros. */
export function monthlySeries(a: Analytics, from: string, to: string): MonthSummary[] {
  return monthRange(from, to).map(m => monthSummary(a, m));
}

export interface CurrentMonth {
  month: string;
  today: number;
  daysInMonth: number;
  toDate: MonthSummary;      // días 1…hoy: lo que se compara y se muestra como "llevamos"
  recorded: MonthSummary;    // todo lo registrado con fecha de este mes (incluye días posteriores a hoy)
  afterToday: { cents: number; count: number }; // tickets de este mes con fecha posterior a hoy
}

/** Los 12 últimos meses completos (del más antiguo al más reciente) y el mes actual por separado. */
export function lastTwelveMonths(a: Analytics): {
  complete: MonthSummary[];
  current: CurrentMonth;
  monthsWithInformation: number;   // meses completos dentro del historial (con o sin registros)
} {
  const complete = monthlySeries(a, addMonths(a.currentMonth, -12), addMonths(a.currentMonth, -1));
  const toDate = monthSummary(a, a.currentMonth, a.currentDay);
  const recorded = monthSummary(a, a.currentMonth);
  return {
    complete,
    current: {
      month: a.currentMonth,
      today: a.currentDay,
      daysInMonth: daysInMonth(a.currentMonth),
      toDate,
      recorded,
      afterToday: { cents: addCents(recorded.totalCents, -toDate.totalCents, 'posterior a hoy'), count: recorded.count - toDate.count },
    },
    monthsWithInformation: complete.filter(m => m.status !== 'antes-del-historial').length,
  };
}

export interface YearSummary {
  year: number;
  months: MonthSummary[];          // los 12 meses del año, enteros
  isCurrentYear: boolean;
  completeMonths: number;          // meses ya terminados
  monthsInHistory: number;         // meses terminados con información (con o sin registros)
  monthsWithRecords: number;       // meses terminados con tickets
  completeMonthsTotal: Aggregate;  // solo meses terminados
  toDate: Aggregate;               // hasta hoy (meses terminados + mes actual hasta hoy)
  recorded: Aggregate;             // todo lo registrado con fecha de ese año (incluye fechas posteriores a hoy)
}

/** Resumen por años naturales, desde el año del primer ticket hasta el actual. */
export function yearlySummaries(a: Analytics): YearSummary[] {
  if (a.firstMonth === null) return [];
  const firstYear = Number(a.firstMonth.slice(0, 4));
  const currentYear = Number(a.currentMonth.slice(0, 4));
  const out: YearSummary[] = [];
  for (let y = firstYear; y <= currentYear; y++) {
    const months = monthlySeries(a, monthKey(y, 1), monthKey(y, 12));
    const done = months.filter(m => m.isComplete);
    const all = months.flatMap(m => a.byMonth.get(m.month) ?? []);
    const upToToday = all.filter(t => t.month < a.currentMonth || (t.month === a.currentMonth && t.day <= a.currentDay));
    out.push({
      year: y,
      months,
      isCurrentYear: y === currentYear,
      completeMonths: done.length,
      monthsInHistory: done.filter(m => m.status !== 'antes-del-historial').length,
      monthsWithRecords: done.filter(m => m.status === 'con-registros').length,
      completeMonthsTotal: aggregate(done.flatMap(m => a.byMonth.get(m.month) ?? [])),
      toDate: aggregate(upToToday),
      recorded: aggregate(all),
    });
  }
  return out;
}

// ---------- Variaciones ----------

/** Variación absoluta y relativa entre dos importes (en céntimos). */
export function change(fromCents: number, toCents: number): Change {
  const diffCents = addCents(toCents, -fromCents, 'variación');
  let kind: ChangeKind;
  if (fromCents === 0 && toCents === 0) kind = 'igual';
  else if (fromCents === 0) kind = 'nuevo';
  else if (toCents === 0) kind = 'desaparece';
  else kind = diffCents > 0 ? 'sube' : diffCents < 0 ? 'baja' : 'igual';
  const pct = fromCents === 0 ? null : (diffCents / Math.abs(fromCents)) * 100;
  return { fromCents, toCents, diffCents, pct, kind };
}

/** Peso de cada categoría sobre el total, en %. null si el total no es positivo. */
export function categoryShares(agg: Aggregate): { category: string; cents: number; share: number | null }[] {
  return agg.byCategory.map(b => ({
    category: b.key as string,
    cents: b.cents,
    share: agg.totalCents > 0 ? (b.cents / agg.totalCents) * 100 : null,
  }));
}

/**
 * Para cada categoría presente en A o en B: variación en €, en % y variación de su peso en puntos porcentuales.
 * Ordenadas por variación absoluta en € (de mayor a menor en valor absoluto).
 */
export function categoryShareChanges(a: Aggregate, b: Aggregate): CategoryShareChange[] {
  const cents = (agg: Aggregate, c: string) => agg.byCategory.find(x => x.key === c)?.cents ?? 0;
  const share = (agg: Aggregate, c: string) => (agg.totalCents > 0 ? (cents(agg, c) / agg.totalCents) * 100 : null);
  const cats = new Set<string>([...a.byCategory, ...b.byCategory].map(x => x.key as string));
  return [...cats]
    .map(category => {
      const shareA = share(a, category), shareB = share(b, category);
      return {
        category,
        change: change(cents(a, category), cents(b, category)),
        shareA, shareB,
        ppChange: shareA === null || shareB === null ? null : shareB - shareA,
      };
    })
    .sort((x, y) => Math.abs(y.change.diffCents) - Math.abs(x.change.diffCents) || x.category.localeCompare(y.category, 'es'));
}

// ---------- Comparaciones entre períodos equivalentes ----------

function periodResult(a: Analytics, months: string[], throughDay: number | null): PeriodResult {
  const list = months.flatMap(m => ticketsInTramo(a, m, throughDay ?? daysInMonth(m)));
  const days = months.reduce((s, m) => s + (throughDay === null ? daysInMonth(m) : Math.min(throughDay, daysInMonth(m))), 0);
  return { months: [...months], throughDay, days, ...aggregate(list) };
}

function tramoWarnings(a: Analytics, months: string[], throughDay: number | null, w: Set<Warning>) {
  for (const m of months) {
    const last = throughDay ?? daysInMonth(m);
    const s = monthStatus(a, m, last); // con los tickets del tramo, no del mes entero
    if (s === 'antes-del-historial') w.add('antes-del-historial');
    else if (s === 'sin-registros') w.add('sin-registros');
    else if (s === 'futuro') w.add('futuro');
    if (m === a.firstMonth) w.add('inicio-historial');
    if (m === a.currentMonth && throughDay === null) w.add('mes-en-curso');
    else if (includesFutureDays(a, m, last)) w.add('dias-futuros');
  }
}

/**
 * Compara dos períodos. Reglas de equivalencia:
 * - mismo número de meses y, si se limita por días, el mismo día límite en ambos;
 * - con día límite, el tramo se recorta al número de días que tienen TODOS los meses implicados
 *   (31 frente a febrero → días 1…28 en ambos) y se avisa con 'tramo-ajustado';
 * - meses enteros: se comparan meses naturales completos; si suman distinto número de días se avisa
 *   ('duracion-distinta'), sin dejar de ser comparables;
 * - nunca es comparable si incluye meses antes del historial, meses futuros, días posteriores a hoy
 *   o el mes en curso entero.
 */
export function comparePeriods(a: Analytics, pa: Period, pb: Period): PeriodComparison {
  checkDay(pa.throughDay); checkDay(pb.throughDay);
  const w = new Set<Warning>();
  if (pa.months.length !== pb.months.length || pa.months.length === 0 || (pa.throughDay ?? null) !== (pb.throughDay ?? null)) {
    w.add('periodos-distintos');
  }
  let throughDay: number | null = pa.throughDay ?? null;
  if (throughDay !== null && !w.has('periodos-distintos')) {
    const common = Math.min(throughDay, ...[...pa.months, ...pb.months].map(daysInMonth));
    if (common < throughDay) { w.add('tramo-ajustado'); throughDay = common; }
  }
  const A = periodResult(a, pa.months, w.has('periodos-distintos') ? pa.throughDay ?? null : throughDay);
  const B = periodResult(a, pb.months, w.has('periodos-distintos') ? pb.throughDay ?? null : throughDay);
  tramoWarnings(a, A.months, A.throughDay, w);
  tramoWarnings(a, B.months, B.throughDay, w);
  if (throughDay === null && !w.has('periodos-distintos') && A.days !== B.days) w.add('duracion-distinta');
  const blocking: Warning[] = ['periodos-distintos', 'antes-del-historial', 'futuro', 'dias-futuros', 'mes-en-curso'];
  return { a: A, b: B, total: change(A.totalCents, B.totalCents), comparable: !blocking.some(x => w.has(x)), warnings: [...w] };
}

/**
 * Mes en curso hasta hoy frente al mismo tramo de un mes anterior (offset = 1: mes anterior; 12: mismo mes
 * del año anterior). Si el mes de referencia es más corto (31 de marzo frente a febrero), ambos se recortan a
 * los días comunes (1…28) y se avisa con 'tramo-ajustado'. Los tickets con fecha posterior a hoy nunca cuentan.
 */
export function compareMonthToDate(a: Analytics, offset = 1): PeriodComparison {
  if (!Number.isInteger(offset) || offset < 1) throw new RangeError('offset debe ser un entero ≥ 1');
  return comparePeriods(a, { months: [addMonths(a.currentMonth, -offset)], throughDay: a.currentDay }, { months: [a.currentMonth], throughDay: a.currentDay });
}

/** Los `n` meses completos más recientes frente a los `n` anteriores (por ejemplo, 3 frente a 3). */
export function compareRecentBlocks(a: Analytics, n: number): PeriodComparison {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('n debe ser un entero ≥ 1');
  const lastComplete = addMonths(a.currentMonth, -1);
  const recent = monthRange(addMonths(lastComplete, -(n - 1)), lastComplete);
  const previous = monthRange(addMonths(lastComplete, -(2 * n - 1)), addMonths(lastComplete, -n));
  return comparePeriods(a, { months: previous }, { months: recent });
}

/**
 * Compara dos años usando solo los meses terminados que tienen información en ambos.
 * Devuelve qué meses se han comparado y cuáles se han dejado fuera y por qué.
 */
export function compareYears(a: Analytics, yearA: number, yearB: number): PeriodComparison & {
  monthsCompared: number[];
  excluded: { month: number; reason: 'mes-no-terminado' | 'sin-informacion' }[];
} {
  const monthsCompared: number[] = [];
  const excluded: { month: number; reason: 'mes-no-terminado' | 'sin-informacion' }[] = [];
  for (let m = 1; m <= 12; m++) {
    const ka = monthKey(yearA, m), kb = monthKey(yearB, m);
    if (ka >= a.currentMonth || kb >= a.currentMonth) { excluded.push({ month: m, reason: 'mes-no-terminado' }); continue; }
    if (monthStatus(a, ka) === 'antes-del-historial' || monthStatus(a, kb) === 'antes-del-historial') { excluded.push({ month: m, reason: 'sin-informacion' }); continue; }
    monthsCompared.push(m);
  }
  const cmp = comparePeriods(a, { months: monthsCompared.map(m => monthKey(yearA, m)) }, { months: monthsCompared.map(m => monthKey(yearB, m)) });
  return { ...cmp, comparable: cmp.comparable && monthsCompared.length > 0, monthsCompared, excluded };
}

/**
 * Media mensual. Solo usa meses completos (anteriores al actual y cubiertos enteros): un resumen recortado
 * o el mes en curso nunca entran. Los meses sin registros cuentan como 0 € salvo excludeEmpty, y se indican.
 */
export function monthlyAverage(months: readonly MonthSummary[], opts: { excludeEmpty?: boolean; excludeHistoryStart?: boolean } = {}): {
  averageCents: number | null;
  monthsUsed: number;
  emptyMonthsUsed: number;
  includesHistoryStart: boolean;
  excludedIncomplete: number;    // resúmenes recortados o del mes en curso que no se han usado
} {
  const used = months.filter(m =>
    m.isComplete &&
    (m.status === 'con-registros' || (m.status === 'sin-registros' && !opts.excludeEmpty)) &&
    !(opts.excludeHistoryStart && m.isHistoryStart));
  const total = used.reduce((s, m) => addCents(s, m.totalCents, 'media'), 0);
  return {
    averageCents: used.length ? total / used.length : null,
    monthsUsed: used.length,
    emptyMonthsUsed: used.filter(m => m.status === 'sin-registros').length,
    includesHistoryStart: used.some(m => m.isHistoryStart),
    excludedIncomplete: months.filter(m => !m.isComplete).length,
  };
}
