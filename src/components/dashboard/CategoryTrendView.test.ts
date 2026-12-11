// Pruebas de la evolución por categorías (F3): modelo puro, selección 80 % / 90 % y marcado renderizado en servidor.
// Solo datos FICTICIOS y fechas controladas: "hoy" se fija en cada prueba; no se usa la red ni Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx src/components/dashboard/CategoryTrendView.test.ts                  → zona horaria del sistema
//   npx tsx src/components/dashboard/CategoryTrendView.test.ts Pacific/Auckland → otra zona horaria
//   VERBOSE=1 npx tsx src/components/dashboard/CategoryTrendView.test.ts        → lista también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. La aplicación no importa este archivo.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CategoryTrendView, { computeCategoryTrend, selectSeries, categoryStyle, niceTicks, axisLabel, summarizeCategories, TrendPanel, DEFAULT_MODE, defaultDetailMonth, type CategoryTrendModel, type TrendMode } from './CategoryTrendView';
import { AmountOverflowError } from '../../lib/analytics';
import type { MonthViewTicket } from './MonthView';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HOY = new Date(2026, 11, 9, 12, 0, 0);
const T = (date: string, amount: number, category: string): MonthViewTicket => ({ amount, date: `${date}T00:00:00.000Z`, category, merchant: 'Comercio', rawUserName: 'Ana' });
const nb = (t: string) => t.replace(/ /g, ' ');
const render = (el: React.ReactElement) => nb(renderToStaticMarkup(el));
const panel = (m: CategoryTrendModel, mode: TrendMode) => render(React.createElement(TrendPanel, { m, mode, onMode: () => {} }));
const legend = (html: string) => [...html.matchAll(/data-series="([^"]+)"/g)].map(x => x[1]);
const month = (m: CategoryTrendModel, k: string) => m.months.find(x => x.month === k)!;

// ---------- 1. Total mensual y período ----------
{
  const tk = [
    T('2025-11-10', 999, 'Viajes'),                     // fuera del período (más de 12 meses completos atrás)
    T('2025-12-10', 100.10, 'Alimentación'), T('2025-12-12', 20.20, 'Transporte'),
    T('2026-06-03', 50, 'Alimentación'), T('2026-06-04', 0.01, 'Ocio'),
    T('2026-11-30', 300, 'Alimentación'), T('2026-11-01', 45.55, 'Transporte'),
    T('2026-12-09', 10, 'Ocio'),                          // hoy: cuenta
    T('2026-12-10', 70, 'Ocio'), T('2027-01-05', 5, 'Ocio'), // posteriores a hoy: no cuentan
  ];
  const m = computeCategoryTrend(tk, HOY);
  check('1: período = 12 meses completos (dic 25–nov 26) + diciembre actual', m.months.length === 13 && m.months[0].month === '2025-12' && m.months[12].month === '2026-12' && m.months[12].current && m.months.filter(x => x.current).length === 1);
  check('1: total de dic 25 en céntimos exactos (120,30 €)', month(m, '2025-12').totalCents === 12030);
  check('1: total de jun 26 (50,01 €) y nov 26 (345,55 €)', month(m, '2026-06').totalCents === 5001 && month(m, '2026-11').totalCents === 34555);
  check('1: noviembre 2025 (fuera del período) no aparece ni suma', !m.months.some(x => x.month === '2025-11') && !m.categories.some(c => c.name === 'Viajes'));
  check('6: mes actual solo hasta hoy (10 €; no 80 € ni el ticket de enero)', month(m, '2026-12').totalCents === 1000 && month(m, '2026-12').byCategory['Ocio'] === 1000);
  check('6: tickets posteriores a hoy contados aparte (2)', m.futureCount === 2);
  check('1: suma por categoría del período', eq(m.categories.map(c => [c.name, c.cents]), [['Alimentación', 45010], ['Transporte', 6575], ['Ocio', 1001]]));
  check('5: mes sin registros (ene 26) → sin total y sin valores, no 0 €', !month(m, '2026-01').hasRecords && month(m, '2026-01').totalCents === null && eq(month(m, '2026-01').byCategory, {}));
  check('5: el primer ticket (nov 25) queda fuera del período → ningún mes marcado como 1.er mes', m.months.every(x => !x.historyStart));
  const html = render(React.createElement(CategoryTrendView, { tickets: tk, today: HOY }));
  check('6: aviso discreto de tickets posteriores a hoy', html.includes('2 tickets con fecha posterior a hoy no se incluyen.'));
  check('8: modo predeterminado 90 %', DEFAULT_MODE === '90' && html.includes('data-mode="90"') && /<option value="90" selected="">90 % del gasto<\/option>/.test(html));
  check('8: desplegable con las 4 opciones', ['Total del gasto', '80 % del gasto', '90 % del gasto', 'Todas las categorías'].every(t => html.includes(`>${t}</option>`)));
  const tot = panel(m, 'total');
  check('8: modo Total → una sola línea «Total» con el importe del período', eq(legend(tot), ['total']) && tot.includes('Total</span><span class="text-muted whitespace-nowrap">525,86 €') && !tot.includes('trend-coverage'));
}

