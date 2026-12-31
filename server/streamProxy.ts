import type { ServerResponse } from 'node:http';
import { safeFetchPublic, validateStreamUrlSyntax } from './security.ts';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const PLAYLIST_CACHE_TTL_MS = 15000;
const PLAYLIST_CACHE_MAX = 150;
const UA_HOST_CACHE_MAX = 250;

type UaProfile = 'player' | 'iptv' | 'browser' | 'vlc' | 'lavf';

const PLAYER_USER_AGENT = 'Rebin4K-Player/1.0';
const IPTV_USER_AGENT = 'IPTVSmartersPlayer';
const LAVF_USER_AGENT = 'Lavf/58.76.100';
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const VLC_USER_AGENT = 'VLC/3.0.20 LibVLC/3.0.20';

const UA_ORDER: UaProfile[] = ['vlc', 'iptv', 'browser', 'lavf', 'player'];

const playlistCache = new Map<string, { body: string; expiresAt: number }>();
const hostPreferredUa = new Map<string, UaProfile>();

function getCachedPlaylist(key: string): string | null {
  const hit = playlistCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    playlistCache.delete(key);
    return null;
  }
  return hit.body;
}

function setCachedPlaylist(key: string, body: string): void {
  if (playlistCache.size >= PLAYLIST_CACHE_MAX) {
    const oldest = playlistCache.keys().next().value;
    if (oldest) playlistCache.delete(oldest);
  }
  playlistCache.set(key, { body, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
}

function rememberHostUa(host: string, profile: UaProfile): void {
  if (!host) return;
  if (hostPreferredUa.size >= UA_HOST_CACHE_MAX && !hostPreferredUa.has(host)) {
    const oldest = hostPreferredUa.keys().next().value;
    if (oldest) hostPreferredUa.delete(oldest);
  }
  hostPreferredUa.set(host, profile);
}

function getUaString(profile: UaProfile): string {
  if (profile === 'vlc') return VLC_USER_AGENT;
  if (profile === 'iptv') return IPTV_USER_AGENT;
  if (profile === 'lavf') return LAVF_USER_AGENT;
  if (profile === 'browser') return BROWSER_USER_AGENT;
  return PLAYER_USER_AGENT;
}

function getVariantCodecTier(infLine: string): number {
  const codecsMatch = infLine.match(/(?:^|,)CODECS=(?:"([^"]*)"|([^,\s]*))/i);
  const nameMatch = infLine.match(/(?:^|,)(?:NAME|VIDEO)=(?:"([^"]*)"|([^,\s]*))/i);
  const resMatch = infLine.match(/RESOLUTION=\s*(\d+)x(\d+)/i);
  const width = resMatch ? Number(resMatch[1]) : 0;
  const height = resMatch ? Number(resMatch[2]) : 0;
  const codecText = `${codecsMatch?.[1] || codecsMatch?.[2] || ''} ${nameMatch?.[1] || nameMatch?.[2] || ''}`.toLowerCase();

  const hasHardVideoCodec =
    /(?:^|[^a-z0-9])(hev1|hevc|h\.?265|x265|dvh1|dvhe|av01|vp09|vp9)(?:$|[^a-z0-9])/i.test(codecText);
  const hasHvc1 = /(?:^|[^a-z0-9])hvc1(?:$|[^a-z0-9])/i.test(codecText);
  const hasH264 = /(?:^|[^a-z0-9])(avc1|avc3|h\.?264|x264)(?:$|[^a-z0-9])/i.test(codecText);
  const isUntaggedUhd =
    width >= 3840 ||
    height >= 2160 ||
    /(?:^|[^a-z0-9])(4k|uhd|2160p?)(?:$|[^a-z0-9])/i.test(codecText);
  const hasExplicitRes = width > 0 || height > 0;
  const isFhdOrHigher = width >= 1920 || height >= 1080;
  const isHdOrHigher = width >= 1280 || height >= 720;

  // Tier 0: Low SD (<720p) — never override any crisp HD/FHD/4K variant
  if (hasExplicitRes && !isHdOrHigher) return 0;
  // Tier 6: Explicit H.264/AVC at 1080p/4K — sharpest universal picture+sound
  if (!hasHardVideoCodec && hasH264 && isFhdOrHigher) return 6;
  // Tier 5: Untagged 1080p — never downgrade crisp Full HD to 720p or SD
  if (!hasHardVideoCodec && !hasHvc1 && !isUntaggedUhd && isFhdOrHigher) return 5;
  // Tier 4: hvc1 1080p+/4K OR untagged 4K/UHD
  if (!hasHardVideoCodec && (hasHvc1 || isUntaggedUhd) && (isFhdOrHigher || isUntaggedUhd)) return 4;
  // Tier 3: Explicit H.264/AVC at 720p or unknown resolution
  if (!hasHardVideoCodec && hasH264) return 3;
  // Tier 2: Untagged or hvc1 at 720p
  if (!hasHardVideoCodec && isHdOrHigher) return 2;
  // Tier 1: Unknown-res untagged OR hev1/generic HEVC/Dolby Vision/AV1/VP9
  return 1;
}

function scoreStreamVariant(infLine: string): { tier: number; quality: number } {
  const resMatch = infLine.match(/RESOLUTION=\s*(\d+)x(\d+)/i);
  const bwMatch = infLine.match(/(?:^|,)BANDWIDTH=\s*(\d+)/i);
  const avgBwMatch = infLine.match(/(?:^|,)AVERAGE-BANDWIDTH=\s*(\d+)/i);
  const pixels = resMatch ? Number(resMatch[1]) * Number(resMatch[2]) : 0;
  const bandwidth = bwMatch ? Number(bwMatch[1]) : avgBwMatch ? Number(avgBwMatch[1]) : 0;
  const quality = pixels > 0 ? pixels * 1000000 + bandwidth : bandwidth;
  return { tier: getVariantCodecTier(infLine), quality };
}

function sortMasterVariantsHighestFirst(lines: string[], lockTopVariant = true): string[] {
  if (!lines.some((l) => l.trimStart().startsWith('#EXT-X-STREAM-INF:'))) {
    return lines;
  }

  const headerLines: string[] = [];
  const variants: { tier: number; quality: number; block: string[] }[] = [];
  const trailingLines: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trimStart();
    if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
      const { tier, quality } = scoreStreamVariant(trimmed);
      const block = [lines[i]];
      i += 1;
      while (i < lines.length) {
        const nextTrimmed = lines[i].trim();
        block.push(lines[i]);
        i += 1;
        if (nextTrimmed && !nextTrimmed.startsWith('#')) break;
      }
      variants.push({ tier, quality, block });
    } else if (variants.length === 0) {
      headerLines.push(lines[i]);
      i += 1;
    } else {
      trailingLines.push(lines[i]);
      i += 1;
    }
  }

  if (variants.length <= 1) return lines;
  variants.sort((a, b) => (b.tier !== a.tier ? b.tier - a.tier : b.quality - a.quality));
  const hdOrBetter = variants.filter((v) => v.tier > 0);
  const crispPool = hdOrBetter.length > 0 ? hdOrBetter : variants;
  const selected = lockTopVariant ? [crispPool[0]] : crispPool;
  return [...headerLines, ...selected.flatMap((v) => v.block), ...trailingLines];
}

