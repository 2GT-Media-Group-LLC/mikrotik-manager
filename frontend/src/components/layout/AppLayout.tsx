import ActionErrorNotice from '../common/ActionErrorNotice';
import { useRef, useState, useSyncExternalStore } from 'react';
import { Outlet, useMatch } from 'react-router-dom';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import SecurityBanners from '../SecurityBanners';
import TelemetryPrompt from '../TelemetryPrompt';
import UpdatedBanner from '../UpdatedBanner';
import { UpgradeBanner } from '../UpgradeNotice';
import { QuickMaintenanceBanner } from './QuickMaintenance';
import { useAccessRefresh } from '../../hooks/useAccessRefresh';
import { useDisplayRenew } from '../../hooks/useDisplayRenew';
import { usePrintInLight } from '../../hooks/usePrinting';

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
  usePrintInLight();

  function closeSidebar() {
    if (!sidebarOpen) return;
    setSidebarOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus());
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-bg print:block print:h-auto print:overflow-visible">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={closeSidebar}
        />
      )}

      {/* Printed, a page is its content alone: no menu, top bar or banners (#630). */}
      <div className="contents print:hidden">
      <Sidebar mobileOnly={inSettings} mobileOpen={sidebarOpen && mobileViewportMatches} onMobileClose={closeSidebar} />
      </div>

      <div
        inert={sidebarOpen && mobileViewportMatches}
        className="flex min-w-0 flex-1 flex-col overflow-hidden print:block print:overflow-visible"
      >
        <div className="contents print:hidden">
          <TopBar menuButtonRef={menuButton} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
          <UpdatedBanner />
          <UpgradeBanner />
          <QuickMaintenanceBanner />
          <SecurityBanners />
          <TelemetryPrompt />
        </div>
        <main className={`flex-1 overflow-auto px-7 py-[22px] print:overflow-visible print:p-0${inSettings ? ' max-sm:px-[min(1rem,5vw)] max-sm:py-5' : ''}`}>
          <Outlet />
          <ActionErrorNotice />
        </main>
      </div>
    </div>
  );
}
