import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createCategory,
  createChannel,
  createInitialAdmin,
  deleteCategory,
  deleteChannel,
  getAnalyticsSummary,
  getChannelById,
  getEnvAdminConfig,
  hasAdminClaimed,
  listCategories,
  listChannels,
  recordChannelWatch,
  recordViewerJoin,
  updateCategory,
  updateChannel,
  updateDbAdminPassword,
  verifyDbAdmin,
} from './server/db.ts';
import { parseM3uContent } from './server/m3u.ts';
import {
  detectImageExtension,
  resolveSafeUploadPath,
  safeFetchPublic,
  signAdminToken,
  timingSafeEqualStr,
  validateLogoUrl,
  validatePublicOutboundUrl,
  validateStreamUrlSyntax,
  verifyAdminToken,
  verifyFirebaseAdminIdToken,
} from './server/security.ts';

const PORT = Number(process.env.PORT) || 3000;
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads', 'logos');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const BOOTSTRAP_ADMIN_EMAIL = 'rebayavari36@gmail.com';
let FIREBASE_PROJECT_ID = '';
try {
  const fbRaw = fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8');
  const fbJson = JSON.parse(fbRaw) as { projectId?: string };
  FIREBASE_PROJECT_ID = typeof fbJson.projectId === 'string' ? fbJson.projectId : '';
} catch {
  FIREBASE_PROJECT_ID = '';
}

interface ActiveViewerSession {
  sessionId: string;
  deviceType: string;
  channelId: string | null;
  channelName: string | null;
  connectedAt: string;
  lastActiveAt: string;
}

interface ExtendedWs extends WebSocket {
  clientRole?: 'player' | 'admin';
  sessionId?: string;
  deviceType?: string;
  isAlive?: boolean;
}

const activeSessions = new Map<string, ActiveViewerSession>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

