import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

export function hashPassword(password: string, existingSalt?: string): string {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface AdminTokenPayload {
  username: string;
  role: 'admin';
  iat: number;
  exp: number;
}

export function signAdminToken(username: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AdminTokenPayload = {
    username,
    role: 'admin',
    iat: now,
    exp: now + 60 * 60 * 24 * 7, // 7 days
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifyAdminToken(token: string | undefined): AdminTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');

  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as AdminTokenPayload;
    if (!parsed || parsed.role !== 'admin' || typeof parsed.username !== 'string') return null;
    const now = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  const normalized = ip.startsWith('::ffff:') ? ip.slice(7) : ip;

  if (net.isIPv4(normalized)) {
    const octets = normalized.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  // IPv6 checks
  const lower = normalized.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  return false;
}

export function validateStreamUrlSyntax(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return null;
    }
    if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const DNS_CACHE_TTL_MS = 5 * 60_000;
const DNS_CACHE_MAX_ENTRIES = 300;
const verifiedPublicHostCache = new Map<string, number>();

export async function validatePublicOutboundUrl(rawUrl: string): Promise<URL | null> {
  const parsed = validateStreamUrlSyntax(rawUrl);
  if (!parsed) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname)) {
    return isPrivateOrReservedIp(hostname) ? null : parsed;
  }

  const now = Date.now();
  const cachedUntil = verifiedPublicHostCache.get(hostname);
  if (cachedUntil && cachedUntil > now) {
    return parsed;
  }

  try {
    const addresses = await dns.lookup(hostname, { all: true });
    if (!addresses.length) return null;
    for (const entry of addresses) {
      if (isPrivateOrReservedIp(entry.address)) {
        verifiedPublicHostCache.delete(hostname);
        return null;
      }
    }
    if (verifiedPublicHostCache.size >= DNS_CACHE_MAX_ENTRIES) {
      const oldestKey = verifiedPublicHostCache.keys().next().value;
      if (oldestKey) verifiedPublicHostCache.delete(oldestKey);
    }
    verifiedPublicHostCache.set(hostname, now + DNS_CACHE_TTL_MS);
    return parsed;
  } catch {
    verifiedPublicHostCache.delete(hostname);
    return null;
  }
}

export function validateLogoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/uploads/logos/') || trimmed.startsWith('/src/assets/images/')) {
    return !trimmed.includes('..');
  }
  return validateStreamUrlSyntax(trimmed) !== null;
}

export function resolveSafeUploadPath(baseDir: string, filename: string): string | null {
  const safeBase = path.resolve(baseDir);
  const resolved = path.resolve(safeBase, filename);
  if (!resolved.startsWith(safeBase + path.sep)) {
    return null;
  }
  return resolved;
}

export async function safeFetchPublic(
  rawUrl: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ response: globalThis.Response; finalUrl: URL } | null> {
  let currentRaw = rawUrl;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = setTimeout(() => {
    controller.abort(new Error('Upstream timeout'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(options.signal?.reason ?? new Error('Aborted'));
  };
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      return null;
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    for (let hop = 0; hop < 6; hop++) {
      const safeUrl = await validatePublicOutboundUrl(currentRaw);
      if (!safeUrl) return null;

      const resp = await fetch(safeUrl.href, {
        headers: options.headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        await resp.body?.cancel().catch(() => {});
        if (!location) return null;
        currentRaw = new URL(location, safeUrl.href).href;
        continue;
      }

      return { response: resp, finalUrl: safeUrl };
    }
    return null;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function detectImageExtension(buffer: Buffer, mimeType?: string): 'png' | 'jpg' | 'webp' | 'gif' | null {
  if (buffer.length < 12) return null;
  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'png';
  }
  // JPEG magic: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }
  // GIF magic: GIF87a or GIF89a
  const header6 = buffer.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return 'gif';
  }
  // WebP magic: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  // Fallback only if mime matches strict raster list and bytes look valid
  if (mimeType === 'image/jpeg' && buffer[0] === 0xff) return 'jpg';
  return null;
}

let cachedGoogleCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function getGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedGoogleCerts && cachedGoogleCerts.expiresAt > now) {
    return cachedGoogleCerts.certs;
  }

  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(8000) }
  );
  if (!resp.ok) {
    return cachedGoogleCerts?.certs || {};
  }

  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  cachedGoogleCerts = { certs, expiresAt: now + ttlSec * 1000 };
  return certs;
}

export async function verifyFirebaseAdminIdToken(
  idToken: string | undefined,
  expectedProjectId: string,
  allowedAdminEmail: string
): Promise<{ uid: string; email: string } | null> {
  if (!idToken || typeof idToken !== 'string' || !expectedProjectId) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return null;
    }

    const certs = await getGoogleSecureTokenCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    if (!verifier.verify(cert, Buffer.from(sigB64, 'base64url'))) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== expectedProjectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
    if (payload.email_verified !== true || typeof payload.email !== 'string') return null;
    if (payload.email.toLowerCase() !== allowedAdminEmail.toLowerCase()) return null;

    return { uid: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}
