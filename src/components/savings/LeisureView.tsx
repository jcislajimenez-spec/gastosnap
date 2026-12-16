// AHORRAR → Restaurantes y ocio (R1). Solo lectura de los tickets ya cargados: no llama a la red ni guarda nada.
// De Recurrentes solo lee las confirmaciones guardadas en este dispositivo.
import { useMemo, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { AmountOverflowError, type TicketInput } from '../../lib/analytics';
import { DECISIONS_STORAGE_KEY, parseDecisions, type Decisions } from '../../lib/recurring';
import { MIN_DAYS, buildLeisure, type ChangeModel, type InsufficientReason, type LeisureModel } from '../../lib/leisure';
import { formatEuros } from '../dashboard/MonthView';
import { cn } from '../../lib/utils';

const num = (n: number) => n.toLocaleString('es-ES', { maximumFractionDigits: 1 });
const signed = (cents: number) => (cents === 0 ? formatEuros(0) : `${cents > 0 ? '+' : '−'}${formatEuros(Math.abs(cents))}`);
const daysText = (n: number) => (n === 1 ? '1 día' : `${num(n)} días`);
const monthDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
const short = (key: string) => format(monthDate(key), 'MMM yyyy', { locale: es });
/** «sep – nov 2026», «nov 2025 – ene 2026» o «nov 2026». */
function range(months: readonly string[]): string {
  const a = months[0], b = months[months.length - 1];
  if (a === b) return short(a);
  return `${a.slice(0, 4) === b.slice(0, 4) ? format(monthDate(a), 'MMM', { locale: es }) : short(a)} – ${short(b)}`;
}

function loadDecisions(): Decisions {
  try { return parseDecisions(localStorage.getItem(DECISIONS_STORAGE_KEY)); } catch { return new Map(); }
}

export default function LeisureView({ tickets }: { tickets: readonly TicketInput[] }) {
  const [decisions] = useState(loadDecisions); // la vista se monta al abrir la sección: siempre lee lo último confirmado
  const result = useMemo((): { model: LeisureModel } | { error: string } => {
    try { return { model: buildLeisure(tickets, new Date(), decisions) }; }
    catch (e) {
      if (e instanceof AmountOverflowError) return { error: 'Hay importes fuera de rango: no se puede calcular esta sección.' };
      throw e;
    }
  }, [tickets, decisions]);

  if ('error' in result) return <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">{result.error}</p>;
  const m = result.model;
  return (
    <div className="space-y-5 md:relative md:left-1/2 md:w-[44rem] md:-translate-x-1/2" data-testid="leisure">
      <div>
        <h2 className="font-bold text-lg">Restaurantes y ocio</h2>
        <p className="text-sm text-muted">Cuánto gastáis, por qué cambia y qué podríais ajustar.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Summary m={m} />
        <Change c={m.change} />
        <Simulator m={m} />
        <Places m={m} />
      </div>
      <p className="text-xs text-muted">
        Solo cuenta lo registrado como ticket: un mes sin tickets no significa que no hubiera gasto. El mes en curso no se incluye.
        {m.invalidCount > 0 && ` ${m.invalidCount === 1 ? '1 ticket no se tiene' : `${m.invalidCount} tickets no se tienen`} en cuenta por fecha o importe no válidos.`}
      </p>
    </div>
  );
}

function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section className="bg-white border border-line rounded-2xl p-4 space-y-2 min-w-0" aria-label={title} data-testid={id}>
      <h3 className="font-bold">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-3 text-sm', strong && 'font-bold')}>
      <span className="min-w-0 break-words">{label}</span>
      <span className="shrink-0 font-bold tabular-nums">{value}</span>
    </div>
  );
}

function Summary({ m }: { m: LeisureModel }) {
  const r = m.recent, y = m.year;
  return (
    <Card title="Vuestro gasto" id="leisure-summary">
      {!r ? <p className="text-sm text-muted">Sin registros en los tres últimos meses completos.</p> : (
        <>
          <div>
            <p><span className="text-3xl font-bold" data-testid="leisure-monthly">{formatEuros(r.monthlyTotalCents)}</span> <span className="text-sm text-muted">al mes</span></p>
            <p className="text-xs text-muted">
              Media de {range(r.months)}
              {r.monthsWithRecords < r.months.length && ` · solo ${r.monthsWithRecords === 1 ? '1 mes' : `${r.monthsWithRecords} meses`} con registros`}
              {r.includesHistoryStart && ' · incluye el primer mes registrado, puede estar incompleto'}
            </p>
          </div>
          <Row label="Restaurantes" value={formatEuros(r.monthlyRestaurantCents)} />
          <div>
            <Row label="Ocio" value={formatEuros(r.monthlyLeisureCents)} />
            {r.periodicCents > 0 && <p className="text-xs text-muted" data-testid="leisure-periodic">Incluye {formatEuros(r.monthlyPeriodicCents)} de pagos periódicos confirmados.</p>}
          </div>
          {r.perDayCents !== null && (
            <p className="text-sm border-t border-line pt-2">
              <span className="font-bold">{daysText(r.restaurantDays)} con consumo</span> en restaurantes en {r.monthsWithRecords === 1 ? 'ese mes' : `esos ${r.monthsWithRecords} meses`}, a <span className="font-bold">{formatEuros(r.perDayCents)}</span> de media por día.
            </p>
          )}
        </>
      )}
      {y && (
        <p className="text-sm border-t border-line pt-2" data-testid="leisure-year">
          <span className="font-bold">{formatEuros(y.totalCents)}</span> en {y.months.length === 12 ? 'los 12 últimos meses' : y.months.length === 1 ? 'el mes completo disponible' : `los ${y.months.length} meses completos disponibles`}
          <span className="block text-xs text-muted">{range(y.months)}{y.monthsWithRecords < y.months.length && ` · ${y.months.length - y.monthsWithRecords} sin registros`}</span>
        </p>
      )}
    </Card>
  );
}

