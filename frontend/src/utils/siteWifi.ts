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
