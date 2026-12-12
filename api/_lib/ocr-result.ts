// Interpretación conservadora de la respuesta de Gemini para /api/ocr.
// Este archivo NO es una ruta: Vercel ignora los archivos con prefijo "_" dentro de /api.
// Sin dependencias ni E/S: se prueba con datos ficticios en ocr-result.test.ts.
//
// Principios:
// - Lectura parcial: un campo dudoso se deja vacío (o null) sin descartar los demás.
// - Un importe desconocido es null, nunca 0.
// - La fecha sale de lo IMPRESO (dateRaw), en formato español (día primero). La fecha normalizada por
//   Gemini solo se usa para detectar discrepancias: nunca prevalece sobre la impresa.
// - Nunca se asigna el año actual. Ante una ambigüedad irresoluble, la fecha queda vacía.
// - Las fechas antiguas o futuras se aceptan, pero con aviso para que el usuario las revise.
// - Un importe con más de dos decimales (8.784, 1.005) no se redondea: queda pendiente (null).
//
// Criterio día/mes: el formato español (día primero) es el habitual y no genera aviso por sí solo.
// Se pide revisión solo cuando la lectura es realmente ambigua:
//   · el orden español no existe pero el anglosajón sí (11/25/2026) → fecha vacía ('ambigua');
//   · Gemini normalizó en el otro orden (impreso 03/12/2026, date 2026-03-12) → se usa lo impreso
//     con aviso 'discrepancia';
//   · lo impreso tiene signos de duda (?, ¿, *, |, «o» entre alternativas) o un año suelto adicional
//     (10/12/2025 o 2026, 10/12/2025/26) → fecha vacía ('ambigua').
//   · el ticket declara el formato. «MM/DD/YYYY» (mes primero) se respeta: se lee mes/día con aviso
//     'formato-mes-dia' para que se revise. «DD/MM/AAAA» confirma el habitual (sin aviso). Si hay
//     varias declaraciones distintas, una que no se reconoce o una que contradice la fecha impresa
//     (p. ej. «YYYY-MM-DD» junto a 10/12/2026) → fecha vacía ('ambigua').
// Meses en texto: solo nombres completos o abreviaturas válidas con límite de palabra («12 nov 26»,
// «12 de noviembre de 2026»); «12 novedades 2026» no es una fecha.
// Nada se recorta ni se normaliza antes de comprobar la longitud: un texto más largo que
// MAX_PARSE_LENGTH no se interpreta (fecha vacía con aviso) en lugar de leer solo una parte.

export const OCR_CATEGORIES = [
  'Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud',
  'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros',
];

export type DateWarning =
  | 'anio-2-cifras'      // año impreso con dos cifras (se interpreta 20AA)
  | 'sin-anio'           // fecha impresa sin año: no se completa
  | 'no-reconocida'      // texto impreso que no es una fecha interpretable
  | 'ambigua'            // varias fechas distintas o día/mes intercambiables
  | 'discrepancia'       // la fecha normalizada por Gemini contradecía la impresa
  | 'sin-fecha-impresa'  // Gemini dio fecha pero no la transcribió del ticket
  | 'formato-mes-dia'    // el ticket declara formato mes/día (MM/DD): leída así, pendiente de revisión
  | 'antigua'            // más de OLD_DAYS días antes de hoy
  | 'futura';            // posterior a hoy (incluido el día siguiente y el cambio de año)

export interface OcrResult {
  merchant: string;        // '' si no se ha leído
  amount: number | null;   // null si no se ha leído: nunca 0
  date: string;            // AAAA-MM-DD o '' si no hay fecha segura
  dateRaw: string;         // fecha tal como aparece impresa ('' si no hay)
  dateWarnings: DateWarning[];
  category: string;        // de la lista, o '' si Gemini no dio una categoría reconocible
}

export const OLD_DAYS = 180;
// Límite de seguridad: por encima no se busca ninguna fecha (se pide escribirla a mano).
export const MAX_PARSE_LENGTH = 120;

