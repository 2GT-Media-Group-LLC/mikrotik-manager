import { useState, useRef, useEffect, useLayoutEffect, useId } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { Building2, ChevronDown, Check, Plus, Pencil, Globe, X, FolderOpen, Search } from 'lucide-react';
import clsx from 'clsx';
import { sitesApi, siteGroupsApi } from '../../services/api';
import { useSiteStore, scopeSwitch, type Site } from '../../store/siteStore';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useIsSiteScoped } from '../../hooks/useCanWrite';

interface Props {
  isCollapsed: boolean;
  onNavigate?: () => void;
}

/**
 * Site picker, mounted under the brand block (issue #130).
 *
 * Shows the site's name on single-site installs.
 */
export default function SiteSelector({ isCollapsed, onNavigate }: Props) {
  // An account limited to particular sites sees only those; "all" means all of its own (P1-7).
  const allLabel = useIsSiteScoped() ? 'All My Sites' : 'All Sites';
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  const { currentSiteId, setCurrentSite, currentGroupId, setCurrentGroup } = useSiteStore();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Site | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => sitesApi.list().then((r) => r.data),
    staleTime: 60_000,
  });
  // Groups of sites, one customer each (#306).
  const { data: groups = [], isFetched: groupsFetched } = useQuery({
    queryKey: ['site-groups'],
    queryFn: () => siteGroupsApi.list().then((r) => r.data),
    staleTime: 60_000,
    enabled: sites.length > 1,
  });
  // A group that's gone (deleted, or no longer reachable) stops being the scope.
  useEffect(() => {
    if (currentGroupId != null && groupsFetched && !groups.some((g) => g.id === currentGroupId)) setCurrentSite(null);
  }, [currentGroupId, groups, groupsFetched, setCurrentSite]);

  function closeAll() {
    setOpen(false);
    setFilter('');
    setCreating(false);
    setRenaming(null);
    setError('');
  }

  function closeAndRestoreFocus() {
    closeAll();
    triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) closeAll();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  // The list is as wide as its longest name (max-content), but some browsers
  // leave the list's scrollbar out of that width, and the longest name then
  // loses its end to an ellipsis. Widen it by what is still cut, once shown.
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || creating || renaming || !panel) return;
    panel.style.width = 'max-content';
    const cut = Math.max(0, ...Array.from(panel.querySelectorAll<HTMLElement>('[data-row-name]'), (e) => e.scrollWidth - e.clientWidth));
    if (cut > 0) panel.style.width = `${panel.offsetWidth + cut}px`;
  }, [open, creating, renaming, filter, sites, groups]);

  const saveMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('Site name is required');
      const payload = { name: trimmed, address: address.trim() };
      if (renaming) return sitesApi.update(renaming.id, payload).then((r) => r.data);
      return sitesApi.create(payload).then((r) => r.data);
    },
    onSuccess: (site) => {
      queryClient.invalidateQueries({ queryKey: ['sites'] });
      // A newly created site is empty, so switching to it immediately is the
      // useful move: the next thing you do is add devices to it.
      if (!renaming) switchTo(site.id);
      else closeAndRestoreFocus();
    },
    onError: (e: unknown) => {
      const msg = (e as { response?: { data?: { error?: string } }; message?: string });
      setError(msg.response?.data?.error ?? msg.message ?? 'Could not save site');
    },
  });

  /**
   * Changing the site changes the QueryClient's key in main.tsx, which remounts
   * the tree against an empty cache. Nothing to clear here -- and clearing was
   * in fact the bug: queryClient.clear() drops queries but leaves mounted
   * observers holding their last result, so the pages never updated.
   */
  function switchTo(id: number | null) {
    scopeSwitch.at = Date.now();
    setCurrentSite(id);
    closeAndRestoreFocus();
    onNavigate?.();
  }

  function switchToGroup(id: number) {
    scopeSwitch.at = Date.now();
    setCurrentGroup(id);
    closeAndRestoreFocus();
    onNavigate?.();
  }

  function openAllSites() {
    closeAndRestoreFocus();
    onNavigate?.();
    // Scope only. This used to navigate to /sites as well, which conflated
    // "show me every site's data" with "take me to the sites page" and moved
    // people off whatever page they were on (#153). The redirect existed
    // because /sites had no other route; it has had a sidebar entry since
    // #148, so it no longer needs one here.
    setCurrentSite(null);
  }

  // Nothing to show until the site list arrives.
  if (sites.length === 0) return null;

  const current = currentSiteId == null ? null : sites.find((s) => s.id === currentSiteId) ?? null;

  // With one site there is nothing to choose between, so "all sites" and "that
  // site" describe the same set. Name it rather than saying "All sites", so a
  // single-network install sees "Default Site" and not a concept it never asked
  // for. Deliberately a display rule and not a state change: selecting it for
  // real would rekey the QueryClient and remount the app on every page load.
  const soleSite = sites.length === 1 ? sites[0] : null;
  const shown = current ?? soleSite;
  const currentGroup = currentSiteId == null && currentGroupId != null ? groups.find((g) => g.id === currentGroupId) ?? null : null;
  const label = shown?.name ?? currentGroup?.name ?? allLabel;
  // A long list (one site per customer) can be typed into.
  const searchable = sites.length + groups.length > 8;
  const q = filter.trim().toLowerCase();
  const shownGroups = groups.filter((g) => !q || g.name.toLowerCase().includes(q));
  const shownSites = sites.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.group_name ?? '').toLowerCase().includes(q));
  // Every row is a button ending in its count, and beside it the rename
  // button's column, kept empty on rows without one for anyone who can
  // rename sites. So the counts of groups, sites and the selected row line up,
  // with only that column after them. The tick goes before the count.
  const tick = (on: boolean) => on && <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />;
  const renameSpace = canWrite && <span className="w-11 shrink-0 md:w-7" />;
  const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
  const rowBtn = clsx('flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 text-[12.5px] md:min-h-8', focusClass, canWrite ? 'pr-1' : 'pr-3');

  return (
    <div
      ref={wrapRef}
      className="relative"
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeAll();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        closeAndRestoreFocus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? closeAll() : setOpen(true))}
        className={clsx(
          'flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 text-ink hover:bg-surface-3 motion-safe:transition-colors md:min-h-9',
          focusClass,
          isCollapsed && 'md:justify-center md:px-0',
        )}
        title={label}
        aria-label={`${label}, switch site or group`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
      >
        <span aria-hidden="true" className="shrink-0 text-ink-3">
          {shown
            ? <Building2 className="size-4" />
            : currentGroup
              ? <FolderOpen className="size-4" />
              : <Globe className="size-4" />}
        </span>
        <span
          className={clsx('flex-1 truncate text-left text-[13px] font-semibold', isCollapsed && 'md:hidden')}
        >
          {label}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={clsx('size-3.5 shrink-0 text-ink-3 motion-safe:transition-transform', open && 'rotate-180', isCollapsed && 'md:hidden')}
        />
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className={clsx('absolute left-0 z-50 mt-1 max-h-[min(420px,calc(100dvh-8rem))] overflow-auto rounded-lg shadow-lg', (creating || renaming) && 'right-0')}
          style={{
            background: 'var(--surface)', border: '1px solid var(--line)', minWidth: 200,
            // The list is as wide as its longest name, out over the page: held to
            // the sidebar's width, most site names were cut to a few letters.
            // Never narrower than the selector, never past the window. The form
            // stays the selector's width (its note would stretch it).
            ...(creating || renaming ? {} : { width: 'max-content', minWidth: 'max(200px, 100%)', maxWidth: 'calc(100vw - 32px)' }),
          }}
        >
          {creating || renaming ? (
            <form
              className="space-y-2 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!saveMutation.isPending) saveMutation.mutate();
              }}
            >
              <div className="text-xs font-semibold text-ink-3">
                {renaming ? 'Rename site' : 'New site'}
              </div>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Site name"
                placeholder="Site name"
                className={clsx('min-h-11 w-full rounded border bg-transparent px-2 py-1.5 text-[12.5px] placeholder:text-ink-3 md:min-h-8', focusClass)}
                style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
              />
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                aria-label="Address (optional)"
                placeholder="Address (optional)"
                className={clsx('min-h-11 w-full rounded border bg-transparent px-2 py-1.5 text-[12.5px] placeholder:text-ink-3 md:min-h-8', focusClass)}
                style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
              />
              {error && <p role="alert" className="text-xs text-bad">{error}</p>}
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className={clsx('min-h-11 flex-1 rounded bg-surface-3 px-2 text-xs font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 md:min-h-8', focusClass)}
                >
                  {saveMutation.isPending ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  onClick={closeAndRestoreFocus}
                  aria-label="Cancel"
                  className={clsx('grid size-11 place-items-center rounded border border-line text-ink-3 hover:bg-surface-2 md:size-8', focusClass)}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </div>
              <p className="text-xs leading-snug text-ink-3">
                The address is geocoded for the all-sites map. Devices are moved between
                sites from the device list.
              </p>
            </form>
          ) : (
            <div className="py-1">
              {searchable && (
                <div className="flex items-center gap-2 px-3 py-1.5 mb-1" style={{ borderBottom: '1px solid var(--line)' }}>
                  <Search className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ink-4)' }} />
                  <input
                    autoFocus
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (shownGroups.length + shownSites.length !== 1) return;
                        if (shownGroups[0]) switchToGroup(shownGroups[0].id); else switchTo(shownSites[0].id);
                      }
                    }}
                    placeholder="Find a site or group"
                    aria-label="Find a site or group"
                    className={clsx('min-h-11 min-w-0 flex-1 rounded bg-transparent px-1 text-[12.5px] placeholder:text-ink-3 md:min-h-8', focusClass)}
                    style={{ color: 'var(--ink)' }}
                  />
                </div>
              )}
              {sites.length > 1 && !q && (
                <>
                  <div className="flex items-center hover:bg-black/5 dark:hover:bg-white/5">
                    <button
                      onClick={openAllSites}
                      aria-pressed={currentSiteId == null && currentGroupId == null}
                      className={rowBtn}
                      style={{ color: 'var(--ink)' }}
                    >
                      <Globe className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ink-3)' }} />
                      <span className="flex-1 text-left">{allLabel}</span>
                      {tick(currentSiteId == null && currentGroupId == null)}
                    </button>
                    {renameSpace}
                  </div>
                  <div className="my-1 h-px" style={{ background: 'var(--line)' }} />
                </>
              )}

              {shownGroups.length > 0 && (
                <>
                  <div className="px-3 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">Groups</div>
                  {shownGroups.map((g) => (
                    <div key={`g${g.id}`} className="flex items-center hover:bg-black/5 dark:hover:bg-white/5">
                      <button
                        onClick={() => switchToGroup(g.id)}
                        aria-pressed={currentGroup?.id === g.id}
                        className={rowBtn}
                        style={{ color: 'var(--ink)' }}
                        title={`${g.name} · ${g.site_ids.length} site${g.site_ids.length === 1 ? '' : 's'}`}
                      >
                        <FolderOpen className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ink-3)' }} />
                        <span data-row-name className="min-w-0 flex-1 break-words text-left md:truncate">{g.name}</span>
                        {tick(currentGroup?.id === g.id)}
                        <span className="shrink-0 text-[10.5px] text-ink-2">{g.device_count}</span>
                      </button>
                      {renameSpace}
                    </div>
                  ))}
                  <div className="px-3 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-ink-3">Sites</div>
                </>
              )}

              {shownSites.length === 0 && shownGroups.length === 0 && (
                <div role="status" className="px-3 py-2 text-xs text-ink-3">Nothing matches “{filter.trim()}”.</div>
              )}

              {shownSites.map((s) => (
                <div key={s.id} className="flex items-center hover:bg-black/5 dark:hover:bg-white/5">
                  <button
                    onClick={() => switchTo(s.id)}
                    aria-pressed={shown?.id === s.id}
                    className={rowBtn}
                    style={{ color: 'var(--ink)' }}
                    title={s.group_name ? `${s.name} · ${s.group_name}` : s.name}
                  >
                    <Building2 className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ink-3)' }} />
                    <span data-row-name className="min-w-0 flex-1 break-words text-left md:truncate">
                      {s.name}
                      {s.group_name && <span className="text-[10.5px] text-ink-2"> · {s.group_name}</span>}
                    </span>
                    {tick(shown?.id === s.id)}
                    <span className="shrink-0 text-[10.5px] text-ink-2">
                      {s.device_count}
                    </span>
                  </button>
                  {canWrite && (
                    <button
                      onClick={() => { setRenaming(s); setName(s.name); setAddress(s.address ?? ''); setError(''); }}
                      className={clsx('grid size-11 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink md:size-7', focusClass)}
                      aria-label={`Rename ${s.name}`}
                      title={`Rename ${s.name}`}
                    >
                      <Pencil aria-hidden="true" className="size-3.5" />
                    </button>
                  )}
                </div>
              ))}

              {canWrite && (
                <>
                  <div className="my-1 h-px" style={{ background: 'var(--line)' }} />
                  <button
                    onClick={() => { setCreating(true); setName(''); setAddress(''); setError(''); }}
                    className={clsx('flex min-h-11 w-full items-center gap-2 px-3 text-[12.5px] text-ink-2 hover:bg-surface-2 md:min-h-8', focusClass)}
                  >
                    <Plus className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="flex-1 text-left">New site</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
