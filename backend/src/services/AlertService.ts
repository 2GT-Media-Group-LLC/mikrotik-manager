import { escapeHtml } from '../utils/html';
import nodemailer from 'nodemailer';
import { smtpTransportOptions, describeSmtpError } from '../utils/smtpTransport';
import * as https from 'https';
import * as http from 'http';
import { query } from '../config/database';
import { buildGotifyRequest } from '../utils/gotify';
import { openConfig } from '../utils/alertChannelSecrets';
import { resolveAlertTarget } from '../utils/alertTarget';
import { isDeviceInMaintenance } from '../routes/maintenanceWindows';
import { stripTrailingSlashes } from '../utils/trailingSlashes';
import { channelTakesAlert, channelTakesType } from '../utils/alertChannelSites';
import { alwaysSettles } from '../utils/httpAnswer';

export type AlertEventType =
  | 'device_offline'
  | 'device_online'
  | 'log_error'
  | 'log_warning'
  | 'high_cpu'
  | 'high_memory'
  | 'cert_expiry'
  | 'device_discovered'
  | 'client_new'
  | 'firmware_update_available'
  | 'config_drift'
  | 'device_degraded'
  | 'device_health_restored'
  | 'device_identity_changed'
  | 'cve_active'
  | 'wireguard_stale'
  | 'interface_errors'
  | 'interface_flapping'
  | 'interface_overflow'
  | 'optic_degraded'
  | 'link_speed_drop'
  | 'routing_peer_down'
  | 'tunnel_down'
  | 'wan_failover'
  | 'wan_recovered'
  | 'monitor_unreachable'
  | 'monitor_recovered'
  | 'mlag_degraded'
  | 'platform_backup_failed'
  | 'scheduled_command_failed'
  | 'timed_change_failed'
  | 'device_cert_renewal_failed'
  | 'disk_space_low';

export interface AlertContext {
  deviceId?: number;
  deviceName?: string;
  details?: string;
  /** Override the per-alert cooldown key (default: `${eventType}:${deviceId|'global'}`). */
  cooldownKey?: string;
  /**
   * The site an alert without a device is about (a site going quiet, a new
   * neighbour), for channels limited to sites (#589). With a device, its site.
   */
  siteId?: number | null;
}

interface AlertRule {
  event_type: string;
  enabled: boolean;
  threshold: number | null;
  cooldown_min: number;
  /** The devices the rule is limited to; empty or null is every device (#549). */
  device_ids?: number[] | null;
}

interface AlertChannel {
  id: number;
  name: string;
  type: 'email' | 'slack' | 'discord' | 'telegram' | 'ntfy' | 'gotify';
  enabled: boolean;
  config: Record<string, unknown>;
  /** The sites this channel is limited to; empty or null is every alert (#589). */
  site_ids?: number[] | null;
  /** Alert types this channel gets; empty or null is every type (#589). */
  event_types?: string[] | null;
}

// In-memory cooldown map (keyed by "eventType:deviceId")
// Persists across calls within the same process lifetime
const cooldownUntil = new Map<string, number>();

