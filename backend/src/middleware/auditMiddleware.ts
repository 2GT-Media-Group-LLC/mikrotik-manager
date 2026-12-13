import { Request, Response, NextFunction } from 'express';
import { query } from '../config/database';
import { verifyToken } from './auth';
import { logSafe } from '../utils/logSafe';
import { outsidePreview } from '../utils/previewContext';

function extractEntity(path: string): { entityType: string | null; entityId: number | null } {
  // e.g. /api/devices/42/interfaces → 'device', 42
  const segments = path.replace(/^\/api\//, '').split('/');
  const resourceMap: Record<string, string> = {
    devices: 'device',
    backups: 'backup',
    clients: 'client',
    events: 'event',
    settings: 'settings',
    alerts: 'alert',
    topology: 'topology',
    wireless: 'wireless',
    'network-services': 'network_services',
    'credential-presets': 'credential_preset',
    'audit-log': 'audit_log',
    'ssh-keys': 'ssh_keys',
    'device-certs': 'device_cert',
    users: 'user',
    'floor-plans': 'floor_plan',
  };
  const entityType = resourceMap[segments[0]] ?? segments[0] ?? null;
  const idRaw = segments[1];
  const entityId = idRaw && /^\d+$/.test(idRaw) ? parseInt(idRaw, 10) : null;
  return { entityType, entityId };
}

function extractUser(req: Request): { userId: number | null; username: string | null } {
  if (req.user) return { userId: req.user.userId, username: req.user.username };
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = verifyToken(authHeader.slice(7));
      return { userId: payload.userId, username: payload.username };
    } catch { /* expired/invalid — record as anonymous */ }
  }
  return { userId: null, username: null };
}

export function auditMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  // Captured now, not in 'finish'. By the time the response finishes, Express
  // has rewritten req.path to be relative to the router that handled it, so
  // POST /api/devices/8/sync was recorded as "/8/sync" with no entity type.
  const fullPath = (req.originalUrl || req.url).split('?')[0];

  res.on('finish', () => {
    // The MCP connector records each tool it runs itself (services/mcp/tools.ts);
    // its protocol requests (initialize, tools/list) change nothing. A refused
    // one (401, 403, 429, 503) is still recorded here.
    if (fullPath === '/api/mcp' && res.statusCode < 400) return;
    // Likewise each OpenAPI review call (routes/review.ts), success or not.
    if (res.locals.reviewAudited) return;
    const { entityType, entityId } = extractEntity(fullPath);
    const { userId, username } = extractUser(req);
    // A "Review changes" preview (#255) applied nothing; say so in the log.
    const summary = `${req.get('x-preview-changes') === '1' ? 'PREVIEW ' : ''}${req.method} ${fullPath}`;
    const ip = (req.ip ?? '').replace(/^::ffff:/, '');

    outsidePreview(() => query(
      `INSERT INTO audit_log (user_id, username, method, path, entity_type, entity_id, summary, ip_address, status_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [userId, username?.slice(0, 150) ?? null, req.method, fullPath, entityType, entityId, summary, ip, res.statusCode]
    )).catch((err) => {
      // A failed insert is a write with no audit trail, so it must at least be
      // visible. It used to be swallowed: long API token names overflowed the
      // username column and those writes went unrecorded without a trace.
      console.error(`[audit] could not record ${logSafe(summary)}: ${logSafe((err as Error).message)}`);
    });
  });

  next();
}
