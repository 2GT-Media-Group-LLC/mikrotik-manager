/**
 * The remote site's key pair in "Connect remote site" (#567), and when the
 * dialog makes a new one. The pair is made in the browser (S2): its public
 * half is what the manager gets; its private half is sealed in a closure and
 * reaches only the script builder, so it can't ride along in a request body,
 * the wizard's state or anything serialised.
 */
import type { RemoteSiteScriptValues, remoteSitesApi } from '../services/api';
import { buildRemoteSiteScript, remoteSiteScriptObjects, type RemoteSiteObject } from './remoteSiteScript';
import { createSiteBody, scriptInput, type SiteBodyInput } from './remoteSiteWizard';
import { generateWgKeyPair, type WgKeyPair } from './wireguardKeys';

/** A site's key pair as the dialog holds it. */
export interface SiteKeys {
  readonly publicKey: string;
  /** The site script, and what it sets up, with the private key in it. Throws when the values can't make one. */
  script(values: RemoteSiteScriptValues): { script: string; objects: RemoteSiteObject[] };
}

/** Seal a pair: only `script` can use its private key. */
export function sealSiteKeys(pair: WgKeyPair): SiteKeys {
  const { publicKey, privateKey } = pair;
  return Object.freeze({
    publicKey,
    script(values: RemoteSiteScriptValues) {
      const input = scriptInput(values, privateKey);
      return { script: buildRemoteSiteScript(input), objects: remoteSiteScriptObjects(input) };
    },
  });
}

/** A new pair, made in this browser. */
export const newSiteKeys = (): SiteKeys => sealSiteKeys(generateWgKeyPair());

/** The key a dialog opens with: a new one, or none for a resumed site (its script was shown once, elsewhere). */
export function openingSiteKeys(resumed: boolean, make: () => SiteKeys = newSiteKeys): SiteKeys | null {
  return resumed ? null : make();
}

export type SiteKeyEvent =
  /** POST /api/remote-sites answered: `kept` as createOutcome says. */
  | { type: 'created'; kept: boolean }
  /** The site was removed, to start over. */
  | { type: 'removed' };

/**
 * The key after an event: a site that wasn't kept, or was removed, never
 * reuses its key (the hub may still hold a peer with it, or did); a kept one
 * keeps it for its script.
 */
export function siteKeysAfter(keys: SiteKeys | null, ev: SiteKeyEvent, make: () => SiteKeys = newSiteKeys): SiteKeys | null {
  if (ev.type === 'created' && ev.kept) return keys;
  return make();
}

/** POST /api/remote-sites for the form, with the site's public key: nothing else of the pair is sent. */
export function createRemoteSite(api: Pick<typeof remoteSitesApi, 'create'>, form: Omit<SiteBodyInput, 'publicKey'>, keys: SiteKeys, confirm: boolean) {
  return api.create(createSiteBody({ ...form, publicKey: keys.publicKey }), confirm);
}
