import { useId } from 'react';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useThemeStore, type ThemeMode, type DarkScheme, type PortStyle, type Density } from '../../store/themeStore';
import { ACCENTS, PALETTES, accentPalette, paletteFrom } from '../../theme/palette';
import type { TrafficUnits } from '../../utils/trafficUnits';

const rowClass = 'flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-4 last:pb-0';
const choiceClass = 'flex min-h-8 cursor-pointer items-center justify-center rounded-md border px-2.5 text-[13px] font-medium peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent';
const swatchClass = 'grid size-8 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-surface hover:ring-2 hover:ring-ink-3 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent';

/**
 * Theme, accent color and dark surfaces, kept in this browser (#329, after
 * kraken-XIV's proposal). Blue on Slate is the look MTM has always had.
 */
export default function AppearanceCard() {
  const id = useId();
  const { mode, accent, customAccent, darkScheme, portStyle, density, trafficUnits, setMode, setAccent, setCustomAccent, setDarkScheme, setPortStyle, setDensity, setTrafficUnits } = useThemeStore();

  const choiceRow = <T extends string>(label: string, value: T, options: { v: T; label: string }[], onPick: (v: T) => void, description: string) => {
    const groupId = `${id}-${label.replace(/ /g, '-').toLowerCase()}`;
    const descriptionId = `${groupId}-description`;
    return (
      <div className={rowClass}>
        <div>
          <p id={groupId} className="text-sm font-medium text-ink">{label}</p>
          <p id={descriptionId} className="mt-0.5 text-sm text-ink-3">{description}</p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby={groupId} aria-describedby={descriptionId}>
          {options.map((option) => (
            <label key={option.v}>
              <input type="radio" name={groupId} value={option.v} checked={value === option.v} onChange={() => onPick(option.v)} className="peer sr-only" />
              <span className={clsx(choiceClass, value === option.v
                ? 'border-accent bg-accent-soft text-ink'
                : 'border-line text-ink-2 hover:bg-surface-3')}>
                {option.label}
              </span>
            </label>
          ))}
        </div>
      </div>
    );
  };

  return (
    <section className="settings-section">
      <h3 className="font-semibold text-ink">Appearance</h3>
      <p className="mt-1 text-sm text-ink-3">Changes apply to this browser.</p>
      <div className="mt-4 divide-y divide-line-soft border-t border-line-soft">
        {choiceRow<ThemeMode>('Theme', mode, [{ v: 'light', label: 'Light' }, { v: 'dark', label: 'Dark' }, { v: 'system', label: 'System' }], setMode, 'System follows your device’s light or dark setting.')}
        <div className={rowClass}>
          <div>
            <p id={`${id}-accent`} className="text-sm font-medium text-ink">Accent color</p>
            <p id={`${id}-accent-description`} className="mt-0.5 text-sm text-ink-3">
              Pick a color for buttons and highlights.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby={`${id}-accent`} aria-describedby={`${id}-accent-description`}>
              {ACCENTS.map((preset) => (
                <label key={preset.id} className={clsx(swatchClass, accent === preset.id && 'ring-2 ring-ink')}
                  title={preset.label} style={{ backgroundColor: (accentPalette(preset.id, customAccent) ?? PALETTES.blue)[6] }}>
                  <input type="radio" name={`${id}-accent`} value={preset.id} aria-label={preset.label} checked={accent === preset.id}
                    onChange={() => setAccent(preset.id)} className="sr-only" />
                  {accent === preset.id && <Check aria-hidden="true" className="size-4 rounded-full bg-surface text-ink" />}
                </label>
              ))}
            </div>
            <label title="Custom accent color" className={clsx(swatchClass, 'relative overflow-hidden', accent === 'custom' && 'ring-2 ring-ink')}
              style={{ background: accent === 'custom' ? paletteFrom(customAccent)[6] : 'conic-gradient(#ef4444, #eab308, #22c55e, #06b6d4, #6366f1, #d946ef, #ef4444)' }}>
              {accent === 'custom' && <Check aria-hidden="true" className="size-4 rounded-full bg-surface text-ink" />}
              <input type="color" aria-label="Custom accent color" aria-describedby={`${id}-accent-description`} value={customAccent}
                onChange={(e) => setCustomAccent(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
            </label>
          </div>
        </div>
        {choiceRow<DarkScheme>('Dark surfaces', darkScheme, [{ v: 'slate', label: 'Slate' }, { v: 'midnight', label: 'Midnight' }], setDarkScheme, 'Midnight uses near-black backgrounds.')}
        {choiceRow<PortStyle>('Faceplate ports', portStyle, [{ v: 'ports', label: 'Ports' }, { v: 'tiles', label: 'Tiles' }], setPortStyle, 'Choose between drawn ports and simple status tiles.')}
        {choiceRow<Density>('Row spacing', density, [{ v: 'compact', label: 'Compact' }, { v: 'comfortable', label: 'Comfortable' }], setDensity, 'Compact fits more rows in tables and lists.')}
        {choiceRow<TrafficUnits>('Traffic graphs', trafficUnits, [{ v: 'volume', label: 'Volume' }, { v: 'rate', label: 'Rate' }], setTrafficUnits, 'Show traffic totals per interval or rates per second.')}
      </div>
    </section>
  );
}
