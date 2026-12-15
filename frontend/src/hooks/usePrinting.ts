import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { applyTheme, useThemeStore } from '../store/themeStore';

/**
 * Printing (#630). The browser lays the page out for paper without running
 * any script, so what's measured on screen (the faceplate's fit to width, the
 * map's size) has to be settled in `beforeprint`, synchronously.
 *
 * About the width a page has on paper, in CSS pixels: A4 or Letter, portrait,
 * less the margins. Landscape has more, so it fits there too.
 */
export const PRINT_PAGE_PX = 680;

/** Whether the page is being printed: set in `beforeprint`, synchronously, so the printout sees it. */
export function usePrinting(): { printing: boolean } {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
  return { printing };
}

/** Prints in the light theme whatever is on screen: dark pages waste ink and print badly. Mounted once, in the layout. */
export function usePrintInLight(): void {
  useEffect(() => {
    const before = () => {
      const s = useThemeStore.getState();
      if (s.theme === 'dark') applyTheme({ ...s, theme: 'light' });
    };
    const after = () => applyTheme(useThemeStore.getState());
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
}
