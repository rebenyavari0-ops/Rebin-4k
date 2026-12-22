import { validateStreamUrlSyntax } from './security.ts';

export interface ParsedPlaylistItem {
  name: string;
  streamUrl: string;
  logoUrl: string;
  groupTitle: string;
  streamType: 'live' | 'movie' | 'series';
}

function stripInvisibleAndPipe(raw: string): string {
  let cleaned = raw
    .replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .replace(/^["']+|["']+$/g, '');
  const pipeIdx = cleaned.indexOf('|');
  cleaned = (pipeIdx > 0 ? cleaned.slice(0, pipeIdx) : cleaned).trim();
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned.replace(/^HTTPS:\/\//i, (m) => m.toLowerCase()).replace(/^HTTP:\/\//i, (m) => m.toLowerCase());
  }
  if (/^([a-z0-9-]+(\.[a-z0-9-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(cleaned)) {
    return `http://${cleaned}`;
  }
  return cleaned;
}

function extractM3uAttr(line: string, attrName: string): string {
  const re = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s,]+))`, 'i');
  const m = line.match(re);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

export function parseM3uContent(content: string): ParsedPlaylistItem[] {
  const normalized = content.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  const items: ParsedPlaylistItem[] = [];

  let pendingMeta: {
    name: string;
    logoUrl: string;
    groupTitle: string;
    streamType: 'live' | 'movie' | 'series';
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const logoUrl = stripInvisibleAndPipe(extractM3uAttr(line, 'tvg-logo'));
      const groupTitle = extractM3uAttr(line, 'group-title') || 'کوردی';
      const commaIndex = line.lastIndexOf(',');
      const rawName = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : 'کەناڵی بێ ناو';

      let streamType: 'live' | 'movie' | 'series' = 'live';
      const lowerGroup = groupTitle.toLowerCase();
      if (lowerGroup.includes('movie') || lowerGroup.includes('vod') || lowerGroup.includes('فیلم')) {
        streamType = 'movie';
      } else if (lowerGroup.includes('series') || lowerGroup.includes('زنجیرە')) {
        streamType = 'series';
      }

      pendingMeta = {
        name: rawName || 'کەناڵی بێ ناو',
        logoUrl: logoUrl && validateStreamUrlSyntax(logoUrl) ? logoUrl : '',
        groupTitle,
        streamType,
      };
    } else if (!line.startsWith('#')) {
      const cleanedLine = stripInvisibleAndPipe(line);
      const validUrl = validateStreamUrlSyntax(cleanedLine);
      if (validUrl) {
        const lowerUrl = validUrl.href.toLowerCase();
        let streamType = pendingMeta?.streamType || 'live';
        if (lowerUrl.includes('/movie/')) streamType = 'movie';
        else if (lowerUrl.includes('/series/')) streamType = 'series';

        items.push({
          name: pendingMeta?.name || `کەناڵ ${items.length + 1}`,
          streamUrl: validUrl.href,
          logoUrl: pendingMeta?.logoUrl || '',
          groupTitle: pendingMeta?.groupTitle || 'کوردی',
          streamType,
        });
      }
      pendingMeta = null;
    }
  }

  return items;
}