// Fecha real de calendario en formato AAAA-MM-DD (rechaza 2026-02-30, 2026-13-01…).
export function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const ymd = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const validYmd = (y: number, m: number, d: number) => isCalendarDate(ymd(y, m, d));
const dayNumber = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86_400_000;

// Fecha de hoy en España (AAAA-MM-DD), independiente de la zona horaria del servidor.
export function todayInSpain(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const MONTHS: Record<string, number> = {
  ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12,
};
// Nombres completos y abreviaturas admitidas (sin tildes, en minúsculas), los más largos primero.
const MONTH_WORDS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'setiembre',
  'octubre', 'noviembre', 'diciembre', 'sept', 'ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago',
  'sep', 'set', 'oct', 'nov', 'dic',
].sort((a, b) => b.length - a.length).join('|');
const TEXT_DATE_RE = new RegExp(
  `(?<!\\d)(\\d{1,2})(?:\\s*de\\s*|[\\s\\-/.]*)(${MONTH_WORDS})(?![a-z])\\.?(?:(?:\\s*de\\s*|[\\s\\-/.,]+)(\\d{4}|\\d{2})(?!\\d))?`, 'g');

// Orden declarado en el propio ticket («MM/DD/YYYY», «DD-MM-AA», «AAAA.MM.DD»…).
// null si no hay declaración; 'conflicto' si hay varias distintas o una no reconocida.
type DeclaredOrder = 'dmy' | 'mdy' | 'ymd' | 'conflicto' | null;
export function declaredOrder(raw: string): DeclaredOrder {
  const found = new Set<string>();
  const re = /(?<![a-z])([dmya]{1,4})\s*[-/.]\s*([dmya]{1,4})\s*[-/.]\s*([dmya]{1,4})(?![a-z])/gi;
  for (const m of raw.matchAll(re)) {
    const parts = [m[1], m[2], m[3]].map(p => p.toLowerCase());
    if (!parts.every(p => /^(d{1,2}|m{1,2}|y{2,4}|a{2,4})$/.test(p))) { found.add('?'); continue; }
    found.add(parts.map(p => (p[0] === 'a' ? 'y' : p[0])).join(''));
  }
  if (found.size === 0) return null;
  if (found.size > 1) return 'conflicto';
  const order = [...found][0];
  return order === 'dmy' || order === 'mdy' || order === 'ymd' ? order : 'conflicto';
}

type Candidate =
  | { kind: 'ymd'; y: number; m: number; d: number }
  | { kind: 'dmy'; d: number; m: number; y: number | null; yDigits: 0 | 2 | 4; textMonth: boolean }
  | { kind: 'conflicto' }; // la fecha impresa contradice el formato declarado

