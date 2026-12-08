// Pruebas del motor de análisis histórico (src/lib/analytics.ts), validadas en F0 (veredicto APTO de Codex).
// Solo datos FICTICIOS y fechas controladas: "hoy" se fija en cada prueba; no se usa el reloj, la red ni Neon.
//
// Uso (desde la raíz del proyecto; tsx ya está instalado como dependencia de desarrollo):
//   npx tsx src/lib/analytics.test.ts                    → zona horaria del sistema
//   npx tsx src/lib/analytics.test.ts America/New_York   → otra zona horaria (también UTC, Europe/Madrid, Pacific/Auckland…)
//   VERBOSE=1 npx tsx src/lib/analytics.test.ts          → lista también las pruebas superadas
// Termina con código 0 si todo pasa y 1 si alguna falla.
//
// Este archivo no lo importa la aplicación: Vite no lo incluye en la compilación.
import * as A from './analytics';

if (process.argv[2]) process.env.TZ = process.argv[2]; // zona horaria del "dispositivo" para la prueba
const TZ_REAL = `${Intl.DateTimeFormat().resolvedOptions().timeZone}, desfase dic=${new Date(2026, 11, 8).getTimezoneOffset()} min`;
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0); // "hoy" en hora local del dispositivo
// Como llegan de la API (fecha DATE serializada a medianoche UTC)
const T = (date: string, amount: number, category = 'Otros', merchant = 'Comercio', userName: string | null = 'Ana') =>
  ({ date: `${date}T00:00:00.000Z`, amount, category, merchant, userName });

// ---------- 1. Fechas ----------
check('fecha ISO con Z', eq(A.parseTicketDate('2026-12-08T00:00:00.000Z'), { year: 2026, month: 12, day: 8 }));
check('fecha AAAA-MM-DD', eq(A.parseTicketDate('2026-12-08'), { year: 2026, month: 12, day: 8 }));
check('29-feb-2024 válida (bisiesto)', A.parseTicketDate('2024-02-29') !== null);
check('29-feb-2025 no válida', A.parseTicketDate('2025-02-29') === null);
check('30-feb no válida', A.parseTicketDate('2026-02-30') === null);
check('mes 13 no válido', A.parseTicketDate('2026-13-01') === null);
check('formato español no válido', A.parseTicketDate('08/12/2026') === null);
check('vacía/undefined no válida', A.parseTicketDate('') === null && A.parseTicketDate(undefined as any) === null);
check('primer día del mes en UTC sigue en su mes (sin desplazamiento horario)', A.normalizeTickets([T('2026-12-01', 1)]).tickets[0].month === '2026-12');
check('último día del año sigue en su año', A.normalizeTickets([T('2026-12-31', 1)]).tickets[0].month === '2026-12');
check('addMonths cruza el año hacia delante', A.addMonths('2026-12', 1) === '2027-01');
check('addMonths cruza el año hacia atrás', A.addMonths('2026-01', -1) === '2025-12');
check('addMonths −13 y +25', A.addMonths('2026-03', -13) === '2025-02' && A.addMonths('2026-03', 25) === '2028-04');
check('daysInMonth febrero bisiesto/normal', A.daysInMonth('2024-02') === 29 && A.daysInMonth('2025-02') === 28 && A.daysInMonth('2100-02') === 28 && A.daysInMonth('2000-02') === 29);
check('daysInMonth 30/31', A.daysInMonth('2026-11') === 30 && A.daysInMonth('2026-12') === 31);
check('monthRange cruza año', eq(A.monthRange('2026-11', '2027-02'), ['2026-11', '2026-12', '2027-01', '2027-02']));
check('todayParts usa la fecha local', eq(A.todayParts(day(2026, 12, 8)), { month: '2026-12', day: 8 }));

// ---------- 2. Importes decimales ----------
{ const a = A.aggregate(A.normalizeTickets([T('2026-12-01', 0.1), T('2026-12-01', 0.2)]).tickets); check('0,10 + 0,20 = 30 céntimos exactos', a.totalCents === 30); }
{ const a = A.aggregate(A.normalizeTickets(Array.from({ length: 1000 }, () => T('2026-12-01', 0.01))).tickets); check('1000 × 0,01 = 10,00 € exactos', a.totalCents === 1000 && A.centsToEuros(a.totalCents) === 10); }
{ const a = A.aggregate(A.normalizeTickets([T('2026-12-01', 8.78), T('2026-12-02', 1234.56), T('2026-12-03', 9999999.99)]).tickets); check('8,78 + 1234,56 + 9 999 999,99 exacto', a.totalCents === 878 + 123456 + 999999999); }
{ let s = 0; const raw = Array.from({ length: 5000 }, (_, i) => { const c = 1 + ((i * 7919) % 99999); s += c; return T('2026-05-10', c / 100); });
  check('5000 importes con céntimos suman exacto', A.aggregate(A.normalizeTickets(raw).tickets).totalCents === s); }

{ const t = A.normalizeTickets([1.15, 4.35, 0.29, 19.99].map(x => T('2026-12-01', x))).tickets;
  check('1,15 + 4,35 + 0,29 + 19,99 = 25,78 € exactos', A.aggregate(t).totalCents === 2578, A.aggregate(t).totalCents);
  check('cada ticket en céntimos enteros (1,15 → 115)', eq(t.map(x => x.cents), [115, 435, 29, 1999])); }
{ const t = A.normalizeTickets(Array.from({ length: 100000 }, (_, i) => T('2026-12-01', (i + 1) / 100))).tickets;
  check('0,01 … 1000,00: todos en céntimos enteros exactos', t.every((x, i) => Number.isInteger(x.cents) && x.cents === i + 1)); }

