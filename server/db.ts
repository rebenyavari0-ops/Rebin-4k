import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from './security.ts';

export interface CategoryRecord {
  id: string;
  name_ku: string;
  slug: string;
  type: 'live' | 'movie' | 'series';
  sort_order: number;
  created_at: string;
}

export interface ChannelRecord {
  id: string;
  number: number;
  name: string;
  stream_url: string;
  stream_type: 'live' | 'movie' | 'series';
  category_id: string;
  logo_url: string;
  quality: '4K' | 'FHD' | 'HD';
  description: string;
  is_active: number;
  total_views: number;
  created_at: string;
  updated_at: string;
}

export interface DailyStatPoint {
  date: string;
  views_count: number;
}

export interface ChannelDailyStat {
  channel_id: string;
  views_today: number;
}

export interface ViewerEventRecord {
  id: string;
  session_id: string;
  device_type: string;
  channel_id: string | null;
  channel_name: string;
  action: string;
  created_at: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'rebin4k.db');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name_ku TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL CHECK (type IN ('live', 'movie', 'series')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL DEFAULT 1,
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    stream_type TEXT NOT NULL CHECK (stream_type IN ('live', 'movie', 'series')),
    category_id TEXT NOT NULL,
    logo_url TEXT NOT NULL DEFAULT '',
    quality TEXT NOT NULL DEFAULT '4K' CHECK (quality IN ('4K', 'FHD', 'HD')),
    description TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    total_views INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS daily_stats (
    date TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    views_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date, channel_id)
  );

  CREATE TABLE IF NOT EXISTS viewer_events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    device_type TEXT NOT NULL,
    channel_id TEXT,
    channel_name TEXT NOT NULL,
    action TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

function seedInitialData(): void {
  const existingCategories = db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number };
  if (existingCategories.count > 0) return;

  const now = new Date().toISOString();

  const defaultCategories: Array<{
    id: string;
    name_ku: string;
    slug: string;
    type: 'live' | 'movie' | 'series';
    sort_order: number;
  }> = [
    { id: 'cat-kurdish', name_ku: 'کوردی', slug: 'kurdish', type: 'live', sort_order: 1 },
    { id: 'cat-sports', name_ku: 'وەرزش', slug: 'sports', type: 'live', sort_order: 2 },
    { id: 'cat-movies', name_ku: 'فیلم', slug: 'movies', type: 'movie', sort_order: 3 },
    { id: 'cat-series', name_ku: 'زنجیرە', slug: 'series', type: 'series', sort_order: 4 },
  ];

  const insertCat = db.prepare(
    'INSERT INTO categories (id, name_ku, slug, type, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (const c of defaultCategories) {
    insertCat.run(c.id, c.name_ku, c.slug, c.type, c.sort_order, now);
  }
}

seedInitialData();

// Remove untouched dummy seed channels from earlier versions while preserving any user-added or customized channels
db.prepare(`
  DELETE FROM channels
  WHERE id IN (
    'ch-rebin-kurdish-4k',
    'ch-kurdistan-cinema',
    'ch-rebin-sport-4k',
    'ch-world-docs',
    'mov-zagros-citadel',
    'mov-night-run',
    'ser-citadel-chronicles'
  )
  AND (
    stream_url LIKE '%test-streams.mux.dev%'
    OR stream_url LIKE '%devstreaming-cdn.apple.com%'
    OR stream_url LIKE '%bitdash-a.akamaihd.net%'
  )
`).run();
db.prepare("DELETE FROM categories WHERE id = 'cat-news' AND NOT EXISTS (SELECT 1 FROM channels WHERE category_id = 'cat-news')").run();

export function hasAdminClaimed(): boolean {
  const row = db.prepare('SELECT id FROM admin_credentials WHERE id = 1').get();
  return Boolean(row);
}

export function getEnvAdminConfig(): { username: string; password: string } | null {
  const u = process.env.ADMIN_USERNAME?.trim();
  const p = process.env.ADMIN_PASSWORD?.trim();
  if (u && p) {
    return { username: u, password: p };
  }
  return null;
}

export function createInitialAdmin(username: string, password: string): boolean {
  if (hasAdminClaimed() || getEnvAdminConfig()) {
    return false;
  }
  const passwordHash = hashPassword(password);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO admin_credentials (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)'
  ).run(username.trim(), passwordHash, now);
  return true;
}

