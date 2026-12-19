// R1 «Ahorrar» — lectura de los precios oficiales de carburantes DESDE EL NAVEGADOR.
//
// Por qué en el navegador (incidencia del 17-19/12/2026): desde los servidores de Vercel no se llega a abrir la
// conexión con la fuente del Ministerio (tiempo agotado y error de red). La fuente permite CORS
// (Access-Control-Allow-Origin: *) y un navegador real la descarga sin problema, así que Vercel ya no interviene.
//
// Funciones puras con dependencias inyectables (red, reloj, almacenamiento): se prueban en Node con datos
// ficticios y en el navegador se ejecutan dentro de un Web Worker (src/lib/fuel-worker.ts) para no bloquear la
// pantalla mientras se leen y validan ~4,4 MB.
//
// Peticiones al Ministerio: GET simple (sin cabeceras propias, que obligarían a una petición previa OPTIONS que la
// fuente rechaza con 405), sin credenciales ni cookies, sin «Referer» y sin seguir redirecciones. La URL solo lleva
// el producto y, en el histórico, el día. La ubicación y la búsqueda nunca salen del dispositivo.
//
// Prioridad de datos:
//  1. Listado actual (vigencia 24 h desde su fecha de publicación). Se vuelve a consultar cada FRESH_MS.
//  2. Si el actual no está disponible (vacío, sin respuesta, error de red o HTTP): copia actual de emergencia
//     descargada hace ≤ 3 h y aún vigente, o
//  3. el histórico oficial del día anterior, que debe estar fechado ese día y vale como mucho 48 h desde su fecha.
//  Datos no válidos o caducados en el listado actual NO activan el histórico.
//
// Hora: la vigencia se calcula con la hora del servidor de Isla Gastos (cabecera Date de una petición a la propia
// aplicación), no con el reloj del móvil. Si no se puede obtener, no se dan los precios por válidos.
//
// Caché: como mucho un listado actual y un histórico por producto en memoria, y un histórico por producto guardado
// en el dispositivo (Cache Storage) para no repetir la descarga del mismo día. Todo se revalida con su fecha de
// publicación en cada uso: ninguna caché ni nueva descarga amplía la vigencia.

import {
  FUELS, parseSource, InvalidSource, sourceFreshness, maxAgeMs, historicalDay, stationsNear, municipalityCenter,
  searchMunicipalities, validCoords, isRadius, isFuelKey, EMERGENCY_MAX_MS,
  type Dataset, type FuelKey,
} from '../../api/_lib/fuel-data';
import type { FuelLocation, FuelResponse, MunicipalityHit } from './fuel';

export const SOURCE_BASE = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes';

export const liveUrl = (fuel: FuelKey) => `${SOURCE_BASE}/EstacionesTerrestres/FiltroProducto/${FUELS[fuel].id}`;
export const historicalUrl = (fuel: FuelKey, day: string) => `${SOURCE_BASE}/EstacionesTerrestresHist/FiltroProducto/${day}/${FUELS[fuel].id}`;

/** Opciones de TODAS las peticiones al Ministerio: petición simple, anónima y sin datos de la aplicación. */
export const SOURCE_REQUEST_INIT: Readonly<RequestInit> = Object.freeze({
  method: 'GET',
  mode: 'cors',
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  cache: 'no-store',
  redirect: 'error',
});

// Tiempos. No hay límite total de descarga: con poca cobertura 4,4 MB pueden tardar más de un minuto y eso es
// aceptable mientras sigan llegando datos (la pantalla muestra el progreso). Se corta si la fuente no responde
// o si deja de enviar datos.
/** Sin cabeceras de respuesta en este plazo: la fuente no responde. Medido: 0,05-0,7 s; 2 s con 3G lenta. */
export const HEADERS_TIMEOUT_MS = 15_000;
/** Descarga parada (ningún byte) durante este plazo: se abandona. */
export const STALL_TIMEOUT_MS = 30_000;
/** El listado nacional real ocupa ~4,4 MB: el límite deja margen sin admitir respuestas desmesuradas. */
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
/** La fuente actualiza cada media hora: el listado actual se reutiliza 10 min y luego se vuelve a consultar. */
export const FRESH_MS = 10 * 60_000;
/** La hora del servidor se vuelve a comprobar cada 10 min. */
export const CLOCK_TTL_MS = 10 * 60_000;
/** Una comprobación de hora más lenta que esto no se considera fiable. */
export const MAX_CLOCK_RTT_MS = 20_000;