// ---------- 3. Tickets no válidos ----------
{ const r = A.normalizeTickets([T('2026-12-01', 5), { date: '2026-02-30', amount: 5, category: 'Otros' }, { date: '2026-12-01', amount: NaN, category: 'Otros' }, { date: '2026-12-01', amount: '5' as any, category: 'Otros' }, null as any]);
  check('tickets no válidos se apartan y no cuentan', r.tickets.length === 1 && r.invalid.length === 4);
  check('cada ticket no válido lleva su motivo', eq(r.invalid.map((x: any) => x.reason), ['fecha-no-valida', 'importe-no-numerico', 'importe-no-numerico', 'ticket-no-valido']), r.invalid.map((x: any) => x.reason)); }
{ const r = A.normalizeTickets([{ date: '2026-12-01', amount: 3, category: '' }]); check('categoría vacía → Otros (como App.tsx)', r.tickets[0].category === 'Otros'); }

// ---------- 4. Personas y comercios ----------
{ const t = A.normalizeTickets([
    T('2026-12-01', 10, 'Otros', 'Mercadona', 'Ana'), T('2026-12-02', 5, 'Otros', ' MERCADONA ', 'Ana '),
    T('2026-12-03', 7, 'Otros', 'Mercadona', null), T('2026-12-03', 1, 'Otros', 'Mercadona', ''), T('2026-12-03', 2, 'Otros', 'Mercadona', '   '),
    T('2026-12-04', 20, 'Otros', 'MERCADONA S.A.', 'Luis'), T('2026-12-04', 3, 'Otros', 'Mercadóna', 'Luis'),
    T('2026-12-05', 4, 'Otros', '', 'Luis'), T('2026-12-05', 6, 'Otros', '   ', 'luis'),
  ]).tickets; const a = A.aggregate(t);
  const un = a.byPerson.find(b => b.key === null);
  check('sin usuario (null, vacío, espacios) → un único grupo "Sin asignar"', un?.label === 'Sin asignar' && un.cents === 1000 && un.count === 3, un);
  check('"Ana" y "Ana " son la misma persona', a.byPerson.find(b => b.key === 'Ana')?.cents === 1500);
  check('"Luis" y "luis" NO se fusionan (nombres tal como se guardan)', a.byPerson.some(b => b.key === 'Luis') && a.byPerson.some(b => b.key === 'luis'));
  const m = a.byMerchant.find(b => b.key === 'mercadona');
  check('"Mercadona" y " MERCADONA " se agrupan; etiqueta = forma más frecuente', m?.cents === 2500 && m.count === 5 && m.label === 'Mercadona', m);
  check('"MERCADONA S.A." y "Mercadóna" quedan separados', a.byMerchant.some(b => b.key === 'mercadona s.a.') && a.byMerchant.some(b => b.key === 'mercadóna'));
  const nm = a.byMerchant.find(b => b.key === null);
  check('comercio vacío → "(sin comercio)"', nm?.label === '(sin comercio)' && nm.cents === 1000 && nm.count === 2);
  check('desgloses ordenados de mayor a menor', a.byMerchant.every((b, i, arr) => i === 0 || arr[i - 1].cents >= b.cents));
  check('suma de cada desglose = total', [a.byCategory, a.byPerson, a.byMerchant].every(l => l.reduce((s, b) => s + b.cents, 0) === a.totalCents)); }
{ const a = A.aggregate(A.normalizeTickets([T('2026-12-01', 5, 'Otros', 'X', 'Principal')]).tickets);
  check('LIMITACIÓN documentada: "Principal" (sustituto de App.tsx) cuenta como nombre, no como sin asignar', a.byPerson[0].key === 'Principal'); }

// ---------- 5. Historial: estados de los meses ----------
const hist = [ // FICTICIO: historial desde marzo de 2026, mayo sin registros
  T('2026-03-20', 100, 'Alimentación'), T('2026-04-02', 200, 'Alimentación'), T('2026-04-15', 50, 'Ocio', 'Cine', 'Luis'),
  T('2026-06-01', 300, 'Alimentación'), T('2026-06-30', 10, 'Ocio'),
  T('2026-11-01', 80, 'Restaurantes'), T('2026-11-08', 20, 'Restaurantes'), T('2026-11-09', 500, 'Hogar'), T('2026-11-30', 1, 'Otros'),
  T('2026-12-01', 40, 'Restaurantes'), T('2026-12-08', 60, 'Alimentación'), T('2026-12-09', 999, 'Viajes'),
  T('2027-02-01', 5, 'Otros'), // fecha futura (error de tecleo)
];
const a = A.buildAnalytics(hist, day(2026, 12, 8));
check('inicio del historial = primer mes con tickets', a.firstMonth === '2026-03');
check('mes actual y día', a.currentMonth === '2026-12' && a.currentDay === 8);
check('tickets con fecha posterior a hoy contados aparte (9-dic y feb-2027)', a.afterTodayCount === 2, a.afterTodayCount);
check('estado: antes del historial', A.monthStatus(a, '2026-02') === 'antes-del-historial');
check('estado: sin registros dentro del historial', A.monthStatus(a, '2026-05') === 'sin-registros');
check('estado: con registros', A.monthStatus(a, '2026-04') === 'con-registros');
check('estado: futuro', A.monthStatus(a, '2027-02') === 'futuro' && A.monthStatus(a, '2027-01') === 'futuro');
check('primer mes marcado como inicio (no se presupone incompleto)', A.monthSummary(a, '2026-03').isHistoryStart && A.monthSummary(a, '2026-03').status === 'con-registros');

