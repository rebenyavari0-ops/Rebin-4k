import type { ServerResponse } from 'node:http';
import { safeFetchPublic } from './security.ts';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const VLC_USER_AGENT = 'VLC/3.0.20 LibVLC/3.0.20';

export function rewriteM3u8Playlist(playlistText: string, baseForRelative: string): string {
  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return trimmed.replace(/URI=(["'])([^"']+)\1/g, (_match, quote: string, uri: string) => {
          try {
            const abs = new URL(uri, baseForRelative).href;
            return `URI=${quote}/api/stream-proxy?url=${encodeURIComponent(abs)}${quote}`;
          } catch {
            return `URI=${quote}${uri}${quote}`;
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

export async function handleStreamProxyRequest(
  rawUrl: string,
  options: {
    method?: string;
    rangeHeader?: string;
    onClose?: (listener: () => void) => void;
    res: ServerResponse;
  }
): Promise<void> {
  const { method = 'GET', rangeHeader, onClose, res } = options;

  try {
    const baseHeaders: Record<string, string> = {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: '*/*',
      ...(rangeHeader ? { Range: rangeHeader } : {}),
    };

    let fetched = await safeFetchPublic(rawUrl, {
      headers: baseHeaders,
      timeoutMs: 10000,
    });

    if (!fetched) {
      res.statusCode = 400;
      res.end('Invalid stream URL');
      return;
    }

    // Retry once with VLC User-Agent + Referer if upstream rejects generic browser requests (common on IPTV panels)
    if (fetched.response.status === 403 || fetched.response.status === 406) {
      await fetched.response.body?.cancel().catch(() => {});
      const origin = buildUpstreamOrigin(fetched.finalUrl.href);
      const retryFetched = await safeFetchPublic(rawUrl, {
        headers: {
          'User-Agent': VLC_USER_AGENT,
          Accept: '*/*',
          ...(origin ? { Referer: `${origin}/`, Origin: origin } : {}),
          ...(rangeHeader ? { Range: rangeHeader } : {}),
        },
        timeoutMs: 10000,
      });
      if (retryFetched) {
        fetched = retryFetched;
      }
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
      lowerPath.endsWith('.webm') ||
      lowerPath.endsWith('.m4s') ||
      lowerPath.endsWith('.aac');

    if (definitelyPlaylist) {
      const playlistText = await upstream.text();
      const rewritten = rewriteM3u8Playlist(playlistText, safeUrl.href);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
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
        res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=30');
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

    const first = await reader.read();
    if (first.done || !first.value) {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);
      res.end();
      return;
    }

    // Detect extensionless HLS playlists served as text/plain or octet-stream
    if (!definitelyBinaryMedia && startsWithExtM3u(first.value)) {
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
      const rewritten = rewriteM3u8Playlist(playlistText, safeUrl.href);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(rewritten);
      return;
    }

    res.statusCode = upstream.status;
    res.setHeader('Content-Type', contentType);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (isCacheableSegment) {
      res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=30');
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
