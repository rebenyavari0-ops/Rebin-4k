import type { ServerResponse } from 'node:http';
import { requireFirebaseAdmin, sendJson, type VercelNodeRequest } from '../_utils.ts';

export default async function handler(req: VercelNodeRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const admin = await requireFirebaseAdmin(req);
  if (!admin) {
    sendJson(res, 401, { error: 'دەسەڵاتی چوونەژوورەوەت نییە. تکایە دووبارە بچۆرە ژوورەوە.' });
    return;
  }

  sendJson(res, 200, {
    categories: [],
    channels: [],
    stats: {
      activeTotal: 0,
      byChannel: {},
      sessions: [],
      todayViews: 0,
      totalViews: 0,
      last7Days: [],
      todayByChannel: {},
      recentEvents: [],
    },
  });
}