const EVENT_LABELS: Record<string, string> = {
  device_offline:           'Device Offline',
  device_online:            'Device Online (Recovery)',
  log_error:                'Log Error Detected',
  log_warning:              'Log Warning Detected',
  high_cpu:                 'High CPU Usage',
  high_memory:              'High Memory Usage',
  cert_expiry:              'Certificate Expiring Soon',
  device_discovered:        'New Device Discovered',
  client_new:               'New Client',
  firmware_update_available: 'Firmware Update Available',
  config_drift:             'Configuration Changed',
  device_degraded:          'Device Degraded (Hardware)',
  device_health_restored:   'Device Hardware Healthy Again',
  device_identity_changed:  'Device Identity Changed (certificate, host key or serial)',
  wireguard_stale:          'WireGuard Peer Stale',
  interface_errors:         'Interface Errors',
  interface_flapping:       'Interface Flapping',
  interface_overflow:       'Port Congestion',
  optic_degraded:           'Optic Light Level',
  link_speed_drop:          'Link Speed Drop',
  routing_peer_down:        'Routing Peer Down (BGP/OSPF)',
  tunnel_down:              'Tunnel Down (IPsec/EoIP/GRE/IPIP/PPPoE)',
  wan_failover:             'Switched to Backup Uplink',
  wan_recovered:            'Back on Main Uplink',
  monitor_unreachable:      'Ping Monitoring: No Answer',
  monitor_recovered:        'Ping Monitoring: Answers Again',
  mlag_degraded:            'MLAG Degraded',
  platform_backup_failed:   'Platform Backup Failed',
  scheduled_command_failed: 'Scheduled Command Failed',
  timed_change_failed: 'Timed Change Failed',
  device_cert_renewal_failed: 'Device Certificate Renewal Failed',
  disk_space_low:           'Disk Nearly Full',
};

const EVENT_EMOJI: Record<string, string> = {
  device_offline:           '🔴',
  device_online:            '🟢',
  log_error:                '❌',
  log_warning:              '⚠️',
  high_cpu:                 '🔥',
  high_memory:              '🔥',
  cert_expiry:              '🔐',
  device_discovered:        '🔍',
  client_new:               '🆕',
  firmware_update_available: '🔄',
  config_drift:             '📝',
  device_degraded:          '🟠',
  device_health_restored:   '🟢',
  device_identity_changed:  '🛑',
  wireguard_stale:          '🔌',
  interface_errors:         '📉',
  interface_flapping:       '🔁',
  interface_overflow:       '🚦',
  optic_degraded:           '🔦',
  link_speed_drop:          '🐢',
  routing_peer_down:        '🛣️',
  tunnel_down:              '🚇',
  wan_failover:             '📶',
  wan_recovered:            '🟢',
  monitor_unreachable:      '🔴',
  monitor_recovered:        '🟢',
  mlag_degraded:            '🔗',
  platform_backup_failed:   '💾',
  scheduled_command_failed: '⏰',
  timed_change_failed: '⏰',
  device_cert_renewal_failed: '🔐',
  disk_space_low:           '💽',
};

export class AlertService {
  // ── Public API ──────────────────────────────────────────────────────────────