// Busca fechas en el texto impreso. Cada patrón consume su tramo para que otro no lo vuelva a leer.
function findCandidates(raw: string, order: DeclaredOrder): Candidate[] {
  let s = ` ${raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()} `;
  const out: Candidate[] = [];
  const consume = (re: RegExp, build: (m: RegExpExecArray) => Candidate) => {
    s = s.replace(re, (...args) => {
      const groups = args.slice(0, -2) as string[]; // [match, ...grupos]
      const m = Object.assign(groups, { index: 0, input: s }) as unknown as RegExpExecArray;
      out.push(build(m));
      return ' '.repeat(groups[0].length);
    });
  };
  const yearOf = (t: string | undefined) => (t ? (t.length === 4 ? Number(t) : 2000 + Number(t)) : null);
  const digitsOf = (t: string | undefined): 0 | 2 | 4 => (t ? (t.length === 4 ? 4 : 2) : 0);

  // 2026-03-12, 2026/3/12, 2026.03.12
  consume(/(?<!\d[-/.]?)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![-/.]?\d)/g,
    m => ({ kind: 'ymd', y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }));
  // 12/03/2026, 12-03-26, 12.3.26
  consume(/(?<!\d[-/.]?)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![-/.]?\d)/g,
    m => ({ kind: 'dmy', d: Number(m[1]), m: Number(m[2]), y: yearOf(m[3]), yDigits: digitsOf(m[3]), textMonth: false }));
  // 12 mar 2026, 12-mar-26, 12 de marzo de 2026, 12 marzo (sin año)
  consume(TEXT_DATE_RE,
    m => ({ kind: 'dmy', d: Number(m[1]), m: MONTHS[m[2].slice(0, 3)], y: yearOf(m[3]), yDigits: digitsOf(m[3]), textMonth: true }));
  // 12/03 (sin año)
  consume(/(?<!\d[-/.]?)(\d{1,2})[-/.](\d{1,2})(?![-/.]?\d)/g,
    m => ({ kind: 'dmy', d: Number(m[1]), m: Number(m[2]), y: null, yDigits: 0, textMonth: false }));
  // Un año suelto que queda tras leer las fechas (10/12/2025 o 2026) es una alternativa: ambigüedad
  // (solo si hay alguna fecha; si no, el texto simplemente no se reconoce)
  if (out.length > 0 && /(?<!\d)(19|20)\d{2}(?!\d)/.test(s)) out.push({ kind: 'dmy', d: 0, m: 0, y: null, yDigits: 0, textMonth: false });
  // Formato declarado: solo afecta a las fechas numéricas. Mes primero → se intercambian día y mes.
  // Una fecha numérica que no encaja con lo declarado (ISO con «DD/MM», o día/mes con «AAAA-MM-DD») es conflicto.
  if (order === null || order === 'conflicto') return out;
  return out.map((c): Candidate => {
    if (c.kind === 'ymd') return order === 'ymd' ? c : { kind: 'conflicto' };
    if (c.kind !== 'dmy' || c.textMonth || (c.d === 0 && c.m === 0)) return c;
    if (order === 'ymd') return { kind: 'conflicto' };
    return order === 'mdy' ? { ...c, d: c.m, m: c.d } : c;
  });
}

type Resolved = { date: string; twoDigitYear: boolean } | { fail: 'sin-anio' | 'no-reconocida' | 'ambigua' };

function resolve(c: Candidate): Resolved {
  if (c.kind === 'conflicto') return { fail: 'ambigua' };
  if (c.kind === 'ymd') {
    return validYmd(c.y, c.m, c.d) ? { date: ymd(c.y, c.m, c.d), twoDigitYear: false } : { fail: 'no-reconocida' };
  }
  if (c.d === 0 && c.m === 0) return { fail: 'ambigua' }; // año suelto adicional
  if (c.y === null) {
    // Sin año no se completa nada; si además día/mes no encajan, no es una fecha
    return validYmd(2000, c.m, c.d) ? { fail: 'sin-anio' } : { fail: 'no-reconocida' };
  }
  if (validYmd(c.y, c.m, c.d)) return { date: ymd(c.y, c.m, c.d), twoDigitYear: c.yDigits === 2 };
  // El orden leído no es válido pero el contrario sí: no se elige por el usuario
  if (!c.textMonth && validYmd(c.y, c.d, c.m)) return { fail: 'ambigua' };
  return { fail: 'no-reconocida' };
}

export interface DateInterpretation { date: string; warnings: DateWarning[] }