export function verifyDbAdmin(username: string, password: string): boolean {
  const row = db
    .prepare('SELECT username, password_hash FROM admin_credentials WHERE id = 1')
    .get() as { username: string; password_hash: string } | undefined;
  if (!row) return false;
  if (row.username.toLowerCase() !== username.trim().toLowerCase()) return false;
  return verifyPassword(password, row.password_hash);
}

export function updateDbAdminPassword(newPassword: string): boolean {
  if (!hasAdminClaimed()) return false;
  const passwordHash = hashPassword(newPassword);
  db.prepare('UPDATE admin_credentials SET password_hash = ? WHERE id = 1').run(passwordHash);
  return true;
}

export function listCategories(): CategoryRecord[] {
  return db
    .prepare('SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC')
    .all() as unknown as CategoryRecord[];
}

export function createCategory(input: {
  name_ku: string;
  type: 'live' | 'movie' | 'series';
  sort_order?: number;
}): CategoryRecord {
  const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `cat-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const now = new Date().toISOString();
  const maxOrderRow = db.prepare('SELECT COALESCE(MAX(sort_order), 0) as maxOrder FROM categories').get() as {
    maxOrder: number;
  };
  const sortOrder = typeof input.sort_order === 'number' ? input.sort_order : maxOrderRow.maxOrder + 1;

  db.prepare(
    'INSERT INTO categories (id, name_ku, slug, type, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, input.name_ku.trim(), slug, input.type, sortOrder, now);

  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as unknown as CategoryRecord;
}

export function updateCategory(
  id: string,
  input: { name_ku?: string; type?: 'live' | 'movie' | 'series'; sort_order?: number }
): CategoryRecord | null {
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as unknown as CategoryRecord | undefined;
  if (!existing) return null;

  const nextName = input.name_ku !== undefined ? input.name_ku.trim() : existing.name_ku;
  const nextType = input.type !== undefined ? input.type : existing.type;
  const nextOrder = input.sort_order !== undefined ? input.sort_order : existing.sort_order;

  db.prepare('UPDATE categories SET name_ku = ?, type = ?, sort_order = ? WHERE id = ?').run(
    nextName,
    nextType,
    nextOrder,
    id
  );
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as unknown as CategoryRecord;
}

export function deleteCategory(id: string): boolean {
  const result = db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  return result.changes > 0;
}

export function listChannels(activeOnly = false): ChannelRecord[] {
  if (activeOnly) {
    return db
      .prepare('SELECT * FROM channels WHERE is_active = 1 ORDER BY number ASC, created_at ASC')
      .all() as unknown as ChannelRecord[];
  }
  return db
    .prepare('SELECT * FROM channels ORDER BY number ASC, created_at ASC')
    .all() as unknown as ChannelRecord[];
}

export function getChannelById(id: string): ChannelRecord | null {
  const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as unknown as ChannelRecord | undefined;
  return row || null;
}

export function createChannel(input: {
  number?: number;
  name: string;
  stream_url: string;
  stream_type: 'live' | 'movie' | 'series';
  category_id: string;
  logo_url?: string;
  quality?: '4K' | 'FHD' | 'HD';
  description?: string;
  is_active?: boolean;
}): ChannelRecord {
  const id = `ch-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const maxNumRow = db.prepare('SELECT COALESCE(MAX(number), 0) as maxNum FROM channels').get() as {
    maxNum: number;
  };
  const number = typeof input.number === 'number' && input.number > 0 ? input.number : maxNumRow.maxNum + 1;

  db.prepare(`
    INSERT INTO channels (id, number, name, stream_url, stream_type, category_id, logo_url, quality, description, is_active, total_views, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    id,
    number,
    input.name.trim(),
    input.stream_url.trim(),
    input.stream_type,
    input.category_id,
    (input.logo_url || '').trim(),
    input.quality || '4K',
    (input.description || '').trim(),
    input.is_active === false ? 0 : 1,
    now,
    now
  );

  return db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as unknown as ChannelRecord;
}

export function updateChannel(
  id: string,
  input: Partial<{
    number: number;
    name: string;
    stream_url: string;
    stream_type: 'live' | 'movie' | 'series';
    category_id: string;
    logo_url: string;
    quality: '4K' | 'FHD' | 'HD';
    description: string;
    is_active: boolean;
  }>
): ChannelRecord | null {
  const existing = getChannelById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE channels
    SET number = ?, name = ?, stream_url = ?, stream_type = ?, category_id = ?, logo_url = ?, quality = ?, description = ?, is_active = ?, updated_at = ?
    WHERE id = ?
  `).run(
    typeof input.number === 'number' ? input.number : existing.number,
    input.name !== undefined ? input.name.trim() : existing.name,
    input.stream_url !== undefined ? input.stream_url.trim() : existing.stream_url,
    input.stream_type !== undefined ? input.stream_type : existing.stream_type,
    input.category_id !== undefined ? input.category_id : existing.category_id,
    input.logo_url !== undefined ? input.logo_url.trim() : existing.logo_url,
    input.quality !== undefined ? input.quality : existing.quality,
    input.description !== undefined ? input.description.trim() : existing.description,
    input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active,
    now,
    id
  );

  return getChannelById(id);
}