// ---------- 6. Últimos 12 meses completos + mes actual ----------
{ const r = A.lastTwelveMonths(a);
  check('12 meses completos: dic-2025 … nov-2026', r.complete.length === 12 && r.complete[0].month === '2025-12' && r.complete[11].month === '2026-11');
  check('ninguno de los 12 es el mes actual; todos completos', r.complete.every(m => m.isComplete && !m.isCurrent));
  check('mes actual aparte, hoy día 8 de 31', r.current.month === '2026-12' && r.current.today === 8 && r.current.daysInMonth === 31 && r.current.toDate.isCurrent && !r.current.toDate.isComplete);
  check('mes actual: acumulado hasta hoy (días 1–8) = 100 €', r.current.toDate.totalCents === 10000 && r.current.toDate.throughDay === 8);
  check('mes actual: total registrado (incluye el día 9) = 1099 €, separado', r.current.recorded.totalCents === 109900 && r.current.afterToday.cents === 99900 && r.current.afterToday.count === 1);
  check('historial corto: 9 meses con información de 12', r.monthsWithInformation === 9);
  check('dic-2025 … feb-2026 sin información', r.complete.slice(0, 3).every(m => m.status === 'antes-del-historial' && m.totalCents === 0));
  check('mayo sin registros = 0 € marcado aparte', r.complete.find(m => m.month === '2026-05')?.status === 'sin-registros');
  check('noviembre total', r.complete[11].totalCents === 60100); }
{ const b = A.buildAnalytics(hist, day(2027, 1, 15)); const r = A.lastTwelveMonths(b);
  check('cambio de año: hoy 15-ene-2027 → completos ene-2026 … dic-2026', r.complete[0].month === '2026-01' && r.complete[11].month === '2026-12' && r.current.month === '2027-01');
  check('cambio de año: diciembre ya es completo con todo su gasto', r.complete[11].isComplete && r.complete[11].totalCents === 109900);
  check('cambio de año: ticket de feb-2027 posterior a hoy, fuera del acumulado de enero', r.current.toDate.totalCents === 0 && r.current.recorded.totalCents === 0 && b.afterTodayCount === 1); }
{ const e = A.buildAnalytics([], day(2026, 12, 8)); const r = A.lastTwelveMonths(e);
  check('sin tickets: todo "antes del historial", 0 meses con información', e.firstMonth === null && r.monthsWithInformation === 0 && r.complete.every(m => m.status === 'antes-del-historial'));
  check('sin tickets: sin años', A.yearlySummaries(e).length === 0); }

// ---------- 7. Variaciones ----------
check('change sube', eq(A.change(10000, 12500), { fromCents: 10000, toCents: 12500, diffCents: 2500, pct: 25, kind: 'sube' }));
check('change baja', A.change(20000, 15000).pct === -25 && A.change(20000, 15000).kind === 'baja');
check('change desde 0 → "nuevo", sin %', eq(A.change(0, 500), { fromCents: 0, toCents: 500, diffCents: 500, pct: null, kind: 'nuevo' }));
check('change a 0 → "desaparece", −100 %', A.change(500, 0).kind === 'desaparece' && A.change(500, 0).pct === -100);
check('change 0 y 0 → igual, sin %', A.change(0, 0).kind === 'igual' && A.change(0, 0).pct === null);
check('change igual', A.change(700, 700).kind === 'igual' && A.change(700, 700).pct === 0);

// ---------- 8. Peso por categoría y puntos porcentuales ----------
{ // Ejemplo del enunciado: la categoría pasa del 15 % al 20 % sin subir en euros (FICTICIO)
  const P1 = A.aggregate(A.normalizeTickets([T('2026-01-10', 150, 'Restaurantes'), T('2026-01-11', 850, 'Alimentación')]).tickets);
  const P2 = A.aggregate(A.normalizeTickets([T('2026-02-10', 150, 'Restaurantes'), T('2026-02-11', 600, 'Alimentación')]).tickets);
  const r = A.categoryShareChanges(P1, P2).find(x => x.category === 'Restaurantes')!;
  check('mismo importe (0 €, 0 %) …', r.change.diffCents === 0 && r.change.pct === 0 && r.change.kind === 'igual');
  check('… pero el peso pasa del 15 % al 20 % (+5 pp)', Math.abs(r.shareA! - 15) < 1e-9 && Math.abs(r.shareB! - 20) < 1e-9 && Math.abs(r.ppChange! - 5) < 1e-9, r);
  const shares = A.categoryShares(P2); check('pesos suman 100 %', Math.abs(shares.reduce((s, x) => s + x.share!, 0) - 100) < 1e-9);
  const all = A.categoryShareChanges(P1, P2); check('ordenadas por variación absoluta en €', all[0].category === 'Alimentación' && all[0].change.diffCents === -25000);
  check('suma de pp de todas las categorías = 0', Math.abs(all.reduce((s, x) => s + x.ppChange!, 0)) < 1e-9); }
{ const P1 = A.aggregate([]), P2 = A.aggregate(A.normalizeTickets([T('2026-02-10', 30, 'Ocio')]).tickets);
  const r = A.categoryShareChanges(P1, P2)[0]; check('total de partida 0 → peso sin calcular (null), categoría "nueva"', r.shareA === null && r.ppChange === null && r.change.kind === 'nuevo' && r.shareB === 100);
  check('categoryShares con total 0 → lista vacía', A.categoryShares(P1).length === 0); }

