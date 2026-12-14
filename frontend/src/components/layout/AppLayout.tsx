import ActionErrorNotice from '../common/ActionErrorNotice';
import { useRef, useState, useSyncExternalStore } from 'react';
import { Outlet, useMatch } from 'react-router-dom';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import SecurityBanners from '../SecurityBanners';
import TelemetryPrompt from '../TelemetryPrompt';
import UpdatedBanner from '../UpdatedBanner';
import { QuickMaintenanceBanner } from './QuickMaintenance';
import { useAccessRefresh } from '../../hooks/useAccessRefresh';
import { useDisplayRenew } from '../../hooks/useDisplayRenew';

const mobileViewport = '(width < 768px)';

function subscribeToViewport(onChange: () => void) {
  const media = window.matchMedia(mobileViewport);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function isMobileViewport() {
  return window.matchMedia(mobileViewport).matches;
}

export default function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const mobileViewportMatches = useSyncExternalStore(subscribeToViewport, isMobileViewport);
  const inSettings = useMatch('/settings') !== null;
  const menuButton = useRef<HTMLButtonElement>(null);
  useAccessRefresh();
  useDisplayRenew();

  function closeSidebar() {
    if (!sidebarOpen) return;
    setSidebarOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus());
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={closeSidebar}
        />
      )}

      <Sidebar mobileOnly={inSettings} mobileOpen={sidebarOpen && mobileViewportMatches} onMobileClose={closeSidebar} />

      <div
        inert={sidebarOpen && mobileViewportMatches}
        className="flex min-w-0 flex-1 flex-col overflow-hidden"
      >
        <TopBar menuButtonRef={menuButton} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
        <UpdatedBanner />
        <QuickMaintenanceBanner />
        <SecurityBanners />
        <TelemetryPrompt />
        <main className={`flex-1 overflow-auto px-7 py-[22px]${inSettings ? ' max-sm:px-[min(1rem,5vw)] max-sm:py-5' : ''}`}>
          <Outlet />
          <ActionErrorNotice />
        </main>
      </div>
    </div>
  );
}
