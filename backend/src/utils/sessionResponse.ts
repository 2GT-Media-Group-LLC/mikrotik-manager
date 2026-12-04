/**
 * The token and user returned by every sign-in: password, two-factor and SSO.
 */
import { signToken } from '../middleware/auth';
import { loadSiteRoles } from './siteRoles';
import { queryOne } from '../config/database';

export async function sessionResponse(user: {
  id: number; username: string; role: string; must_change_password?: boolean; session_version?: number;
}) {
  const mustChange = !!user.must_change_password;
  const token = signToken({
    userId: user.id, username: user.username, role: user.role, sv: user.session_version ?? 0,
    ...(mustChange ? { mustChangePassword: true } : {}),
  });
  // Site roles with the session, so the interface is right from its first
  // render rather than after it next asks (P1-7). Never put in the token.
  // Including those reached through groups (#306); an account limited to an
  // empty group gets {} (nothing), not fleet-wide access.
  let siteRoles = (await loadSiteRoles(user.id).catch(() => null)) ?? undefined;
  // A topology viewer (D85) is a viewer everywhere; the interface shows it only the map.
  const topologyOnly = !!(await queryOne<{ topology_only: boolean }>(
    `SELECT topology_only FROM users WHERE id = $1`, [user.id]).catch(() => null))?.topology_only;
  if (topologyOnly && siteRoles) siteRoles = Object.fromEntries(Object.keys(siteRoles).map((id) => [id, 'viewer']));
  return {
    token,
    user: {
      id: user.id, username: user.username, role: topologyOnly ? 'viewer' : user.role, must_change_password: mustChange,
      ...(siteRoles ? { siteRoles } : {}), ...(topologyOnly ? { topologyOnly: true } : {}),
    },
  };
}
