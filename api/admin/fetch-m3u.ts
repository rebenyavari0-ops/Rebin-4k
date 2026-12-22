import type { ServerResponse } from 'node:http';
import { parseM3uContent } from '../../server/m3u.ts';
import { safeFetchPublic } from '../../server/security.ts';
import { readJsonBody, requireFirebaseAdmin, sendJson, type VercelNodeRequest } from '../_utils.ts';

const M3U_USER_AGENTS = [
  'VLC/3.0.20 LibVLC/3.0.20',
  'Rebin4K-Player/1.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
];

export default async function handler(req: VercelNodeRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const admin = await requireFirebaseAdmin(req);
  if (!admin) {
    sendJson(res, 401, { error: 'دەسەڵاتی چوونەژوورەوەت نییە. تکایە دووبارە بچۆرە ژوورەوە.' });
    return;
  }

  try {
    const body = await readJsonBody(req);
    const m3uUrl = typeof body.m3uUrl === 'string' ? body.m3uUrl.replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim() : '';
    const m3uContent = typeof body.m3uContent === 'string' ? body.m3uContent : '';

    let rawText = m3uContent;
    if (!rawText && m3uUrl) {
      let fetched = null;
      for (const ua of M3U_USER_AGENTS) {
        const attempt = await safeFetchPublic(m3uUrl, {
          timeoutMs: 12000,
          headers: { 'User-Agent': ua, Accept: '*/*' },
        });
        if (!attempt) break;
        fetched = attempt;
        if (attempt.response.ok) break;
        if (attempt.response.status !== 403 && attempt.response.status !== 406) break;
        await attempt.response.body?.cancel().catch(() => {});
      }

      if (!fetched) {
        sendJson(res, 400, { error: 'بەستەری M3U ڕێگەپێنەدراوە یان نادروستە.' });
        return;
      }
      if (!fetched.response.ok) {
        sendJson(res, 400, { error: `نەتوانرا لیستی M3U دابگیرێت (کۆدی ${fetched.response.status}).` });
        return;
      }
      rawText = await fetched.response.text();
    }

    if (!rawText.trim()) {
      sendJson(res, 400, { error: 'تکایە بەستەری M3U یان ناوەڕۆکی M3U بنووسە.' });
      return;
    }

    const allParsed = parseM3uContent(rawText);
    if (allParsed.length === 0) {
      sendJson(res, 400, { error: 'هیچ کەناڵێکی دروست لە لیستی M3U نەدۆزرایەوە.' });
      return;
    }

    const maxImport = 290;
    const parsed = allParsed.slice(0, maxImport);

    sendJson(res, 200, {
      items: parsed,
      totalFound: allParsed.length,
      truncated: allParsed.length > maxImport,
    });
  } catch {
    sendJson(res, 500, { error: 'هەڵە ڕوویدا لە خوێندنەوەی لیستی M3U.' });
  }
}
