import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { devicesApi, networkServicesApi, type ClientDetail } from '../../services/api';
import type { Device } from '../../types';
import { limitDeviceFor } from '../../utils/clientLimit';
import { apiErrorMessage } from '../../utils/apiError';

/**
 * The client's DHCP lease on the router it goes through, next to its address
 * (#555): static, or dynamic with a Make static button that keeps the address.
 * Nothing when the router has no lease for it.
 */
export default function ClientLeaseStatus({ client, canWrite }: {
  client: Pick<ClientDetail, 'device_id' | 'device_type' | 'path' | 'ip_address' | 'mac_address'>;
  canWrite: boolean;
}) {
  const qc = useQueryClient();
  const { data: devices = [] } = useQuery({ queryKey: ['devices'], queryFn: () => devicesApi.list().then((r) => r.data), staleTime: 60_000 });
  const routerId = limitDeviceFor(client, devices as Device[]);
  const router = (devices as Device[]).find((d) => d.id === routerId);
  const { data: leases } = useQuery({
    queryKey: ['ns-leases', routerId, 'ipv4'],
    queryFn: () => networkServicesApi.getLeases(routerId!, 'ipv4').then((r) => r.data),
    enabled: routerId != null && router?.device_type === 'router',
    staleTime: 30_000,
  });
  const mac = client.mac_address.toUpperCase();
  const lease = leases?.find((l) => String(l['mac-address'] ?? '').toUpperCase() === mac
    && (l['address'] === client.ip_address || l['active-address'] === client.ip_address));
  const makeStatic = useMutation({
    mutationFn: () => networkServicesApi.makeLeaseStatic(routerId!, String(lease!['.id']), 'ipv4'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ns-leases', routerId, 'ipv4'] }),
  });
  if (!lease || !router) return null;

  if (lease['dynamic'] !== 'true') {
    return (
      <span className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300"
        title={`A static DHCP lease on ${router.name}: the client always gets this address`}>
        <Pin className="w-3 h-3" />Static lease
      </span>
    );
  }
  return (
    <span className="ml-2 inline-flex items-center gap-1.5 text-[10px] text-gray-500 dark:text-slate-400">
      <span title={`A dynamic DHCP lease on ${router.name}: the address can change`}>Dynamic lease</span>
      {canWrite && (
        <button type="button" onClick={() => makeStatic.mutate()} disabled={makeStatic.isPending}
          title={`Keep ${client.ip_address} for this client: a static lease on ${router.name}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-gray-300 dark:border-slate-600 font-medium text-gray-700 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50">
          <Pin className="w-3 h-3" />{makeStatic.isPending ? 'Making static…' : 'Make static'}
        </button>
      )}
      {makeStatic.isError && <span className="text-red-500">{apiErrorMessage(makeStatic.error)}</span>}
    </span>
  );
}
