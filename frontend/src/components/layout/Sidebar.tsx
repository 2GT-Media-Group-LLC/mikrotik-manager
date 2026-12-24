import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isWirelessDevice } from '../../utils/wireless';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useIsFleetAdmin } from '../../hooks/useCanWrite';
import {
  LayoutDashboard, Router, Users, Bell, GitBranch, HardDrive, ShieldCheck, Settings, Network,
  PanelLeftClose, PanelLeftOpen, ChevronDown, X, Wifi, Globe, Shield, FileText, Activity,
  ArrowUpCircle, CircleCheck, CircleDashed, CircleX, TriangleAlert, TerminalSquare, KeyRound, UserCheck, CalendarClock, LifeBuoy,
  type LucideIcon,
} from 'lucide-react';
import clsx from 'clsx';
import SiteSelector from './SiteSelector';
import './Sidebar.css';
import type { Device } from '../../types';
import { APP_VERSION } from '../../version';
import { devicesApi, mlagApi, gatewaysApi, unifiApi } from '../../services/api';

const monitorItems = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/topology',  icon: GitBranch,       label: 'Topology' },
  { to: '/traffic',   icon: Activity,        label: 'Traffic' },
];

const siteItems = [
  // Reported as unreachable (#148): the only route to this page was the
  // "All sites" entry in the selector under the logo, itself hidden unless more
  // than one site exists — so a single-site install could not get here at all.
  // Shown unconditionally now. One sidebar row does not impose the concept on
  // anyone the way an unreachable page frustrates the people who want it.
  { to: '/sites',     icon: Globe,           label: 'Sites' },
];

// Under Security, which opens the security overview itself: the firewall's
// own logs and the connections it passed. Events is just device logs now.
const securitySubItems = [
  { to: '/firewall-events', label: 'Firewall Logs' },
  { to: '/sessions',        label: 'Sessions' },
  { to: '/client-isolation', label: 'Client Isolation' },
  { to: '/shared-lists',     label: 'Shared Address Lists' },
  { to: '/geo-lists',        label: 'Country & AS Lists' },
];

const wirelessSubItems = [
  { to: '/wireless',          label: 'Overview' },
  { to: '/wireless/settings', label: 'Radios & SSIDs' },
  { to: '/wireless/site',     label: 'Site Wi-Fi' },
  { to: '/wireless/guest',    label: 'Guest WiFi' },
];

const networkServicesSubItems = [
  { to: '/network-services',            label: 'Overview' },
  { to: '/network-services/dhcp',       label: 'DHCP' },
  { to: '/network-services/vlans',      label: 'Site VLANs' },
  { to: '/network-services/dns',        label: 'DNS' },
  { to: '/network-services/ntp',        label: 'NTP' },
  { to: '/network-services/wireguard',  label: 'WireGuard' },
  { to: '/network-services/back-to-home', label: 'Back To Home' },
  { to: '/network-services/routing',    label: 'Routing' },
  { to: '/network-services/tunnels',    label: 'Tunnels & PPP' },
  { to: '/network-services/mlag',       label: 'MLAG' },
  { to: '/network-services/netinstall', label: 'Netinstall' },
  { to: '/network-services/syslog',     label: 'Logging' },
  { to: '/network-services/netflow',    label: 'NetFlow' },
  { to: '/network-services/discovery',  label: 'Discovery & SNMP' },
];

const operationsItems = [
  { to: '/firmware',  icon: ArrowUpCircle,   label: 'Firmware' },
  { to: '/commands',  icon: TerminalSquare,  label: 'Bulk Commands' },
  { to: '/timed-changes', icon: CalendarClock, label: 'Timed Changes' },
  { to: '/templates', icon: FileText,        label: 'Templates' },
  { to: '/backups',   icon: HardDrive,       label: 'Backups' },
  { to: '/support-files', icon: LifeBuoy,    label: 'Support Files' },
];

interface SidebarProps {
  mobileOnly?: boolean;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

interface NavEntry {
  to: string;
  icon: LucideIcon;
  label: string;
}

const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const navRowClass = `flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] leading-5 motion-safe:transition-colors md:min-h-8 ${focusClass}`;
const activeNavClass = 'bg-accent-soft font-semibold text-ink [&>svg]:text-accent';
// With no icon to tint, the current sub-link's text carries the accent.
const activeSubClass = 'bg-accent-soft font-semibold text-blue-700 dark:text-blue-300';
const inactiveNavClass = 'font-medium text-ink-2 hover:bg-surface-3 hover:text-ink';
// Sub-link text lines up with its parent's label, past the guide line.
const subRowClass = 'px-[9px]';
// The open group a page belongs to: marked, but only the page itself is filled.
const parentNavClass = 'font-semibold text-ink hover:bg-surface-3 [&>svg:first-child]:text-accent';
const iconButtonClass = `flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-surface-3 hover:text-ink md:size-8 ${focusClass}`;

const COLLAPSED_KEY = 'sidebar-collapsed';

function savedCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
}

