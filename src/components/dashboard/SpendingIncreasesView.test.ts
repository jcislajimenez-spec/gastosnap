// Pruebas de «Aumentos de gasto» (F5): ventanas, comparabilidad, umbral, devoluciones, observaciones relacionadas
// y ausencia de doble contabilización. Solo datos FICTICIOS; "hoy" fijo; sin red ni Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx src/components/dashboard/SpendingIncreasesView.test.ts                  → zona horaria del sistema
//   npx tsx src/components/dashboard/SpendingIncreasesView.test.ts Pacific/Auckland → otra zona horaria
//   VERBOSE=1 npx tsx src/components/dashboard/SpendingIncreasesView.test.ts        → lista también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. La aplicación no importa este archivo.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SpendingIncreasesView, { computeIncreases, selectObservations, monthly, blockLabel, IncreasesPanel, MIN_BLOCK_CENTS, type IncreasesModel, type Observation } from './SpendingIncreasesView';
import { AmountOverflowError, type NormalizedTicket } from '../../lib/analytics';
import type { MonthViewTicket } from './MonthView';

if (process.argv[2]) process.env.TZ = process.argv[2];
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HOY = new Date(2026, 11, 10, 12, 0, 0);
const T = (date: string, amount: number, category: string, merchant = 'Comercio'): MonthViewTicket => ({ amount, date: `${date}T00:00:00.000Z`, category, merchant, rawUserName: 'Ana' });
const PREV = ['2026-06', '2026-07', '2026-08'], REC = ['2026-09', '2026-10', '2026-11'];
// Fondo estable: un ticket de 50 € en cada mes de mayo a noviembre (el historial empieza en mayo, fuera de la ventana)
const base = (skip: string[] = [], from = 5) => Array.from({ length: 12 - from }, (_, i) => `2026-${String(from + i).padStart(2, '0')}`)
  .filter(m => !skip.includes(m)).map(m => T(`${m}-01`, 50, 'Base', 'Fondo'));
// Importe mensual igual en cada mes de un bloque
const each = (months: string[], amount: number, category: string, merchant: string) => months.map(m => T(`${m}-15`, amount, category, merchant));
const ok = (m: IncreasesModel) => { if (m.status !== 'ok') throw new Error(`esperado ok: ${JSON.stringify(m)}`); return m.observations; };
const nb = (t: string) => t.replace(/ /g, ' ');
const panel = (m: IncreasesModel) => nb(renderToStaticMarkup(React.createElement(IncreasesPanel, { m })));
const find = (obs: Observation[], key: string) => obs.find(o => o.key === key);

// ---------- 1. Ventanas exactas ----------
{
  const m = computeIncreases([...base(), T('2026-12-05', 900, 'Viajes', 'Renfe'), T('2026-12-20', 900, 'Viajes', 'Renfe'), T('2027-01-02', 900, 'Viajes', 'Renfe')], HOY);
  check('1: anterior = jun–ago 2026, reciente = sep–nov 2026', eq(m.previous, PREV) && eq(m.recent, REC));
  check('1: el mes actual y las fechas futuras no cuentan (sin aumentos)', m.status === 'ok' && m.observations.length === 0);
  check('1: rótulo breve de ventanas', panel(m).includes('sep–nov 2026 frente a jun–ago 2026 · media mensual'));
  check('1: rótulo entre años', blockLabel(['2025-11', '2025-12', '2026-01']) === 'nov 2025–ene 2026');
  const jan = computeIncreases([], new Date(2027, 0, 15));
  check('1: en enero de 2027 → jul–sep frente a oct–dic 2026', eq(jan.previous, ['2026-07', '2026-08', '2026-09']) && eq(jan.recent, ['2026-10', '2026-11', '2026-12']));
}