  async dispatch(eventType: AlertEventType, message: string, ctx: AlertContext = {}): Promise<void> {
    try {
      const rule = await this.getRule(eventType);
      if (!rule?.enabled) return;
      // A rule limited to some devices says nothing about the others (#549).
      if (ctx.deviceId != null && rule.device_ids?.length && !rule.device_ids.includes(ctx.deviceId)) return;

      // Maintenance window suppression — skip if device is in a currently active window
      if (ctx.deviceId != null) {
        const inMaintenance = await isDeviceInMaintenance(ctx.deviceId).catch(() => false);
        if (inMaintenance) {
          console.log(`[AlertService] Suppressed ${eventType} for device ${ctx.deviceId} (maintenance window)`);
          return;
        }
      }

      // Cooldown check
      const cooldownKey = ctx.cooldownKey ?? `${eventType}:${ctx.deviceId ?? 'global'}`;
      const cooldownMs = (rule.cooldown_min ?? 15) * 60 * 1000;
      const now = Date.now();
      const until = cooldownUntil.get(cooldownKey) ?? 0;
      if (now < until) return;
      cooldownUntil.set(cooldownKey, now + cooldownMs);

      // Outbound webhooks fan out on the same (rule-gated, cooldown-respecting)
      // event stream, independent of whether any alert channels are configured.
      void import('./WebhookService').then(({ webhookService }) =>
        webhookService.dispatch(eventType, {
          message,
          device_id: ctx.deviceId ?? null,
          device_name: ctx.deviceName ?? null,
          details: ctx.details ?? null,
        })
      ).catch(() => {});

      // Get enabled channels, then keep those that take this alert's type and site (#589).
      const enabled = (await query<AlertChannel>(
        `SELECT * FROM alert_channels WHERE enabled = true ORDER BY id`
      )).filter((ch) => channelTakesType(ch.event_types, eventType));
      const siteId = enabled.some((ch) => ch.site_ids?.length) ? await this.alertSite(ctx) : null;
      const channels = enabled.filter((ch) => channelTakesAlert(ch.site_ids, siteId));
      if (channels.length === 0) return;

      // Dispatch concurrently, don't let one failure block others
      const notified: string[] = [];
      await Promise.allSettled(
        channels.map(async (ch) => {
          try {
            await this.sendToChannel(ch, eventType, message, ctx);
            notified.push(ch.name);
          } catch (err) {
            console.error(`[AlertService] Channel "${ch.name}" failed:`, (err as Error).message);
          }
        })
      );

      // Log to history — use subquery for device_id so a deleted device doesn't cause a FK violation
      await query(
        `INSERT INTO alert_history (event_type, device_id, device_name, message, channels_notified)
         VALUES ($1, (SELECT id FROM devices WHERE id = $2), $3, $4, $5)`,
        [eventType, ctx.deviceId ?? null, ctx.deviceName ?? null, message, JSON.stringify(notified)]
      );

      if (notified.length > 0) {
        console.log(`[AlertService] ${eventType} → sent to: ${notified.join(', ')}`);
      }
    } catch (err) {
      console.error('[AlertService] Dispatch error:', err);
    }
  }

  /** The site an alert belongs to: its device's, else the one it names, else none. */
  private async alertSite(ctx: AlertContext): Promise<number | null> {
    if (ctx.deviceId != null) {
      const [d] = await query<{ site_id: number | null }>(`SELECT site_id FROM devices WHERE id = $1`, [ctx.deviceId]);
      if (d) return d.site_id;
    }
    return ctx.siteId ?? null;
  }

  async getRule(eventType: string): Promise<AlertRule | null> {
    const rows = await query<AlertRule>(
      `SELECT * FROM alert_rules WHERE event_type = $1`,
      [eventType]
    );
    return rows[0] ?? null;
  }

  async getRules(): Promise<AlertRule[]> {
    return query<AlertRule>(`SELECT * FROM alert_rules ORDER BY event_type`);
  }

  async upsertRule(eventType: string, data: Partial<AlertRule>): Promise<AlertRule> {
    // device_ids left out keeps the rule's list; null or [] clears it.
    const rows = await query<AlertRule>(
      `INSERT INTO alert_rules (event_type, enabled, threshold, cooldown_min, device_ids)
       VALUES ($1, $2, $3, $4, $6)
       ON CONFLICT (event_type) DO UPDATE SET
         enabled      = EXCLUDED.enabled,
         threshold    = EXCLUDED.threshold,
         cooldown_min = EXCLUDED.cooldown_min,
         device_ids   = CASE WHEN $5 THEN EXCLUDED.device_ids ELSE alert_rules.device_ids END,
         updated_at   = NOW()
       RETURNING *`,
      [
        eventType,
        data.enabled ?? false,
        data.threshold ?? null,
        data.cooldown_min ?? 15,
        data.device_ids !== undefined,
        data.device_ids?.length ? data.device_ids : null,
      ]
    );
    return rows[0];
  }

  /** Send a test message to a single channel (ignores cooldown/rules). */
  async testChannel(channelId: number): Promise<void> {
    const rows = await query<AlertChannel>(
      `SELECT * FROM alert_channels WHERE id = $1`,
      [channelId]
    );
    const ch = rows[0];
    if (!ch) throw new Error('Channel not found');
    await this.sendToChannel(
      ch,
      'device_online',
      'This is a test alert from MikroMan.',
      { deviceName: 'Test Device' }
    );
  }

