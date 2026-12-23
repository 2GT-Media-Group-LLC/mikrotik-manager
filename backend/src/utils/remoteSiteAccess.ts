/**
 * Who sees the remote sites (#707): the hub, the tunnel addresses and how each
 * tunnel stands. They are how the manager itself gets in, not part of what a
 * site's own staff looks after, so only fleet admins do. A setting opens them
 * to the other accounts, each then held to its role and sites as elsewhere:
 * operators who connect sites themselves need it.
 */
import type { NextFunction, Request, Response } from 'express';
import { queryOne } from '../config/database';
import { isSiteScoped, type AuthPayload } from '../middleware/auth';

export const REMOTE_SITES_SHARED_KEY = 'remote_site_shared';

export async function mayUseRemoteSites(user: AuthPayload | undefined): Promise<boolean> {
  if (!user) return false;
  if (user.role === 'admin' && !isSiteScoped(user)) return true;
  const row = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [REMOTE_SITES_SHARED_KEY]);
  return row?.value === true;
}

/** In front of every remote site route. Unread, the setting counts as off. */
export async function requireRemoteSites(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (await mayUseRemoteSites(req.user).catch(() => false)) { next(); return; }
  res.status(403).json({ error: 'Remote sites are for fleet admins here. One can open them to other accounts under Settings → Polling → Remote Sites.', code: 'remote_sites_admin_only' });
}