// ---------- 2/3/4. Historial insuficiente, primer mes y meses sin registros ----------
{
  const reason = (m: IncreasesModel) => (m.status === 'insuficiente' ? m.reason : 'ok');
  check('2: sin tickets → insuficiente', reason(computeIncreases([], HOY)) === 'no-comparable');
  check('2: historial desde septiembre → insuficiente (meses antes del historial)', reason(computeIncreases(base([], 9), HOY)) === 'no-comparable');
  check('3: primer mes (junio) dentro de la ventana → insuficiente', reason(computeIncreases(base([], 6), HOY)) === 'inicio-historial');
  check('3: primer mes (mayo) fuera de la ventana → comparable', reason(computeIncreases(base([], 5), HOY)) === 'ok');
  check('3: primer mes muy anterior → comparable', reason(computeIncreases([T('2024-03-01', 10, 'Base', 'Fondo'), ...base()], HOY)) === 'ok');
  check('4: un mes sin registros (julio) → insuficiente', reason(computeIncreases(base(['2026-07']), HOY)) === 'mes-sin-registros');
  check('4: mes reciente sin registros (octubre) → insuficiente', reason(computeIncreases(base(['2026-10']), HOY)) === 'mes-sin-registros');
  const h = panel(computeIncreases(base(['2026-07']), HOY));
  check('2: estado breve «Datos insuficientes para comparar»', h.includes('>Datos insuficientes para comparar<') && !h.includes('<ol'));
  check('4: un mes con saldo neto 0 € (con registros) sí es comparable', reason(computeIncreases([...base(['2026-07']), T('2026-07-03', 20, 'Base', 'Fondo'), T('2026-07-04', -20, 'Base', 'Fondo')], HOY)) === 'ok');
}

// ---------- 5. Umbral exacto de 10 €/mes ----------
{
  const at = (prevBlock: number, recBlock: number) => ok(computeIncreases([...base(), T('2026-06-10', prevBlock, 'Ocio', 'Cine'), T('2026-09-10', recBlock, 'Ocio', 'Cine')], HOY));
  check('5: +30,00 € en el bloque (10,00 €/mes) → se muestra', find(at(100, 130), 'Ocio')?.diffCents === 3000 && MIN_BLOCK_CENTS === 3000);
  check('5: +29,99 € en el bloque (9,9967 €/mes) → no se muestra', at(100, 129.99).length === 0);
  check('5: +30,01 € → se muestra y redondea a 10,00 €/mes', find(at(100, 130.01), 'Ocio')?.diffCents === 3001 && monthly(3001) === 1000);
  check('5: render «+10,00 €/mes»', panel(computeIncreases([...base(), T('2026-06-10', 100, 'Ocio', 'Cine'), T('2026-09-10', 130, 'Ocio', 'Cine')], HOY)).includes('+10,00 €/mes'));
  check('5: sin aumentos ≥ 10 €/mes → estado breve', panel(computeIncreases(base(), HOY)).includes('Sin aumentos de 10 €/mes o más'));
}

// ---------- 6. Aumento relevante en euros inferior al 10 % ----------
{
  const obs = ok(computeIncreases([...base(), ...each(PREV, 1000, 'Hogar', 'Alquiler'), ...each(REC, 1090, 'Hogar', 'Alquiler')], HOY));
  const o = find(obs, 'Hogar')!;
  check('6: 1.000 → 1.090 €/mes: +90 €/mes (+9 %) sí se considera', o.diffCents === 27000 && monthly(o.diffCents) === 9000 && o.pct === 9);
  const h = panel(computeIncreases([...base(), ...each(PREV, 1000, 'Hogar', 'Alquiler'), ...each(REC, 1090, 'Hogar', 'Alquiler')], HOY));
  check('6: render «De 1000,00 € a 1090,00 €/mes · +9 %»', h.includes('</span>De 1000,00 € a 1090,00 €/mes · +9 %'));
}