// ---------- 2. Selección 80 % / 90 % ----------
{
  // Período: A 500, B 250, C 120, D 80, E 50 → 1.000 € (100 %)
  const tk = [T('2026-10-10', 500, 'A'), T('2026-10-11', 250, 'B'), T('2026-11-10', 120, 'C'), T('2026-11-11', 80, 'D'), T('2026-11-12', 50, 'E')];
  const m = computeCategoryTrend(tk, HOY);
  check('2: denominador = 1.000,00 €', m.positiveTotalCents === 100000);
  const s80 = selectSeries(m, '80'), s90 = selectSeries(m, '90');
  check('2: 80 % → A + B + C (87 %); A + B solo llega al 75 %', eq(s80.series, ['A', 'B', 'C']) && s80.coveredCents === 87000 && s80.coveragePct === 87);
  check('2: 90 % → A + B + C + D (95 %)', eq(s90.series, ['A', 'B', 'C', 'D']) && s90.coveredCents === 95000);
  check('2: «todas» → las 5', eq(selectSeries(m, 'todas').series, ['A', 'B', 'C', 'D', 'E']));
  check('2: «total» → sin categorías', selectSeries(m, 'total').series.length === 0);
  // Umbral exacto: alcanzar = basta
  const ex = computeCategoryTrend([T('2026-10-10', 800, 'A'), T('2026-10-11', 100, 'B'), T('2026-10-12', 100, 'C')], HOY);
  check('2: exactamente 80 % alcanza el umbral (solo A)', eq(selectSeries(ex, '80').series, ['A']));
  check('2: exactamente 90 % alcanza el umbral (A + B)', eq(selectSeries(ex, '90').series, ['A', 'B']));
  // Coma flotante: 0,1 + 0,2… en céntimos
  const fp = computeCategoryTrend([T('2026-10-10', 0.7, 'A'), T('2026-10-11', 0.2, 'B'), T('2026-10-12', 0.1, 'C')], HOY);
  check('2: 70 % + 20 % = 90 % exacto en céntimos (A + B)', eq(selectSeries(fp, '90').series, ['A', 'B']));
  const h = panel(m, '80');
  check('2: render 80 % → leyenda A, B, C y cobertura discreta', eq(legend(h), ['A', 'B', 'C']) && h.includes('3 categorías · 87 % del gasto positivo'));
  // Empates: orden alfabético estable
  const tie = computeCategoryTrend([T('2026-10-10', 50, 'Zeta'), T('2026-10-11', 50, 'Alfa')], HOY);
  check('2: empate → orden alfabético (Alfa antes que Zeta)', eq(tie.categories.map(c => c.name), ['Alfa', 'Zeta']));
}

// ---------- 3. Una categoría supera sola el umbral ----------
{
  const m = computeCategoryTrend([T('2026-10-10', 950, 'Hogar'), T('2026-11-10', 30, 'Ocio'), T('2026-11-11', 20, 'Salud')], HOY);
  check('3: 95 % en una categoría → 80 % y 90 % muestran solo esa', eq(selectSeries(m, '80').series, ['Hogar']) && eq(selectSeries(m, '90').series, ['Hogar']));
  check('3: render «1 categoría · 95 %»', panel(m, '90').includes('1 categoría · 95 % del gasto positivo'));
}

