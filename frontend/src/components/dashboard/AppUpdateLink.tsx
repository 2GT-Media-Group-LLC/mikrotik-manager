import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { settingsApi, systemApi } from '../../services/api';

/** An "i" while a newer MikroMan is out, linking to that release. */
export default function AppUpdateLink() {
  // Skipped outright in Local-Only Mode. The server would refuse to contact
  // GitHub anyway; not asking at all keeps the dashboard from implying a check
  // happened.
  const { data: settings } = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    staleTime: 300_000,
  });
  const { data: version } = useQuery({
    queryKey: ['version-check'],
    queryFn: () => systemApi.versionCheck().then((r) => r.data),
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    enabled: settings !== undefined && settings['update_check_enabled'] !== false,
  });
  if (!version?.update_available || !version.latest) return null;
  const text = `MikroMan ${version.latest} is available. You're on ${version.current}.`;
  return (
    // The release itself: GitHub's "latest" is always the stable one, which is older than a beta.
    <a href={`https://github.com/2GT-Media-Group-LLC/mikrotik-manager/releases/tag/v${version.latest}`}
      target="_blank" rel="noreferrer" title={text} aria-label={`${text} Release notes`}
      className="flex size-8 shrink-0 items-center justify-center rounded-md text-accent hover:bg-surface-3 [@media(pointer:coarse)]:size-11">
      <Info className="size-4" aria-hidden="true" />
    </a>
  );
}
