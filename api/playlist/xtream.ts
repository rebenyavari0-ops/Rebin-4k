import type { ServerResponse } from 'node:http';
import { safeFetchPublic, validatePublicOutboundUrl, validateStreamUrlSyntax } from '../../server/security.ts';
import { readJsonBody, sendJson, type VercelNodeRequest } from '../_utils.ts';

export default async function handler(req: VercelNodeRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const body = await readJsonBody(req);
    const serverUrl = typeof body.serverUrl === 'string' ? body.serverUrl : '';
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!serverUrl || !username || !password) {
      sendJson(res, 400, { error: 'تکایە ناونیشانی سێرڤەر، ناوی بەکارهێنەر و وشەی نهێنی پڕبکەرەوە.' });
      return;
    }

    const safeBase = await validatePublicOutboundUrl(serverUrl);
    if (!safeBase) {
      sendJson(res, 400, { error: 'ناونیشانی سێرڤەری Xtream نادروستە.' });
      return;
    }

    const cleanBase = safeBase.origin;
    const authParams = `username=${encodeURIComponent(username.trim())}&password=${encodeURIComponent(password.trim())}`;

    const infoFetched = await safeFetchPublic(`${cleanBase}/player_api.php?${authParams}`, { timeoutMs: 10000 });
    if (!infoFetched || !infoFetched.response.ok) {
      sendJson(res, 400, { error: 'سێرڤەری Xtream پەیوەندی نەبەست.' });
      return;
    }

    const infoJson = (await infoFetched.response.json()) as {
      user_info?: { auth?: number; status?: string; exp_date?: string };
    };

    if (!infoJson?.user_info || Number(infoJson.user_info.auth) !== 1) {
      sendJson(res, 401, { error: 'هەژماری Xtream Codes هەڵەیە یان بەسەرچووە.' });
      return;
    }

    const [liveFetched, vodFetched] = await Promise.all([
      safeFetchPublic(`${cleanBase}/player_api.php?${authParams}&action=get_live_streams`, { timeoutMs: 12000 }),
      safeFetchPublic(`${cleanBase}/player_api.php?${authParams}&action=get_vod_streams`, { timeoutMs: 12000 }),
    ]);

    const liveList =
      liveFetched && liveFetched.response.ok
        ? ((await liveFetched.response.json()) as Array<Record<string, unknown>>)
        : [];
    const vodList =
      vodFetched && vodFetched.response.ok
        ? ((await vodFetched.response.json()) as Array<Record<string, unknown>>)
        : [];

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

    sendJson(res, 200, {
      userInfo: {
        status: infoJson.user_info.status || 'Active',
        expDate: infoJson.user_info.exp_date || null,
      },
      items,
    });
  } catch {
    sendJson(res, 500, { error: 'هەڵە لە پەیوەندیکردن بە Xtream Codes.' });
  }
}
