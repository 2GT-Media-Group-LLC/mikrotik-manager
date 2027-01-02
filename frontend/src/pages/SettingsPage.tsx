import BinaryBackupPassword from '../components/settings/BinaryBackupPassword';
import { BACKUP_FORMAT_CHOICES } from '../components/common/PollOverridesCard';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import NumberSetting from '../components/settings/NumberSetting';
import { useState, useRef, useMemo, useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Settings, Users, Key, Plus, Trash2, CheckCircle, AlertCircle, Pencil, X,
  ShieldCheck, ShieldAlert, RefreshCw, Upload, Lock, Bell, Send, ClipboardList, Zap, LogIn,
  Activity, Moon, Globe, HardDrive, Bot, Flame, Waypoints, Tv, LogOut, Database, ArrowLeft, Gauge, type LucideIcon } from 'lucide-react';
import { settingsApi, authApi, certApi, alertsApi, auditLogApi, tagsApi } from '../services/api';
import { docsUrl } from '../version';
import MaintenanceWindowsCard from '../components/settings/MaintenanceWindowsCard';
import NewClientDevices from '../components/settings/NewClientDevices';
import ChannelSitesField from '../components/settings/ChannelSitesField';
import ChannelTypesField from '../components/settings/ChannelTypesField';
import TimeFormatSetting from '../components/settings/TimeFormatSetting';
import type { CertInfo, AlertRule, AlertChannel } from '../services/api';
import PollerHealthCard from '../components/system/PollerHealthCard';
import { useAuthStore } from '../store/authStore';
import AppearanceCard from '../components/settings/AppearanceCard';
import type { User, UserRole } from '../types';
import { sessionSearchChoices, sessionSearchLimit } from '../utils/sessionSearchLimit';
import {
  parseBackupCron, scheduleToCron, describeBackupSchedule, WEEKDAY_NAMES, ordinal,
  backupsAtOnce, backupsAtOnceChoices,
  type BackupFrequency,
} from '../utils/backupSchedule';
import clsx from 'clsx';
import FirmwareTimeoutCard from '../components/settings/FirmwareTimeoutCard';
import ServerHealthCard from '../components/settings/ServerHealthCard';
import StorageCard from '../components/settings/StorageCard';
import RemoteSiteExpiryCard from '../components/settings/RemoteSiteExpiryCard';
import PollModulesCard from '../components/settings/PollModulesCard';
import TagRow from '../components/settings/TagRow';
import DarkSiteCard from '../components/settings/DarkSiteCard';
import UsageStatsCard from '../components/settings/UsageStatsCard';
import SatelliteImageryCard from '../components/settings/SatelliteImageryCard';
import FirewallLogSettingsCard from '../components/settings/FirewallLogSettingsCard';
import DnsSourcesCard from '../components/settings/DnsSourcesCard';
import FleetSshKeysCard from '../components/settings/FleetSshKeysCard';
import AutomationSettings from '../components/settings/AutomationSettings';
import EncryptionKeyCard from '../components/settings/EncryptionKeyCard';
import OidcSettings from '../components/settings/OidcSettings';
import AiConnectionsSettings from '../components/settings/AiConnectionsSettings';
import PlatformBackupSettings from '../components/settings/PlatformBackupSettings';
import AcmeCaBundleCard from '../components/settings/AcmeCaBundleCard';
import AcmeAttemptStatus from '../components/settings/AcmeAttemptStatus';
import { useCanReadFleetSettings } from '../hooks/useCanWrite';
import SiteAccessDialog, { type UserSiteRole, type UserGroupRole } from '../components/settings/SiteAccessDialog';
import PairDisplayDialog from '../components/settings/PairDisplayDialog';

/** The roles offered for an account: the three, plus a viewer that sees only the topology map (D85). */
type RoleChoice = UserRole | 'topology';
const roleChoiceOf = (u: User): RoleChoice => ((u as User & { topology_only?: boolean }).topology_only ? 'topology' : u.role);