export type DirectSegmentMode = 'none' | 'all' | 'https';

function buildProxyUrl(
  absUrl: string,
  options: { allowAllVariants?: boolean; directMode?: DirectSegmentMode } = {}
): string {
  const params = [`url=${encodeURIComponent(absUrl)}`];
  if (options.allowAllVariants) params.push('all=1');
  if (options.directMode === 'all') params.push('direct=1');
  else if (options.directMode === 'https') params.push('direct=https');
  return `/api/stream-proxy?${params.join('&')}`;
}

export function rewriteM3u8Playlist(
  playlistText: string,
  baseForRelative: string,
  lockTopVariant = true,
  directMode: DirectSegmentMode = 'none'
): string {
  const isMaster = /#EXT-X-STREAM-INF:/i.test(playlistText);
  const rawLines = playlistText.split(/\r?\n/);
  let nextLineIsVariantPlaylist = false;

  const shouldUseDirect = (absUrl: string): boolean => {
    if (directMode === 'all') return true;
    if (directMode === 'https' && absUrl.toLowerCase().startsWith('https://')) return true;
    return false;
  };

  const rewrittenLines = rawLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
        nextLineIsVariantPlaylist = true;
      }
      const isMediaPlaylistTag =
        trimmed.startsWith('#EXT-X-MEDIA:') || trimmed.startsWith('#EXT-X-I-FRAME-STREAM-INF:');
      return trimmed.replace(/URI=(["']?)([^"'\s,]+)\1/g, (_match, quote: string, uri: string) => {
        try {
          const abs = new URL(uri, baseForRelative).href;
          // Keep sub-playlists proxied (only ~2KB) so quality lock stays enforced;
          // allow keys/maps/media segments to go direct when safe.
          if (isMaster && isMediaPlaylistTag) {
            return `URI=${quote}${buildProxyUrl(abs, {
              allowAllVariants: !lockTopVariant,
              directMode,
            })}${quote}`;
          }
          if (shouldUseDirect(abs)) {
            return `URI=${quote}${abs}${quote}`;
          }
          return `URI=${quote}${buildProxyUrl(abs)}${quote}`;
        } catch {
          return `URI=${quote}${uri}${quote}`;
        }
      });
    }
    try {
      const pipeIdx = trimmed.indexOf('|');
      const cleanedTarget = (pipeIdx > 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
      const abs = new URL(cleanedTarget, baseForRelative).href;
      const isVariantUrl = nextLineIsVariantPlaylist || (isMaster && /\.m3u8?(?:\?|$)/i.test(abs));
      nextLineIsVariantPlaylist = false;

      if (isVariantUrl) {
        return buildProxyUrl(abs, {
          allowAllVariants: !lockTopVariant,
          directMode,
        });
      }
      if (shouldUseDirect(abs)) {
        return abs;
      }
      return buildProxyUrl(abs);
    } catch {
      nextLineIsVariantPlaylist = false;
      return line;
    }
  });
  return sortMasterVariantsHighestFirst(rewrittenLines, lockTopVariant).join('\n');
}

