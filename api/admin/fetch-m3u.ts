import type { ServerResponse } from 'node:http';
import { parseM3uContent } from '../../server/m3u.ts';
import { safeFetchPublic } from '../../server/security.ts';
import { readJsonBody, requireFirebaseAdmin, sendJson, type VercelNodeRequest } from '../_utils.ts';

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
    const m3uUrl = typeof body.m3uUrl === 'string' ? body.m3uUrl : '';
    const m3uContent = typeof body.m3uContent === 'string' ? body.m3uContent : '';

    let rawText = m3uContent;
    if (!rawText && m3uUrl.trim()) {
      const fetched = await safeFetchPublic(m3uUrl, { timeoutMs: 12000 });
      if (!fetched) {
        sendJson(res, 400, { error: 'بەستەری M3U ڕێگەپێنەدراوە یان نادروستە.' });
        return;
      }
      if (!fetched.response.ok) {
        sendJson(res, 400, { error: 'نەتوانرا لیستی M3U دابگیرێت.' });
        return;
      }
      rawText = await fetched.response.text();
    }

    if (!rawText.trim()) {
      sendJson(res, 400, { error: 'تکایە بەستەری M3U یان ناوەڕۆکی M3U بنووسە.' });
      return;
    }

    const parsed = parseM3uContent(rawText).slice(0, 150);
    if (parsed.length === 0) {
      sendJson(res, 400, { error: 'هیچ کەناڵێکی دروست لە لیستی M3U نەدۆزرایەوە.' });
      return;
    }

    sendJson(res, 200, { items: parsed });
  } catch {
    sendJson(res, 500, { error: 'هەڵە ڕوویدا لە خوێندنەوەی لیستی M3U.' });
  }
}
