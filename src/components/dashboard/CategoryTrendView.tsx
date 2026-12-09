// Evolución del gasto por categorías (Dashboard Analítico V2, fase F3). Gráfico de LÍNEAS, nunca de barras.
// Todos los importes salen del motor validado en F0 (src/lib/analytics.ts): aquí solo se decide qué dibujar.
//
// Criterios:
// - Período: los últimos 12 meses completos dentro del historial y el mes actual HASTA HOY (aparte: punto hueco
//   sin unir a la línea, para no sugerir una caída o subida frente a un mes cerrado). Sin meses anteriores al
//   primer ticket. El primer mes del historial se muestra y se marca («1.er mes»); no se extraen conclusiones.
// - Mes sin registros = hueco en todas las líneas (nunca 0 €). En un mes CON registros, una categoría sin tickets
//   vale 0 €: ese mes sí hay datos y esa categoría no tuvo gasto.
// - 80 % / 90 %: categorías ordenadas por su gasto NETO en el período; solo entran las de neto positivo. El
//   denominador es la suma de los netos positivos (las devoluciones restan dentro de su categoría; una categoría
//   con neto ≤ 0 no aporta gasto y no entra). Se añaden hasta alcanzar o superar el umbral (aritmética entera).
//   En pantalla se rotula «% del gasto positivo», porque ese es el denominador (no el gasto neto total).
// - El estilo (color + trazo + marcador) depende SOLO del nombre de la categoría: tabla fija para las 14 categorías
//   de la aplicación y, para cualquier otra, un hash determinista del nombre. Ni el orden por gasto, ni el filtro,
//   ni las altas, ediciones o borrados cambian la identidad visual de una categoría.
// - Sumas con addCents de F0 (lanza AmountOverflowError fuera del rango exacto); umbral comparado con BigInt.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, ReferenceLine } from 'recharts';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { AmountOverflowError, addCents, buildAnalytics, lastTwelveMonths, type TicketInput } from '../../lib/analytics';
import { formatEuros, type MonthViewTicket } from './MonthView';

// ---------- Modelo (puro) ----------

export type TrendMode = 'total' | '80' | '90' | 'todas';
export const DEFAULT_MODE: TrendMode = '90';

export interface TrendMonth {
  month: string;
  label: string;                       // «nov 26»
  longLabel: string;                   // «noviembre 2026»
  hasRecords: boolean;                 // false = sin registros (hueco, nunca 0 €)
  current: boolean;                    // mes actual, solo hasta hoy
  historyStart: boolean;               // primer mes con registros (puede estar incompleto)
  totalCents: number | null;
  byCategory: Record<string, number>;  // céntimos netos; solo meses con registros
}

export interface TrendCategory { name: string; cents: number }

export interface CategoryTrendModel {
  months: TrendMonth[];
  categories: TrendCategory[];         // todas las del período, de mayor a menor gasto neto
  positiveTotalCents: number;          // denominador de 80 % / 90 %
  totalCents: number;                  // gasto neto del período (línea «Total»)
  futureCount: number;                 // tickets con fecha posterior a hoy (no se incluyen)
  hasData: boolean;
}

const monthDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);

/** Puede lanzar AmountOverflowError (importes fuera del rango exacto). */
export function computeCategoryTrend(tickets: readonly MonthViewTicket[], today: Date): CategoryTrendModel {
  const input: TicketInput[] = tickets.map(t => ({ amount: t.amount, date: t.date, category: t.category, merchant: t.merchant, userName: t.rawUserName ?? null }));
  const a = buildAnalytics(input, today);
  const { complete, current } = lastTwelveMonths(a);
  const summaries = [...complete, current.toDate].filter(s => s.status === 'con-registros' || s.status === 'sin-registros');

  const months: TrendMonth[] = summaries.map(s => {
    const hasRecords = s.status === 'con-registros';
    const byCategory: Record<string, number> = {};
    if (hasRecords) for (const b of s.byCategory) byCategory[b.key as string] = b.cents;
    return {
      month: s.month,
      label: format(monthDate(s.month), 'MMM yy', { locale: es }),
      longLabel: format(monthDate(s.month), 'MMMM yyyy', { locale: es }),
      hasRecords,
      current: s.isCurrent,
      historyStart: s.isHistoryStart,
      totalCents: hasRecords ? s.totalCents : null,
      byCategory,
    };
  });
  const { categories, positiveTotalCents, totalCents } = summarizeCategories(months.map(x => x.byCategory));

  return {
    months,
    categories,
    positiveTotalCents,
    totalCents,
    futureCount: a.afterTodayCount,
    hasData: months.some(m => m.hasRecords),
  };
}

