// AHORRAR → Gastos recurrentes (R1). Motor puro: no lee la red, el reloj ni el almacenamiento ("hoy" llega como
// parámetro). Trabaja solo con los tickets ya cargados en el navegador y reutiliza el motor F0 (analytics.ts) para
// validar fechas e importes y sumar en céntimos exactos.
//
// Criterios (conservadores: mejor no sugerir que sugerir mal):
// - Serie = tickets del mismo comercio (clave de recurringKeyOf: mayúsculas, espacios, tildes, puntuación y sufijo
//   societario final; nunca parecido de nombres). Solo importes positivos y fechas no posteriores a hoy.
// - Dos cobros de la serie con ≤ 7 días e importe similar son un POSIBLE DUPLICADO: el segundo no cuenta como cobro.
// - Frecuencia: la franja (mensual 26–35 días, bimestral 55–66, trimestral 84–98, anual 350–380) con más intervalos
//   dentro. Un intervalo de 2× o 3× la franja es un periodo sin registro (se tolera, no suma). Intervalos irregulares
//   como máximo 1/3 de los no tolerados. Cobros mínimos: 3 (2 si es anual).
// - Importe estable: entre cobros seguidos, como mucho un salto > 25 % y ninguno > 100 %. En Suministros (luz,
//   agua, gas varían con el consumo) se admite hasta ×3.
// - Nunca se sugieren supermercados, restaurantes, gasolineras ni compras: categorías excluidas (Alimentación,
//   Restaurantes, Compras, Transporte, Viajes) o nombre con una marca o palabra de esos sectores.
// - Sin cobros en más de 2 periodos = sin cobros recientes: no se sugiere y, si estaba confirmada, no suma.
// - Nada se confirma solo: las decisiones son del usuario y se guardan aparte (parseDecisions/serializeDecisions).
import { AmountOverflowError, addCents, normalizeTickets, parseTicketDate, type NormalizedTicket } from './analytics';

// ---------- Reglas ----------

export type Frequency = 'mensual' | 'bimestral' | 'trimestral' | 'anual';
export interface FrequencyRule { id: Frequency; label: string; minDays: number; maxDays: number; perYear: number; minCharges: number }

export const FREQUENCIES: readonly FrequencyRule[] = [
  { id: 'mensual', label: 'Mensual', minDays: 26, maxDays: 35, perYear: 12, minCharges: 3 },
  { id: 'bimestral', label: 'Bimestral', minDays: 55, maxDays: 66, perYear: 6, minCharges: 3 },
  { id: 'trimestral', label: 'Trimestral', minDays: 84, maxDays: 98, perYear: 4, minCharges: 3 },
  { id: 'anual', label: 'Anual', minDays: 350, maxDays: 380, perYear: 1, minCharges: 2 },
];
export const freqRule = (f: Frequency): FrequencyRule => FREQUENCIES.find(r => r.id === f)!;

/** Categorías que nunca se sugieren (compras habituales, no suscripciones). */
export const EXCLUDED_CATEGORIES: ReadonlySet<string> = new Set(['Alimentación', 'Restaurantes', 'Compras', 'Transporte', 'Viajes']);
/** Categorías cuyo importe depende del consumo: no se interpreta una factura mayor como subida de tarifa. */
export const VARIABLE_CATEGORIES: ReadonlySet<string> = new Set(['Suministros']);
/** Palabras completas (sin tildes) de supermercados, gasolineras y hostelería: la serie nunca se sugiere. */
export const EXCLUDED_WORDS: ReadonlySet<string> = new Set([
  'supermercado', 'supermercados', 'super', 'hipermercado', 'hiper', 'mercadona', 'lidl', 'aldi', 'eroski', 'carrefour',
  'dia', 'alcampo', 'consum', 'caprabo', 'simply', 'hipercor', 'ahorramas', 'bm', 'froiz', 'gadis', 'masymas',
  'gasolinera', 'gasolineras', 'repsol', 'cepsa', 'moeve', 'galp', 'shell', 'bp', 'petronor', 'plenoil', 'ballenoil',
  'petroprix', 'avia', 'carburantes', 'restaurante', 'bar', 'cafeteria', 'cafe', 'pizzeria', 'burger', 'mcdonalds',
  'panaderia', 'carniceria', 'fruteria', 'pescaderia',
]);

