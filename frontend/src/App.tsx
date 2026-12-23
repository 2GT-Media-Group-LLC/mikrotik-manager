import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import AppLayout from './components/layout/AppLayout';
import TopologyOnlyLayout from './components/layout/TopologyOnlyLayout';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import SitesPage from './pages/SitesPage';
import FloorPlansPage from './pages/FloorPlansPage';
import IpamPage from './pages/IpamPage';
import IpamSubnetPage from './pages/IpamSubnetPage';
import SiteLanding from './components/SiteLanding';
import DevicesPage from './pages/DevicesPage';
import DeviceDetailPage from './pages/DeviceDetailPage';
import ClientsPage from './pages/ClientsPage';
import EventsPage from './pages/EventsPage';
import FirewallEventsPage from './pages/FirewallEventsPage';
import SessionsPage from './pages/SessionsPage';
import ClientIsolationPage from './pages/ClientIsolationPage';
import GeoListsPage from './pages/GeoListsPage';
import SharedListsPage from './pages/SharedListsPage';
import SnmpDevicePage from './pages/SnmpDevicePage';
import UnifiDevicePage from './pages/UnifiDevicePage';
import UnifiConsolePage from './pages/UnifiConsolePage';
import TopologyPage from './pages/TopologyPage';
import BackupsPage from './pages/BackupsPage';
import FirmwarePage from './pages/FirmwarePage';
import FirmwareHistoryPage from './pages/FirmwareHistoryPage';
import FirmwareMirrorPage from './pages/FirmwareMirrorPage';
import UserManagerPage from './pages/UserManagerPage';
import CredentialsPage from './pages/CredentialsPage';
import CertificatesPage from './pages/CertificatesPage';
import CommandsPage from './pages/CommandsPage';
import TimedChangesPage from './pages/TimedChangesPage';
import TemplatesPage from './pages/TemplatesPage';
import SettingsPage from './pages/SettingsPage';
import OidcCallbackPage from './pages/OidcCallbackPage';
import WirelessPage from './pages/WirelessPage';
import WirelessSettingsPage from './pages/WirelessSettingsPage';
import GuestWifiPage from './pages/GuestWifiPage';
import SiteWifiPage from './pages/SiteWifiPage';
import SiteVlansPage from './pages/SiteVlansPage';
import ClientDetailPage from './pages/ClientDetailPage';
import NetworkServicesOverviewPage from './pages/NetworkServicesOverviewPage';
import NetworkServicesDHCPPage from './pages/NetworkServicesDHCPPage';
import NetworkServicesDNSPage from './pages/NetworkServicesDNSPage';
import NetworkServicesNTPPage from './pages/NetworkServicesNTPPage';
import NetworkServicesWireGuardPage from './pages/NetworkServicesWireGuardPage';
import NetworkServicesBackToHomePage from './pages/NetworkServicesBackToHomePage';
import NetworkServicesRoutingPage from './pages/NetworkServicesRoutingPage';
import NetworkServicesTunnelsPage from './pages/NetworkServicesTunnelsPage';
import NetworkServicesMlagPage from './pages/NetworkServicesMlagPage';
import NetworkServicesNetinstallPage from './pages/NetworkServicesNetinstallPage';
import NetworkServicesSyslogPage from './pages/NetworkServicesSyslogPage';
import NetworkServicesNetflowPage from './pages/NetworkServicesNetflowPage';
import NetworkServicesDiscoveryPage from './pages/NetworkServicesDiscoveryPage';
import TrafficAnalyticsPage from './pages/TrafficAnalyticsPage';
import SecurityPage from './pages/SecurityPage';
import ChangePasswordPage from './pages/ChangePasswordPage';
import DisplayPairPage from './pages/DisplayPairPage';
import SupportFilesPage from './pages/SupportFilesPage';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  const mustChange = useAuthStore((s) => !!s.user?.must_change_password);
  if (!token) return <Navigate to="/login" replace />;
  if (mustChange) return <Navigate to="/change-password" replace />;
  return <>{children}</>;
}

/** A topology viewer (D85) gets the map alone; everyone else the full app. */
function Shell() {
  const topologyOnly = useAuthStore((s) => !!s.user?.topologyOnly);
  return topologyOnly ? <TopologyOnlyLayout /> : <AppLayout />;
}

/**
 * Remount a detail page when its route parameter changes (outside review U2).
 * React Router reuses the component when only the id changes, so a form or a
 * Change Guard "Apply anyway" dialog opened for device A stayed open on device
 * B, and saving it wrote A's settings to B.
 */