// ---------- 9. Períodos equivalentes ----------
{ const r = A.compareMonthToDate(a, 1);
  check('mes en curso hasta día 8 frente a nov 1…8', r.a.throughDay === 8 && r.b.throughDay === 8 && r.a.totalCents === 10000 && r.b.totalCents === 10000 && r.total.kind === 'igual', [r.a.totalCents, r.b.totalCents]);
  check('día 9 y siguientes de ambos meses quedan fuera', r.b.count === 2 && r.a.count === 2);
  check('comparable y sin avisos', r.comparable && r.warnings.length === 0, r.warnings); }
{ const r = A.compareMonthToDate(a, 12); check('mismo mes del año anterior sin datos → no comparable', !r.comparable && r.warnings.includes('antes-del-historial')); }
{ const b = A.buildAnalytics([T('2026-02-28', 10), T('2026-03-31', 7), T('2026-03-15', 3)], day(2026, 3, 31)); const r = A.compareMonthToDate(b, 1);
  check('31-mar frente a febrero: ambos recortados a 1…28, aviso de ajuste, comparable', r.a.throughDay === 28 && r.b.throughDay === 28 && r.a.days === 28 && r.b.days === 28 && r.warnings.includes('tramo-ajustado') && r.comparable && r.a.totalCents === 1000 && r.b.totalCents === 300, r); 
  check('febrero es inicio del historial → aviso', r.warnings.includes('inicio-historial')); }
{ const b = A.buildAnalytics([T('2024-01-01', 1), T('2024-02-29', 10)], day(2024, 3, 31)); check('bisiesto: 31-mar-2024 frente a feb, ambos 1…29', A.compareMonthToDate(b, 1).a.throughDay === 29 && A.compareMonthToDate(b, 1).b.throughDay === 29 && A.compareMonthToDate(b, 1).a.totalCents === 1000); }
{ const b = A.buildAnalytics([T('2026-01-01', 1), T('2026-02-28', 10)], day(2026, 2, 28)); const r = A.compareMonthToDate(b, 1);
  check('28-feb frente a enero 1…28 (sin ajuste)', r.a.throughDay === 28 && !r.warnings.includes('tramo-ajustado') && !r.warnings.includes('periodos-distintos') && r.comparable); }
{ const r = A.compareRecentBlocks(a, 3);
  check('3 frente a 3: jun–ago frente a sep–nov', eq(r.a.months, ['2026-06', '2026-07', '2026-08']) && eq(r.b.months, ['2026-09', '2026-10', '2026-11']));
  check('3 frente a 3: meses sin registros avisados, comparable', r.comparable && r.warnings.includes('sin-registros') && r.total.fromCents === 31000 && r.total.toCents === 60100); }
{ const r = A.compareRecentBlocks(a, 6); check('6 frente a 6 incluye meses antes del historial → no comparable', !r.comparable && r.warnings.includes('antes-del-historial') && r.warnings.includes('inicio-historial')); }
{ const r = A.comparePeriods(a, { months: ['2026-10', '2026-11'] }, { months: ['2026-11'] }); check('períodos de distinta duración → no comparable', !r.comparable && r.warnings.includes('periodos-distintos')); }
{ const r = A.comparePeriods(a, { months: ['2026-11'] }, { months: ['2026-12'] }); check('mes en curso completo frente a mes cerrado → no comparable', !r.comparable && r.warnings.includes('mes-en-curso')); }
{ const r = A.comparePeriods(a, { months: ['2026-11'] }, { months: ['2027-02'] }); check('mes futuro → no comparable', !r.comparable && r.warnings.includes('futuro')); }

