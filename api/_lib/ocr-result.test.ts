// Pruebas de la interpretación conservadora del OCR (api/_lib/ocr-result.ts).
// Solo datos FICTICIOS; "hoy" se fija en cada prueba. Sin red, sin Gemini, sin Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx api/_lib/ocr-result.test.ts            VERBOSE=1 para listar también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. Vercel no lo publica (carpeta con prefijo "_").
import { buildOcrResult, interpretAmount, interpretDate, todayInSpain, UnreadableOcrResponse, type DateWarning } from './ocr-result';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HOY = '2026-12-12';

// interpretDate(raw, fecha normalizada por Gemini, hoy) → { date, warnings }
const D = (raw: unknown, model: unknown, date: string, warnings: DateWarning[], today = HOY) => {
  const r = interpretDate(raw, model, today);
  check(`fecha ${JSON.stringify(raw)} / modelo ${JSON.stringify(model)} → ${date || '(vacía)'} ${warnings.join(',')}`, eq(r, { date, warnings }), r);
};

// ---------- 1. Formatos españoles válidos ----------
D('12/11/2026', '2026-11-12', '2026-11-12', []);
D('12-11-2026', '2026-11-12', '2026-11-12', []);
D('12.11.2026', '2026-11-12', '2026-11-12', []);
D('2/11/2026', '2026-11-02', '2026-11-02', []);
D('02/11/2026 14:35', '2026-11-02', '2026-11-02', []);           // con hora
D('FECHA: 02/11/2026  HORA: 14:35:10', '2026-11-02', '2026-11-02', []);
D('2026-11-12', '2026-11-12', '2026-11-12', []);                   // ISO impresa
D('2026/11/12', '2026-11-12', '2026-11-12', []);
D('12 nov 2026', '2026-11-12', '2026-11-12', []);
D('12-NOV-2026', '2026-11-12', '2026-11-12', []);
D('12 de noviembre de 2026', '2026-11-12', '2026-11-12', []);
D('1 dic. 2026', '2026-12-01', '2026-12-01', []);
D('5 sept 2026', '2026-09-05', '2026-09-05', []);                  // 98 días: no es antigua
D('03/12/2026', '2026-12-03', '2026-12-03', []);                    // día primero: 3 de diciembre, no 12 de marzo

// ---------- 2. Años de dos cifras: se interpretan 20AA, siempre con aviso ----------
D('12/11/26', '2026-11-12', '2026-11-12', ['anio-2-cifras']);
D('12-11-26', '2026-11-12', '2026-11-12', ['anio-2-cifras']);
D('12 nov 26', '2026-11-12', '2026-11-12', ['anio-2-cifras']);
D('12/11/25', '2025-11-12', '2025-11-12', ['anio-2-cifras', 'antigua']);
// El caso del problema: el ticket dice 26 y Gemini normaliza 2025 → prevalece lo impreso, con aviso
D('12/11/26', '2025-11-12', '2026-11-12', ['anio-2-cifras', 'discrepancia']);

// ---------- 3. Normalización que contradice lo impreso ----------
D('12/11/2026', '2025-11-12', '2026-11-12', ['discrepancia']);      // año distinto (una cifra)
D('12/11/2026', '2026-12-11', '2026-11-12', ['discrepancia']);      // día y mes intercambiados
D('12/11/2026', '2024-11-12', '2026-11-12', ['discrepancia']);
D('12/11/2026', 'basura', '2026-11-12', ['discrepancia']);
D('12/11/2026', '', '2026-11-12', []);                              // sin normalización: vale lo impreso
D('12/11/2026', null, '2026-11-12', []);

// ---------- 4. Sin año: nunca se completa con el año actual ----------
D('12/11', '2026-11-12', '', ['sin-anio']);
D('12-11', '', '', ['sin-anio']);
D('12 nov', '2026-11-12', '', ['sin-anio']);
D('12 de noviembre', '', '', ['sin-anio']);

// ---------- 5. Ambigüedad irresoluble → vacía ----------
D('11/25/2026', '2026-11-25', '', ['ambigua']);                     // solo válido en orden mes/día
D('12/11/2026 13/11/2026', '2026-11-12', '', ['ambigua']);           // dos fechas distintas
D('12/11/2026 12/11', '2026-11-12', '', ['ambigua']);               // una completa y otra sin año
D('12/11/2026 12-11-2026', '2026-11-12', '2026-11-12', []);         // repetida e idéntica: válida