/**
 * Totales del período por categoría (de mayor a menor neto; empate → alfabético), suma de netos positivos y
 * total neto. Todas las sumas con addCents de F0: fuera del rango exacto lanza AmountOverflowError.
 */
export function summarizeCategories(byMonth: readonly Record<string, number>[]): { categories: TrendCategory[]; positiveTotalCents: number; totalCents: number } {
  const totals = new Map<string, number>();
  for (const mo of byMonth) for (const [k, c] of Object.entries(mo)) totals.set(k, addCents(totals.get(k) ?? 0, c, 'categorías'));
  const categories = [...totals.entries()]
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'es'))
    .map(([name, cents]) => ({ name, cents }));
  let positiveTotalCents = 0, totalCents = 0;
  for (const c of categories) {
    if (c.cents > 0) positiveTotalCents = addCents(positiveTotalCents, c.cents, 'gasto positivo');
    totalCents = addCents(totalCents, c.cents, 'total del período');
  }
  return { categories, positiveTotalCents, totalCents };
}

export interface TrendSelection {
  mode: TrendMode;
  series: string[];                    // categorías dibujadas (vacío en modo total)
  coveredCents: number | null;         // gasto que cubren (80 % / 90 %)
  coveragePct: number | null;
}

/**
 * Categorías a dibujar según el modo. 80 % / 90 %: mayor a menor neto positivo hasta alcanzar el umbral.
 * Lanza AmountOverflowError si algún importe no es un entero seguro (nunca devuelve un porcentaje inventado).
 */
export function selectSeries(m: CategoryTrendModel, mode: TrendMode): TrendSelection {
  if (mode === 'total') return { mode, series: [], coveredCents: null, coveragePct: null };
  if (mode === 'todas') return { mode, series: m.categories.map(c => c.name), coveredCents: null, coveragePct: null };
  const threshold = mode === '80' ? 80n : 90n;
  const den = m.positiveTotalCents;
  if (!Number.isSafeInteger(den)) throw new AmountOverflowError('gasto positivo');
  if (den <= 0) return { mode, series: [], coveredCents: null, coveragePct: null };
  const series: string[] = [];
  let acc = 0;
  for (const c of m.categories) {
    if (c.cents <= 0) break;                       // ordenadas: a partir de aquí no hay gasto positivo
    series.push(c.name);
    acc = addCents(acc, c.cents, 'cobertura');     // exacto o error controlado
    if (BigInt(acc) * 100n >= threshold * BigInt(den)) break;   // entero exacto aunque acc × 100 supere 2^53
  }
  return { mode, series, coveredCents: acc, coveragePct: (acc / den) * 100 };
}

// ---------- Presentación ----------

// Paleta categórica validada (8 tonos). La identidad visual de una categoría = color + trazo + marcador, y depende
// solo de su nombre. Un mismo color nunca se repite con el mismo trazo entre las categorías de la aplicación.
const PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export type Marker = 'circle' | 'square' | 'triangle';
export interface SeriesStyle { color: string; dash?: string; marker: Marker }
const VARIANTS: { dash?: string; marker: Marker }[] = [
  { marker: 'circle' },                     // continuo
  { dash: '6 3', marker: 'square' },        // discontinuo
  { dash: '2 2', marker: 'triangle' },      // punteado (categorías fuera de la lista)
];
// Las 14 categorías de la aplicación (api/ocr.ts): [color, variante]. Nombres fijos, no posiciones.
const KNOWN: Record<string, [number, number]> = {
  'Alimentación': [2, 0], 'Restaurantes': [3, 0], 'Transporte': [0, 0], 'Ocio': [6, 0],
  'Suministros': [5, 0], 'Compras': [4, 0], 'Salud': [7, 0], 'Hogar': [1, 0],
  'Viajes': [0, 1], 'Educación': [1, 1], 'Mascotas': [6, 1], 'Seguros': [3, 1], 'Tecnología': [2, 1],
};
export const OTHER_COLOR = '#94a3b8';
export const TOTAL_COLOR = '#334155';
/** Hash FNV-1a (32 bits) del nombre: determinista, sin almacenamiento. */
function nameHash(name: string): number {
  let h = 0x811c9dc5;
  for (const ch of name.normalize('NFC')) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}