// ---------- 10. Años ----------
{ const y = A.yearlySummaries(a);
  check('años desde el primer ticket hasta el actual', y.length === 1 && y[0].year === 2026 && y[0].isCurrentYear);
  check('2026: 11 meses terminados, 9 con información (mar–nov), 4 terminados con registros', y[0].completeMonths === 11 && y[0].monthsInHistory === 9 && y[0].monthsWithRecords === 4, [y[0].completeMonths, y[0].monthsInHistory, y[0].monthsWithRecords]);
  check('2026: meses terminados 1261 €, hasta hoy 1361 €, registrado 2360 € (sin el de 2027)', y[0].completeMonthsTotal.totalCents === 126100 && y[0].toDate.totalCents === 136100 && y[0].recorded.totalCents === 236000, [y[0].completeMonthsTotal.totalCents, y[0].toDate.totalCents, y[0].recorded.totalCents]); }
{ const data = [T('2025-03-05', 100), T('2025-04-05', 100), T('2025-05-05', 100), T('2025-06-05', 400), T('2025-12-05', 50), T('2026-03-05', 150), T('2026-04-05', 50), T('2026-05-05', 100), T('2026-06-05', 999)];
  const b = A.buildAnalytics(data, day(2026, 6, 10)); const r = A.compareYears(b, 2025, 2026);
  check('años: solo meses terminados con información en ambos (mar–may)', eq(r.monthsCompared, [3, 4, 5]), r.monthsCompared);
  check('años: ene–feb fuera por falta de información; jun–dic por no terminados', eq(r.excluded.filter(e => e.reason === 'sin-informacion').map(e => e.month), [1, 2]) && eq(r.excluded.filter(e => e.reason === 'mes-no-terminado').map(e => e.month), [6, 7, 8, 9, 10, 11, 12]));
  check('años: totales homogéneos 300 € frente a 300 €', r.total.fromCents === 30000 && r.total.toCents === 30000 && r.comparable);
  check('años: el inicio del historial (mar-2025) se avisa', r.warnings.includes('inicio-historial'));
  const ys = A.yearlySummaries(b); check('2025 completo en meses (12), con información 10', ys[0].completeMonths === 12 && ys[0].monthsInHistory === 10 && !ys[0].isCurrentYear);
  check('2026 año en curso: 5 meses terminados', ys[1].isCurrentYear && ys[1].completeMonths === 5); }
{ const b = A.buildAnalytics([T('2026-06-05', 1)], day(2026, 7, 1)); const r = A.compareYears(b, 2025, 2026); check('años sin meses comunes → no comparable', !r.comparable && r.monthsCompared.length === 0); }

// ---------- 11. Medias ----------
{ const r = A.lastTwelveMonths(a); const m = A.monthlyAverage(r.complete);
  check('media: meses terminados del historial (mar–nov = 9), vacíos como 0 € y avisados', m.monthsUsed === 9 && m.emptyMonthsUsed === 5 && m.includesHistoryStart && m.averageCents === (10000 + 25000 + 31000 + 60100) / 9, m);
  const m2 = A.monthlyAverage(r.complete, { excludeEmpty: true }); check('media sin meses vacíos (4 meses: mar, abr, jun, nov)', m2.monthsUsed === 4 && m2.averageCents === 126100 / 4 && m2.emptyMonthsUsed === 0);
  const m3 = A.monthlyAverage(r.complete, { excludeHistoryStart: true }); check('media sin el inicio del historial (opcional)', m3.monthsUsed === 8 && !m3.includesHistoryStart);
  check('media nunca incluye el mes en curso', A.monthlyAverage([r.current.toDate, r.current.recorded]).monthsUsed === 0 && A.monthlyAverage([r.current.toDate]).averageCents === null && A.monthlyAverage([r.current.toDate, r.current.recorded]).excludedIncomplete === 2); }