// ---------- 6. No reconocida → vacía ----------
D('31/02/26', '2026-03-03', '', ['no-reconocida']);                 // no existe
D('29/02/2025', '2025-03-01', '', ['no-reconocida']);               // 2025 no es bisiesto
D('29/02/2024', '2024-02-29', '2024-02-29', ['antigua']);           // bisiesto válido
D('32/13/2026', '', '', ['no-reconocida']);
D('2026-13-01', '', '', ['no-reconocida']);
D('ilegible', '2026-11-12', '', ['no-reconocida']);
D('20261112', '2026-11-12', '', ['no-reconocida']);                 // compacta: no se adivina
D('12:30', '', '', ['no-reconocida']);                               // solo hora
D('1/1/1', '', '', ['no-reconocida']);
D('123/11/2026', '', '', ['no-reconocida']);
D('12/111/2026', '', '', ['no-reconocida']);
D('12/11/20261', '', '', ['no-reconocida']);
D('x'.repeat(500), '', '', ['no-reconocida']);                      // texto muy largo

// ---------- 7. Sin fecha impresa ----------
D('', '', '', []);
D('', '2026-11-12', '', ['sin-fecha-impresa']);                     // fecha sin respaldo impreso: no se acepta
D('   ', '2026-11-12', '', ['sin-fecha-impresa']);
D(null, '2026-11-12', '', ['sin-fecha-impresa']);
D(42, 42, '', []);

// ---------- 8. Antiguas y futuras: se aceptan con aviso ----------
D('12/12/2026', '', '2026-12-12', []);                              // hoy
D('13/12/2026', '', '2026-12-13', ['futura']);                      // mañana: ya es futura (sin margen)
D('14/12/2026', '', '2026-12-14', ['futura']);
D('12/12/2027', '', '2027-12-12', ['futura']);                      // año +1
D('12/12/2036', '', '2036-12-12', ['futura']);
D('15/06/2026', '', '2026-06-15', []);                              // 180 días: límite
D('14/06/2026', '', '2026-06-14', ['antigua']);                     // 181 días
D('12/12/2025', '', '2025-12-12', ['antigua']);                     // año −1
D('05/11/2016', '', '2016-11-05', ['antigua']);                     // histórico legítimo: se acepta
D('05/11/1999', '', '1999-11-05', ['antigua']);
D('05/11/99', '', '2099-11-05', ['anio-2-cifras', 'futura']);       // 99 → 2099, con avisos (nunca silencioso)
// Fin de año: un ticket del 31/12 leído el 2 de enero no es antiguo
D('31/12/26', '2026-12-31', '2026-12-31', ['anio-2-cifras'], '2027-01-02');

// ---------- 9. Importe ----------
check('importe 8.78', interpretAmount(8.78) === 8.78);
check('importe 8.784 → null (no se redondea)', interpretAmount(8.784) === null);
check('importe 0 → null (nunca un 0 válido)', interpretAmount(0) === null);
check('importe 0.004 → null', interpretAmount(0.004) === null);
check('importe negativo → null', interpretAmount(-5) === null);
check('importe NaN → null', interpretAmount(NaN) === null);
check('importe Infinity → null', interpretAmount(Infinity) === null);
check('importe texto → null', interpretAmount('8,78') === null);
check('importe null → null', interpretAmount(null) === null);
check('importe 1e7 → null', interpretAmount(1e7) === null);
check('importe 9999999.99 válido', interpretAmount(9999999.99) === 9999999.99);

