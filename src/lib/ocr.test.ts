// Pruebas de la lógica del formulario y del OCR en el cliente (src/lib/ocr.ts), más el contrato
// servidor → cliente con api/_lib/ocr-result.ts. Solo datos FICTICIOS; sin red, sin Gemini, sin Neon.
//
// Uso (desde la raíz del proyecto):
//   npx tsx src/lib/ocr.test.ts            VERBOSE=1 para listar también las superadas
// Termina con código 0 si todo pasa y 1 si alguna falla. Vite no lo incluye en la compilación.
import * as O from './ocr';
import { buildOcrResult } from '../../api/_lib/ocr-result';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra: unknown = '') => { cond ? pass++ : fail++; if (!cond || process.env.VERBOSE) console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== '' ? ' — ' + JSON.stringify(extra) : ''}`); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 1. Normalización defensiva de la respuesta 200 ----------
const n1 = O.normalizeOcrResponse({ merchant: 'Frutería Ficticia', amount: 12.5, date: '2026-12-10', dateRaw: '10/12/2026', dateWarnings: [], category: 'Alimentación' }, '2026-12-12');
check('completa: sin campos pendientes', eq(n1.missing, []) && n1.amount === 12.5 && n1.date === '2026-12-10', n1);

const n2 = O.normalizeOcrResponse({ merchant: 'Bar', amount: null, date: '', dateRaw: '', dateWarnings: [], category: 'Restaurantes' });
check('parcial: importe null y fecha vacía pendientes', eq(n2.missing, ['amount', 'date']) && n2.amount === null && n2.date === '', n2);

check('importe 0 → null', O.normalizeOcrResponse({ amount: 0 }).amount === null);
check('importe negativo → null', O.normalizeOcrResponse({ amount: -3 }).amount === null);
check('importe texto → null', O.normalizeOcrResponse({ amount: '8,78' }).amount === null);
check('importe con 3 decimales → null', O.normalizeOcrResponse({ amount: 8.785 }).amount === null);
check('importe 1e7 → null', O.normalizeOcrResponse({ amount: 1e7 }).amount === null);
check('fecha imposible → vacía con aviso', (() => { const r = O.normalizeOcrResponse({ date: '2026-02-30' }); return r.date === '' && eq(r.dateWarnings, ['no-reconocida']); })());
check('fecha en formato español → vacía con aviso', O.normalizeOcrResponse({ date: '10/12/2026' }).date === '');
check('fecha con hora → vacía', O.normalizeOcrResponse({ date: '2026-12-10T00:00:00Z' }).date === '');
check('avisos desconocidos se descartan', eq(O.normalizeOcrResponse({ date: '2026-12-14', dateRaw: '14/12/2026', dateWarnings: ['futura', 'hack', 7, 'futura'] }, '2026-12-12').dateWarnings, ['futura']));
check('avisos no array → []', eq(O.normalizeOcrResponse({ dateWarnings: 'futura' }).dateWarnings, []));
check('categoría fuera de lista → Otros', O.normalizeOcrResponse({ category: '<script>' }).category === 'Otros');
check('cuerpo null → todo vacío', eq(O.normalizeOcrResponse(null).missing, ['merchant', 'amount', 'date']));
check('cuerpo array → todo vacío', eq(O.normalizeOcrResponse([1, 2]).missing, ['merchant', 'amount', 'date']));
check('cuerpo texto → todo vacío', O.normalizeOcrResponse('x').merchant === '');

// ---------- 2. Clasificación de fallos ----------
const C = (status: number, code: unknown, want: O.OcrFailure) => check(`fallo ${status} ${String(code)} → ${want}`, O.classifyOcrFailure(status, code) === want);
C(413, 'image-too-large', 'image');
C(415, 'image-format', 'image');
C(400, 'image-invalid', 'image');
C(400, undefined, 'image');
C(413, undefined, 'image');                 // 413 de la plataforma sin JSON
C(422, 'unreadable', 'unreadable');
C(422, undefined, 'unreadable');
C(502, 'service', 'service');
C(503, 'unavailable', 'service');
C(504, undefined, 'service');               // tiempo agotado en Vercel (HTML, sin JSON)
C(429, undefined, 'service');
C(500, undefined, 'service');
C(0, undefined, 'service');                 // red caída
C(401, undefined, 'session');
C(200, 'image-format', 'image');            // el código del cuerpo manda si existe
check('cada fallo visible tiene mensaje', ['image', 'unreadable', 'service'].every(k => O.OCR_FAILURE_MESSAGES[k as O.OcrFailure].length > 20));
check('mensajes distintos para imagen, lectura y servicio', new Set([O.OCR_FAILURE_MESSAGES.image, O.OCR_FAILURE_MESSAGES.unreadable, O.OCR_FAILURE_MESSAGES.service]).size === 3);
check('ningún mensaje promete guardar', Object.values(O.OCR_FAILURE_MESSAGES).every(m => !/guardad/i.test(m)));

// ---------- 3. Mensaje de lectura parcial ----------
check('sin pendientes → sin mensaje', O.partialReadMessage([]) === '');
check('solo fecha', O.partialReadMessage(['date']) === 'No se ha podido leer la fecha: complétalo a mano.');
check('importe y fecha', O.partialReadMessage(['amount', 'date']) === 'No se ha podido leer el importe y la fecha: complétalos a mano.');
check('tres campos → mensaje de lectura fallida', O.partialReadMessage(['merchant', 'amount', 'date']) === O.OCR_FAILURE_MESSAGES.unreadable);

// ---------- 4. Avisos de fecha ----------
const ALL: O.DateWarning[] = ['anio-2-cifras', 'sin-anio', 'no-reconocida', 'ambigua', 'discrepancia', 'sin-fecha-impresa', 'antigua', 'futura'];
check('cada aviso tiene texto', ALL.every(w => O.dateWarningText(w, '12/11/26').length > 20));
check('el aviso muestra lo impreso', O.dateWarningText('anio-2-cifras', '12/11/26').includes('«12/11/26»'));
check('sin impreso no muestra comillas vacías', !O.dateWarningText('anio-2-cifras', '').includes('«'));
check('sin avisos → sin revisión pendiente', O.dateReviewFrom(O.normalizeOcrResponse({ date: '2026-12-10', dateRaw: '10/12/2026' }, '2026-12-12')) === null);
check('con avisos → revisión pendiente', eq(O.dateReviewFrom(O.normalizeOcrResponse({ date: '2026-12-10', dateRaw: '10/12/26', dateWarnings: ['anio-2-cifras'] }, '2026-12-12')), { warnings: ['anio-2-cifras'], raw: '10/12/26', reviewed: false }));

// ---------- 5. Confirmar: nunca se guarda con datos inválidos ni con un aviso sin revisar ----------
const V = (d: Partial<O.DraftInput>) => O.validateDraft({ amountInput: '8,78', date: '2026-12-10', needsUser: false, dateReview: null, ...d });
const pending: O.DateReview = { warnings: ['anio-2-cifras'], raw: '10/12/26', reviewed: false };
check('válido → ok con importe numérico', eq(V({}), { ok: true, amount: 8.78 }));
check('importe vacío bloquea', !V({ amountInput: '' }).ok);
check('importe 0 bloquea', !V({ amountInput: '0' }).ok);
check('importe 0,00 bloquea', !V({ amountInput: '0,00' }).ok);
check('importe texto bloquea', !V({ amountInput: 'doce' }).ok);
check('importe 3 decimales bloquea', !V({ amountInput: '8,785' }).ok);
check('importe 1.234,56 válido', eq(V({ amountInput: '1.234,56' }), { ok: true, amount: 1234.56 }));
check('importe "12 €" válido', eq(V({ amountInput: '12 €' }), { ok: true, amount: 12 }));
check('fecha vacía bloquea', !V({ date: '' }).ok);
check('fecha imposible bloquea', !V({ date: '2026-02-30' }).ok);
check('fecha española bloquea', !V({ date: '10/12/2026' }).ok);
check('fecha undefined bloquea', !V({ date: undefined as unknown as string }).ok);
check('aviso sin revisar bloquea', !V({ dateReview: pending }).ok);
check('aviso sin revisar: mensaje claro', (V({ dateReview: pending }) as { error: string }).error.includes('He revisado la fecha'));
check('aviso revisado permite confirmar', V({ dateReview: { ...pending, reviewed: true } }).ok);
check('aviso revisado no evita la validación de fecha', !V({ date: '', dateReview: { ...pending, reviewed: true } }).ok);
check('ticket nuevo sin usuario bloquea', !V({ needsUser: true }).ok);
check('fecha histórica legítima revisada se acepta', V({ date: '2016-11-05', dateReview: { warnings: ['antigua'], raw: '05/11/2016', reviewed: true } }).ok);

// ---------- 6. Contrato servidor → cliente (lectura de Gemini simulada) ----------
const HOY = '2026-12-12';
const flow = (gemini: unknown, today = HOY) => O.normalizeOcrResponse(JSON.parse(JSON.stringify(buildOcrResult(gemini, today))), today);

const f1 = flow({ merchant: 'Bar Inventado', amount: 4.5, dateRaw: '10/12/26', date: '2025-12-10', category: 'Restaurantes' });
check('año 26 normalizado como 2025 → 2026-12-10 con avisos y revisión obligatoria',
  f1.date === '2026-12-10' && eq(f1.dateWarnings, ['anio-2-cifras', 'discrepancia']) && !V({ date: f1.date, dateReview: O.dateReviewFrom(f1) }).ok, f1);

const f2 = flow({ merchant: 'Bar Inventado', amount: 4.5, dateRaw: '10/12', date: '2026-12-10', category: 'Restaurantes' });
check('sin año → fecha vacía (no el año actual) y Confirmar bloqueado', f2.date === '' && eq(f2.missing, ['date']) && !V({ date: f2.date }).ok, f2);

const f3 = flow({ merchant: 'Tienda X', amount: null, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Compras' });
check('importe ilegible → vacío, no 0, y Confirmar bloqueado hasta escribirlo', f3.amount === null && !V({ amountInput: '' }).ok, f3);

const f4 = flow({ merchant: 'Tienda X', amount: 20, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Compras' });
check('lectura limpia → sin avisos, se puede confirmar', eq(f4.dateWarnings, []) && eq(f4.missing, []) && V({ date: f4.date, dateReview: O.dateReviewFrom(f4) }).ok, f4);

const f5 = flow({ merchant: 'Óptica Ficticia', amount: 80, dateRaw: '05/11/2016', date: '2016-11-05', category: 'Salud' });
check('ticket histórico → fecha conservada con aviso «antigua»', f5.date === '2016-11-05' && eq(f5.dateWarnings, ['antigua']), f5);

// ================= Defectos de la auditoría de Codex (reproducción exacta) =================

// ---------- B1. El aviso no desaparece al editar la fecha ----------
{
  const ocr = flow({ merchant: 'Bar Inventado', amount: 4.5, dateRaw: '10/12/25', date: '2025-12-10', category: 'Restaurantes' });
  let review = O.dateReviewFrom(ocr);
  check('B1 lectura 2025-12-10 con aviso', ocr.date === '2025-12-10' && review !== null && review.warnings.includes('anio-2-cifras'), ocr);
  // El usuario cambia solo el día: el aviso sigue y Confirmar sigue bloqueado
  review = O.dateReviewAfterEdit(review);
  check('B1 cambiar el día (2025-12-11) mantiene el aviso', review !== null && eq(review.warnings, ocr.dateWarnings) && review.reviewed === false);
  check('B1 cambiar el día no permite confirmar', !V({ date: '2025-12-11', dateReview: review }).ok);
  // Marca la casilla sobre la fecha final → se puede confirmar
  review = { ...review!, reviewed: true };
  check('B1 casilla marcada sobre la fecha final → confirmar', V({ date: '2025-12-11', dateReview: review }).ok);
  // Vuelve a cambiar la fecha tras marcarla → la marca se anula
  review = O.dateReviewAfterEdit(review);
  check('B1 cambiar la fecha tras revisarla anula la revisión', review!.reviewed === false && !V({ date: '2026-12-11', dateReview: review }).ok);
  check('B1 corregir el año tampoco basta sin la casilla', !V({ date: '2026-12-10', dateReview: O.dateReviewAfterEdit(review) }).ok);
  check('B1 sin aviso (manual / edición) la edición de fecha no crea uno', O.dateReviewAfterEdit(null) === null && V({ date: '2026-12-11', dateReview: O.dateReviewAfterEdit(null) }).ok);
  // Fecha vacía con aviso (sin año): escribirla no basta, hay que revisarla
  const noYear = flow({ merchant: 'Bar', amount: 2, dateRaw: '10/12' });
  const r2 = O.dateReviewAfterEdit(O.dateReviewFrom(noYear));
  check('B1 sin año: al escribir la fecha el aviso sigue y bloquea', r2 !== null && r2.warnings.includes('sin-anio') && !V({ date: '2026-12-10', dateReview: r2 }).ok);
}

// ---------- B2. El recorte de dateRaw no oculta otra fecha ----------
{
  const raw = 'Fecha compra: 10/12/2026; Fecha devolución: 10/12/2025';
  const f = flow({ merchant: 'Tienda X', amount: 20, dateRaw: raw, date: '2026-12-10', category: 'Compras' });
  check('B2 compra 10/12/2026 + devolución 10/12/2025 → fecha vacía (ambigua)', f.date === '' && f.dateWarnings.includes('ambigua') && !V({ date: f.date }).ok, f);
  check('B2 la fecha impresa completa llega al formulario', f.dateRaw === raw);
  const long = 'Fecha 10/12/2026 ' + 'x'.repeat(200) + ' 10/12/2025';
  const g = flow({ merchant: 'Tienda X', amount: 20, dateRaw: long, date: '2026-12-10' });
  check('B2 texto más largo que el límite → fecha pendiente, nunca parcial', g.date === '' && g.dateWarnings.length > 0, g);
  // Respuesta alterada: date válida con un dateRaw que contiene otra fecha
  const h = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: raw, dateWarnings: [] }, HOY);
  check('B2 el cliente también rechaza la fecha si dateRaw contiene otra', h.date === '' && h.dateWarnings.includes('ambigua'), h);
}

// ---------- B3. Fechas futuras y cambio de año ----------
{
  const f = flow({ merchant: 'Bar', amount: 3, dateRaw: '01/01/2027', date: '2027-01-01' }, '2026-12-31');
  check('B3 el 31/12/2026 una fecha 01/01/2027 avisa «futura»', f.date === '2027-01-01' && eq(f.dateWarnings, ['futura']), f);
  check('B3 futura sin revisar bloquea; revisada se acepta (futura legítima)',
    !V({ date: f.date, dateReview: O.dateReviewFrom(f) }).ok && V({ date: f.date, dateReview: { ...O.dateReviewFrom(f)!, reviewed: true } }).ok);
  check('B3 no se sustituye por hoy', f.date !== '2026-12-31');
  const g = flow({ merchant: 'Bar', amount: 3, dateRaw: '31/12/2026', date: '2026-12-31' }, '2026-12-31');
  check('B3 la fecha de hoy no avisa', eq(g.dateWarnings, []) && g.date === '2026-12-31', g);
  // Respuesta alterada: el servidor no avisó, el cliente recalcula
  const h = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2027-01-01', dateRaw: '01/01/2027', dateWarnings: [] }, '2026-12-31');
  check('B3 el cliente añade «futura» aunque el servidor no la envíe', h.date === '2027-01-01' && h.dateWarnings.includes('futura'), h);
  const old = flow({ merchant: 'Óptica', amount: 80, dateRaw: '05/11/2016', date: '2016-11-05' });
  check('B3 se conservan los avisos de fechas históricas', eq(old.dateWarnings, ['antigua']));
}

// ---------- B4. Sin redondeo silencioso de importes ----------
for (const [amount, want] of [[8.784, null], [1.005, null], [0.005, null], [8.78, 8.78], [0.01, 0.01], [1234.56, 1234.56], [0, null], [-1, null]] as const) {
  const f = flow({ merchant: 'Tienda X', amount, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Compras' });
  const amountInput = f.amount !== null ? String(f.amount).replace('.', ',') : '';
  check(`B4 importe OCR ${amount} → ${want}`, f.amount === want, f);
  check(`B4 importe OCR ${amount}: resto del ticket conservado`, f.merchant === 'Tienda X' && f.date === '2026-12-10');
  check(`B4 importe OCR ${amount}: Confirmar ${want === null ? 'bloqueado' : 'permitido'}`, V({ amountInput, date: f.date }).ok === (want !== null));
  if (want === null) check(`B4 importe OCR ${amount}: aviso de importe pendiente`, f.missing.includes('amount') && O.ocrNoticeFor(f).includes('el importe'));
}
check('B4 respuesta alterada 1.005 → el cliente también la rechaza', O.normalizeOcrResponse({ amount: 1.005 }).amount === null);

// ---------- Otros riesgos ----------
{
  // DD/MM frente a MM/DD: el formato español no avisa por sí solo
  const es = flow({ merchant: 'A', amount: 1, dateRaw: '05/11/2026', date: '2026-11-05' });
  check('DD/MM habitual sin aviso', es.date === '2026-11-05' && eq(es.dateWarnings, []), es);
  const us = flow({ merchant: 'A', amount: 1, dateRaw: '05/11/2026', date: '2026-05-11' });
  check('Gemini normalizó como MM/DD → se usa lo impreso con aviso', us.date === '2026-11-05' && us.dateWarnings.includes('discrepancia') && !V({ date: us.date, dateReview: O.dateReviewFrom(us) }).ok, us);
  const inv = flow({ merchant: 'A', amount: 1, dateRaw: '11/25/2026', date: '2026-11-25' });
  check('solo válida como MM/DD → vacía', inv.date === '' && inv.dateWarnings.includes('ambigua'), inv);
  // Signos de duda
  for (const raw of ['10/12/202?', '¿10/12/2026?', '10/12/2025 o 2026', '10/12/2025/26', '10/12/2026 | 11/12/2026', '10/12/2026*', '10 u 11/12/2026']) {
    const f = flow({ merchant: 'A', amount: 1, dateRaw: raw, date: '2026-12-10' });
    check(`signo de duda «${raw}» → fecha vacía`, f.date === '' && f.dateWarnings.length > 0 && !V({ date: f.date }).ok, f);
  }
  // Incoherencias entre dateRaw, date y avisos recibidos
  const c1 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: '10/12/2025', dateWarnings: [] }, HOY);
  check('date contradice dateRaw → vacía', c1.date === '' && c1.dateWarnings.includes('ambigua'), c1);
  const c2 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: '', dateWarnings: [] }, HOY);
  check('date sin dateRaw → vacía', c2.date === '', c2);
  const c3 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: '10/12/26', dateWarnings: [] }, HOY);
  check('aviso omitido por el servidor (año de 2 cifras) → el cliente lo añade', c3.date === '2026-12-10' && c3.dateWarnings.includes('anio-2-cifras'), c3);
  const c4 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '', dateRaw: '10/12/2026', dateWarnings: [] }, HOY);
  check('date vacía con dateRaw interpretable → sigue vacía (no se rellena en el cliente)', c4.date === '' && !V({ date: c4.date }).ok, c4);
  // Categorías desconocidas
  const k1 = flow({ merchant: 'A', amount: 1, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Juguetes' });
  check('categoría desconocida → «Otros» con aviso', k1.category === 'Otros' && k1.categoryUnknown && O.ocrNoticeFor(k1).includes('categoría'), k1);
  const k2 = flow({ merchant: 'A', amount: 1, dateRaw: '10/12/2026', date: '2026-12-10', category: 'Otros' });
  check('categoría «Otros» leída → sin aviso', !k2.categoryUnknown && O.ocrNoticeFor(k2) === '', k2);
}

// ================= Segunda auditoría de Codex =================
// ---------- C1. Recorte de dateRaw en el cliente ----------
{
  const spaced = '10/12/2026' + ' '.repeat(200) + '10/12/2025';
  const c = O.normalizeOcrResponse({ merchant: 'Tienda X', amount: 5, date: '2026-12-10', dateRaw: spaced, dateWarnings: [], category: 'Compras' }, HOY);
  check('C1 caso de Codex: dos fechas separadas por espacios → fecha vacía con aviso', c.date === '' && c.dateWarnings.length > 0 && !V({ date: c.date }).ok, c);
  check('C1 se conservan comercio, importe y categoría', c.merchant === 'Tienda X' && c.amount === 5 && c.category === 'Compras');
  check('C1 la copia mostrada se acorta con «…»', c.dateRaw.length === 121 && c.dateRaw.endsWith('…'));
  const b120 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: ' '.repeat(110) + '10/12/2026', dateWarnings: [] }, HOY);
  check('C1 límite: 120 caracteres se interpretan', b120.date === '2026-12-10', b120);
  const b121 = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-10', dateRaw: ' '.repeat(111) + '10/12/2026', dateWarnings: [] }, HOY);
  check('C1 límite: 121 caracteres → pendiente', b121.date === '' && b121.dateWarnings.length > 0, b121);
  const f = flow({ merchant: 'Tienda X', amount: 5, dateRaw: spaced, date: '2026-12-10' });
  check('C1 contrato servidor → cliente: fecha vacía', f.date === '' && f.merchant === 'Tienda X', f);
}

// ---------- C2. Formato mes/día declarado ----------
{
  const f = flow({ merchant: 'Store', amount: 9.99, dateRaw: 'DATE (MM/DD/YYYY): 11/12/2026', date: '2026-11-12', category: 'Compras' });
  check('C2 caso de Codex: 12 de noviembre, con aviso', f.date === '2026-11-12' && f.dateWarnings.includes('formato-mes-dia'), f);
  const rv = O.dateReviewFrom(f);
  check('C2 Confirmar exige revisión', !V({ date: f.date, dateReview: rv }).ok && V({ date: f.date, dateReview: { ...rv!, reviewed: true } }).ok);
  check('C2 el aviso tiene texto propio', O.dateWarningText('formato-mes-dia', 'x').includes('mes/día'));
  const alt = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-12-11', dateRaw: 'DATE (MM/DD/YYYY): 11/12/2026', dateWarnings: [] }, HOY);
  check('C2 respuesta alterada (11 de diciembre) → el cliente no la acepta', alt.date === '' && alt.dateWarnings.includes('ambigua'), alt);
  const omit = O.normalizeOcrResponse({ merchant: 'X', amount: 1, date: '2026-11-12', dateRaw: 'DATE (MM/DD/YYYY): 11/12/2026', dateWarnings: [] }, HOY);
  check('C2 aviso omitido por el servidor → el cliente lo añade', omit.date === '2026-11-12' && omit.dateWarnings.includes('formato-mes-dia'), omit);
  const es = flow({ merchant: 'X', amount: 1, dateRaw: '11/12/2026', date: '2026-12-11' });
  check('C2 ticket español sin declaración: sin aviso', es.date === '2026-12-11' && eq(es.dateWarnings, []), es);
}

// ---------- C3. Meses ----------
{
  const f = flow({ merchant: 'Tienda X', amount: 5, dateRaw: '12 novedades 2026', date: '2026-11-12' });
  check('C3 caso de Codex: «12 novedades 2026» → fecha vacía', f.date === '' && f.dateWarnings.includes('no-reconocida') && f.merchant === 'Tienda X', f);
  const ok = flow({ merchant: 'X', amount: 1, dateRaw: '12 nov 26', date: '2026-11-12' });
  check('C3 «12 nov 26» sigue admitida', ok.date === '2026-11-12', ok);
}

// ---------- C4. Estructura del importe ----------
{
  const A = (s: string) => O.parseAmount(s);
  const same = (a: number, b: number) => (Number.isNaN(b) ? Number.isNaN(a) : a === b);
  for (const [txt, want] of [
    ['8,78', 8.78], ['8.78', 8.78], ['1.234,56', 1234.56], ['1234,56', 1234.56], ['12 €', 12], ['12', 12], ['12€', 12],
    ['€ 12,50', 12.5], ['8,7', 8.7], ['8.7', 8.7], ['1.234.567,89', 1234567.89], ['  8,78  ', 8.78], ['0,01', 0.01],
    ['8.78,4', NaN], ['1.23,45', NaN], ['12.34.56', NaN], ['1,234.56', NaN], ['1.234', NaN], ['1.2345,6', NaN],
    ['1234.567,8', NaN], ['8,785', NaN], ['8.785', NaN], ['1 234,56', NaN], ['12,', NaN], [',5', NaN], ['.5', NaN],
    ['12,,5', NaN], ['12..5', NaN], ['8,78,4', NaN], ['-8,78', NaN], ['8,78 EUR', NaN], ['1e3', NaN], ['', NaN], ['€', NaN],
  ] as const) check(`C4 importe «${txt}» → ${want}`, same(A(txt), want), A(txt));
  check('C4 caso de Codex «8.78,4» bloquea Confirmar', !V({ amountInput: '8.78,4' }).ok);
  check('C4 el error no altera el texto escrito', (() => { const input = '8.78,4'; V({ amountInput: input }); return input === '8.78,4'; })());
  check('C4 «1.234,56» confirma 1234.56', eq(V({ amountInput: '1.234,56' }), { ok: true, amount: 1234.56 }));
}

console.log(`\nocr (cliente): ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
