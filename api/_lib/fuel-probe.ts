// DIAGNÓSTICO TEMPORAL (solo Preview, no pasar a producción): ¿llegan las funciones de Vercel a la fuente oficial?
// Solo lectura: no guarda nada ni envía datos de la familia; devuelve tiempos, códigos y tamaño de cada prueba.
import { connect } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireSession } from './session.js';
import { parseSource, historicalDay, sourceFreshness, MAX_HISTORICAL_AGE_MS } from './fuel-data.js';

const BASE = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes';

function tcp(host: string, ms: number): Promise<string> {
  const t = Date.now();
  return new Promise(resolve => {
    const s = connect({ host, port: 443, timeout: ms });
    s.once('connect', () => { s.destroy(); resolve(`ok ${Date.now() - t} ms`); });
    s.once('timeout', () => { s.destroy(); resolve(`timeout ${Date.now() - t} ms`); });
    s.once('error', e => resolve(`error ${(e as NodeJS.ErrnoException).code ?? e.message} ${Date.now() - t} ms`));
  });
}

async function get(url: string, ms: number, parse: boolean) {
  const t = Date.now();
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
    const text = await r.text();
    const out: Record<string, unknown> = { status: r.status, ms: Date.now() - t, bytes: text.length };
    if (parse && r.ok) {
      try {
        const d = parseSource(JSON.parse(text));
        out.fecha = d.sourceDate; out.estaciones = d.stations.length; out.descartadas = d.discarded;
        out.vigencia48h = sourceFreshness(d.sourceDate, Date.now(), MAX_HISTORICAL_AGE_MS);
      } catch (e) { out.validacion = (e as { reason?: string }).reason ?? String(e); }
    }
    return out;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause;
    return { error: (e as Error).name, code: c?.code, ms: Date.now() - t };
  }
}

export function probeHandler(region: string) {
  return async (req: VercelRequest, res: VercelResponse) => {
    if (!requireSession(req, res)) return;
    if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido' });
    const day = historicalDay(Date.now());
    const host = 'energia.serviciosmin.gob.es';
    const [dns, tcpMin, ip, actual, historico, geoportal] = await Promise.all([
      lookup(host, { all: true }).then(a => a.map(x => x.address)).catch(e => String(e.code ?? e)),
      tcp(host, 12_000),
      fetch('https://checkip.amazonaws.com', { signal: AbortSignal.timeout(5000) }).then(r => r.text()).then(t => t.trim()).catch(() => 'n/d'),
      get(`${BASE}/EstacionesTerrestres/FiltroProducto/4`, 20_000, true),
      get(`${BASE}/EstacionesTerrestresHist/FiltroProducto/${day}/4`, 25_000, true),
      get('https://geoportalgasolineras.es/resources/files/preciosEESS_es.xls', 15_000, false),
    ]);
    res.status(200).json({ region, vercelRegion: process.env.VERCEL_REGION ?? 'n/d', ipSalida: ip, hora: new Date().toISOString(), dns, tcp443: tcpMin, actual, historico: { dia: day, ...historico }, geoportalXls: geoportal });
  };
}
