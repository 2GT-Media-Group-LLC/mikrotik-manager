import { useId, useRef, type Ref } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Sun, Moon, LogOut, Menu, BookOpen, ChevronDown, UserRound } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useThemeStore } from '../../store/themeStore';
import GlobalSearch from './GlobalSearch';
import AlertHistoryBell from './AlertHistoryBell';
import { useCanReadFleetSettings } from '../../hooks/useCanWrite';
import { docsUrl } from '../../version';
import { useQuery } from '@tanstack/react-query';
import { settingsApi, signOut } from '../../services/api';
import './TopBar.css';

const supportsPopover = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

interface TopBarProps {
  menuButtonRef: Ref<HTMLButtonElement>;
  menuOpen: boolean;
  onMenuClick: () => void;
}

export default function TopBar({ menuButtonRef, menuOpen, onMenuClick }: TopBarProps) {
  const { user } = useAuthStore();
  const { data: appSettings } = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    staleTime: 300_000,
  });
  const docsEnabled = appSettings?.['docs_link_enabled'] !== false;
  const canReadFleetSettings = useCanReadFleetSettings();
  const { theme, toggleTheme } = useThemeStore();
  const navigate = useNavigate();
  const accountMenuId = useId();
  const popover = useRef<HTMLDivElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);

  const closeAccountMenu = () => {
    popover.current?.hidePopover();
    disclosure.current?.removeAttribute('open');
  };

  const handleSignOut = async () => {
    closeAccountMenu();
    await signOut();
    navigate('/login');
  };

  const initial = (user?.username?.[0] ?? 'A').toUpperCase();
  const accountLabel = user?.username ? `Account menu for ${user.username}` : 'Account menu';
  const accountTriggerClass = 'topbar-account-trigger flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center gap-2 rounded-md bg-[var(--surface-2)] px-2.5 text-[var(--ink-2)] hover:bg-[var(--surface-3)] sm:min-h-9';
  const accountTriggerContent = (
    <>
      <span
        aria-hidden="true"
        className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
        style={{
          background: 'linear-gradient(135deg, var(--accent), var(--accent-2))',
          color: 'var(--accent-fg)',
        }}
      >
        {initial}
      </span>
      <span className="hidden max-w-36 truncate text-[13px] font-medium sm:block lg:max-w-52">
        {user?.username}
      </span>
      <ChevronDown aria-hidden="true" className="topbar-account-chevron h-3.5 w-3.5 shrink-0" />
    </>
  );
  const accountActionClass = 'flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-start text-sm font-medium';
  const accountActions = (
    <>
      <Link
        to="/settings?tab=security"
        onClick={closeAccountMenu}
        className={`${accountActionClass} text-[var(--ink-2)] hover:bg-[var(--surface-2)]`}
      >
        <UserRound className="h-4 w-4" />
        My Account
      </Link>
      {docsEnabled && canReadFleetSettings && (
        <a
          href={docsUrl()}
          target="_blank"
          rel="noopener noreferrer"
          onClick={closeAccountMenu}
          className={`topbar-account-docs ${accountActionClass} text-[var(--ink-2)] hover:bg-[var(--surface-2)]`}
          aria-label="Open the documentation in a new tab"
        >
          <BookOpen aria-hidden="true" className="h-4 w-4" />
          Documentation
        </a>
      )}
      <button
        type="button"
        onClick={handleSignOut}
        className={`${accountActionClass} text-[var(--bad)] hover:bg-[var(--bad-bg)]`}
      >
        <LogOut className="h-4 w-4" />
        Sign out
      </button>
    </>
  );

  return (
    <header
      className={`topbar h-[54px] flex-shrink-0 flex items-center gap-1 sm:gap-3${canReadFleetSettings ? ' topbar-with-alerts' : ''}`}
      style={{ background: 'var(--bg)', borderBottom: '1px solid var(--line)' }}
    >
      {/* Hamburger — mobile only */}
      <button
        ref={menuButtonRef}
        type="button"
        onClick={onMenuClick}
        className="grid size-11 shrink-0 place-items-center rounded-lg md:hidden"
        style={{ color: 'var(--ink-3)' }}
        aria-label="Open menu"
        aria-controls="app-sidebar"
        aria-expanded={menuOpen}
      >
        <Menu className="w-5 h-5" />
      </button>

      {/* Search */}
      <div className="min-w-0 flex-1">
        <GlobalSearch />
      </div>

      <div className="flex items-center gap-1 flex-shrink-0 sm:gap-2">
        {/* Theme toggle */}
        <button
          onClick={toggleTheme}
          className="topbar-utility"
          title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
        >
          {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
        </button>

        {/* Documentation. Points at the series this build belongs to rather than
            "latest", so the pages describe the version actually running. Hidden
            in Local-Only Mode, where the site cannot be reached. */}
        {docsEnabled && (
          <a
            href={docsUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="topbar-utility topbar-docs-trigger"
            title="Documentation"
            aria-label="Open the documentation in a new tab"
          >
            <BookOpen className="w-4 h-4" />
          </a>
        )}

        {canReadFleetSettings && <AlertHistoryBell supportsPopover={supportsPopover} />}

        {supportsPopover ? (
          <>
            <button type="button" className={accountTriggerClass} aria-label={accountLabel} popoverTarget={accountMenuId}>
              {accountTriggerContent}
            </button>
            <div ref={popover} id={accountMenuId} popover="auto" className="topbar-account-menu">
              {accountActions}
            </div>
          </>
        ) : (
          <details
            ref={disclosure}
            className="relative"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) closeAccountMenu();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.currentTarget.querySelector('summary')?.focus();
                closeAccountMenu();
              }
            }}
          >
            <summary className={accountTriggerClass} aria-label={accountLabel}>{accountTriggerContent}</summary>
            <div className="topbar-account-menu absolute right-0 top-full z-50 mt-1">
              {accountActions}
            </div>
          </details>
        )}
      </div>
    </header>
  );
}
