import type { ServerResponse } from 'node:http';
import { handleStreamProxyRequest } from '../server/streamProxy.ts';
import { getQueryParam, type VercelNodeRequest } from './_utils.ts';

export default async function handler(req: VercelNodeRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const rawUrl = getQueryParam(req, 'url');
  const allowAllVariants = getQueryParam(req, 'all') === '1';
  const rawDirect = getQueryParam(req, 'direct');
  const directMode =
    rawDirect === '1' || rawDirect === 'all'
      ? 'all'
      : rawDirect === 'https'
        ? 'https'
        : 'none';
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

  await handleStreamProxyRequest(rawUrl, {
    method: req.method,
    rangeHeader,
    allowAllVariants,
    directMode,
    onClose: (listener) => {
      res.on('close', () => {
        if (!res.writableEnded) {
          listener();
        }
      });
    },
    res,
  });
}
