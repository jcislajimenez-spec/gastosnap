import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireSession } from './_lib/session.js';
import { PROVINCES } from './_lib/stores-data.js';
import {
  parseAldiOffers, parseLidlItems, lidlOffersFor, activeOffers, ALDI_URL, LIDL_URL, DEFAULT_PROVINCE,
  type WeeklyOffer, type LidlItem, type OfferChain,
} from './_lib/offers-data.js';

// Compras R3: ofertas semanales de ALDI y Lidl, leídas de sus webs oficiales sin intervención manual.
//
// Exige sesión familiar (requireSession). No recibe ni envía datos personales: solo la provincia elegida (código
// público, p. ej. ES-NA) para escoger el precio provincial de Lidl. A ALDI y Lidl se les hace una petición GET
// anónima, sin cookies, identificada como esta aplicación.
//
// Caché en memoria por instancia: 3 h por cadena (las ofertas cambian como mucho a diario). Si una cadena falla,
// se sigue usando lo último leído durante 24 h como máximo. La caché nunca alarga la vigencia: cada oferta se
// filtra en cada respuesta por sus propias fechas, así que una oferta caducada no se devuelve aunque siga en memoria.
// Peticiones simultáneas a la misma cadena comparten una sola descarga.

export const SOURCE_TIMEOUT_MS = 8_000;
export const MAX_SOURCE_BYTES = 6 * 1024 * 1024; // la página de ALDI ocupa ~1,4 MB y la de Lidl ~1 MB
export const FRESH_MS = 3 * 60 * 60_000;
export const STALE_MAX_MS = 24 * 60 * 60_000;
const USER_AGENT = 'IslaGastos/1.0 (aplicacion domestica de gastos)';

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

interface Entry<T> { at: number; value: T }
const cache: { aldi?: Entry<WeeklyOffer[]>; lidl?: Entry<LidlItem[]> } = {};
const inflight = new Map<OfferChain, Promise<unknown>>();

export function _resetOffersCache() { delete cache.aldi; delete cache.lidl; inflight.clear(); }

async function download(url: string, fetcher: Fetcher): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), SOURCE_TIMEOUT_MS);
  try {
    const res = await fetcher(url, {
      method: 'GET', redirect: 'follow', signal: ctrl.signal, credentials: 'omit',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html', 'Accept-Language': 'es-ES' },
    });
    if (!res.ok) throw new Error(`http-${res.status}`);
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > MAX_SOURCE_BYTES) throw new Error('demasiado-grande');
    const text = await res.text();
    if (text.length > MAX_SOURCE_BYTES) throw new Error('demasiado-grande');
    return text;
  } catch (e) {
    throw new Error(ctrl.signal.aborted ? 'tiempo-agotado' : (e as Error)?.message || 'red');
  } finally {
    clearTimeout(t);
  }
}

export interface SourceStatus { chain: OfferChain; ok: boolean; fetchedAt: string | null; url: string }

async function load<T>(chain: OfferChain, url: string, parse: (html: string) => T, fetcher: Fetcher, now: number): Promise<{ value: T | null; status: SourceStatus }> {
  const hit = cache[chain] as Entry<T> | undefined;
  const status = (ok: boolean, at: number | null): SourceStatus => ({ chain, ok, fetchedAt: at === null ? null : new Date(at).toISOString(), url });
  if (hit && now - hit.at < FRESH_MS) return { value: hit.value, status: status(true, hit.at) };
  try {
    let p = inflight.get(chain) as Promise<T> | undefined;
    if (!p) {
      p = download(url, fetcher).then(parse);
      inflight.set(chain, p);
      p.finally(() => inflight.delete(chain)).catch(() => {});
    }
    const value = await p;
    (cache as Record<string, Entry<T>>)[chain] = { at: now, value };
    return { value, status: status(true, now) };
  } catch (e) {
    console.error(`offers ${chain}: ${(e as Error)?.message ?? 'error'}`);
    if (hit && now - hit.at < STALE_MAX_MS) return { value: hit.value, status: status(true, hit.at) };
    return { value: null, status: status(false, null) };
  }
}

export interface OffersResult { province: string; provinceName: string; sources: SourceStatus[]; offers: WeeklyOffer[] }

export async function getOffers(province: string, fetcher: Fetcher, now = Date.now()): Promise<OffersResult> {
  const [aldi, lidl] = await Promise.all([
    load('aldi', ALDI_URL, parseAldiOffers, fetcher, now),
    load('lidl', LIDL_URL, parseLidlItems, fetcher, now),
  ]);
  // ALDI publica precios de la Península: en Baleares, Canarias, Ceuta y Melilla no se muestran.
  const region = PROVINCES[province]?.region;
  const peninsular = region !== undefined && !['ES-IB', 'ES-CN', 'ES-CE', 'ES-ML'].includes(region);
  const all = [...(peninsular ? aldi.value ?? [] : []), ...(lidl.value ? lidlOffersFor(lidl.value, province) : [])];
  return { province, provinceName: PROVINCES[province]?.name ?? '', sources: [aldi.status, lidl.status], offers: activeOffers(all, now) };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireSession(req, res)) return;
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido', code: 'method' });
  const raw = typeof req.query.province === 'string' ? req.query.province : DEFAULT_PROVINCE;
  if (!Object.prototype.hasOwnProperty.call(PROVINCES, raw)) return res.status(400).json({ error: 'Provincia no válida', code: 'params' });
  const result = await getOffers(raw, (u, i) => fetch(u, i));
  return res.status(200).json({ ...result, generatedAt: new Date().toISOString() });
}