// ---------- 7. Devoluciones y saldos negativos ----------
{
  const obs = ok(computeIncreases([
    ...base(),
    ...each(PREV, 100, 'Compras', 'Zara'), ...each(REC, 200, 'Compras', 'Zara'), T('2026-10-20', -150, 'Compras', 'Zara'),   // +300 − 150 = +150
    T('2026-07-20', -60, 'Salud', 'Farmacia'), T('2026-10-20', 30, 'Salud', 'Farmacia'),                                     // −60 → +30: +90
    T('2026-10-21', 45, 'Mascotas', 'Veterinario'),                                                                           // 0 → 45: nuevo
  ], HOY));
  check('7: la devolución resta dentro de su categoría (+150 € en el bloque)', find(obs, 'Compras')?.diffCents === 15000);
  check('7: base negativa → sin porcentaje', find(obs, 'Salud')?.diffCents === 9000 && find(obs, 'Salud')?.pct === null && find(obs, 'Salud')?.beforeCents === -6000);
  check('7: base 0 → sin porcentaje', find(obs, 'Mascotas')?.pct === null && find(obs, 'Mascotas')?.beforeCents === 0);
  const h = panel(computeIncreases([...base(), T('2026-10-21', 45, 'Mascotas', 'Veterinario')], HOY));
  check('7: base 0 → «Nuevo aumento»', h.includes('· Nuevo aumento') && !h.includes('%'));
  const hn = panel(computeIncreases([...base(), T('2026-07-20', -60, 'Salud', 'Farmacia'), T('2026-10-20', 30, 'Salud', 'Farmacia')], HOY));
  check('7: base negativa → solo euros (ni % ni «Nuevo aumento»)', /De [-−]20,00 € a 10,00 €\/mes<\/p>/.test(hn));
  const anula = ok(computeIncreases([...base(), ...each(PREV, 100, 'Compras', 'Zara'), ...each(REC, 200, 'Compras', 'Zara'), T('2026-11-25', -300, 'Compras', 'Zara')], HOY));
  check('7: una devolución que anula el aumento → sin observación', anula.length === 0);
}

// ---------- 8. Céntimos exactos ----------
{
  const o = find(ok(computeIncreases([...base(), T('2026-06-01', 0.1, 'Ocio', 'Cine'), T('2026-06-02', 0.2, 'Ocio', 'Cine'), T('2026-09-01', 30.3, 'Ocio', 'Cine'), T('2026-10-01', 0.03, 'Ocio', 'Cine')], HOY)), 'Ocio')!;
  check('8: 30,33 − 0,30 = 30,03 € exactos en el bloque', o.diffCents === 3003 && o.beforeCents === 30 && o.afterCents === 3033);
  check('8: media mostrada redondeada a céntimos (3003/3 = 10,01 €)', monthly(3003) === 1001 && monthly(3002) === 1001 && monthly(3004) === 1001 && monthly(3005) === 1002);
  check('8: ningún importe en coma flotante', [o.diffCents, o.beforeCents, o.afterCents].every(Number.isInteger));
}