/** The footer's fleet status. Disabled devices aren't polled, so they don't count. */
function fleetStatus(devices: Device[]) {
  const polled = devices.filter(d => d.status !== 'disabled');
  const online = polled.filter(d => d.status === 'online').length;
  const anyOffline = polled.some(d => d.status === 'offline');
  const [Icon, color] = online === polled.length ? [CircleCheck, 'text-good'] as const
    : !anyOffline ? [CircleDashed, 'text-ink-3'] as const
      : online === 0 ? [CircleX, 'text-bad'] as const
        : [TriangleAlert, 'text-warn'] as const;
  return { total: polled.length, Icon, color, label: `${online} of ${polled.length} ${polled.length === 1 ? 'device' : 'devices'} online` };
}

function wrapDrawerTab(event: KeyboardEvent<HTMLElement>) {
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href], button, input'))
    .filter(control => control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length > 0);
  const first = controls[0];
  const last = controls[controls.length - 1];
  const boundary = event.shiftKey ? first : last;
  const next = event.shiftKey ? last : first;
  if (event.target === boundary && next) {
    event.preventDefault();
    next.focus();
  }
}

function NavItem({
  to,
  icon: Icon,
  label,
  isCollapsed = false,
  groupActive = false,
  groupOpen = false,
  nested = false,
  onClick,
  end,
}: Omit<NavEntry, 'icon'> & {
  icon?: LucideIcon;
  isCollapsed?: boolean;
  groupActive?: boolean;
  groupOpen?: boolean;
  nested?: boolean;
  onClick: () => void;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={isCollapsed ? label : undefined}
      aria-label={isCollapsed ? label : undefined}
      onClick={onClick}
      className={({ isActive }) =>
        clsx(
          navRowClass,
          isCollapsed && 'md:justify-center md:px-0',
          nested && subRowClass,
          isActive && nested ? activeSubClass : isActive || (groupActive && !groupOpen) ? activeNavClass : groupActive ? parentNavClass : inactiveNavClass,
        )
      }
    >
      {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
      <span className={clsx(isCollapsed && 'md:sr-only')}>{label}</span>
    </NavLink>
  );
}

function NavSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="space-y-0.5">
      <h2 className="app-sidebar-section px-2.5 pb-1.5 text-xs font-normal text-ink-3">
        {label}
      </h2>
      {children}
    </section>
  );
}

function NavGroup({
  to,
  icon: Icon,
  label,
  isCollapsed,
  isActive,
  isOpen,
  onToggle,
  onNavigate,
  onHeadingClick,
  children,
}: NavEntry & {
  isCollapsed: boolean;
  isActive: boolean;
  isOpen: boolean;
  onToggle: () => void;
  onNavigate: () => void;
  onHeadingClick?: () => void;
  children: ReactNode;
}) {
  const panelId = useId();
  const chevron = (
    <ChevronDown
      aria-hidden="true"
      className={clsx('size-3.5 shrink-0 motion-safe:transition-transform', !isOpen && '-rotate-90')}
    />
  );
  const groupClass = !isActive ? inactiveNavClass : isOpen ? parentNavClass : activeNavClass;

  return (
    <div>
      {isCollapsed && (
        <div className="hidden md:block">
          <NavItem to={to} icon={Icon} label={label} end isCollapsed groupActive={isActive} onClick={onNavigate} />
        </div>
      )}
      <div className={clsx(isCollapsed && 'md:hidden')}>
        {/* For Security, the label opens the overview and the chevron controls the sub-links. */}
        {onHeadingClick ? (
          <div className="flex items-center">
            <div className="min-w-0 flex-1">
              <NavItem to={to} icon={Icon} label={label} groupActive={isActive} groupOpen={isOpen} onClick={onHeadingClick} end />
            </div>
            <button
              type="button"
              onClick={onToggle}
              aria-label={isOpen ? `Collapse ${label}` : `Expand ${label}`}
              aria-expanded={isOpen}
              aria-controls={panelId}
              className={iconButtonClass}
            >
              {chevron}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={isOpen}
            aria-controls={panelId}
            className={clsx(navRowClass, 'w-full', groupClass)}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span className="flex-1">{label}</span>
            {chevron}
          </button>
        )}
        <div id={panelId} hidden={!isOpen} className="ml-[18px] mt-0.5 space-y-0.5 border-l border-line pl-2">
          {isOpen && children}
        </div>
      </div>
    </div>
  );
}

