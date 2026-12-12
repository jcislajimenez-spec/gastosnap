// Lógica pura del formulario de ticket y de la lectura OCR en el cliente (sin React, sin red).
// Se prueba con datos ficticios en ocr.test.ts. El servidor (/api/ocr) ya devuelve una lectura parcial y
// conservadora; aquí se vuelve a comprobar todo por si la respuesta llega incompleta o alterada.
// La fecha se recalcula con la misma función pura que usa el servidor (sin dependencias ni E/S) y se
// contrasta con la recibida: si dateRaw, date y los avisos no concuerdan, la fecha queda pendiente.
import { interpretDate, MAX_PARSE_LENGTH, todayInSpain } from '../../api/_lib/ocr-result';

export type DateWarning =
  | 'anio-2-cifras' | 'sin-anio' | 'no-reconocida' | 'ambigua'
  | 'discrepancia' | 'sin-fecha-impresa' | 'antigua' | 'futura' | 'formato-mes-dia';

const KNOWN_WARNINGS: readonly DateWarning[] = [
  'anio-2-cifras', 'sin-anio', 'no-reconocida', 'ambigua', 'discrepancia', 'sin-fecha-impresa', 'antigua', 'futura',
  'formato-mes-dia',
];

export const FORM_CATEGORIES = [
  'Alimentación', 'Restaurantes', 'Transporte', 'Ocio', 'Suministros', 'Compras', 'Salud',
  'Educación', 'Hogar', 'Mascotas', 'Viajes', 'Seguros', 'Tecnología', 'Otros',
];

// Fecha real de calendario AAAA-MM-DD (rechaza vacía, 2026-02-30…), como valida el servidor en POST/PUT.
export function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// Importe escrito en el formulario. Se valida la estructura COMPLETA antes de convertir; nunca se
// reinterpreta ni se redondea. Devuelve NaN si no es válido (el texto se conserva para corregirlo).
// Admite: "12", "8,78", "8.78", "1234,56", "1.234,56", "1.234.567,89", con "€" opcional delante o detrás.
// Rechaza: "8.78,4", "1.23,45", "1,234.56", "1.234" (¿mil o uno?), "8,785", "1 234,56", "12,", ",5".
export function parseAmount(s: string): number {
  const m = /^\s*(?:€\s*)?([\d.,]+)(?:\s*€)?\s*$/.exec(s);
  if (!m) return NaN;
  const t = m[1];
  if (/^\d+$/.test(t)) return Number(t);                                    // entero
  let x = /^(\d+)[.,](\d{1,2})$/.exec(t);                                    // un solo separador decimal
  if (x) return Number(`${x[1]}.${x[2]}`);
  x = /^(\d{1,3}(?:\.\d{3})+),(\d{1,2})$/.exec(t);                          // miles con punto + decimales con coma
  if (x) return Number(`${x[1].replace(/\./g, '')}.${x[2]}`);
  return NaN;
}

export interface OcrReading {
  merchant: string;
  amount: number | null;     // null = no leído (nunca 0)
  date: string;              // '' = sin fecha segura
  dateRaw: string;
  dateWarnings: DateWarning[];
  category: string;          // siempre de la lista ('Otros' si no se ha reconocido)
  categoryUnknown: boolean;  // Gemini no dio una categoría reconocible: se propone «Otros» y se avisa
  missing: Array<'merchant' | 'amount' | 'date'>;
}

// Normaliza la respuesta 200 de /api/ocr sin fiarse de ella. Cualquier valor dudoso queda vacío.
// today: fecha de hoy (AAAA-MM-DD) para recalcular los avisos; por defecto, hoy en España.
export function normalizeOcrResponse(body: unknown, today: string = todayInSpain()): OcrReading {
  const r = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const merchant = typeof r.merchant === 'string' ? r.merchant.trim().slice(0, 120) : '';
  // Importe: solo céntimos exactos; nunca se redondea ni se convierte en 0
  const a = r.amount;
  const amount = typeof a === 'number' && Number.isFinite(a) && a > 0 && a < 1e7 && Math.round(a * 100) / 100 === a ? a : null;

  // Fecha: la recibida solo se acepta si coincide con la recalculada a partir de lo impreso
  // Se interpreta el texto COMPLETO (interpretDate comprueba su longitud antes de recortar nada);
  // solo la copia que se muestra en el formulario se acorta
  const fullRaw = typeof r.dateRaw === 'string' ? r.dateRaw : '';
  const shownRaw = fullRaw.trim();
  const dateRaw = shownRaw.length > MAX_PARSE_LENGTH + 1 ? `${shownRaw.slice(0, MAX_PARSE_LENGTH)}…` : shownRaw;
  const received = typeof r.date === 'string' ? r.date : '';
  const warnings = new Set<DateWarning>(
    Array.isArray(r.dateWarnings) ? r.dateWarnings.filter((w): w is DateWarning => KNOWN_WARNINGS.includes(w as DateWarning)) : [],
  );
  let date = '';
  if (received !== '' && !isCalendarDate(received)) {
    warnings.add('no-reconocida');
  } else {
    const local = interpretDate(fullRaw, received, today);
    if (local.date === received) {
      date = received;
      local.warnings.forEach(w => warnings.add(w));
    } else {
      // dateRaw y date no concuerdan: no se elige ninguna; los avisos ligados a una fecha concreta sobran
      warnings.delete('antigua'); warnings.delete('futura'); warnings.delete('anio-2-cifras'); warnings.delete('formato-mes-dia');
      warnings.add('ambigua');
    }
  }
  const dateWarnings = [...warnings];

  const known = typeof r.category === 'string' && FORM_CATEGORIES.includes(r.category);
  const category = known ? (r.category as string) : 'Otros';
  const missing: OcrReading['missing'] = [];
  if (merchant === '') missing.push('merchant');
  if (amount === null) missing.push('amount');
  if (date === '') missing.push('date');
  return { merchant, amount, date, dateRaw, dateWarnings, category, categoryUnknown: !known, missing };
}

