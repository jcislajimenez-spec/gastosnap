import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Info, LocateFixed, Loader2, AlertCircle, Search, Sparkles, MapPin, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  STORES, STORE_ORDER, chainLink, formatCents, formatDay, formatKm, storesRequest, parseStoresResponse, parseShopPrefs, SHOP_PREFS_KEY,
  localitiesRequest, parseLocalitiesResponse, localityLabel, exactOrigin, LOCALITY_DEBOUNCE_MS,
  type ShopLocation, type ShopPrefs, type StoresResponse, type StoreId,
} from '../../lib/shopping';
import {
  CATEGORY_GUIDE, CHAIN_PROFILES, CHAIN_NAMES, AREA_SUMMARY, OCU_2026, offersUrl, parseOffersResponse, provinceOf, stillValid,
  pickHighlights, weekInsights, categoryWeek, topInCategory,
  type WeeklyOffer, type OffersResponse, type CategoryGuide, type ChainProfile,
} from '../../lib/shopping-guide';
import { LOCALITIES, STORE_RADII_KM, storesInArea, localityById, type AreaStore, type LocalityHit } from '../../../api/_lib/stores-data';

// Compras R3: (A) destacados de la semana leídos automáticamente de ALDI y Lidl (/api/offers), (B) guía «dónde
// conviene comprar qué» basada en el estudio OCU 2026 y (C) supermercados cercanos (R2.2: /api/stores, OpenStreetMap
// vía Geoapify). La posición GPS solo vive en memoria; al servidor de supermercados viaja redondeada (~1 km) y nunca
// se guarda. A /api/offers solo viaja la provincia (código público) para el precio provincial de Lidl.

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

  // Reloj: las ofertas desaparecen al acabar su último día aunque la pantalla siga abierta (se revisa al volver).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    document.addEventListener('visibilitychange', tick);
    const t = setInterval(tick, 10 * 60_000);
    return () => { document.removeEventListener('visibilitychange', tick); clearInterval(t); };
  }, []);

  // Distancia exacta desde la posición real (GPS) o el centro de la localidad.
  const area: AreaStore[] | null = useMemo(() => {
    if (!data || loading) return null;
    const origin = exactOrigin(location) ?? data.center;
    return storesInArea(data.stores, origin, data.radiusKm);
  }, [data, loading, location]);

  // Ofertas de la semana (ALDI y Lidl). Solo dependen de la provincia (precio provincial de Lidl).
  const province = provinceOf(location, area);
  const [offersData, setOffersData] = useState<OffersResponse | null>(null);
  const [offersLoading, setOffersLoading] = useState(true);
  const [offersError, setOffersError] = useState(false);
  const [offersKey, setOffersKey] = useState(0);
  const offersSeq = useRef(0);
  useEffect(() => {
    const seq = ++offersSeq.current;
    setOffersLoading(true);
    setOffersError(false);
    (async () => {
      try {
        const res = await apiFetch(offersUrl(province));
        const body = await res.json().catch(() => null);
        if (seq !== offersSeq.current) return;
        const parsed = res.ok ? parseOffersResponse(body) : null;
        setOffersData(parsed);
        setOffersError(!parsed);
      } catch (e) {
        if (isSilent(e) || seq !== offersSeq.current) return;
        setOffersData(null);
        setOffersError(true);
      } finally {
        if (seq === offersSeq.current) setOffersLoading(false);
      }
    })();
  }, [province, offersKey]); // apiFetch puede cambiar en cada render (igual que en Combustible)

  const offers = useMemo(() => (offersData ? stillValid(offersData.offers, now) : []), [offersData, now]);
  const highlights = useMemo(() => pickHighlights(offers), [offers]);
  const insights = useMemo(() => weekInsights(offers), [offers]);
  const placeLabel = location.kind === 'gps' ? 'Tu ubicación' : location.kind === 'place' ? localityLabel(location.place) : localityById(location.id)?.label ?? '';
  const queryTooShort = query.trim().length > 0 && !localitiesRequest(query);
  const failed = offersData?.sources.filter(s => !s.ok).map(s => CHAIN_NAMES[s.chain]) ?? [];
  const lidlScope = offers.find(o => o.chain === 'lidl' && !o.reference)?.scope ?? null;

  return (
    <div className="space-y-5 md:relative md:left-1/2 md:w-[44rem] md:-translate-x-1/2" data-testid="shopping">
      <div>
        <h2 className="text-xl font-bold text-ink">Comprar mejor</h2>
        <p className="text-sm text-muted">Ofertas de la semana, dónde conviene comprar cada cosa y supermercados cerca de {placeLabel}.</p>
      </div>

      {/* A. Destacados de esta semana */}
      <section aria-labelledby="shop-week" className="space-y-2">
        <h3 id="shop-week" className="text-xs font-bold text-muted uppercase">Destacados de esta semana</h3>
        {offersLoading && !offersData ? (
          <p className="flex items-center gap-2 bg-white border border-line rounded-2xl p-4 text-sm text-muted" role="status">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Leyendo las ofertas de ALDI y Lidl…
          </p>
        ) : offersError || !offersData ? (
          <div className="flex gap-2 bg-white border border-line rounded-2xl p-4 text-sm text-ink" role="alert">
            <AlertCircle size={18} className="shrink-0 text-[#B83B46]" aria-hidden="true" />
            <div className="space-y-1">
              <p>Ahora no se pueden leer las ofertas de la semana. La guía de abajo sigue siendo válida.</p>
              <button onClick={() => setOffersKey(k => k + 1)} className="font-bold text-accent">Reintentar</button>
            </div>
          </div>
        ) : (
          <>
            {insights.length > 0 && (
              <ul className="bg-white border border-line rounded-2xl p-3 shadow-sm space-y-1 text-sm text-ink" aria-label="Conclusiones de la semana">
                {insights.map(t => <li key={t} className="flex gap-2"><Sparkles size={15} className="shrink-0 mt-0.5 text-accent" aria-hidden="true" />{t}</li>)}
              </ul>
            )}
            {highlights.length === 0 ? (
              <p className="bg-white border border-line rounded-2xl p-4 text-sm text-muted" role="status">
                Esta semana no hay rebajas claras (15 % o más) en compra cotidiana en ALDI ni en Lidl.
              </p>
            ) : (
              <ul className="grid gap-2 md:grid-cols-2">{highlights.map(o => <Fragment key={o.id}><WeekOfferCard o={o} /></Fragment>)}</ul>
            )}
            <p className="text-xs text-muted">
              Leídas automáticamente de las webs de ALDI (precios de la Península) y Lidl ({lidlScope ? `precios de ${lidlScope}` : 'precio por provincia'}).
              {failed.length > 0 ? ` Ahora no se ha podido leer ${failed.join(' ni ')}.` : ''}
              {' '}Mercadona no hace ofertas semanales. Las webs de EROSKI, Carrefour, DIA, Alcampo, BM y bonÀrea no permiten leer las suyas automáticamente: consulta su folleto si te interesa.
            </p>
          </>
        )}
      </section>

      {/* B. ¿Dónde conviene comprar qué? */}
      <section aria-labelledby="shop-guide" className="space-y-2">
        <h3 id="shop-guide" className="text-xs font-bold text-muted uppercase">¿Dónde conviene comprar qué?</h3>
        <p className="flex gap-2 bg-white border border-line rounded-2xl p-3 text-sm text-ink" role="note">
          <MapPin size={15} className="shrink-0 mt-0.5 text-accent" aria-hidden="true" />
          <span>{AREA_SUMMARY.text} <a href={AREA_SUMMARY.url} target="_blank" rel="noopener noreferrer" className="text-xs text-accent font-bold whitespace-nowrap">{AREA_SUMMARY.source}</a></span>
        </p>
        <div className="space-y-2">
          {CATEGORY_GUIDE.map(g => <Fragment key={g.id}><CategoryCard g={g} offers={offers} /></Fragment>)}
        </div>
        <details className="bg-white border border-line rounded-2xl p-3 text-sm shadow-sm">
          <summary className="font-bold text-ink cursor-pointer">Puntos fuertes y débiles de cada cadena</summary>
          <ul className="mt-2 divide-y divide-line">
            {STORE_ORDER.map(c => <Fragment key={c}><ChainProfileItem p={CHAIN_PROFILES[c]} /></Fragment>)}
          </ul>
        </details>
      </section>

      {/* C. Supermercados cercanos */}
      <section aria-labelledby="shop-near" className="space-y-2">
        <h3 id="shop-near" className="text-xs font-bold text-muted uppercase">Supermercados cercanos</h3>
        <div className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-3" aria-label="Zona de compra">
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
        </div>

        {loading && (
          <p className="flex items-center justify-center gap-2 text-sm text-muted" role="status">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Buscando supermercados…
          </p>
        )}
        {!loading && error && (
          <div className="flex gap-2 bg-white border border-line rounded-2xl p-4 text-sm text-ink" role="alert">
            <AlertCircle size={18} className="shrink-0 text-[#B83B46]" aria-hidden="true" />
            <div className="space-y-2">
              <p>{error}</p>
              <button onClick={() => setReloadKey(k => k + 1)} className="font-bold text-accent">Reintentar</button>
            </div>
          </div>
        )}
        {area && (
          <>
            <ul className="bg-white border border-line rounded-2xl shadow-sm divide-y divide-line">
              {STORE_ORDER.map(chain => <Fragment key={chain}><ChainRow chain={chain} stores={area.filter(s => s.chain === chain)} radiusKm={prefs.radiusKm} /></Fragment>)}
            </ul>
            <p className="text-xs text-muted">
              Fuente: © OpenStreetMap (Geoapify). Puede faltar alguna tienda.
              {data && data.others > 0 ? ` ${data.others} establecimientos de otras enseñas no se muestran.` : ''}
              {data?.truncated ? ' Hay demasiados resultados: la lista está incompleta; prueba un radio menor.' : ''}
            </p>
          </>
        )}
      </section>

      <footer className="flex gap-2 text-xs text-muted">
        <Info size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          <strong>Tendencia</strong>: guía basada en el <a href={OCU_2026.url} target="_blank" rel="noopener noreferrer" className="text-accent font-bold">{OCU_2026.label}</a> ({OCU_2026.detail}) y en cómo vende cada cadena; no es el precio de una tienda concreta.
          {' '}<strong>Oferta de la semana</strong>: precio publicado por la cadena, con sus fechas; desaparece al caducar. Confirma existencias en tu tienda.
          {' '}<strong>Referencia orientativa</strong>: precio de Lidl de otra provincia. El precio anterior lo indica la cadena; no es un ahorro garantizado.
        </p>
      </footer>
    </div>
  );
}