// dateRaw: fecha tal como está impresa. modelDate: la normalización de Gemini (solo para comparar).
export function interpretDate(dateRaw: unknown, modelDate: unknown, today: string): DateInterpretation {
  // La longitud se comprueba sobre el texto COMPLETO, antes de recortar o normalizar nada:
  // un texto demasiado largo no se lee a medias, se deja la fecha pendiente
  if (typeof dateRaw === 'string' && dateRaw.length > MAX_PARSE_LENGTH) return { date: '', warnings: ['no-reconocida'] };
  const raw = typeof dateRaw === 'string' ? dateRaw.trim() : '';
  const model = typeof modelDate === 'string' ? modelDate.trim() : '';

  if (raw === '') {
    // Sin texto impreso no hay con qué comprobar la fecha de Gemini: puede ser inventada
    return model !== '' ? { date: '', warnings: ['sin-fecha-impresa'] } : { date: '', warnings: [] };
  }

  // Signos de duda o alternativas en lo impreso: no se elige ninguna lectura
  if (/[?¿*|~]/.test(raw) || /(^|[\s\d])(o|ó|or|u)(?=[\s\d]|$)/i.test(raw)) return { date: '', warnings: ['ambigua'] };

  const order = declaredOrder(raw);
  if (order === 'conflicto') return { date: '', warnings: ['ambigua'] };
  const candidates = findCandidates(raw, order);
  if (candidates.length === 0) return { date: '', warnings: ['no-reconocida'] };

  const resolved = candidates.map(resolve);
  const dates = new Set(resolved.flatMap(r => ('date' in r ? [r.date] : [])));
  const failures = resolved.flatMap(r => ('fail' in r ? [r.fail] : []));
  if (dates.size > 1 || (dates.size === 1 && failures.length > 0)) return { date: '', warnings: ['ambigua'] };
  if (dates.size === 0) return { date: '', warnings: [failures[0]] };

  const date = [...dates][0];
  const warnings: DateWarning[] = [];
  if (resolved.some(r => 'date' in r && r.twoDigitYear)) warnings.push('anio-2-cifras');
  if (order === 'mdy' && candidates.some(c => c.kind === 'dmy' && !c.textMonth)) warnings.push('formato-mes-dia');
  if (model !== '' && model !== date) warnings.push('discrepancia');
  const diff = dayNumber(date) - dayNumber(today);
  if (diff > 0) warnings.push('futura');
  else if (diff < -OLD_DAYS) warnings.push('antigua');
  return { date, warnings };
}

// Importe: número finito, mayor que 0, menor que 10 millones y con como máximo 2 decimales EXACTOS
// (el mismo criterio que POST/PUT /api/tickets). Nunca se redondea: 8.784, 1.005 o 0.005 → null.
export function interpretAmount(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (v <= 0 || v >= 1e7) return null;
  if (Math.round(v * 100) / 100 !== v) return null;
  return v;
}

// Respuesta sin nada aprovechable (ni comercio, ni importe, ni fecha impresa).
export class UnreadableOcrResponse extends Error {
  constructor(public reason: string) { super(`Lectura vacía: ${reason}`); this.name = 'UnreadableOcrResponse'; }
}

// Convierte la respuesta cruda de Gemini (objeto ya parseado) en un resultado parcial seguro.
export function buildOcrResult(raw: unknown, today: string): OcrResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UnreadableOcrResponse('estructura');
  const r = raw as Record<string, unknown>;

  const merchant = typeof r.merchant === 'string' ? r.merchant.trim().slice(0, 120) : '';
  const amount = interpretAmount(r.amount);
  // Se interpreta el texto completo (sin recortar); solo lo que se devuelve para mostrar se acorta (con «…»)
  const { date, warnings } = interpretDate(r.dateRaw, r.date, today);
  const fullRaw = typeof r.dateRaw === 'string' ? r.dateRaw.trim() : '';
  const dateRaw = fullRaw.length > MAX_PARSE_LENGTH ? `${fullRaw.slice(0, MAX_PARSE_LENGTH)}…` : fullRaw;
  const cat = typeof r.category === 'string' ? r.category.trim() : '';
  const category = OCR_CATEGORIES.includes(cat) ? cat : '';

  if (merchant === '' && amount === null && dateRaw === '' && date === '') throw new UnreadableOcrResponse('vacia');
  return { merchant, amount, date, dateRaw, dateWarnings: warnings, category };
}
