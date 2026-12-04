/**
 * Applications behind traffic destinations (#524 step 2).
 *
 * RouterOS has no deep packet inspection, so the manager can't see inside a
 * connection. What it does know about where traffic goes: the names clients
 * looked up for the address (AdGuard Home, Pi-hole, the routers' DNS caches)
 * and who owns the address (the ASN list). This names the service from those,
 * best effort:
 *
 *   1. a DNS name matching a service below (longest suffix wins, so
 *      googlevideo.com is YouTube while google.com is Google);
 *   2. the owner, for companies whose addresses carry only their own service
 *      (Netflix's, Valve's); never for clouds and CDNs, which host everyone;
 *   3. otherwise the owner's name, shown as an owner, not an application.
 *
 * Categories, not brand logos, give each one its icon.
 */

export type AppCategory =
  | 'video' | 'music' | 'social' | 'messaging' | 'calls' | 'gaming' | 'cloud' | 'productivity'
  | 'search' | 'shopping' | 'updates' | 'ads' | 'ai' | 'developer' | 'other';

export interface AppSignature {
  id: string;
  name: string;
  category: AppCategory;
  /** DNS name suffixes: "netflix.com" matches netflix.com and www.netflix.com. */
  domains: string[];
  /** Networks that carry nothing but this service. */
  asns?: number[];
}