const KIND_BADGE = {
  semana: { text: 'Oferta de la semana', cls: 'bg-[#E3F2EC] text-[#156D52]' },
  referencia: { text: 'Referencia orientativa', cls: 'bg-[#FFF4DB] text-[#7A5200]' },
  tendencia: { text: 'Tendencia', cls: 'bg-[#EFEDE8] text-muted' },
} as const;

function KindBadge({ kind }: { kind: keyof typeof KIND_BADGE }) {
  const s = KIND_BADGE[kind];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${s.cls}`}>{s.text}</span>;
}

function WeekOfferCard({ o }: { o: WeeklyOffer }) {
  const chain = CHAIN_NAMES[o.chain];
  const conditions = [
    o.condition === 'lidl-plus' ? 'Con la app Lidl Plus (gratuita)' : null,
    o.multiUnit && o.promo ? `${o.promo}: precio medio por unidad comprando varias` : null,
    o.reference ? `Precio de ${o.scope}: no hay precio publicado para tu provincia` : null,
  ].filter(Boolean);
  return (
    <li className="bg-white rounded-2xl p-3 border border-line shadow-sm text-sm space-y-1">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <a href={o.url} target="_blank" rel="noopener noreferrer" aria-label={`${o.title}: ver en la web de ${chain} (se abre en otra pestaña)`}
            className="font-bold text-ink hover:text-accent">{o.title}</a>
          <p className="text-xs text-muted">{chain}{o.brand ? ` · ${o.brand}` : ''}{o.format ? ` · ${o.format}` : ''}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-lg font-bold text-ink whitespace-nowrap">{formatCents(o.priceCents)}</p>
          {o.discountPct !== null && <p className="text-xs font-bold text-[#156D52] whitespace-nowrap">−{o.discountPct} %</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <KindBadge kind={o.reference ? 'referencia' : 'semana'} />
        <span className="text-ink">Hasta el {formatDay(o.validUntil)}</span>
        {o.previousCents !== null && <span className="text-muted">Antes: {formatCents(o.previousCents)}</span>}
      </div>
      {conditions.length > 0 && <p className="text-xs text-muted">{conditions.join('. ')}.</p>}
    </li>
  );
}

function CategoryCard({ g, offers }: { g: CategoryGuide; offers: readonly WeeklyOffer[] }) {
  const week = categoryWeek(offers, g.id);
  const best = topInCategory(offers, g.id);
  return (
    <details className="bg-white border border-line rounded-2xl p-3 text-sm shadow-sm group">
      <summary className="cursor-pointer list-none">
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block font-bold text-ink">{g.label}</span>
            <span className="block text-xs text-ink">{g.answer}</span>
          </span>
          <ChevronDown size={16} className="shrink-0 mt-0.5 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
        </span>
        {week.length > 0 && (
          <span className="block mt-1 text-xs font-bold text-[#156D52]">
            Esta semana: {week.map(w => `${CHAIN_NAMES[w.chain]} ${w.count} ${w.count === 1 ? 'oferta' : 'ofertas'}`).join(' · ')}
          </span>
        )}
      </summary>
      <div className="mt-2 space-y-2">
        <ul className="space-y-1.5">
          {g.picks.map(p => (
            <li key={p.chain} className="text-xs">
              <span className="font-bold text-ink">{CHAIN_NAMES[p.chain]}</span> <span className="text-ink">{p.why}</span>
            </li>
          ))}
        </ul>
        {g.avoid && <p className="text-xs text-ink"><span className="font-bold">Menos interesante: </span>{g.avoid}</p>}
        <p className="flex items-center gap-2 text-xs text-muted"><KindBadge kind="tendencia" /> {g.tip}</p>
        {best.length > 0 && (
          <div className="border-t border-line pt-2">
            <p className="text-xs font-bold text-muted uppercase">Mejores ofertas de esta semana</p>
            <ul className="mt-1 space-y-1">
              {best.map(o => (
                <li key={o.id} className="flex items-baseline justify-between gap-2 text-xs">
                  <a href={o.url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-ink hover:text-accent"
                    aria-label={`${o.title} en ${CHAIN_NAMES[o.chain]} (se abre en otra pestaña)`}>
                    <span className="font-bold">{CHAIN_NAMES[o.chain]}</span> · {o.title}
                  </a>
                  <span className="shrink-0 whitespace-nowrap text-ink">
                    {formatCents(o.priceCents)}{o.discountPct !== null ? ` (−${o.discountPct} %)` : ''}{o.condition === 'lidl-plus' ? ' · Lidl Plus' : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

function ChainProfileItem({ p }: { p: ChainProfile }) {
  return (
    <li className="py-2 text-xs space-y-0.5">
      <p><span className="font-bold text-ink">{CHAIN_NAMES[p.chain]}</span> <span className="text-ink">· {p.summary}</span></p>
      {p.strengths.map(s => <p key={s} className="text-ink">+ {s}</p>)}
      {p.weaknesses.map(s => <p key={s} className="text-muted">− {s}</p>)}
      <p className="text-muted italic">{p.weeklyNote}</p>
    </li>
  );
}

const storePlace = (s: AreaStore) => `${s.city ?? 'Localidad sin indicar'}, ${formatKm(s.distanceKm)}`;

function ChainRow({ chain, stores, radiusKm }: { chain: StoreId; stores: AreaStore[]; radiusKm: number }) {
  const store = STORES[chain];
  const [nearest] = stores;
  const link = chainLink(chain, stores);
  return (
    <li className="p-3 text-sm">
      <div className="flex items-center gap-2">
        <a href={link.url} target="_blank" rel="noopener noreferrer"
          aria-label={`${store.name}: ${link.local ? 'página de su tienda de Tudela' : 'web oficial'} (se abre en otra pestaña)`}
          className="flex items-center gap-1.5 font-bold text-accent min-w-0">
          <span className="truncate">{store.name}</span> <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
        </a>
      </div>
      <p className="text-xs text-muted">{CHAIN_PROFILES[chain].summary}</p>
      {nearest ? (
        stores.length === 1 ? (
          <p className="text-xs text-ink">{storePlace(nearest)}</p>
        ) : (
          <details className="text-xs">
            <summary className="cursor-pointer text-ink">{stores.length} tiendas · la más cercana: {storePlace(nearest)}</summary>
            <ul className="mt-1 space-y-0.5 text-muted">
              {stores.map(s => <li key={s.id}>{storePlace(s)}{s.street ? ` · ${s.street}` : ''}</li>)}
            </ul>
          </details>
        )
      ) : (
        <p className="text-xs text-muted">Ninguna tienda encontrada a {radiusKm} km.</p>
      )}
    </li>
  );
}
