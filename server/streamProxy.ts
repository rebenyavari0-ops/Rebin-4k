import type { ServerResponse } from 'node:http';
import { safeFetchPublic } from './security.ts';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;

export function rewriteM3u8Playlist(playlistText: string, baseForRelative: string): string {
  return playlistText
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
}

function startsWithExtM3u(chunk: Uint8Array): boolean {
  const sample = Buffer.from(chunk.subarray(0, 64))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return sample.startsWith('#EXTM3U');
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
    const fetched = await safeFetchPublic(rawUrl, {
      headers: {
        'User-Agent': 'Rebin4K-Player/1.0',
        Accept: '*/*',
        ...(rangeHeader ? { Range: rangeHeader } : {}),
      },
      timeoutMs: 15000,
    });

    if (!fetched) {
      res.statusCode = 400;
      res.end('Invalid stream URL');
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
      lowerPath.endsWith('.webm') ||
      lowerPath.endsWith('.m4s');

    if (definitelyPlaylist) {
      const playlistText = await upstream.text();
      const rewritten = rewriteM3u8Playlist(playlistText, safeUrl.href);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(rewritten);
      return;
    }

    if (method === 'HEAD' || !upstream.body) {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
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
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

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