// ---------- 9/10/11. Relacionados, establecimiento en varias categorías y sin doble conteo ----------
{
  // Ejemplo del brief: Restaurantes 160 → 240 €/mes; La Brasa (solo en Restaurantes) 0 → 75 €/mes
  const ej = [...base(), ...each(PREV, 160, 'Restaurantes', 'Bar Centro'), ...each(REC, 165, 'Restaurantes', 'Bar Centro'), ...each(REC, 75, 'Restaurantes', 'La Brasa')];
  const e = ok(computeIncreases(ej, HOY));
  const r0 = find(e, 'Restaurantes')!;
  check('9: Restaurantes +80 €/mes, de 160 a 240 €/mes · +50 %', r0.diffCents === 24000 && monthly(r0.beforeCents) === 16000 && monthly(r0.afterCents) === 24000 && r0.pct === 50);
  check('9: La Brasa contribuye con +75 €/mes y no se repite como observación', eq(r0.contributor, { merchant: 'La Brasa', diffCents: 22500 }) && e.length === 1);
  const he = panel(computeIncreases(ej, HOY));
  check('9: render de la observación relacionada', he.includes('>Restaurantes</p>') && he.includes('+80,00 €/mes') && he.includes('De 160,00 € a 240,00 €/mes · +50 %') && he.includes('La Brasa contribuye con +75,00 €/mes'));

  // La Brasa vende también en «Compras» (+40 €/mes), compensado allí por otro comercio (−40 €/mes): Compras no sube.
  // Restaurantes sube +120 €/mes (Bar Centro +45, La Brasa +75). La Brasa en total sube +115 €/mes.
  const tk = [
    ...base(),
    ...each(PREV, 160, 'Restaurantes', 'Bar Centro'), ...each(REC, 205, 'Restaurantes', 'Bar Centro'),
    ...each(REC, 75, 'Restaurantes', 'La Brasa'),
    ...each(PREV, 100, 'Compras', 'Tienda'), ...each(REC, 60, 'Compras', 'Tienda'), ...each(REC, 40, 'Compras', 'La Brasa'),
  ];
  const obs = ok(computeIncreases(tk, HOY));
  const r = find(obs, 'Restaurantes')!;
  check('10: varias categorías: la contribución de La Brasa a Restaurantes usa solo sus tickets de Restaurantes (75, no 115)', r.diffCents === 36000 && eq(r.contributor, { merchant: 'La Brasa', diffCents: 22500 }));
  check('10: La Brasa comparte tickets con Restaurantes → no se presenta aparte (ni +40 parcial ni +115 duplicado)', !find(obs, 'la brasa'));
  check('11: una sola observación; su cifra (+120 €/mes) es la variación neta real de Restaurantes', obs.length === 1 && monthly(obs[0].diffCents) === 12000);
  check('11: render sin cifras parciales («sin …» / «fuera de …»)', !/fuera de|>sin /.test(panel(computeIncreases(tk, HOY))));

  // Si el establecimiento sube más que la categoría, va primero con su aumento COMPLETO y la categoría solapada no sale
  const lbFirst = ok(computeIncreases([...ej, ...each(PREV, 100, 'Compras', 'Tienda'), ...each(REC, 60, 'Compras', 'Tienda'), ...each(REC, 40, 'Compras', 'La Brasa')], HOY));
  check('11: completo frente a parcial: La Brasa +115 €/mes (su total real); Restaurantes (+80) no sale recortada', lbFirst.length === 1 && lbFirst[0].key === 'la brasa' && lbFirst[0].diffCents === 34500 && lbFirst[0].beforeCents === 0 && lbFirst[0].afterCents === 34500);

  // Establecimiento que concentra TODO el aumento de su categoría: no se repite como observación
  const solo = ok(computeIncreases([...base(), ...each(PREV, 100, 'Ocio', 'Cine'), ...each(REC, 150, 'Ocio', 'Cine')], HOY));
  check('11: categoría y establecimiento con el mismo aumento → una sola observación', solo.length === 1 && solo[0].kind === 'categoria' && solo[0].contributor?.merchant === 'Cine');

  // Establecimiento repartido en dos categorías y mayor que ambas: va primero; Hogar y Tecnología comparten tickets
  // con Amazon y no salen; Ikea (sin tickets en común con Amazon) sí, con su aumento completo
  const multi = ok(computeIncreases([
    ...base(),
    ...each(REC, 30, 'Tecnología', 'Amazon'), ...each(REC, 25, 'Hogar', 'Amazon'),
    ...each(REC, 20, 'Hogar', 'Ikea'),
  ], HOY));
  check('10: Amazon (+55 €/mes en dos categorías) es la primera observación, con su total completo', multi[0].key === 'amazon' && multi[0].diffCents === 16500);
  check('11: Hogar y Tecnología no salen recortadas (comparten tickets con Amazon)', !find(multi, 'Hogar') && !find(multi, 'Tecnología'));
  check('11: Ikea sale con su aumento completo (+20 €/mes)', find(multi, 'ikea')?.diffCents === 6000 && multi.length === 2);

  // Dos establecimientos relevantes dentro de una categoría: la categoría con el mayor como desglose; ninguno se repite
  const dos = ok(computeIncreases([...base(), ...each(REC, 40, 'Ocio', 'Cine'), ...each(REC, 30, 'Ocio', 'Teatro')], HOY));
  check('9: dos establecimientos en una categoría → Ocio +70 €/mes, desglose Cine +40; Cine y Teatro no se repiten', dos.length === 1 && dos[0].diffCents === 21000 && eq(dos[0].contributor, { merchant: 'Cine', diffCents: 12000 }));

  // Tickets sin establecimiento: cuentan en su categoría, nunca como establecimiento
  const sinNombre = ok(computeIncreases([...base(), ...each(REC, 40, 'Otros', '')], HOY));
  check('9: sin establecimiento → solo la categoría y sin contribución', sinNombre.length === 1 && sinNombre[0].key === 'Otros' && sinNombre[0].contributor === null);

  // Contribución por debajo de 10 €/mes → no se muestra (solo el hecho comprobable de la categoría)
  const pequeña = ok(computeIncreases([...base(), ...each(REC, 9, 'Ocio', 'A'), ...each(REC, 9, 'Ocio', 'B'), ...each(REC, 9, 'Ocio', 'C')], HOY));
  check('9: contribuciones < 10 €/mes → sin establecimiento relacionado', pequeña.length === 1 && pequeña[0].diffCents === 8100 && pequeña[0].contributor === null);
}