  // ── Sending ─────────────────────────────────────────────────────────────────

  private async sendToChannel(
    ch: AlertChannel,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    // Secrets are stored encrypted and opened only here, to send (S7).
    const config = openConfig(ch.type, ch.config as Record<string, unknown>) as typeof ch.config;
    switch (ch.type) {
      case 'email':    await this.sendEmail(config, eventType, message, ctx); break;
      case 'slack':    await this.sendSlack(config, eventType, message, ctx); break;
      case 'discord':  await this.sendDiscord(config, eventType, message, ctx); break;
      case 'telegram': await this.sendTelegram(config, eventType, message, ctx); break;
      case 'ntfy':     await this.sendNtfy(config, eventType, message, ctx); break;
      case 'gotify':   await this.sendGotify(config, eventType, message, ctx); break;
    }
  }

  private async sendEmail(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const host      = cfg.smtp_host as string;
    const user      = cfg.smtp_user as string | undefined;
    const from      = (cfg.from_address as string) || user || 'alerts@mikrotik-manager';
    const recipients = (cfg.recipients as string[]) || [];

    if (!host || recipients.length === 0) {
      throw new Error('Email channel missing smtp_host or recipients');
    }

    const transport = nodemailer.createTransport(smtpTransportOptions(cfg));

    const label   = EVENT_LABELS[eventType] ?? eventType;
    const subject = `[MikroMan] ${label}`;
    // Device names, messages and log details are untrusted text (GHSA-28hr-v457-cc6g).
    const device  = ctx.deviceName ? `<b>Device:</b> ${escapeHtml(ctx.deviceName)}<br>` : '';
    const details = ctx.details    ? `<br><pre>${escapeHtml(ctx.details)}</pre>` : '';

    const html = `
<div style="font-family:sans-serif;max-width:600px">
  <div style="background:#1e40af;color:#fff;padding:12px 20px;border-radius:8px 8px 0 0">
    <strong>MikroMan Alert</strong>
  </div>
  <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 8px 8px">
    <h2 style="margin:0 0 12px;color:#1f2937">${EVENT_EMOJI[eventType] ?? '🔔'} ${escapeHtml(label)}</h2>
    <p style="color:#374151">${escapeHtml(message)}</p>
    <div style="color:#6b7280;font-size:13px">${device}${details}</div>
    <hr style="margin:16px 0;border:none;border-top:1px solid #e5e7eb">
    <p style="font-size:12px;color:#9ca3af">Sent by MikroMan · ${new Date().toUTCString()}</p>
  </div>
</div>`;

    await transport.sendMail({ from, to: recipients.join(', '), subject, html }).catch((e) => { throw describeSmtpError(e); });
  }

  private async sendSlack(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const webhookUrl = cfg.webhook_url as string;
    if (!webhookUrl) throw new Error('Slack channel missing webhook_url');

    const label  = EVENT_LABELS[eventType] ?? eventType;
    const emoji  = EVENT_EMOJI[eventType]  ?? ':bell:';
    const device = ctx.deviceName ? `\n*Device:* ${ctx.deviceName}` : '';
    const detail = ctx.details    ? `\n\`\`\`${ctx.details}\`\`\`` : '';

    const body = JSON.stringify({
      text: `${emoji} *${label}*`,
      attachments: [{
        color: this.slackColor(eventType),
        text: `${message}${device}${detail}`,
        footer: 'MikroMan',
        ts: Math.floor(Date.now() / 1000),
      }],
    });

    await this.postJson(webhookUrl, body);
  }

