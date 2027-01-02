# Alerting

[← Documentation index](README.md)

Alert rules, channels, outbound webhooks and scheduled reports are under **Settings → Alerting**
and **Settings → Automation**. Changing them needs a fleet admin; fleet operators see them
read-only (before 1.1, operators could change them too).

## Alert rules

Each rule can be enabled independently, with its own threshold where applicable and a
cooldown that prevents a flapping device from flooding your channels.

| Event | Notes |
|---|---|
| `device_offline` / `device_online` | Raised by the poller; recovery closes the outage record |
| `high_cpu` / `high_memory` | Configurable threshold |
| `cert_expiry` | Certificate approaching expiry |
| `firmware_update_available` | A newer RouterOS release exists for the device |
| `cve_active` | A RouterOS version the fleet runs is affected by a CVE that's known to be exploited, or rated critical or high (from the [vulnerability list](security.md)). Off by default. Checked after the daily list refresh and as soon as the rule is turned on; each CVE and version is announced once. Uncertain matches don't alert |
| `log_error` / `log_warning` | An error or warning line newly read from the device's own log, from the last 15 minutes (one alert per poll for each; an older backlog read from a newly added device doesn't alert). Clock adjustments (`ntp change time`, `cloud change time`) are stored as info, not errors, and hidden on the Events page unless **Clock changes** is ticked |
| `device_discovered` | An unmanaged neighbour appeared via LLDP/CDP/MNDP. Each neighbour is reported once per site, known by its MAC (else its address); neighbours already heard when you update to 1.1.1 aren't reported |
| `client_new` | A client turned up in its site for the first time (off by default). It can be limited to chosen devices; see [New clients](#new-clients) |
| `config_drift` | The device's configuration changed (off by default). The alert carries what changed, as a diff with three lines around each change (#406), cut at 60 lines or about 3,500 characters so it fits every channel; the rest is in [Config History](backups.md#reading-and-comparing). Snapshots never hold passwords or keys, so neither does the diff |
| `device_degraded` / `device_health_restored` | A power supply, fan or temperature problem appeared or cleared. See [Hardware health](devices.md#hardware-health) |
| `device_identity_changed` | A device's API-SSL certificate, SSH host key or serial number changed, so the manager stopped connecting to it (on by default). See [Certificate, host key and serial number pinning](security.md#certificate-host-key-and-serial-number-pinning) |
| `wireguard_stale` | A WireGuard peer's last handshake is older than the threshold, in minutes (default 15; off by default). WireGuard re-handshakes about every two minutes while traffic flows, so a much older handshake means the tunnel is down. Peers that have never connected, disabled peers and peers on a disabled interface are left out. Handshakes are read with the slow poll and checked every 5 minutes, so a tunnel that goes down is noticed at the next slow poll at the latest; the cooldown applies to each peer separately. Before 1.1.6 and 1.2.0-beta.6 the time since that poll counted too, so with a threshold shorter than the slow poll a working tunnel was reported stale (Discussion #507) |
| `routing_peer_down` | A BGP session, OSPF neighbour or IS-IS adjacency that has been up is down for longer than the threshold, in minutes (default 2; off by default) (#279). BGP connections that are disabled, and peers that have never come up, are left out. Peers are read with the slow poll and checked every minute; the cooldown applies to each peer separately |
| `tunnel_down` | An IPsec peer, EoIP, GRE or IPIP tunnel, or PPPoE client that has been up is down for longer than the threshold, in minutes (default 5; off by default) (#310). Ones that have never come up, disabled ones, passive IPsec peers and PPPoE servers waiting for someone, and PPP sessions (which end rather than go down) are left out. Tunnels are read with the slow poll and checked every minute; the cooldown applies to each tunnel separately. See [Tunnels and PPP](network-services.md#tunnels-and-ppp) |
| `wan_failover` / `wan_recovered` | A router with [WAN failover](wan-failover.md) moved to its backup uplink, or back to its main one (#654). On by default, with no cooldown, so every switch is reported; it says nothing on routers without failover. Read with the fast poll |
| `monitor_unreachable` / `monitor_recovered` | A map node or client with [ping monitoring](ping-monitoring.md) turned on stopped answering ping, or answers again (#708). On by default; nothing happens until something is monitored. Not sent for something behind a device that's down |
| `mlag_degraded` | A critical MLAG problem (#376): a peer not connected, both peers primary, the peer link down, an `mlag-id` cabled to two devices, or more than 30 heartbeat timeouts in an hour (on by default; nothing happens without MLAG). Checked every minute; the cooldown applies to each pair and problem separately. See [MLAG](network-services.md#mlag) |
| `interface_errors` | Bad frames on a port: FCS, alignment, overflow and other receive errors, per minute, averaged over 5 minutes (default 10; off by default). Usually a failing optic or cable while the link stays up. See [Interface errors and flapping](#interface-errors-and-flapping); the cooldown applies to each port separately |
| `interface_flapping` | A port's link went down at least the threshold number of times in the last hour (default 3; off by default). The cooldown applies to each port separately |
| `optic_degraded` | An optic's receive or transmit light is at least the threshold in dB away from the port's usual level, either way (default 3 dB; off by default), its receive light crosses an optional fixed limit, or the module is at 70 °C or more. See [Optic light levels](#optic-light-levels); the cooldown applies to each port separately |
| `link_speed_drop` | A port linked below its usual speed, such as a 1G uplink at 100 Mbps, or is running at half duplex (off by default). A port's usual speed is the fastest it has linked at; a port that stays slower for 30 days takes the slower speed as its usual one, so a port moved to a slower device stops alerting by itself. Usually a damaged cable, a bad connector or a PoE injector, while the link stays up. Read with the slow poll and checked every 5 minutes; the cooldown (6 hours by default) applies to each port separately |
| `scheduled_command_failed` | A [scheduled bulk command](commands.md#schedules) failed on a device, halted, or didn't run: missed while the manager was down, its account removed, or no device in a maintenance window (#359). On by default; each schedule can turn its own off |
| `timed_change_failed` | A [timed port change](devices.md#timed-changes) didn't change back: the switch was off at the time, the port isn't back as it was, or the scheduler entry was removed from the switch early (#580). On by default |
| `disk_space_low` | The disk MikroMan is on is at least the threshold full, in percent (default 90; on by default). Checked every 5 minutes. A second alert says when sessions and traffic destinations stop being recorded because it's nearly full. See [When the disk fills up](configuration.md#when-the-disk-fills-up) |

### When a device counts as offline

A device is marked offline only after **2 fast polls in a row** have failed (**Settings →
Alerting → Missed polls before offline**, 1 to 10; 1 is the old behaviour). One failed poll is
often the manager or the path, not the device: a poll that ran over its time limit, a lost
packet, a few seconds' stall. Until then the device stays online, its clients and links stay as
they were, and nothing alerts; the poller log notes the missed poll. A device that is already
offline, or was never online, has no grace.

When most of a site (three quarters, at sites with 3 devices or more) stops answering within
two minutes, **Device offline** sends one alert naming the site and how many devices went quiet,
instead of one per device. That is usually the path from the manager to the site, the site's
uplink, or the manager itself. When they come back, **Device online** sends one alert for the
site too. Devices that were already down before then, disabled devices and devices that have
never answered are left out of the count.

A device that is down on purpose doesn't alert when it goes offline, and isn't counted towards a
site going quiet:

- **A reboot the manager sent:** the Reboot button, **Install update**, a RouterBOOT upgrade, a
  [firmware rollout](firmware.md), or a [bulk or scheduled command](commands.md) that runs
  `/system reboot` or `/system package update install`. It has 10 minutes to come back (15 for
  **Install update**, which downloads first).
- **A firmware rollout** that is upgrading, rebooting or checking the device.
- **A [maintenance window](#maintenance-windows)** that covers the device.
- **The device it is behind being rebooted or upgraded by the manager** (#674): see
  [Planned downtime](#planned-downtime).

If it is still offline once that has passed, **Device offline** alerts then, saying it didn't come
back. A device that comes back in time sends no **Device online** either, since nothing said it
had gone.

Devices marked as [expected to go offline](devices.md#devices-that-go-offline-on-purpose)
only send an offline alert once they have been gone longer than their limit.

#### Devices behind one that's down

When a site's core router, a switch, or the far end of a tunnel goes down, every device
behind it stops answering too. Those don't alert one by one: **Device offline** alerts for the
device that went down and says how many devices are behind it.

MikroMan knows what's behind what from the [topology](topology.md): each device's
way up, the managed device it reaches the manager through. A device the topology shows nothing
managed above, reached through a [jump host](jump-hosts.md#adding-one) with a **Managed router**
(its own jump host, or its site's default), goes up to that router. It remembers the last way up
seen while the device was online, since a device's links are cleared when it goes offline.

When a device goes offline:

- **Something above it is offline, or missing polls:** no alert of its own. It comes back
  quietly with the device above it.
- **Everything above it looks fine:** the device just above it is polled at once, and the next
  missed poll decides. So a device that is down on its own still alerts, one poll later.
- **Still down after the device above it came back:** it alerts then.

Two devices that each see the other as their way up (two core switches below a firewall the
manager doesn't manage, say) are peers, not parents: neither keeps the other quiet.

### Right after the manager starts

For the first 3 minutes after MikroMan starts, missed polls aren't counted. Tunnels and
routes on the manager's host often come up a little after it does, and every device behind them
used to go offline and come back, with an alert for each. A device that is still down after
that goes offline as usual. Each device keeps its last status across a restart until a poll
says otherwise.

### The manager's own sessions

Each poll signs in to the device, and backups, bulk commands and the terminal open SSH
sessions. RouterOS logs every one, so the manager would otherwise store and alert on its
own logins. These lines are left out of Events and log alerts:

- `user <account> logged in/out from <manager address> via api`, for the device's API
  account;
- `user <account> logged in/out from <manager address> via ssh`, for the manager's SSH
  account;
- `publickey accepted for user: <account>, fingerprint: ...` when the fingerprint is the
  key the manager deployed to that device, which nobody else holds.

The manager's address is learned from the device's list of active sessions. Until it's
known, the login lines are kept. Anyone else's login, including with the same account from
another address, is always kept.

## New clients

**New client** reports a client the first time it turns up in its site (from
[@hawkinslabdev](https://github.com/hawkinslabdev), #549). The alert names the client and gives
its MAC address, and its IP address and port where known. The name is your custom name, else
the hostname any device in the site learned for it, else the vendor.

Under the rules table, **New client: which devices report it** limits the alert to chosen
devices; with none chosen, every device reports. A router sees every client that gets an
address from it, so a site's router is usually the one to choose. An access point only sees its
own clients.

Each client is reported once. The manager keeps every MAC each site has had and when it first
turned up. A chosen device that sees a MAC first seen in the last hour reports it, and it's
never reported again, even after a restart. So a phone that joins an access point you didn't
choose is still reported by the router a poll later.

Some things are never reported:

- A client the site had before you turned the alert on.
- A client back after a long absence.
- Everything a device sees at its first poll, so adding a device or a site doesn't report
  every client on it.
- Network gear, the same as the Clients list hides.

When more than ten new clients turn up on a device at once, they go out as one alert.

Phones and laptops often use a random, private MAC address for each network, and some change it
from time to time. Each new address counts as a new client.

## Interface errors and flapping

A failing optic, a dirty or damaged patch cable, or a problem at the far end often keeps
the link up while it corrupts frames, so link state alone misses it (#249). Every fast
poll (30 seconds) reads each Ethernet port's error counters and link-down count, and keeps
only the intervals in which they grew, for a week.

- **Counted as bad frames:** FCS errors, alignment errors, and other physical-layer errors
  (fragments, jabber, code, carrier, runts, late collisions). Oversized frames aren't
  counted; they point to an MTU mismatch, not a bad link. Not every model reports every
  counter.
- **Overflow, apart:** receive overflow (`rx-overflow`) is frames dropped because the port's
  receive buffer was full. That's congestion, typically a faster link feeding a slower one
  at busy times, not a bad link, so it doesn't count towards the `interface_errors` rate
  and has its own alert, **Port congestion** (`interface_overflow`, off by default, alert at
  100 dropped frames a minute averaged over 5 minutes). Its message points at the traffic,
  flow control or QoS rather than the optic and cable. Before 1.2.0-beta.12 overflow counted as
  bad frames (Discussion #85).
- **Rates, not totals:** errors from before the manager started watching, or from a
  problem that has stopped, don't count. A counter that goes backwards (a reboot or a
  reset) only sets a new starting point.
- **On the Ports tab**, a port with errors in the last 15 minutes gets a yellow outline and
  a **!**. It turns red when it reaches the `interface_errors` rate or the
  `interface_flapping` count; overflow alone stays yellow. Hovering gives the counts, and the
  port's info card shows the last hour broken down by kind, with the overflow rate apart.
- **Monitor → Dashboard → Operations** lists the affected ports per device.

The markers use the alert rules' thresholds even when the alerts themselves are off, so
setting a threshold also sets where red begins.

RouterOS shows a port's FEC mode but keeps no count of corrected or uncorrected FEC
errors, so FEC error rates can't be watched. Errors that FEC can't correct still show up as
FCS errors.

## Optic light levels

Light that slowly fades is often the first sign of a failing optic, a dirty connector or a
damaged fibre, before any frames go bad. The slow poll (every 5 minutes) already reads
each SFP and QSFP port, and now keeps the optic's receive and transmit power, temperature,
bias current and supply voltage for two weeks. Copper DAC cables and modules without
diagnostics report none of these and are skipped.

What counts as low depends on the optic and the length of the link, so each port is
compared with **its own usual level**: the median of the past week, leaving out the last
hour so a fresh drop doesn't hide itself. A port needs about three hours of readings
before it's judged.

- **Red** when the light is at least the `optic_degraded` threshold away from usual, in
  either direction (3 dB by default), or the module is at 70 °C or more, the limit for
  commercial-grade optics. Light that drops usually means a dirty connector, a damaged
  fibre or an ageing laser; light that rises can mean a failing sensor in the optic,
  reflection off a damaged end face, or its power control misbehaving (#249).
- **Yellow** at half the threshold, or from 60 °C, which usually means poor airflow or a
  failed fan.
- **Optional fixed limits:** under Settings → Alerting, **Optic receive limits** sets a low
  and a high receive level (dBm). Crossing either turns the port red and alerts. They're off
  until set, because the right values depend on the optics: around -8 and +2 dBm suits 100G
  optics, but a 10G LR link runs fine near -12 dBm.
- On a multi-lane module (QSFP), the weakest lane counts, and the port card lists every
  lane.
- No light at all means the link is down, which the link-down and
  [flapping](#interface-errors-and-flapping) checks already report.

The port's info card on the Ports tab shows the light now, its usual level, how far below
it is, and a chart of the past week. Ports past the threshold are also listed on the
dashboard.

## Certificate expiry

Certificates on each device are read on the slow poll and checked hourly. The
`cert_expiry` rule decides the rest: its **threshold** is the warning window in days
(14 by default) and its **cooldown** how often you are told about the same certificate
(daily by default).

It is **off by default** — turn it on in **Settings → Alerting**.

Every certificate is tracked separately, so a device with an expiring CA and an expiring
client certificate raises two alerts rather than one. A certificate authority is named as
such, because its expiry invalidates everything it signed rather than one connection.

Three states raise an alert:

| State | Meaning |
|---|---|
| expired | Already past its date; anything relying on it is failing now |
| expiring | Inside the warning window |
| not yet valid | Validity starts in the future — usually a wrong device clock |

A fourth state is shown but deliberately **does not** alert:

| State | Meaning |
|---|---|
| revoked | Withdrawn by its issuer, whatever its dates say |

Revocation cannot be worked out from dates — a revoked certificate keeps a perfectly good
expiry — so it is read from the device and shown with the date it was withdrawn in place of a
countdown that would be true and useless. It does not alert because revoking is something you
did on purpose, and some revoked certificates cannot be deleted at all while a CA still
references them through a CRL. Alerting would mean a daily reminder of a decision you have
already made and cannot undo.

Every collected certificate is listed on the **device page** under System & Config, and
across the fleet on the **Security** page — with its expiry date, days remaining, key type,
and whether it is a certificate authority. Expiring and expired ones also appear under
**Monitor → Dashboard → Operations**.

Where a device has expired certificates, a **Hide expired** toggle appears above the list,
remembered separately for the device page and the fleet view. It exists for certificates that
cannot be removed — RouterOS refuses to delete one while a CA still references it — which
would otherwise sit permanently red with nothing to be done about them. Expired certificates
are shown by default and the hidden count stays visible, because they are the main thing this
feature exists to surface.

CAPsMAN's own certificates work the other way round. The ones it generates for itself and its
CAPs (named `CAPsMAN-CA-<mac>`, `CAPsMAN-<mac>` and `CAP-<mac>`, with a `WiFi-` prefix on the
newer wifi package) are valid until 2038 and
need no attention, so they're hidden by default; **Show CAPsMAN certificates (N)** lists them.
One that is no longer valid is always shown.

The state shown on those pages is decided by the server using the same function and the same
threshold that produce the alert, so a page cannot disagree with an email sent about the same
certificate.

!!! note "Alert history records deliveries, not events"
    `alert_history` is written when a channel accepts an alert. With no channels
    configured, an alert can fire, be logged to the server log, and leave no row. The
    server log line begins `[Certs]`.

## Delivery channels

Email, Slack, Discord, Telegram, **ntfy** and **Gotify**. Channels are configured under
**Settings → Alerting → Alert Channels**; secrets are masked on read and preserved when you save
a channel without retyping them. They are stored encrypted with the same key as device
passwords (SMTP password, bot and app tokens, Slack and Discord webhook URLs), and decrypted
only to send. Channels saved before 0.24.50 are encrypted at the next start.

### Channels per site

A channel gets every alert unless you limit it under **Sites** on the channel: choose **Only
these sites** and tick them (Discussion #589). Each branch's team can then have its own
channel, for example its own Telegram chat on the same bot, and hear only about its sites.
A limited channel gets:

- alerts from devices in its sites
- a site going quiet and coming back, and unmanaged neighbours discovered there
- a changed host key on a jump host that belongs to one of its sites

Alerts about the manager as a whole go only to channels set to **Every alert**: platform
backups, scheduled commands, the CVE summary, and jump hosts shared by every site. Keep at
least one such channel so they reach someone.

**Sites** shows only when there is more than one site. Deleting a site takes it off every
channel. A channel that was limited to that site alone is turned off, so it doesn't start
receiving every alert. Turn it back on after choosing its new sites.

### Channels per alert type

A channel also gets every alert type unless you limit it under **Alert types**: choose **Only
these** and tick the ones it should get (Discussion #589). With **Sites**, one bot can serve your
team's channel with everything and a short channel per customer, for example only **Device goes
offline**, **Device comes back online** and **Tunnel down** for their site. An alert still has to
be turned on under **Alert rules** to reach any channel.

### Email

Email checks the mail server's certificate, and when the channel signs in on port 587 it
requires STARTTLS, so the SMTP login is never sent unencrypted. Scheduled reports use the
same settings. For a server you run with a self-signed certificate, untick **Check the
server's certificate** on the channel; anyone between the manager and that server could then
read the login. Before 1.0.1 alert email never checked the certificate.

### ntfy

Works with the public `ntfy.sh` or your own instance.

| Field | Notes |
|---|---|
| **Server URL** | Blank for `https://ntfy.sh`, or your own instance |
| **Topic** | Required |
| **Access token** | `tk_…`; preferred, since it can be scoped and revoked |
| **Username / password** | Basic-auth alternative |
| **Manager URL** | Optional — makes each notification tappable, opening the device it refers to |

Authentication is optional, but an unprotected topic means anyone who guesses the name
can publish to it, so use one of the two.

**Priority mapping.** Severity maps onto ntfy's 1–5 scale so the channel stays worth
being woken by:

| Events | Priority |
|---|---|
| Device offline or degraded, certificate or host key changed, log errors, CPU/memory pressure, switched to a backup uplink | **4** — breaks through do-not-disturb |
| Certificate expiry, config drift, firmware available | 3 — default |
| Device recovery, back on the main uplink, new device discovered | 2 — low |

Each notification carries its event type as a **tag**, so a client can be filtered to
wake only for the events you care about rather than needing a channel per event.

### Gotify

For a self-hosted [Gotify](https://gotify.net) server.

| Field | Notes |
|---|---|
| **Server URL** | Required, e.g. `https://gotify.example.com` (a sub-path works too) |
| **App token** | In Gotify, create an application under **Apps** and copy its token |
| **Manager URL** | Optional. Makes each notification open the device it refers to |

The token is sent in the `X-Gotify-Key` header, not the URL, so it doesn't end up in proxy logs.

**Priority mapping.** Gotify's Android app treats 8 and above as high importance:

| Events | Priority |
|---|---|
| Device offline or degraded, certificate or host key changed, log errors, CPU/memory pressure, switched to a backup uplink | **8** |
| Certificate expiry, config drift, firmware available | 5 |
| Recovery, back on the main uplink, new device discovered | 2 |

## Outbound webhooks

Subscribe any URL to any of these events: device up/down, log errors and warnings, high CPU,
high memory, certificate expiry, device discovered, firmware update available, config drift,
firmware rollout completed/failed, hardware degraded/healthy again, a changed device
certificate or host key, a serious CVE affecting the fleet, a stale WireGuard peer, a
router switching to its backup uplink or back (`wan_failover`, `wan_recovered`), and a
[monitored](ping-monitoring.md) node or client that stops answering ping or answers again
(`monitor_unreachable`, `monitor_recovered`).

Deliveries are JSON `POST`s, **HMAC-SHA256 signed** in `X-MTM-Signature` when a secret is
set. The secret is stored encrypted. Last-delivery status is tracked per webhook and there is a Send-test button.

Webhooks fire through the same pipeline as other alerts, so they respect alert rules,
cooldowns and maintenance windows rather than bypassing them.

## Scheduled email reports

Daily, weekly or monthly (sent on the 1st) HTML fleet summaries to any recipient list, using the same SMTP
settings as email alerts. Each report covers devices online, outages and total downtime,
error and warning counts, updates pending, backups taken, and top clients by traffic.
Send-now is available for an immediate copy.

## Maintenance windows

Schedule planned downtime so alerts are held back automatically, rather than being muted
globally and forgotten, and so the downtime doesn't count against
[availability](#planned-downtime). Managed under **Settings → Maintenance**.

- **What it covers:** chosen devices, a site (every device in it, also ones added later), or
  every device.
- **When:** once, from a start to an end, or every week on the days you tick, at a start time
  in the manager's time zone (**Settings → General**), for as long as you set (at most a week).
  A weekly window applies from the date you give, or from now.
- **Name and note:** the note is for whoever reads the window later, such as what the work
  is or a ticket number.
- Windows can be edited, disabled early and deleted. Deleting one doesn't change outages it
  already marked as planned.
- A device that went offline during a window and is still offline when it ends alerts then.
- Operators can add and change windows for the devices and sites they operate; a window for
  every device needs an account that isn't limited to particular sites.

The form won't save a window that ends before it starts, lasts no time, or covers no device.
Through the API a window can repeat on any cron expression (`recurring_cron`, five fields);
the form shows such a window as it is and keeps its schedule when you edit it.

### Quick maintenance

For work that starts now, open **Dashboard → Operations** or the **Topology** page for the site
you're maintaining. Choose **Pause alerts**, then pick **30 minutes**, **1 hour**, **2 hours**, or
**Until I turn it off** for the scope shown in the control (D589).

While alerts are paused, the banner under the top bar shows the scope, when the pause ends, and
who started it. Use **Turn off** in the banner to resume alerts, or choose **Manage alert pause**
on the Operations dashboard or the Topology page to change the duration.

- It covers every device in the site, also ones added while it's on. With **All sites** in view
  it covers every device; that's for accounts not limited to particular sites.
- It needs operator access to the site; everyone sees the banner.
- It's a maintenance window underneath, listed under **Settings → Maintenance** marked
  **Quick**, so it holds back everything a window does, offline alerts included. Turning it on
  and off is in the audit log, and quick windows over for a week are cleared away.

Before 0.24.37, windows made in the UI suppressed nothing: the form saved an empty device
list, which matched no device, and repeating windows only ever worked once.

### Planned downtime

An outage is planned when, at the moment the device goes offline (#674):

- a maintenance window, or a quick maintenance, covers it;
- the manager sent it a reboot (see the list [above](#when-a-device-counts-as-offline)), or a
  firmware rollout is upgrading, rebooting or checking it;
- the manager is rebooting or upgrading the device it reaches the manager through (its way up
  on the [topology](topology.md)), so a switch upgrade doesn't count against the switches and
  access points behind it. When a device's way up isn't known, a reboot or upgrade of any
  other device in the same site counts instead.

Planned downtime isn't alerted, and doesn't count against availability: not in the dashboard's
*Availability 30d*, the device page's 30-day figure, the outage count on the device page, the
dashboard's *had N outages this week*, or the scheduled reports. While a device is offline
on purpose, the dashboard lists it as information ("… is in a maintenance window") rather
than as unreachable.

A planned period has an end: the end of the window, 10 minutes after the reboot was sent, or
10 minutes after the rollout was last seen working on the device. Only the part of the outage
before that end is planned. A device that is still down afterwards counts against availability
from then on, so a device an upgrade broke doesn't hide behind it. A device that answers again
within 2 minutes of the end counts as planned throughout, since the manager only notices at the
next poll.

On the device page, the **Outage history** under *30-Day Availability* marks each planned
outage and says why, or how much of it counted, and *Planned, not counted* shows the planned
time. While a window covers the device it shows **In Maintenance** next to its status.

Outages recorded before planned downtime was added aren't marked as planned, and an outage that started before a window
opened stays counted. Only maintenance windows and reboots or upgrades the manager runs count:
a reboot scheduled on the device itself (`/system scheduler`) needs a window to match.