export const APP_SIGNATURES: AppSignature[] = [
  // Video
  { id: 'youtube', name: 'YouTube', category: 'video', domains: ['youtube.com', 'googlevideo.com', 'ytimg.com', 'youtu.be', 'youtube-nocookie.com', 'youtubei.googleapis.com', 'yt3.ggpht.com'] },
  { id: 'netflix', name: 'Netflix', category: 'video', domains: ['netflix.com', 'netflix.net', 'nflxvideo.net', 'nflxso.net', 'nflximg.net', 'nflxext.com', 'nflximg.com'], asns: [2906, 40027, 55095] },
  { id: 'twitch', name: 'Twitch', category: 'video', domains: ['twitch.tv', 'ttvnw.net', 'jtvnw.net', 'twitchcdn.net', 'twitchsvc.net'], asns: [46489] },
  { id: 'disneyplus', name: 'Disney+', category: 'video', domains: ['disneyplus.com', 'disney-plus.net', 'dssott.com', 'bamgrid.com', 'disneystreaming.com'] },
  { id: 'primevideo', name: 'Prime Video', category: 'video', domains: ['primevideo.com', 'aiv-cdn.net', 'aiv-delivery.net', 'pv-cdn.net', 'amazonvideo.com'] },
  { id: 'hulu', name: 'Hulu', category: 'video', domains: ['hulu.com', 'hulustream.com', 'huluim.com'] },
  { id: 'max', name: 'Max', category: 'video', domains: ['max.com', 'hbomax.com', 'hbo.com', 'hbomaxcdn.com'] },
  { id: 'plex', name: 'Plex', category: 'video', domains: ['plex.tv', 'plex.direct', 'plex.app'] },
  { id: 'vimeo', name: 'Vimeo', category: 'video', domains: ['vimeo.com', 'vimeocdn.com'] },
  // Music
  { id: 'spotify', name: 'Spotify', category: 'music', domains: ['spotify.com', 'scdn.co', 'spotifycdn.com', 'spotifycdn.net', 'pscdn.co', 'spotify.design'] },
  { id: 'soundcloud', name: 'SoundCloud', category: 'music', domains: ['soundcloud.com', 'sndcdn.com'] },
  { id: 'pandora', name: 'Pandora', category: 'music', domains: ['pandora.com', 'p-cdn.com', 'p-cdn.us'] },
  // Social
  { id: 'facebook', name: 'Facebook', category: 'social', domains: ['facebook.com', 'fbcdn.net', 'fb.com', 'fbsbx.com', 'messenger.com', 'facebook.net'] },
  { id: 'instagram', name: 'Instagram', category: 'social', domains: ['instagram.com', 'cdninstagram.com', 'ig.me'] },
  { id: 'meta', name: 'Meta (Facebook, Instagram, WhatsApp)', category: 'social', domains: ['meta.com'], asns: [32934, 63293] },
  { id: 'tiktok', name: 'TikTok', category: 'social', domains: ['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokv.com', 'tiktokv.us', 'byteoversea.com', 'ibytedtos.com', 'ttwstatic.com', 'tiktokw.us'], asns: [138699, 396986] },
  { id: 'snapchat', name: 'Snapchat', category: 'social', domains: ['snapchat.com', 'sc-cdn.net', 'snap-dev.net', 'snapkit.com', 'sc-static.net'] },
  { id: 'x', name: 'X (Twitter)', category: 'social', domains: ['twitter.com', 'x.com', 'twimg.com', 't.co'] },
  { id: 'reddit', name: 'Reddit', category: 'social', domains: ['reddit.com', 'redd.it', 'redditmedia.com', 'redditstatic.com'] },
  { id: 'pinterest', name: 'Pinterest', category: 'social', domains: ['pinterest.com', 'pinimg.com'] },
  { id: 'linkedin', name: 'LinkedIn', category: 'social', domains: ['linkedin.com', 'licdn.com'] },
  // Messaging and calls
  { id: 'whatsapp', name: 'WhatsApp', category: 'messaging', domains: ['whatsapp.com', 'whatsapp.net', 'wa.me'] },
  { id: 'telegram', name: 'Telegram', category: 'messaging', domains: ['telegram.org', 't.me', 'telegram.me', 'telesco.pe'], asns: [62041, 62014, 59930, 211157] },
  { id: 'signal', name: 'Signal', category: 'messaging', domains: ['signal.org', 'whispersystems.org', 'signal.group'] },
  { id: 'discord', name: 'Discord', category: 'messaging', domains: ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'] },
  { id: 'slack', name: 'Slack', category: 'messaging', domains: ['slack.com', 'slack-edge.com', 'slack-msgs.com', 'slack-imgs.com'] },
  { id: 'zoom', name: 'Zoom', category: 'calls', domains: ['zoom.us', 'zoom.com', 'zoomgov.com'], asns: [30103] },
  { id: 'teams', name: 'Microsoft Teams', category: 'calls', domains: ['teams.microsoft.com', 'teams.live.com', 'skype.com', 'lync.com', 'teams.cdn.office.net'] },
  { id: 'meet', name: 'Google Meet', category: 'calls', domains: ['meet.google.com'] },
  { id: 'webex', name: 'Webex', category: 'calls', domains: ['webex.com', 'wbx2.com'] },
  // Gaming
  { id: 'steam', name: 'Steam', category: 'gaming', domains: ['steampowered.com', 'steamcommunity.com', 'steamcontent.com', 'steamserver.net', 'steamstatic.com', 'steamgames.com'], asns: [32590] },
  { id: 'epic', name: 'Epic Games', category: 'gaming', domains: ['epicgames.com', 'epicgames.dev', 'unrealengine.com', 'fortnite.com'] },
  { id: 'playstation', name: 'PlayStation', category: 'gaming', domains: ['playstation.com', 'playstation.net', 'sonyentertainmentnetwork.com'] },
  { id: 'xbox', name: 'Xbox', category: 'gaming', domains: ['xboxlive.com', 'xbox.com', 'xboxservices.com'] },
  { id: 'nintendo', name: 'Nintendo', category: 'gaming', domains: ['nintendo.net', 'nintendo.com'] },
  { id: 'roblox', name: 'Roblox', category: 'gaming', domains: ['roblox.com', 'rbxcdn.com'], asns: [22697] },
  { id: 'riot', name: 'Riot Games', category: 'gaming', domains: ['riotgames.com', 'leagueoflegends.com', 'riotcdn.net'], asns: [6507] },
  { id: 'battlenet', name: 'Battle.net', category: 'gaming', domains: ['blizzard.com', 'battle.net', 'blzstatic.cn'], asns: [57976] },
  // Cloud storage and productivity
  { id: 'icloud', name: 'Apple (iCloud, App Store)', category: 'cloud', domains: ['apple.com', 'icloud.com', 'mzstatic.com', 'apple-cloudkit.com', 'aaplimg.com', 'cdn-apple.com', 'icloud-content.com', 'apple.news'], asns: [714, 6185] },
  { id: 'dropbox', name: 'Dropbox', category: 'cloud', domains: ['dropbox.com', 'dropboxusercontent.com', 'dropboxapi.com'], asns: [19679] },
  { id: 'gworkspace', name: 'Google Workspace', category: 'productivity', domains: ['docs.google.com', 'drive.google.com', 'mail.google.com', 'sheets.google.com', 'googleusercontent.com'] },
  { id: 'm365', name: 'Microsoft 365', category: 'productivity', domains: ['office.com', 'office.net', 'office365.com', 'outlook.com', 'live.com', 'sharepoint.com', 'onedrive.com', 'microsoftonline.com', 'msftauth.net', 'onenote.com'] },
  // Search and general
  { id: 'google', name: 'Google', category: 'search', domains: ['google.com', 'gstatic.com', 'googleapis.com', 'gvt1.com', 'gvt2.com', '1e100.net', 'google.co.uk', 'google.ca'], asns: [15169] },
  { id: 'bing', name: 'Microsoft (Bing, MSN)', category: 'search', domains: ['bing.com', 'msn.com', 'microsoft.com'] },
  { id: 'amazon', name: 'Amazon', category: 'shopping', domains: ['amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'ssl-images-amazon.com', 'media-amazon.com'] },
  // Updates
  { id: 'windowsupdate', name: 'Windows Update', category: 'updates', domains: ['windowsupdate.com', 'update.microsoft.com', 'delivery.mp.microsoft.com', 'download.windowsupdate.com'] },
  { id: 'googleplay', name: 'Google Play', category: 'updates', domains: ['play.google.com', 'play.googleapis.com', 'android.clients.google.com'] },
  { id: 'linuxupdates', name: 'Linux updates', category: 'updates', domains: ['ubuntu.com', 'canonical.com', 'debian.org', 'fedoraproject.org', 'archlinux.org'] },
  { id: 'mikrotik', name: 'MikroTik', category: 'updates', domains: ['mikrotik.com'] },
  // AI
  { id: 'chatgpt', name: 'ChatGPT', category: 'ai', domains: ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'] },
  { id: 'claude', name: 'Claude', category: 'ai', domains: ['claude.ai', 'anthropic.com'] },
  { id: 'gemini', name: 'Gemini', category: 'ai', domains: ['gemini.google.com'] },
  // Developer
  { id: 'github', name: 'GitHub', category: 'developer', domains: ['github.com', 'githubusercontent.com', 'githubassets.com', 'ghcr.io'] },
  { id: 'docker', name: 'Docker Hub', category: 'developer', domains: ['docker.io', 'docker.com'] },
  // Ads and tracking
  { id: 'ads', name: 'Ads and tracking', category: 'ads', domains: ['doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com', 'googletagmanager.com', 'adnxs.com', 'criteo.com', 'taboola.com', 'outbrain.com', 'scorecardresearch.com', 'app-measurement.com', 'adsrvr.org'] },
  // Other
  { id: 'speedtest', name: 'Speedtest', category: 'other', domains: ['speedtest.net', 'ookla.com', 'fast.com'] },
];

const BY_ID = new Map(APP_SIGNATURES.map((s) => [s.id, s]));
const BY_ASN = new Map<number, AppSignature>();
for (const s of APP_SIGNATURES) for (const a of s.asns ?? []) BY_ASN.set(a, s);
/** Every suffix, longest first, so the most specific one matches. */
const SUFFIXES = APP_SIGNATURES
  .flatMap((s) => s.domains.map((d) => ({ suffix: d.toLowerCase(), sig: s })))
  .sort((a, b) => b.suffix.length - a.suffix.length);

export function signatureById(id: string): AppSignature | undefined {
  return BY_ID.get(id);
}

/** The service a DNS name belongs to, if any. */
export function matchDomain(name: string): AppSignature | null {
  const n = name.toLowerCase().replace(/\.$/, '');
  for (const { suffix, sig } of SUFFIXES) {
    if (n === suffix || n.endsWith(`.${suffix}`)) return sig;
  }
  return null;
}

export type AppKind = 'service' | 'owner' | 'local' | 'unknown';

/** Addresses that aren't on the internet, by kind (as Top Destinations names them). */
const LOCAL_NAMES: Record<string, string> = {
  private: 'Private network', loopback: 'Loopback', 'link-local': 'Link-local', multicast: 'Multicast',
  cgnat: 'Carrier-grade NAT', reserved: 'Broadcast and reserved',
};

export interface AppIdentity {
  /** Stable: the service id, "asn:<n>" for an owner, "local:<kind>", or "unknown". */
  id: string;
  name: string;
  category: AppCategory | null;
  kind: AppKind;
}

/**
 * Name what's behind one address. `domains` are names clients looked up for
 * it (most looked up first); `asn` its owner; `special` set for an address
 * that isn't on the public internet.
 */
export function identifyRemote(
  domains: string[], asn: { asn: number; org: string } | null, special: string | null,
): AppIdentity {
  if (special) return { id: `local:${special}`, name: LOCAL_NAMES[special] ?? 'Not on the internet', category: null, kind: 'local' };
  // The most specific match among the names: a CDN host can serve several.
  let best: { sig: AppSignature; len: number } | null = null;
  for (const d of domains) {
    const sig = matchDomain(d);
    if (!sig) continue;
    const len = sig.domains.filter((s) => d.toLowerCase() === s || d.toLowerCase().endsWith(`.${s}`))
      .reduce((m, s) => Math.max(m, s.length), 0);
    if (!best || len > best.len) best = { sig, len };
  }
  if (best) return { id: best.sig.id, name: best.sig.name, category: best.sig.category, kind: 'service' };
  if (asn) {
    const sig = BY_ASN.get(asn.asn);
    if (sig) return { id: sig.id, name: sig.name, category: sig.category, kind: 'service' };
    return { id: `asn:${asn.asn}`, name: asn.org || `AS${asn.asn}`, category: null, kind: 'owner' };
  }
  return { id: 'unknown', name: 'Unidentified', category: null, kind: 'unknown' };
}

/** A valid application id for the API: a service, an owner, local or unknown. */
export function validAppId(id: unknown): id is string {
  return typeof id === 'string' && (BY_ID.has(id) || /^asn:\d{1,10}$/.test(id) || /^local:[a-z-]{1,20}$/.test(id) || id === 'unknown');
}
