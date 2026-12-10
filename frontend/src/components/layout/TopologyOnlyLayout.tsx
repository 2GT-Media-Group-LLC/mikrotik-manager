import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Sun, Moon } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useThemeStore } from '../../store/themeStore';
import { signOut } from '../../services/api';
import { useAccessRefresh } from '../../hooks/useAccessRefresh';
import { useDisplayRenew } from '../../hooks/useDisplayRenew';
import SiteSelector from './SiteSelector';
import TopologyPage from '../../pages/TopologyPage';
import { AutoReloadOnUpdate } from '../UpdatedBanner';

/**
 * What a topology viewer (D85) sees: the network map, the site to map, and
 * Log out. No sidebar, no search, no other page; whatever address they open
 * shows the map. The server refuses everything else anyway.
 */
export default function TopologyOnlyLayout() {
  useAccessRefresh();
  useDisplayRenew();
  const username = useAuthStore((s) => s.user?.username);
  const { theme, toggleTheme } = useThemeStore();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (location.pathname !== '/topology') navigate({ pathname: '/topology', search: '' }, { replace: true });
  }, [location.pathname, navigate]);

  const logOut = async () => {
    await signOut();
    navigate('/login');
  };

  return (
    <div className="flex flex-col h-screen overflow-hidden" style={{ background: 'var(--bg)' }}>
      <AutoReloadOnUpdate />
      <header className="flex flex-wrap items-center gap-3 px-4 py-2 border-b" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <img src="/logo-light.svg" alt="" className="w-8 h-8 block dark:hidden" />
        <img src="/logo-dark.svg" alt="" className="w-8 h-8 hidden dark:block" />
        <span className="font-semibold text-gray-900 dark:text-white">Network map</span>
        <div className="w-56 max-w-full px-[14px] pt-3">
          <SiteSelector isCollapsed={false} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={toggleTheme} className="p-2 rounded text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-white"
            aria-label={theme === 'light' ? 'Dark theme' : 'Light theme'}>
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          {username && <span className="text-sm text-gray-500 dark:text-slate-400">{username}</span>}
          <button onClick={() => void logOut()} className="btn-secondary flex items-center gap-1.5 text-sm">
            <LogOut className="w-4 h-4" />Log out
          </button>
        </div>
      </header>
      <main className="flex-1 overflow-auto" style={{ padding: '16px 20px' }}>
        <TopologyPage />
      </main>
    </div>
  );
}