  private async sendDiscord(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const webhookUrl = cfg.webhook_url as string;
    if (!webhookUrl) throw new Error('Discord channel missing webhook_url');

    const label  = EVENT_LABELS[eventType] ?? eventType;
    const device = ctx.deviceName ? `\n**Device:** ${ctx.deviceName}` : '';
    const detail = ctx.details    ? `\n\`\`\`${ctx.details}\`\`\`` : '';

    const body = JSON.stringify({
      embeds: [{
        title:       `${EVENT_EMOJI[eventType] ?? '🔔'} ${label}`,
        description: `${message}${device}${detail}`,
        color:       this.discordColor(eventType),
        footer:      { text: 'MikroMan' },
        timestamp:   new Date().toISOString(),
      }],
    });

    await this.postJson(webhookUrl, body);
  }

  private async sendTelegram(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const botToken = cfg.bot_token as string;
    const chatId   = cfg.chat_id   as string;
    if (!botToken || !chatId) throw new Error('Telegram channel missing bot_token or chat_id');

    // Telegram's HTML mode rejects the whole message on a stray < or &, and
    // device names, log lines and details come from devices (J5).
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const label  = EVENT_LABELS[eventType] ?? eventType;
    const device = ctx.deviceName ? `\n📡 <b>Device:</b> ${esc(ctx.deviceName)}` : '';
    const detail = ctx.details    ? `\n<pre>${esc(String(ctx.details))}</pre>` : '';

    const text = `${EVENT_EMOJI[eventType] ?? '🔔'} <b>${esc(label)}</b>\n${esc(message)}${device}${detail}`;

    const url  = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const body = JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' });

    await this.postJson(url, body);
  }