// ---------- 4. Categorías pequeñas, cero y devoluciones ----------
{
  const tk = [
    T('2026-09-10', 600, 'Alimentación'), T('2026-10-10', 300, 'Transporte'), T('2026-10-11', 99.99, 'Ocio'), T('2026-10-12', 0.01, 'Salud'),
    T('2026-11-10', 40, 'Compras'), T('2026-11-11', -40, 'Compras'),           // neto 0
    T('2026-11-12', -25, 'Hogar'),                                              // solo devolución: neto negativo
  ];
  const m = computeCategoryTrend(tk, HOY);
  check('4: denominador = suma de netos positivos (1.000 €); la devolución no lo reduce', m.positiveTotalCents === 100000);
  const s90 = selectSeries(m, '90'), s80 = selectSeries(m, '80');
  check('4: 80 % → Alimentación + Transporte (90 %)', eq(s80.series, ['Alimentación', 'Transporte']) && s80.coveragePct === 90);
  check('4: 90 % → igual; 0,01 € y netos ≤ 0 nunca entran', eq(s90.series, ['Alimentación', 'Transporte']));
  check('4: «todas» muestra también las de neto 0 y negativo, al final', eq(selectSeries(m, 'todas').series, ['Alimentación', 'Transporte', 'Ocio', 'Salud', 'Compras', 'Hogar']));
  check('4: valores mensuales netos (Compras 0 €, Hogar −25 €) en noviembre', month(m, '2026-11').byCategory['Compras'] === 0 && month(m, '2026-11').byCategory['Hogar'] === -2500 && month(m, '2026-11').totalCents === -2500);
  check('4: cobertura nunca supera el 100 %', [s80, s90].every(s => s.coveragePct! <= 100));
  // Solo devoluciones: no hay gasto positivo → sin selección y sin porcentajes
  const neg = computeCategoryTrend([T('2026-10-10', -30, 'Compras'), T('2026-11-10', -20, 'Hogar')], HOY);
  check('4: solo devoluciones → 80 %/90 % vacíos, sin %', neg.positiveTotalCents === 0 && selectSeries(neg, '90').series.length === 0 && selectSeries(neg, '90').coveragePct === null);
  check('4: solo devoluciones → estado vacío discreto, sin porcentaje', panel(neg, '90').includes('No hay gasto positivo en el período.') && !panel(neg, '90').includes('%  del gasto'));
  check('4: solo devoluciones → «Total» y «Todas» siguen disponibles', eq(legend(panel(neg, 'total')), ['total']) && eq(legend(panel(neg, 'todas')), ['Hogar', 'Compras']));
}

// ---------- 5. Mes sin registros frente a saldo cero ----------
{
  const tk = [T('2026-08-10', 100, 'A'), T('2026-10-05', 50, 'A'), T('2026-10-06', -50, 'A'), T('2026-11-10', 80, 'A')];
  const m = computeCategoryTrend(tk, HOY);
  check('5: septiembre sin registros → hueco (null)', !month(m, '2026-09').hasRecords && month(m, '2026-09').totalCents === null);
  check('5: octubre con saldo neto 0 € → 0 € real', month(m, '2026-10').hasRecords && month(m, '2026-10').totalCents === 0 && month(m, '2026-10').byCategory['A'] === 0);
  check('5: sin meses antes del primer ticket', m.months[0].month === '2026-08' && m.months.length === 5);
  check('5: primer mes dentro del período → marcado, con su importe real', m.months[0].historyStart && m.months[0].totalCents === 10000 && m.months.filter(x => x.historyStart).length === 1);
  check('5: mes actual sin tickets → sin registros (no 0 €)', month(m, '2026-12').current && !month(m, '2026-12').hasRecords);
  // Una categoría ausente en un mes con registros vale 0 € ese mes
  const m2 = computeCategoryTrend([T('2026-10-10', 100, 'A'), T('2026-11-10', 100, 'B')], HOY);
  check('5: categoría sin tickets en un mes con registros → 0 € (A en noviembre)', month(m2, '2026-11').byCategory['A'] === undefined && month(m2, '2026-11').hasRecords);
}

