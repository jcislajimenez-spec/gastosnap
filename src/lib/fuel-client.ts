// Acceso de la pantalla de Combustible a los precios oficiales. Por defecto todo ocurre en un Web Worker
// (src/lib/fuel-worker.ts) para que la descarga y validación de ~4,4 MB no bloqueen la interfaz. Si el navegador
// no puede crear el Worker, se usa el mismo código en el hilo principal.

import { createBrowserFuelSource, errorCode, type FuelErrorCode, type FuelProgress, type FuelSource } from './fuel-source';
import type { FuelKey } from '../../api/_lib/fuel-data';
import type { FuelLocation, FuelResponse, MunicipalityHit } from './fuel';

export type WorkerRequest =
  | { id: number; op: 'stations'; fuel: FuelKey; location: FuelLocation; radiusKm: number }
  | { id: number; op: 'municipios'; fuel: FuelKey; q: string };

export type WorkerMessage =
  | { type: 'result'; id: number; ok: true; value: unknown; code?: undefined }
  | { type: 'result'; id: number; ok: false; code: FuelErrorCode; value?: undefined }
  | { type: 'progress'; progress: FuelProgress };

// Los dos campos existen en ambas variantes: el proyecto no usa strictNullChecks y así se distinguen sin ambigüedad.
export type FuelResult<T> = { ok: true; value: T; code?: undefined } | { ok: false; code: FuelErrorCode; value?: undefined };

type Pending = (r: FuelResult<unknown>) => void;
type RequestBody = WorkerRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

export interface FuelClient {
  stations(fuel: FuelKey, location: FuelLocation, radiusKm: number): Promise<FuelResult<FuelResponse>>;
  municipios(fuel: FuelKey, q: string): Promise<FuelResult<MunicipalityHit[]>>;
  /** Progreso de las descargas (bytes recibidos y total si la fuente lo declara). Devuelve la baja. */
  onProgress(cb: (p: FuelProgress) => void): () => void;
}

function createClient(): FuelClient {
  const listeners = new Set<(p: FuelProgress) => void>();
  const emit = (p: FuelProgress) => listeners.forEach(cb => cb(p));
  let local: FuelSource | null = null;
  const inThread = () => (local ??= createBrowserFuelSource(emit));

  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./fuel-worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  const pending = new Map<number, Pending>();
  let seq = 0;
  if (worker) {
    worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
      const m = ev.data;
      if (m.type === 'progress') { emit(m.progress); return; }
      const done = pending.get(m.id);
      pending.delete(m.id);
      done?.(m.ok ? { ok: true, value: m.value } : { ok: false, code: m.code });
    };
    // Si el Worker falla (p. ej. no se puede cargar), las consultas pendientes fallan y las siguientes van al hilo principal.
    worker.onerror = () => {
      worker?.terminate();
      worker = null;
      pending.forEach(done => done({ ok: false, code: 'source-unavailable' }));
      pending.clear();
    };
  }

  const run = async <T>(req: RequestBody): Promise<FuelResult<T>> => {
    if (worker) {
      const id = ++seq;
      return new Promise(resolve => {
        pending.set(id, resolve as Pending);
        worker!.postMessage({ ...req, id } as WorkerRequest);
      });
    }
    try {
      const src = inThread();
      const value = req.op === 'stations'
        ? await src.stations(req.fuel, req.location, req.radiusKm)
        : await src.municipios(req.fuel, req.q);
      return { ok: true, value: value as T };
    } catch (e) {
      return { ok: false, code: errorCode(e) };
    }
  };

  return {
    stations: (fuel, location, radiusKm) => run<FuelResponse>({ op: 'stations', fuel, location, radiusKm }),
    municipios: (fuel, q) => run<MunicipalityHit[]>({ op: 'municipios', fuel, q }),
    onProgress(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
}

let client: FuelClient | null = null;

/** Un único cliente por pestaña: comparte cachés y descargas entre consultas. */
export const getFuelClient = () => (client ??= createClient());
