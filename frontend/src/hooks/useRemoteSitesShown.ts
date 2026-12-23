import { useQuery } from '@tanstack/react-query';
import { settingsApi } from '../services/api';
import { useIsFleetAdmin } from './useCanWrite';

/**
 * Whether this account is shown the remote sites (#707): fleet admins, and
 * the others only when the setting shares them. The server holds to the same.
 */
export function useRemoteSitesShown(): boolean {
  const fleetAdmin = useIsFleetAdmin();
  const { data } = useQuery({
    queryKey: ['settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    enabled: !fleetAdmin,
  });
  return fleetAdmin || (data as Record<string, unknown> | undefined)?.remote_site_shared === true;
}