const ADMIN_COOKIE_NAME = 'rebin4k_admin_session';
const ADMIN_SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 7;

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function setAdminCookie(req: Request, res: Response, token: string): void {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${ADMIN_SESSION_MAX_AGE_SEC}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAdminCookie(req: Request, res: Response): void {
  const parts = [
    `${ADMIN_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isValidCsrfForCookieMutation(req: Request): boolean {
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const originHeader = req.headers.origin;
  const targetHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!originHeader || !targetHost) return false;
  try {
    return new URL(originHeader).host.toLowerCase() === targetHost;
  } catch {
    return false;
  }
}

function getBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

async function getAdminAuth(req: Request): Promise<{
  username: string;
  viaCookie: boolean;
  token: string;
} | null> {
  const bearerToken = getBearerToken(req);
  if (bearerToken) {
    const firebaseUser = await verifyFirebaseAdminIdToken(
      bearerToken,
      FIREBASE_PROJECT_ID,
      BOOTSTRAP_ADMIN_EMAIL
    );
    if (firebaseUser) {
      return { username: firebaseUser.email, viaCookie: false, token: bearerToken };
    }
    const bearerPayload = verifyAdminToken(bearerToken);
    if (bearerPayload) {
      return { username: bearerPayload.username, viaCookie: false, token: bearerToken };
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[ADMIN_COOKIE_NAME];
  if (cookieToken) {
    const cookiePayload = verifyAdminToken(cookieToken);
    if (cookiePayload) {
      return { username: cookiePayload.username, viaCookie: true, token: cookieToken };
    }
  }
  return null;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const auth = await getAdminAuth(req);
  if (!auth) {
    res.status(401).json({ error: 'دەسەڵاتی چوونەژوورەوەت نییە. تکایە دووبارە بچۆرە ژوورەوە.' });
    return;
  }
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
  if (auth.viaCookie && isStateChanging && !isValidCsrfForCookieMutation(req)) {
    res.status(403).json({ error: 'داواکاری ڕێگەپێنەدراوە.' });
    return;
  }
  (req as Request & { adminUsername?: string }).adminUsername = auth.username;
  next();
}

function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 12) {
    return false;
  }
  entry.count += 1;
  return true;
}

function buildLiveStatsPayload() {
  const byChannel: Record<string, number> = {};
  const sessions: ActiveViewerSession[] = [];

  for (const session of activeSessions.values()) {
    sessions.push(session);
    if (session.channelId) {
      byChannel[session.channelId] = (byChannel[session.channelId] || 0) + 1;
    }
  }

  const dbSummary = getAnalyticsSummary();
  return {
    activeTotal: activeSessions.size,
    byChannel,
    sessions,
    todayViews: dbSummary.todayViews,
    totalViews: dbSummary.totalViews,
    last7Days: dbSummary.last7Days,
    todayByChannel: dbSummary.todayByChannel,
    recentEvents: dbSummary.recentEvents,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  function broadcastToPlayersAndAdmins(message: unknown): void {
    const encoded = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  }

  function broadcastStatsToAdmins(): void {
    const payload = JSON.stringify({
      type: 'stats:update',
      stats: buildLiveStatsPayload(),
    });
    for (const client of wss.clients) {
      const ext = client as ExtendedWs;
      if (ext.readyState === WebSocket.OPEN && ext.clientRole === 'admin') {
        ext.send(payload);
      }
    }
  }

  function broadcastChannelSync(): void {
    broadcastToPlayersAndAdmins({
      type: 'sync:channels',
      categories: listCategories(),
      channels: listChannels(true),
      allChannels: listChannels(false),
    });
  }

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        // Leave other upgrade paths (if any) untouched
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  const wsHeartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      const ext = client as ExtendedWs;
      if (ext.isAlive === false) {
        ext.terminate();
        continue;
      }
      ext.isAlive = false;
      if (ext.readyState === WebSocket.OPEN) {
        ext.ping();
      }
    }
  }, 25000);

  server.on('close', () => {
    clearInterval(wsHeartbeatTimer);
  });

  wss.on('connection', async (ws: ExtendedWs, request: http.IncomingMessage) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const role = url.searchParams.get('role');
    const queryToken = url.searchParams.get('token') || undefined;
    const cookieToken = parseCookies(request.headers.cookie)[ADMIN_COOKIE_NAME];
    const rawDevice = (url.searchParams.get('device') || 'Web').slice(0, 40);

    if (role === 'admin') {
      const verified =
        verifyAdminToken(queryToken) ||
        verifyAdminToken(cookieToken) ||
        (await verifyFirebaseAdminIdToken(queryToken, FIREBASE_PROJECT_ID, BOOTSTRAP_ADMIN_EMAIL));
      if (!verified) {
        ws.close(1008, 'Unauthorized');
        return;
      }
      ws.clientRole = 'admin';
      ws.send(JSON.stringify({ type: 'stats:update', stats: buildLiveStatsPayload() }));
      return;
    }

    const sessionId = crypto.randomUUID().slice(0, 12);
    ws.clientRole = 'player';
    ws.sessionId = sessionId;
    ws.deviceType = rawDevice;

    const now = new Date().toISOString();
    activeSessions.set(sessionId, {
      sessionId,
      deviceType: rawDevice,
      channelId: null,
      channelName: null,
      connectedAt: now,
      lastActiveAt: now,
    });

    recordViewerJoin(sessionId, rawDevice);
    broadcastStatsToAdmins();

    ws.send(
      JSON.stringify({
        type: 'sync:channels',
        categories: listCategories(),
        channels: listChannels(true),
      })
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          channelId?: string;
          channelName?: string;
          deviceType?: string;
        };
        const current = activeSessions.get(sessionId);
        if (!current) return;

        const nextDevice =
          typeof msg.deviceType === 'string' && msg.deviceType.trim()
            ? msg.deviceType.trim().slice(0, 40)
            : current.deviceType;

        if (msg.type === 'viewer:watch' && typeof msg.channelId === 'string') {
          const cleanChannelId = msg.channelId.trim().slice(0, 64);
          const channel = getChannelById(cleanChannelId);
          const resolvedName =
            channel?.name ||
            (typeof msg.channelName === 'string' && msg.channelName.trim()
              ? msg.channelName.trim().slice(0, 120)
              : 'کەناڵ');
          const changed = current.channelId !== cleanChannelId;

          current.channelId = cleanChannelId;
          current.channelName = resolvedName;
          current.deviceType = nextDevice;
          current.lastActiveAt = new Date().toISOString();

          if (changed && cleanChannelId) {
            recordChannelWatch(cleanChannelId, resolvedName, sessionId, nextDevice);
          }
          broadcastStatsToAdmins();
        } else if (msg.type === 'viewer:idle') {
          current.channelId = null;
          current.channelName = null;
          current.deviceType = nextDevice;
          current.lastActiveAt = new Date().toISOString();
          broadcastStatsToAdmins();
        }
      } catch {
        // Ignore malformed WS packets
      }
    });

    ws.on('close', () => {
      activeSessions.delete(sessionId);
      broadcastStatsToAdmins();
    });
  });

  // Serve uploaded logos cleanly
  app.use('/uploads/logos', express.static(UPLOADS_DIR, { maxAge: '7d' }));

  // Logo upload endpoint (supports raw binary from mobile photo gallery before JSON middleware)
  app.post(
    '/api/admin/upload-logo',
    requireAdmin,
    express.raw({
      type: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'application/octet-stream'],
      limit: '5mb',
    }),
    (req, res) => {
      const buffer = req.body as Buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        res.status(400).json({ error: 'تکایە وێنەیەکی دروست هەڵبژێرە.' });
        return;
      }

      const ext = detectImageExtension(buffer, req.headers['content-type']);
      if (!ext) {
        res.status(400).json({ error: 'تەنها وێنەی PNG، JPG، WebP یان GIF ڕێگەپێدراوە.' });
        return;
      }

      const filename = `logo_${crypto.randomUUID()}.${ext}`;
      const targetPath = resolveSafeUploadPath(UPLOADS_DIR, filename);
      if (!targetPath) {
        res.status(400).json({ error: 'ڕێڕەوی فایل نادروستە.' });
        return;
      }

      fs.writeFileSync(targetPath, buffer);
      res.json({ url: `/uploads/logos/${filename}` });
    }
  );

  app.use(express.json({ limit: '2mb' }));

  // Public bootstrap for Rebin 4K player (never cache so APK/TV always sees latest channels)
  app.get('/api/bootstrap', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      categories: listCategories(),
      channels: listChannels(true),
    });
  });

  // Admin auth status (restores persistent session)
  app.get('/api/admin/status', async (req, res) => {
    const envAdmin = getEnvAdminConfig();
    const claimed = hasAdminClaimed();
    const auth = await getAdminAuth(req);

    if (auth) {
      const freshToken = signAdminToken(auth.username);
      setAdminCookie(req, res, freshToken);
      res.json({
        needsSetup: !envAdmin && !claimed,
        envLocked: Boolean(envAdmin),
        authenticated: true,
        username: auth.username,
        token: freshToken,
      });
      return;
    }

    res.json({
      needsSetup: !envAdmin && !claimed,
      envLocked: Boolean(envAdmin),
      authenticated: false,
      username: null,
    });
  });

  // First-run Admin Setup (locks permanently after claim or when env vars set)
  app.post('/api/admin/setup', (req, res) => {
    const envAdmin = getEnvAdminConfig();
    if (envAdmin || hasAdminClaimed()) {
      res.status(403).json({ error: 'هەژماری بەڕێوەبەر پێشتر دروستکراوە.' });
      return;
    }

    const { username, password } = req.body as { username?: string; password?: string };
    if (typeof username !== 'string' || username.trim().length < 3 || username.trim().length > 40) {
      res.status(400).json({ error: 'ناوی بەکارهێنەر دەبێت لە نێوان ٣ بۆ ٤٠ پیت بێت.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 100) {
      res.status(400).json({ error: 'وشەی نهێنی دەبێت لانیکەم ٦ پیت بێت.' });
      return;
    }

    const created = createInitialAdmin(username, password);
    if (!created) {
      res.status(403).json({ error: 'هەژماری بەڕێوەبەر پێشتر دروستکراوە.' });
      return;
    }

    const token = signAdminToken(username.trim());
    setAdminCookie(req, res, token);
    res.json({ token, username: username.trim() });
  });

  // Admin Login
  app.post('/api/admin/login', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkLoginRateLimit(clientIp)) {
      res.status(429).json({ error: 'هەوڵی زۆر دراوە. تکایە پاش ٥ خولەک دووبارە هەوڵبدەرەوە.' });
      return;
    }

    const envAdmin = getEnvAdminConfig();
    if (!envAdmin && !hasAdminClaimed()) {
      res.status(400).json({ error: 'هێشتا هەژماری بەڕێوەبەر دروست نەکراوە.' });
      return;
    }

    const { username, password } = req.body as { username?: string; password?: string };
    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'ناوی بەکارهێنەر و وشەی نهێنی پێویستن.' });
      return;
    }

    let valid = false;
    if (envAdmin) {
      valid =
        username.trim().toLowerCase() === envAdmin.username.toLowerCase() &&
        timingSafeEqualStr(password, envAdmin.password);
    } else {
      valid = verifyDbAdmin(username, password);
    }

    if (!valid) {
      res.status(401).json({ error: 'ناوی بەکارهێنەر یان وشەی نهێنی هەڵەیە.' });
      return;
    }

    const token = signAdminToken(username.trim());
    setAdminCookie(req, res, token);
    res.json({ token, username: username.trim() });
  });

  // Admin Logout (clears persistent HttpOnly session cookie)
  app.post('/api/admin/logout', async (req, res) => {
    const auth = await getAdminAuth(req);
    if (auth?.viaCookie && !isValidCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'داواکاری ڕێگەپێنەدراوە.' });
      return;
    }
    clearAdminCookie(req, res);
    res.json({ ok: true });
  });

  // Change Admin Password
  app.post('/api/admin/password', requireAdmin, (req, res) => {
    if (getEnvAdminConfig()) {
      res.status(400).json({ error: 'وشەی نهێنی لە ڕێکخستنی سێرڤەرەوە جێگیرکراوە.' });
      return;
    }
    const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
    const adminUsername = (req as Request & { adminUsername?: string }).adminUsername || '';

    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 6) {
      res.status(400).json({ error: 'وشەی نهێنی نوێ دەبێت لانیکەم ٦ پیت بێت.' });
      return;
    }

    if (!verifyDbAdmin(adminUsername, currentPassword)) {
      res.status(401).json({ error: 'وشەی نهێنی ئێستا هەڵەیە.' });
      return;
    }

    updateDbAdminPassword(newPassword);
    res.json({ ok: true });
  });

  // Admin Overview (Channels + Categories + Live & Daily Stats)
  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    res.json({
      categories: listCategories(),
      channels: listChannels(false),
      stats: buildLiveStatsPayload(),
    });
  });

  // Categories CRUD
  app.post('/api/admin/categories', requireAdmin, (req, res) => {
    const { name_ku, type, sort_order } = req.body as {
      name_ku?: string;
      type?: 'live' | 'movie' | 'series';
      sort_order?: number;
    };

    if (typeof name_ku !== 'string' || !name_ku.trim() || name_ku.trim().length > 60) {
      res.status(400).json({ error: 'ناوی پۆل نادروستە.' });
      return;
    }
    const validType = type === 'movie' || type === 'series' ? type : 'live';

    const created = createCategory({ name_ku, type: validType, sort_order });
    broadcastChannelSync();
    res.status(201).json({ category: created });
  });

  app.put('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const { name_ku, type, sort_order } = req.body as {
      name_ku?: string;
      type?: 'live' | 'movie' | 'series';
      sort_order?: number;
    };
    const updated = updateCategory(String(req.params.id), { name_ku, type, sort_order });
    if (!updated) {
      res.status(404).json({ error: 'پۆل نەدۆزرایەوە.' });
      return;
    }
    broadcastChannelSync();
    res.json({ category: updated });
  });

  app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const deleted = deleteCategory(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'پۆل نەدۆزرایەوە.' });
      return;
    }
    broadcastChannelSync();
    res.json({ ok: true });
  });

  // Channels CRUD
  app.post('/api/admin/channels', requireAdmin, (req, res) => {
    const body = req.body as {
      number?: number;
      name?: string;
      stream_url?: string;
      stream_type?: 'live' | 'movie' | 'series';
      category_id?: string;
      logo_url?: string;
      quality?: '4K' | 'FHD' | 'HD';
      description?: string;
      is_active?: boolean;
    };

    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
      res.status(400).json({ error: 'ناوی کەناڵ پێویستە.' });
      return;
    }
    if (typeof body.stream_url !== 'string' || !validateStreamUrlSyntax(body.stream_url)) {
      res.status(400).json({ error: 'بەستەری پەخش (HTTP یان HTTPS) نادروستە.' });
      return;
    }
    const streamType = body.stream_type === 'movie' || body.stream_type === 'series' ? body.stream_type : 'live';
    const quality = body.quality === 'FHD' || body.quality === 'HD' ? body.quality : '4K';

    const availableCats = listCategories();
    const rawCategoryId = typeof body.category_id === 'string' ? body.category_id.trim() : '';
    const resolvedCategoryId =
      rawCategoryId && availableCats.some((c) => c.id === rawCategoryId)
        ? rawCategoryId
        : (availableCats.find((c) => c.type === streamType) || availableCats[0])?.id;

    if (!resolvedCategoryId) {
      res.status(400).json({ error: 'تکایە سەرەتا پۆلێک دروست بکە یان هەڵبژێرە.' });
      return;
    }
    if (body.logo_url && !validateLogoUrl(body.logo_url)) {
      res.status(400).json({ error: 'بەستەری لۆگۆ نادروستە.' });
      return;
    }

    const created = createChannel({
      number: typeof body.number === 'number' ? body.number : undefined,
      name: body.name,
      stream_url: body.stream_url,
      stream_type: streamType,
      category_id: resolvedCategoryId,
      logo_url: body.logo_url || '',
      quality,
      description: body.description || '',
      is_active: body.is_active !== false,
    });

    broadcastChannelSync();
    res.status(201).json({ channel: created });
  });

  app.put('/api/admin/channels/:id', requireAdmin, (req, res) => {
    const body = req.body as Partial<{
      number: number;
      name: string;
      stream_url: string;
      stream_type: 'live' | 'movie' | 'series';
      category_id: string;
      logo_url: string;
      quality: '4K' | 'FHD' | 'HD';
      description: string;
      is_active: boolean;
    }>;

    if (body.stream_url !== undefined && !validateStreamUrlSyntax(body.stream_url)) {
      res.status(400).json({ error: 'بەستەری پەخش (HTTP یان HTTPS) نادروستە.' });
      return;
    }
    if (body.logo_url !== undefined && body.logo_url && !validateLogoUrl(body.logo_url)) {
      res.status(400).json({ error: 'بەستەری لۆگۆ نادروستە.' });
      return;
    }

    const updated = updateChannel(String(req.params.id), body);
    if (!updated) {
      res.status(404).json({ error: 'کەناڵ نەدۆزرایەوە.' });
      return;
    }

    broadcastChannelSync();
    res.json({ channel: updated });
  });

  app.delete('/api/admin/channels/:id', requireAdmin, (req, res) => {
    const deleted = deleteChannel(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'کەناڵ نەدۆزرایەوە.' });
      return;
    }
    broadcastChannelSync();
    res.json({ ok: true });
  });

  // Secure SSRF-safe M3U fetch & parse for Admin Firestore bulk import
  app.post('/api/admin/fetch-m3u', requireAdmin, async (req, res) => {
    try {
      const { m3uUrl, m3uContent } = req.body as {
        m3uUrl?: string;
        m3uContent?: string;
      };

      let rawText = typeof m3uContent === 'string' ? m3uContent : '';
      if (!rawText && typeof m3uUrl === 'string' && m3uUrl.trim()) {
        const fetched = await safeFetchPublic(m3uUrl, { timeoutMs: 12000 });
        if (!fetched) {
          res.status(400).json({ error: 'بەستەری M3U ڕێگەپێنەدراوە یان نادروستە.' });
          return;
        }
        if (!fetched.response.ok) {
          res.status(400).json({ error: 'نەتوانرا لیستی M3U دابگیرێت.' });
          return;
        }
        rawText = await fetched.response.text();
      }

      if (!rawText.trim()) {
        res.status(400).json({ error: 'تکایە بەستەری M3U یان ناوەڕۆکی M3U بنووسە.' });
        return;
      }

      const parsed = parseM3uContent(rawText).slice(0, 150);
      if (parsed.length === 0) {
        res.status(400).json({ error: 'هیچ کەناڵێکی دروست لە لیستی M3U نەدۆزرایەوە.' });
        return;
      }

      res.json({ items: parsed });
    } catch {
      res.status(500).json({ error: 'هەڵە ڕوویدا لە خوێندنەوەی لیستی M3U.' });
    }
  });

  // Bulk M3U import into Admin database
  app.post('/api/admin/import-m3u', requireAdmin, async (req, res) => {
    try {
      const { m3uUrl, m3uContent, defaultCategoryId } = req.body as {
        m3uUrl?: string;
        m3uContent?: string;
        defaultCategoryId?: string;
      };

      let rawText = typeof m3uContent === 'string' ? m3uContent : '';
      if (!rawText && typeof m3uUrl === 'string' && m3uUrl.trim()) {
        const fetched = await safeFetchPublic(m3uUrl, { timeoutMs: 12000 });
        if (!fetched) {
          res.status(400).json({ error: 'بەستەری M3U ڕێگەپێنەدراوە یان نادروستە.' });
          return;
        }
        if (!fetched.response.ok) {
          res.status(400).json({ error: 'نەتوانرا لیستی M3U دابگیرێت.' });
          return;
        }
        rawText = await fetched.response.text();
      }

      if (!rawText.trim()) {
        res.status(400).json({ error: 'تکایە بەستەری M3U یان ناوەڕۆکی M3U بنووسە.' });
        return;
      }

      const parsed = parseM3uContent(rawText).slice(0, 150);
      if (parsed.length === 0) {
        res.status(400).json({ error: 'هیچ کەناڵێکی دروست لە لیستی M3U نەدۆزرایەوە.' });
        return;
      }

      const existingCats = listCategories();
      const catByName = new Map(existingCats.map((c) => [c.name_ku.toLowerCase(), c.id]));
      const fallbackCatId = defaultCategoryId || existingCats[0]?.id;

      let importedCount = 0;
      for (const item of parsed) {
        let catId = catByName.get(item.groupTitle.toLowerCase()) || fallbackCatId;
        if (!catId) {
          const createdCat = createCategory({ name_ku: item.groupTitle || 'کوردی', type: item.streamType });
          catId = createdCat.id;
          catByName.set(createdCat.name_ku.toLowerCase(), catId);
        }

        createChannel({
          name: item.name,
          stream_url: item.streamUrl,
          stream_type: item.streamType,
          category_id: catId,
          logo_url: item.logoUrl,
          quality: item.name.includes('4K') ? '4K' : 'FHD',
          is_active: true,
        });
        importedCount += 1;
      }

      broadcastChannelSync();
      res.json({ importedCount });
    } catch {
      res.status(500).json({ error: 'هەڵە ڕوویدا لە هاوردەکردنی M3U.' });
    }
  });

  // Public M3U loader for user's personal M3U playlists inside Rebin 4K player
  app.post('/api/playlist/m3u', async (req, res) => {
    try {
      const { url, content } = req.body as { url?: string; content?: string };
      let text = typeof content === 'string' ? content : '';

      if (!text && typeof url === 'string' && url.trim()) {
        const fetched = await safeFetchPublic(url, { timeoutMs: 12000 });
        if (!fetched) {
          res.status(400).json({ error: 'بەستەری M3U نادروستە.' });
          return;
        }
        if (!fetched.response.ok) {
          res.status(400).json({ error: 'سێرڤەری M3U وەڵامی نەدایەوە.' });
          return;
        }
        text = await fetched.response.text();
      }

      const items = parseM3uContent(text).slice(0, 300);
      res.json({ items });
    } catch {
      res.status(500).json({ error: 'هەڵە لە خوێندنەوەی لیستی M3U.' });
    }
  });

  // Xtream Codes loader (supports HTTP & HTTPS Xtream servers)
  app.post('/api/playlist/xtream', async (req, res) => {
    try {
      const { serverUrl, username, password } = req.body as {
        serverUrl?: string;
        username?: string;
        password?: string;
      };

      if (!serverUrl || !username || !password) {
        res.status(400).json({ error: 'تکایە ناونیشانی سێرڤەر، ناوی بەکارهێنەر و وشەی نهێنی پڕبکەرەوە.' });
        return;
      }

      const safeBase = await validatePublicOutboundUrl(serverUrl);
      if (!safeBase) {
        res.status(400).json({ error: 'ناونیشانی سێرڤەری Xtream نادروستە.' });
        return;
      }

      const cleanBase = safeBase.origin;
      const authParams = `username=${encodeURIComponent(username.trim())}&password=${encodeURIComponent(password.trim())}`;

      const infoUrl = `${cleanBase}/player_api.php?${authParams}`;
      const infoResp = await fetch(infoUrl, { signal: AbortSignal.timeout(10000) });
      if (!infoResp.ok) {
        res.status(400).json({ error: 'سێرڤەری Xtream پەیوەندی نەبەست.' });
        return;
      }
      const infoJson = (await infoResp.json()) as {
        user_info?: { auth?: number; status?: string; exp_date?: string };
      };

      if (!infoJson?.user_info || Number(infoJson.user_info.auth) !== 1) {
        res.status(401).json({ error: 'هەژماری Xtream Codes هەڵەیە یان بەسەرچووە.' });
        return;
      }

      const [liveResp, vodResp] = await Promise.all([
        fetch(`${cleanBase}/player_api.php?${authParams}&action=get_live_streams`, {
          signal: AbortSignal.timeout(12000),
        }),
        fetch(`${cleanBase}/player_api.php?${authParams}&action=get_vod_streams`, {
          signal: AbortSignal.timeout(12000),
        }),
      ]);

      const liveList = liveResp.ok ? ((await liveResp.json()) as Array<Record<string, unknown>>) : [];
      const vodList = vodResp.ok ? ((await vodResp.json()) as Array<Record<string, unknown>>) : [];

      const items = [
        ...(Array.isArray(liveList) ? liveList.slice(0, 120) : []).map((s, idx) => ({
          id: `xt-live-${String(s.stream_id || idx)}`,
          name: String(s.name || `Live ${idx + 1}`),
          streamUrl: `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${String(s.stream_id)}.m3u8`,
          logoUrl: typeof s.stream_icon === 'string' && validateStreamUrlSyntax(s.stream_icon) ? s.stream_icon : '',
          groupTitle: 'Xtream ڕاستەوخۆ',
          streamType: 'live' as const,
        })),
        ...(Array.isArray(vodList) ? vodList.slice(0, 80) : []).map((s, idx) => {
          const ext = typeof s.container_extension === 'string' ? s.container_extension : 'mp4';
          return {
            id: `xt-vod-${String(s.stream_id || idx)}`,
            name: String(s.name || `Movie ${idx + 1}`),
            streamUrl: `${cleanBase}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${String(s.stream_id)}.${ext}`,
            logoUrl: typeof s.stream_icon === 'string' && validateStreamUrlSyntax(s.stream_icon) ? s.stream_icon : '',
            groupTitle: 'Xtream فیلم',
            streamType: 'movie' as const,
          };
        }),
      ];

      res.json({
        userInfo: {
          status: infoJson.user_info.status || 'Active',
          expDate: infoJson.user_info.exp_date || null,
        },
        items,
      });
    } catch {
      res.status(500).json({ error: 'هەڵە لە پەیوەندیکردن بە Xtream Codes.' });
    }
  });

  // SSRF-safe HTTP/HTTPS Stream Proxy (solves mixed-content HTTP streams & CORS for HLS)
  app.get('/api/stream-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    try {
      const fetched = await safeFetchPublic(rawUrl, {
        headers: {
          'User-Agent': 'Rebin4K-Player/1.0',
          ...(req.headers.range ? { Range: String(req.headers.range) } : {}),
        },
        timeoutMs: 15000,
      });
      if (!fetched) {
        res.status(400).send('Invalid stream URL');
        return;
      }

      const { response: upstream, finalUrl: safeUrl } = fetched;
      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).send('Upstream error');
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const isM3u8 =
        safeUrl.pathname.toLowerCase().endsWith('.m3u8') ||
        contentType.toLowerCase().includes('mpegurl') ||
        contentType.toLowerCase().includes('m3u8');

      if (isM3u8) {
        const playlistText = await upstream.text();
        const baseForRelative = safeUrl.href;
        const rewritten = playlistText
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return trimmed.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
                try {
                  const abs = new URL(uri, baseForRelative).href;
                  return `URI="/api/stream-proxy?url=${encodeURIComponent(abs)}"`;
                } catch {
                  return `URI="${uri}"`;
                }
              });
            }
            try {
              const abs = new URL(trimmed, baseForRelative).href;
              return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
            } catch {
              return line;
            }
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      if (!upstream.body) {
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      const pump = async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (res.writableEnded) break;
            res.write(Buffer.from(value));
          }
          res.end();
        } catch {
          if (!res.writableEnded) res.end();
        }
      };
      void pump();
    } catch {
      if (!res.headersSent) {
        res.status(502).send('Stream proxy error');
      }
    }
  });

  // Vite dev middleware or static production assets
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Rebin 4K server running at http://0.0.0.0:${PORT}`);
  });
}

void startServer();