// ---------- Errores ----------
export type OcrFailure = 'image' | 'unreadable' | 'service' | 'session';

// status: código HTTP (0 = sin respuesta / error de red). code: el campo `code` del cuerpo, si lo hay.
export function classifyOcrFailure(status: number, code?: unknown): OcrFailure {
  if (status === 401) return 'session';
  if (code === 'image-format' || code === 'image-too-large' || code === 'image-invalid') return 'image';
  if (status === 400 || status === 413 || status === 415) return 'image';
  if (code === 'unreadable' || status === 422) return 'unreadable';
  return 'service'; // 429, 5xx, 504 de la plataforma, red caída, respuesta inesperada…
}

export const OCR_FAILURE_MESSAGES: Record<OcrFailure, string> = {
  image: 'No se ha podido usar esta foto (formato no compatible o demasiado grande). Prueba con otra foto o rellena los datos a mano.',
  unreadable: 'No se ha podido leer el ticket. Rellena los datos a mano o prueba con una foto más nítida.',
  service: 'La lectura automática no está disponible en este momento. Rellena los datos a mano o inténtalo más tarde.',
  session: '',
};

const FIELD_NAMES = { merchant: 'el comercio', amount: 'el importe', date: 'la fecha' } as const;

// Aviso de lectura parcial: qué campos hay que completar a mano.
export function partialReadMessage(missing: OcrReading['missing']): string {
  if (missing.length === 0) return '';
  if (missing.length === 3) return OCR_FAILURE_MESSAGES.unreadable;
  const names = missing.map(f => FIELD_NAMES[f]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return `No se ha podido leer ${list}: ${names.length === 1 ? "complétalo" : "complétalos"} a mano.`;
}

// Aviso completo de una lectura correcta o parcial: campos sin leer y categoría no reconocida.
export function ocrNoticeFor(reading: OcrReading): string {
  const parts = [partialReadMessage(reading.missing)];
  if (reading.categoryUnknown && reading.missing.length < 3) parts.push('No se ha reconocido la categoría: se propone «Otros». Revísala.');
  return parts.filter(Boolean).join(' ');
}

// ---------- Avisos de fecha ----------
export function dateWarningText(w: DateWarning, raw: string): string {
  const shown = raw ? ` («${raw}»)` : '';
  switch (w) {
    case 'anio-2-cifras': return `El ticket muestra el año con dos cifras${shown}. Comprueba que el año es correcto.`;
    case 'sin-anio': return `El ticket no muestra el año${shown}. Escribe la fecha completa.`;
    case 'no-reconocida': return `No se ha podido interpretar la fecha impresa${shown}. Escríbela a mano.`;
    case 'ambigua': return `La fecha impresa es ambigua${shown}. Escríbela a mano.`;
    case 'discrepancia': return `La lectura automática no coincidía con la fecha impresa${shown}; se ha usado la impresa. Compruébala.`;
    case 'sin-fecha-impresa': return 'No se ha encontrado la fecha impresa en el ticket. Escríbela a mano.';
    case 'antigua': return 'La fecha tiene más de 6 meses. Compruébala.';
    case 'futura': return 'La fecha es posterior a hoy. Comprueba el día y el año.';
    case 'formato-mes-dia': return `El ticket indica el formato mes/día${shown}; se ha leído así. Comprueba el día y el mes.`;
  }
}

// Estado del aviso de fecha en el formulario. Se mantiene visible mientras el formulario esté abierto,
// aunque el usuario cambie la fecha (cambiar el día no resuelve un año dudoso). Solo deja de bloquear
// cuando el usuario marca «He revisado la fecha» sobre la fecha final; cualquier cambio posterior de
// la fecha invalida esa marca. La captura manual y la edición de tickets guardados no tienen aviso.
export interface DateReview { warnings: DateWarning[]; raw: string; reviewed: boolean }

export function dateReviewFrom(reading: OcrReading): DateReview | null {
  return reading.dateWarnings.length ? { warnings: reading.dateWarnings, raw: reading.dateRaw, reviewed: false } : null;
}

// La fecha ha cambiado: el aviso sigue y la revisión anterior deja de valer.
export function dateReviewAfterEdit(review: DateReview | null): DateReview | null {
  return review ? { ...review, reviewed: false } : null;
}

// ---------- Validación al pulsar Confirmar ----------
export interface DraftInput {
  amountInput: string;
  date: string;
  needsUser: boolean;        // ticket nuevo sin usuario seleccionado
  dateReview: DateReview | null;
}

export type DraftCheck = { ok: true; amount: number } | { ok: false; error: string };

export function validateDraft(d: DraftInput): DraftCheck {
  const amount = parseAmount(d.amountInput);
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e7) {
    return { ok: false, error: 'Introduce un importe mayor que 0 (por ejemplo 8,78)' };
  }
  if (!isCalendarDate(String(d.date ?? ''))) return { ok: false, error: 'Introduce una fecha válida' };
  if (d.dateReview && !d.dateReview.reviewed) {
    return { ok: false, error: 'Revisa la fecha y marca «He revisado la fecha»' };
  }
  if (d.needsUser) return { ok: false, error: 'Selecciona un usuario antes de guardar' };
  return { ok: true, amount };
}