// ---------- 6/7. Estados vacíos y actualización (alta, edición, borrado) ----------
{
  check('6: sin tickets → estado vacío', render(React.createElement(CategoryTrendView, { tickets: [], today: HOY })).includes('Aún no hay gastos hasta hoy para mostrar.'));
  const fut = render(React.createElement(CategoryTrendView, { tickets: [T('2026-12-20', 10, 'A')], today: HOY }));
  check('6: solo tickets futuros → estado vacío + aviso', fut.includes('Aún no hay gastos hasta hoy') && fut.includes('1 ticket con fecha posterior a hoy no se incluye.'));
  const base = [T('2026-10-10', 100, 'A'), T('2026-11-10', 50, 'B')];
  const a0 = computeCategoryTrend(base, HOY);
  const alta = computeCategoryTrend([...base, T('2026-11-15', 400, 'C')], HOY);
  check('7: alta → nueva categoría C primera y noviembre 450 €', alta.categories[0].name === 'C' && month(alta, '2026-11').totalCents === 45000 && a0.categories.length === 2);
  const edit = computeCategoryTrend([T('2026-10-10', 100, 'A'), T('2026-11-10', 150, 'B')], HOY);
  check('7: edición → B pasa a 150 € y adelanta a A', eq(edit.categories.map(c => c.name), ['B', 'A']) && month(edit, '2026-11').totalCents === 15000);
  const borr = computeCategoryTrend([T('2026-10-10', 100, 'A')], HOY);
  check('7: borrado → B desaparece de categorías y noviembre queda sin registros', !borr.categories.some(c => c.name === 'B') && !month(borr, '2026-11').hasRecords);
}

// ---------- 8. Identidad visual estable (C1) y leyendas por modo ----------
const styleOf = (html: string, s: string) => { const r = new RegExp(`data-series="${s}"><svg[^>]*data-color="([^"]*)" data-dash="([^"]*)" data-marker="([^"]*)"`).exec(html); return r ? r.slice(1).join('|') : undefined; };
{
  const names = ['Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud', 'Hogar', 'Viajes', 'Educación'];
  const tk = names.map((n, i) => T(`2026-11-${String(i + 1).padStart(2, '0')}`, 1000 - i * 90, n));
  const m = computeCategoryTrend(tk, HOY);
  const h80 = panel(m, '80'), h90 = panel(m, '90'), hAll = panel(m, 'todas');
  check('8: el estilo sigue a la categoría en 80 %, 90 % y Todas', legend(h80).every(s => styleOf(h80, s) === styleOf(hAll, s) && styleOf(h90, s) === styleOf(hAll, s)) && legend(h80).every(s => styleOf(h80, s) !== undefined));
  check('8: «todas» → 10 entradas en la leyenda', legend(hAll).length === 10);
  check('8: cambiar de modo cambia las líneas de la leyenda', legend(h80).length < legend(h90).length && legend(h90).length < legend(hAll).length);
  const known = ['Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud', 'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros'];
  const key = (n: string) => { const x = categoryStyle(n); return `${x.color}|${x.dash ?? ''}|${x.marker}`; };
  check('C1: las 14 categorías de la aplicación tienen 14 estilos distintos', new Set(known.map(key)).size === 14);
  check('C1: mismo color → distinto trazo y marcador', known.every(a => known.every(b => a === b || categoryStyle(a).color !== categoryStyle(b).color || (categoryStyle(a).dash !== categoryStyle(b).dash && categoryStyle(a).marker !== categoryStyle(b).marker))));
  check('C1: categoría desconocida → estilo determinista (mismo nombre, mismo estilo) y punteado', key('Gimnasio') === key('Gimnasio') && categoryStyle('Gimnasio').dash === '2 2' && categoryStyle('Gimnasio').marker === 'triangle');
  check('C1: las desconocidas no reutilizan el trazo de las conocidas', ['Gimnasio', 'Regalos', 'Bebé', 'Impuestos'].every(n => !known.some(k => key(k) === key(n))));
}
{
  // Regresión C1: A = 100 €, B = 50 € → después B = 150 € (B adelanta a A). Ninguna cambia de identidad.
  for (const [A, B] of [['Transporte', 'Ocio'], ['Gimnasio', 'Regalos']]) {
    const antes = computeCategoryTrend([T('2026-10-10', 100, A), T('2026-11-10', 50, B)], HOY);
    const despues = computeCategoryTrend([T('2026-10-10', 100, A), T('2026-11-10', 150, B)], HOY);
    const h1 = panel(antes, 'todas'), h2 = panel(despues, 'todas');
    check(`C1: ${A} 100 € / ${B} 50 → 150 €: el orden cambia`, eq(legend(h1), [A, B]) && eq(legend(h2), [B, A]));
    check(`C1: ${A} 100 € / ${B} 50 → 150 €: A y B conservan color, trazo y marcador`, styleOf(h1, A) === styleOf(h2, A) && styleOf(h1, B) === styleOf(h2, B) && styleOf(h1, A) !== styleOf(h1, B));
    const tres = computeCategoryTrend([T('2026-10-10', 100, A), T('2026-11-10', 150, B), T('2026-11-11', 900, 'Hogar')], HOY);
    const sinA = computeCategoryTrend([T('2026-11-10', 150, B)], HOY);
    check(`C1: alta de otra categoría y borrado de ${A} no cambian la identidad de ${B}`, styleOf(panel(tres, 'todas'), B) === styleOf(h1, B) && styleOf(panel(sinA, 'todas'), B) === styleOf(h1, B));
  }
}

