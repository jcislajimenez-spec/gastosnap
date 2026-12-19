import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { LocateFixed, MapPin, Navigation, Loader2, AlertCircle, Star, Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  FUELS, RADII_KM, compareStations, costCents, grossSavingCents, formatEuros, formatPrice, formatKm,
  formatLiters, formatSourceDate, googleMapsLink, appleMapsDirectionsUrl, placeLine, distinctName, habitualLabel, parseFuelResponse, parseLitersCenti, parsePrefs,
  priceValidity, PREFS_KEY, MAX_SEARCH_LENGTH,
  type FuelKey, type FuelLocation, type FuelResponse, type FuelPrefs, type MunicipalityHit, type RankedStation,
} from '../../lib/fuel';
import { getFuelClient } from '../../lib/fuel-client';
import { formatMegabytes, FRESH_MS, type FuelProgress } from '../../lib/fuel-source';

// R1 «Ahorrar»: dónde repostar más barato con los precios oficiales del Ministerio.
// El navegador descarga y valida directamente la fuente oficial (src/lib/fuel-source.ts, en un Web Worker).
// La ubicación y la búsqueda solo viven en memoria: no salen del dispositivo ni se guardan.

type Location = FuelLocation;

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

const ERROR_TEXT: Record<string, string> = {
  'source-unavailable': 'No se ha podido descargar la fuente oficial de precios del Ministerio (no responde o no hay conexión). Inténtalo de nuevo en unos minutos.',
  'source-invalid': 'La fuente oficial ha enviado datos que no se pueden comprobar. No se muestran precios.',
  'source-outdated': 'La fuente oficial no tiene ahora precios vigentes (publicados en las últimas 24 horas, o 48 horas en el histórico de emergencia). No se muestran precios ni recomendaciones.',
  'no-center': 'Ese municipio no tiene gasolineras con precio publicado para este combustible. Elige otro cercano o usa tu ubicación.',
  location: 'La ubicación no está dentro de España o no es válida.',
  clock: 'No se ha podido comprobar la hora con Isla Gastos, así que no se sabe si los precios siguen vigentes. Comprueba la conexión e inténtalo de nuevo.',
  generic: 'No se han podido obtener los precios. Inténtalo de nuevo.',
};

const GPS_TEXT: Record<number, string> = {
  1: 'Permiso de ubicación denegado. Puedes elegir la localidad a mano.',
  2: 'No se ha podido obtener tu ubicación. Puedes elegir la localidad a mano.',
  3: 'La ubicación ha tardado demasiado. Inténtalo de nuevo o elige la localidad a mano.',
};

function loadPrefs(): FuelPrefs {
  try { return parsePrefs(localStorage.getItem(PREFS_KEY)); } catch { return parsePrefs(null); }
}