export default function Sidebar({ mobileOnly, mobileOpen, onMobileClose }: SidebarProps) {
  const [isCollapsed, setCollapsed] = useState(savedCollapsed);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (mobileOpen) closeButton.current?.focus();
  }, [mobileOpen]);
  const location = useLocation();
  const isFleetAdmin = useIsFleetAdmin();

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
    staleTime: 60_000,
  });

  // Other makes read over SNMP (#607) sit in their role's collection too.
  const { data: snmpOnlyRoles = [] } = useQuery({
    queryKey: ['gateways', 'roles'],
    queryFn: () => gatewaysApi.list().then((r) => r.data.map((g) => g.role ?? 'gateway')),
    staleTime: 300_000,
  });
  // So do UniFi consoles' devices (1.2).
  const { data: unifiRoles = [] } = useQuery({
    queryKey: ['unifi-devices', 'roles'],
    queryFn: () => unifiApi.devices().then((r) => r.data.map((d) => d.role)),
    staleTime: 300_000,
  });
  const snmpRoles = [...snmpOnlyRoles, ...unifiRoles];
  const hasSwitches  = devices.some(d => d.device_type === 'switch') || snmpRoles.includes('switch');
  const hasRouters   = devices.some(d => d.device_type === 'router');
  // Radios of their own count too: an all-in-one router added as a router is an AP as well.
  const hasWireless  = devices.some(isWirelessDevice) || snmpRoles.includes('ap');
  // User Manager (#251) only once the daily check has found it on a device here.
  const hasUserManager = devices.some(d => d.user_manager === true);
  // MLAG (#376) only where a bridge has an MLAG peer port.
  const { data: mlag } = useQuery({
    queryKey: ['mlag-present'],
    queryFn: () => mlagApi.present().then((r) => r.data.present),
    staleTime: 300_000,
  });

  // Gateways only where an SNMP or UniFi gateway is set up.
  const gatewayCount = snmpRoles.filter((r) => r === 'gateway').length;

  const fleet = fleetStatus(devices);

  // Collapsible groups: until the user touches the chevron (pref === null) a
  // group is open exactly when its section is active; after that the manual
  // choice wins, so collapse always works — even inside the active section.
  const devicesActive = location.pathname.startsWith('/devices') || location.pathname.startsWith('/snmp-devices');
  const currentDeviceType = new URLSearchParams(location.search).get('type');
  const [devicesOpenPref, setDevicesOpenPref] = useState<boolean | null>(null);
  const devicesOpen = devicesOpenPref ?? devicesActive;

  const securityActive =
    location.pathname.startsWith('/security') ||
    location.pathname === '/firewall-events' ||
    location.pathname === '/sessions' ||
    location.pathname === '/client-isolation' ||
    location.pathname === '/shared-lists' ||
    location.pathname === '/geo-lists';
  const [securityOpenPref, setSecurityOpenPref] = useState<boolean | null>(null);
  const securityOpen = securityOpenPref ?? securityActive;

  const wirelessActive = location.pathname.startsWith('/wireless');
  const [wirelessOpenPref, setWirelessOpenPref] = useState<boolean | null>(null);
  const wirelessOpen = wirelessOpenPref ?? wirelessActive;

  const networkServicesActive = location.pathname.startsWith('/network-services');
  const [networkServicesOpenPref, setNetworkServicesOpenPref] = useState<boolean | null>(null);
  const networkServicesOpen = networkServicesOpenPref ?? networkServicesActive;

  const sidebarToggleLabel = isCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
  const SidebarToggleIcon = isCollapsed ? PanelLeftOpen : PanelLeftClose;

  const toggleCollapsed = () => {
    setCollapsed(!isCollapsed);
    try { localStorage.setItem(COLLAPSED_KEY, String(!isCollapsed)); } catch { /* private mode */ }
  };

  const handleNavClick = () => {
    onMobileClose();
  };

  // Devices sub-links deep-link into the type-filtered device list.
  const typeLink = (type: string | null, label: string) => ({
    to: type ? `/devices?type=${type}` : '/devices', label,
    active: location.pathname === '/devices' && currentDeviceType === type,
  });
  const deviceTypeLinks = [
    typeLink(null, 'All Devices'),
    ...(hasRouters ? [typeLink('RTR', 'Routers')] : []),
    ...(hasSwitches ? [typeLink('SW', 'Switches')] : []),
    ...(hasWireless ? [typeLink('AP', 'Wireless APs')] : []),
    // Other makes' routers and firewalls read over SNMP (#607), where any are set up.
    ...(gatewayCount > 0 || currentDeviceType === 'GW' ? [typeLink('GW', 'Gateways')] : []),
  ];
  // With a single device type and no gateways the sub-links add nothing over the plain entry.
  const showDevicesGroup = deviceTypeLinks.length > 2 || deviceTypeLinks.some((l) => l.to === '/devices?type=GW');

  return (
    <div
      id="app-sidebar"
      data-collapsed={isCollapsed}
      role={mobileOpen ? 'dialog' : 'complementary'}
      aria-modal={mobileOpen || undefined}
      aria-label="Sidebar"
      onKeyDown={(event) => {
        if (!mobileOpen || event.defaultPrevented) return;
        if (event.key === 'Escape') onMobileClose();
        if (event.key === 'Tab') wrapDrawerTab(event);
      }}
      className={clsx(
        'fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-line bg-surface motion-safe:transition-transform motion-safe:duration-200',
        mobileOpen ? 'visible translate-x-0' : 'invisible -translate-x-full',
        mobileOnly ? 'md:hidden' : 'md:visible md:relative md:translate-x-0 md:bg-surface-2',
        isCollapsed ? 'md:w-14' : 'md:w-60',
      )}
    >
      {/* Brand block */}
      <div className={clsx('flex h-16 shrink-0 items-center gap-2.5 px-3 md:h-[54px] md:border-b md:border-line', isCollapsed && 'md:justify-center md:px-0')}>
        {/* The MikroMan mark: the same dark tile in both themes, as the brand guide shows it */}
        <img src="/logo.svg" alt="" className="size-9 shrink-0 md:size-7" />
        <div className={clsx('min-w-0', isCollapsed && 'md:sr-only')}>
          <div className="whitespace-nowrap text-sm font-bold leading-5 tracking-tight text-ink">MikroMan</div>
          <div className="whitespace-nowrap text-[11px] leading-4 text-ink-3">{APP_VERSION}</div>
        </div>
        <button
          ref={closeButton}
          type="button"
          onClick={onMobileClose}
          aria-label="Close menu"
          className={clsx(iconButtonClass, 'ml-auto md:hidden')}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      {/* Site selector — under the brand block, deliberately separate from it */}
      <div className={clsx('relative z-10 shrink-0 px-3 md:pt-3', isCollapsed && 'md:px-2')}>
        <SiteSelector isCollapsed={isCollapsed} onNavigate={handleNavClick} />
      </div>

      <nav aria-label="Main navigation" className={clsx(
        'min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-3 pb-3 pt-4',
        isCollapsed ? 'md:space-y-3 md:px-2' : 'md:space-y-4',
      )}>
        <NavSection label="Monitor">
          {/* Traffic analytics is fleet-wide, so it isn't offered to site-limited accounts (P1-7). */}
          {monitorItems.map(item => (
            <NavItem key={item.to} {...item} isCollapsed={isCollapsed} onClick={handleNavClick} />
          ))}
          <NavItem to="/events" icon={Bell} label="Events" isCollapsed={isCollapsed} onClick={handleNavClick} />
        </NavSection>

        <NavSection label="Inventory">
          {/* Devices — collapsible group when more than one device type exists */}
          {showDevicesGroup ? (
            <NavGroup
              to="/devices"
              icon={Router}
              label="Devices"
              isCollapsed={isCollapsed}
              isActive={devicesActive}
              isOpen={devicesOpen}
              onToggle={() => setDevicesOpenPref(!devicesOpen)}
              onNavigate={handleNavClick}
            >
              {deviceTypeLinks.map(({ to, label, active: isActive }) => {
                return (
                  <Link
                    key={label}
                    to={to}
                    onClick={handleNavClick}
                    aria-current={isActive ? 'page' : undefined}
                    className={clsx(navRowClass, subRowClass, isActive ? activeSubClass : inactiveNavClass)}
                  >
                    {label}
                  </Link>
                );
              })}
            </NavGroup>
          ) : (
            <NavItem to="/devices" icon={Router} label="Devices" isCollapsed={isCollapsed} onClick={handleNavClick} />
          )}
          <NavItem to="/clients" icon={Users} label="Clients" isCollapsed={isCollapsed} onClick={handleNavClick} />
          <NavItem to="/ipam" icon={Network} label="IPAM" isCollapsed={isCollapsed} onClick={handleNavClick} />
          {siteItems.map(item => (
            <NavItem key={item.to} {...item} isCollapsed={isCollapsed} onClick={handleNavClick} />
          ))}
        </NavSection>

        <NavSection label="Connectivity">
          {/* Wireless group (only when wireless APs are managed) */}
          {(hasWireless || wirelessActive) && (
            <NavGroup
              to="/wireless"
              icon={Wifi}
              label="Wireless"
              isCollapsed={isCollapsed}
              isActive={wirelessActive}
              isOpen={wirelessOpen}
              onToggle={() => setWirelessOpenPref(!wirelessOpen)}
              onNavigate={handleNavClick}
            >
              {wirelessSubItems.map(item => (
                <NavItem key={item.to} {...item} end nested onClick={handleNavClick} />
              ))}
            </NavGroup>
          )}
          <NavGroup
            to="/network-services"
            icon={Network}
            label="Network Services"
            isCollapsed={isCollapsed}
            isActive={networkServicesActive}
            isOpen={networkServicesOpen}
            onToggle={() => setNetworkServicesOpenPref(!networkServicesOpen)}
            onNavigate={handleNavClick}
          >
            {networkServicesSubItems.filter((i) => i.to !== '/network-services/mlag' || mlag || location.pathname.startsWith('/network-services/mlag')).map(item => (
              <NavItem key={item.to} {...item} end nested onClick={handleNavClick} />
            ))}
          </NavGroup>
        </NavSection>

        <NavSection label="Security & Access">
          <NavGroup
            to="/security"
            icon={Shield}
            label="Security"
            isCollapsed={isCollapsed}
            isActive={securityActive}
            isOpen={securityOpen}
            onToggle={() => setSecurityOpenPref(!securityOpen)}
            onNavigate={handleNavClick}
            onHeadingClick={() => { setSecurityOpenPref(true); handleNavClick(); }}
          >
            {securitySubItems.map(item => (
              <NavItem key={item.to} {...item} end nested onClick={handleNavClick} />
            ))}
          </NavGroup>
          <NavItem to="/credentials" icon={KeyRound} label="Credentials" isCollapsed={isCollapsed} onClick={handleNavClick} />
          {/* RADIUS logins across the network (#251), where a device runs it. */}
          {(hasUserManager || location.pathname.startsWith('/user-manager')) && (
            <NavItem to="/user-manager" icon={UserCheck} label="User Manager" isCollapsed={isCollapsed} onClick={handleNavClick} />
          )}
          {/* Fleet admins only (#200). */}
          {isFleetAdmin && (
            <NavItem to="/certificates" icon={ShieldCheck} label="Certificates" isCollapsed={isCollapsed} onClick={handleNavClick} />
          )}
        </NavSection>

        <NavSection label="Operations">
          {operationsItems.map(item => (
            <NavItem key={item.to} {...item} isCollapsed={isCollapsed} onClick={handleNavClick} />
          ))}
        </NavSection>
      </nav>

      <div className={clsx('shrink-0 border-t border-line px-3 py-2', isCollapsed && 'md:px-2')}>
        {fleet.total > 0 && (
          <div title={isCollapsed ? fleet.label : undefined} className={clsx(
            'flex min-h-7 items-center gap-2.5 px-2.5 text-xs tabular-nums text-ink-3',
            isCollapsed && 'md:justify-center md:px-0',
          )}>
            <fleet.Icon aria-hidden="true" className={clsx('size-4 shrink-0', fleet.color)} />
            <span className={clsx(isCollapsed && 'md:sr-only')}>{fleet.label}</span>
          </div>
        )}

        <div className={clsx('flex gap-1', isCollapsed && 'md:flex-col')}>
          <div className="min-w-0 flex-1">
            <NavItem to="/settings" icon={Settings} label="Settings" isCollapsed={isCollapsed} onClick={handleNavClick} />
          </div>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={sidebarToggleLabel}
            aria-controls="app-sidebar"
            aria-expanded={!isCollapsed}
            title={sidebarToggleLabel}
            className={clsx(iconButtonClass, 'hidden md:flex', isCollapsed && 'md:w-full')}
          >
            <SidebarToggleIcon aria-hidden="true" className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