// ---------- 10. Lectura parcial ----------
const B = (raw: unknown) => buildOcrResult(raw, HOY);
const full = B({ merchant: ' Frutería Ficticia ', amount: 12.5, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Alimentación' });
check('completa', eq(full, { merchant: 'Frutería Ficticia', amount: 12.5, date: '2026-12-10', dateRaw: '10/12/2026', dateWarnings: [], category: 'Alimentación' }), full);

const noDate = B({ merchant: 'Bar Inventado', amount: 3.2, dateRaw: '', date: '', category: 'Restaurantes' });
check('sin fecha: se conservan comercio e importe', noDate.merchant === 'Bar Inventado' && noDate.amount === 3.2 && noDate.date === '', noDate);

const badDate = B({ merchant: 'Bar Inventado', amount: 3.2, dateRaw: '31/02/26', date: '2026-02-31', category: 'Restaurantes' });
check('fecha imposible: se conserva el resto', badDate.merchant === 'Bar Inventado' && badDate.amount === 3.2 && badDate.date === '' && eq(badDate.dateWarnings, ['no-reconocida']), badDate);

const badAmount = B({ merchant: 'Tienda X', amount: '12,50', dateRaw: '10/12/2026', date: '2026-12-10', category: 'Compras' });
check('importe en texto: null y se conserva el resto', badAmount.amount === null && badAmount.date === '2026-12-10' && badAmount.merchant === 'Tienda X', badAmount);

const zeroAmount = B({ merchant: 'Tienda X', amount: 0, dateRaw: '10/12/2026' });
check('importe 0: null, no un cero válido', zeroAmount.amount === null, zeroAmount);

const onlyAmount = B({ amount: 7 });
check('solo importe: válido, resto vacío, categoría sin reconocer', eq(onlyAmount, { merchant: '', amount: 7, date: '', dateRaw: '', dateWarnings: [], category: '' }), onlyAmount);

const onlyRaw = B({ dateRaw: '10/12' });
check('solo fecha impresa sin año: válido (el usuario la completa)', onlyRaw.date === '' && eq(onlyRaw.dateWarnings, ['sin-anio']), onlyRaw);

check('categoría fuera de lista → vacía (el cliente propone Otros con aviso)', B({ merchant: 'A', category: 'Juguetes' }).category === '');
check('categoría Otros legítima se conserva', B({ merchant: 'A', category: 'Otros' }).category === 'Otros');
check('categoría con espacios se acepta', B({ merchant: 'A', category: ' Salud ' }).category === 'Salud');
check('comercio se recorta a 120', B({ merchant: 'M'.repeat(300) }).merchant.length === 120);
check('dateRaw de 80 caracteres no se recorta', B({ merchant: 'A', dateRaw: '1'.repeat(80) }).dateRaw.length === 80);
check('dateRaw de 500 se acorta solo para mostrar (120 + «…»)', B({ merchant: 'A', dateRaw: '1'.repeat(500) }).dateRaw === '1'.repeat(120) + '…');
check('campos de tipo incorrecto se ignoran', eq(B({ merchant: 5, amount: 4, dateRaw: {}, date: 7, category: [] }), { merchant: '', amount: 4, date: '', dateRaw: '', dateWarnings: [], category: '' }));
check('campos extra no pasan a la respuesta', !('secret' in (B({ merchant: 'A', secret: 'x' }) as object)));

// Nada aprovechable → UnreadableOcrResponse (422): formulario manual
const throws = (raw: unknown) => { try { B(raw); return false; } catch (e) { return e instanceof UnreadableOcrResponse; } };
check('vacío {} → ilegible', throws({}));
check('todo vacío → ilegible', throws({ merchant: '  ', amount: null, dateRaw: '', date: '', category: 'Otros' }));
check('solo fecha normalizada sin impresa → ilegible', throws({ date: '2026-12-10' }));
check('solo categoría → ilegible', throws({ category: 'Ocio' }));
check('importe 0 y nada más → ilegible', throws({ amount: 0 }));
check('null → ilegible', throws(null));
check('array → ilegible', throws([{ merchant: 'A' }]));
check('texto → ilegible', throws('{"merchant":"A"}'));

// ================= Defectos de la auditoría de Codex (reproducción exacta) =================
// B2: nada se recorta antes de buscar fechas
D('Fecha compra: 10/12/2026; Fecha devolución: 10/12/2025', '2026-12-10', '', ['ambigua']);
D('Fecha 10/12/2026 ' + 'x'.repeat(100) + ' 10/12/2025', '2026-12-10', '', ['no-reconocida']); // > límite: pendiente
{
  const exact = 'Fecha 10/12/2026 ' + 'x'.repeat(120 - 17);
  check('B2 texto de exactamente 120 caracteres se interpreta', exact.length === 120 && interpretDate(exact, '', HOY).date === '2026-12-10');
  check('B2 texto de 121 caracteres → pendiente', interpretDate(exact + 'x', '', HOY).date === '' && eq(interpretDate(exact + 'x', '', HOY).warnings, ['no-reconocida']));
  const r = B({ merchant: 'Tienda', amount: 5, dateRaw: 'Fecha compra: 10/12/2026; Fecha devolución: 10/12/2025', date: '2026-12-10' });
  check('B2 buildOcrResult: fecha vacía y dateRaw completo', r.date === '' && r.dateRaw.endsWith('10/12/2025') && eq(r.dateWarnings, ['ambigua']), r);
}
// B3: cualquier fecha posterior a hoy avisa, también con cambio de año
D('01/01/2027', '2027-01-01', '2027-01-01', ['futura'], '2026-12-31');
D('01/01/27', '2027-01-01', '2027-01-01', ['anio-2-cifras', 'futura'], '2026-12-31');
D('31/12/2026', '2026-12-31', '2026-12-31', [], '2026-12-31');
D('30/12/2026', '2026-12-30', '2026-12-30', [], '2026-12-31');
// B4: ningún importe se redondea
check('B4 1.005 → null', interpretAmount(1.005) === null);
check('B4 0.005 → null', interpretAmount(0.005) === null);
check('B4 8.784 → null', interpretAmount(8.784) === null);
check('B4 12.345 → null', interpretAmount(12.345) === null);
check('B4 0.01 válido', interpretAmount(0.01) === 0.01);
check('B4 8.78 válido', interpretAmount(8.78) === 8.78);
check('B4 1234.5 válido', interpretAmount(1234.5) === 1234.5);
check('B4 buildOcrResult con 1.005: importe null y resto conservado', (() => { const r = B({ merchant: 'T', amount: 1.005, dateRaw: '10/12/2026', date: '2026-12-10' }); return r.amount === null && r.merchant === 'T' && r.date === '2026-12-10'; })());
// Otros riesgos: DD/MM frente a MM/DD
D('05/11/2026', '2026-11-05', '2026-11-05', []);                        // español habitual: sin aviso
D('05/11/2026', '2026-05-11', '2026-11-05', ['discrepancia']);          // Gemini leyó MM/DD: revisión
D('11/25/2026', '2026-11-25', '', ['ambigua']);
// Signos de duda y alternativas
D('10/12/202?', '2026-12-10', '', ['ambigua']);
D('¿10/12/2026?', '2026-12-10', '', ['ambigua']);
D('10/12/2025 o 2026', '2026-12-10', '', ['ambigua']);
D('10/12/2025 ó 2026', '2026-12-10', '', ['ambigua']);
D('10/12/2025 2026', '2026-12-10', '', ['ambigua']);                     // año suelto adicional
D('10/12/2025/26', '2026-12-10', '', ['no-reconocida']);
D('10/12/25-26', '2026-12-10', '', ['no-reconocida']);
D('10/12/2026 | 11/12/2026', '2026-12-10', '', ['ambigua']);
D('10/12/2026*', '2026-12-10', '', ['ambigua']);
D('10 u 11/12/2026', '2026-12-10', '', ['ambigua']);
D('2026', '', '', ['no-reconocida']);
// Palabras que contienen «o» no son alternativas
D('10 de octubre de 2026', '2026-10-10', '2026-10-10', []);
D('10 nov 2026', '2026-11-10', '2026-11-10', []);
D('FECHA OPERACION 10/11/2026', '2026-11-10', '2026-11-10', []);

// ================= Segunda auditoría de Codex =================
// C1: la longitud se comprueba sobre el texto completo, antes de recortar espacios
{
  const spaced = '10/12/2026' + ' '.repeat(200) + '10/12/2025';
  D(spaced, '2026-12-10', '', ['no-reconocida']);
  D('   10/12/2026' + ' '.repeat(150), '2026-12-10', '', ['no-reconocida']);     // espacios de relleno también cuentan
  D(' '.repeat(110) + '10/12/2026', '2026-12-10', '2026-12-10', []);           // 120 exactos: se interpreta
  D(' '.repeat(111) + '10/12/2026', '2026-12-10', '', ['no-reconocida']);      // 121: pendiente
  const r = B({ merchant: 'Tienda X', amount: 5, dateRaw: spaced, date: '2026-12-10', category: 'Compras' });
  check('C1 buildOcrResult: fecha vacía, resto conservado', r.date === '' && r.merchant === 'Tienda X' && r.amount === 5 && r.category === 'Compras', r);
}
// C2: formato declarado en el ticket
D('DATE (MM/DD/YYYY): 11/12/2026', '2026-11-12', '2026-11-12', ['formato-mes-dia']);   // caso de Codex
D('DATE (MM/DD/YYYY): 11/12/2026', '2026-12-11', '2026-11-12', ['formato-mes-dia', 'discrepancia']);
D('DATE (MM/DD/YYYY): 11/12/2026', '', '2026-11-12', ['formato-mes-dia']);
D('mm-dd-yy 11-12-26', '', '2026-11-12', ['anio-2-cifras', 'formato-mes-dia']);
D('MM/DD/YYYY 11/25/2026', '2026-11-25', '2026-11-25', ['formato-mes-dia']);          // inequívoca con el formato declarado
D('MM/DD/YYYY 25/11/2026', '2026-11-25', '', ['ambigua']);                           // contradice el formato declarado
D('FECHA (DD/MM/AAAA): 11/12/2026', '2026-12-11', '2026-12-11', []);                 // español declarado: sin aviso
D('DD/MM/YY 11/12/26', '2026-12-11', '2026-12-11', ['anio-2-cifras']);
D('DD/MM/YYYY MM/DD/YYYY 11/12/2026', '', '', ['ambigua']);                          // declaraciones contradictorias
D('YYYY/DD/MM 2026/11/12', '', '', ['ambigua']);                                     // orden no admitido
D('YYYY-MM-DD 2026-11-12', '2026-11-12', '2026-11-12', []);
D('YYYY-MM-DD 12/11/2026', '', '', ['ambigua']);                                     // contradicción
D('DD/MM/AAAA 2026-11-12', '', '', ['ambigua']);                                     // contradicción
D('MM/DD/YYYY 12 nov 2026', '2026-11-12', '2026-11-12', []);                         // el mes en texto no depende del orden
D('11/12/2026', '2026-12-11', '2026-12-11', []);                                     // sin declaración: DD/MM habitual
// C3: meses solo con nombre completo o abreviatura válida
D('12 novedades 2026', '2026-11-12', '', ['no-reconocida']);                          // caso de Codex
D('12 marcas 2026', '', '', ['no-reconocida']);
D('12 juntas 2026', '', '', ['no-reconocida']);
D('12 octavo 2026', '', '', ['no-reconocida']);
D('12 abrigo 2026', '', '', ['no-reconocida']);
D('12 mayonesa 26', '', '', ['no-reconocida']);
D('12 dicho', '', '', ['no-reconocida']);
D('12 nov 26', '2026-11-12', '2026-11-12', ['anio-2-cifras']);
D('12 NOV. 2026', '2026-11-12', '2026-11-12', []);
D('12-nov-2026', '2026-11-12', '2026-11-12', []);
D('12 de noviembre de 2026', '2026-11-12', '2026-11-12', []);
D('5 de septiembre de 2026', '', '2026-09-05', []);
D('5 setiembre 2026', '', '2026-09-05', []);
D('5 sept. 2026', '', '2026-09-05', []);
D('12 diciembre', '', '', ['sin-anio']);
D('1 de enero de 2026', '', '2026-01-01', ['antigua']);

// ---------- 11. Hoy en España ----------
check('hoy en España (23:30 UTC del 31-dic = 1-ene)', todayInSpain(new Date(Date.UTC(2026, 11, 31, 23, 30))) === '2027-01-01');
check('hoy en España (verano, 22:30 UTC = 00:30)', todayInSpain(new Date(Date.UTC(2026, 6, 14, 22, 30))) === '2026-07-15');
check('hoy en España (mediodía)', todayInSpain(new Date(Date.UTC(2026, 11, 12, 12))) === '2026-12-12');

console.log(`\nocr-result: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