export function categoryStyle(name: string): SeriesStyle {
  if (name === 'Otros') return { color: OTHER_COLOR, marker: 'circle' };
  const k = KNOWN[name];
  if (k) return { color: PALETTE[k[0]], ...VARIANTS[k[1]] };
  return { color: PALETTE[nameHash(name) % PALETTE.length], ...VARIANTS[2] };
}

const pctFmt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const axisInt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0, useGrouping: true });
const axisDec = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const VISIBLE_MONTHS = 6;
const CHART_H = 220;
const MARGIN = { top: 12, right: 12, left: 12, bottom: 0 };
const X_H = 34;

/**
 * Escala común EN CÉNTIMOS ENTEROS: 0 incluido, paso «redondo» (1, 2, 2,5, 5 × 10^n) y nunca menor que 1 céntimo,
 * de modo que todas las marcas son importes distintos y exactos. Todo a 0 → escala 0…1 €.
 */
export function niceTicks(cents: readonly number[]): number[] {
  const lo = Math.min(0, ...cents);
  let hi = Math.max(0, ...cents);
  if (hi === lo) hi = lo + 100;
  const raw = (hi - lo) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(f => f * p).find(s => s >= raw && Number.isInteger(s) && s >= 1) ?? 1;
  const first = Math.floor(lo / step), last = Math.ceil(hi / step);
  const ticks: number[] = [];
  for (let i = first; i <= last; i++) ticks.push(i * step);
  return ticks;
}

/** Etiqueta del eje: sin decimales si todos los pasos son euros enteros; si no, con 2 decimales. «−» tipográfico. */
export function axisLabel(cents: number, ticks: readonly number[]): string {
  const whole = ticks.every(t => t % 100 === 0);
  const s = (whole ? axisInt : axisDec).format(Math.abs(cents) / 100);
  return `${cents < 0 ? '\u2212' : ''}${s} €`;
}

const MODES: { id: TrendMode; label: string }[] = [
  { id: 'total', label: 'Total del gasto' },
  { id: '80', label: '80 % del gasto' },
  { id: '90', label: '90 % del gasto' },
  { id: 'todas', label: 'Todas las categorías' },
];

export function TrendPanel({ m, mode, onMode }: { m: CategoryTrendModel; mode: TrendMode; onMode: (x: TrendMode) => void }) {
  const sel = selectSeries(m, mode);
  const [picked, setPicked] = useState<string | null>(null);
  const active = m.months.find(x => x.month === picked) ?? m.months.find(x => x.month === defaultDetailMonth(m.months));
  const cats = new Map(m.categories.map(c => [c.name, c]));
  const lines: LineDef[] = mode === 'total'
    ? [{ key: 'total', name: 'Total', color: TOTAL_COLOR, marker: 'circle', cents: m.totalCents }]
    : sel.series.map(n => ({ key: n, name: n, ...categoryStyle(n), cents: cats.get(n)!.cents }));
  return (
    <div className="space-y-3" data-testid="category-trend" data-mode={mode}>
      <label className="flex items-center justify-between gap-3">
        <span className="text-xs font-bold text-slate-400 uppercase">Mostrar</span>
        <select
          value={mode}
          onChange={e => onMode(e.target.value as TrendMode)}
          data-testid="trend-mode"
          className="min-w-0 py-1.5 px-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-600"
        >
          {MODES.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </label>

      {lines.length === 0 ? (
        <p className="text-sm text-slate-500" data-testid="trend-empty-mode">No hay gasto positivo en el período.</p>
      ) : (
        <>
          <TrendChart months={m.months} lines={lines} active={active?.month ?? null} onActive={setPicked} />
          <ul className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs" data-testid="trend-legend">
            {lines.map(l => (
              <li key={l.key} className="flex items-center gap-1.5 min-w-0" data-series={l.key}>
                <Swatch l={l} />
                <span className="text-slate-600 truncate">{l.name}</span>
                <span className="text-slate-400 whitespace-nowrap">{formatEuros(l.cents)}</span>
              </li>
            ))}
          </ul>
          {active && <MonthDetail mo={active} lines={lines} />}
          {sel.coveragePct !== null && (
            <p className="text-[11px] text-slate-400" data-testid="trend-coverage">
              {sel.series.length === 1 ? '1 categoría' : `${sel.series.length} categorías`} · {pctFmt.format(sel.coveragePct)} % del gasto positivo
            </p>
          )}
        </>
      )}
    </div>
  );
}

type LineDef = { key: string; name: string; cents: number } & SeriesStyle;

/** Marcador de la serie (círculo, cuadrado o triángulo), relleno o hueco. */
function MarkerShape({ x, y, l, r, hollow }: { x: number; y: number; l: SeriesStyle; r: number; hollow?: boolean }) {
  const p = hollow ? { fill: '#fff', stroke: l.color, strokeWidth: 2 } : { fill: l.color };
  if (l.marker === 'square') return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} {...p} />;
  if (l.marker === 'triangle') return <path d={`M${x},${y - r * 1.2}L${x + r * 1.1},${y + r * 0.8}L${x - r * 1.1},${y + r * 0.8}Z`} {...p} />;
  return <circle cx={x} cy={y} r={r} {...p} />;
}

