import { useQuery } from '@tanstack/react-query';
import { clientsApi } from '../services/api';

export const clientBlockKey = (mac: string) => ['client-block', mac];

/** Whether a client is blocked, and where it could be. */
export function useClientBlock(mac: string, enabled = true) {
  return useQuery({ queryKey: clientBlockKey(mac), queryFn: () => clientsApi.getBlock(mac).then((r) => r.data), staleTime: 30_000, enabled });
}
