// Site Wi-Fi: the checks the server makes (backend utils/siteWifi), shown as you type.
import { capsmanPassphraseError, capsmanSsidError } from './capsmanSetup';

export function siteWifiErrors(form: { ssid: string; passphrase: string; vlan: string }, editing: boolean): Record<'ssid' | 'passphrase' | 'vlan', string | null> {
  const vlan = form.vlan.trim();
  const v = Number(vlan);
  return {
    ssid: capsmanSsidError(form.ssid) ?? (form.ssid !== form.ssid.trim() ? 'The SSID can’t start or end with a space.' : null),
    passphrase: capsmanPassphraseError(form.passphrase, editing),
    vlan: vlan && !(/^\d+$/.test(vlan) && v >= 1 && v <= 4094) ? 'A whole number from 1 to 4094, or empty for none.' : null,
  };
}

interface PrimaryRow { radio: string; action: 'take' | 'restore'; from: string; to: string; state: 'ok' | 'update' | 'blocked' }

/** The radios whose own SSID applying would change, said one per line (#705). */
export function ssidSwaps(aps: { name: string; primary?: PrimaryRow[] }[]): string[] {
  return aps.flatMap((a) => (a.primary ?? [])
    .filter((p) => p.state === 'update' && p.from !== p.to)
    .map((p) => `${a.name}, ${p.radio}: ${p.from || '(no SSID)'} → ${p.to || '(no SSID)'}`));
}

/** The networks that can go on the radios of a band themselves. */
export function networksOnBand<T extends { band: string }>(networks: T[], band: '2ghz' | '5ghz'): T[] {
  return networks.filter((n) => n.band === 'both' || n.band === band);
}
