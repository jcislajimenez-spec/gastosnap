// Web Worker de Combustible: descarga, valida y filtra los listados oficiales fuera del hilo de la pantalla.
// Mensajes: { id, op: 'stations' | 'municipios', ... } → { type: 'result', id, ok, value | code } y { type: 'progress', ... }.

import { createBrowserFuelSource, errorCode } from './fuel-source';
import type { WorkerRequest, WorkerMessage } from './fuel-client';

const post = (m: WorkerMessage) => (self as unknown as { postMessage(m: WorkerMessage): void }).postMessage(m);

const source = createBrowserFuelSource(p => post({ type: 'progress', progress: p }));

self.addEventListener('message', async (ev: MessageEvent<WorkerRequest>) => {
  const r = ev.data;
  try {
    const value = r.op === 'stations'
      ? await source.stations(r.fuel, r.location, r.radiusKm)
      : await source.municipios(r.fuel, r.q);
    post({ type: 'result', id: r.id, ok: true, value });
  } catch (e) {
    post({ type: 'result', id: r.id, ok: false, code: errorCode(e) });
  }
});
