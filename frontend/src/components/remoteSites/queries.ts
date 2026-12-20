import { useQuery } from '@tanstack/react-query';
import { remoteSitesApi } from '../../services/api';

/**
 * The remote sites' queries and mutations (#567). Every key is under
 * REMOTE_SITES_KEY, so invalidating it after a write refreshes the list and
 * every status shown.
 */
export const REMOTE_SITES_KEY = ['remote-sites'] as const;
/** Every listed site's status, in one request (the Remote sites card). */
export const STATUSES_KEY = ['remote-sites', 'statuses'] as const;
/** One site's status, read from its hub now (the wizard's handshake step). */
export const statusKey = (id: number) => ['remote-sites', 'status', id] as const;
/** The wizard's writes; the dialog warns before closing while one runs. */
export const CREATE_MUTATION_KEY = ['remote-sites', 'create'] as const;
export const ADD_MUTATION_KEY = ['remote-sites', 'add'] as const;

/** How often the wizard asks for the site's handshake while its step is open. */
export const STATUS_POLL_MS = 5000;
/** How often the list asks for every site's status: the server reads each hub once and keeps that for 30 seconds. */
export const STATUSES_POLL_MS = 60_000;

/** The sites the account can see. */
export function useRemoteSites() {
  return useQuery({
    queryKey: REMOTE_SITES_KEY,
    queryFn: () => remoteSitesApi.list().then((r) => r.data),
    staleTime: 30_000,
  });
}

/** One site's status, read from its hub; `poll` asks again every few seconds while the caller is shown. */
export function useRemoteSiteStatus(id: number, poll: boolean) {
  return useQuery({
    queryKey: statusKey(id),
    queryFn: () => remoteSitesApi.status(id).then((r) => r.data),
    refetchInterval: poll ? STATUS_POLL_MS : false,
    retry: false,
  });
}

/**
 * Every listed site's status in one request, once a minute while `active`
 * (the list is on screen), and not while the browser tab is hidden.
 */
export function useRemoteSiteStatuses(active: boolean) {
  return useQuery({
    queryKey: STATUSES_KEY,
    queryFn: () => remoteSitesApi.statuses().then((r) => r.data),
    enabled: active,
    staleTime: 30_000,
    refetchInterval: active ? STATUSES_POLL_MS : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
}
