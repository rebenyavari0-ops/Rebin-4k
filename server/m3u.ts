import { validateStreamUrlSyntax } from './security.ts';

export interface ParsedPlaylistItem {
  name: string;
  streamUrl: string;
  logoUrl: string;
  groupTitle: string;
  streamType: 'live' | 'movie' | 'series';
}

export function parseM3uContent(content: string): ParsedPlaylistItem[] {
  const lines = content.split(/\r?\n/);
  const items: ParsedPlaylistItem[] = [];

  let pendingMeta: {
    name: string;
    logoUrl: string;
    groupTitle: string;
    streamType: 'live' | 'movie' | 'series';
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const commaIndex = line.lastIndexOf(',');
      const rawName = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : 'کەناڵی بێ ناو';
      const groupTitle = (groupMatch?.[1] || 'گشتی').trim();
      const logoUrl = (logoMatch?.[1] || '').trim();

      let streamType: 'live' | 'movie' | 'series' = 'live';
      const lowerGroup = groupTitle.toLowerCase();
      if (lowerGroup.includes('movie') || lowerGroup.includes('vod') || lowerGroup.includes('فیلم')) {
        streamType = 'movie';
      } else if (lowerGroup.includes('series') || lowerGroup.includes('زنجیرە')) {
        streamType = 'series';
      }

      pendingMeta = {
        name: rawName || 'کەناڵی بێ ناو',
        logoUrl: validateStreamUrlSyntax(logoUrl) ? logoUrl : '',
        groupTitle,
        streamType,
      };
    } else if (!line.startsWith('#')) {
      const validUrl = validateStreamUrlSyntax(line);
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
