import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ExternalLink, Info, FileText, Store as StoreIcon, Scale, LocateFixed, Loader2, AlertCircle, Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  CATEGORIES, STORES, OFFERS, LEADS, CHECKED_ON, visibleLeads, nextChangeMs, topOpportunities, categoryOffers,
  comparisons, storeRecommendation, chainLink, formatCents, formatUnitPrice, formatDay, formatKm, offersForArea, leadsForArea,
  nearestCovered, chainSummaries, storesRequest, parseStoresResponse, parseShopPrefs, SHOP_PREFS_KEY,
  localitiesRequest, parseLocalitiesResponse, localityLabel, exactOrigin, LOCALITY_DEBOUNCE_MS,
  type CategoryId, type VisibleOffer, type VisibleLead, type PriceState, type Comparison, type ShopLocation,
  type ShopPrefs, type StoresResponse, type ChainSummary,
} from '../../lib/shopping';
import { LOCALITIES, STORE_RADII_KM, storesInArea, localityById, type AreaStore, type LocalityHit } from '../../../api/_lib/stores-data';

// Guía de compras (R2.2): ofertas de nueve cadenas, solo las aplicables a la zona elegida (localidad o GPS + radio).
// Los supermercados llegan de /api/stores (OpenStreetMap vía Geoapify). La posición GPS solo vive en memoria;
// al servidor viaja redondeada (~1 km) y nunca se guarda. También se puede buscar cualquier municipio: las
// sugerencias llegan del mismo endpoint y el usuario elige una; no se guarda entre sesiones.

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

const isSilent = (e: unknown) => {
  const n = (e as { name?: string })?.name;
  return n === 'AuthError' || n === 'AbortError';
};

const ERROR_TEXT: Record<string, string> = {
  'provider-unavailable': 'El servicio de supermercados no responde. Inténtalo de nuevo en unos minutos.',
  'not-configured': 'La búsqueda de supermercados no está disponible.',
  'rate-limited': 'Demasiadas consultas seguidas. Espera unos minutos.',
  location: 'La ubicación no está dentro de España o no es válida.',
  network: 'No hay conexión con el servidor. Comprueba la conexión e inténtalo de nuevo.',
  generic: 'No se han podido obtener los supermercados. Inténtalo de nuevo.',
};

const SEARCH_ERROR: Record<string, string> = {
  'rate-limited': 'Demasiadas consultas seguidas. Espera unos minutos.',
  'not-configured': 'La búsqueda de localidades no está disponible.',
  network: 'Sin conexión. Inténtalo de nuevo.',
  generic: 'No se ha podido buscar la localidad. Inténtalo de nuevo.',
};

const GPS_TEXT: Record<number, string> = {
  1: 'Permiso de ubicación denegado. Elige una localidad.',
  2: 'No se ha podido obtener tu ubicación. Elige una localidad.',
  3: 'La ubicación ha tardado demasiado. Inténtalo de nuevo o elige una localidad.',
};

function loadPrefs(): ShopPrefs {
  try { return parseShopPrefs(localStorage.getItem(SHOP_PREFS_KEY)); } catch { return parseShopPrefs(null); }
}