export type FuelErrorCode = 'source-unavailable' | 'source-invalid' | 'source-outdated' | 'no-center' | 'location' | 'clock' | 'params';

export class FuelSourceError extends Error {
  constructor(public code: FuelErrorCode, public detail = '') { super(code); this.name = 'FuelSourceError'; }
}
export class SourceUnavailable extends Error {
  constructor(public reason: string) { super('Fuente no disponible'); this.name = 'SourceUnavailable'; }
}
export class SourceOutdated extends Error {
  constructor(public reason: string) { super('Precios no vigentes'); this.name = 'SourceOutdated'; }
}

/** Código de error para la pantalla (nunca incluye datos de la ubicación ni de la búsqueda). */
export function errorCode(e: unknown): FuelErrorCode {
  if (e instanceof FuelSourceError) return e.code;
  if (e instanceof SourceOutdated) return 'source-outdated';
  if (e instanceof InvalidSource) return 'source-invalid';
  return 'source-unavailable';
}

export interface HistStore {
  get(fuel: FuelKey): Promise<{ day: string; text: string } | null>;
  put(fuel: FuelKey, day: string, text: string): Promise<void>;
  delete(fuel: FuelKey): Promise<void>;
}

export interface FuelProgress { fuel: FuelKey; historical: boolean; loaded: number; total: number | null }

export interface FuelSourceDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Reloj del dispositivo (solo para medir intervalos y aplicar el desfase con el servidor). */
  deviceNow: () => number;
  /** Hora del servidor de Isla Gastos: valor de la cabecera Date y duración de la petición. null si no se pudo. */
  serverDate: () => Promise<{ dateMs: number; rttMs: number } | null>;
  store?: HistStore | null;
  onProgress?: (p: FuelProgress) => void;
  /** Solo para pruebas: plazos más cortos. */
  timeouts?: { headersMs?: number; stallMs?: number };
}

interface Entry { data: Dataset; fetchedAt: number; historical: boolean; day?: string }

/** "18-12-2026" (día pedido) → "18/12/2026" (como empieza la fecha publicada). */
const dayAsSourceDate = (day: string) => day.replace(/-/g, '/');

export class FuelSource {
  private live = new Map<FuelKey, Entry>();
  private hist = new Map<FuelKey, Entry>();
  private liveFailedAt = new Map<FuelKey, number>();
  private inFlight = new Map<string, Promise<{ entry: Entry; text: string }>>();
  private offset: { ms: number; at: number } | null = null;
  private clockCheck: Promise<void> | null = null;

  constructor(private deps: FuelSourceDeps) {}

  /** Desfase entre el reloj del dispositivo y el del servidor (ms que hay que sumar al del dispositivo). */
  get clockOffsetMs() { return this.offset?.ms ?? 0; }

  /** Hora fiable (la del servidor). Sin comprobación previa válida → FuelSourceError('clock'). */
  async trustedNow(): Promise<number> {
    const dev = this.deps.deviceNow();
    const due = !this.offset || dev - this.offset.at > CLOCK_TTL_MS || dev < this.offset.at;
    if (due) {
      if (!this.clockCheck) this.clockCheck = this.refreshClock().finally(() => { this.clockCheck = null; });
      await this.clockCheck;
    }
    if (!this.offset) throw new FuelSourceError('clock');
    return this.deps.deviceNow() + this.offset.ms;
  }

  private async refreshClock() {
    let r: { dateMs: number; rttMs: number } | null = null;
    try { r = await this.deps.serverDate(); } catch { r = null; }
    // La cabecera Date tiene resolución de segundos: se toma el centro del segundo y de la ida y vuelta.
    if (r && Number.isFinite(r.dateMs) && Number.isFinite(r.rttMs) && r.rttMs >= 0 && r.rttMs <= MAX_CLOCK_RTT_MS) {
      const at = this.deps.deviceNow();
      this.offset = { ms: Math.round(r.dateMs + 500 - at), at };
    }
    // Si falla y había una comprobación anterior, se mantiene (el reloj del dispositivo sigue midiendo intervalos);
    // si no había ninguna, trustedNow() lo rechaza.
  }