function startsWithExtM3u(chunk: Uint8Array): boolean {
  const sample = Buffer.from(chunk.subarray(0, 64))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return sample.startsWith('#EXTM3U');
}

function buildUpstreamOrigin(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
}

function isMasterPlaylistText(playlistText: string): boolean {
  return /#EXT-X-STREAM-INF:/i.test(playlistText);
}

function hasPerRequestStreamToken(playlistText: string): boolean {
  return /\/hlsr\/|[?&](?:token|sig|signature|expires|auth|wmsAuthSign|t|hash|key|s|mac|sess|play_token|e|st|k)=/i.test(
    playlistText
  );
}

export async function handleStreamProxyRequest(
  rawUrl: string,
  options: {
    method?: string;
    rangeHeader?: string;
    allowAllVariants?: boolean;
    directMode?: DirectSegmentMode;
    onClose?: (listener: () => void) => void;
    res: ServerResponse;
  }
): Promise<void> {
  const {
    method = 'GET',
    rangeHeader,
    allowAllVariants = false,
    directMode = 'none',
    onClose,
    res,
  } = options;
  const cacheKey = `${rawUrl}|${allowAllVariants ? 'all' : 'top'}|${directMode}`;
  const lockTopVariant = !allowAllVariants;
  res.setHeader('X-Rebin-Proxy', '1');

  try {
    if (method === 'GET' && !rangeHeader) {
      const cached = getCachedPlaylist(cacheKey);
      if (cached !== null) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=10');
        res.end(cached);
        return;
      }
    }

    let requestHost = '';
    let requestOrigin: string | undefined;
    try {
      const parsed = new URL(rawUrl);
      requestHost = parsed.host.toLowerCase();
      requestOrigin = parsed.origin;
    } catch {
      // handled by safeFetchPublic
    }

    const preferredUa = requestHost ? hostPreferredUa.get(requestHost) : undefined;
    const candidates: UaProfile[] = preferredUa
      ? [preferredUa, ...UA_ORDER.filter((u) => u !== preferredUa)]
      : UA_ORDER;

    const buildHeaders = (profile: UaProfile, origin?: string): Record<string, string> => ({
      'User-Agent': getUaString(profile),
      Accept: '*/*',
      ...(profile === 'browser' && origin ? { Referer: `${origin}/`, Origin: origin } : {}),
      ...(rangeHeader ? { Range: rangeHeader } : {}),
    });

    if (!validateStreamUrlSyntax(rawUrl)) {
      res.statusCode = 400;
      res.end('Invalid stream URL');
      return;
    }

    const lowerReqPath = rawUrl.split('?')[0].toLowerCase();
    const isLikelyBinarySegmentReq =
      lowerReqPath.endsWith('.ts') ||
      lowerReqPath.endsWith('.m4s') ||
      lowerReqPath.endsWith('.aac') ||
      lowerReqPath.endsWith('.mp4');

    // Never retry alternate User-Agents on 429 (rate-limit) or 5xx — parallel retries worsen IP bans.
    // On binary segments, 404 means the segment expired/vanished so retrying wastes time.
    const shouldRetryStatus = (status: number) =>
      status === 400 ||
      status === 401 ||
      status === 403 ||
      status === 405 ||
      status === 406 ||
      (!isLikelyBinarySegmentReq && status === 404);

    // Hedged fetch:
    // - Healthy fast channels send ONLY 1 request.
    // - If primary UA rejects immediately (400/401/403/405/406/playlist-404), try up to 2 backup UAs sequentially.
    // - If primary UA hangs silently past 1.6s (UA tarpit), launch 1 single backup UA alongside it and take the winner.
    const backupProfiles = candidates.slice(1, 3);
    const primaryCtrl = new AbortController();
    const backupCtrl = new AbortController();
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    let settledWinner = false;
    let winnerProfile: UaProfile | null = null;
    let fetched: { response: globalThis.Response; finalUrl: URL } | null = null;

    const tryProfile = async (
      profile: UaProfile,
      timeoutMs: number,
      signal: AbortSignal,
      originOverride?: string
    ) => {
      try {
        return await safeFetchPublic(rawUrl, {
          headers: buildHeaders(profile, originOverride ?? requestOrigin),
          timeoutMs,
          signal,
        });
      } catch {
        return null;
      }
    };

    const primaryPromise = tryProfile(candidates[0], 5200, primaryCtrl.signal).then((attempt) => ({
      profile: candidates[0],
      attempt,
    }));

    const startHedge = () =>
      backupProfiles[0]
        ? new Promise<{ profile: UaProfile; attempt: { response: globalThis.Response; finalUrl: URL } | null }>(
            (resolve) => {
              hedgeTimer = setTimeout(() => {
                if (settledWinner) {
                  resolve({ profile: backupProfiles[0], attempt: null });
                  return;
                }
                void tryProfile(backupProfiles[0], 3400, backupCtrl.signal).then((attempt) => {
                  resolve({ profile: backupProfiles[0], attempt });
                });
              }, 1600);
            }
          )
        : null;

    const hedgePromise = startHedge();
    const firstResult = hedgePromise
      ? await Promise.race([
          primaryPromise.then((r) => ({ src: 'primary' as const, r })),
          hedgePromise.then((r) => ({ src: 'hedge' as const, r })),
        ])
      : { src: 'primary' as const, r: await primaryPromise };

    if (firstResult.r.attempt && (firstResult.r.attempt.response.ok || firstResult.r.attempt.response.status === 206)) {
      settledWinner = true;
      if (hedgeTimer) clearTimeout(hedgeTimer);
      if (firstResult.src === 'primary') backupCtrl.abort();
      else primaryCtrl.abort();
      fetched = firstResult.r.attempt;
      winnerProfile = firstResult.r.profile;
    } else if (hedgePromise && firstResult.src === 'hedge' && !settledWinner) {
      // Hedge finished first without success (or aborted); wait for primary
      const primaryRes = await primaryPromise;
      if (primaryRes.attempt && (primaryRes.attempt.response.ok || primaryRes.attempt.response.status === 206)) {
        await firstResult.r.attempt?.response.body?.cancel().catch(() => {});
        settledWinner = true;
        fetched = primaryRes.attempt;
        winnerProfile = primaryRes.profile;
      } else {
        if (primaryRes.attempt && firstResult.r.attempt) {
          await firstResult.r.attempt.response.body?.cancel().catch(() => {});
        }
        fetched = primaryRes.attempt ?? firstResult.r.attempt;
      }
    } else {
      // Primary finished first without ok/206
      if (hedgeTimer) clearTimeout(hedgeTimer);
      const primaryAttempt = firstResult.r.attempt;
      fetched = primaryAttempt;
      if (!primaryAttempt || shouldRetryStatus(primaryAttempt.response.status)) {
        const origin =
          (primaryAttempt ? buildUpstreamOrigin(primaryAttempt.finalUrl.href) : undefined) || requestOrigin;
        for (const profile of backupProfiles) {
          if (backupCtrl.signal.aborted) break;
          const retryAttempt = await tryProfile(profile, 2600, backupCtrl.signal, origin);
          if (retryAttempt && (retryAttempt.response.ok || retryAttempt.response.status === 206)) {
            await fetched?.response.body?.cancel().catch(() => {});
            fetched = retryAttempt;
            winnerProfile = profile;
            break;
          }
          if (retryAttempt) {
            await retryAttempt.response.body?.cancel().catch(() => {});
            // Stop immediately if upstream rate-limits or returns 5xx
            if (!shouldRetryStatus(retryAttempt.response.status)) break;
          }
        }
      }
      if (!winnerProfile) {
        backupCtrl.abort();
      }
    }

    if (winnerProfile && fetched) {
      if (requestHost) rememberHostUa(requestHost, winnerProfile);
      rememberHostUa(fetched.finalUrl.host.toLowerCase(), winnerProfile);
    }

    if (!fetched) {
      res.statusCode = 504;
      res.end('Upstream timeout or unreachable');
      return;
    }

    const { response: upstream, finalUrl: safeUrl } = fetched;
    if (!upstream.ok && upstream.status !== 206) {
      res.statusCode = upstream.status;
      res.end('Upstream error');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const lowerType = contentType.toLowerCase();
    const lowerPath = safeUrl.pathname.toLowerCase();
    const definitelyPlaylist =
      lowerPath.endsWith('.m3u8') ||
      lowerPath.endsWith('.m3u') ||
      lowerType.includes('mpegurl') ||
      lowerType.includes('m3u8');
    const definitelyBinaryMedia =
      lowerType.startsWith('video/') ||
      lowerType.startsWith('audio/') ||
      lowerPath.endsWith('.ts') ||
      lowerPath.endsWith('.mp4') ||
      lowerPath.endsWith('.m4v') ||
      lowerPath.endsWith('.webm') ||
      lowerPath.endsWith('.m4s') ||
      lowerPath.endsWith('.aac') ||
      lowerPath.endsWith('.mp3') ||
      lowerPath.endsWith('.m4a') ||
      lowerPath.endsWith('.mkv') ||
      lowerPath.endsWith('.mov') ||
      lowerPath.endsWith('.flv') ||
      lowerPath.endsWith('.ogv');

    if (definitelyPlaylist) {
      const playlistText = await upstream.text();
      const normalizedStart = playlistText.replace(/^\uFEFF/, '').trimStart();
      if (!normalizedStart.startsWith('#EXTM3U')) {
        res.statusCode = 415;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('URL did not return a valid HLS playlist');
        return;
      }
      const rewritten = rewriteM3u8Playlist(playlistText, safeUrl.href, lockTopVariant, directMode);
      const hasPerRequestToken = hasPerRequestStreamToken(rewritten);
      const canCachePlaylist =
        isMasterPlaylistText(rewritten) && !hasPerRequestToken;
      if (method === 'GET' && !rangeHeader && canCachePlaylist) {
        setCachedPlaylist(cacheKey, rewritten);
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader(
        'Cache-Control',
        canCachePlaylist ? 'public, max-age=0, s-maxage=10' : 'no-cache, no-store'
      );
      res.end(rewritten);
      return;
    }

    const contentLength = upstream.headers.get('content-length');
    const isCacheableSegment =
      Boolean(contentLength) &&
      (lowerPath.endsWith('.ts') || lowerPath.endsWith('.m4s') || lowerPath.endsWith('.aac'));

    if (method === 'HEAD' || !upstream.body) {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (isCacheableSegment) {
        res.setHeader('Cache-Control', 'public, max-age=20, s-maxage=45');
      }
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    let clientClosed = false;
    onClose?.(() => {
      clientClosed = true;
      void reader.cancel().catch(() => {});
    });

    // Fast-path: for known binary media (.ts/.m4s/.mp4/video/*), flush headers immediately
    // without blocking on reading the first chunk into memory first.
    if (definitelyBinaryMedia) {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader(
        'Cache-Control',
        isCacheableSegment ? 'public, max-age=20, s-maxage=45' : 'no-cache, no-transform'
      );
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      while (!clientClosed && !res.writableEnded) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && !clientClosed && !res.writableEnded) {
          res.write(Buffer.from(value));
        }
      }
      if (!res.writableEnded) {
        res.end();
      }
      return;
    }

    const first = await reader.read();
    if (first.done || !first.value) {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);
      res.end();
      return;
    }

    // Detect extensionless HLS playlists served as text/plain or octet-stream
    if (startsWithExtM3u(first.value)) {
      const chunks: Buffer[] = [Buffer.from(first.value)];
      let totalBytes = first.value.byteLength;
      while (totalBytes < MAX_PLAYLIST_BYTES) {
        const next = await reader.read();
        if (next.done || !next.value) break;
        totalBytes += next.value.byteLength;
        if (totalBytes <= MAX_PLAYLIST_BYTES) {
          chunks.push(Buffer.from(next.value));
        }
      }
      const playlistText = Buffer.concat(chunks).toString('utf8');
      const rewritten = rewriteM3u8Playlist(playlistText, safeUrl.href, lockTopVariant, directMode);
      const hasPerRequestToken = hasPerRequestStreamToken(rewritten);
      const canCachePlaylist =
        isMasterPlaylistText(rewritten) && !hasPerRequestToken;
      if (method === 'GET' && !rangeHeader && canCachePlaylist) {
        setCachedPlaylist(cacheKey, rewritten);
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader(
        'Cache-Control',
        canCachePlaylist ? 'public, max-age=0, s-maxage=10' : 'no-cache, no-store'
      );
      res.end(rewritten);
      return;
    }

    // Reject HTML webpages (e.g. play.php web players) instead of feeding HTML to <video>
    if (lowerType.includes('text/html') && !startsWithExtM3u(first.value)) {
      await reader.cancel().catch(() => {});
      res.statusCode = 415;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('URL returned an HTML webpage instead of a video stream');
      return;
    }

    res.statusCode = upstream.status;
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Cache-Control', isCacheableSegment ? 'public, max-age=20, s-maxage=45' : 'no-cache, no-transform');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    if (!res.writableEnded && !clientClosed) {
      res.write(Buffer.from(first.value));
    }

    while (!clientClosed && !res.writableEnded) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !clientClosed && !res.writableEnded) {
        res.write(Buffer.from(value));
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  } catch {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end('Stream proxy error');
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