// ---------- 12. Regresiones de la auditoría de Codex ----------
const throws = (fn: () => unknown) => { try { fn(); return false; } catch (e) { return e instanceof RangeError; } };
{ // C1: día 8 con tickets de los días 1 y 20
  const b = A.buildAnalytics([T('2026-12-01', 10), T('2026-12-20', 90)], day(2026, 12, 8)); const c = A.lastTwelveMonths(b).current;
  check('C1 día 8, tickets del 1 y del 20: acumulado hasta hoy = 10 €', c.toDate.totalCents === 1000 && c.toDate.count === 1);
  check('C1 total registrado del mes = 100 €, con 90 € posteriores a hoy separados', c.recorded.totalCents === 10000 && c.afterToday.cents === 9000 && c.afterToday.count === 1);
  check('C1 el tramo hasta hoy no incluye días futuros; el registrado sí lo indica', !c.toDate.includesFutureDays && c.recorded.includesFutureDays);
  check('C1 ticket posterior a hoy contado en afterTodayCount', b.afterTodayCount === 1);
  check('C1 compareMonthToDate tampoco suma el día 20', A.compareMonthToDate(b, 1).b.totalCents === 1000); }
{ // C2: 31 de marzo frente a febrero
  const b = A.buildAnalytics([T('2026-02-10', 10), T('2026-03-30', 5), T('2026-03-20', 2)], day(2026, 3, 31)); const r = A.compareMonthToDate(b, 1);
  check('C2 31-mar frente a feb: tramo común 1…28 en ambos (28 días frente a 28)', r.a.days === 28 && r.b.days === 28 && r.a.throughDay === 28 && r.b.throughDay === 28);
  check('C2 el ajuste se señala', r.warnings.includes('tramo-ajustado'));
  check('C2 el ticket del 30-mar queda fuera del tramo común', r.b.totalCents === 200);
  check('C2 comparable solo tras igualar los días', r.comparable); }
{ // C2: comparación pedida hasta el día 31 siendo hoy día 8
  const b = A.buildAnalytics([T('2026-11-10', 10), T('2026-12-05', 5)], day(2026, 12, 8));
  const r = A.comparePeriods(b, { months: ['2026-11'], throughDay: 31 }, { months: ['2026-12'], throughDay: 31 });
  check('C2 hasta el 31 con hoy día 8: no comparable por días futuros', !r.comparable && r.warnings.includes('dias-futuros'), r.warnings);
  check('C2 además se ajusta a 30 días (noviembre) y se avisa', r.warnings.includes('tramo-ajustado') && r.a.throughDay === 30);
  const r2 = A.comparePeriods(b, { months: ['2026-11'], throughDay: 8 }, { months: ['2026-12'], throughDay: 8 });
  check('C2 hasta el día 8 (hoy): comparable', r2.comparable && !r2.warnings.includes('dias-futuros'));
  const r3 = A.comparePeriods(b, { months: ['2026-11'], throughDay: 9 }, { months: ['2026-12'], throughDay: 9 });
  check('C2 hasta el día 9 (mañana): no comparable', !r3.comparable && r3.warnings.includes('dias-futuros'));
  const r4 = A.comparePeriods(b, { months: ['2026-11'], throughDay: 8 }, { months: ['2026-12'], throughDay: 7 });
  check('C2 distinto día límite en cada período: no comparable', !r4.comparable && r4.warnings.includes('periodos-distintos')); }
{ const b = A.buildAnalytics([T('2026-01-31', 7), T('2026-02-28', 3), T('2026-03-31', 9)], day(2026, 5, 2));
  const r = A.comparePeriods(b, { months: ['2026-03'] }, { months: ['2026-02'] });
  check('C2 meses enteros marzo (31) frente a febrero (28): comparables como meses naturales, con aviso informativo', r.comparable && r.warnings.includes('duracion-distinta') && r.a.days === 31 && r.b.days === 28);
  const r2 = A.comparePeriods(b, { months: ['2026-01', '2026-02'] }, { months: ['2026-03', '2026-04'] });
  check('C2 enero–febrero (59 días) frente a marzo–abril (61): aviso de duración', r2.warnings.includes('duracion-distinta') && r2.a.days === 59 && r2.b.days === 61); }
{ // C3: media con febrero recortado al día 8
  const b = A.buildAnalytics([T('2026-01-10', 100), T('2026-02-05', 10), T('2026-02-20', 90)], day(2026, 3, 15));
  const jan = A.monthSummary(b, '2026-01'), feb8 = A.monthSummary(b, '2026-02', 8), feb = A.monthSummary(b, '2026-02');
  check('C3 febrero recortado al 8: no es mes completo y conserva el tramo', !feb8.isComplete && !feb8.coversWholeMonth && feb8.throughDay === 8 && feb8.isPastMonth && feb8.totalCents === 1000);
  const avg = A.monthlyAverage([jan, feb8]);
  check('C3 la media no incluye el febrero recortado (solo enero) y lo informa', avg.monthsUsed === 1 && avg.averageCents === 10000 && avg.excludedIncomplete === 1, avg);
  check('C3 con febrero entero, la media usa los dos meses', A.monthlyAverage([jan, feb]).monthsUsed === 2 && A.monthlyAverage([jan, feb]).averageCents === 10000);
  const f31 = A.monthSummary(b, '2026-02', 31);
  check('C3 pedir hasta el 31 en febrero cubre el mes entero (28 días) y sí es completo', f31.throughDay === 28 && f31.coversWholeMonth && f31.isComplete);
  check('C3 día límite no válido (0, 32, 1,5) → error', throws(() => A.monthSummary(b, '2026-02', 0)) && throws(() => A.monthSummary(b, '2026-02', 32)) && throws(() => A.monthSummary(b, '2026-02', 1.5)));
  const cur = A.monthSummary(b, '2026-03', 20);
  check('C3 mes actual hasta el 20 siendo hoy 15: marca días futuros', cur.includesFutureDays && !cur.isComplete); }
{ // C4: mes con tickets solo después del día seleccionado
  const b = A.buildAnalytics([T('2026-10-01', 1), T('2026-11-20', 50), T('2026-12-03', 5)], day(2026, 12, 8));
  const r = A.compareMonthToDate(b, 1);
  check('C4 noviembre 1…8 sin tickets: aviso "sin-registros" del tramo', r.warnings.includes('sin-registros') && r.a.totalCents === 0 && r.a.count === 0, r.warnings);
  check('C4 estado del tramo 1…8 = sin registros; del mes entero = con registros', A.monthStatus(b, '2026-11', 8) === 'sin-registros' && A.monthStatus(b, '2026-11') === 'con-registros');
  check('C4 resumen recortado de noviembre: sin registros', A.monthSummary(b, '2026-11', 8).status === 'sin-registros');
  const z = A.buildAnalytics([T('2026-10-01', 1), T('2026-11-02', 0), T('2026-12-03', 5)], day(2026, 12, 8));
  check('C4 gasto conocido de 0 € (ticket de 0 €) ≠ ausencia de registros', A.monthStatus(z, '2026-11', 8) === 'con-registros' && A.monthSummary(z, '2026-11', 8).totalCents === 0 && !A.compareMonthToDate(z, 1).warnings.includes('sin-registros')); }
{ // C5: importes
  const cases: [unknown, string | number][] = [
    [1.005, 'importe-mas-de-2-decimales'], [1e308, 'importe-fuera-de-rango'], [1e7, 'importe-fuera-de-rango'], [-1e7, 'importe-fuera-de-rango'],
    [Infinity, 'importe-no-numerico'], [-Infinity, 'importe-no-numerico'], [NaN, 'importe-no-numerico'], ['8.78', 'importe-no-numerico'], [null, 'importe-no-numerico'], [undefined, 'importe-no-numerico'],
    [0.1 + 0.2, 'importe-mas-de-2-decimales'], [8.785, 'importe-mas-de-2-decimales'], [0.000000001, 'importe-mas-de-2-decimales'], [5e-324, 'importe-mas-de-2-decimales'],
    [9999999.99, 999999999], [-9999999.99, -999999999], [8.78, 878], [1.15, 115], [0.01, 1], [12, 1200], [0, 0], [-5.5, -550],
  ];
  for (const [amount, expect] of cases) {
    const r = A.normalizeTickets([{ date: '2026-12-01', amount, category: 'Otros' }]);
    const got = typeof expect === 'number' ? r.tickets[0]?.cents : r.invalid[0]?.reason;
    check(`C5 importe ${String(amount)} → ${expect}`, got === expect && (typeof expect === 'number' ? r.invalid.length === 0 : r.tickets.length === 0), got);
  }
  check('C5 toCents rechaza 1.005 y 1e308 (null), acepta 8.78', A.toCents(1.005) === null && A.toCents(1e308) === null && A.toCents(8.78) === 878);
  const orig = [{ date: '2026-12-01', amount: 1.005, category: 'Otros' }, { date: '2026-12-01', amount: 2, category: 'Otros' }]; const copy = JSON.stringify(orig);
  const b = A.buildAnalytics(orig, day(2026, 12, 8));
  check('C5 inválidos excluidos e informados (invalidCount)', b.invalidCount === 1 && b.tickets.length === 1 && A.lastTwelveMonths(b).current.toDate.totalCents === 200);
  check('C5 el inválido conserva la referencia al original, sin modificarlo', b.invalid[0].ticket === orig[0] && JSON.stringify(orig) === copy);
  const many = Array.from({ length: 20000 }, () => ({ date: '2026-12-01', amount: 9999999.99, category: 'Otros' }));
  const t = A.aggregate(A.normalizeTickets(many).tickets);
  check('C5 20 000 tickets al máximo permitido: total exacto y entero seguro', t.totalCents === 20000 * 999999999 && Number.isSafeInteger(t.totalCents)); }
{ // C6: formatos de fecha
  const ok = ['2026-03-01', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00Z', '2024-02-29T00:00:00.000Z'];
  const bad = ['2026-03-01garbage', '2026-03-01T10:00:00.000Z', '2026-03-01T00:00:00.000+01:00', '2026-03-01T00:00:00', '2026-03-01 ', ' 2026-03-01', '2026-3-1', '01/03/2026', '2026-03-01T00:00:00.000Zx', '2025-02-29T00:00:00.000Z', '0000-01-01', 20260301];
  check('C6 formatos de la app aceptados', ok.every(d => A.parseTicketDate(d) !== null));
  for (const d of bad) check(`C6 fecha ${JSON.stringify(d)} rechazada`, A.parseTicketDate(d) === null);
  check('C6 ticket con "2026-03-01garbage" excluido con motivo', A.normalizeTickets([{ date: '2026-03-01garbage', amount: 5, category: 'Otros' }]).invalid[0]?.reason === 'fecha-no-valida'); }
{ // Fechas UTC y cambios de año en cualquier zona horaria
  const r = A.normalizeTickets([T('2026-12-31', 1), T('2027-01-01', 2), T('2026-01-01', 3)]).tickets;
  check('31-dic y 1-ene UTC conservan su año y mes', eq(r.map(t => [t.month, t.day]), [['2026-12', 31], ['2027-01', 1], ['2026-01', 1]]));
  const b = A.buildAnalytics([T('2026-12-10', 40), T('2027-01-10', 60), T('2027-01-20', 5)], day(2027, 1, 15)); const c = A.compareMonthToDate(b, 1);
  check('cambio de año: 15-ene-2027 frente a 1…15-dic-2026', eq(c.a.months, ['2026-12']) && c.a.throughDay === 15 && c.a.totalCents === 4000 && c.b.totalCents === 6000 && c.comparable);
  const l = A.buildAnalytics([T('2027-02-10', 1), T('2028-02-29', 2)], day(2028, 2, 29)); const ly = A.compareMonthToDate(l, 12);
  check('29-feb-2028 frente a feb-2027: tramo común 1…28 y aviso', ly.a.throughDay === 28 && ly.b.throughDay === 28 && ly.warnings.includes('tramo-ajustado') && ly.b.totalCents === 0);
  check('offset no válido → error', throws(() => A.compareMonthToDate(l, 0)) && throws(() => A.compareRecentBlocks(l, 0))); }

// ---------- 13. Precisión: acumulaciones fuera del rango de enteros seguros ----------
{ const MAX = Number.MAX_SAFE_INTEGER;
  const nt = (cents: number, category = 'Otros', person: string | null = 'Ana', merchantKey: string | null = 'x') =>
    ({ cents, month: '2026-11', year: 2026, day: 1, category, person, merchantKey, merchantLabel: 'X', source: { amount: 0, date: '2026-11-01', category } }) as A.NormalizedTicket;
  const overflow = (fn: () => unknown) => { try { fn(); return false; } catch (e) { return e instanceof A.AmountOverflowError && e instanceof RangeError; } };
  check('P1 total [MAX, +2, −2]: desbordamiento intermedio detectado (antes daba MAX − 1)', overflow(() => A.aggregate([nt(MAX), nt(2), nt(-2)])));
  check('P1 desglose por categoría (total compensado en otra categoría) detectado', overflow(() => A.aggregate([nt(MAX, 'A'), nt(-MAX, 'B'), nt(2, 'A')])));
  check('P1 desglose por persona detectado', overflow(() => A.aggregate([nt(MAX, 'A', 'Ana'), nt(-MAX, 'B', 'Luis'), nt(2, 'C', 'Ana')])));
  check('P1 desglose por comercio detectado', overflow(() => A.aggregate([nt(MAX, 'A', 'Ana', 'm1'), nt(-MAX, 'B', 'Luis', 'm2'), nt(2, 'C', 'Pepe', 'm1')])));
  check('P1 negativos: [−MAX, −1] detectado', overflow(() => A.aggregate([nt(-MAX), nt(-1)])));
  check('P1 céntimos de entrada no enteros seguros detectados', overflow(() => A.aggregate([nt(MAX + 1)])) && overflow(() => A.aggregate([nt(0.5)])));
  const m = (totalCents: number) => ({ totalCents, isComplete: true, status: 'con-registros', isHistoryStart: false }) as any;
  check('P1 media [MAX, +2, −2]: detectado', overflow(() => A.monthlyAverage([m(MAX), m(2), m(-2)])));
  check('P1 variación change(−MAX, MAX): detectado', overflow(() => A.change(-MAX, MAX)));
  check('P1 el error es explícito y controlable (nombre y mensaje)', (() => { try { A.aggregate([nt(MAX), nt(1)]); return false; } catch (e: any) { return e.name === 'AmountOverflowError' && /rango exacto/.test(e.message); } })());
  // Límite exacto: llegar a MAX está permitido
  check('P2 [MAX − 1, +1] = MAX exacto (sin error)', A.aggregate([nt(MAX - 1), nt(1)]).totalCents === MAX);
  check('P2 [−MAX + 1, −1] = −MAX exacto', A.aggregate([nt(-MAX + 1), nt(-1)]).totalCents === -MAX);
  check('P2 change(0, MAX) y change(MAX, 0) sin error', A.change(0, MAX).diffCents === MAX && A.change(MAX, 0).diffCents === -MAX);
  check('P2 addCents exacto y comprobado', A.addCents(878, 123456) === 124334 && overflow(() => A.addCents(MAX, 1)));
  // Sumas ordinarias e importes negativos heredados
  const r = A.normalizeTickets([T('2026-11-01', 10), T('2026-11-02', -5.5, 'Otros', 'Devolución'), T('2026-11-03', 0.29), T('2026-11-04', -0.29)]).tickets;
  const ag = A.aggregate(r);
  check('P3 sumas con negativos heredados: 10 − 5,50 + 0,29 − 0,29 = 4,50 €', ag.totalCents === 450 && ag.count === 4);
  check('P3 desglose con negativos: "Devolución" −5,50 €', ag.byMerchant.find((b: any) => b.key === 'devolución')?.cents === -550);
  check('P3 total negativo posible y exacto', A.aggregate(A.normalizeTickets([T('2026-11-01', -3), T('2026-11-02', 1.25)]).tickets).totalCents === -175);
  check('P3 categoryShares con total negativo o 0 → peso null (documentado para F1)', A.categoryShares(A.aggregate(A.normalizeTickets([T('2026-11-01', -3)]).tickets)).every((x: any) => x.share === null));
  // Medias normales
  check('P4 media normal [100, 200, 0] = 100', A.monthlyAverage([m(10000), m(20000), m(0)]).averageCents === 10000);
  check('P4 media con negativos [300, −100] = 100', A.monthlyAverage([m(30000), m(-10000)]).averageCents === 10000);
  check('P4 media con céntimos [8,78; 1,15] = 4,965 € (497 céntimos redondeados al mostrar)', A.monthlyAverage([m(878), m(115)]).averageCents === 496.5); }

// ---------- 14. Pureza y rendimiento ----------
{ const copy = JSON.stringify(hist); A.buildAnalytics(hist, day(2026, 12, 8)); A.lastTwelveMonths(A.buildAnalytics(hist, day(2026, 12, 8)));
  check('no modifica los tickets de entrada', JSON.stringify(hist) === copy);
  check('mismo resultado en dos ejecuciones', JSON.stringify(A.lastTwelveMonths(A.buildAnalytics(hist, day(2026, 12, 8))).complete) === JSON.stringify(A.lastTwelveMonths(A.buildAnalytics(hist, day(2026, 12, 8))).complete)); }
{ const cats = ['Alimentación', 'Restaurantes', 'Ocio', 'Hogar', 'Otros']; const big = Array.from({ length: 50000 }, (_, i) => T(`${2022 + (i % 5)}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, 1 + (i % 500) / 100, cats[i % 5], `Comercio ${i % 300}`, i % 3 ? 'Ana' : null));
  const t0 = performance.now(); const b = A.buildAnalytics(big, day(2026, 12, 8)); A.lastTwelveMonths(b); A.yearlySummaries(b); A.compareRecentBlocks(b, 3); A.compareMonthToDate(b, 1); A.compareYears(b, 2025, 2026);
  const ms = performance.now() - t0; check(`50 000 tickets: todo calculado en ${ms.toFixed(0)} ms (< 1000)`, ms < 1000); }

console.log(`Zona ${TZ_REAL} → ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
