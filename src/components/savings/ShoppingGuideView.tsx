import { Fragment, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ExternalLink, Info, MapPin, Tag, FileText } from 'lucide-react';
import {
  CATEGORIES, STORES, OFFERS, LEADS, CHECKED_ON, visibleOffers, visibleLeads, nextChangeMs,
  formatCents, formatUnitPrice, formatDay, type CategoryId, type VisibleOffer, type VisibleLead,
} from '../../lib/shopping';

/** Guía de compras (R2.1): orientación por categoría, ofertas verificadas y pistas. Sin consultas a la red. */
export default function ShoppingGuideView() {
  const [categoryId, setCategoryId] = useState<CategoryId | null>(null);
  const category = CATEGORIES.find(c => c.id === categoryId) ?? null;

  // Reloj: las ofertas desaparecen al acabar su último día aunque la pantalla siga abierta.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    document.addEventListener('visibilitychange', tick);
    return () => document.removeEventListener('visibilitychange', tick);
  }, []);
  const next = useMemo(() => nextChangeMs([...OFFERS, ...LEADS], now), [now]);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, next - Date.now() + 1), 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [next, now]);

  const offers = visibleOffers(OFFERS, now, categoryId ?? undefined);
  const leads = visibleLeads(LEADS, now, categoryId ?? undefined);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-ink">Comprar mejor</h2>
        <p className="text-sm text-muted">Para familias de Buñuel: tiendas de Tudela y ofertas generales de cada cadena.</p>
      </div>

      {!category ? (
        <section aria-labelledby="shop-categories" className="space-y-2">
          <h3 id="shop-categories" className="text-xs font-bold text-muted uppercase">¿Qué necesitas comprar?</h3>
          <div className="grid grid-cols-2 gap-2">
            {CATEGORIES.map(c => (
              <button
                key={c.id}
                onClick={() => setCategoryId(c.id)}
                className="text-left bg-white border border-line rounded-2xl p-3 shadow-sm text-sm font-bold text-ink min-h-[64px]"
              >
                {c.label}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section aria-labelledby="shop-guide" className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-3">
          <button onClick={() => setCategoryId(null)} className="flex items-center gap-1.5 text-sm font-bold text-accent">
            <ArrowLeft size={15} aria-hidden="true" /> Categorías
          </button>
          <h3 id="shop-guide" className="text-lg font-bold text-ink">{category.label}</h3>
          <dl className="space-y-2 text-sm">
            {([['Dónde mirar', category.where], ['Qué buscar', category.what], ['Qué comprobar', category.check], ['¿Desplazarse?', category.trip]] as const).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-bold text-muted uppercase">{k}</dt>
                <dd className="text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="space-y-2 pt-1">
            <p className="text-xs font-bold text-muted uppercase">Comercios para consultar</p>
            <ul className="space-y-2">
              {category.stores.map(id => {
                const s = STORES[id];
                return (
                  <li key={id} className="border border-line rounded-xl p-3 text-sm">
                    <a href={s.url} target="_blank" rel="noopener noreferrer"
                      aria-label={`${s.name}: página oficial (se abre en otra pestaña)`}
                      className="flex items-center gap-1.5 font-bold text-accent">
                      {s.name} <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    {s.address && <p className="flex gap-1.5 text-muted"><MapPin size={14} className="shrink-0 mt-0.5" aria-hidden="true" />{s.address}</p>}
                    {s.hours && <p className="text-muted">{s.hours}</p>}
                    <p className="text-ink">{s.offersNote}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}

      <section aria-labelledby="shop-offers" className="space-y-2">
        <h3 id="shop-offers" className="text-xs font-bold text-muted uppercase">
          {category ? `Ofertas comprobadas · ${category.label}` : 'Ofertas comprobadas'}
        </h3>
        {offers.length === 0 ? (
          <p className="bg-white border border-line rounded-2xl p-4 text-sm text-muted" role="status">
            No hay ofertas comprobadas vigentes{category ? ' en esta categoría' : ''}. Consulta los folletos de cada comercio.
          </p>
        ) : (
          <ul className="space-y-2">{offers.map(x => <Fragment key={x.offer.id}><OfferCard item={x} /></Fragment>)}</ul>
        )}
      </section>

      {leads.length > 0 && (
        <section aria-labelledby="shop-leads" className="space-y-2">
          <h3 id="shop-leads" className="text-xs font-bold text-muted uppercase">Pistas para consultar</h3>
          <ul className="space-y-2">{leads.map(x => <Fragment key={x.lead.id}><LeadCard item={x} /></Fragment>)}</ul>
        </section>
      )}

      <footer className="flex gap-2 text-xs text-muted">
        <Info size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          Comprobado a mano el {formatDay(CHECKED_ON)} en las webs oficiales. Las ofertas no se actualizan automáticamente
          y desaparecen al acabar su último día. Confirma disponibilidad y horarios en la web de cada tienda.
          El precio anterior es el que publica la cadena, no un ahorro garantizado.
        </p>
      </footer>
    </div>
  );
}

function OfferCard({ item: { offer: o, state } }: { item: VisibleOffer }) {
  const store = STORES[o.store];
  return (
    <li className="bg-white rounded-2xl p-4 border border-line shadow-sm text-sm space-y-1.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold text-ink">{o.product}{o.brand ? ` · ${o.brand}` : ''}</p>
          <p className="text-xs text-muted">{store.name} · {o.zone} · {o.format}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-lg font-bold text-ink whitespace-nowrap">{formatCents(o.priceCents)}</p>
          {o.unit && o.unitPriceCents !== null && <p className="text-xs text-muted whitespace-nowrap">{formatUnitPrice(o.unitPriceCents, o.unit)}</p>}
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-xs font-bold text-[#156D52]">
        <Tag size={13} aria-hidden="true" />
        {state === 'vigente' ? 'Oferta verificada' : `Oferta verificada · empieza el ${formatDay(o.validFrom)}`}
      </p>
      <p className="text-xs text-ink">Del {formatDay(o.validFrom)} al {formatDay(o.validUntil)}.{o.previousCents !== null && ` Precio anterior según ${store.name}: ${formatCents(o.previousCents)}.`}</p>
      <p className="text-xs text-muted">{o.conditions}</p>
      <a href={o.sourceUrl} target="_blank" rel="noopener noreferrer"
        aria-label={`Ver la oferta de ${o.product} en la web de ${store.name} (se abre en otra pestaña)`}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-accent">
        Ver en la web de {store.name} <ExternalLink size={12} aria-hidden="true" />
      </a>
    </li>
  );
}

function LeadCard({ item: { lead: l, state } }: { item: VisibleLead }) {
  const store = STORES[l.store];
  return (
    <li className="bg-white rounded-2xl p-4 border border-line shadow-sm text-sm space-y-1">
      <p className="flex items-center gap-1.5 text-xs font-bold text-muted">
        <FileText size={13} aria-hidden="true" /> Pista para consultar · sin precio comprobado
      </p>
      <p className="font-bold text-ink">{l.title}</p>
      <p className="text-xs text-ink">
        {store.name} · {state === 'vigente' ? `válido hasta el ${formatDay(l.validUntil)}` : `del ${formatDay(l.validFrom)} al ${formatDay(l.validUntil)}`}
      </p>
      <p className="text-xs text-muted">{l.note}</p>
      <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer"
        aria-label={`Abrir ${l.title} en la web de ${store.name} (se abre en otra pestaña)`}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-accent">
        Abrir en la web <ExternalLink size={12} aria-hidden="true" />
      </a>
    </li>
  );
}