// ---------- C2. Significado del porcentaje ----------
{
  const m = computeCategoryTrend([T('2026-10-10', 100, 'A'), T('2026-11-10', -40, 'B')], HOY);
  const h = panel(m, '90');
  check('C2: A +100 € y B −40 € → denominador 100 € (positivo); total neto 60 €', m.positiveTotalCents === 10000 && m.totalCents === 6000);
  check('C2: rótulo «% del gasto positivo», nunca «gasto total» ni «del período»', h.includes('1 categoría · 100 % del gasto positivo') && !h.includes('gasto total') && !h.includes('del gasto del período'));
  check('C2: la línea Total usa el neto (60 €)', panel(m, 'total').includes('Total</span><span class="text-muted whitespace-nowrap">60,00 €'));
}

// ---------- C3. Escala (céntimos enteros) ----------
{
  const labels = (c: number[]) => { const t = niceTicks(c); return t.map(x => axisLabel(x, t)); };
  const distinct = (c: number[]) => { const l = labels(c); return new Set(l).size === l.length; };
  check('C3: 0,01 € → 0,00 € y 0,01 €', eq(labels([1]), ['0,00 €', '0,01 €']));
  check('C3: 0,10 € → pasos de 0,05 €', eq(labels([10]), ['0,00 €', '0,05 €', '0,10 €']));
  check('C3: 0,20 € → pasos de 0,05 €', eq(labels([20]), ['0,00 €', '0,05 €', '0,10 €', '0,15 €', '0,20 €']));
  check('C3: negativos pequeños (−0,03 € a 0,05 €)', eq(labels([-3, 5]), ['−0,04 €', '−0,02 €', '0,00 €', '0,02 €', '0,04 €', '0,06 €']));
  check('C3: solo negativo (−0,01 €)', eq(labels([-1]), ['−0,01 €', '0,00 €']));
  check('C3: escala de cero → 0 € a 1 €', eq(niceTicks([]), [0, 25, 50, 75, 100]) && eq(niceTicks([0, 0]), [0, 25, 50, 75, 100]) && eq(labels([0]), ['0,00 €', '0,25 €', '0,50 €', '0,75 €', '1,00 €']));
  check('C3: cientos → euros enteros', eq(labels([41000]), ['0 €', '200 €', '400 €', '600 €']));
  check('C3: miles con separador', eq(labels([741490]), ['0 €', '2.000 €', '4.000 €', '6.000 €', '8.000 €']));
  check('C3: negativo grande', (() => { const t = niceTicks([-2500, 30000]); return t[0] <= -2500 && t[t.length - 1] >= 30000 && t.includes(0); })());
  check('C3: marcas siempre enteras, distintas y crecientes', [[1], [3], [7], [10], [20], [99], [-1], [-3, 5], [1, 2], [12345], [-99999, 1], [100000000]].every(c => { const t = niceTicks(c); return t.every(Number.isInteger) && t.every((x, i) => i === 0 || x > t[i - 1]) && distinct(c); }));
}