export const DUPLICATE_MAX_DAYS = 7;
export const MAX_HISTORY = 6;          // importes mostrados en la evolución
export const MIN_RISE_CENTS = 200;     // una subida cuenta desde 2 € …
export const MIN_RISE_PCT = 10;        // … y desde el 10 %
const LEGAL_SUFFIXES = new Set(['sa', 'sau', 'sl', 'slu', 'slne', 'scoop', 'sll', 'cb', 'sc']);

// ---------- Utilidades ----------

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Clave de serie: minúsculas, sin tildes, sin puntuación y sin un sufijo societario final («Movistar, S.A.U.» =
 * «movistar»). No une nombres distintos: «Iberdrola Clientes» e «Iberdrola» siguen siendo dos series.
 */
export function recurringKeyOf(merchant: string | null | undefined): string | null {
  if (typeof merchant !== 'string') return null;
  const words = fold(merchant.toLocaleLowerCase('es'))
    .replace(/(^|\s)((?:[a-z]\.){1,4}[a-z]?\.?)(?=\s|$)/g, (_m, sp: string, abbr: string) => sp + abbr.replace(/\./g, '')) // S.A.U. → sau
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().split(' ').filter(Boolean);
  if (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.length ? words.join(' ') : null;
}

/** ¿El nombre contiene una palabra de supermercado, gasolinera u hostelería? */
export function isExcludedMerchant(key: string): boolean {
  return key.split(' ').some(w => EXCLUDED_WORDS.has(w));
}

const DAY_MS = 86_400_000;
const ordinalOf = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
const isoOf = (t: NormalizedTicket) => `${t.month}-${String(t.day).padStart(2, '0')}`;
const ordinalTicket = (t: NormalizedTicket) => ordinalOf(t.year, Number(t.month.slice(5, 7)), t.day);

/** Fecha local del dispositivo como 'AAAA-MM-DD'. */
export function todayIso(today: Date): string {
  return `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function mulCents(cents: number, n: number, where: string): number {
  const r = cents * n;
  if (!Number.isSafeInteger(r)) throw new AmountOverflowError(where);
  return r;
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round(addCents(s[mid - 1], s[mid], 'mediana') / 2);
}

/** Importes «similares» para un duplicado: diferencia ≤ 5 % del mayor o ≤ 0,50 €. */
export function similarAmounts(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(Math.round(Math.max(a, b) * 0.05), 50);
}

/** ¿`after` supera a `ref` en ≥ 10 % y ≥ 2 €? (enteros: sin coma flotante). */
export function isRise(ref: number, after: number): boolean {
  return ref > 0 && after * 100 >= ref * (100 + MIN_RISE_PCT) && after - ref >= MIN_RISE_CENTS;
}

// ---------- Decisiones del usuario (localStorage) ----------

export type Decision = { status: 'confirmada' | 'descartada'; frequency: Frequency; date: string };
export type Decisions = ReadonlyMap<string, Decision>;
export const DECISIONS_STORAGE_KEY = 'gastosnap_recurrentes_v1';
export const MAX_DECISIONS = 500;
const FREQ_IDS = new Set<string>(FREQUENCIES.map(f => f.id));

/** Lee las decisiones guardadas. Cualquier dato dañado o desconocido se ignora (entrada a entrada). */
export function parseDecisions(raw: string | null): Map<string, Decision> {
  const out = new Map<string, Decision>();
  if (!raw || raw.length > 200_000) return out;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return out; }
  if (!data || typeof data !== 'object' || (data as { v?: unknown }).v !== 1) return out;
  const list = (data as { d?: unknown }).d;
  if (!list || typeof list !== 'object' || Array.isArray(list)) return out;
  for (const [key, val] of Object.entries(list as Record<string, unknown>)) {
    if (out.size >= MAX_DECISIONS) break;
    if (recurringKeyOf(key) !== key || key.length > 200 || !val || typeof val !== 'object') continue;
    const { s, f, t } = val as { s?: unknown; f?: unknown; t?: unknown };
    if ((s !== 'confirmada' && s !== 'descartada') || typeof f !== 'string' || !FREQ_IDS.has(f)) continue;
    if (typeof t !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t) || !parseTicketDate(t)) continue;
    out.set(key, { status: s, frequency: f as Frequency, date: t });
  }
  return out;
}

export function serializeDecisions(decisions: Decisions): string {
  const d: Record<string, { s: string; f: string; t: string }> = {};
  let n = 0;
  for (const [k, v] of decisions) { if (n++ >= MAX_DECISIONS) break; d[k] = { s: v.status, f: v.frequency, t: v.date }; }
  return JSON.stringify({ v: 1, d });
}

/** Nueva colección con la decisión aplicada (`null` = volver a «sugerida»). No modifica la original. */
export function withDecision(decisions: Decisions, key: string, decision: Decision | null): Map<string, Decision> {
  const next = new Map(decisions);
  if (decision) next.set(key, decision); else next.delete(key);
  return next;
}

// ---------- Análisis de una serie ----------

export interface Charge { date: string; cents: number }
export interface Duplicate { first: Charge; second: Charge }

/**
 * - aumento-importe: un solo cobro más alto.
 * - aumento-suministro: dos recibos seguidos más altos en Suministros (puede ser consumo; nunca se llama tarifa).
 * - posible-subida-tarifa: dos cobros seguidos al mismo nivel nuevo, fuera de Suministros.
 * No hay aviso de «ahorro»: los tickets no contienen consumo ni tarifas alternativas con los que acreditarlo.
 */
export type VariationKind = 'aumento-importe' | 'aumento-suministro' | 'posible-subida-tarifa';
export interface Variation {
  kind: VariationKind;
  referenceCents: number;     // importe habitual anterior (mediana)
  lastCents: number;
  diffCents: number;          // lastCents − referenceCents
  pct: number;                // % sobre la referencia
  annualImpactCents: number | null; // solo si la subida se ha repetido (posible subida de tarifa)
}

interface SeriesShape { charges: NormalizedTicket[]; duplicates: [NormalizedTicket, NormalizedTicket][] }

/** Cobros de la serie (ordenados) separando los posibles duplicados. */
function shapeSeries(list: readonly NormalizedTicket[]): SeriesShape {
  const sorted = [...list].sort((a, b) => ordinalTicket(a) - ordinalTicket(b) || a.cents - b.cents);
  const charges: NormalizedTicket[] = [];
  const duplicates: [NormalizedTicket, NormalizedTicket][] = [];
  for (const t of sorted) {
    const prev = charges[charges.length - 1];
    if (prev && ordinalTicket(t) - ordinalTicket(prev) <= DUPLICATE_MAX_DAYS && similarAmounts(prev.cents, t.cents)) duplicates.push([prev, t]);
    else charges.push(t);
  }
  return { charges, duplicates };
}

export interface GapCheck { inBand: number; missing: number; irregular: number }

export function classifyGaps(gaps: readonly number[], r: FrequencyRule): GapCheck {
  let inBand = 0, missing = 0, irregular = 0;
  for (const g of gaps) {
    if (g >= r.minDays && g <= r.maxDays) inBand++;
    else if ([2, 3].some(k => g >= k * r.minDays && g <= k * r.maxDays)) missing++;
    else irregular++;
  }
  return { inBand, missing, irregular };
}

/** Frecuencia con más intervalos en su franja que cumpla las reglas; null si ninguna. */
export function detectFrequency(gaps: readonly number[], chargeCount: number): { rule: FrequencyRule; check: GapCheck } | null {
  let best: { rule: FrequencyRule; check: GapCheck } | null = null;
  for (const rule of FREQUENCIES) {
    const check = classifyGaps(gaps, rule);
    if (chargeCount < rule.minCharges || check.inBand < rule.minCharges - 1) continue;
    if (check.irregular * 3 > check.inBand + check.irregular) continue;
    if (!best || check.inBand > best.check.inBand) best = { rule, check };
  }
  return best;
}

/** ¿Importes estables entre cobros seguidos? */
export function stableAmounts(cents: readonly number[], variable: boolean): boolean {
  let jumps = 0;
  for (let i = 1; i < cents.length; i++) {
    const hi = Math.max(cents[i], cents[i - 1]), lo = Math.min(cents[i], cents[i - 1]);
    if (variable) { if (hi > lo * 3) return false; continue; }
    if (hi > lo * 2) return false;
    if (hi * 100 > lo * 125) jumps++;
  }
  return jumps <= 1;
}

/** Variación del último cobro frente a los anteriores (ver tipos). */
export function detectVariation(cents: readonly number[], perYear: number, variable: boolean): Variation | null {
  const n = cents.length;
  if (n < 3) return null;
  const window = variable ? 6 : 3;
  const last = cents[n - 1];
  const pct = (ref: number) => Math.round(((last - ref) / ref) * 1000) / 10;
  if (n >= 4) {
    const prev = cents[n - 2];
    const refB = median(cents.slice(Math.max(0, n - 2 - window), n - 2));
    const sameLevel = variable || similarAmounts(prev, last);
    if (isRise(refB, prev) && isRise(refB, last) && sameLevel) {
      const diff = addCents(last, -refB, 'variación');
      return variable
        ? { kind: 'aumento-suministro', referenceCents: refB, lastCents: last, diffCents: diff, pct: pct(refB), annualImpactCents: null }
        : { kind: 'posible-subida-tarifa', referenceCents: refB, lastCents: last, diffCents: diff, pct: pct(refB), annualImpactCents: mulCents(diff, perYear, 'subida anual') };
    }
  }
  const refA = median(cents.slice(Math.max(0, n - 1 - window), n - 1));
  if (isRise(refA, last)) return { kind: 'aumento-importe', referenceCents: refA, lastCents: last, diffCents: addCents(last, -refA, 'variación'), pct: pct(refA), annualImpactCents: null };
  return null;
}

// ---------- Evolución resumida ----------

/** ¿Cambio relevante, al alza o a la baja? Mismos umbrales que los avisos: ≥ 10 % del importe anterior y ≥ 2 €. */
export function isRelevantChange(before: number, after: number): boolean {
  const diff = Math.abs(after - before);
  return before > 0 && diff * 100 >= before * MIN_RISE_PCT && diff >= MIN_RISE_CENTS;
}

/** % de cambio con un decimal (negativo si baja). */
export const changePct = (before: number, after: number): number => Math.round(((after - before) / before) * 1000) / 10;

export type Evolution =
  | { kind: 'igual'; count: number }
  | { kind: 'cambio'; fromCents: number; toCents: number; since: string; relevant: boolean }
  | { kind: 'rango'; minCents: number; maxCents: number; count: number };

/** Resumen de los cobros mostrados: todos iguales, un único cambio de importe o un rango. null con menos de 2 cobros. */
export function summarizeHistory(history: readonly Charge[], variable: boolean): Evolution | null {
  if (history.length < 2) return null;
  const changes = history.flatMap((c, i) => (i > 0 && c.cents !== history[i - 1].cents ? [i] : []));
  if (changes.length === 0) return { kind: 'igual', count: history.length };
  if (changes.length === 1 && !variable) {
    const from = history[changes[0] - 1], to = history[changes[0]];
    return { kind: 'cambio', fromCents: from.cents, toCents: to.cents, since: to.date, relevant: isRelevantChange(from.cents, to.cents) };
  }
  const cents = history.map(c => c.cents);
  return { kind: 'rango', minCents: Math.min(...cents), maxCents: Math.max(...cents), count: history.length };
}

// ---------- Modelo completo ----------

export type ItemStatus = 'sugerida' | 'confirmada' | 'descartada';

export interface RecurringItem {
  key: string;
  label: string;
  category: string;
  frequency: Frequency;
  status: ItemStatus;
  /** false = confirmada que ya no cumple las reglas de detección (se muestra para revisar). */
  patternOk: boolean;
  /** false = sin cobros en más de 2 periodos: no suma en los totales. */
  active: boolean;
  variable: boolean;
  chargeCount: number;
  missingPeriods: number;
  lastCents: number;
  lastDate: string;
  referenceCents: number;     // base del coste estimado (último importe; en Suministros, media de 12 meses)
  monthlyCents: number;
  annualCents: number;
  history: Charge[];          // últimos cobros, del más antiguo al más reciente
  variation: Variation | null;
  duplicates: Duplicate[];    // de los últimos 12 meses
}

export type AlertKind = 'duplicado' | VariationKind;
export interface RecurringAlert { kind: AlertKind; key: string; label: string; date: string; variable: boolean; variation?: Variation; duplicate?: Duplicate }

export interface RecurringModel {
  confirmed: RecurringItem[];
  suggested: RecurringItem[];
  discarded: RecurringItem[];
  alerts: RecurringAlert[];          // máximo MAX_ALERTS
  totalMonthlyCents: number;         // solo confirmadas activas
  totalAnnualCents: number;
  countedInTotals: number;
  ignoredTickets: number;            // no válidos, sin comercio, futuros o importe ≤ 0
}

export const MAX_ALERTS = 3;
const ALERT_ORDER: Record<AlertKind, number> = { 'duplicado': 0, 'posible-subida-tarifa': 1, 'aumento-suministro': 2, 'aumento-importe': 3 };
const toCharge = (t: NormalizedTicket): Charge => ({ date: isoOf(t), cents: t.cents });

function buildItem(
  key: string, list: readonly NormalizedTicket[], shape: SeriesShape, rule: FrequencyRule,
  check: GapCheck, status: ItemStatus, patternOk: boolean, todayOrd: number,
): RecurringItem {
  const { charges } = shape;
  const last = charges[charges.length - 1];
  const category = last.category;
  const variable = VARIABLE_CATEGORIES.has(category);
  const cents = charges.map(c => c.cents);
  let reference = last.cents;
  if (variable) {
    const year = charges.filter(c => todayOrd - ordinalTicket(c) <= 365);
    if (year.length >= 2) reference = Math.round(year.reduce((s, c) => addCents(s, c.cents, 'media'), 0) / year.length);
  }
  const annual = mulCents(reference, rule.perYear, 'coste anual');
  return {
    key, label: last.merchantLabel, category, frequency: rule.id, status, patternOk,
    active: todayOrd - ordinalTicket(last) <= rule.maxDays * 2,
    variable, chargeCount: charges.length, missingPeriods: check.missing,
    lastCents: last.cents, lastDate: isoOf(last), referenceCents: reference,
    monthlyCents: Math.round(annual / 12), annualCents: annual,
    history: charges.slice(-MAX_HISTORY).map(toCharge),
    variation: patternOk ? detectVariation(cents, rule.perYear, variable) : null,
    duplicates: shape.duplicates
      .filter(([, b]) => todayOrd - ordinalTicket(b) <= 365)
      .map(([a, b]) => ({ first: toCharge(a), second: toCharge(b) })),
  };
}

/**
 * Gastos recurrentes a partir de los tickets cargados. Puede lanzar AmountOverflowError (importes imposibles en la
 * app real: el servidor limita cada ticket a < 10 000 000 €).
 */
export function buildRecurring(input: readonly unknown[], today: Date, decisions: Decisions): RecurringModel {
  const { tickets, invalid } = normalizeTickets(input);
  const t0 = parseTicketDate(todayIso(today))!;
  const todayOrd = ordinalOf(t0.year, t0.month, t0.day);
  let ignored = invalid.length;
  const groups = new Map<string, NormalizedTicket[]>();
  for (const t of tickets) {
    const key = recurringKeyOf(t.source.merchant);
    if (!key || t.cents <= 0 || ordinalTicket(t) > todayOrd) { ignored++; continue; }
    const g = groups.get(key);
    if (g) g.push(t); else groups.set(key, [t]);
  }

  const items: RecurringItem[] = [];
  for (const [key, list] of groups) {
    const shape = shapeSeries(list);
    const { charges, duplicates } = shape;
    const decision = decisions.get(key);
    const gaps = charges.slice(1).map((c, i) => ordinalTicket(c) - ordinalTicket(charges[i]));
    const category = charges[charges.length - 1].category;
    const excluded = isExcludedMerchant(key)
      || list.filter(t => EXCLUDED_CATEGORIES.has(t.category)).length * 2 > list.length;
    const found = detectFrequency(gaps, charges.length);
    const detected = !!found && !excluded
      && duplicates.length <= Math.max(1, Math.floor(charges.length / 4))
      && stableAmounts(charges.map(c => c.cents), VARIABLE_CATEGORIES.has(category));

    if (detected && found) {
      const status: ItemStatus = decision?.status ?? 'sugerida';
      const item = buildItem(key, list, shape, found.rule, found.check, status, true, todayOrd);
      if (status === 'sugerida' && !item.active) continue; // patrón antiguo: no se sugiere
      items.push(item);
    } else if (decision && charges.length >= 1) {
      // Decisión guardada de una serie que hoy no cumple las reglas: se mantiene visible con su frecuencia guardada
      const rule = freqRule(decision.frequency);
      items.push(buildItem(key, list, shape, rule, classifyGaps(gaps, rule), decision.status, false, todayOrd));
    }
  }

  const byName = (a: RecurringItem, b: RecurringItem) => b.annualCents - a.annualCents || a.label.localeCompare(b.label, 'es');
  const confirmed = items.filter(i => i.status === 'confirmada').sort(byName);
  const suggested = items.filter(i => i.status === 'sugerida').sort(byName);
  const discarded = items.filter(i => i.status === 'descartada').sort(byName);

  let totalAnnual = 0, counted = 0;
  for (const i of confirmed) if (i.active) { totalAnnual = addCents(totalAnnual, i.annualCents, 'total anual'); counted++; }

  const alerts: RecurringAlert[] = [];
  for (const i of [...confirmed, ...suggested]) {
    for (const d of i.duplicates) alerts.push({ kind: 'duplicado', key: i.key, label: i.label, date: d.second.date, variable: i.variable, duplicate: d });
    if (i.variation && i.active) alerts.push({ kind: i.variation.kind, key: i.key, label: i.label, date: i.lastDate, variable: i.variable, variation: i.variation });
  }
  alerts.sort((a, b) => ALERT_ORDER[a.kind] - ALERT_ORDER[b.kind] || b.date.localeCompare(a.date) || a.label.localeCompare(b.label, 'es'));

  return {
    confirmed, suggested, discarded,
    alerts: alerts.slice(0, MAX_ALERTS),
    totalMonthlyCents: Math.round(totalAnnual / 12), totalAnnualCents: totalAnnual, countedInTotals: counted,
    ignoredTickets: ignored,
  };
}