function KeyedByParam({ param, children }: { param: string; children: React.ReactElement }) {
  const params = useParams();
  return <React.Fragment key={new Map(Object.entries(params)).get(param) ?? ''}>{children}</React.Fragment>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/display" element={<DisplayPairPage />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/auth/callback" element={<OidcCallbackPage />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Shell />
            </ProtectedRoute>
          }
        >
          <Route index element={<SiteLanding />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="devices" element={<DevicesPage />} />
          <Route path="devices/:id" element={<KeyedByParam param="id"><DeviceDetailPage /></KeyedByParam>} />
          <Route path="clients" element={<ClientsPage />} />
          <Route path="clients/:mac" element={<KeyedByParam param="mac"><ClientDetailPage /></KeyedByParam>} />
          <Route path="events" element={<EventsPage />} />
          <Route path="firewall-events" element={<FirewallEventsPage />} />
          <Route path="sessions" element={<SessionsPage />} />
          <Route path="client-isolation" element={<ClientIsolationPage />} />
          <Route path="geo-lists" element={<GeoListsPage />} />
          <Route path="shared-lists" element={<SharedListsPage />} />
          <Route path="topology" element={<TopologyPage />} />
          <Route path="backups" element={<BackupsPage />} />
          <Route path="firmware" element={<FirmwarePage />} />
          <Route path="firmware/history" element={<FirmwareHistoryPage />} />
          <Route path="firmware/mirror" element={<FirmwareMirrorPage />} />
          <Route path="credentials" element={<CredentialsPage />} />
          <Route path="support-files" element={<SupportFilesPage />} />
          <Route path="certificates" element={<CertificatesPage />} />
          <Route path="commands" element={<CommandsPage />} />
          <Route path="timed-changes" element={<TimedChangesPage />} />
          <Route path="templates" element={<TemplatesPage />} />
          <Route path="sites" element={<SitesPage />} />
          <Route path="sites/:siteId/floor-plans" element={<FloorPlansPage />} />
          <Route path="ipam" element={<IpamPage />} />
          {/* SNMP gateways are a collection of the Devices page (#607). */}
          <Route path="gateways" element={<Navigate to="/devices?type=GW" replace />} />
          <Route path="snmp-devices/:id" element={<SnmpDevicePage />} />
          <Route path="unifi-devices/:id" element={<KeyedByParam param="id"><UnifiDevicePage /></KeyedByParam>} />
          <Route path="unifi-consoles/:id" element={<KeyedByParam param="id"><UnifiConsolePage /></KeyedByParam>} />
          <Route path="ipam/subnet" element={<IpamSubnetPage />} />
          <Route path="settings" element={<SettingsPage />} />
          {/* Legacy routes — consolidated in the v0.16.4 UI reorganization */}
          <Route path="switches" element={<Navigate to="/devices?type=SW" replace />} />
          <Route path="switches/settings" element={<Navigate to="/network-services/discovery" replace />} />
          <Route path="routers" element={<Navigate to="/devices?type=RTR" replace />} />
          <Route path="routers/settings" element={<Navigate to="/network-services/discovery" replace />} />
          <Route path="wireless/clients" element={<Navigate to="/clients?type=wireless" replace />} />
          <Route path="wireless" element={<WirelessPage />} />
          <Route path="wireless/settings" element={<WirelessSettingsPage />} />
          <Route path="wireless/guest" element={<GuestWifiPage />} />
          <Route path="wireless/site" element={<SiteWifiPage />} />
          <Route path="network-services" element={<NetworkServicesOverviewPage />} />
          <Route path="user-manager" element={<UserManagerPage />} />
          <Route path="network-services/dhcp" element={<NetworkServicesDHCPPage />} />
          <Route path="network-services/vlans" element={<SiteVlansPage />} />
          <Route path="network-services/dns" element={<NetworkServicesDNSPage />} />
          <Route path="network-services/ntp" element={<NetworkServicesNTPPage />} />
          <Route path="network-services/wireguard" element={<NetworkServicesWireGuardPage />} />
          <Route path="network-services/back-to-home" element={<NetworkServicesBackToHomePage />} />
          <Route path="network-services/routing" element={<NetworkServicesRoutingPage />} />
          <Route path="network-services/tunnels" element={<NetworkServicesTunnelsPage />} />
          <Route path="network-services/mlag" element={<NetworkServicesMlagPage />} />
          <Route path="network-services/netinstall" element={<NetworkServicesNetinstallPage />} />
          <Route path="network-services/syslog" element={<NetworkServicesSyslogPage />} />
          <Route path="network-services/netflow" element={<NetworkServicesNetflowPage />} />
          <Route path="network-services/discovery" element={<NetworkServicesDiscoveryPage />} />
          <Route path="traffic" element={<TrafficAnalyticsPage />} />
          <Route path="security" element={<SecurityPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