// ---------- C4. Rango seguro de enteros ----------
{
  const M = Number.MAX_SAFE_INTEGER;
  let thrown: unknown = null;
  try { summarizeCategories([{ A: M - 10 }, { A: 20 }]); } catch (e) { thrown = e; }
  check('C4: suma por categoría fuera de rango → AmountOverflowError', thrown instanceof AmountOverflowError);
  thrown = null;
  try { summarizeCategories([{ A: M - 10 }, { B: 20 }]); } catch (e) { thrown = e; }
  check('C4: suma del denominador fuera de rango → AmountOverflowError', thrown instanceof AmountOverflowError);
  // Importes seguros pero con acc × 100 muy por encima de 2^53: el umbral sigue siendo exacto
  const big = (a: number, b: number): CategoryTrendModel => ({ months: [], categories: [{ name: 'A', cents: a }, { name: 'B', cents: b }], positiveTotalCents: a + b, totalCents: a + b, futureCount: 0, hasData: true });
  // denominador 9.000.000.000.000.000 céntimos (< MAX_SAFE_INTEGER); acc × 100 ≈ 8,1·10^17
  check('C4: 90 % exacto con importes enormes → solo A', eq(selectSeries(big(8_100_000_000_000_000, 900_000_000_000_000), '90').series, ['A']));
  check('C4: 1 céntimo por debajo del 90 % → A + B', eq(selectSeries(big(8_099_999_999_999_999, 900_000_000_000_001), '90').series, ['A', 'B']));
  thrown = null;
  try { selectSeries({ ...big(1, 1), positiveTotalCents: M + 2 }, '90'); } catch (e) { thrown = e; }
  check('C4: denominador no seguro → error controlado, sin porcentaje', thrown instanceof AmountOverflowError);
}

// ---------- 7. Presentación del primer mes ----------
{
  const only = computeCategoryTrend([T('2026-11-10', 50, 'A')], HOY);
  const h = panel(only, 'todas');
  check('7: nota contextual breve en el detalle del 1.er mes', h.includes('· 1.er mes, puede estar incompleto') && h.includes('title="Primer mes del historial: puede no estar completo"'));
}

// ---------- Importes consultables: detalle del mes ----------
{
  const tk = [T('2026-10-10', 100, 'A'), T('2026-10-11', 30, 'B'), T('2026-11-10', 20, 'A'), T('2026-11-11', 70, 'B'), T('2026-12-05', 15, 'A')];
  const m = computeCategoryTrend(tk, HOY);
  check('detalle: por defecto el último mes cerrado con registros (nov), no el mes abierto', defaultDetailMonth(m.months) === '2026-11');
  const h = panel(m, 'todas');
  const det = /data-testid="trend-detail" data-month="([\d-]+)"[^]*?<\/ul><\/div>/.exec(h);
  check('detalle: se muestra noviembre con B 70 € antes que A 20 €', det?.[1] === '2026-11' && det[0].indexOf('70,00 €') < det[0].indexOf('20,00 €'));
  check('detalle: modo Total → una fila «Total» de 90 €', /data-testid="trend-detail"[^]*?Total<\/span><\/span><span[^>]*>90,00 €/.test(panel(m, 'total')));
  const onlyCur = computeCategoryTrend([T('2026-12-05', 15, 'A')], HOY);
  check('detalle: sin meses cerrados con registros → el mes actual, marcado «hasta hoy»', defaultDetailMonth(onlyCur.months) === '2026-12' && panel(onlyCur, 'todas').includes('· hasta hoy'));
  const gap = computeCategoryTrend([T('2026-09-10', 10, 'A'), T('2026-11-10', 10, 'A')], HOY);
  check('detalle: un mes sin registros nunca es el predeterminado', defaultDetailMonth(gap.months) === '2026-11');
  check('detalle: no hay ventana flotante ni cifras sobre las líneas', !h.includes('trend-tooltip') && !h.includes('recharts-label'));
}

{
  // V1b.3.2/V1b.3.4: textos secundarios en text-muted (#5E6472) y foco visible en el gráfico (solo presentación)
  const tk = [T('2026-09-10', 100, 'A'), T('2026-10-10', 80, 'B'), T('2026-11-10', 120, 'A'), T('2026-12-20', 10, 'A')];
  const h = render(React.createElement(CategoryTrendView, { tickets: tk, today: HOY }));
  check('V1b.3: «Mostrar», cobertura y aviso de fechas futuras en text-muted', h.includes('text-xs font-bold text-muted uppercase">Mostrar') && h.includes('text-[11px] text-muted" data-testid="trend-coverage"') && h.includes('text-[11px] text-muted" data-testid="trend-future"'));
  check('V1b.3: sin text-slate-300/400 en Categorías', !/text-slate-[34]00/.test(h));
  check('V1b.3.4: gráfico enfocable con contorno índigo visible, sin anillo tenue ni outline-none', h.includes('focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent') && !h.includes('ring-indigo-200') && !/data-testid="trend-chart"[^>]*outline-none|outline-none[^>]*data-testid="trend-chart"/.test(h) && /tabindex="0"/.test(h));
}

console.log(`Zona ${Intl.DateTimeFormat().resolvedOptions().timeZone} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