const ROLE_META: Record<RoleChoice, { label: string; color: string; desc: string }> = {
  admin:    { label: 'Admin',    color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',    desc: 'Full access including user management' },
  operator: { label: 'Operator', color: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400', desc: 'Manage devices and configs, no user admin' },
  viewer:   { label: 'Viewer',   color: 'bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300',   desc: 'Read-only access' },
  topology: { label: 'Topology viewer', color: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300', desc: 'The topology map only: names and status, read-only' },
};

function RoleBadge({ role }: { role: string }) {
  const meta = ROLE_META[role as RoleChoice] ?? ROLE_META.viewer;
  return (
    <span className={clsx('whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full', meta.color)}>
      {meta.label}
    </span>
  );
}

interface EditUserState {
  id: number;
  username: string;
  currentRole: RoleChoice;
  role: RoleChoice;
  password: string;
  confirmPassword: string;
}

interface SettingsSection {
  key: string;
  label: string;
  icon: LucideIcon;
  description: string;
  adminOnly?: boolean;
  requiresSettings?: boolean;
}

const accountSections: SettingsSection[] = [
  { key: 'general', label: 'Preferences', icon: Settings, description: 'Personal display settings for this account and browser.' },
  { key: 'security', label: 'Sign-in', icon: Key, description: 'Manage how you sign in to MikroMan.' },
];

const fleetSettingsGroups: { label: string; sections: SettingsSection[] }[] = [
  {
    label: 'Access & Security',
    sections: [
      { key: 'users', label: 'Users', icon: Users, description: 'Manage accounts, roles, and which sites each account can access.' },
      { key: 'sso', label: 'SSO / OIDC', icon: LogIn, description: 'Connect an OpenID Connect provider for this installation.' },
      { key: 'loginlimits', label: 'Login Limits', icon: Lock, description: 'Control password login attempts to this installation.', requiresSettings: true },
      { key: 'certificate', label: 'Certificate', icon: Lock, description: 'Manage the HTTPS certificate served by MikroMan.' },
      { key: 'sshkeys', label: 'SSH Keys', icon: Key, description: 'Manage SSH keys used to connect to managed devices.', adminOnly: true },
      { key: 'audit', label: 'Audit Log', icon: ClipboardList, description: 'Review recorded activity across this installation.' },
    ],
  },
  {
    label: 'Fleet',
    sections: [
      { key: 'poller', label: 'Polling', icon: Activity, description: 'Inspect the poller and configure collection defaults for managed devices.', requiresSettings: true },
      { key: 'firewalllogs', label: 'Firewall Logs', icon: Flame, description: 'Configure collection of firewall packet logs.' },
      { key: 'dns', label: 'DNS Logs', icon: Waypoints, description: 'Connect DNS sources to show the names clients look up.' },
      { key: 'alerting', label: 'Alerting', icon: Bell, description: 'Choose what triggers an alert and where it goes.', requiresSettings: true },
      { key: 'automation', label: 'Automation', icon: Zap, description: 'Manage API tokens, scheduled reports, and outgoing webhooks.' },
      { key: 'tags', label: 'Tags', icon: ShieldCheck, description: 'Manage the tags available for devices across the fleet.' },
      { key: 'maintenance', label: 'Maintenance', icon: Settings, description: 'Schedule maintenance windows for managed devices.', requiresSettings: true },
      { key: 'changesafety', label: 'Change Control', icon: ShieldAlert, description: 'Configure Change Guard, configuration snapshots, and config health.', requiresSettings: true },
      { key: 'devicebackups', label: 'Device Backups', icon: HardDrive, description: 'Schedule RouterOS backups, and choose their format and whether to include secrets.', requiresSettings: true },
    ],
  },
  {
    label: 'Platform',
    sections: [
      { key: 'health', label: 'MikroMan Health', icon: Gauge, description: 'See the CPU, memory, swap, and disk of the server MikroMan runs on, over the last hour.' },
      { key: 'defaults', label: 'General', icon: Settings, description: 'Manage installation-wide time settings, encryption, and usage reporting.', requiresSettings: true },
      { key: 'retention', label: 'Data Retention', icon: Database, description: 'Set how long this installation keeps collected data.', requiresSettings: true },
      { key: 'platformbackup', label: 'Server Backup', icon: HardDrive, description: 'Back up or restore MikroMan itself. Device configuration exports and metrics stay separate.' },
      { key: 'darksite', label: 'Local-Only Mode', icon: Moon, description: 'Control which features can make external requests.' },
      { key: 'ai', label: 'AI Connections', icon: Bot, description: 'Manage the AI providers available to this installation.' },
    ],
  },
];

export default function SettingsPage() {
  const { formatDateTime, formatTime, timeFormat } = useDateTimeFormat();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const isAdmin = user?.role === 'admin';
  // Timezone for scheduled work. The browser's zone is offered as a shortcut
  // because it is almost always what the operator means.
  // UTC is put first explicitly. Intl.supportedValuesOf('timeZone') lists 418
  // canonical zones and UTC is not among them, so the default value matched no
  // <option> and the browser displayed the first entry instead: every install
  // on the default showed its backups scheduled in "Africa/Abidjan". Right only
  // because Abidjan also sits at UTC+0.
  const timezoneOptions = useMemo<string[]>(() => {
    const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    let zones: string[] = [];
    try {
      zones = supported ? supported('timeZone') : [];
    } catch {
      zones = [];
    }
    return ['UTC', ...zones.filter((z) => z !== 'UTC')];
  }, []);
  const browserTimezone = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; }
  }, []);

  const settingsReader = useCanReadFleetSettings();
  const { hash, key: locationKey } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const accountGroup = { label: 'My Account', sections: accountSections };
  const tabGroups = settingsReader ? [accountGroup, ...fleetSettingsGroups.map((group) => ({
    ...group,
    sections: group.sections.filter((section) => isAdmin || !section.adminOnly),
  }))] : [accountGroup];
  const askedTab = searchParams.get('tab');
  const activeGroup = tabGroups.find((group) => group.sections.some((section) => section.key === askedTab)) ?? accountGroup;
  const activeSection = activeGroup.sections.find((section) => section.key === askedTab) ?? accountSections[0];
  const activeTab = activeSection.key;
  const accountSection = accountSections.includes(activeSection);
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const settingsNav = useRef<HTMLElement>(null);
  const previousTab = useRef(activeTab);
  useEffect(() => {
    if (previousTab.current !== activeTab) {
      previousTab.current = activeTab;
      sectionHeading.current?.focus();
    }
    const nav = settingsNav.current;
    const currentLink = nav?.querySelector('[aria-current="page"]');
    if (!nav?.clientHeight || !currentLink) return;

    const bounds = nav.getBoundingClientRect();
    const link = currentLink.getBoundingClientRect();
    if (link.bottom > bounds.bottom) nav.scrollTop += link.bottom - bounds.bottom;
    else if (link.top < bounds.top) nav.scrollTop -= bounds.top - link.top;
  }, [activeTab]);

  const { data: loginHints } = useQuery({
    queryKey: ['login-hints'],
    queryFn: () => authApi.loginHints().then((r) => r.data),
    staleTime: 300_000,
  });
  const passwordLogin = loginHints?.password_login !== false;

  const [auditSearch, setAuditSearch] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState('#6366f1');

  // ─── App settings ─────────────────────────────────────────────────────────
  const appSettings = useQuery({
    queryKey: ['settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    enabled: settingsReader,
  });
  const settings = appSettings.data ?? {};
  const appTimezone = (settings['app_timezone'] as string) || 'UTC';

  const updateSettingsMutation = useMutation({
    scope: { id: 'app-settings-update' },
    mutationFn: ({ data }: { data: Record<string, unknown>; tab: string }) => settingsApi.update(data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['settings'] }),
  });
  const saveSettings = (data: Record<string, unknown>) => updateSettingsMutation.mutate({ data, tab: activeTab });

  // ─── Users ────────────────────────────────────────────────────────────────
  const { data: users = [] } = useQuery({
    queryKey: ['settings-users'],
    queryFn: () => settingsApi.getUsers().then((r) => r.data as User[]),
    // Fleet admins, and operators read-only; the server refuses everyone else.
    enabled: settingsReader,
  });

  const [newUser, setNewUser] = useState({ username: '', password: '', role: 'viewer' as RoleChoice });
  const [userError, setUserError] = useState('');
  const [userSuccess, setUserSuccess] = useState('');
  const [editUser, setEditUser] = useState<EditUserState | null>(null);
  // Per-site access (P1-7): the users list returns each account's site roles.
  const [accessUser, setAccessUser] = useState<User | null>(null);
  // Displays (#581): pairing a screen, and the result of signing an account out everywhere.
  const [pairing, setPairing] = useState(false);
  const [usersNotice, setUsersNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const siteRolesOf = (u: User): UserSiteRole[] => (u as User & { site_roles?: UserSiteRole[] }).site_roles ?? [];
  const groupRolesOf = (u: User): UserGroupRole[] => (u as User & { group_roles?: UserGroupRole[] }).group_roles ?? [];
  const isLimited = (u: User) => siteRolesOf(u).length > 0 || groupRolesOf(u).length > 0;
  const [editError, setEditError] = useState('');

  const createUserMutation = useMutation({
    mutationFn: () => settingsApi.createUser(newUser),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-users'] });
      setNewUser({ username: '', password: '', role: 'viewer' });
      setUserSuccess('User created successfully');
      setUserError('');
      setTimeout(() => setUserSuccess(''), 3000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUserError(msg || 'Failed to create user');
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: { role?: string; password?: string } }) =>
      settingsApi.updateUser(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-users'] });
      setEditUser(null);
      setEditError('');
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setEditError(msg || 'Failed to update user');
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: (id: number) => settingsApi.deleteUser(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['settings-users'] }),
  });

  const signOutUserMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: number) => settingsApi.signOutUser(id),
    onSuccess: (r) => setUsersNotice({ ok: true, text: r.data.message }),
    onError: (e: { response?: { data?: { error?: string } } }) =>
      setUsersNotice({ ok: false, text: e.response?.data?.error ?? 'Could not sign the account out.' }),
  });

  const handleUpdateUser = () => {
    if (!editUser) return;
    if (editUser.password && editUser.password !== editUser.confirmPassword) {
      setEditError('Passwords do not match');
      return;
    }
    const data: { role?: string; password?: string } = {};
    if (editUser.role !== editUser.currentRole) data.role = editUser.role;
    if (editUser.password) data.password = editUser.password;
    if (!data.role && !data.password) {
      setEditUser(null);
      return;
    }
    updateUserMutation.mutate({ id: editUser.id, data });
  };

  // ─── Password change ───────────────────────────────────────────────────────
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');

  // ─── TOTP / 2FA ────────────────────────────────────────────────────────────
  const [totpSetupData, setTotpSetupData] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [totpSetupPassword, setTotpSetupPassword] = useState('');
  const [totpDisablePassword, setTotpDisablePassword] = useState('');
  const [totpMsg, setTotpMsg] = useState('');
  const [totpError, setTotpError] = useState('');

  const { data: totpStatus, refetch: refetchTotpStatus } = useQuery({
    queryKey: ['totp-status'],
    queryFn: () => authApi.totpStatus().then((r) => r.data),
    enabled: activeTab === 'security',
  });

  const startTotpSetupMutation = useMutation({
    mutationFn: () => authApi.totpSetup(totpSetupPassword),
    onSuccess: (res) => { setTotpSetupData(res.data); setTotpConfirmCode(''); setTotpSetupPassword(''); setTotpError(''); },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setTotpError(msg || 'Failed to start TOTP setup');
    },
  });

  const confirmTotpMutation = useMutation({
    mutationFn: () => authApi.totpConfirm(totpConfirmCode),
    onSuccess: () => {
      setTotpSetupData(null);
      setTotpConfirmCode('');
      setTotpMsg('Two-factor authentication enabled.');
      setTotpError('');
      refetchTotpStatus();
      setTimeout(() => setTotpMsg(''), 4000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setTotpError(msg || 'Invalid code');
    },
  });

  const disableTotpMutation = useMutation({
    mutationFn: () => authApi.totpDisable(totpDisablePassword),
    onSuccess: () => {
      setTotpDisablePassword('');
      setTotpMsg('Two-factor authentication disabled.');
      setTotpError('');
      refetchTotpStatus();
      setTimeout(() => setTotpMsg(''), 4000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setTotpError(msg || 'Failed to disable TOTP');
    },
  });

  const changePasswordMutation = useMutation({
    mutationFn: () => authApi.changePassword(pwForm.current, pwForm.next),
    onSuccess: () => {
      setPwForm({ current: '', next: '', confirm: '' });
      setPwSuccess('Password changed successfully');
      setPwError('');
      setTimeout(() => setPwSuccess(''), 3000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setPwError(msg || 'Failed to change password');
    },
  });

  // ─── Certificate ──────────────────────────────────────────────────────────
  const { data: certInfo, isLoading: certLoading } = useQuery({
    queryKey: ['cert'],
    queryFn: () => certApi.get().then((r) => r.data as CertInfo),
    enabled: activeTab === 'certificate',
  });
  const { data: acmeSettings, isLoading: acmeLoading, error: acmeLoadError } = useQuery({
    queryKey: ['cert-acme'],
    queryFn: () => certApi.getAcme().then((r) => r.data),
    enabled: activeTab === 'certificate' && settingsReader && !!certInfo && !certInfo.http_only,
  });
  const [acmeForm, setAcmeForm] = useState({ domain: '', email: '', server: '' });
  const [acmeError, setAcmeError] = useState('');
  const [acmeSuccess, setAcmeSuccess] = useState('');
  useEffect(() => {
    if (acmeSettings) {
      setAcmeForm({ domain: acmeSettings.domain, email: acmeSettings.email, server: acmeSettings.server });
    }
  }, [acmeSettings]);
  const acmeMutation = useMutation({
    mutationFn: (settings: { domain: string; email: string; server: string } | null) =>
      settings ? certApi.updateAcme(settings) : certApi.resetAcme(),
    onSuccess: (_data, settings) => {
      queryClient.invalidateQueries({ queryKey: ['cert-acme'] });
      setAcmeError('');
      setAcmeSuccess(settings ? 'ACME settings saved.' : 'Now using the ACME values from the deployment environment.');
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setAcmeError(msg || 'Failed to save ACME settings');
      setAcmeSuccess('');
    },
  });

  const [certUpload, setCertUpload] = useState({ certificate: '', private_key: '' });
  const [certError, setCertError] = useState('');
  const [certSuccess, setCertSuccess] = useState('');
  const certFileRef = useRef<HTMLInputElement>(null);
  const keyFileRef = useRef<HTMLInputElement>(null);

  const regenerateMutation = useMutation({
    mutationFn: () => certApi.regenerate(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cert'] });
      setCertSuccess('Self-signed certificate regenerated. Nginx will reload in a few seconds.');
      setCertError('');
      setTimeout(() => setCertSuccess(''), 6000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setCertError(msg || 'Failed to regenerate certificate');
    },
  });

  const uploadMutation = useMutation({
    mutationFn: () => certApi.upload(certUpload.certificate, certUpload.private_key),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cert'] });
      setCertUpload({ certificate: '', private_key: '' });
      setCertSuccess('Certificate installed. Nginx will reload in a few seconds.');
      setCertError('');
      setTimeout(() => setCertSuccess(''), 6000);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setCertError(msg || 'Failed to install certificate');
    },
  });

  const readFile = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target?.result as string);
      reader.onerror = reject;
      reader.readAsText(file);
    });


  // ─── Tags ─────────────────────────────────────────────────────────────────
  const { data: tags = [] } = useQuery({
    queryKey: ['tags'],
    queryFn: () => tagsApi.list().then((r) => r.data),
    enabled: activeTab === 'tags',
  });

  const createTagMutation = useMutation({
    mutationFn: () => tagsApi.create(newTagName.trim(), newTagColor),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tags'] });
      setNewTagName('');
    },
  });

  const deleteTagMutation = useMutation({
    mutationFn: (id: number) => tagsApi.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tags'] }),
  });

  // ─── Maintenance Windows ───────────────────────────────────────────────────
  // ─── Audit Log ────────────────────────────────────────────────────────────

  const { data: auditData } = useQuery({
    queryKey: ['audit-log', auditPage, auditSearch],
    queryFn: () => auditLogApi.list({ page: auditPage, limit: 50, search: auditSearch || undefined }).then((r) => r.data),
    enabled: activeTab === 'audit',
  });
  const auditPages = Math.max(1, Math.ceil((auditData?.total ?? 0) / 50));

  // ─── Alerting ──────────────────────────────────────────────────────────────
  const { data: alertRules = [] } = useQuery({
    queryKey: ['alert-rules'],
    queryFn: () => alertsApi.getRules().then((r) => r.data),
    enabled: activeTab === 'alerting',
  });

  const { data: alertChannels = [] } = useQuery({
    queryKey: ['alert-channels'],
    queryFn: () => alertsApi.getChannels().then((r) => r.data),
    enabled: activeTab === 'alerting',
  });

  const { data: alertHistory = [] } = useQuery({
    queryKey: ['alert-history'],
    queryFn: () => alertsApi.getHistory(20).then((r) => r.data),
    enabled: activeTab === 'alerting',
  });
  const alertHistoryHeading = useRef<HTMLHeadingElement>(null);
  const settingsLoaded = Boolean(appSettings.data);
  useEffect(() => {
    if (activeTab === 'alerting' && hash === '#alert-history' && settingsLoaded) {
      const heading = alertHistoryHeading.current;
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView();
    }
  }, [activeTab, hash, locationKey, settingsLoaded]);

  const updateRuleMutation = useMutation({
    mutationFn: ({ type, data }: { type: string; data: Partial<AlertRule> }) =>
      alertsApi.updateRule(type, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['alert-rules'] }),
  });

  type ChannelFormState = {
    name: string;
    type: AlertChannel['type'];
    enabled: boolean;
    config: Record<string, unknown>;
    site_ids: number[] | null;
    event_types: string[] | null;
  };

  const EMPTY_FORM: ChannelFormState = { name: '', type: 'slack', enabled: true, config: {}, site_ids: null, event_types: null };
  const [chModal, setChModal] = useState<{ mode: 'add' | 'edit'; id?: number } | null>(null);
  const [chForm, setChForm] = useState<ChannelFormState>(EMPTY_FORM);
  const [chError, setChError] = useState('');
  const [chTestStatus, setChTestStatus] = useState<Record<number, 'idle' | 'testing' | 'ok' | 'err'>>({});
  const [chTestMsg, setChTestMsg] = useState<Record<number, string>>({});

  const saveChannelMutation = useMutation({
    mutationFn: () =>
      chModal?.mode === 'edit' && chModal.id != null
        ? alertsApi.updateChannel(chModal.id, chForm)
        : alertsApi.createChannel(chForm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-channels'] });
      setChModal(null);
      setChForm(EMPTY_FORM);
      setChError('');
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setChError(msg || 'Failed to save channel');
    },
  });

  const deleteChannelMutation = useMutation({
    mutationFn: (id: number) => alertsApi.deleteChannel(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['alert-channels'] }),
  });

  const testChannel = async (id: number) => {
    setChTestStatus((s) => ({ ...s, [id]: 'testing' }));
    setChTestMsg((s) => ({ ...s, [id]: '' }));
    try {
      await alertsApi.testChannel(id);
      setChTestStatus((s) => ({ ...s, [id]: 'ok' }));
      setChTestMsg((s) => ({ ...s, [id]: 'Test message sent!' }));
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Test failed';
      setChTestStatus((s) => ({ ...s, [id]: 'err' }));
      setChTestMsg((s) => ({ ...s, [id]: msg }));
    }
    setTimeout(() => setChTestStatus((s) => ({ ...s, [id]: 'idle' })), 6000);
  };

  const RULE_LABELS: Record<string, string> = {
    device_offline: 'Device goes offline',
    device_online: 'Device comes back online',
    log_error: 'Log error detected',
    log_warning: 'Log warning detected',
    high_cpu: 'High CPU usage',
    high_memory: 'High memory usage',
    cert_expiry: 'Certificate expiring soon',
    device_discovered: 'New device discovered',
    client_new: 'New client: a client turns up in its site for the first time (choose which devices report it below)',
    device_degraded: 'Device degraded (power supply, fan or temperature)',
    device_identity_changed: 'Device certificate or SSH host key changed',
    device_health_restored: 'Device hardware healthy again',
    // The two rules that showed without a caption (#223).
    config_drift: 'Configuration changed on a device',
    firmware_update_available: 'RouterOS update available',
    cve_active: 'Serious RouterOS CVE affects the fleet (exploited, critical or high)',
    wireguard_stale: 'WireGuard peer stale: no handshake for longer than the threshold (minutes)',
    interface_errors: 'Interface errors: bad frames on a port, per minute averaged over 5 minutes (threshold)',
    interface_flapping: 'Interface flapping: a port went down this many times in an hour (threshold)',
    interface_overflow: 'Port congestion: frames dropped because a port\'s receive buffer was full (rx-overflow), per minute averaged over 5 minutes (threshold). Congestion, not a bad link',
    optic_degraded: "Optic light level: this many dB away from the port's usual level either way, past a receive limit below, or the module at 70 °C (threshold, dB)",
    link_speed_drop: 'Link speed drop: a port linked below its usual speed (a 1G uplink at 100M) or at half duplex, usually a bad cable, connector or PoE injector',
    routing_peer_down: 'Routing peer down: a BGP session, OSPF neighbour or IS-IS adjacency that was up has been down this long (threshold, minutes)',
    tunnel_down: 'Tunnel down: an IPsec peer, EoIP, GRE or IPIP tunnel, or PPPoE client that was up has been down this long (threshold, minutes)',
    wan_failover: 'WAN failover: a router with failover set up switched to its backup uplink',
    wan_recovered: 'WAN recovered: a router with failover set up is back on its main uplink',
    monitor_unreachable: 'Ping monitoring: a monitored map node or client stopped answering ping',
    monitor_recovered: 'Ping monitoring: a monitored map node or client answers ping again',
    mlag_degraded: 'MLAG degraded: a critical MLAG problem — not connected, both peers primary, peer link down, a bond cabled to two devices, or a heartbeat storm',
    platform_backup_failed: 'Platform backup failed: a backup of MikroMan itself failed or didn’t reach a destination',
    scheduled_command_failed: 'Scheduled command failed: a scheduled bulk command failed on a device, halted, or didn’t run (each schedule can turn this off)',
    timed_change_failed: 'Timed change failed: a port change set to change back at a time didn’t: missed while the switch was off, not back as it was, or its scheduler entry removed early',
    device_cert_renewal_failed: 'Device certificate renewal failed: the manager couldn’t renew a certificate its CA issued to a device',
    disk_space_low: 'Disk nearly full: the disk MikroMan is on is this full (threshold, %)',
  };

  /** A rule's name without its explanation: "Tunnel down", not the whole sentence. */
  const shortRuleLabel = (t: string) => (RULE_LABELS[t] ?? t).split(':')[0].trim();

  const cfgStr = (key: string) => (chForm.config[key] as string) ?? '';
  const setCfg = (key: string, val: unknown) =>
    setChForm((f) => ({ ...f, config: { ...f.config, [key]: val } }));

  const saveFeedback = (...prefixes: string[]) => {
    const { variables, isPending, isSuccess, isError } = updateSettingsMutation;
    if (variables?.tab !== activeTab || !Object.keys(variables.data).some((key) => prefixes.some((prefix) => key.startsWith(prefix)))) return null;
    return (
      <p role="status" className={clsx('my-2 text-sm', isError ? 'text-bad' : 'text-ink-2')}>
        {isPending && 'Saving…'}
        {isSuccess && 'Settings saved.'}
        {isError && 'This change was not saved.'}
      </p>
    );
  };

  const sectionContent = (
    <>
      {activeTab === 'general' && (
        <div className="settings-group">
          <TimeFormatSetting />
          {settingsReader && <AppearanceCard />}
        </div>
      )}

      {activeTab === 'loginlimits' && (
        <div className="settings-group">
          {/* Login Rate Limit */}
          <div className="settings-section">
            <p className="text-xs text-ink-3 mb-4">
              Slows down password guessing. Each IP address gets a set number of sign-in attempts per time window, successful ones included. After that, sign-in is refused until the window ends. Changes apply within a minute.
            </p>
            {saveFeedback('login_rate_limit_')}
            <div className="space-y-3">
              {[
                { key: 'login_rate_limit_max', label: 'Attempts per IP address', unit: 'Default 10' },
                { key: 'login_rate_limit_window_sec', label: 'Time window, in seconds', unit: 'Default 60' },
              ].map(({ key, label, unit }) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <div>
                    <label htmlFor={key} className="text-sm font-medium text-ink-2">{label}</label>
                    <div className="text-xs text-ink-3">{unit}</div>
                  </div>
                  <NumberSetting
                    id={key}
                    className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                    value={settings[key] as number ?? ''}
                    onCommit={(v) => saveSettings({ [key]: v })}
                    min="1"
                    step="1"
                    disabled={!isAdmin}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'changesafety' && (
        <div className="settings-group">
          {/* Configuration Snapshots */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Configuration Snapshots</h3>
            <p className="text-xs text-ink-3 mb-4">
              Periodically captures each device&apos;s <code className="font-mono">/export</code> for the Config History / drift detection feature.
              This runs <strong>over SSH</strong>, so it only executes on devices that have <strong>SSH credentials configured</strong> — devices without them are skipped (no connection is attempted).
            </p>
            {saveFeedback('config_snapshot_')}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-ink-2">Enable config snapshots</div>
                <SettingsToggle
                  label="Enable config snapshots"
                  checked={settings['config_snapshot_enabled'] !== false}
                  onChange={() => saveSettings({ config_snapshot_enabled: settings['config_snapshot_enabled'] === false })}
                  disabled={!isAdmin}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-ink-2">Only after a logged change</div>
                  <div className="text-xs text-ink-3">
                    Each interval, export only if the device&apos;s log shows a configuration change since the last snapshot,
                    and at least once a day. Fewer SSH logins in the device&apos;s log. Off: export every interval.
                  </div>
                </div>
                <SettingsToggle
                  label="Only after a logged change"
                  checked={settings['config_snapshot_on_change'] !== false}
                  onChange={() => saveSettings({ config_snapshot_on_change: settings['config_snapshot_on_change'] === false })}
                  disabled={!isAdmin || settings['config_snapshot_enabled'] === false}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label htmlFor="config-snapshot-interval" className="text-sm font-medium text-ink-2">Snapshot interval</label>
                  <div className="text-xs text-ink-3">minutes</div>
                </div>
                <NumberSetting
                  id="config-snapshot-interval"
                  className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                  value={settings['config_snapshot_interval_min'] as number ?? 60}
                  onCommit={(v) => saveSettings({ config_snapshot_interval_min: v })}
                  min="15"
                  step="15"
                  disabled={!isAdmin || settings['config_snapshot_enabled'] === false}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label htmlFor="config-snapshot-retention" className="text-sm font-medium text-ink-2">Retention</label>
                  <div className="text-xs text-ink-3">snapshots kept per device</div>
                </div>
                <NumberSetting
                  id="config-snapshot-retention"
                  className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                  value={settings['config_snapshot_retention'] as number ?? 30}
                  onCommit={(v) => saveSettings({ config_snapshot_retention: v })}
                  min="1"
                  step="1"
                  disabled={!isAdmin || settings['config_snapshot_enabled'] === false}
                />
              </div>
            </div>
          </div>

          {/* Change Guard */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Change Guard</h3>
            <p className="text-xs text-ink-3 mb-4">
              Before a change that could cut the manager off, the device arms its own revert. If the manager
              can&apos;t reach it afterwards, the device puts the change back by itself.
            </p>
            {saveFeedback('change_guard_')}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-ink-2">Protect risky changes</div>
                <SettingsToggle
                  label="Protect risky changes"
                  checked={settings['change_guard_enabled'] !== false}
                  onChange={() => saveSettings({ change_guard_enabled: settings['change_guard_enabled'] === false })}
                  disabled={!isAdmin}
                />
              </div>
              <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:gap-4">
                <div>
                  <label htmlFor="change-guard-mode" className="text-sm font-medium text-ink-2">How it reverts</label>
                  <div className="text-xs text-ink-3 mt-0.5 max-w-md">
                    {settings['change_guard_mode'] === 'script'
                      ? 'Puts back only what the change touched, with no reboot. Works with a RouterOS login in the write group. Changes it can\u2019t cover (bulk commands, firmware, routing, WireGuard, wireless) use a full restore instead.'
                      : 'Restores the whole configuration from a backup taken just before the change, and reboots. Needs the policy permission on the RouterOS login (the full group has it).'}
                    {' '}<a className="underline" href={docsUrl('change-guard/#settings')} target="_blank" rel="noreferrer">More</a>
                  </div>
                </div>
                <select
                  id="change-guard-mode"
                  className="input w-44 disabled:opacity-50 disabled:cursor-not-allowed"
                  value={settings['change_guard_mode'] === 'script' ? 'script' : 'binary'}
                  onChange={(e) => saveSettings({ change_guard_mode: e.target.value })}
                  disabled={!isAdmin || settings['change_guard_enabled'] === false}
                >
                  <option value="binary">Full restore (reboots)</option>
                  <option value="script">Targeted, no reboot</option>
                </select>
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="change-guard-timeout" className="text-sm font-medium text-ink-2">Revert after</label>
                  <div className="text-xs text-ink-3">seconds without contact (60 to 900)</div>
                </div>
                <NumberSetting
                  id="change-guard-timeout"
                  className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                  value={settings['change_guard_timeout_sec'] as number ?? 120}
                  onCommit={(v) => saveSettings({ change_guard_timeout_sec: Math.min(900, Math.max(60, v)) })}
                  min="60"
                  max="900"
                  step="10"
                  disabled={!isAdmin || settings['change_guard_enabled'] === false}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-ink-2">Back up before each change</div>
                  <div className="text-xs text-ink-3 mt-0.5 max-w-md">
                    Saves a backup to the Backups list first, so a change you confirmed can still be undone later.
                    Skipped when the device was backed up in the last 10 minutes; the newest 20 are kept per device.
                  </div>
                </div>
                <SettingsToggle
                  label="Back up before each change"
                  checked={settings['change_guard_pre_backup'] !== false}
                  onChange={() => saveSettings({ change_guard_pre_backup: settings['change_guard_pre_backup'] === false })}
                  disabled={!isAdmin}
                />
              </div>
            </div>
          </div>

          {/* Config Health */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Config Health</h3>
            <p className="text-xs text-ink-3 mb-4">
              A standing audit of each device&apos;s live configuration for things RouterOS accepts but
              that don&apos;t work, shown on the Operations dashboard and each device&apos;s Config Health
              card. Read-only on the device.
            </p>
            {saveFeedback('config_health_')}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-ink-2">Run the audit automatically</div>
                <SettingsToggle
                  label="Run the audit automatically"
                  checked={settings['config_health_enabled'] !== false}
                  onChange={() => saveSettings({ config_health_enabled: settings['config_health_enabled'] === false })}
                  disabled={!isAdmin}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <label htmlFor="config-health-interval" className="text-sm font-medium text-ink-2">How often</label>
                <select
                  id="config-health-interval"
                  className="input w-36 disabled:opacity-50 disabled:cursor-not-allowed"
                  value={String(settings['config_health_interval_min'] ?? 60)}
                  onChange={(e) => saveSettings({ config_health_interval_min: Number(e.target.value) })}
                  disabled={!isAdmin || settings['config_health_enabled'] === false}
                >
                  {[[15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Hourly'], [240, 'Every 4 hours'],
                    [720, 'Every 12 hours'], [1440, 'Daily']].map(([v, label]) => (
                    <option key={v} value={String(v)}>{label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'devicebackups' && (
        <div className="settings-group">
          {/* Scheduled Backups */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Scheduled Backups</h3>
            <p className="text-xs text-ink-3 mb-4">
              Automatically backs up all online devices on a schedule via SSH export.
              Find the exports under <Link className="font-medium text-ink underline underline-offset-2" to="/backups">Operations → Backups</Link>.
            </p>
            {saveFeedback('backup_schedule_')}
            {(() => {
              const enabled = !!settings['backup_schedule_enabled'];
              const sched = parseBackupCron(settings['backup_schedule_cron'] as string);
              const controlsDisabled = !isAdmin || !enabled;
              // Showing the clock in the chosen zone makes a wrong setting
              // obvious immediately, rather than at 2am three days later.
              let currentTimeInAppTz = '';
              try {
                currentTimeInAppTz = formatTime(new Date(), { timeZone: appTimezone });
              } catch { currentTimeInAppTz = 'unknown zone'; }
              const apply = (next: typeof sched) =>
                saveSettings({ backup_schedule_cron: scheduleToCron(next) });
              return (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium text-ink-2">Enable scheduled backups</div>
                    <SettingsToggle
                      label="Enable scheduled backups"
                      checked={enabled}
                      onChange={() => saveSettings({ backup_schedule_enabled: !enabled })}
                      disabled={!isAdmin}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {/* Frequency */}
                    <div>
                      <label htmlFor="device-backup-frequency" className="block text-xs font-medium text-ink-3 mb-1">Frequency</label>
                      <select
                        id="device-backup-frequency"
                        className="input w-full text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                        value={sched.frequency}
                        disabled={controlsDisabled}
                        onChange={(e) => apply({ ...sched, frequency: e.target.value as BackupFrequency })}
                      >
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="monthly">Monthly</option>
                      </select>
                    </div>

                    {/* Day selector — weekly or monthly */}
                    {sched.frequency === 'weekly' && (
                      <div>
                        <label htmlFor="device-backup-weekday" className="block text-xs font-medium text-ink-3 mb-1">Day of week</label>
                        <select
                          id="device-backup-weekday"
                          className="input w-full text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                          value={sched.weekday}
                          disabled={controlsDisabled}
                          onChange={(e) => apply({ ...sched, weekday: parseInt(e.target.value, 10) })}
                        >
                          {WEEKDAY_NAMES.map((name, i) => (
                            <option key={i} value={i}>{name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {sched.frequency === 'monthly' && (
                      <div>
                        <label htmlFor="device-backup-monthday" className="block text-xs font-medium text-ink-3 mb-1">Day of month</label>
                        <select
                          id="device-backup-monthday"
                          className="input w-full text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                          value={sched.dayOfMonth}
                          disabled={controlsDisabled}
                          onChange={(e) => apply({ ...sched, dayOfMonth: parseInt(e.target.value, 10) })}
                        >
                          {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                            <option key={d} value={d}>{ordinal(d)}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Time of day */}
                    <div>
                      <label htmlFor="device-backup-time" className="block text-xs font-medium text-ink-3 mb-1">Time</label>
                      <input
                        id="device-backup-time"
                        type="time"
                        className="input w-full text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                        value={`${String(sched.hour).padStart(2, '0')}:${String(sched.minute).padStart(2, '0')}`}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const [h, m] = e.target.value.split(':').map((n) => parseInt(n, 10));
                          if (Number.isNaN(h) || Number.isNaN(m)) return;
                          apply({ ...sched, hour: h, minute: m });
                        }}
                      />
                    </div>
                  </div>

                  <p className="text-xs text-ink-3">
                    {enabled
                      ? <>Runs <span className="font-medium text-ink-2">{describeBackupSchedule(sched, timeFormat).toLowerCase()}</span>{' '}
                          in <Link className="font-medium text-ink underline underline-offset-2" to="/settings?tab=defaults">{appTimezone}</Link>
                          {' '}(currently {currentTimeInAppTz}).</>
                      : 'Enable to choose a backup schedule.'}
                  </p>
                  {sched.frequency === 'monthly' && (
                    <p className="text-xs text-ink-3">
                      Days are limited to 1–28 so the backup runs every month, including February.
                    </p>
                  )}

                  {/* Not tied to the schedule being on: Backup all uses it too. */}
                  <div>
                    <label htmlFor="backup-concurrency" className="block text-xs font-medium text-ink-3 mb-1">Backups at Once</label>
                    <select
                      id="backup-concurrency"
                      className="input text-sm w-full sm:w-56 disabled:opacity-50 disabled:cursor-not-allowed"
                      value={backupsAtOnce(settings['backup_concurrency'])}
                      disabled={!isAdmin}
                      onChange={(e) => saveSettings({ backup_concurrency: Number(e.target.value) })}
                    >
                      {backupsAtOnceChoices(settings['backup_concurrency']).map((n) => (
                        <option key={n} value={n}>{n === 1 ? '1 (one after another)' : `${n} devices`}</option>
                      ))}
                    </select>
                    <p className="text-xs text-ink-3 mt-1">
                      Used by scheduled backups and by Backup all on the dashboard. Choose a lower number if backups time
                      out, for example on a Raspberry Pi or when devices check logins with RADIUS.
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Passwords and keys in backups (#172) */}
          {(() => {
            const on = settings['backup_include_secrets'] === true;
            return (
              <div className="settings-section">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="font-semibold text-ink mb-1">Include Passwords and Keys in Backups</h3>
                    <p className="text-xs text-ink-3">
                      Without them, RouterOS v7 leaves Wi-Fi keys, VPN and PPP secrets, WireGuard private keys
                      and SNMP communities out of a backup, so a restore can&apos;t bring a device back exactly.
                      With them, those backups are encrypted on disk, marked in the Backups list, and only admins
                      can view or download them. Config History never includes them. RouterOS v6 exports always
                      include them, so v6 backups are handled the same way either way.
                    </p>
                    {saveFeedback('backup_include_secrets')}
                  </div>
                  <SettingsToggle
                    label="Include Passwords and Keys in Backups"
                    checked={on}
                    onChange={() => saveSettings({ backup_include_secrets: !on })}
                    disabled={!isAdmin}
                  />
                </div>
              </div>
            );
          })()}

          {/* RSC exports, binary backups, or both (#641) */}
          {(() => {
            const format = typeof settings['backup_format'] === 'string' ? settings['backup_format'] as string : 'rsc';
            return (
              <div className="settings-section space-y-3">
                <div>
                  <h3 className="font-semibold text-ink mb-1">Backup Format</h3>
                  <p className="text-xs text-ink-3">
                    An RSC export is a script you can read, compare and restore from here. A binary backup is
                    RouterOS&apos;s own .backup file: it brings the same router back exactly, including users and
                    certificates, but you can only download it and load it on the router yourself. Binary backups
                    need SSH, are encrypted on disk, and only admins can download them. Sites and devices can
                    override this.
                  </p>
                  {saveFeedback('backup_format')}
                </div>
                <select
                  aria-label="Backup Format"
                  className="input w-full sm:w-auto text-sm"
                  value={format}
                  disabled={!isAdmin}
                  onChange={(e) => saveSettings({ backup_format: e.target.value })}
                >
                  {BACKUP_FORMAT_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
                <BinaryBackupPassword canEdit={isAdmin} />
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === 'defaults' && (
        <div className="settings-group">
          <section className="settings-section space-y-3">
            <div>
              <h3 className="font-semibold text-ink">Scheduling Time Zone</h3>
              <p className="text-sm text-ink-3">Used for backups, maintenance windows, and other scheduled work.</p>
            </div>
            {saveFeedback('app_timezone')}
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Scheduling Time Zone"
                value={appTimezone}
                disabled={!isAdmin}
                onChange={(e) => saveSettings({ app_timezone: e.target.value })}
                className="input max-w-full sm:w-auto"
              >
                {!timezoneOptions.includes(appTimezone) && <option value={appTimezone}>{appTimezone}</option>}
                {timezoneOptions.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
              {isAdmin && browserTimezone && browserTimezone !== appTimezone && (
                <button type="button" className="btn-secondary text-sm" onClick={() => saveSettings({ app_timezone: browserTimezone })}>
                  Use {browserTimezone}
                </button>
              )}
            </div>
          </section>
          <TimeFormatSetting system />
          <section className="settings-section space-y-3">
            <div>
              <h3 className="font-semibold text-ink"><label htmlFor="session-search-limit">Session Search Limit</label></h3>
              <p className="text-sm text-ink-3">
                How long a search on the Sessions page may run before it&apos;s stopped. Allow more on a slow server; a proxy
                in front of MikroMan may give up sooner.
              </p>
            </div>
            {saveFeedback('sessions_search_')}
            <select
              id="session-search-limit"
              value={sessionSearchLimit(settings['sessions_search_timeout_sec'])}
              disabled={!isAdmin}
              onChange={(e) => saveSettings({ sessions_search_timeout_sec: Number(e.target.value) })}
              className="input max-w-full sm:w-auto"
            >
              {sessionSearchChoices(settings['sessions_search_timeout_sec']).map((n) => <option key={n} value={n}>{n} seconds</option>)}
            </select>
          </section>
          <fieldset disabled={!isAdmin} className="settings-group min-w-0"><EncryptionKeyCard /></fieldset>
          {isAdmin && <UsageStatsCard />}
          <SatelliteImageryCard canEdit={isAdmin} />
        </div>
      )}

      {activeTab === 'health' && settingsReader && <ServerHealthCard />}

      {activeTab === 'retention' && (
        <div className="settings-group">
          {settingsReader && <StorageCard isAdmin={isAdmin} />}
          <div className="settings-section">
            {saveFeedback('retention_', 'netflow_')}
            <div className="space-y-3">
              {[
                { key: 'retention_events_days', label: 'Events retention', desc: 'Auto-delete non-firewall event log entries older than this many days' },
                { key: 'retention_firewall_events_days', label: 'Firewall logs retention', desc: 'Auto-delete firewall packet logs older than this many days' },
                { key: 'retention_proxy_days', label: 'Proxy log retention', desc: 'Auto-delete parsed proxy connection records older than this many days' },
                { key: 'retention_clients_days', label: 'Client retention', desc: 'Auto-delete inactive client records not seen within this many days' },
                { key: 'retention_scan_days', label: 'Scan retention', desc: 'Auto-delete spectral and nearby-AP scan results older than this many days' },
                { key: 'retention_lte_history_days', label: 'LTE history retention', desc: 'Auto-delete LTE cell and band change history older than this many days' },
                { key: 'retention_alert_history_days', label: 'Alert history retention', desc: 'Auto-delete the record of sent alerts older than this many days' },
                { key: 'retention_audit_days', label: 'Audit log retention', desc: 'Auto-delete audit log entries older than this many days' },
                { key: 'retention_availability_days', label: 'Outage history retention', desc: 'Auto-delete ended outages older than this many days (uptime reports look back up to 90)' },
                { key: 'netflow_retention_days', label: 'Traffic detail retention', desc: 'Auto-delete per-client NetFlow time-series data older than this many days' },
                { key: 'netflow_daily_retention_days', label: 'Traffic daily rollup retention', desc: 'Auto-delete per-client daily traffic totals older than this many days' },
                { key: 'retention_sessions_days', label: 'Session log retention', desc: 'Auto-delete NetFlow sessions that ended more than this many days ago' },
                { key: 'retention_destinations_days', label: 'Traffic destinations retention', desc: 'Auto-delete where-it-goes traffic (per client, protocol and remote address, by hour) older than this many days' },
                { key: 'retention_dns_days', label: 'DNS lookup retention', desc: 'Auto-delete lookup counts and answers read from DNS servers older than this many days' },
              ].map(({ key, label, desc }) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <div>
                    <label htmlFor={key} className="text-sm font-medium text-ink-2">{label}</label>
                    <div className="text-xs text-ink-3">{desc}</div>
                  </div>
                  <NumberSetting
                    id={key}
                    className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                    value={settings[key] as number ?? ''}
                    onCommit={(v) => saveSettings({ [key]: v })}
                    min="1"
                    max="3650"
                    disabled={!isAdmin}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'firewalllogs' && <FirewallLogSettingsCard isAdmin={isAdmin} />}

      {activeTab === 'dns' && settingsReader && (
        <fieldset disabled={!isAdmin} className="min-w-0">
          <DnsSourcesCard />
        </fieldset>
      )}

      {activeTab === 'darksite' && <DarkSiteCard isAdmin={isAdmin} />}

      {activeTab === 'poller' && (
        <div className="settings-group">
          <div className="settings-section">
            <PollerHealthCard />
          </div>
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Polling Intervals</h3>
            <p className="text-xs text-ink-3 mb-4">
              The defaults. A site (Sites → edit) or a device (its Overview tab) can override them.
            </p>
            {saveFeedback('polling_fast_interval', 'polling_slow_interval', 'polling_logs_interval')}
            <div className="space-y-3">
              {[
                { key: 'polling_fast_interval', label: 'Fast poll (interface stats, clients)', unit: 'sec' },
                { key: 'polling_slow_interval', label: 'Slow poll (config, VLANs)', unit: 'sec' },
                { key: 'polling_logs_interval', label: 'Log poll (events)', unit: 'sec' },
              ].map(({ key, label, unit }) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <div>
                    <label htmlFor={key} className="text-sm font-medium text-ink-2">{label}</label>
                    <div className="text-xs text-ink-3">{unit}</div>
                  </div>
                  <NumberSetting
                    id={key}
                    className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                    value={settings[key] as number ?? ''}
                    onCommit={(v) => saveSettings({ [key]: v })}
                    min="10"
                    step="10"
                    disabled={!isAdmin}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* MAC Scan */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">MAC Scan</h3>
            <p className="text-xs text-ink-3 mb-4">
              Runs <code className="font-mono">/tool/mac-scan</code> on each switch to map MAC addresses to IP addresses, enriching the Clients section.
            </p>
            {saveFeedback('mac_scan_')}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium text-ink-2">Enable MAC scan</div>
                </div>
                <SettingsToggle
                  label="Enable MAC scan"
                  checked={!!settings['mac_scan_enabled']}
                  onChange={() => saveSettings({ mac_scan_enabled: !settings['mac_scan_enabled'] })}
                  disabled={!isAdmin}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label htmlFor="mac-scan-interval" className="text-sm font-medium text-ink-2">Scan interval</label>
                  <div className="text-xs text-ink-3">seconds</div>
                </div>
                <NumberSetting
                  id="mac-scan-interval"
                  className="input w-24 text-center disabled:opacity-50 disabled:cursor-not-allowed"
                  value={settings['mac_scan_interval'] as number ?? 300}
                  onCommit={(v) => saveSettings({ mac_scan_interval: v })}
                  min="60"
                  step="30"
                  disabled={!isAdmin || !settings['mac_scan_enabled']}
                />
              </div>
            </div>
          </div>

          {/* Reverse DNS */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Reverse DNS Lookup</h3>
            <p className="text-xs text-ink-3 mb-4">
              Performs PTR record lookups on client IP addresses to resolve hostnames. Runs every 5 minutes, filling in clients that have an IP but no hostname.
            </p>
            {saveFeedback('reverse_dns_enabled')}
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-ink-2">Enable reverse DNS</div>
              <SettingsToggle
                label="Enable reverse DNS"
                checked={!!settings['reverse_dns_enabled']}
                onChange={() => saveSettings({ reverse_dns_enabled: !settings['reverse_dns_enabled'] })}
                disabled={!isAdmin}
              />
            </div>
          </div>

          <fieldset disabled={!isAdmin} className="settings-group min-w-0">
            <PollModulesCard
              settings={settings}
              onChange={saveSettings}
              saving={updateSettingsMutation.isPending}
            />
            <div className="px-5 empty:hidden sm:px-7">{saveFeedback('poll_')}</div>
            <FirmwareTimeoutCard
              settings={settings}
              onSave={saveSettings}
              saving={updateSettingsMutation.isPending}
            />
            <div className="px-5 empty:hidden sm:px-7">{saveFeedback('firmware_')}</div>
            <RemoteSiteExpiryCard
              settings={settings}
              onSave={(data) => updateSettingsMutation.mutateAsync({ data, tab: activeTab })}
              saving={updateSettingsMutation.isPending}
            />
            <div className="px-5 empty:hidden sm:px-7">{saveFeedback('remote_site_')}</div>
          </fieldset>
        </div>
      )}

      {activeTab === 'users' && (
        <div className="settings-group">
          {accessUser && (
            <SiteAccessDialog
              user={{ ...accessUser, site_roles: siteRolesOf(accessUser), group_roles: groupRolesOf(accessUser) }}
              isSelf={accessUser.id === user?.id}
              onClose={() => setAccessUser(null)}
            />
          )}
          {/* Role legend */}
          <div className="settings-section">
            <h3 className="mb-4 font-semibold text-ink">
              Role Permissions
            </h3>
            <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
              {(Object.entries(ROLE_META) as [RoleChoice, typeof ROLE_META[RoleChoice]][]).map(([role, meta]) => (
                <div key={role} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3 [&>:first-child]:justify-self-start">
                  <RoleBadge role={role} />
                  <span className="text-xs text-ink-3">{meta.desc}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Users table */}
          {pairing && <PairDisplayDialog users={users as User[]} onClose={() => setPairing(false)} />}
          <div className="settings-section">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
              <h3 className="text-sm font-semibold text-ink">
                System Users ({(users as User[]).length})
              </h3>
              {isAdmin && (
                <button className="btn-secondary text-xs flex items-center gap-1.5" onClick={() => setPairing(true)}>
                  <Tv className="w-3.5 h-3.5" /> Pair a display
                </button>
              )}
            </div>
            {usersNotice && (
              <div className={clsx('px-4 py-2 text-sm border-b border-line',
                usersNotice.ok ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>
                {usersNotice.text}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line-soft">
                    <th className="table-header px-4 py-2.5 text-left">Username</th>
                    <th className="table-header px-4 py-2.5 text-left">Role</th>
                    <th className="table-header px-4 py-2.5 text-left">Access</th>
                    <th className="table-header px-4 py-2.5 text-left">Created</th>
                    <th className="table-header px-4 py-2.5 w-20" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft table-zebra">
                  {(users as User[]).map((u) => (
                    <tr key={u.id} className="hover:bg-surface-2">
                      <td className="px-4 py-2.5 font-medium text-ink">
                        <div className="flex items-center gap-2">
                          {u.username}
                          {u.id === user?.id && (
                            <span className="text-xs text-blue-500">(you)</span>
                          )}
                          {u.auth_provider === 'oidc' && (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400">SSO</span>
                          )}
                        </div>
                        {u.email && (
                          <div className="text-xs text-ink-3 font-normal">{u.email}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        {/* A site-limited account's roles are per site; its own role column doesn't apply (P1-7). */}
                        {roleChoiceOf(u) === 'topology' ? <RoleBadge role="topology" />
                          : isLimited(u) ? <span className="text-xs text-ink-3">per site</span> : <RoleBadge role={u.role} />}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-ink-2">
                        {isLimited(u)
                          ? [...groupRolesOf(u).map((r) => `${r.group_name} (group): ${r.role}`), ...siteRolesOf(u).map((r) => `${r.site_name}: ${r.role}`)].join(', ')
                          : 'Whole fleet'}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-ink-3">
                        {u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        {isAdmin && (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => {
                                setEditError('');
                                setEditUser({
                                  id: u.id,
                                  username: u.username,
                                  currentRole: roleChoiceOf(u),
                                  role: roleChoiceOf(u),
                                  password: '',
                                  confirmPassword: '',
                                });
                              }}
                              className="p-1 rounded text-gray-400 hover:text-blue-500 transition-colors"
                              title="Edit user"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setAccessUser(u)}
                              className="p-1 rounded text-gray-400 hover:text-blue-500 transition-colors"
                              title="Site access"
                            >
                              <Globe className="w-3.5 h-3.5" />
                            </button>
                            {u.id !== user?.id && (
                              <button
                                onClick={() => {
                                  if (confirm(`Sign "${u.username}" out everywhere? Every browser and display signed in as this account has to sign in again.`)) {
                                    setUsersNotice(null);
                                    signOutUserMutation.mutate(u.id);
                                  }
                                }}
                                disabled={signOutUserMutation.isPending}
                                className="p-1 rounded text-gray-400 hover:text-amber-500 transition-colors"
                                title="Sign out everywhere (displays too)"
                                aria-label={`Sign ${u.username} out everywhere`}
                              >
                                <LogOut className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {u.id !== user?.id && (
                              <button
                                onClick={() => {
                                  if (confirm(`Delete user "${u.username}"?`)) {
                                    deleteUserMutation.mutate(u.id);
                                  }
                                }}
                                className="p-1 rounded text-gray-400 hover:text-red-500 transition-colors"
                                title="Delete user"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Add user form */}
          {isAdmin && <div className="settings-section">
            <h3 className="font-semibold text-ink mb-4">Add User</h3>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Username</label>
                  <input
                    className="input"
                    value={newUser.username}
                    onChange={(e) => setNewUser((f) => ({ ...f, username: e.target.value }))}
                    placeholder="username"
                  />
                </div>
                <div>
                  <label className="label">Role</label>
                  <select
                    className="input"
                    value={newUser.role}
                    onChange={(e) => setNewUser((f) => ({ ...f, role: e.target.value as RoleChoice }))}
                  >
                    <option value="topology">Topology viewer (map only)</option>
                    <option value="viewer">Viewer (read-only)</option>
                    <option value="operator">Operator</option>
                    <option value="admin">Admin (full access)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="label">Password</label>
                <input
                  type="password"
                  className="input"
                  value={newUser.password}
                  onChange={(e) => setNewUser((f) => ({ ...f, password: e.target.value }))}
                  autoComplete="new-password"
                />
              </div>

              {userError && (
                <div className="flex items-center gap-2 text-sm text-red-500">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" /> {userError}
                </div>
              )}
              {userSuccess && (
                <div className="flex items-center gap-2 text-sm text-green-500">
                  <CheckCircle className="w-4 h-4 flex-shrink-0" /> {userSuccess}
                </div>
              )}

              <button
                onClick={() => createUserMutation.mutate()}
                disabled={!newUser.username || !newUser.password || createUserMutation.isPending}
                className="btn-primary flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                Add User
              </button>
            </div>
          </div>}
        </div>
      )}

      {/* ── Device Credential Presets ── */}

      {activeTab === 'sshkeys' && isAdmin && <FleetSshKeysCard />}
      {activeTab === 'platformbackup' && settingsReader && (
        <fieldset disabled={!isAdmin} className="min-w-0"><PlatformBackupSettings /></fieldset>
      )}

      {/* ── My Password ── */}
      {activeTab === 'security' && !passwordLogin && (
        <div className="settings-section text-sm text-ink-2">
          Password sign-in is turned off on this server, so accounts are managed through SSO.
        </div>
      )}
      {activeTab === 'security' && passwordLogin && (
        <div className="settings-group">
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-4">Change My Password</h3>
            <div className="max-w-md space-y-3">
              <div>
                <label className="label">Current Password</label>
                <input
                  type="password"
                  className="input"
                  value={pwForm.current}
                  onChange={(e) => setPwForm((f) => ({ ...f, current: e.target.value }))}
                  autoComplete="current-password"
                />
              </div>
              <div>
                <label className="label">New Password</label>
                <input
                  type="password"
                  className="input"
                  value={pwForm.next}
                  onChange={(e) => setPwForm((f) => ({ ...f, next: e.target.value }))}
                  autoComplete="new-password"
                />
              </div>
              <div>
                <label className="label">Confirm New Password</label>
                <input
                  type="password"
                  className="input"
                  value={pwForm.confirm}
                  onChange={(e) => setPwForm((f) => ({ ...f, confirm: e.target.value }))}
                  autoComplete="new-password"
                />
              </div>

              {pwError && (
                <div className="flex items-center gap-2 text-sm text-red-500">
                  <AlertCircle className="w-4 h-4" /> {pwError}
                </div>
              )}
              {pwSuccess && (
                <div className="flex items-center gap-2 text-sm text-green-500">
                  <CheckCircle className="w-4 h-4" /> {pwSuccess}
                </div>
              )}

              <button
                onClick={() => {
                  if (pwForm.next !== pwForm.confirm) {
                    setPwError('Passwords do not match');
                    return;
                  }
                  changePasswordMutation.mutate();
                }}
                disabled={
                  !pwForm.current || !pwForm.next || !pwForm.confirm || changePasswordMutation.isPending
                }
                className="btn-primary"
              >
                Change Password
              </button>
            </div>
          </div>

          {/* ── TOTP / 2FA ── */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-500" />
              Two-Factor Authentication
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
              Add an extra layer of security with a TOTP authenticator app (Google Authenticator, Authy, etc.)
            </p>

            {totpMsg && (
              <div className="flex items-center gap-2 text-sm text-green-500 mb-3">
                <CheckCircle className="w-4 h-4" /> {totpMsg}
              </div>
            )}
            {totpError && (
              <div className="flex items-center gap-2 text-sm text-red-500 mb-3">
                <AlertCircle className="w-4 h-4" /> {totpError}
              </div>
            )}

            {totpStatus?.totp_enabled ? (
              /* Already enabled — show disable form */
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400 font-medium">
                  <ShieldCheck className="w-4 h-4" /> 2FA is currently enabled
                </div>
                <div>
                  <label className="label">Enter your password to disable 2FA</label>
                  <input
                    type="password"
                    className="input"
                    value={totpDisablePassword}
                    onChange={(e) => setTotpDisablePassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </div>
                <button
                  onClick={() => disableTotpMutation.mutate()}
                  disabled={!totpDisablePassword || disableTotpMutation.isPending}
                  className="btn-danger"
                >
                  Disable 2FA
                </button>
              </div>
            ) : totpSetupData ? (
              /* Setup in progress — show QR + confirm step */
              <div className="space-y-4">
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  Scan this QR code with your authenticator app, then enter the 6-digit code to confirm.
                </p>
                <div className="flex justify-center">
                  <img src={totpSetupData.qr} alt="TOTP QR code" className="w-44 h-44 rounded-lg border border-line" />
                </div>
                <details className="text-xs text-gray-500 dark:text-gray-400">
                  <summary className="cursor-pointer select-none">Can&apos;t scan? Enter secret manually</summary>
                  <code className="mt-1 block font-mono break-all">{totpSetupData.secret}</code>
                </details>
                <div>
                  <label className="label">6-digit verification code</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    className="input text-center tracking-widest font-mono text-lg"
                    value={totpConfirmCode}
                    onChange={(e) => setTotpConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    autoComplete="one-time-code"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => confirmTotpMutation.mutate()}
                    disabled={totpConfirmCode.length !== 6 || confirmTotpMutation.isPending}
                    className="btn-primary"
                  >
                    Enable 2FA
                  </button>
                  <button
                    onClick={() => { setTotpSetupData(null); setTotpConfirmCode(''); setTotpError(''); }}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              /* Not enabled, not in setup */
              <div className="space-y-3">
                <div>
                  <label className="label">Confirm your password to set up 2FA</label>
                  <input
                    type="password"
                    className="input max-w-xs"
                    value={totpSetupPassword}
                    onChange={(e) => setTotpSetupPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </div>
              <button
                onClick={() => startTotpSetupMutation.mutate()}
                disabled={!totpSetupPassword || startTotpSetupMutation.isPending}
                className="btn-primary"
              >
                <ShieldCheck className="w-4 h-4" />
                Set up 2FA
              </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Certificate ── */}
      {activeTab === 'certificate' && !certInfo && (
        <div className="settings-section">
          <p className="text-sm text-ink-3">
            {certLoading ? 'Loading...' : 'Could not load web certificate settings.'}
          </p>
        </div>
      )}
      {activeTab === 'certificate' && certInfo?.http_only && (
        <div className="settings-section">
          <p className="text-sm text-ink-3">
            The manager is running in HTTP-only mode. If you use a reverse proxy for HTTPS, manage the certificate there.
          </p>
        </div>
      )}
      {activeTab === 'certificate' && certInfo && !certInfo.http_only && (
        <div className="settings-group">
          {/* Current cert info */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-4 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-500" />
              Current Certificate
            </h3>
            {!certInfo.exists ? (
              <p className="text-sm text-amber-500">No certificate found.</p>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <div className="text-ink-3">Subject</div>
                  <div className="font-medium text-ink">{certInfo.subject}</div>

                  <div className="text-ink-3">Issuer</div>
                  <div className="text-ink-2 flex items-center gap-2">
                    {certInfo.issuer}
                    {certInfo.is_self_signed && (
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                        Self-Signed
                      </span>
                    )}
                    {!certInfo.is_self_signed && (
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">
                        Trusted CA
                      </span>
                    )}
                  </div>

                  <div className="text-ink-3">Valid From</div>
                  <div className="text-ink-2">
                    {certInfo.valid_from ? new Date(certInfo.valid_from).toLocaleDateString() : '—'}
                  </div>

                  <div className="text-ink-3">Expires</div>
                  <div className={clsx(
                    'font-medium',
                    (certInfo.days_remaining ?? 0) < 30 ? 'text-red-500' :
                    (certInfo.days_remaining ?? 0) < 90 ? 'text-amber-500' : 'text-green-600 dark:text-green-400'
                  )}>
                    {certInfo.valid_to ? new Date(certInfo.valid_to).toLocaleDateString() : '—'}
                    {certInfo.days_remaining !== undefined && (
                      <span className="ml-1 font-normal text-xs">
                        ({certInfo.days_remaining > 0 ? `${certInfo.days_remaining} days remaining` : 'EXPIRED'})
                      </span>
                    )}
                  </div>

                  {certInfo.san && (
                    <>
                      <div className="text-ink-3">SANs</div>
                      <div className="text-xs font-mono text-ink-3">{certInfo.san}</div>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {settingsReader && (
            <fieldset disabled={!isAdmin} className="settings-section space-y-4 min-w-0">
              <div>
                <h3 className="font-semibold text-ink mb-1 flex items-center gap-2">
                  <Globe className="w-4 h-4 text-blue-500" />
                  Automatic HTTPS Certificate (ACME)
                </h3>
                <p className="text-xs text-ink-3">
                  Request and renew a certificate for this web interface using HTTP-01. The domain must point to this host, port 80 must be reachable from the internet, and TLS_MODE must be https. Changes take effect without restarting the containers.
                </p>
              </div>
              {acmeLoading ? (
                <p className="text-sm text-gray-400">Loading ACME settings...</p>
              ) : acmeLoadError ? (
                <p className="text-sm text-red-600 dark:text-red-400">
                  Failed to load ACME settings: {acmeLoadError instanceof Error ? acmeLoadError.message : 'Unknown error'}
                </p>
              ) : (
                <form onSubmit={(e) => {
                  e.preventDefault();
                  if (acmeSettings?.readOnly) return;
                  if (!acmeForm.domain.trim()) {
                    setAcmeError('A domain is required.');
                    return;
                  }
                  setAcmeError('');
                  setAcmeSuccess('');
                  acmeMutation.mutate(acmeForm);
                }}>
                  <p className="text-xs text-ink-3">
                    {acmeSettings?.readOnly
                      ? 'All ACME environment variables are set. These settings are read-only; change .env and restart the containers to modify them.'
                      : acmeSettings?.source === 'web'
                      ? 'Web settings override the ACME values in .env.'
                      : 'Using ACME values from .env until you save web settings.'}
                  </p>
                  <fieldset disabled={acmeSettings?.readOnly || acmeMutation.isPending} className="grid gap-3 sm:grid-cols-2 mt-3 min-w-0">
                    <div>
                      <label className="label" htmlFor="acme-domain">Domain (required)</label>
                      <input id="acme-domain" required className="input w-full" value={acmeForm.domain} onChange={(e) => setAcmeForm((s) => ({ ...s, domain: e.target.value }))} placeholder="manager.example.com" />
                    </div>
                    <div>
                      <label className="label" htmlFor="acme-email">Contact email (optional)</label>
                      <input id="acme-email" className="input w-full" type="email" value={acmeForm.email} onChange={(e) => setAcmeForm((s) => ({ ...s, email: e.target.value }))} placeholder="admin@example.com" />
                      <p className="mt-1 text-xs text-ink-3">Without an email, you may not receive certificate expiry or account notices.</p>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="label" htmlFor="acme-server">ACME directory URL</label>
                      <input id="acme-server" className="input w-full" type="url" value={acmeForm.server} onChange={(e) => setAcmeForm((s) => ({ ...s, server: e.target.value }))} placeholder="https://acme-v02.api.letsencrypt.org/directory" />
                      <p className="mt-1 text-xs text-ink-3">Defaults to Let&apos;s Encrypt production.</p>
                    </div>
                  </fieldset>
                  {acmeError && (
                    <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                      <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                      <p className="text-sm text-red-600 dark:text-red-400">{acmeError}</p>
                    </div>
                  )}
                  {acmeSuccess && (
                    <div className="flex items-center gap-2 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                      <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
                      <p className="text-sm text-green-600 dark:text-green-400">{acmeSuccess}</p>
                    </div>
                  )}
                  {!acmeSettings?.readOnly && <div className="flex flex-wrap gap-2 mt-4">
                    <button
                      type="submit"
                      className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                      disabled={acmeMutation.isPending}
                    >
                      {acmeMutation.isPending ? 'Saving...' : 'Save ACME Settings'}
                    </button>
                    {acmeSettings?.source === 'web' && (
                      <button
                        type="button"
                        className="btn-secondary disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={acmeMutation.isPending}
                        onClick={() => { setAcmeError(''); setAcmeSuccess(''); acmeMutation.mutate(null); }}
                      >
                        Use .env Values
                      </button>
                    )}
                  </div>}
                </form>
              )}
              {acmeSettings?.domain.trim() && <AcmeAttemptStatus />}
            </fieldset>
          )}

          {settingsReader && <fieldset disabled={!isAdmin} className="settings-group min-w-0"><AcmeCaBundleCard /></fieldset>}

          {/* Regenerate self-signed */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1 flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-gray-500" />
              Regenerate Self-Signed Certificate
            </h3>
            <p className="text-xs text-ink-3 mb-4">
              Generates a new 10-year self-signed certificate. Use this to replace an expired self-signed cert
              or to reset back to defaults. Nginx reloads automatically within a few seconds.
            </p>
            <button
              onClick={() => {
                if (confirm('Regenerate the self-signed certificate? The current certificate will be replaced and nginx will reload.')) {
                  regenerateMutation.mutate();
                }
              }}
              disabled={regenerateMutation.isPending || !isAdmin}
              className="btn-secondary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className={clsx('w-4 h-4', regenerateMutation.isPending && 'animate-spin')} />
              {regenerateMutation.isPending ? 'Generating...' : 'Regenerate Self-Signed'}
            </button>
          </div>

          {/* Upload custom cert */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1 flex items-center gap-2">
              <Upload className="w-4 h-4 text-gray-500" />
              Install Custom Certificate
            </h3>
            <p className="text-xs text-ink-3 mb-4">
              Paste PEM-encoded certificate and private key, or use the file pickers to load from disk.
              The certificate and key must match. Nginx reloads automatically within a few seconds.
            </p>
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="label mb-0">Certificate (PEM)</label>
                  <button
                    type="button"
                    className="text-xs text-blue-500 hover:text-blue-600"
                    onClick={() => certFileRef.current?.click()}
                  >
                    Load from file...
                  </button>
                  <input
                    ref={certFileRef}
                    type="file"
                    accept=".pem,.crt,.cer"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setCertUpload((s) => ({ ...s, certificate: '' }));
                      if (f) {
                        const text = await readFile(f);
                        setCertUpload((s) => ({ ...s, certificate: text }));
                      }
                      e.target.value = '';
                    }}
                  />
                </div>
                <textarea
                  className="input font-mono text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                  rows={6}
                  value={certUpload.certificate}
                  onChange={(e) => setCertUpload((s) => ({ ...s, certificate: e.target.value }))}
                  placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                  spellCheck={false}
                  readOnly={!isAdmin}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="label mb-0">Private Key (PEM)</label>
                  <button
                    type="button"
                    className="text-xs text-blue-500 hover:text-blue-600"
                    onClick={() => keyFileRef.current?.click()}
                  >
                    Load from file...
                  </button>
                  <input
                    ref={keyFileRef}
                    type="file"
                    accept=".pem,.key"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        const text = await readFile(f);
                        setCertUpload((s) => ({ ...s, private_key: text }));
                      }
                      e.target.value = '';
                    }}
                  />
                </div>
                <textarea
                  className="input font-mono text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                  rows={6}
                  value={certUpload.private_key}
                  onChange={(e) => setCertUpload((s) => ({ ...s, private_key: e.target.value }))}
                  placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----"
                  spellCheck={false}
                  readOnly={!isAdmin}
                />
              </div>

              {certError && (
                <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <ShieldAlert className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-600 dark:text-red-400">{certError}</p>
                </div>
              )}
              {certSuccess && (
                <div className="flex items-center gap-2 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                  <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
                  <p className="text-sm text-green-600 dark:text-green-400">{certSuccess}</p>
                </div>
              )}

              <button
                onClick={() => {
                  setCertError('');
                  uploadMutation.mutate();
                }}
                disabled={!certUpload.certificate || !certUpload.private_key || uploadMutation.isPending || !isAdmin}
                className="btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Upload className="w-4 h-4" />
                {uploadMutation.isPending ? 'Installing...' : 'Install Certificate'}
              </button>
            </div>
          </div>

          <div className="settings-section">
            <p className="text-xs text-blue-700 dark:text-blue-300">
              <strong>Note:</strong> HTTP (port 80) automatically redirects to HTTPS (port 443).
              Browser warnings for self-signed certificates are normal and can be bypassed by accepting
              the security exception. Use a CA-signed certificate to eliminate browser warnings.
            </p>
          </div>
        </div>
      )}

      {/* ── Edit user modal ── */}
      {editUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="card w-full max-w-sm mx-4 p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-ink">
                Edit User: {editUser.username}
              </h3>
              <button onClick={() => setEditUser(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="label">Role</label>
                <select
                  className="input"
                  value={editUser.role}
                  onChange={(e) => setEditUser((s) => s && ({ ...s, role: e.target.value as RoleChoice }))}
                  disabled={editUser.id === user?.id}
                >
                  <option value="topology">Topology viewer (map only)</option>
                  <option value="viewer">Viewer (read-only)</option>
                  <option value="operator">Operator</option>
                  <option value="admin">Admin (full access)</option>
                </select>
                {editUser.id === user?.id && (
                  <p className="text-xs text-ink-3 mt-1">Cannot change your own role</p>
                )}
              </div>

              <div>
                <label className="label">New Password (leave blank to keep current)</label>
                <input
                  type="password"
                  className="input"
                  value={editUser.password}
                  onChange={(e) => setEditUser((s) => s && ({ ...s, password: e.target.value }))}
                  autoComplete="new-password"
                  placeholder="Leave blank to keep unchanged"
                />
              </div>
              {editUser.password && (
                <div>
                  <label className="label">Confirm New Password</label>
                  <input
                    type="password"
                    className="input"
                    value={editUser.confirmPassword}
                    onChange={(e) =>
                      setEditUser((s) => s && ({ ...s, confirmPassword: e.target.value }))
                    }
                    autoComplete="new-password"
                  />
                </div>
              )}

              {editError && (
                <div className="flex items-center gap-2 text-sm text-red-500">
                  <AlertCircle className="w-4 h-4" /> {editError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button onClick={() => setEditUser(null)} className="btn-secondary">Cancel</button>
                <button
                  onClick={handleUpdateUser}
                  disabled={updateUserMutation.isPending}
                  className="btn-primary"
                >
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Alerting ── */}
      {activeTab === 'alerting' && (
        // Read-only for operators: every change here is an admin's (U10).
        <fieldset disabled={!isAdmin} className="settings-group min-w-0">

          {/* Hardware health limit (#168) */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Hardware Health</h3>
            <p className="text-xs text-ink-3 mb-3">
              A device shows as degraded when a power supply or fan reports a failure, or a temperature
              reaches this limit. Readings can be ignored per device on its Overview tab.
            </p>
            <label className="flex items-center gap-2 text-sm text-ink-2">
              Temperature limit
              <input
                key={String(settings['health_temp_limit_c'] ?? 85)}
                type="number"
                min={40}
                max={150}
                className="input w-20 py-1"
                defaultValue={Number(settings['health_temp_limit_c'] ?? 85)}
                disabled={!isAdmin}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isInteger(v) && v >= 40 && v <= 150 && v !== Number(settings['health_temp_limit_c'] ?? 85)) {
                    saveSettings({ health_temp_limit_c: v });
                  }
                }}
              />
              °C
            </label>
          </div>

          {/* Alert Rules */}
          <div className="settings-section">
            <h3 className="font-semibold text-ink mb-1">Alert Rules</h3>
            <p className="text-xs text-ink-3 mb-4">
              Enable or disable each alert event. Threshold and cooldown apply where relevant.
            </p>
            {saveFeedback('health_temp_limit_c')}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-ink-3 border-b border-line-soft">
                    <th className="pb-2 pr-4 font-medium">Event</th>
                    <th className="pb-2 pr-4 font-medium text-center">Enabled</th>
                    <th className="pb-2 pr-4 font-medium text-center">Threshold</th>
                    <th className="pb-2 font-medium text-center">Cooldown (min)</th>
                  </tr>
                </thead>
                <tbody className="table-zebra">
                  {alertRules.map((rule) => (
                    <tr key={rule.event_type} className="border-b border-gray-50 dark:border-slate-800">
                      <td className="py-2.5 pr-4 text-ink-2">
                        {RULE_LABELS[rule.event_type] ?? rule.event_type}
                      </td>
                      <td className="py-2.5 pr-4 text-center">
                        <button
                          onClick={() => isAdmin && updateRuleMutation.mutate({ type: rule.event_type, data: { enabled: !rule.enabled, threshold: rule.threshold, cooldown_min: rule.cooldown_min } })}
                          disabled={!isAdmin}
                          className={clsx(
                            'relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors',
                            isAdmin ? 'cursor-pointer' : 'cursor-not-allowed opacity-50',
                            rule.enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600'
                          )}
                        >
                          <span className={clsx('inline-block h-4 w-4 transform rounded-full bg-white shadow transition', rule.enabled ? 'translate-x-4' : 'translate-x-0')} />
                        </button>
                      </td>
                      <td className="py-2.5 pr-4 text-center">
                        {['high_cpu', 'high_memory', 'cert_expiry', 'wireguard_stale', 'interface_errors', 'interface_flapping', 'interface_overflow', 'optic_degraded', 'routing_peer_down', 'tunnel_down'].includes(rule.event_type) ? (
                          <NumberSetting
                            className="input w-20 text-center py-1 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                            value={rule.threshold ?? ''}
                            onCommit={(v) => updateRuleMutation.mutate({ type: rule.event_type, data: { enabled: rule.enabled, threshold: v, cooldown_min: rule.cooldown_min } })}
                            min="1"
                            disabled={!isAdmin}
                          />
                        ) : (
                          <span className="text-gray-300 dark:text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2.5 text-center">
                        <NumberSetting
                          className="input w-20 text-center py-1 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                          value={rule.cooldown_min}
                          onCommit={(v) => updateRuleMutation.mutate({ type: rule.event_type, data: { enabled: rule.enabled, threshold: rule.threshold, cooldown_min: v } })}
                          min="1"
                          disabled={!isAdmin}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {(() => {
              const rule = alertRules.find((r) => r.event_type === 'client_new');
              return rule ? <NewClientDevices rule={rule} isAdmin={isAdmin} /> : null;
            })()}

            {/* Optional fixed receive limits for optics (#249). */}
            <div className="mt-4 pt-4 border-t border-line-soft text-sm">
              <p className="font-medium text-ink">Optic receive limits</p>
              <p className="text-xs text-ink-3 mt-0.5 mb-2">
                Optional. A port turns red, and alerts under &quot;Optic light level&quot;, when its receive light goes under
                the low limit or over the high one. Leave empty for off. Each port is always also judged against its own usual
                level. The right limits depend on the optics: for 100G optics around -8 and +2 dBm, but a 10G LR link runs fine
                near -12 dBm, so set them for the optics you run.
              </p>
              {saveFeedback('optic_rx_')}
              <div className="flex flex-wrap items-center gap-4">
                <DbmLimit label="Low limit" placeholder="-8" value={settings['optic_rx_low_dbm']} disabled={!isAdmin}
                  onCommit={(v) => saveSettings({ optic_rx_low_dbm: v })} />
                <DbmLimit label="High limit" placeholder="2" value={settings['optic_rx_high_dbm']} disabled={!isAdmin}
                  onCommit={(v) => saveSettings({ optic_rx_high_dbm: v })} />
              </div>
            </div>

            {/* Offline only after several missed polls; one alert when a site goes quiet. */}
            <div className="mt-4 pt-4 border-t border-line-soft text-sm">
              <p className="font-medium text-ink">Missed polls before offline</p>
              <p className="text-xs text-ink-3 mt-0.5 mb-2">
                A device is marked offline, and &quot;Device offline&quot; alerts, only after this many fast polls in a row
                have failed. 1 marks it offline on the first failure, as before. When most of a site stops answering within
                two minutes, one alert names the site instead of one alert per device.
              </p>
              {saveFeedback('offline_after_failed_polls')}
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <NumberSetting
                  className="input w-20 text-center py-1 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                  value={(settings['offline_after_failed_polls'] as number | undefined) ?? 2}
                  onCommit={(v) => saveSettings({ offline_after_failed_polls: v })}
                  min="1"
                  max="10"
                  disabled={!isAdmin}
                />
                failed polls in a row
              </label>
            </div>
          </div>

          {/* Alert Channels */}
          <div className="settings-section">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-semibold text-ink">Alert Channels</h3>
                <p className="text-xs text-ink-3 mt-0.5">Where to send alerts — email, Slack, Discord, or Telegram.</p>
              </div>
              {isAdmin && (
                <button
                  className="btn-primary text-xs flex items-center gap-1"
                  onClick={() => { setChForm(EMPTY_FORM); setChError(''); setChModal({ mode: 'add' }); }}
                >
                  <Plus className="w-3.5 h-3.5" /> Add Channel
                </button>
              )}
            </div>

            {alertChannels.length === 0 ? (
              <p className="text-sm text-ink-3">No channels configured yet.</p>
            ) : (
              <div className="space-y-2">
                {alertChannels.map((ch) => (
                  <div key={ch.id} className="p-3 rounded-lg border border-line-soft bg-gray-50 dark:bg-slate-800/50 space-y-2">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm text-gray-800 dark:text-white">{ch.name}</span>
                          <span className="text-xs px-1.5 py-0.5 rounded bg-gray-200 dark:bg-slate-700 text-ink-3 uppercase">{ch.type}</span>
                          {!ch.enabled && <span className="text-xs text-amber-500">disabled</span>}
                          {!!ch.site_ids?.length && (
                            <span className="text-xs text-ink-3" title="Gets only these sites' alerts">
                              {ch.site_ids.length === 1 ? '1 site' : `${ch.site_ids.length} sites`}
                            </span>
                          )}
                          {!!ch.event_types?.length && (
                            <span className="text-xs text-gray-500 dark:text-slate-400" title={`Gets only: ${ch.event_types.map(shortRuleLabel).join(', ')}`}>
                              {ch.event_types.length === 1 ? '1 alert type' : `${ch.event_types.length} alert types`}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <button
                          className={clsx(
                            'flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium border transition-colors',
                            chTestStatus[ch.id] === 'ok'
                              ? 'border-green-400 text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20'
                              : chTestStatus[ch.id] === 'err'
                              ? 'border-red-400 text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20'
                              : 'border-gray-300 dark:border-slate-600 text-ink-2 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400'
                          )}
                          onClick={() => testChannel(ch.id)}
                          disabled={chTestStatus[ch.id] === 'testing'}
                        >
                          {chTestStatus[ch.id] === 'testing' ? (
                            <RefreshCw className="w-3 h-3 animate-spin" />
                          ) : chTestStatus[ch.id] === 'ok' ? (
                            <CheckCircle className="w-3 h-3" />
                          ) : chTestStatus[ch.id] === 'err' ? (
                            <AlertCircle className="w-3 h-3" />
                          ) : (
                            <Send className="w-3 h-3" />
                          )}
                          {chTestStatus[ch.id] === 'testing' ? 'Testing…' : chTestStatus[ch.id] === 'ok' ? 'Sent!' : chTestStatus[ch.id] === 'err' ? 'Failed' : 'Test'}
                        </button>
                        {isAdmin && (
                          <button
                            className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-400 hover:text-blue-500 transition-colors"
                            title="Edit channel"
                            onClick={() => {
                              setChForm({ name: ch.name, type: ch.type, enabled: ch.enabled, config: ch.config, site_ids: ch.site_ids ?? null, event_types: ch.event_types ?? null });
                              setChError('');
                              setChModal({ mode: 'edit', id: ch.id });
                            }}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-400 hover:text-red-500 transition-colors"
                            title="Delete channel"
                            onClick={() => { if (confirm(`Delete channel "${ch.name}"?`)) deleteChannelMutation.mutate(ch.id); }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {chTestMsg[ch.id] && (
                      <p className={clsx('text-xs pl-0.5', chTestStatus[ch.id] === 'err' ? 'text-red-500' : 'text-green-600 dark:text-green-400')}>
                        {chTestMsg[ch.id]}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Alert History */}
          <div className="settings-section">
            <h3 id="alert-history" ref={alertHistoryHeading} tabIndex={-1} className="mb-3 w-fit scroll-mt-5 rounded font-semibold text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Recent Alert History
            </h3>
            {alertHistory.length === 0 ? (
              <p className="text-sm text-ink-3">No alerts sent yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-ink-3 border-b border-line-soft">
                      <th className="pb-2 pr-3 font-medium">Time</th>
                      <th className="pb-2 pr-3 font-medium">Event</th>
                      <th className="pb-2 pr-3 font-medium">Device</th>
                      <th className="pb-2 pr-3 font-medium">Message</th>
                      <th className="pb-2 font-medium">Channels</th>
                    </tr>
                  </thead>
                  <tbody className="table-zebra">
                    {alertHistory.map((h) => (
                      <tr key={h.id} className="border-b border-gray-50 dark:border-slate-800">
                        <td className="py-2 pr-3 text-ink-3 whitespace-nowrap">
                          {formatDateTime(new Date(h.sent_at), { month: 'numeric', second: '2-digit' })}
                        </td>
                        <td className="py-2 pr-3 font-mono text-ink-2 whitespace-nowrap">
                          {h.event_type}
                        </td>
                        <td className="py-2 pr-3 text-ink-3">{h.device_name ?? '—'}</td>
                        <td className="py-2 pr-3 text-ink-2 max-w-xs truncate">{h.message}</td>
                        <td className="py-2 text-ink-3">
                          {(h.channels_notified ?? []).join(', ') || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </fieldset>
      )}

      {/* ── Channel Modal ── */}
      {chModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-lg overflow-y-auto max-h-[90vh]">
            <div className="flex items-center justify-between p-4 border-b border-line-soft">
              <h3 className="font-semibold text-ink">
                {chModal.mode === 'add' ? 'Add Alert Channel' : 'Edit Alert Channel'}
              </h3>
              <button onClick={() => setChModal(null)} className="p-1 rounded hover:bg-gray-100 dark:hover:bg-slate-700">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-ink-3 mb-1">Name</label>
                <input className="input w-full" value={chForm.name} onChange={(e) => setChForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. My Slack" />
              </div>
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-ink-3 mb-1">Type</label>
                  <select className="input w-full" value={chForm.type} onChange={(e) => setChForm((f) => ({ ...f, type: e.target.value as AlertChannel['type'], config: {} }))} disabled={chModal.mode === 'edit'}>
                    {(['slack', 'discord', 'telegram', 'ntfy', 'gotify', 'email'] as const).map((t) => (
                      <option key={t} value={t}>{t === 'ntfy' ? 'ntfy' : t.charAt(0).toUpperCase() + t.slice(1)}</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end pb-0.5 gap-2">
                  <label className="text-xs font-medium text-ink-3">Enabled</label>
                  <button
                    type="button"
                    onClick={() => setChForm((f) => ({ ...f, enabled: !f.enabled }))}
                    className={clsx('relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors', chForm.enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600')}
                  >
                    <span className={clsx('inline-block h-4 w-4 transform rounded-full bg-white shadow transition', chForm.enabled ? 'translate-x-4' : 'translate-x-0')} />
                  </button>
                </div>
              </div>

              {/* Type-specific config fields */}
              {chForm.type === 'slack' || chForm.type === 'discord' ? (
                <div>
                  <label className="block text-xs font-medium text-ink-3 mb-1">Webhook URL</label>
                  <input className="input w-full font-mono text-xs" value={cfgStr('webhook_url')} onChange={(e) => setCfg('webhook_url', e.target.value)} placeholder="https://hooks.slack.com/..." />
                </div>
              ) : chForm.type === 'telegram' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Bot Token</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('bot_token')} onChange={(e) => setCfg('bot_token', e.target.value)} placeholder="123456:ABC-DEF..." />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Chat ID</label>
                    <input className="input w-full" value={cfgStr('chat_id')} onChange={(e) => setCfg('chat_id', e.target.value)} placeholder="-100123456789" />
                  </div>
                </>
              ) : chForm.type === 'gotify' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Server URL</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('server_url')} onChange={(e) => setCfg('server_url', e.target.value)} placeholder="https://gotify.example.com" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">App Token</label>
                    <input type="password" className="input w-full font-mono text-xs" value={cfgStr('app_token')} onChange={(e) => setCfg('app_token', e.target.value)} placeholder="A1b2C3..." />
                    <p className="mt-1 text-[11px] text-ink-3">
                      In Gotify, create an application under Apps and copy its token. Outages are sent at priority 8, recoveries at 2.
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Manager URL (optional)</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('click_url')} onChange={(e) => setCfg('click_url', e.target.value)} placeholder="https://mikrotik.example.com" />
                    <p className="mt-1 text-[11px] text-ink-3">Makes each notification open the device it refers to.</p>
                  </div>
                </>
              ) : chForm.type === 'ntfy' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Server URL</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('server_url')} onChange={(e) => setCfg('server_url', e.target.value)} placeholder="https://ntfy.sh" />
                    <p className="mt-1 text-[11px] text-ink-3">Leave blank for the public ntfy.sh, or point at your own instance.</p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Topic</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('topic')} onChange={(e) => setCfg('topic', e.target.value)} placeholder="mikrotik-alerts" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Access Token</label>
                    <input type="password" className="input w-full font-mono text-xs" value={cfgStr('token')} onChange={(e) => setCfg('token', e.target.value)} placeholder="tk_..." />
                    <p className="mt-1 text-[11px] text-ink-3">
                      Preferred over a username and password. Anyone who can publish to an unprotected topic can spoof your alerts.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">Username</label>
                      <input className="input w-full" value={cfgStr('username')} onChange={(e) => setCfg('username', e.target.value)} placeholder="(optional)" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">Password</label>
                      <input type="password" className="input w-full" value={cfgStr('password')} onChange={(e) => setCfg('password', e.target.value)} placeholder="••••••••" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Manager URL (optional)</label>
                    <input className="input w-full font-mono text-xs" value={cfgStr('click_url')} onChange={(e) => setCfg('click_url', e.target.value)} placeholder="https://mikrotik.example.com" />
                    <p className="mt-1 text-[11px] text-ink-3">Makes each notification tappable, opening the device it refers to.</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">SMTP Host</label>
                      <input className="input w-full" value={cfgStr('smtp_host')} onChange={(e) => setCfg('smtp_host', e.target.value)} placeholder="smtp.example.com" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">Port</label>
                      <input type="number" className="input w-full" value={(chForm.config['smtp_port'] as number) ?? 587} onChange={(e) => setCfg('smtp_port', parseInt(e.target.value))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">SMTP User</label>
                      <input className="input w-full" value={cfgStr('smtp_user')} onChange={(e) => setCfg('smtp_user', e.target.value)} placeholder="user@example.com" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink-3 mb-1">SMTP Password</label>
                      <input type="password" className="input w-full" value={cfgStr('smtp_pass')} onChange={(e) => setCfg('smtp_pass', e.target.value)} placeholder="••••••••" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">From Address</label>
                    <input className="input w-full" value={cfgStr('from_address')} onChange={(e) => setCfg('from_address', e.target.value)} placeholder="alerts@example.com" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-3 mb-1">Recipients (comma-separated)</label>
                    <input
                      className="input w-full"
                      value={(chForm.config['recipients'] as string[] | undefined)?.join(', ') ?? ''}
                      onChange={(e) => setCfg('recipients', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))}
                      placeholder="admin@example.com, noc@example.com"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <input type="checkbox" id="smtp_secure" checked={!!(chForm.config['smtp_secure'])} onChange={(e) => setCfg('smtp_secure', e.target.checked)} className="rounded" />
                    <label htmlFor="smtp_secure" className="text-xs text-ink-3">Use TLS/SSL (port 465)</label>
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <input type="checkbox" id="smtp_tls_verify" checked={chForm.config['smtp_tls_verify'] !== false} onChange={(e) => setCfg('smtp_tls_verify', e.target.checked)} className="rounded" />
                      <label htmlFor="smtp_tls_verify" className="text-xs text-ink-3">Check the server&apos;s certificate</label>
                    </div>
                    {chForm.config['smtp_tls_verify'] === false && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-1 ml-6">
                        Anyone between the manager and the mail server could read the SMTP login. Only turn this off for a server you run with a self-signed certificate.
                      </p>
                    )}
                  </div>
                </>
              )}

              <ChannelSitesField value={chForm.site_ids} onChange={(ids) => setChForm((f) => ({ ...f, site_ids: ids }))} />
              <ChannelTypesField value={chForm.event_types} onChange={(types) => setChForm((f) => ({ ...f, event_types: types }))}
                types={[...alertRules.map((r) => r.event_type)].sort((a, b) => shortRuleLabel(a).localeCompare(shortRuleLabel(b))).map((t) => ({ type: t, label: shortRuleLabel(t) }))} />

              {chError && (
                <div className="flex items-center gap-2 text-sm text-red-500">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" /> {chError}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  {chModal?.mode === 'edit' && chModal.id != null && (
                    <>
                      <button
                        type="button"
                        onClick={() => testChannel(chModal.id!)}
                        disabled={chTestStatus[chModal.id!] === 'testing'}
                        className={clsx(
                          'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                          chTestStatus[chModal.id!] === 'ok'
                            ? 'border-green-400 text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20'
                            : chTestStatus[chModal.id!] === 'err'
                            ? 'border-red-400 text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20'
                            : 'border-gray-300 dark:border-slate-600 text-ink-2 hover:border-blue-400 hover:text-blue-600'
                        )}
                      >
                        {chTestStatus[chModal.id!] === 'testing' ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : chTestStatus[chModal.id!] === 'ok' ? (
                          <CheckCircle className="w-3.5 h-3.5" />
                        ) : chTestStatus[chModal.id!] === 'err' ? (
                          <AlertCircle className="w-3.5 h-3.5" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        {chTestStatus[chModal.id!] === 'testing' ? 'Testing…' : chTestStatus[chModal.id!] === 'ok' ? 'Sent!' : chTestStatus[chModal.id!] === 'err' ? 'Failed' : 'Send Test'}
                      </button>
                      {chTestMsg[chModal.id!] && (
                        <span className={clsx('text-xs', chTestStatus[chModal.id!] === 'err' ? 'text-red-500' : 'text-green-600 dark:text-green-400')}>
                          {chTestMsg[chModal.id!]}
                        </span>
                      )}
                    </>
                  )}
                </div>
                <div className="flex gap-3">
                  <button onClick={() => setChModal(null)} className="btn-secondary">Cancel</button>
                  <button
                    onClick={() => saveChannelMutation.mutate()}
                    disabled={!chForm.name || (chForm.site_ids != null && chForm.site_ids.length === 0) || (chForm.event_types != null && chForm.event_types.length === 0) || saveChannelMutation.isPending}
                    className="btn-primary"
                  >
                    {saveChannelMutation.isPending ? 'Saving...' : 'Save Channel'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ── Automation (API tokens, webhooks, scheduled reports) ── */}
      {activeTab === 'automation' && (
        <AutomationSettings isAdmin={isAdmin} canRead={settingsReader} />
      )}
      {activeTab === 'sso' && (
        <OidcSettings isAdmin={isAdmin} canRead={settingsReader} />
      )}
      {activeTab === 'ai' && <AiConnectionsSettings isAdmin={isAdmin} canRead={settingsReader} />}
      {/* ── Tags ── */}
      {activeTab === 'tags' && (
        <div className="settings-group">
          <div className="settings-section">
            <h3 className="text-sm font-semibold text-ink mb-4">Device Tags</h3>
            {isAdmin && (
              <div className="flex items-center gap-2 mb-4">
                <input
                  type="color"
                  value={newTagColor}
                  onChange={(e) => setNewTagColor(e.target.value)}
                  className="w-8 h-8 rounded cursor-pointer border border-gray-300 dark:border-slate-600 p-0.5"
                />
                <input
                  type="text"
                  placeholder="Tag name…"
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && newTagName.trim() && createTagMutation.mutate()}
                  className="input flex-1 text-sm"
                />
                <button
                  onClick={() => createTagMutation.mutate()}
                  disabled={!newTagName.trim() || createTagMutation.isPending}
                  className="btn-primary text-sm px-3 py-1.5"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="space-y-2">
              {tags.map((tag) => (
                <TagRow
                  key={tag.id}
                  tag={tag}
                  canEdit={isAdmin}
                  onDelete={(id) => { if (confirm('Delete this tag? It is removed from every device that has it.')) deleteTagMutation.mutate(id); }}
                />
              ))}
              {tags.length === 0 && (
                <p className="text-sm text-ink-3 text-center py-4">No tags created yet</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Maintenance Windows ── */}
      {activeTab === 'maintenance' && (
        <MaintenanceWindowsCard timeZone={appTimezone} />
      )}

      {/* ── Audit Log ── */}
      {activeTab === 'audit' && (
        <div className="settings-group">
          <div className="settings-section">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
              <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-blue-500" />
                Audit Entries
              </h3>
              <input
                type="text"
                aria-label="Search audit log"
                placeholder="Search user, path, IP…"
                value={auditSearch}
                onChange={(e) => { setAuditSearch(e.target.value); setAuditPage(1); }}
                className="input w-64 text-sm"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-ink-3 border-b border-line">
                    <th className="pb-2 pr-4">Time</th>
                    <th className="pb-2 pr-4">User</th>
                    <th className="pb-2 pr-4">Action</th>
                    <th className="pb-2 pr-4">Entity</th>
                    <th className="pb-2 pr-4">Status</th>
                    <th className="pb-2">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {(auditData?.rows ?? []).map((row) => (
                    <tr key={row.id} className="border-b border-line-soft/50">
                      <td className="py-2 pr-4 font-mono text-xs text-ink-3 whitespace-nowrap">
                        {formatDateTime(new Date(row.created_at), { month: 'numeric', second: '2-digit' })}
                      </td>
                      <td className="py-2 pr-4 font-medium">{row.username ?? '—'}</td>
                      <td className="py-2 pr-4 font-mono text-xs">
                        <span className={clsx(
                          'px-1.5 py-0.5 rounded text-xs font-semibold mr-2',
                          row.method === 'DELETE' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' :
                          row.method === 'POST' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                          'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'
                        )}>
                          {row.method}
                        </span>
                        <span className="text-ink-3 truncate max-w-[200px] inline-block align-bottom" title={row.path}>{row.path}</span>
                      </td>
                      <td className="py-2 pr-4 text-ink-3">
                        {row.entity_type ? (row.entity_id ? `${row.entity_type}#${row.entity_id}` : row.entity_type) : '—'}
                      </td>
                      <td className="py-2 pr-4">
                        <span className={clsx(
                          'px-1.5 py-0.5 rounded text-xs font-semibold',
                          (row.status_code ?? 200) < 300 ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                          (row.status_code ?? 200) < 500 ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' :
                          'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                        )}>
                          {row.status_code ?? '—'}
                        </span>
                      </td>
                      <td className="py-2 font-mono text-xs text-ink-3">{row.ip_address ?? '—'}</td>
                    </tr>
                  ))}
                  {(auditData?.rows ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-ink-3">
                        No audit log entries yet
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {(auditData?.total ?? 0) > 50 && (
              <div className="flex items-center justify-between mt-4 text-sm text-ink-3">
                <span>{(auditData?.total ?? 0).toLocaleString()} total entries</span>
                {/* Jump straight to a page (discussion #85), not only one at a time. */}
                <div className="flex items-center gap-2">
                  <button onClick={() => setAuditPage(1)} disabled={auditPage <= 1}
                    className="btn-secondary text-xs px-3 py-1 disabled:opacity-50">First</button>
                  <button
                    onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                    disabled={auditPage <= 1}
                    className="btn-secondary text-xs px-3 py-1 disabled:opacity-50"
                  >
                    Prev
                  </button>
                  <label className="flex items-center gap-1.5 px-1">
                    Page
                    <input
                      key={auditPage}
                      type="number" min={1} max={auditPages} defaultValue={auditPage}
                      aria-label="Go to page"
                      className="input py-0.5 px-1.5 text-xs w-16 text-center"
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        const n = Math.round(Number((e.target as HTMLInputElement).value));
                        if (Number.isFinite(n)) setAuditPage(Math.min(auditPages, Math.max(1, n)));
                      }}
                      onBlur={(e) => {
                        const n = Math.round(Number(e.target.value));
                        if (Number.isFinite(n) && n !== auditPage) setAuditPage(Math.min(auditPages, Math.max(1, n)));
                      }}
                    />
                    of {auditPages.toLocaleString()}
                  </label>
                  <button
                    onClick={() => setAuditPage((p) => p + 1)}
                    disabled={auditPage >= auditPages}
                    className="btn-secondary text-xs px-3 py-1 disabled:opacity-50"
                  >
                    Next
                  </button>
                  <button onClick={() => setAuditPage(auditPages)} disabled={auditPage >= auditPages}
                    className="btn-secondary text-xs px-3 py-1 disabled:opacity-50">Last</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );

  // The desktop rail and its gap add up to the expanded app sidebar width.
  return (
    <div className="settings-workspace grid grid-cols-1 items-start gap-5 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-4">
      <aside className="min-w-0 md:sticky md:top-0 md:border-r md:border-line md:pr-3">
        <Link to="/" className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-md pr-2 text-[13px] font-medium text-ink-2 hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-8 md:px-2">
          <ArrowLeft aria-hidden="true" className="size-3.5 shrink-0" />
          Back to app
        </Link>
        <h1 className="mb-3 text-xl font-semibold tracking-tight text-ink md:mb-4 md:mt-3 md:px-2 md:text-lg">Settings</h1>
        <div className="md:hidden">
          <label htmlFor="settings-section" className="sr-only">Settings section</label>
          <select
            id="settings-section"
            value={activeTab}
            onChange={(e) => setSearchParams(e.target.value === 'general' ? {} : { tab: e.target.value })}
            className="input min-h-9 w-full py-1 text-[13px]"
          >
            {tabGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.sections.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
              </optgroup>
            ))}
          </select>
        </div>

        <nav ref={settingsNav} aria-label="Settings sections" className="hidden space-y-3 md:block md:max-h-[calc(100dvh-11rem)] md:overflow-y-auto md:overscroll-contain md:pr-1">
          {tabGroups.map((group, index) => (
            <div key={group.label}>
              <p id={`settings-group-${index}`} className="mb-1 px-2 text-xs font-medium text-ink-3">{group.label}</p>
              <ul aria-labelledby={`settings-group-${index}`}>
                {group.sections.map(({ key, label, icon: Icon }) => (
                  <li key={key}>
                    <Link
                      to={key === 'general' ? '/settings' : `/settings?tab=${key}`}
                      aria-current={activeTab === key ? 'page' : undefined}
                      className={clsx(
                        'flex min-h-7 items-center gap-2 rounded-md px-2 py-1 text-[13px] leading-5 motion-safe:transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                        activeTab === key
                          ? 'bg-accent-soft font-semibold text-ink [&>svg]:text-accent'
                          : 'font-medium text-ink-2 hover:bg-surface-3 hover:text-ink',
                      )}
                    >
                      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      <article className="settings-sheet" aria-labelledby="settings-panel-title">
        <header className="settings-section border-b border-line">
          <h2 id="settings-panel-title" ref={sectionHeading} tabIndex={-1} className="w-fit max-w-full break-words rounded text-xl font-semibold tracking-tight text-ink focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {activeSection.label}
          </h2>
          <p className="mt-1 max-w-prose text-sm text-ink-3">{activeSection.description}</p>
          {!accountSection && !isAdmin && (
            <p className="mt-2 text-sm text-ink-2">Read-only. Only fleet administrators can change these settings.</p>
          )}
        </header>

        {activeSection.requiresSettings && !appSettings.data ? (
          <div className="settings-section text-sm text-ink-2">
            {appSettings.isError ? (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert">Could not load these settings.</p>
                <button type="button" className="btn-secondary" disabled={appSettings.isFetching}
                  onClick={() => void appSettings.refetch()}>Try again</button>
              </div>
            ) : <p role="status">Loading settings…</p>}
          </div>
        ) : sectionContent}
      </article>
    </div>
  );
}

function SettingsToggle({ label, checked, onChange, disabled }: {
  label: string;
  checked: boolean;
  onChange: () => void;
  disabled: boolean;
}) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={onChange}
      className="flex min-h-8 w-9 shrink-0 items-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50">
      <span className={clsx('flex h-5 w-full items-center rounded-full border p-0.5 motion-safe:transition-colors',
        checked ? 'border-accent bg-accent' : 'border-line bg-surface-3')}>
        <span className={clsx('size-3.5 rounded-full motion-safe:transition-transform',
          checked ? 'translate-x-4 bg-[var(--accent-fg)]' : 'bg-ink-3')} />
      </span>
    </button>
  );
}

/** A dBm limit: decimals allowed, empty means off (#249). Saves on blur or Enter. */
function DbmLimit({ label, value, placeholder, disabled, onCommit }: {
  label: string; value: unknown; placeholder: string; disabled?: boolean; onCommit: (v: number | null) => void;
}) {
  const saved = value === null || value === undefined || value === '' ? '' : String(value);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const t = draft.trim();
    setDraft(null);
    if (t === '') { if (saved !== '') onCommit(null); return; }
    const n = Number(t);
    if (!Number.isFinite(n) || n < -40 || n > 10) return;
    if (String(n) !== saved) onCommit(n);
  };
  return (
    <label className="flex items-center gap-2 text-xs text-ink-2">
      {label}
      <input className="input w-20 text-center py-1 text-xs" inputMode="decimal" placeholder={placeholder} disabled={disabled}
        value={draft ?? saved} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      dBm
    </label>
  );
}