  private usable(e: Entry, now: number) {
    return sourceFreshness(e.data.sourceDate, now, maxAgeMs(e.historical)) === 'ok';
  }

  /** Valida un texto de la fuente con las mismas reglas para el listado actual, el histórico y la copia guardada. */
  private validate(text: string, historical: boolean, now: number, day?: string): Dataset {
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new InvalidSource('json'); }
    let data: Dataset;
    try { data = parseSource(body); } catch (e) {
      // Listado vacío: la fuente no está publicando precios (no son datos incorrectos).
      if (e instanceof InvalidSource && e.reason === 'lista-vacia') throw new SourceUnavailable(historical ? 'historico-vacio' : 'lista-vacia');
      throw e;
    }
    // El histórico debe ser del día pedido: la fuente lo fecha a las 0:00 de ese día.
    if (historical && day && !data.sourceDate.startsWith(`${dayAsSourceDate(day)} `)) throw new InvalidSource('historico-otro-dia');
    const fresh = sourceFreshness(data.sourceDate, now, maxAgeMs(historical));
    if (fresh !== 'ok') throw new SourceOutdated(historical ? `historico-${fresh}` : fresh);
    return data;
  }

  /** Descarga un listado: espera de cabeceras limitada, sin límite total mientras lleguen datos, tamaño limitado. */
  private async download(url: string, fuel: FuelKey, historical: boolean): Promise<string> {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let why = 'timeout-respuesta';
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    // Al vencer el plazo se cancela la petición y también la lectura en curso (que así termina siempre).
    const arm = (ms: number, reason: string) => {
      clearTimeout(timer);
      why = reason;
      timer = setTimeout(() => { ctrl.abort(); reader?.cancel().catch(() => {}); }, ms);
    };
    const headersMs = this.deps.timeouts?.headersMs ?? HEADERS_TIMEOUT_MS;
    const stallMs = this.deps.timeouts?.stallMs ?? STALL_TIMEOUT_MS;
    arm(headersMs, 'timeout-respuesta');
    try {
      let res: Response;
      try {
        res = await this.deps.fetch(url, { ...SOURCE_REQUEST_INIT, signal: ctrl.signal });
      } catch {
        throw new SourceUnavailable(ctrl.signal.aborted ? why : 'red');
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new SourceUnavailable(`http-${res.status}`);
      }
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_SOURCE_BYTES) {
        await res.body?.cancel().catch(() => {});
        throw new InvalidSource('demasiado-grande');
      }
      const total = declared > 0 ? declared : null;
      if (!res.body) return '';
      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const parts: string[] = [];
      let loaded = 0;
      arm(stallMs, 'descarga-parada');
      try {
        for (;;) {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try { chunk = await reader.read(); } catch { throw new SourceUnavailable(ctrl.signal.aborted ? why : 'lectura'); }
          if (ctrl.signal.aborted) throw new SourceUnavailable(why);
          if (chunk.done) break;
          loaded += chunk.value.byteLength;
          if (loaded > MAX_SOURCE_BYTES) {
            await reader.cancel().catch(() => {});
            throw new InvalidSource('demasiado-grande');
          }
          arm(stallMs, 'descarga-parada');
          parts.push(decoder.decode(chunk.value, { stream: true }));
          this.deps.onProgress?.({ fuel, historical, loaded, total });
        }
      } finally {
        reader.releaseLock();
        reader = null;
      }
      parts.push(decoder.decode());
      return parts.join('');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Descarga compartida: una sola a la vez por URL, aunque la pidan varias consultas. */
  private shared(url: string, fuel: FuelKey, historical: boolean, day?: string): Promise<{ entry: Entry; text: string }> {
    let p = this.inFlight.get(url);
    if (!p) {
      p = (async () => {
        const text = await this.download(url, fuel, historical);
        const now = await this.trustedNow();
        const data = this.validate(text, historical, now, day);
        return { entry: { data, fetchedAt: now, historical, day }, text };
      })().finally(() => this.inFlight.delete(url));
      this.inFlight.set(url, p);
    }
    return p;
  }

  /** Histórico guardado en el dispositivo, revalidado entero (estructura, día y vigencia). */
  private async stored(fuel: FuelKey, now: number, day: string): Promise<Entry | null> {
    const store = this.deps.store;
    if (!store) return null;
    let saved: { day: string; text: string } | null = null;
    try { saved = await store.get(fuel); } catch { return null; }
    if (!saved) return null;
    if (saved.day !== day) {
      // De otro día: ya no puede servir (supera las 48 h o no es el que corresponde). Se libera el espacio.
      await store.delete(fuel).catch(() => {});
      return null;
    }
    try {
      const data = this.validate(saved.text, true, now, saved.day);
      return { data, fetchedAt: now, historical: true, day: saved.day };
    } catch {
      await store.delete(fuel).catch(() => {});
      return null;
    }
  }

  /** Histórico vigente del día anterior: memoria → guardado en el dispositivo → descarga. */
  private async getHistorical(fuel: FuelKey, now: number): Promise<Entry> {
    const day = historicalDay(now);
    const held = this.hist.get(fuel);
    if (held && !this.usable(held, now)) this.hist.delete(fuel);
    if (held && held.day === day && this.usable(held, now)) return held;
    const saved = await this.stored(fuel, now, day);
    if (saved) { this.hist.set(fuel, saved); return saved; }
    // No hay alternativa si esta descarga falla: el histórico de un día anterior ya tiene más de 48 h
    // (el del día D caduca a las 0:00 del día D+2, justo cuando pasa a pedirse el del día D+1).
    const { entry, text } = await this.shared(historicalUrl(fuel, day), fuel, true, day);
    this.hist.set(fuel, entry);
    await this.deps.store?.put(fuel, day, text).catch(() => {});
    return entry;
  }

  /** Listado vigente para un producto, con la prioridad descrita arriba. */
  async dataset(fuel: FuelKey): Promise<{ entry: Entry; stale: boolean }> {
    const now = await this.trustedNow();
    const cached = this.live.get(fuel);
    const cachedUsable = !!cached && this.usable(cached, now);
    if (cached && !cachedUsable) this.live.delete(fuel);
    if (cached && cachedUsable && now - cached.fetchedAt < FRESH_MS) return { entry: cached, stale: false };
    // El actual falló hace poco: se sirve el histórico vigente sin volver a esperarlo; pasado FRESH_MS se reintenta.
    const failedAt = this.liveFailedAt.get(fuel);
    const held = this.hist.get(fuel);
    if (failedAt !== undefined && now - failedAt < FRESH_MS && now >= failedAt && held && this.usable(held, now)) {
      return { entry: held, stale: false };
    }
    try {
      const { entry } = await this.shared(liveUrl(fuel), fuel, false);
      this.live.set(fuel, entry);
      this.liveFailedAt.delete(fuel);
      return { entry, stale: false };
    } catch (e) {
      const later = await this.trustedNow();
      if (e instanceof SourceUnavailable) this.liveFailedAt.set(fuel, later);
      if (cached && later - cached.fetchedAt <= EMERGENCY_MAX_MS && this.usable(cached, later)) return { entry: cached, stale: true };
      if (!(e instanceof SourceUnavailable)) throw e;
      return { entry: await this.getHistorical(fuel, later), stale: false };
    }
  }

  /** Estaciones de la zona (GPS o municipio) en el formato que valida y muestra la pantalla. */
  async stations(fuel: FuelKey, location: FuelLocation, radiusKm: number): Promise<FuelResponse> {
    if (!isFuelKey(fuel) || !isRadius(radiusKm)) throw new FuelSourceError('params');
    if (location.kind === 'gps') {
      if (!Number.isFinite(location.lat) || !Number.isFinite(location.lon) || !validCoords(location.lat, location.lon)) {
        throw new FuelSourceError('location');
      }
    } else if (!/^\d{1,6}$/.test(location.id)) {
      throw new FuelSourceError('params');
    }
    const { entry, stale } = await this.dataset(fuel);
    let center: FuelResponse['center'];
    if (location.kind === 'gps') {
      center = { lat: location.lat, lon: location.lon };
    } else {
      const c = municipalityCenter(entry.data.stations, location.id);
      if (!c) throw new FuelSourceError('no-center');
      center = { lat: c.lat, lon: c.lon, municipality: c.municipality, province: c.province };
    }
    const near = stationsNear(entry.data.stations, center.lat, center.lon, radiusKm, 0);
    return {
      sourceDate: entry.data.sourceDate,
      fetchedAt: new Date(entry.fetchedAt).toISOString(),
      stale,
      historical: entry.historical,
      clockOffsetMs: this.clockOffsetMs,
      fuel,
      radiusKm,
      center,
      truncated: near.truncated,
      stations: near.stations.map(s => ({
        id: s.id, name: s.name, address: s.address, locality: s.locality, municipality: s.municipality,
        province: s.province, schedule: s.schedule, lat: s.lat, lon: s.lon, priceMilli: s.priceMilli,
      })),
    };
  }

  /** Búsqueda nacional de municipios con gasolineras que publican precio de ese producto. */
  async municipios(fuel: FuelKey, q: string): Promise<MunicipalityHit[]> {
    const query = typeof q === 'string' ? q.trim() : '';
    if (!isFuelKey(fuel) || query.length < 2 || query.length > 60) throw new FuelSourceError('params');
    const { entry } = await this.dataset(fuel);
    return searchMunicipalities(entry.data.stations, query);
  }
}