// ---------- 12. Orden y máximo de tres ----------
{
  const obs = ok(computeIncreases([
    ...base(),
    ...each(PREV, 5, 'Mascotas', 'V1'), ...each(REC, 20, 'Mascotas', 'V1'),          // +15 €/mes (+300 %)
    ...each(PREV, 500, 'Hogar', 'H1'), ...each(REC, 600, 'Hogar', 'H1'),             // +100 €/mes (+20 %)
    ...each(PREV, 100, 'Ocio', 'O1'), ...each(REC, 140, 'Ocio', 'O1'),               // +40 €/mes
    ...each(PREV, 50, 'Salud', 'S1'), ...each(REC, 75, 'Salud', 'S1'),               // +25 €/mes
    ...each(PREV, 20, 'Viajes', 'R1'), ...each(REC, 40, 'Viajes', 'R1'),             // +20 €/mes
  ], HOY));
  check('12: ordenadas por euros, no por porcentaje', eq(obs.map(o => o.key), ['Hogar', 'Ocio', 'Salud']));
  check('12: máximo tres observaciones', obs.length === 3);
  const tie = ok(computeIncreases([...base(), ...each(REC, 20, 'Ocio', 'Uno'), ...each(REC, 10, 'Viajes', 'Dos'), ...each(REC, 10, 'Viajes', 'Tres')], HOY));
  check('12: empate en euros → categoría antes que establecimiento, luego alfabético', tie[0].key === 'Ocio' && tie[1].key === 'Viajes');
  check('12: lista numerada en pantalla con máximo 3 filas', (panel(computeIncreases([
    ...base(), ...each(REC, 20, 'A', 'a'), ...each(REC, 30, 'B', 'b'), ...each(REC, 40, 'C', 'c'), ...each(REC, 50, 'D', 'd')], HOY)).match(/<li /g) ?? []).length === 3);
}

// ---------- 13. Actualización tras crear, editar y borrar ----------
{
  const tk = [...base(), ...each(PREV, 100, 'Ocio', 'Cine'), ...each(REC, 120, 'Ocio', 'Cine')];
  const k0 = ok(computeIncreases(tk, HOY));
  const alta = ok(computeIncreases([...tk, T('2026-10-05', 300, 'Viajes', 'Renfe')], HOY));
  check('13: alta → nueva observación primera (Viajes +100 €/mes)', k0.length === 1 && alta[0].key === 'Viajes' && alta[0].diffCents === 30000);
  const edit = ok(computeIncreases(tk.map(t => (t.merchant === 'Cine' && t.date.startsWith('2026-10') ? { ...t, amount: 50 } : t)), HOY));
  check('13: edición → Cine de octubre a 50 €: Ocio pasa a −10 €/mes y desaparece', edit.length === 0);
  const borr = computeIncreases(tk.filter(t => !t.date.startsWith('2026-07')), HOY);
  check('13: borrado de todos los tickets de julio → insuficiente', borr.status === 'insuficiente');
  const src = [...tk]; const copy = JSON.stringify(src); computeIncreases(src, HOY);
  check('13: los tickets originales no se modifican', JSON.stringify(src) === copy);
}

// ---------- Presentación y seguridad ----------
{
  const h = nb(renderToStaticMarkup(React.createElement(SpendingIncreasesView, { tickets: [...base(), ...each(REC, 40, 'Ocio', 'Cine')], today: HOY })));
  check('vista: título «Aumentos de gasto» y ninguna mención a ahorro', h.includes('>Aumentos de gasto</h2>') && !/ahorr/i.test(h));
  check('vista: tipo de observación indicado', h.includes('>Categoría · </span>De '));
  const n = (cents: number, category: string): NormalizedTicket => ({ cents, month: '2026-09', year: 2026, day: 1, category, person: null, merchantKey: null, merchantLabel: '(sin comercio)', source: {} } as unknown as NormalizedTicket);
  let thrown: unknown = null;
  try { selectObservations([], [n(Number.MAX_SAFE_INTEGER - 5, 'A'), n(10, 'A')], ['A'], new Map()); } catch (e) { thrown = e; }
  check('seguridad: suma fuera del rango exacto → AmountOverflowError (addCents de F0)', thrown instanceof AmountOverflowError);
  const err = nb(renderToStaticMarkup(React.createElement(IncreasesPanel, { m: { status: 'insuficiente', reason: 'inicio-historial', previous: PREV, recent: REC } })));
  check('vista: estado insuficiente sin cifras', err.includes('Datos insuficientes para comparar') && !err.includes('€'));
}

