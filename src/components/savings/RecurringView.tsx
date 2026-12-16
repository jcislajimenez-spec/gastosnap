// AHORRAR → Gastos recurrentes (R1). Solo lectura de los tickets ya cargados: no llama a la red ni modifica datos.
// Las decisiones (confirmar / descartar) se guardan en este dispositivo (localStorage), validadas al leerlas.
import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, PenLine, RotateCcw, TrendingUp, X } from 'lucide-react';
import { AmountOverflowError, type TicketInput } from '../../lib/analytics';
import {
  DECISIONS_STORAGE_KEY, buildRecurring, changePct, freqRule, isRelevantChange, parseDecisions, serializeDecisions, summarizeHistory,
  todayIso, withDecision,
  type Decision, type RecurringAlert, type RecurringItem, type RecurringModel,
} from '../../lib/recurring';
import { formatEuros } from '../dashboard/MonthView';
import { cn } from '../../lib/utils';

interface Props {
  tickets: readonly TicketInput[];
  /** Abre el formulario manual de tickets existente; ausente si ahora no se puede (p. ej. sin usuario). */
  onAddReceipt?: () => void;
}

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const pct = (n: number) => `${n.toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
const signedPct = (n: number) => `${n > 0 ? '+' : '−'}${pct(Math.abs(n))}`;
// Escritorio: dos columnas. Solo esta sección se ensancha (el resto de la app sigue en su columna de móvil).
const GRID = 'grid gap-3 md:grid-cols-2';

function loadDecisions(): Map<string, Decision> {
  try { return parseDecisions(localStorage.getItem(DECISIONS_STORAGE_KEY)); } catch { return new Map(); }
}

export default function RecurringView({ tickets, onAddReceipt }: Props) {
  const [decisions, setDecisions] = useState(loadDecisions);
  const [saveFailed, setSaveFailed] = useState(false);

  const result = useMemo((): { model: RecurringModel } | { error: string } => {
    try { return { model: buildRecurring(tickets, new Date(), decisions) }; }
    catch (e) {
      if (e instanceof AmountOverflowError) return { error: 'Hay importes fuera de rango: no se pueden calcular los gastos recurrentes.' };
      throw e;
    }
  }, [tickets, decisions]);

  const decide = (item: RecurringItem, status: Decision['status'] | null) => {
    const next = withDecision(decisions, item.key, status ? { status, frequency: item.frequency, date: todayIso(new Date()) } : null);
    setDecisions(next);
    try { localStorage.setItem(DECISIONS_STORAGE_KEY, serializeDecisions(next)); setSaveFailed(false); }
    catch { setSaveFailed(true); }
  };

  if ('error' in result) return <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">{result.error}</p>;
  const m = result.model;
  const nothing = m.confirmed.length + m.suggested.length + m.discarded.length === 0;

  return (
    <div className="space-y-5 md:relative md:left-1/2 md:w-[44rem] md:-translate-x-1/2" data-testid="recurring">
      <div>
        <h2 className="font-bold text-lg">Gastos recurrentes</h2>
        <p className="text-sm text-muted">Pagos periódicos detectados en vuestros tickets. Tú decides cuáles lo son.</p>
      </div>

      {/* 1. Resumen: solo confirmadas activas */}
      <section className="bg-white border border-line rounded-2xl p-4" aria-label="Resumen de gastos recurrentes confirmados">
        <p className="text-xs font-bold text-muted uppercase tracking-wide">Confirmados</p>
        {m.countedInTotals > 0 ? (
          <>
            <div className="flex items-baseline gap-2 mt-1 flex-wrap">
              <span className="text-3xl font-bold" data-testid="total-monthly">{formatEuros(m.totalMonthlyCents)}</span>
              <span className="text-sm text-muted">al mes</span>
            </div>
            <p className="text-sm"><span className="font-bold" data-testid="total-annual">{formatEuros(m.totalAnnualCents)}</span> <span className="text-muted">al año estimado · {m.countedInTotals} {m.countedInTotals === 1 ? 'pago' : 'pagos'}</span></p>
          </>
        ) : (
          <p className="text-sm text-muted mt-1">Aún no hay gastos recurrentes confirmados. {m.suggested.length > 0 ? 'Revisa las sugerencias de abajo.' : ''}</p>
        )}
        {m.suggested.length > 0 && <p className="text-sm text-muted mt-2">{m.suggested.length} {m.suggested.length === 1 ? 'sugerencia pendiente' : 'sugerencias pendientes'}: no se suman hasta que las confirmes.</p>}
      </section>

      {/* 2. Avisos (máximo 3) */}
      {m.alerts.length > 0 && (
        <section className="space-y-2" aria-label="Avisos">
          <h3 className="font-bold">Para revisar</h3>
          <div className={GRID}>
            {m.alerts.map(a => <AlertCard key={`${a.kind}-${a.key}-${a.date}`} alert={a} />)}
          </div>
        </section>
      )}

      {/* 3. Listado */}
      {m.confirmed.length > 0 && (
        <section className="space-y-2" aria-label="Gastos recurrentes confirmados">
          <h3 className="font-bold">Tus pagos periódicos</h3>
          <div className={GRID}>
            {m.confirmed.map(i => (
              <ItemCard key={i.key} item={i}>
                <button onClick={() => decide(i, null)} aria-label={`Quitar confirmación de ${i.label}`} className="text-sm font-bold text-muted flex items-center gap-1.5 py-2"><RotateCcw size={14} />Quitar confirmación</button>
              </ItemCard>
            ))}
          </div>
        </section>
      )}

      {/* 4. Sugerencias */}
      {m.suggested.length > 0 && (
        <section className="space-y-2" aria-label="Sugerencias pendientes de confirmar">
          <h3 className="font-bold">Sugerencias <span className="font-normal text-muted">· ¿son pagos periódicos?</span></h3>
          <div className={GRID}>
            {m.suggested.map(i => (
              <ItemCard key={i.key} item={i} suggested>
                <div className="flex gap-2 w-full">
                  <button onClick={() => decide(i, 'confirmada')} aria-label={`Confirmar ${i.label}`} className="flex-1 py-2.5 rounded-lg bg-accent text-white text-sm font-bold flex items-center justify-center gap-1"><Check size={14} />Confirmar</button>
                  <button onClick={() => decide(i, 'descartada')} aria-label={`Descartar ${i.label}`} className="flex-1 py-2.5 rounded-lg bg-paper border border-line text-sm font-bold flex items-center justify-center gap-1"><X size={14} />Descartar</button>
                </div>
              </ItemCard>
            ))}
          </div>
        </section>
      )}

      {nothing && (
        <p className="text-sm text-muted bg-white border border-line rounded-2xl p-4">
          No hemos detectado pagos periódicos en los tickets registrados. Hacen falta al menos 3 cobros del mismo proveedor con un ritmo regular (2 si es anual). Supermercados, restaurantes y gasolineras no se proponen.
        </p>
      )}

      {m.discarded.length > 0 && (
        <details className="bg-white border border-line rounded-2xl p-3">
          <summary className="text-sm font-bold cursor-pointer">Descartados ({m.discarded.length})</summary>
          <ul className="mt-2 divide-y divide-line">
            {m.discarded.map(i => (
              <li key={i.key} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 truncate">{i.label}</span>
                <button onClick={() => decide(i, null)} aria-label={`Volver a sugerir ${i.label}`} className="text-sm font-bold text-accent shrink-0 py-2">Volver a sugerir</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* 5. Recibos domiciliados */}
      <section className="bg-accent-soft rounded-2xl p-4 space-y-2" aria-label="Registrar recibos domiciliados">
        <p className="font-bold">¿Falta un recibo domiciliado?</p>
        <p className="text-sm">Solo vemos lo registrado como ticket: los recibos que se cobran por el banco (luz, seguros, teléfono…) no aparecen hasta que los añades. Regístralo como gasto manual con el nombre del proveedor, el importe y la fecha del recibo, y elige su categoría (Suministros, Seguros…). Usa siempre el mismo nombre de proveedor.</p>
        {onAddReceipt
          ? <button onClick={onAddReceipt} className="w-full md:w-auto md:px-6 py-2.5 rounded-lg bg-white border border-line text-sm font-bold flex items-center justify-center gap-2"><PenLine size={14} />Registrar un recibo</button>
          : <p className="text-sm text-muted">Elige primero un usuario para poder registrar recibos.</p>}
      </section>

      <p className="text-xs text-muted">
        Las confirmaciones y descartes se guardan solo en este dispositivo.{saveFailed ? ' No se han podido guardar: se perderán al cerrar.' : ''}
        {m.ignoredTickets > 0 ? ` ${m.ignoredTickets} ${m.ignoredTickets === 1 ? 'ticket no se tiene' : 'tickets no se tienen'} en cuenta (sin comercio, fecha futura o datos no válidos).` : ''}
      </p>
    </div>
  );
}

function ItemCard({ item: i, suggested, children }: { item: RecurringItem; suggested?: boolean; children: ReactNode; key?: string }) {
  const rule = freqRule(i.frequency);
  const notes: string[] = [];
  if (!i.active) notes.push('Sin cobros recientes: no suma en el total.');
  if (!i.patternOk) notes.push('Los últimos tickets ya no siguen un ritmo regular: revísalo.');
  if (i.missingPeriods > 0) notes.push(`${i.missingPeriods} ${i.missingPeriods === 1 ? 'periodo' : 'periodos'} sin registro.`);
  if (i.variable && i.referenceCents !== i.lastCents) notes.push('Importe variable: la estimación usa la media de los últimos 12 meses.');
  return (
    <article className={cn('bg-white border rounded-2xl p-4 flex flex-col gap-2', suggested ? 'border-dashed border-line' : 'border-line', !i.active && 'opacity-70')} data-testid="recurring-item">
      <div className="flex justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold break-words">{i.label}</p>
          <p className="text-sm text-muted">{i.category} · {rule.label}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-lg leading-6 font-bold">{formatEuros(i.monthlyCents)}<span className="text-sm text-muted font-normal">/mes</span></p>
          <p className="text-sm text-muted">{formatEuros(i.annualCents)}/año</p>
        </div>
      </div>
      <p className="text-sm">Último cobro: <span className="font-bold">{formatEuros(i.lastCents)}</span> el {dmy(i.lastDate)}</p>
      <History item={i} />
      {notes.map(n => <p key={n} className="text-sm text-amber-800">{n}</p>)}
      <div className="mt-auto">{children}</div>
    </article>
  );
}

/** Evolución en una línea (solo lo que cambia) y, desplegable, cada cobro con su fecha. */
function History({ item: i }: { item: RecurringItem }) {
  const e = summarizeHistory(i.history, i.variable);
  if (!e) return null;
  return (
    <div className="text-sm" data-testid="recurring-evolution">
      {e.kind === 'igual' && <p className="text-muted">Mismo importe en los {e.count} últimos cobros.</p>}
      {e.kind === 'cambio' && (
        <p className={e.relevant ? 'font-bold' : 'text-muted'}>
          {e.toCents > e.fromCents ? 'Subió' : 'Bajó'} de {formatEuros(e.fromCents)} a {formatEuros(e.toCents)}
          {e.relevant && ` (${signedPct(changePct(e.fromCents, e.toCents))})`} <span className="font-normal text-muted">el {dmy(e.since)}</span>
        </p>
      )}
      {e.kind === 'rango' && (
        <p className="text-muted">
          Entre {formatEuros(e.minCents)} y {formatEuros(e.maxCents)} en los {e.count} últimos cobros.
          {i.variation && <span className="font-bold text-ink"> Último: {signedPct(i.variation.pct)} sobre lo habitual.</span>}
        </p>
      )}
      <details>
        <summary className="text-accent font-bold cursor-pointer py-1.5">Ver cobros</summary>
        <ul className="divide-y divide-line border-y border-line">
          {i.history.map((c, n) => {
            const prev = i.history[n - 1];
            const relevant = !!prev && isRelevantChange(prev.cents, c.cents);
            return (
              <li key={c.date + n} className="flex justify-between gap-2 py-1.5">
                <span className="text-muted">{dmy(c.date)}</span>
                <span className={relevant ? 'font-bold' : ''}>{relevant && `${signedPct(changePct(prev.cents, c.cents))} · `}{formatEuros(c.cents)}</span>
              </li>
            );
          }).reverse()}
        </ul>
      </details>
    </div>
  );
}

function AlertCard({ alert: a }: { alert: RecurringAlert; key?: string }) {
  let title: string, body: string;
  const v = a.variation;
  if (a.kind === 'duplicado' && a.duplicate) {
    title = 'Posible cobro duplicado';
    body = `${a.label}: ${formatEuros(a.duplicate.first.cents)} el ${dmy(a.duplicate.first.date)} y ${formatEuros(a.duplicate.second.cents)} el ${dmy(a.duplicate.second.date)}. Comprueba si se ha cobrado dos veces o si es un ticket repetido.`;
  } else if (a.kind === 'posible-subida-tarifa' && v) {
    title = 'Posible cambio de tarifa';
    body = `${a.label}: de ${formatEuros(v.referenceCents)} a ${formatEuros(v.lastCents)} (+${pct(v.pct)}) en los dos últimos cobros. Si se mantiene, pagarás ${formatEuros(v.annualImpactCents ?? 0)} más al año. Compruébalo en la factura.`;
  } else if (a.kind === 'aumento-suministro' && v) {
    title = 'Aumento en suministros';
    body = `${a.label}: los dos últimos recibos superan lo habitual (de ${formatEuros(v.referenceCents)} a ${formatEuros(v.lastCents)}, +${pct(v.pct)}). Puede ser por mayor consumo: con los tickets no se puede saber si ha cambiado el precio.`;
  } else if (v) {
    title = 'Aumento del importe';
    body = `${a.label}: el último cobro fue ${formatEuros(v.lastCents)}, frente a ${formatEuros(v.referenceCents)} habitual (+${pct(v.pct)}). ${a.variable ? 'Puede deberse al consumo, no a la tarifa.' : 'Es un solo cobro: aún no indica una subida permanente.'}`;
  } else return null;
  // Ámbar: conviene comprobarlo con el proveedor. Neutro: solo informa de que se ha pagado más.
  const check = a.kind === 'duplicado' || a.kind === 'posible-subida-tarifa';
  const Icon = check ? AlertTriangle : TrendingUp;
  return (
    <div className={cn('flex gap-2.5 border rounded-xl p-3', check ? 'bg-amber-50 border-amber-200' : 'bg-white border-line')} role="note" data-testid="recurring-alert" data-kind={a.kind}>
      <Icon size={18} className={cn('shrink-0 mt-0.5', check ? 'text-amber-600' : 'text-muted')} />
      <div className="min-w-0 text-sm"><p className="font-bold">{title}</p><p className="break-words">{body}</p></div>
    </div>
  );
}