// ---------- dependencias reales del navegador ----------

/** Hora del servidor de la propia aplicación (cabecera Date, legible por ser del mismo origen). */
export async function appServerDate(origin: string, fetchFn: typeof fetch = fetch, nowFn: () => number = Date.now) {
  const t0 = nowFn();
  const res = await fetchFn(new URL('/', origin).toString(), { method: 'HEAD', cache: 'no-store', credentials: 'same-origin', redirect: 'manual' });
  const rttMs = nowFn() - t0;
  const date = res.headers.get('date');
  const dateMs = date ? Date.parse(date) : NaN;
  return Number.isFinite(dateMs) ? { dateMs, rttMs } : null;
}

const STORE_NAME = 'isla-carburantes-v1';
const storeKey = (origin: string, fuel: FuelKey) => new URL(`/__isla-carburantes/historico/${fuel}`, origin).toString();

/** Histórico guardado en Cache Storage: uno por producto (cada guardado sustituye al anterior). */
export function cacheStorageHistStore(origin: string): HistStore | null {
  const cs = (globalThis as { caches?: CacheStorage }).caches;
  if (!cs) return null;
  return {
    async get(fuel) {
      const cache = await cs.open(STORE_NAME);
      const res = await cache.match(storeKey(origin, fuel));
      if (!res) return null;
      const day = res.headers.get('x-isla-dia') ?? '';
      return /^\d{2}-\d{2}-\d{4}$/.test(day) ? { day, text: await res.text() } : null;
    },
    async put(fuel, day, text) {
      const cache = await cs.open(STORE_NAME);
      await cache.put(storeKey(origin, fuel), new Response(text, { headers: { 'content-type': 'application/json', 'x-isla-dia': day } }));
    },
    async delete(fuel) {
      const cache = await cs.open(STORE_NAME);
      await cache.delete(storeKey(origin, fuel));
    },
  };
}

export function createBrowserFuelSource(onProgress?: (p: FuelProgress) => void): FuelSource {
  const origin = (globalThis as { location?: { origin: string } }).location?.origin ?? '';
  return new FuelSource({
    fetch: (url, init) => fetch(url, init),
    deviceNow: () => Date.now(),
    serverDate: () => appServerDate(origin),
    store: origin ? cacheStorageHistStore(origin) : null,
    onProgress,
  });
}

/** Solo para textos: "4,4 MB". */
export const formatMegabytes = (bytes: number) => `${(Math.round(bytes / 104_857.6) / 10).toFixed(1).replace('.', ',')} MB`;