/** Muestra de leyenda: trazo + marcador, igual que en el gráfico. */
function Swatch({ l }: { l: LineDef }) {
  return (
    <svg width="20" height="10" aria-hidden="true" className="shrink-0" data-color={l.color} data-dash={l.dash ?? ''} data-marker={l.marker}>
      <line x1="0" y1="5" x2="20" y2="5" stroke={l.color} strokeWidth="2" strokeDasharray={l.dash} />
      <MarkerShape x={10} y={5} l={l} r={2.5} />
    </svg>
  );
}

const valueOf = (mo: TrendMonth, key: string): number | null =>
  !mo.hasRecords ? null : key === 'total' ? mo.totalCents : (mo.byCategory[key] ?? 0);

/** Mes que se detalla al abrir: el último mes cerrado con registros (o, si no hay, el último con registros). */
export function defaultDetailMonth(months: readonly TrendMonth[]): string | null {
  const closed = [...months].reverse().find(x => x.hasRecords && !x.current);
  return (closed ?? [...months].reverse().find(x => x.hasRecords))?.month ?? null;
}

/** Importes del mes seleccionado, fijos bajo el gráfico (sin ventanas flotantes que tapen las líneas). */
function MonthDetail({ mo, lines }: { mo: TrendMonth; lines: LineDef[] }) {
  const rows = lines.map(l => ({ l, c: valueOf(mo, l.key) })).sort((x, y) => (y.c ?? 0) - (x.c ?? 0));
  return (
    <div className="bg-slate-50 rounded-lg px-3 py-2 text-xs space-y-1" data-testid="trend-detail" data-month={mo.month}>
      <p className="font-bold text-slate-600 capitalize">
        {mo.longLabel}
        {mo.current && <span className="normal-case font-medium text-indigo-600"> · hasta hoy</span>}
        {mo.historyStart && mo.hasRecords && <span className="normal-case font-medium text-amber-700" title="Primer mes del historial: puede no estar completo"> · 1.er mes, puede estar incompleto</span>}
      </p>
      {!mo.hasRecords ? (
        <p className="text-slate-400">Sin registros</p>
      ) : (
        <ul className="space-y-0.5">
          {rows.map(({ l, c }) => (
            <li key={l.key} className="flex items-center justify-between gap-2 min-w-0">
              <span className="flex items-center gap-1 text-slate-500 min-w-0"><Swatch l={l} /><span className="truncate">{l.name}</span></span>
              <span className="font-bold text-slate-700 whitespace-nowrap">{formatEuros(c ?? 0)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TrendChart({ months, lines, active, onActive }: { months: TrendMonth[]; lines: LineDef[]; active: string | null; onActive: (month: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Al abrir (y si cambia el número de meses) se muestran los meses más recientes. No se repite al cambiar el ancho
  // (p. ej. al aparecer o desaparecer la barra vertical cuando cambia el detalle), para no mover lo que se está viendo.
  const measured = width > 0;
  useEffect(() => { const el = ref.current; if (el && measured) el.scrollLeft = el.scrollWidth; }, [measured, months.length]);

  // Meses cerrados en la línea; el mes actual, aparte (marcador hueco, sin unir). Valores en céntimos.
  const data = months.map(mo => {
    const p: Record<string, unknown> = { label: mo.label };
    for (const l of lines) {
      const c = valueOf(mo, l.key);
      p[`c:${l.key}`] = mo.current || c === null ? null : c;
      p[`a:${l.key}`] = mo.current && c !== null ? c : null;
    }
    return p;
  });
  const all = months.flatMap(mo => lines.map(l => valueOf(mo, l.key))).filter((v): v is number => v !== null);
  const ticks = niceTicks(all);
  const [lo, hi] = [ticks[0], ticks[ticks.length - 1]];
  const plotTop = MARGIN.top, plotH = CHART_H - MARGIN.top - MARGIN.bottom - X_H;
  const yOf = (v: number) => plotTop + ((hi - v) / (hi - lo)) * plotH;
  // ~6 meses visibles, sin bajar de 42 px por mes para que las etiquetas no se toquen (≈5 a 360 px)
  const slot = Math.max(42, width > 0 ? width / Math.min(VISIBLE_MONTHS, months.length) : 48);
  const chartWidth = Math.max(width, Math.round(slot * months.length));
  const activeLabel = months.find(x => x.month === active)?.label;

  const tick = (props: any) => {
    const mo = months[props.index];
    if (!mo) return null;
    const sub = mo.current ? 'hasta hoy' : !mo.hasRecords ? 'sin reg.' : mo.historyStart ? '1.er mes' : null;
    const on = mo.month === active;
    return (
      <g transform={`translate(${props.x},${props.y})`} data-tick-month={mo.month}>
        {mo.historyStart && mo.hasRecords && <title>Primer mes del historial: puede no estar completo</title>}
        <text textAnchor="middle" dy={12} fontSize={10} fontWeight={mo.current || on ? 700 : 500} fill={on ? '#0f172a' : mo.current ? '#4f46e5' : '#64748b'}>{mo.label}</text>
        {sub && <text textAnchor="middle" dy={24} fontSize={9} fill={mo.current ? '#4f46e5' : mo.historyStart && mo.hasRecords ? '#b45309' : '#94a3b8'}>{sub}</text>}
      </g>
    );
  };
  // Selección por TOQUE o clic: el mes cuya columna está más cerca del punto tocado. Un arrastre (para desplazar
  // los meses) nunca selecciona: el navegador no emite «click» tras desplazar y, además, se descarta cualquier
  // clic cuyo puntero se haya movido más de 8 px desde que se apoyó.
  const down = useRef<{ x: number; y: number; scroll: number } | null>(null);
  const pick = (e: React.MouseEvent<HTMLDivElement>) => {
    const d = down.current;
    down.current = null;
    if (d && (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || Math.abs(e.currentTarget.scrollLeft - d.scroll) > 8)) return;
    let best: string | null = null, dist = Infinity;
    for (const g of e.currentTarget.querySelectorAll<SVGGElement>('[data-tick-month]')) {
      const r = g.getBoundingClientRect();
      const d = Math.abs(e.clientX - (r.left + r.width / 2));
      if (d < dist) { dist = d; best = g.dataset.tickMonth ?? null; }
    }
    if (best) onActive(best);
  };
  // Teclado: ← → cambian el mes seleccionado (y lo mantienen visible)
  const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = months.findIndex(x => x.month === active);
    const next = months[Math.min(months.length - 1, Math.max(0, (i < 0 ? months.length - 1 : i) + (e.key === 'ArrowRight' ? 1 : -1)))];
    onActive(next.month);
    e.currentTarget.querySelector(`[data-tick-month="${next.month}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  const dot = (l: LineDef, hollow: boolean) => (p: any) => (
    <g key={`${hollow ? 'a' : 'c'}:${l.key}:${p.index}`}>
      {p.cx != null && p.cy != null && p.value != null && <MarkerShape x={p.cx} y={p.cy} l={l} r={hollow ? 3.5 : 2.75} hollow={hollow} />}
    </g>
  );

  return (
    <div className="flex" role="group" aria-label={`Gráfico de líneas de ${months.length} meses: ${lines.map(l => l.name).join(', ')}. Toca un mes para ver sus importes debajo.`}>
      {/* Eje vertical fijo (misma escala que el gráfico): no se desplaza con los meses */}
      <div className="relative shrink-0 w-12" style={{ height: CHART_H }} aria-hidden="true" data-testid="trend-y-axis">
        {ticks.map(t => (
          <span key={t} className="absolute right-1.5 -translate-y-1/2 text-[9px] text-slate-400 whitespace-nowrap" style={{ top: yOf(t) }} data-tick={t}>
            {axisLabel(t, ticks)}
          </span>
        ))}
      </div>
      <div ref={ref} className="flex-1 min-w-0 overflow-x-auto overscroll-x-contain cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-indigo-200 rounded" data-testid="trend-chart"
        tabIndex={0} aria-label="Meses del gráfico: flechas izquierda y derecha para cambiar de mes" onKeyDown={key}
        onPointerDown={e => { down.current = { x: e.clientX, y: e.clientY, scroll: e.currentTarget.scrollLeft }; }} onClick={pick}>
        {width > 0 && (
          <LineChart width={chartWidth} height={CHART_H} data={data} margin={MARGIN} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="#f1f5f9" />
            <XAxis dataKey="label" interval={0} tickLine={false} height={X_H} tick={tick} axisLine={{ stroke: '#e2e8f0' }} padding={{ left: 20, right: 24 }} />
            <YAxis hide domain={[lo, hi]} ticks={ticks} />
            {activeLabel !== undefined && <ReferenceLine x={activeLabel} stroke="#94a3b8" strokeDasharray="3 3" />}
            {lines.map(l => (
              <Line key={`c:${l.key}`} dataKey={`c:${l.key}`} name={l.name} stroke={l.color} strokeWidth={2} strokeDasharray={l.dash}
                dot={dot(l, false)} activeDot={false} connectNulls={false} isAnimationActive={false} />
            ))}
            {lines.map(l => (
              <Line key={`a:${l.key}`} dataKey={`a:${l.key}`} name={l.name} stroke="none" legendType="none"
                dot={dot(l, true)} activeDot={false} isAnimationActive={false} />
            ))}
          </LineChart>
        )}
      </div>
    </div>
  );
}

export default function CategoryTrendView({ tickets, today }: { tickets: readonly MonthViewTicket[]; today?: Date }) {
  const [mode, setMode] = useState<TrendMode>(DEFAULT_MODE);
  const now = today ?? new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const result = useMemo(() => {
    try {
      const model = computeCategoryTrend(tickets, now);
      selectSeries(model, '80'); selectSeries(model, '90');   // valida la cobertura aquí: un desbordamiento → estado de error
      return { model };
    } catch (e) {
      console.error('[Categorías]', e);
      return { error: e instanceof AmountOverflowError ? 'overflow' as const : 'other' as const };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, dayKey]);

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border space-y-4" data-testid="category-trend-view">
      <h2 className="font-bold">Gasto por categorías</h2>
      {'error' in result ? (
        <p className="text-sm text-slate-500" role="alert">
          {result.error === 'overflow' ? 'Hay importes fuera del rango que la aplicación puede sumar con exactitud.' : 'No se ha podido calcular la evolución por categorías.'}
        </p>
      ) : !result.model.hasData ? (
        <p className="text-sm text-slate-500" data-testid="trend-empty">Aún no hay gastos hasta hoy para mostrar.</p>
      ) : (
        <TrendPanel m={result.model} mode={mode} onMode={setMode} />
      )}
      {'model' in result && result.model.futureCount > 0 && (
        <p className="text-[11px] text-slate-400" data-testid="trend-future">
          {result.model.futureCount === 1 ? '1 ticket con fecha posterior a hoy no se incluye.' : `${result.model.futureCount} tickets con fecha posterior a hoy no se incluyen.`}
        </p>
      )}
    </div>
  );
}
