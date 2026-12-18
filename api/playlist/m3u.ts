import type { ServerResponse } from 'node:http';
import { parseM3uContent } from '../../server/m3u.ts';
import { safeFetchPublic } from '../../server/security.ts';
import { readJsonBody, sendJson, type VercelNodeRequest } from '../_utils.ts';

export default async function handler(req: VercelNodeRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const body = await readJsonBody(req);
    const url = typeof body.url === 'string' ? body.url : '';
    const content = typeof body.content === 'string' ? body.content : '';
    let text = content;

    if (!text && url.trim()) {
      const fetched = await safeFetchPublic(url, { timeoutMs: 12000 });
      if (!fetched) {
        sendJson(res, 400, { error: 'بەستەری M3U نادروستە.' });
        return;
      }
      if (!fetched.response.ok) {
        sendJson(res, 400, { error: 'سێرڤەری M3U وەڵامی نەدایەوە.' });
        return;
      }
      text = await fetched.response.text();
    }

    const items = parseM3uContent(text).slice(0, 300);
    sendJson(res, 200, { items });
  } catch {
    sendJson(res, 500, { error: 'هەڵە لە خوێندنەوەی لیستی M3U.' });
  }
}
