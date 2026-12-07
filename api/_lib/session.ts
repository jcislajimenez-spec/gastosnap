// Sesión familiar: contraseña verificada en servidor + cookie firmada (HMAC).
// Este archivo NO es una ruta: Vercel ignora los archivos con prefijo "_" dentro de /api.
//
// Variables de entorno (obligatorias; si falta alguna, las APIs responden 503):
//   SESSION_SECRET        → mínimo 32 caracteres aleatorios (p. ej. 32 bytes en base64).
//   FAMILY_PASSWORD_HASH  → "scrypt:<salt_base64>:<hash_base64>" (scrypt N=16384, r=8, p=1, 64 bytes).
// Opcional:
//   ALLOWED_ORIGIN        → p. ej. "https://gastosnap.vercel.app". Si no existe, se exige
//                           que Origin coincida con el host de la propia petición.

import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

export const COOKIE_NAME = '__Host-ig_session';
const SESSION_VERSION = 1;
const MAX_AGE_S = 60 * 24 * 60 * 60;   // 60 días
const RENEW_AFTER_S = 30 * 24 * 60 * 60; // renovar si la cookie tiene más de 30 días
const MAX_PASSWORD_LENGTH = 256;
const FAILED_DELAY_MS = 1500;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 5;

interface Config {
  secret: string;
  salt: Buffer;
  hash: Buffer;
  allowedOrigin: string | null;
}

function getConfig(): Config | null {
  const secret = process.env.SESSION_SECRET;
  const stored = process.env.FAMILY_PASSWORD_HASH;
  if (!secret || secret.length < 32 || !stored) return null;

  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return null;
  const salt = Buffer.from(parts[1], 'base64');
  const hash = Buffer.from(parts[2], 'base64');
  if (salt.length < 16 || hash.length !== 64) return null;

  const allowedOrigin = process.env.ALLOWED_ORIGIN?.trim() || null;
  return { secret, salt, hash, allowedOrigin };
}

function failClosed(res: VercelResponse) {
  console.error('[auth] Configuración de sesión ausente o inválida: acceso denegado');
  return res.status(503).json({ error: 'Servicio no disponible' });
}

// ---------- utilidades ----------

function b64url(buf: Buffer | string) {
  return Buffer.from(buf).toString('base64url');
}

function sign(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function nowS() {
  return Math.floor(Date.now() / 1000);
}

function readCookie(req: VercelRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function clientIp(req: VercelRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || (req.headers['x-real-ip'] as string) || 'unknown';
}

// ---------- cookie de sesión ----------

function createToken(secret: string) {
  const iat = nowS();
  const payload = b64url(JSON.stringify({ v: SESSION_VERSION, iat, exp: iat + MAX_AGE_S }));
  return `${payload}.${sign(payload, secret)}`;
}

function verifyToken(token: string, secret: string): { iat: number; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!safeEqual(sig, sign(payload, secret))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = nowS();
    if (data?.v !== SESSION_VERSION) return null;
    if (typeof data.iat !== 'number' || typeof data.exp !== 'number') return null;
    if (data.exp <= now || data.iat > now + 60) return null;
    return { iat: data.iat, exp: data.exp };
  } catch {
    return null;
  }
}

function setSessionCookie(res: VercelResponse, secret: string) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${createToken(secret)}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`
  );
}

export function clearSessionCookie(res: VercelResponse) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
}

// ---------- CSRF ----------

function isMutating(method?: string) {
  return method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH';
}

/** Para métodos que modifican datos exige un Origin igual al de la propia aplicación. */
export function originAllowed(req: VercelRequest, cfg: { allowedOrigin: string | null }): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (cfg.allowedOrigin) return origin === cfg.allowedOrigin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  const proto = ((req.headers['x-forwarded-proto'] as string) || 'https').split(',')[0].trim();
  return !!host && origin === `${proto}://${host}`;
}

function isJson(req: VercelRequest) {
  return (req.headers['content-type'] || '').toLowerCase().startsWith('application/json');
}

// ---------- guard para endpoints de datos ----------

/**
 * Debe ser la primera línea de cada handler protegido.
 * Devuelve true si la petición puede continuar; si no, ya ha enviado la respuesta.
 */
export function requireSession(req: VercelRequest, res: VercelResponse): boolean {
  res.setHeader('Cache-Control', 'no-store');

  const cfg = getConfig();
  if (!cfg) {
    failClosed(res);
    return false;
  }

  const token = readCookie(req, COOKIE_NAME);
  const session = token ? verifyToken(token, cfg.secret) : null;
  if (!session) {
    res.status(401).json({ error: 'No autorizado' });
    return false;
  }

  if (isMutating(req.method)) {
    if (!originAllowed(req, cfg)) {
      res.status(403).json({ error: 'Origen no permitido' });
      return false;
    }
    if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') && !isJson(req)) {
      res.status(415).json({ error: 'Se requiere JSON' });
      return false;
    }
  }

  // Renovación deslizante
  if (nowS() - session.iat > RENEW_AFTER_S) setSessionCookie(res, cfg.secret);
  return true;
}

// ---------- login / estado / logout ----------

// Limitador por IP en memoria. Solo afecta a la instancia que atiende la petición
// (complemento; la defensa principal es la entropía de la contraseña + scrypt + retardo).
const failures = new Map<string, { count: number; first: number }>();

function isRateLimited(ip: string) {
  const entry = failures.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.first > RATE_WINDOW_MS) {
    failures.delete(ip);
    return false;
  }
  return entry.count >= RATE_MAX_FAILURES;
}

function recordFailure(ip: string) {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.first > RATE_WINDOW_MS) failures.set(ip, { count: 1, first: Date.now() });
  else entry.count++;
}

function verifyPassword(input: string, cfg: Config) {
  const candidate = scryptSync(input, cfg.salt, 64);
  return timingSafeEqual(candidate, cfg.hash);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function handleSession(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');

  const cfg = getConfig();
  if (!cfg) return failClosed(res);

  if (req.method === 'GET') {
    const token = readCookie(req, COOKIE_NAME);
    const session = token ? verifyToken(token, cfg.secret) : null;
    if (!session) return res.status(401).json({ authenticated: false });
    if (nowS() - session.iat > RENEW_AFTER_S) setSessionCookie(res, cfg.secret);
    return res.status(200).json({ authenticated: true });
  }

  if (req.method === 'POST') {
    if (!originAllowed(req, cfg)) return res.status(403).json({ error: 'Origen no permitido' });
    if (!isJson(req)) return res.status(415).json({ error: 'Se requiere JSON' });

    const ip = clientIp(req);
    if (isRateLimited(ip)) return res.status(429).json({ error: 'Demasiados intentos' });

    const password = req.body?.password;
    const valid =
      typeof password === 'string' &&
      password.length > 0 &&
      password.length <= MAX_PASSWORD_LENGTH &&
      verifyPassword(password, cfg);

    if (!valid) {
      recordFailure(ip);
      await sleep(FAILED_DELAY_MS);
      return res.status(401).json({ error: 'Contraseña incorrecta' });
    }

    failures.delete(ip);
    setSessionCookie(res, cfg.secret);
    return res.status(200).json({ authenticated: true });
  }

  if (req.method === 'DELETE') {
    if (!originAllowed(req, cfg)) return res.status(403).json({ error: 'Origen no permitido' });
    clearSessionCookie(res);
    return res.status(200).json({ authenticated: false });
  }

  return res.status(405).json({ error: 'Método no permitido' });
}