// ---------- Caso bloqueante de Codex (X/Y) ----------
const XY = [
  ...base(),
  ...each(PREV, 500, 'Compras', 'X'), ...each(REC, 800, 'Compras', 'Y'),
  ...each(PREV, 100, 'Hogar', 'X'), ...each(REC, 500, 'Hogar', 'X'),
  ...each(PREV, 1500, 'Hogar', 'Y'), ...each(REC, 800, 'Hogar', 'Y'),
];
{
  const obs = ok(computeIncreases(XY, HOY));
  check('XY: X nunca aparece (su variación real es −100 €/mes), y menos con +400', !find(obs, 'x') && !panel(computeIncreases(XY, HOY)).includes('+400,00'));
  check('XY: Compras +300 €/mes (500 → 800), variación real de la categoría', obs.length === 1 && obs[0].key === 'Compras' && monthly(obs[0].diffCents) === 30000 && monthly(obs[0].beforeCents) === 50000 && monthly(obs[0].afterCents) === 80000);
  check('XY: Y (+100 €/mes reales) comparte tickets con Compras → no sale aparte', !find(obs, 'y'));
  check('XY: desglose comprobable: Y +800 €/mes dentro de Compras', eq(obs[0].contributor, { merchant: 'Y', diffCents: 240000 }));
  const h = panel(computeIncreases(XY, HOY));
  check('XY: se aclara que es una categoría y que no es el gasto total', h.includes('>Categoría · </span>') && h.includes('no del gasto total'));
  check('XY: se indica que otras bajadas compensan el desglose (+800 > +300)', h.includes('otras bajadas en la categoría lo compensan en parte'));
  check('XY: Hogar (−300 €/mes) no aparece', !find(obs, 'Hogar'));
}

// ---------- Compensaciones por bajadas y devoluciones ----------
{
  const tk = [...base(), ...each(PREV, 100, 'Ropa', 'Zara'), ...each(REC, 200, 'Ropa', 'Zara'), T('2026-10-20', -60, 'Ropa', 'Zara'),
    ...each(PREV, 100, 'Ropa', 'Mango'), ...each(REC, 50, 'Ropa', 'Mango')];
  const obs = ok(computeIncreases(tk, HOY));
  const zara = find(obs, 'zara');
  check('comp: Zara +80 €/mes netos de su devolución (+300 − 60), su variación completa', obs.length === 1 && zara?.diffCents === 24000 && zara.beforeCents === 30000 && zara.afterCents === 54000);
  check('comp: Ropa (+30 €/mes netos: +240 Zara − 150 Mango) solapa con Zara → no sale recortada ni duplicada', !find(obs, 'Ropa'));
  const ropa = ok(computeIncreases([...tk, ...each(REC, 100, 'Ropa', 'Nueva')], HOY));
  check('comp: si Ropa supera a Zara (+130 €/mes: +80 Zara −50 Mango +100 Nueva), sale Ropa con desglose Nueva', ropa.length === 1 && ropa[0].key === 'Ropa' && ropa[0].diffCents === 39000 && eq(ropa[0].contributor, { merchant: 'Nueva', diffCents: 30000 }));
  const sin = panel(computeIncreases([...base(), ...each(REC, 40, 'Ocio', 'Cine'), ...each(REC, 30, 'Ocio', 'Teatro')], HOY));
  check('comp: sin compensación no se añade la aclaración', !sin.includes('compensan'));
}