export default function ShoppingGuideView({ apiFetch }: { apiFetch: ApiFetch }) {
  const [categoryId, setCategoryId] = useState<CategoryId | null>(null);
  const category = CATEGORIES.find(c => c.id === categoryId) ?? null;

  // Zona: localidad guardada (sin coordenadas) o GPS solo en memoria.
  const [prefs, setPrefs] = useState<ShopPrefs>(loadPrefs);
  const [location, setLocation] = useState<ShopLocation>(() => ({ kind: 'locality', id: loadPrefs().locality }));
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [data, setData] = useState<StoresResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const requestSeq = useRef(0);
  // Cada elección de zona invalida una petición GPS pendiente: una posición que llegue tarde no la sustituye.
  const gpsSeq = useRef(0);

  // Búsqueda libre de municipios: espera breve tras escribir; las respuestas de búsquedas anteriores se ignoran.
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<LocalityHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const searchSeq = useRef(0);
  useEffect(() => {
    const seq = ++searchSeq.current;
    const req = localitiesRequest(query);
    setSearchError('');
    if (!req) { setHits(null); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await apiFetch(req.url, req.init);
        const body = await res.json().catch(() => null);
        if (seq !== searchSeq.current) return;
        if (!res.ok) {
          setHits(null);
          setSearchError(SEARCH_ERROR[(body as { code?: string } | null)?.code ?? ''] ?? SEARCH_ERROR.generic);
          return;
        }
        const parsed = parseLocalitiesResponse(body);
        if (!parsed || parsed.query !== req.query) { setHits(null); setSearchError(SEARCH_ERROR.generic); return; }
        setHits(parsed.results);
      } catch (e) {
        if (isSilent(e) || seq !== searchSeq.current) return;
        setHits(null);
        setSearchError(SEARCH_ERROR.network);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, LOCALITY_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]); // apiFetch puede cambiar en cada render (igual que en Combustible)

  useEffect(() => {
    try { localStorage.setItem(SHOP_PREFS_KEY, JSON.stringify(prefs)); } catch { /* sin almacenamiento: solo esta sesión */ }
  }, [prefs]);

  // Supermercados de la zona: se piden al cambiar ubicación o radio. Las respuestas antiguas se ignoran.
  useEffect(() => {
    const seq = ++requestSeq.current;
    const { url, init } = storesRequest(location, prefs.radiusKm);
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await apiFetch(url, init);
        const body = await res.json().catch(() => null);
        if (seq !== requestSeq.current) return;
        if (!res.ok) {
          setData(null);
          setError(ERROR_TEXT[(body as { code?: string } | null)?.code ?? ''] ?? ERROR_TEXT.generic);
          return;
        }
        const parsed = parseStoresResponse(body);
        setData(parsed);
        if (!parsed) setError(ERROR_TEXT.generic);
      } catch (e) {
        if (isSilent(e) || seq !== requestSeq.current) return;
        setData(null);
        setError(ERROR_TEXT.network);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    })();
  }, [location, prefs.radiusKm, reloadKey]); // apiFetch puede cambiar en cada render (igual que en Combustible)

  const useMyLocation = () => {
    setGpsError('');
    if (!('geolocation' in navigator)) { setGpsError(GPS_TEXT[2]); return; }
    const seq = ++gpsSeq.current;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        if (seq !== gpsSeq.current) return; // se eligió otra zona mientras tanto
        setLocating(false);
        setLocation({ kind: 'gps', lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      err => {
        if (seq !== gpsSeq.current) return;
        setLocating(false);
        setGpsError(GPS_TEXT[err.code] ?? GPS_TEXT[2]);
      },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  };
  const cancelPendingGps = () => { gpsSeq.current++; setLocating(false); setGpsError(''); };
  const chooseLocality = (id: string) => {
    if (!localityById(id)) return;
    cancelPendingGps();
    setPrefs(p => ({ ...p, locality: id }));
    setLocation({ kind: 'locality', id });
  };
  const choosePlace = (hit: LocalityHit) => {
    cancelPendingGps();
    searchSeq.current++; // descarta una búsqueda que siga en curso
    setQuery('');
    setHits(null);
    setSearching(false);
    setLocation({ kind: 'place', place: hit });
  };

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

  // Distancia exacta desde la posición real (GPS) o el centro de la localidad.
  const area: AreaStore[] | null = useMemo(() => {
    if (!data || loading) return null;
    const origin = exactOrigin(location) ?? data.center;
    return storesInArea(data.stores, origin, data.radiusKm);
  }, [data, loading, location]);

  // Sin zona cargada no se sabe qué ofertas se aplican: no se muestra ninguna.
  const areaOffers = useMemo(() => (area ? offersForArea(OFFERS, area) : []), [area]);
  const areaLeads = useMemo(() => (area ? leadsForArea(LEADS, area) : []), [area]);
  const top = topOpportunities(areaOffers, now);
  const recommendation = storeRecommendation(top);
  const offers = category ? categoryOffers(areaOffers, now, category.id) : top;
  const compared = comparisons(areaOffers, now, categoryId ?? undefined);
  const leads = visibleLeads(areaLeads, now, categoryId ?? undefined);
  const chains = area ? chainSummaries(area, areaOffers, now) : [];
  const placeLabel = location.kind === 'gps' ? 'Tu ubicación' : location.kind === 'place' ? localityLabel(location.place) : localityById(location.id)?.label ?? '';
  const queryTooShort = query.trim().length > 0 && !localitiesRequest(query);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-ink">Comprar mejor</h2>
        <p className="text-sm text-muted">{placeLabel} · {prefs.radiusKm} km · nueve supermercados</p>
      </div>

      {!category && (
        <section className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-3" aria-label="Zona de compra">
          <div className="grid grid-cols-2 gap-2">
            <label className="sr-only" htmlFor="shop-locality">Localidad</label>
            <select id="shop-locality" value={location.kind === 'locality' ? location.id : `__${location.kind}`} onChange={e => chooseLocality(e.target.value)}
              className="min-w-0 py-3 px-2 rounded-xl bg-paper border border-line text-sm font-bold text-ink">
              {location.kind === 'gps' && <option value="__gps" disabled>Tu ubicación</option>}
              {location.kind === 'place' && <option value="__place" disabled>{location.place.name}</option>}
              {LOCALITIES.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            <button onClick={useMyLocation} disabled={locating}
              className="flex items-center justify-center gap-2 py-3 px-2 rounded-xl bg-accent text-white text-sm font-bold disabled:opacity-60">
              {locating ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LocateFixed size={16} aria-hidden="true" />}
              {locating ? 'Localizando…' : 'Usar mi ubicación'}
            </button>
          </div>
          <div className="relative">
            <label htmlFor="shop-search" className="sr-only">Buscar otra localidad</label>
            <Search size={16} className="absolute left-3 top-3.5 text-muted" aria-hidden="true" />
            <input id="shop-search" type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={60}
              autoComplete="off" spellCheck={false} placeholder="Otra localidad (p. ej. Pamplona)"
              aria-describedby="shop-search-help" aria-controls="shop-search-results"
              className="w-full py-3 pl-9 pr-3 rounded-xl bg-paper border border-line text-sm text-ink focus:outline-2 focus:outline-offset-2 focus:outline-accent" />
          </div>
          {(query.trim() !== '' || searchError) && (
            <div id="shop-search-help" className="text-xs" aria-live="polite">
              {queryTooShort ? <p className="text-muted">Escribe al menos 3 letras.</p>
                : searching ? <p className="flex items-center gap-1.5 text-muted"><Loader2 size={13} className="animate-spin" aria-hidden="true" /> Buscando…</p>
                : searchError ? <p className="font-bold text-[#B83B46]" role="alert">{searchError}</p>
                : hits && hits.length === 0 ? <p className="text-muted">Ningún municipio encontrado con ese nombre.</p>
                : null}
              {!searching && hits && hits.length > 0 && (
                <ul id="shop-search-results" className="border border-line rounded-xl divide-y divide-line bg-white" aria-label="Municipios encontrados">
                  {hits.map(h => (
                    <li key={h.id}>
                      <button onClick={() => choosePlace(h)} className="w-full text-left px-3 py-2.5 text-sm text-ink">
                        <span className="font-bold">{h.name}</span>
                        <span className="text-muted"> · {h.provinceName === h.regionName ? h.provinceName : `${h.provinceName} (${h.regionName})`}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div>
            <p className="text-xs font-bold text-muted uppercase" id="shop-radio">Radio (km)</p>
            <div className="mt-1 grid grid-cols-4 gap-1" role="group" aria-labelledby="shop-radio">
              {STORE_RADII_KM.map(r => (
                <button key={r} onClick={() => setPrefs(p => ({ ...p, radiusKm: r }))} aria-pressed={prefs.radiusKm === r} aria-label={`${r} km`}
                  className={cn('py-3 rounded-xl text-sm font-bold border', prefs.radiusKm === r ? 'bg-accent text-white border-accent' : 'bg-paper text-ink border-line')}>
                  {r}
                </button>
              ))}
            </div>
          </div>
          <p className={cn('text-xs', gpsError ? 'font-bold text-[#B83B46]' : 'text-muted')} role={gpsError ? 'alert' : undefined}>
            {gpsError || 'Distancias en línea recta.'}
          </p>
        </section>
      )}

      {category && (
        <div className="space-y-1">
          <button onClick={() => setCategoryId(null)} className="flex items-center gap-1.5 text-sm font-bold text-accent">
            <ArrowLeft size={15} aria-hidden="true" /> Todas las categorías
          </button>
          <h3 className="text-lg font-bold text-ink">{category.label}</h3>
          <p className="text-xs text-muted">{category.check}</p>
        </div>
      )}

      {loading && (
        <p className="flex items-center justify-center gap-2 text-sm text-muted" role="status">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Buscando supermercados…
        </p>
      )}
      {!loading && error && (
        <div className="flex gap-2 bg-white border border-line rounded-2xl p-4 text-sm text-ink" role="alert">
          <AlertCircle size={18} className="shrink-0 text-[#B83B46]" aria-hidden="true" />
          <div className="space-y-2">
            <p>{error} Sin supermercados no se puede saber qué ofertas valen en tu zona.</p>
            <button onClick={() => setReloadKey(k => k + 1)} className="font-bold text-accent">Reintentar</button>
          </div>
        </div>
      )}

      {area && (
        <>
          <section aria-labelledby="shop-offers" className="space-y-2">
            <h3 id="shop-offers" className="text-xs font-bold text-muted uppercase">
              {category ? 'Mejores opciones' : 'Cinco oportunidades'}
            </h3>
            {offers.length === 0 ? (
              <p className="bg-white border border-line rounded-2xl p-4 text-sm text-muted" role="status">
                {area.length === 0 ? `Ningún supermercado encontrado a ${prefs.radiusKm} km. Prueba con un radio mayor.`
                  : `Sin ofertas vigentes${category ? ' en esta categoría' : ''} para los supermercados de esta zona.`}
              </p>
            ) : (
              <ul className="space-y-2">{offers.map(x => <Fragment key={x.offer.id}><OfferCard item={x} area={area} /></Fragment>)}</ul>
            )}
            {!category && recommendation && (
              <p className="flex gap-2 bg-white border border-line rounded-2xl p-3 text-sm text-ink" role="note">
                <StoreIcon size={16} className="shrink-0 mt-0.5 text-accent" aria-hidden="true" />
                <span>
                  <strong>{STORES[recommendation.store].name}</strong> reúne {recommendation.count} de estas oportunidades.
                  <span className="text-muted"> No significa que toda la compra salga más barata.</span>
                </span>
              </p>
            )}
          </section>

          {compared.length > 0 && (
            <section aria-labelledby="shop-compare" className="space-y-2">
              <h3 id="shop-compare" className="text-xs font-bold text-muted uppercase">Productos equivalentes</h3>
              <ul className="space-y-2">{compared.map(c => <Fragment key={c.key}><ComparisonCard c={c} /></Fragment>)}</ul>
            </section>
          )}

          {!category && (
            <section aria-labelledby="shop-categories" className="space-y-2">
              <h3 id="shop-categories" className="text-xs font-bold text-muted uppercase">Por categoría</h3>
              <div className="grid grid-cols-2 gap-2">
                {CATEGORIES.map(c => {
                  const n = categoryOffers(areaOffers, now, c.id).length;
                  return (
                    <button key={c.id} onClick={() => setCategoryId(c.id)}
                      className="text-left bg-white border border-line rounded-2xl p-3 shadow-sm min-h-[64px]">
                      <span className="block text-sm font-bold text-ink">{c.label}</span>
                      <span className="block text-xs text-muted">{n ? `${n} ${n === 1 ? 'opción' : 'opciones'}` : 'Sin ofertas vigentes'}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-labelledby="shop-stores" className="space-y-2">
            <h3 id="shop-stores" className="text-xs font-bold text-muted uppercase">Supermercados a {prefs.radiusKm} km</h3>
            <ul className="bg-white border border-line rounded-2xl shadow-sm divide-y divide-line">
              {chains.map(c => <Fragment key={c.chain}><ChainRow c={c} radiusKm={prefs.radiusKm} /></Fragment>)}
            </ul>
            <p className="text-xs text-muted">
              Fuente: © OpenStreetMap (Geoapify). Puede faltar alguna tienda.
              {data && data.others > 0 ? ` ${data.others} establecimientos de otras enseñas no se muestran.` : ''}
              {data?.truncated ? ' Hay demasiados resultados: la lista está incompleta; prueba un radio menor.' : ''}
            </p>
          </section>

          {leads.length > 0 && (
            <details className="bg-white border border-line rounded-2xl p-3 text-sm">
              <summary className="flex items-center gap-1.5 font-bold text-ink cursor-pointer">
                <FileText size={14} aria-hidden="true" /> Folletos ({leads.length})
              </summary>
              <ul className="mt-2 space-y-2">{leads.map(x => <Fragment key={x.lead.id}><LeadItem item={x} /></Fragment>)}</ul>
            </details>
          )}
        </>
      )}

      <footer className="flex gap-2 text-xs text-muted">
        <Info size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          Ofertas revisadas a mano el {formatDay(CHECKED_ON)}; no se actualizan solas y desaparecen al caducar.
          Solo se muestran donde la cadena publica ese precio. Confirma existencias en tu tienda. El precio anterior lo indica la cadena; no es un ahorro garantizado.
        </p>
      </footer>
    </div>
  );
}

const STATE_LABEL: Record<PriceState, { text: string; cls: string }> = {
  comprobada: { text: 'Oferta comprobada', cls: 'bg-[#E3F2EC] text-[#156D52]' },
  orientativa: { text: 'Referencia orientativa', cls: 'bg-[#FFF4DB] text-[#7A5200]' },
  'sin-precio': { text: 'Sin precio reciente', cls: 'bg-[#EFEDE8] text-muted' },
};

function StateBadge({ state }: { state: PriceState }) {
  const s = STATE_LABEL[state];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${s.cls}`}>{s.text}</span>;
}

const storePlace = (s: AreaStore) => `${s.city ?? 'Localidad sin indicar'}, ${formatKm(s.distanceKm)}`;

function ChainRow({ c, radiusKm }: { c: ChainSummary; radiusKm: number }) {
  const store = STORES[c.chain];
  const [nearest] = c.stores;
  const link = chainLink(c.chain, c.stores);
  return (
    <li className="p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <a href={link.url} target="_blank" rel="noopener noreferrer"
          aria-label={`${store.name}: ${link.local ? 'página de su tienda de Tudela' : 'web oficial'} (se abre en otra pestaña)`}
          className="flex items-center gap-1.5 font-bold text-accent min-w-0">
          <span className="truncate">{store.name}</span> <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
        </a>
        <StateBadge state={c.state} />
      </div>
      {nearest ? (
        c.stores.length === 1 ? (
          <p className="text-xs text-ink">{storePlace(nearest)}</p>
        ) : (
          <details className="text-xs">
            <summary className="cursor-pointer text-ink">{c.stores.length} tiendas · la más cercana: {storePlace(nearest)}</summary>
            <ul className="mt-1 space-y-0.5 text-muted">
              {c.stores.map(s => <li key={s.id}>{storePlace(s)}{s.street ? ` · ${s.street}` : ''}</li>)}
            </ul>
          </details>
        )
      ) : (
        <p className="text-xs text-muted">Ninguna tienda encontrada a {radiusKm} km.</p>
      )}
      <p className="text-xs text-muted">{store.priceNote}</p>
    </li>
  );
}

function OfferCard({ item: { offer: o, state }, area }: { item: VisibleOffer; area: readonly AreaStore[] }) {
  const store = STORES[o.store];
  const near = nearestCovered(o, area);
  const previous = o.previousCents === null ? null
    : o.condition === 'app' ? `Sin Lidl Plus: ${formatCents(o.previousCents)}` : `Antes: ${formatCents(o.previousCents)}`;
  return (
    <li className="bg-white rounded-2xl p-3 border border-line shadow-sm text-sm space-y-1">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <a href={o.sourceUrl} target="_blank" rel="noopener noreferrer"
            aria-label={`${o.product}: ver en la web de ${store.name} (se abre en otra pestaña)`}
            className="font-bold text-ink hover:text-accent">{o.product}</a>
          <p className="text-xs text-muted">{store.name}{o.brand ? ` · ${o.brand}` : ''} · {o.format}</p>
          {near && <p className="text-xs text-muted">{storePlace(near)}</p>}
        </div>
        <div className="text-right shrink-0">
          <p className="text-lg font-bold text-ink whitespace-nowrap">{formatCents(o.priceCents)}</p>
          {o.unit && o.unitPriceCents !== null && <p className="text-xs text-muted whitespace-nowrap">{formatUnitPrice(o.unitPriceCents, o.unit)}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <StateBadge state={o.confidence} />
        <span className="text-ink">{state === 'vigente' ? `Hasta el ${formatDay(o.validUntil)}` : `Del ${formatDay(o.validFrom)} al ${formatDay(o.validUntil)}`}</span>
        {previous && <span className="text-muted">{previous}</span>}
      </div>
      {o.condition !== 'ninguna' || o.unit === null || /alto|compatib/i.test(o.conditions)
        ? <p className="text-xs text-muted">{o.conditions}</p> : null}
    </li>
  );
}

function ComparisonCard({ c }: { c: Comparison }) {
  const [best, ...rest] = c.items;
  return (
    <li className="bg-white rounded-2xl p-3 border border-line shadow-sm text-sm space-y-1">
      <p className="flex items-center gap-1.5 font-bold text-ink"><Scale size={14} aria-hidden="true" /> {best.offer.product}: más barato en {STORES[best.offer.store].name}</p>
      <ul className="text-xs text-ink">
        {c.items.map(i => (
          <li key={i.offer.id}>{STORES[i.offer.store].name}: {formatUnitPrice(i.offer.unitPriceCents!, c.unit)} ({i.offer.format})</li>
        ))}
      </ul>
      {rest.length > 0 && <p className="text-xs text-muted">Diferencia: {formatUnitPrice(c.diffCents, c.unit)}.</p>}
    </li>
  );
}

function LeadItem({ item: { lead: l, state } }: { item: VisibleLead }) {
  const store = STORES[l.store];
  return (
    <li className="text-xs">
      <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer"
        aria-label={`Abrir ${l.title} en la web de ${store.name} (se abre en otra pestaña)`}
        className="inline-flex items-center gap-1 font-bold text-accent">
        {l.title} <ExternalLink size={11} aria-hidden="true" />
      </a>
      <p className="text-muted">
        {store.name} · {state === 'vigente' ? `hasta el ${formatDay(l.validUntil)}` : `del ${formatDay(l.validFrom)} al ${formatDay(l.validUntil)}`}. {l.note}
      </p>
    </li>
  );
}