// apiFetch ya no se usa (los precios no pasan por el servidor de Isla Gastos); se mantiene la firma que usa AHORRAR.
export default function FuelSavingsView(_props: { apiFetch: ApiFetch }) {
  const [prefs, setPrefs] = useState<FuelPrefs>(loadPrefs);
  const [litersInput, setLitersInput] = useState(prefs.liters);
  const [location, setLocation] = useState<Location | null>(null);
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<MunicipalityHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [data, setData] = useState<FuelResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [progress, setProgress] = useState<FuelProgress | null>(null);
  const requestSeq = useRef(0);
  // Comprobación periódica en segundo plano: no oculta los precios mostrados mientras consulta.
  const silentRef = useRef(false);
  const client = getFuelClient();
  useEffect(() => client.onProgress(setProgress), [client]);
  // Reloj para la vigencia de los precios: si la pantalla sigue abierta y caducan, se retira la recomendación.
  // Un único temporizador apunta al siguiente límite (ver más abajo); al volver a la app también se revisa,
  // porque con el móvil bloqueado los temporizadores pueden retrasarse.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    document.addEventListener('visibilitychange', tick);
    return () => document.removeEventListener('visibilitychange', tick);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* sin almacenamiento: solo esta sesión */ }
  }, [prefs]);

  // Los litros se validan tal como están escritos (sin recortes ni correcciones). Solo se guardan como preferencia
  // al salir del campo y si son válidos: nunca un valor intermedio de lo que se estaba tecleando.
  const litersCenti = parseLitersCenti(litersInput);
  const saveLiters = () => {
    if (litersCenti !== null && litersInput !== prefs.liters) setPrefs(p => ({ ...p, liters: litersInput }));
  };

  // Precios de la zona: se piden al cambiar ubicación, combustible o radio. Las respuestas antiguas se ignoran.
  useEffect(() => {
    if (!location) return;
    const seq = ++requestSeq.current;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) {
      setLoading(true);
      setError('');
      setProgress(null);
    }
    (async () => {
      const r = await client.stations(prefs.fuel, location, prefs.radiusKm);
      if (seq !== requestSeq.current) return;
      if (silent) {
        // En segundo plano solo se sustituyen los datos si llegan bien; un fallo no retira lo que se ve.
        const parsed = r.ok ? parseFuelResponse(r.value) : null;
        if (parsed) { setData(parsed); setNow(Date.now()); }
        return;
      }
      try {
        if (!r.ok) {
          setData(null);
          setError(ERROR_TEXT[r.code] ?? ERROR_TEXT.generic);
          return;
        }
        const parsed = parseFuelResponse(r.value);
        setData(parsed);
        setNow(Date.now());
        if (!parsed) setError(ERROR_TEXT['source-invalid']);
      } finally {
        setLoading(false);
      }
    })();
  }, [location, prefs.fuel, prefs.radiusKm, reloadKey]);

  // Con el histórico de emergencia en pantalla, se vuelve a consultar cada FRESH_MS (si la pantalla está visible):
  // en cuanto el Ministerio publique precios actuales, sustituyen al histórico sin intervención.
  const showingHistorical = !!data?.historical && !loading;
  useEffect(() => {
    if (!showingHistorical) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      silentRef.current = true;
      setReloadKey(k => k + 1);
    }, FRESH_MS);
    return () => clearInterval(t);
  }, [showingHistorical]);

  // Buscador de municipios (solo los que tienen gasolineras con precio publicado).
  useEffect(() => {
    if (!searchOpen) return;
    const q = query.trim();
    if (q.length < 2) { setHits(null); setSearchError(''); return; }
    if (q.length > MAX_SEARCH_LENGTH) { setHits(null); setSearchError(`Escribe como mucho ${MAX_SEARCH_LENGTH} caracteres.`); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      setSearching(true);
      const r = await client.municipios(prefs.fuel, q);
      if (cancelled) return;
      setSearching(false);
      if (!r.ok) {
        setHits(null);
        setSearchError(ERROR_TEXT[r.code] ?? ERROR_TEXT.generic);
        return;
      }
      const list = Array.isArray(r.value) ? r.value : null;
      const valid = (list ?? []).filter((m): m is MunicipalityHit => {
        const x = m as MunicipalityHit;
        return !!x && typeof x.id === 'string' && /^\d+$/.test(x.id) && typeof x.municipality === 'string'
          && typeof x.province === 'string' && typeof x.stations === 'number';
      });
      setSearchError(list ? '' : ERROR_TEXT['source-invalid']);
      setHits(valid);
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, searchOpen, prefs.fuel]);

  const useMyLocation = () => {
    setGpsError('');
    if (!('geolocation' in navigator)) { setGpsError(GPS_TEXT[2]); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        setLocating(false);
        setSearchOpen(false);
        setLocation({ kind: 'gps', lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      err => {
        setLocating(false);
        setGpsError(GPS_TEXT[err.code] ?? GPS_TEXT[2]);
      },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  };

  const chooseMunicipality = (m: MunicipalityHit) => {
    setLocation({ kind: 'municipio', id: m.id, municipality: m.municipality, province: m.province });
    setSearchOpen(false);
    setQuery('');
    setHits(null);
    setGpsError('');
  };

  // Comparación: la posición precisa (GPS) o el centro oficial del municipio.
  const origin = location?.kind === 'gps' ? location : data?.center ?? null;
  const comparison = useMemo(() => {
    if (!data || !origin || litersCenti === null) return null;
    return compareStations(data.stations, origin, data.radiusKm, litersCenti, prefs.habitual?.id ?? null);
  }, [data, origin?.lat, origin?.lon, litersCenti, prefs.habitual?.id]);

  const fuelLabel = FUELS[prefs.fuel].label;
  // Sin precios vigentes no hay recomendación ni ahorro: solo el aviso y «Actualizar».
  // Vigencia: precios publicados ≤ 24 h (≤ 48 h si son históricos) y, si es copia de emergencia, descargada ≤ 3 h.
  // Si no, no hay recomendación.
  // Hora fiable: la del dispositivo corregida con la del servidor de Isla Gastos.
  const offset = data?.clockOffsetMs ?? 0;
  const validity = data ? priceValidity(data, now + offset) : null;
  const freshness = validity?.state ?? null;
  const deadline = validity?.deadline ?? null;
  useEffect(() => {
    if (deadline === null || freshness !== 'ok') return;
    // Justo después del límite (los límites son inclusivos). Si salta antes de tiempo, `now` cambia y se vuelve a programar.
    const t = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, deadline - (Date.now() + offset) + 1), 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [deadline, freshness, now, offset]);
  const progressText = progress && progress.fuel === prefs.fuel && progress.loaded > 0
    ? progress.total
      ? `Descargando el listado oficial: ${Math.min(100, Math.floor((progress.loaded / progress.total) * 100))} % de ${formatMegabytes(progress.total)}`
      : `Descargando el listado oficial: ${formatMegabytes(progress.loaded)}`
    : null;
  const locationLabel = location?.kind === 'gps'
    ? 'Tu ubicación actual'
    : location ? `${location.municipality} (${location.province})` : null;

  const setHabitual = (s: RankedStation | null) => setPrefs(p => ({ ...p, habitual: s ? { id: s.id, name: habitualLabel(s) } : null }));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-ink">Ahorrar en combustible</h2>
        <p className="text-sm text-muted">Precios oficiales de las gasolineras cercanas.</p>
      </div>

      {/* 1. Ubicación y combustible */}
      <section className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-3" aria-labelledby="fuel-zone">
        <h3 id="fuel-zone" className="text-xs font-bold text-muted uppercase">Zona y combustible</h3>
        {locationLabel && (
          <p className="flex items-center gap-2 text-sm font-bold text-ink">
            <MapPin size={16} className="text-accent shrink-0" aria-hidden="true" />
            <span>{locationLabel}</span>
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={useMyLocation}
            disabled={locating}
            className="flex items-center justify-center gap-2 py-3 px-2 rounded-xl bg-accent text-white text-sm font-bold disabled:opacity-60"
          >
            {locating ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LocateFixed size={16} aria-hidden="true" />}
            {locating ? 'Localizando…' : 'Usar mi ubicación'}
          </button>
          <button
            onClick={() => { setSearchOpen(o => !o); setGpsError(''); }}
            aria-expanded={searchOpen}
            className={cn('flex items-center justify-center gap-2 py-3 px-2 rounded-xl text-sm font-bold border',
              searchOpen ? 'bg-accent-soft text-accent border-accent/30' : 'bg-paper text-ink border-line')}
          >
            <Search size={16} aria-hidden="true" />
            Elegir localidad
          </button>
        </div>
        {gpsError && <p role="alert" className="text-sm font-bold text-[#B83B46]">{gpsError}</p>}

        {searchOpen && (
          <div className="space-y-2">
            <label htmlFor="fuel-municipio" className="text-xs font-bold text-muted">Municipio</label>
            <input
              id="fuel-municipio"
              type="search"
              autoComplete="off"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Escribe al menos 2 letras"
              className="w-full p-3 bg-paper border border-line rounded-xl text-sm focus:outline-2 focus:outline-offset-2 focus:outline-accent"
            />
            <p className="text-xs text-muted">Solo aparecen municipios con gasolineras que publican precio de {fuelLabel}.</p>
            {searching && <p className="text-sm text-muted" role="status">{progressText ? `Buscando… ${progressText}` : 'Buscando…'}</p>}
            {searchError && <p role="alert" className="text-sm font-bold text-[#B83B46]">{searchError}</p>}
            {hits && !searching && hits.length === 0 && !searchError && (
              <p className="text-sm text-muted" role="status">Ningún municipio coincide con la búsqueda.</p>
            )}
            {hits && hits.length > 0 && (
              <ul className="divide-y divide-line border border-line rounded-xl overflow-hidden">
                {hits.map(m => (
                  <li key={m.id}>
                    <button onClick={() => chooseMunicipality(m)} className="w-full text-left px-3 py-2.5 hover:bg-accent-soft">
                      <span className="block text-sm font-bold text-ink">{m.municipality}</span>
                      <span className="block text-xs text-muted">{m.province} · {m.stations} {m.stations === 1 ? 'gasolinera' : 'gasolineras'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex bg-paper border border-line rounded-xl p-1" role="group" aria-label="Combustible">
          {(Object.keys(FUELS) as FuelKey[]).map(k => (
            <button
              key={k}
              onClick={() => setPrefs(p => ({ ...p, fuel: k }))}
              aria-pressed={prefs.fuel === k}
              className={cn('flex-1 py-2 rounded-lg text-sm font-bold', prefs.fuel === k ? 'bg-accent text-white' : 'text-muted')}
            >
              {FUELS[k].label}
            </button>
          ))}
        </div>
      </section>

      {/* 2. Litros y radio */}
      <section className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-3" aria-label="Litros y radio">
        <div className="flex items-end gap-3">
          <div className="w-28 shrink-0">
            <label htmlFor="fuel-litros" className="text-xs font-bold text-muted uppercase">Litros</label>
            <input
              id="fuel-litros"
              inputMode="decimal"
              value={litersInput}
              onChange={e => setLitersInput(e.target.value)}
              onBlur={saveLiters}
              aria-invalid={litersCenti === null}
              aria-describedby="fuel-litros-help"
              className={cn('mt-1 w-full p-3 bg-paper border rounded-xl text-lg font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent',
                litersCenti === null ? 'border-[#B83B46]' : 'border-line')}
            />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-muted uppercase" id="fuel-radio">Radio (km)</p>
            <div className="mt-1 grid grid-cols-4 gap-1" role="group" aria-labelledby="fuel-radio">
              {RADII_KM.map(r => (
                <button
                  key={r}
                  onClick={() => setPrefs(p => ({ ...p, radiusKm: r }))}
                  aria-pressed={prefs.radiusKm === r}
                  aria-label={`${r} km`}
                  className={cn('py-3 rounded-xl text-sm font-bold border', prefs.radiusKm === r ? 'bg-accent text-white border-accent' : 'bg-paper text-ink border-line')}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p id="fuel-litros-help" className={cn('text-xs', litersCenti === null ? 'font-bold text-[#B83B46]' : 'text-muted')}>
          {litersCenti === null ? 'Escribe entre 1 y 150 litros (por ejemplo 50 o 40,5).' : 'Radio medido en línea recta desde la zona elegida.'}
        </p>
      </section>

      {/* 3 y 4. Recomendación y alternativas */}
      {!location && (
        <p className="text-sm text-muted text-center px-4">Elige tu ubicación o una localidad para ver los precios.</p>
      )}
      {location && loading && (
        <p className="flex items-center justify-center gap-2 text-sm text-muted" role="status">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          <span>Consultando precios oficiales…{progressText && <span className="block text-xs">{progressText}</span>}</span>
        </p>
      )}
      {location && !loading && error && (
        <div role="alert" className="bg-white rounded-2xl p-4 border border-[#B83B46]/40 space-y-3">
          <p className="flex gap-2 text-sm font-bold text-[#B83B46]"><AlertCircle size={18} className="shrink-0" aria-hidden="true" />{error}</p>
          <button onClick={() => setReloadKey(k => k + 1)} className="text-sm font-bold text-accent underline underline-offset-2">Reintentar</button>
        </div>
      )}

      {location && !loading && !error && data && freshness !== 'ok' && (
        <div role="alert" className="bg-white rounded-2xl p-4 border border-[#B83B46]/40 space-y-3">
          <p className="flex gap-2 text-sm font-bold text-[#B83B46]">
            <AlertCircle size={18} className="shrink-0" aria-hidden="true" />
            {freshness === 'caducada'
              ? `Los precios consultados ya no están vigentes (${data.historical ? 'histórico' : 'publicados'} del ${formatSourceDate(data.sourceDate)}, hace más de ${data.historical ? 48 : 24} horas). Actualiza para ver precios actuales.`
              : freshness === 'emergencia-caducada'
                ? 'Estos precios se guardaron mientras la fuente oficial no respondía y han pasado más de 3 horas. Actualiza para consultarlos de nuevo.'
                : 'La fecha de publicación de los precios no es válida. No se muestran precios ni recomendaciones.'}
          </p>
          <button onClick={() => setReloadKey(k => k + 1)} className="text-sm font-bold text-accent underline underline-offset-2">Actualizar precios</button>
        </div>
      )}

      {location && !loading && !error && data && freshness === 'ok' && comparison && litersCenti !== null && (
        <>
          {data.historical && (
            <p role="status" className="text-sm font-bold text-amber-800 bg-amber-50 border border-amber-300 rounded-xl p-3" data-testid="fuel-historical">
              Precios oficiales históricos del {formatSourceDate(data.sourceDate)}. El servicio actual del Ministerio no está disponible. Los importes son orientativos y pueden haber cambiado.
            </p>
          )}
          {data.stale && (
            <p role="status" className="text-sm font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
              La fuente oficial no responde: se muestran los últimos precios descargados, publicados el {formatSourceDate(data.sourceDate)}.
            </p>
          )}

          <Recommendation comparison={comparison} litersCenti={litersCenti} radiusKm={data.radiusKm} fuelLabel={fuelLabel} historical={data.historical} />

          {comparison.habitualMissing && prefs.habitual && (
            <p className="text-sm text-muted bg-white border border-line rounded-xl p-3">
              Tu habitual ({prefs.habitual.name}) no está en esta zona o no publica precio de {fuelLabel}. Se compara con la más cercana.
            </p>
          )}

          {comparison.within.length > 0 && (
            <section aria-labelledby="fuel-alternatives" className="space-y-2">
              <h3 id="fuel-alternatives" className="text-xs font-bold text-muted uppercase px-1">
                {data.historical
                  ? `${comparison.cheapest.length === 1 ? 'Precio más bajo' : `Los ${comparison.cheapest.length} precios más bajos`} en ${data.radiusKm} km según el histórico`
                  : `${comparison.cheapest.length === 1 ? 'La más barata' : `Las ${comparison.cheapest.length} más baratas`} en ${data.radiusKm} km`}
              </h3>
              <ul className="space-y-2">
                {comparison.cheapest.map(s => (
                  <Fragment key={s.id}>
                    <StationCard
                      s={s} litersCenti={litersCenti} reference={comparison.reference!}
                      isReference={s.id === comparison.reference?.id} referenceKind={comparison.referenceKind}
                      isNearest={s.id === comparison.nearest?.id} isHabitual={s.id === prefs.habitual?.id}
                      onHabitual={setHabitual} historical={data.historical}
                    />
                  </Fragment>
                ))}
              </ul>
              {comparison.reference && !comparison.cheapest.some(s => s.id === comparison.reference!.id) && (
                <>
                  <h3 className="text-xs font-bold text-muted uppercase px-1 pt-2">Estación de referencia</h3>
                  <ul>
                    <StationCard
                      s={comparison.reference} litersCenti={litersCenti} reference={comparison.reference}
                      isReference referenceKind={comparison.referenceKind}
                      isNearest={comparison.reference.id === comparison.nearest?.id}
                      isHabitual={comparison.reference.id === prefs.habitual?.id} onHabitual={setHabitual} historical={data.historical}
                    />
                  </ul>
                </>
              )}
              {comparison.nearest && comparison.reference && comparison.nearest.id !== comparison.reference.id
                && !comparison.cheapest.some(s => s.id === comparison.nearest!.id) && (
                <>
                  <h3 className="text-xs font-bold text-muted uppercase px-1 pt-2">La más cercana</h3>
                  <ul>
                    <StationCard
                      s={comparison.nearest} litersCenti={litersCenti} reference={comparison.reference}
                      isReference={false} referenceKind={comparison.referenceKind} isNearest
                      isHabitual={false} onHabitual={setHabitual} historical={data.historical}
                    />
                  </ul>
                </>
              )}
            </section>
          )}

          {comparison.within.length > 0 && (
            <HabitualPicker
              within={comparison.within}
              habitual={prefs.habitual}
              onChange={id => setHabitual(id ? comparison.within.find(s => s.id === id) ?? null : null)}
            />
          )}

          {/* 5. Fuente */}
          <footer className="text-xs text-muted space-y-1 px-1">
            <p>
              Fuente: Ministerio para la Transición Ecológica (precios de carburantes en estaciones terrestres).
              {data.historical ? 'Precios históricos oficiales del' : 'Precios publicados el'} {formatSourceDate(data.sourceDate)} (hora peninsular).
            </p>
            <p>
              Distancias aproximadas en línea recta, no por carretera.{' '}
              {data.historical ? 'Las diferencias son orientativas: los precios actuales pueden ser otros.' : 'El ahorro es bruto: no descuenta el coste del desplazamiento.'}
            </p>
            {location.kind === 'municipio' && (
              <p>Las distancias se miden desde el punto medio de las gasolineras de {location.municipality}, no desde tu posición.</p>
            )}
            {data.truncated && <p>Hay muchas gasolineras en la zona: se han comparado las {data.stations.length} más cercanas.</p>}
          </footer>
        </>
      )}
    </div>
  );
}

function Recommendation({ comparison, litersCenti, radiusKm, fuelLabel, historical }: {
  comparison: ReturnType<typeof compareStations>; litersCenti: number; radiusKm: number; fuelLabel: string; historical: boolean;
}) {
  const r = comparison.recommendation;
  if (historical) return <HistoricalComparison comparison={comparison} litersCenti={litersCenti} radiusKm={radiusKm} fuelLabel={fuelLabel} />;
  const refName = comparison.referenceKind === 'habitual' ? 'tu habitual' : 'la más cercana';
  const box = 'rounded-2xl p-4 border';
  if (r.kind === 'none') {
    return (
      <div role="status" className={cn(box, 'bg-white border-line')}>
        <p className="text-sm font-bold text-ink">No hay gasolineras con precio publicado de {fuelLabel} a {radiusKm} km o menos.</p>
        <p className="text-sm text-muted mt-1">Prueba con un radio mayor o con otra localidad.</p>
      </div>
    );
  }
  if (r.kind === 'single') {
    return (
      <div role="status" className={cn(box, 'bg-white border-line')}>
        <p className="text-sm font-bold text-ink">Solo hay una gasolinera con precio de {fuelLabel} a {radiusKm} km o menos: {r.station.name}.</p>
        <p className="text-sm text-muted mt-1">No hay con qué compararla. Prueba con un radio mayor.</p>
      </div>
    );
  }
  if (r.kind === 'reference-cheapest') {
    return (
      <div role="status" className={cn(box, 'bg-white border-line')}>
        <p className="text-sm font-bold text-ink">
          {r.reference.name}, {refName}, ya tiene el precio más bajo a {radiusKm} km o menos ({formatPrice(r.reference.priceMilli)}).
        </p>
        <p className="text-sm text-muted mt-1">
          {r.tiedOthers > 0
            ? `${r.tiedOthers === 1 ? 'Otra gasolinera tiene' : `Otras ${r.tiedOthers} tienen`} el mismo precio. Cambiar de estación no supone ahorro.`
            : 'Cambiar de estación no supone ahorro.'}
        </p>
      </div>
    );
  }
  if (r.kind === 'negligible') {
    return (
      <div role="status" className={cn(box, 'bg-white border-line')}>
        <p className="text-sm font-bold text-ink">
          {distinctName(r.best, r.reference)} es algo más barata por litro ({formatPrice(r.best.priceMilli)} frente a {formatPrice(r.reference.priceMilli)}), pero para {formatLiters(litersCenti)} litros la diferencia no llega a un céntimo.
        </p>
        <p className="text-sm text-muted mt-1">Cambiar de estación no supone ahorro.</p>
      </div>
    );
  }
  return (
    <div role="status" className={cn(box, 'bg-accent-soft border-accent/30')}>
      <p className="text-xs font-bold text-accent uppercase">Recomendación</p>
      <p className="text-base font-bold text-ink mt-1">
        Para repostar {formatLiters(litersCenti)} litros, {distinctName(r.best, r.reference)} es más barata que {distinctName(r.reference, r.best)} ({refName}) y el ahorro bruto sería {formatEuros(r.savingsCents)}.
      </p>
      <p className="text-sm text-ink mt-2">
        {formatPrice(r.best.priceMilli)} frente a {formatPrice(r.reference.priceMilli)}.
      </p>
      {r.far ? (
        <p className="text-sm font-bold text-amber-800 mt-2">
          Está {formatKm(r.extraKm)} más lejos en línea recta que la de referencia. El desvío real y su coste no están calculados: comprueba si te compensa.
        </p>
      ) : (
        <p className="text-xs text-muted mt-2">No incluye el coste del desplazamiento.</p>
      )}
    </div>
  );
}

/**
 * Modo histórico: nunca «la más barata» ni «ahorro». Solo lo que decían los precios de esa fecha, en pasado y como
 * orientación, porque los precios actuales pueden ser otros.
 */
function HistoricalComparison({ comparison, litersCenti, radiusKm, fuelLabel }: {
  comparison: ReturnType<typeof compareStations>; litersCenti: number; radiusKm: number; fuelLabel: string;
}) {
  const r = comparison.recommendation;
  const refName = comparison.referenceKind === 'habitual' ? 'tu habitual' : 'la más cercana';
  let text: string;
  if (r.kind === 'none') text = `El histórico no tiene gasolineras con precio de ${fuelLabel} a ${radiusKm} km o menos. Prueba con un radio mayor o con otra localidad.`;
  else if (r.kind === 'single') text = `En el histórico solo hay una gasolinera con precio de ${fuelLabel} a ${radiusKm} km o menos: ${r.station.name}. No hay con qué compararla.`;
  else if (r.kind === 'reference-cheapest') text = `En el histórico, ${r.reference.name} (${refName}) tenía el precio más bajo a ${radiusKm} km o menos (${formatPrice(r.reference.priceMilli)}).`;
  else if (r.kind === 'negligible') text = `En el histórico, ${distinctName(r.best, r.reference)} tenía un precio algo menor (${formatPrice(r.best.priceMilli)} frente a ${formatPrice(r.reference.priceMilli)}); para ${formatLiters(litersCenti)} litros la diferencia no llegaba a un céntimo.`;
  else text = `En el histórico, ${distinctName(r.best, r.reference)} tenía un precio menor que ${distinctName(r.reference, r.best)} (${refName}): ${formatPrice(r.best.priceMilli)} frente a ${formatPrice(r.reference.priceMilli)}. Para ${formatLiters(litersCenti)} litros, la diferencia era de ${formatEuros(r.savingsCents)}.`;
  return (
    <div role="status" className="rounded-2xl p-4 border bg-white border-line" data-testid="fuel-historical-comparison">
      <p className="text-xs font-bold text-muted uppercase">Comparación histórica orientativa</p>
      <p className="text-sm font-bold text-ink mt-1">{text}</p>
      <p className="text-sm text-muted mt-1">No indica cuál es más barata ahora ni garantiza ningún ahorro: comprueba el precio en la gasolinera.</p>
    </div>
  );
}

// Datos del dispositivo para elegir el enlace de Google Maps (se leen una vez; no salen del navegador).
const DEVICE = typeof navigator === 'undefined'
  ? { userAgent: '' }
  : { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints };

function StationCard({ s, litersCenti, reference, isReference, referenceKind, isNearest, isHabitual, onHabitual, historical }: {
  s: RankedStation; litersCenti: number; reference: RankedStation; isReference: boolean;
  referenceKind: 'habitual' | 'cercana' | null; isNearest: boolean; isHabitual: boolean;
  onHabitual: (s: RankedStation | null) => void; historical: boolean;
}) {
  const saving = grossSavingCents(reference.priceMilli, s.priceMilli, litersCenti);
  const place = placeLine(s.address, s.locality);
  const google = googleMapsLink(s.lat, s.lon, DEVICE);
  return (
    <li className={cn('bg-white rounded-2xl p-4 border shadow-sm', isReference ? 'border-accent/40' : 'border-line')}>
      <div className="flex justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold text-ink break-words">{s.name}</p>
          {place && <p className="text-xs text-muted break-words">{place}</p>}
          <div className="flex flex-wrap gap-1 mt-1">
            {isReference && (
              <span className="text-[11px] font-bold text-accent bg-accent-soft rounded-md px-1.5 py-0.5">
                Referencia ({referenceKind === 'habitual' ? 'habitual' : 'más cercana'})
              </span>
            )}
            {isNearest && !(isReference && referenceKind === 'cercana') && (
              <span className="text-[11px] font-bold text-ink bg-paper border border-line rounded-md px-1.5 py-0.5">Más cercana</span>
            )}
          </div>
        </div>
        <div className="text-right shrink-0">
          <p className="font-bold text-ink">{formatPrice(s.priceMilli)}</p>
          <p className="text-xs text-muted">{formatKm(s.distanceKm)} en línea recta</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 mt-3 text-sm">
        <dt className="text-muted">{formatLiters(litersCenti)} l {historical ? 'costaban' : 'cuestan'}</dt>
        <dd className="text-right font-bold text-ink">{formatEuros(costCents(s.priceMilli, litersCenti))}</dd>
        {!isReference && (
          <>
            <dt className="text-muted">Frente a la referencia</dt>
            <dd className={cn('text-right font-bold', saving > 0 && !historical ? 'text-[#156D52]' : 'text-ink')}>
              {historical
                ? (saving > 0 ? `${formatEuros(saving)} menos` : saving < 0 ? `${formatEuros(-saving)} más` : 'Mismo coste')
                : (saving > 0 ? `Ahorro bruto ${formatEuros(saving)}` : saving < 0 ? `${formatEuros(-saving)} más` : 'Mismo coste')}
            </dd>
          </>
        )}
        {s.schedule && (
          <>
            <dt className="text-muted">Horario</dt>
            <dd className="text-right text-ink break-words">{s.schedule}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mt-3">
        <div className="flex items-center gap-3" role="group" aria-label={`Cómo llegar a ${s.name}`}>
          <a
            href={google.href}
            {...(google.newTab ? { target: '_blank' } : {})}
            rel="noopener noreferrer"
            aria-label={`Cómo llegar a ${s.name} con Google Maps (${google.newTab ? 'se abre en otra pestaña' : 'abre la aplicación'})`}
            className="flex items-center gap-1.5 text-sm font-bold text-accent whitespace-nowrap"
          >
            <Navigation size={15} aria-hidden="true" /> Google Maps
          </a>
          <a
            href={appleMapsDirectionsUrl(s.lat, s.lon)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Cómo llegar a ${s.name} con Mapas de iPhone (se abre en otra pestaña)`}
            className="flex items-center gap-1.5 text-sm font-bold text-accent whitespace-nowrap"
          >
            <Navigation size={15} aria-hidden="true" /> Mapas iPhone
          </a>
        </div>
        <button
          onClick={() => onHabitual(isHabitual ? null : s)}
          aria-pressed={isHabitual}
          className={cn('flex items-center gap-1.5 text-xs font-bold', isHabitual ? 'text-accent' : 'text-muted')}
        >
          <Star size={14} aria-hidden="true" fill={isHabitual ? 'currentColor' : 'none'} />
          {isHabitual ? 'Es tu habitual' : 'Fijar como habitual'}
        </button>
      </div>
    </li>
  );
}

/** Elegir como habitual cualquier gasolinera con precio dentro del radio, sin añadir tarjetas. */
function HabitualPicker({ within, habitual, onChange }: {
  within: RankedStation[]; habitual: { id: string; name: string } | null; onChange: (id: string) => void;
}) {
  const present = !!habitual && within.some(s => s.id === habitual.id);
  const options = [...within].sort((a, b) => a.name.localeCompare(b.name, 'es') || a.distanceKm - b.distanceKm);
  return (
    <section className="bg-white rounded-2xl p-4 border border-line shadow-sm space-y-2" aria-label="Gasolinera habitual">
      <label htmlFor="fuel-habitual" className="text-xs font-bold text-muted uppercase">Tu gasolinera habitual</label>
      <select
        id="fuel-habitual"
        value={present ? habitual!.id : ''}
        onChange={e => onChange(e.target.value)}
        className="w-full p-3 bg-paper border border-line rounded-xl text-sm focus:outline-2 focus:outline-offset-2 focus:outline-accent"
      >
        <option value="">{habitual && !present ? `${habitual.name} (no está en esta zona): usar la más cercana` : 'Ninguna: comparar con la más cercana'}</option>
        {options.map(s => (
          <option key={s.id} value={s.id}>
            {`${s.name} · ${placeLine(s.address, s.locality)} · ${formatPrice(s.priceMilli)} · ${formatKm(s.distanceKm)}`}
          </option>
        ))}
      </select>
      <p className="text-xs text-muted">Puedes elegir cualquiera de las {within.length} gasolineras de la zona.</p>
    </section>
  );
}