// ---------- Redondeo independiente de las medias ----------
{
  const tk = [...base(), T('2026-06-10', 100, 'Ocio', 'Cine'), T('2026-09-10', 130.01, 'Ocio', 'Cine')];
  const o = ok(computeIncreases(tk, HOY))[0];
  check('red: diferencia exacta 3001 céntimos (umbral y orden con el valor exacto)', o.diffCents === 3001);
  check('red: medias 33,33 → 43,34 y aumento 10,00 €/mes (cada una redondeada por separado)', monthly(o.beforeCents) === 3333 && monthly(o.afterCents) === 4334 && monthly(o.diffCents) === 1000);
  const h = panel(computeIncreases(tk, HOY));
  check('red: render con nota discreta de redondeo', h.includes('+10,00 €/mes') && h.includes('De 33,33 € a 43,34 €/mes') && h.includes('Medias redondeadas al céntimo.'));
  check('red: sin observaciones no hay nota', !panel(computeIncreases(base(), HOY)).includes('redondeadas'));
}

// ---------- Invariantes: orden de entrada, cifras completas y sin doble conteo (incluido azar reproducible) ----------
{
  const xy = ok(computeIncreases(XY, HOY));
  check('orden: entrada invertida → mismo resultado', eq(ok(computeIncreases([...XY].reverse(), HOY)), xy));
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const cats = ['Compras', 'Hogar', 'Ocio', 'Viajes'], mers = ['X', 'Y', 'Z', 'W', ''];
  let okFull = true, okDisjoint = true, okShape = true, okOrder = true, bad: unknown = '';
  for (let run = 0; run < 200; run++) {
    const tk = [...base()];
    for (let i = 0; i < 25; i++) {
      const m = [...PREV, ...REC][Math.floor(rnd() * 6)];
      const amt = Math.round((rnd() * 400 - 40) * 100) / 100;
      tk.push(T(`${m}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`, amt, cats[Math.floor(rnd() * 4)], mers[Math.floor(rnd() * 5)]));
    }
    const obs = ok(computeIncreases(tk, HOY));
    // Variación real calculada aparte, en céntimos enteros, directamente sobre los tickets de entrada
    const cents = (x: number) => Math.round(x * 100);
    const real = (o: Observation, months: string[]) => tk.filter(t => months.includes(t.date.slice(0, 7)) && (o.kind === 'categoria' ? t.category === o.key : t.merchant.toLowerCase() === o.key)).reduce((s, t) => s + cents(t.amount), 0);
    const owns = (o: Observation, t: MonthViewTicket) => (o.kind === 'categoria' ? t.category === o.key : t.merchant.toLowerCase() === o.key);
    for (const o of obs) if (real(o, PREV) !== o.beforeCents || real(o, REC) !== o.afterCents || o.diffCents !== o.afterCents - o.beforeCents) { okFull = false; bad = { run, o }; }
    for (let i = 0; i < obs.length; i++) for (let j = i + 1; j < obs.length; j++)
      if (tk.some(t => [...PREV, ...REC].includes(t.date.slice(0, 7)) && owns(obs[i], t) && owns(obs[j], t))) okDisjoint = false;
    if (obs.length > 3 || obs.some(o => o.diffCents < MIN_BLOCK_CENTS)) okShape = false;
    if (obs.some((o, i) => i > 0 && obs[i - 1].diffCents < o.diffCents)) okOrder = false;
    if (!eq(ok(computeIncreases([...tk].reverse(), HOY)), obs)) okOrder = false;
  }
  check('inv: ninguna observación contradice la variación neta real de su entidad (200 casos aleatorios)', okFull, bad);
  check('inv: ningún ticket cuenta en dos observaciones (sin doble contabilización)', okDisjoint);
  check('inv: máximo 3 y todas ≥ 10 €/mes', okShape);
  check('inv: orden por euros e independiente del orden de entrada', okOrder);
}

{
  // V1b.3.2: ventana, posición, tipo y nota en text-muted (solo presentación)
  const h = nb(renderToStaticMarkup(React.createElement(SpendingIncreasesView, { tickets: [...base(), ...each(REC, 40, 'Ocio', 'Cine')], today: HOY })));
  check('V1b.3: ventana, posición, tipo y nota en text-muted', h.includes('text-[11px] text-muted" data-testid="increases-window"') && h.includes('w-4 shrink-0 text-xs font-bold text-muted tabular-nums pt-0.5">1') && h.includes('class="text-muted" data-testid="increases-kind"') && h.includes('text-[10px] text-muted" data-testid="increases-note"'));
  check('V1b.3: sin text-slate-300/400 en Aumentos', !/text-slate-[34]00/.test(h));
}

console.log(`Zona ${Intl.DateTimeFormat().resolvedOptions().timeZone} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