  /**
   * ntfy (https://ntfy.sh, or a self-hosted instance).
   *
   * Published as JSON to the server root rather than `POST /{topic}` with header
   * metadata: the header form requires ASCII, and the titles here carry per-event
   * emoji. The JSON body is UTF-8 and keeps the emoji intact.
   *
   * `server_url` is operator-supplied so self-hosted instances work — which is the
   * common case for infrastructure alerting. That is the same trust model as the
   * existing Slack and Discord webhook URLs: an admin can point any of them at an
   * internal address, and only an admin can configure them.
   */
  private async sendNtfy(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const topic = (cfg.topic as string | undefined)?.trim();
    if (!topic) throw new Error('ntfy channel missing topic');

    const serverUrl = stripTrailingSlashes((cfg.server_url as string | undefined)?.trim() || 'https://ntfy.sh');
    let parsed: URL;
    try {
      parsed = new URL(serverUrl);
    } catch {
      throw new Error(`ntfy channel has an invalid server_url: ${serverUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('ntfy server_url must be http or https');
    }

    const label  = EVENT_LABELS[eventType] ?? eventType;
    const emoji  = EVENT_EMOJI[eventType] ?? '\u{1F514}';

    const lines = [message];
    if (ctx.deviceName) lines.push(`Device: ${ctx.deviceName}`);
    if (ctx.details)    lines.push(ctx.details);

    const body: Record<string, unknown> = {
      topic,
      title:    `${emoji} ${label}`,
      message:  lines.join('\n'),
      priority: this.ntfyPriority(eventType),
      // The event type doubles as a filterable tag, so a phone can be set to only
      // wake for device_offline without the manager needing per-event channels.
      tags:     [eventType],
    };

    // Optional deep link back into the manager, when it knows its own address.
    const clickBase = stripTrailingSlashes((cfg.click_url as string | undefined)?.trim() ?? '');
    if (clickBase) {
      body.click = ctx.deviceId != null ? `${clickBase}/devices/${ctx.deviceId}` : clickBase;
    }

    await this.postJson(serverUrl, JSON.stringify(body), this.ntfyAuthHeaders(cfg));
  }

  /** Gotify (#169). Request shape and priorities live in utils/gotify.ts. */
  private async sendGotify(
    cfg: Record<string, unknown>,
    eventType: string,
    message: string,
    ctx: AlertContext
  ): Promise<void> {
    const label = EVENT_LABELS[eventType] ?? eventType;
    const emoji = EVENT_EMOJI[eventType] ?? '\u{1F514}';
    const lines = [message];
    if (ctx.deviceName) lines.push(`Device: ${ctx.deviceName}`);
    if (ctx.details)    lines.push(ctx.details);
    const req = buildGotifyRequest(cfg, eventType, `${emoji} ${label}`, lines.join('\n'), ctx.deviceId);
    await this.postJson(req.url, req.body, req.headers);
  }

  /**
   * Access token if present, otherwise basic auth. Infrastructure alerts should not
   * require a world-writable topic, so both of ntfy's schemes are supported and the
   * token is preferred — it can be scoped and revoked without changing a password.
   */
  private ntfyAuthHeaders(cfg: Record<string, unknown>): Record<string, string> {
    const token = (cfg.token as string | undefined)?.trim();
    if (token) return { Authorization: `Bearer ${token}` };

    const username = (cfg.username as string | undefined)?.trim();
    const password = (cfg.password as string | undefined) ?? '';
    if (username) {
      const encoded = Buffer.from(`${username}:${password}`).toString('base64');
      return { Authorization: `Basic ${encoded}` };
    }
    return {};
  }

  /**
   * ntfy priority runs 1 (min) to 5 (max); 4 and above bypasses a phone's
   * do-not-disturb. Reserve that for things that mean something is down, so the
   * channel stays worth being woken by.
   */
  private ntfyPriority(eventType: string): number {
    if (['device_offline', 'device_degraded', 'device_identity_changed', 'log_error', 'high_cpu', 'high_memory', 'wan_failover', 'monitor_unreachable'].includes(eventType)) return 4;
    if (['device_online', 'device_health_restored', 'device_discovered', 'wan_recovered', 'monitor_recovered'].includes(eventType)) return 2;
    return 3;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private async postJson(url: string, body: string, extraHeaders: Record<string, string> = {}): Promise<void> {
    const parsed  = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('URL must be http(s)');
    const isHttps = parsed.protocol === 'https:';
    const lib     = isHttps ? https : http;
    // Checked and pinned before connecting: see utils/alertTarget.ts.
    const address = await resolveAlertTarget(parsed.hostname);

    return new Promise((resolve, reject) => {
      const options = {
        host:       address,
        port:       parsed.port || (isHttps ? 443 : 80),
        path:       parsed.pathname + parsed.search,
        method:     'POST',
        // Certificate check and virtual hosting use the real name.
        servername: isHttps ? parsed.hostname.replace(/^\[|\]$/g, '') : undefined,
        timeout:    10_000,
        headers:  {
          'Content-Type':   'application/json',
          'Content-Length': Buffer.byteLength(body),
          Host:             parsed.host,
          ...extraHeaders,
        },
      };

      const req = lib.request(options, (res) => {
        // The body is deliberately not read into the error. It used to be
        // returned (200 characters of it) to whoever pressed Test, which
        // turned a channel pointed at an internal service into a way to read
        // that service's replies.
        res.resume();
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve();
          else reject(new Error(`The server answered HTTP ${res.statusCode}`));
        });
      });

      alwaysSettles(req, reject, 30_000);
      req.on('timeout', () => { reject(new Error('No answer within 10 seconds')); req.destroy(); });
      req.write(body);
      req.end();
    });
  }

  private slackColor(eventType: string): string {
    if (['device_online', 'wan_recovered', 'monitor_recovered'].includes(eventType)) return 'good';
    if (['device_offline', 'log_error', 'high_cpu', 'high_memory', 'monitor_unreachable'].includes(eventType)) return 'danger';
    return 'warning';
  }

  private discordColor(eventType: string): number {
    if (['device_online', 'wan_recovered', 'monitor_recovered'].includes(eventType)) return 0x22c55e; // green
    if (eventType === 'log_warning' || eventType === 'cert_expiry') return 0xf59e0b; // amber
    return 0xef4444; // red
  }
}

// Singleton
export const alertService = new AlertService();