const REASONS: Record<InsufficientReason, string> = {
  'sin-historial': 'Historial insuficiente: hacen falta más de seis meses completos para comparar.',
  'mes-sin-registros': 'Historial insuficiente: alguno de los seis últimos meses no tiene ningún ticket y no sabemos qué se gastó.',
  'inicio-historial': 'Historial insuficiente: la comparación usaría el primer mes registrado, que puede estar incompleto.',
};

function Change({ c }: { c: ChangeModel }) {
  if (c.status === 'insuficiente') return <Card title="¿Por qué ha cambiado?" id="leisure-change"><p className="text-sm text-muted">{REASONS[c.reason]}</p></Card>;
  const d0 = c.previous.restaurantDays, d1 = c.recent.restaurantDays;
  const avg0 = c.previous.restaurantCents / (d0 || 1), avg1 = c.recent.restaurantCents / (d1 || 1);
  const f = c.split?.frequencyCents ?? 0, a = c.split?.amountCents ?? 0;
  return (
    <Card title="¿Por qué ha cambiado?" id="leisure-change">
      <div>
        <p><span className="text-2xl font-bold" data-testid="leisure-diff">{signed(c.totalDiffCents)}</span> <span className="text-sm text-muted">en tres meses</span></p>
        <p className="text-xs text-muted">{range(c.recentMonths)} frente a {range(c.previousMonths)}</p>
      </div>
      <Row label="Restaurantes" value={signed(c.restaurantDiffCents)} />
      {c.split ? (
        <ul className="border-l-2 border-line pl-3 space-y-1.5" data-testid="leisure-split">
          <li>
            <Row label={d1 > d0 ? 'Más días con consumo' : d1 < d0 ? 'Menos días con consumo' : 'Mismos días con consumo'} value={signed(f)} />
            <p className="text-xs text-muted">{d0 === d1 ? daysText(d1) : `De ${num(d0)} a ${daysText(d1)}`}</p>
          </li>
          <li>
            <Row label={a > 0 ? 'Más gasto por día' : a < 0 ? 'Menos gasto por día' : 'Mismo gasto por día'} value={signed(a)} />
            <p className="text-xs text-muted">{a === 0 ? formatEuros(Math.round(avg1)) : `De ${formatEuros(Math.round(avg0))} a ${formatEuros(Math.round(avg1))}`}</p>
          </li>
        </ul>
      ) : (
        <p className="text-xs text-muted">Para explicar la causa hacen falta al menos {MIN_DAYS} días con consumo en cada período (hay {num(d0)} y {num(d1)}).</p>
      )}
      <Row label="Ocio" value={signed(c.leisureDiffCents)} />
    </Card>
  );
}

function Simulator({ m }: { m: LeisureModel }) {
  const [days, setDays] = useState(1);
  const s = m.simulator;
  const selected = s?.options.find(o => o.days === days && o.allowed);
  return (
    <Card title="¿Y si reducimos la frecuencia?" id="leisure-simulator">
      {!s ? (
        <p className="text-sm text-muted">Historial insuficiente: hacen falta tres meses con registros y al menos {MIN_DAYS} días con consumo en restaurantes.</p>
      ) : (
        <>
          <p className="text-sm text-muted">Ahora: {num(s.daysPerMonth)} {s.daysPerMonth === 1 ? 'día' : 'días'} al mes con consumo en restaurantes.</p>
          <div className="flex gap-2" role="group" aria-label="Días menos al mes">
            {s.options.map(o => (
              <button
                key={o.days}
                onClick={() => setDays(o.days)}
                disabled={!o.allowed}
                aria-pressed={o === selected}
                className={cn('flex-1 py-2.5 rounded-lg text-sm font-bold border disabled:opacity-50', o === selected ? 'bg-accent text-white border-accent' : 'bg-paper border-line')}
              >
                {o.days === 1 ? '1 día menos' : `${o.days} días menos`}
              </button>
            ))}
          </div>
          {selected && (
            <p className="text-sm" aria-live="polite" data-testid="leisure-impact">
              <span className="text-2xl font-bold">{formatEuros(selected.monthlyCents)}</span> menos al mes
              <span className="block">{formatEuros(selected.annualCents)} menos al año, a {formatEuros(s.perDayCents)} por día.</span>
            </p>
          )}
          {s.options.some(o => !o.allowed) && <p className="text-xs text-muted">No se pueden quitar más días de los habituales.</p>}
        </>
      )}
      <p className="text-xs font-bold text-muted">Simulación orientativa. No representa un ahorro conseguido.</p>
    </Card>
  );
}

function Places({ m }: { m: LeisureModel }) {
  return (
    <Card title="Dónde más gastáis" id="leisure-places">
      {m.places.length === 0 || !m.year ? <p className="text-sm text-muted">Sin establecimientos registrados en estas categorías.</p> : (
        <>
          <p className="text-xs text-muted">{range(m.year.months)} · % de Restaurantes y ocio</p>
          <ol className="divide-y divide-line">
            {m.places.map(p => (
              <li key={p.key} className="py-2">
                <Row label={p.label} value={formatEuros(p.cents)} strong />
                <p className="text-xs text-muted">
                  {p.categories.join(' y ')} · {daysText(p.days)} · {num(p.sharePct)} %{p.periodic && ' · pago periódico'}
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
      {m.noPlaceCents > 0 && <p className="text-xs text-muted">{formatEuros(m.noPlaceCents)} sin establecimiento, incluidos en el total.</p>}
    </Card>
  );
}