export function deleteChannel(id: string): boolean {
  const result = db.prepare('DELETE FROM channels WHERE id = ?').run(id);
  return result.changes > 0;
}

export function recordChannelWatch(channelId: string, channelName: string, sessionId: string, deviceType: string): void {
  const today = getTodayDateString();
  const now = new Date().toISOString();

  db.prepare('UPDATE channels SET total_views = total_views + 1 WHERE id = ?').run(channelId);
  db.prepare(`
    INSERT INTO daily_stats (date, channel_id, views_count)
    VALUES (?, ?, 1)
    ON CONFLICT(date, channel_id) DO UPDATE SET views_count = views_count + 1
  `).run(today, channelId);

  const eventId = `ev-${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    'INSERT INTO viewer_events (id, session_id, device_type, channel_id, channel_name, action, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(eventId, sessionId, deviceType, channelId, channelName, 'watch', now);

  // Keep viewer_events table bounded to latest 200 events
  db.prepare(`
    DELETE FROM viewer_events
    WHERE id NOT IN (SELECT id FROM viewer_events ORDER BY created_at DESC LIMIT 200)
  `).run();
}

export function recordViewerJoin(sessionId: string, deviceType: string): void {
  const now = new Date().toISOString();
  const eventId = `ev-${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    'INSERT INTO viewer_events (id, session_id, device_type, channel_id, channel_name, action, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)'
  ).run(eventId, sessionId, deviceType, 'کردنەوەی ئەپلیکەیشن', 'join', now);
}

export function getAnalyticsSummary(): {
  todayViews: number;
  totalViews: number;
  last7Days: DailyStatPoint[];
  todayByChannel: Record<string, number>;
  recentEvents: ViewerEventRecord[];
} {
  const today = getTodayDateString();

  const todayRow = db
    .prepare('SELECT COALESCE(SUM(views_count), 0) as total FROM daily_stats WHERE date = ?')
    .get(today) as { total: number };

  const totalRow = db
    .prepare('SELECT COALESCE(SUM(views_count), 0) as total FROM daily_stats')
    .get() as { total: number };

  const last7Rows = db
    .prepare(
      `SELECT date, SUM(views_count) as views_count
       FROM daily_stats
       WHERE date >= date('now', '-6 days')
       GROUP BY date
       ORDER BY date ASC`
    )
    .all() as unknown as DailyStatPoint[];

  // Fill missing days in last 7 days so chart always shows 7 consecutive days
  const map7 = new Map<string, number>();
  for (const r of last7Rows) map7.set(r.date, r.views_count);

  const last7Days: DailyStatPoint[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - offset);
    const key = d.toISOString().slice(0, 10);
    last7Days.push({ date: key, views_count: map7.get(key) || 0 });
  }

  const todayChRows = db
    .prepare('SELECT channel_id, views_count as views_today FROM daily_stats WHERE date = ?')
    .all(today) as unknown as ChannelDailyStat[];

  const todayByChannel: Record<string, number> = {};
  for (const r of todayChRows) {
    todayByChannel[r.channel_id] = r.views_today;
  }

  const recentEvents = db
    .prepare('SELECT * FROM viewer_events ORDER BY created_at DESC LIMIT 25')
    .all() as unknown as ViewerEventRecord[];

  return {
    todayViews: todayRow.total,
    totalViews: totalRow.total,
    last7Days,
    todayByChannel,
    recentEvents,
  };
}
