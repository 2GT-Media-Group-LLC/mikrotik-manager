<h1 align="center">MikroTik Manager</h1>

<p align="center">
  <strong>A self-hosted control plane for your entire MikroTik fleet.</strong><br>
  Monitor, configure, and safely change routers, switches, and access points — from one web interface.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.2.0_beta_26-blue" alt="Version" />
  <img src="https://img.shields.io/badge/license-AGPLv3-blue" alt="License" />
  <img src="https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/built%20with-TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/built%20with-Claude%20AI-blueviolet?logo=anthropic&logoColor=white" alt="Built with Claude" />
</p>

<p align="center">
  <img src=".github/images/Dashboard.png" alt="MikroTik Manager Dashboard" width="100%" />
</p>

> [!NOTE]
> **v1.1.0 is the current stable release.** `main` and the `:latest` images are the stable line
> (1.1.x, fixes only); `dev` and `:beta` carry the betas of 1.2. 1.0 is no longer updated. See
> [what's new in 1.1](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/release-notes/) and
> [release channels](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/configuration/#release-channels).

---

## Contents

- [What it is](#what-it-is)
- [What makes it different](#what-makes-it-different)
- [Screenshots](#screenshots)
- [Get running in five minutes](#get-running-in-five-minutes)
- [Features](#features)
  - [Safety and change protection](#safety-and-change-protection)
  - [Monitoring and operations](#monitoring-and-operations)
  - [Switching, VLANs and wireless](#switching-vlans-and-wireless)
  - [Firewall and network services](#firewall-and-network-services)
  - [Visibility and troubleshooting](#visibility-and-troubleshooting)
  - [Fleet operations](#fleet-operations)
  - [Access control and platform](#access-control-and-platform)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License](#license)

---

## What it is

MikroTik Manager gives a whole fleet of RouterOS devices a single management surface: live monitoring,
client tracking, VLAN and wireless configuration, firewall management, firmware rollouts, backups, and
traffic analytics — without logging into WinBox on each box in turn.

It runs entirely on your own hardware via Docker Compose, talks to devices over the RouterOS API (and
SSH where RouterOS requires it), and stores nothing outside your network.

---

## What makes it different

Plenty of tools can *show* you a MikroTik fleet. The hard part is **changing** one safely.

### RouterOS will happily lock you out of your own device

RouterOS applies every command immediately and independently. There is no transaction, no rollback,
and no cross-object validation — so it will accept a change that severs the very path you are managing
it over. MikroTik's own documented advice for enabling VLAN filtering is, literally, to have a serial
console ready.

That is the problem this project takes seriously. Three layers address it, and they are the reason
this platform exists rather than another dashboard.

### 🛡️ Change Guard — the device rescues itself

Before applying a risky change, the device saves a restore point and arms a scheduler to reapply it.
The change goes in, then reachability is proven **on a brand-new connection**. Confirmed, and the
scheduler is disarmed. Unreachable, and the device restores itself and comes back — unattended, with
nobody driving to the site.

Verified end to end on a CRS running RouterOS 7.23.3 by deliberately deleting a switch's own
management address:

```
T+0      restore point saved, revert scheduler armed, change applied
T+0s     device drops off the network
T+40s    manager gives up after 4 fresh connection attempts and reports back
T+120s   device restores its own backup and reboots
T+3m     device is back, change undone, scheduler and restore point gone
```

It runs entirely over the RouterOS API, so it works on devices with no SSH credentials configured. It
undoes bridge and port changes (VLANs, PVID, moving ports between bridges, VLAN filtering, bonds), port
settings, IP addresses, static routes, management services, firewall filter, NAT and address lists row
by row, and protects anything else with a binary restore point.

### 🔮 Lockout prediction — a warning that names the actual mechanism

Rather than blocklisting operations someone once thought were dangerous, the platform reads live device
state, works out how the manager actually reaches the device, simulates your change against it, and
reports any invariant that flips from satisfied to violated.

The ingress port comes from the bridge forwarding table and the manager's own address from the device's
connection tracking, so the warning is specific enough to act on:

> **This change is predicted to cut management access to 2GT-NW-100G.**
> Management arrives untagged on `sfp28-1` (PVID 1) — the gateway's MAC is learned there — but VLAN 1
> has no bridge VLAN entry listing `bridge1` as an untagged member.

A predicted lockout is refused outright. Overriding a critical verdict means typing the device name,
and the change still runs under Change Guard.

### 🩺 Config Health — finds what RouterOS accepted but never applied

A standing, read-only audit for configurations RouterOS takes without complaint and then quietly
ignores. It encodes MikroTik's documented Layer 2 misconfigurations — an IP address or VLAN interface
on a bridge slave port, a bond slave that is also a bridge port, MTU above L2MTU, a PVID that
`frame-type=admit-only-vlan-tagged` renders inert, management surviving only on a dynamic VLAN entry,
and more.

Every finding explains what it does to your network, how to fix it, how long it has been there, and
links the relevant MikroTik documentation.

### And the rest of the toolbox

|  | |
|---|---|
| **Staged firmware rollouts** | Canary waves, pre-upgrade backup, reboot verification, and halt-on-failure so a bad build never reaches the fleet |
| **Built-in NetFlow collector** | Traffic analytics with per-client attribution and application breakdown — no external collector to run |
| **Firewall zones** | Group a router's interfaces into zones and set what may pass between each pair in a matrix; the manager writes and keeps the RouterOS rules |
| **CAPsMAN aware** | A wizard sets up a controller and its APs; provisioned APs are grouped under their controller and protected from local writes the controller would discard |
| **Rogue AP detection** | A foreign BSSID broadcasting one of your SSIDs is flagged as an evil twin |
| **Anomaly insights** | Client counts and CPU compared against each device's own same-hour 14-day baseline, not a fixed threshold |
| **Multi-site** | Group devices into sites and view each one's clients, events and topology separately, with an all-sites map. One install, many customer networks |
| **Enterprise auth** | OIDC/SSO, TOTP two-factor, role-based access fleet-wide or per site, and scoped API tokens |

---

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src=".github/images/Device%20List.png" alt="Device List" /><br>
      <sub><b>Device list</b></sub>
    </td>
    <td align="center" width="50%">
      <img src=".github/images/Device%20Overview.png" alt="Device Overview" /><br>
      <sub><b>Device overview</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src=".github/images/Device%20Ports.png" alt="Switch Ports" /><br>
      <sub><b>Switch ports &amp; throughput</b></sub>
    </td>
    <td align="center">
      <img src=".github/images/Device%20Hardware.png" alt="Hardware Monitor" /><br>
      <sub><b>Hardware monitor</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src=".github/images/Topology.png" alt="Network Topology" /><br>
      <sub><b>Network topology</b></sub>
    </td>
    <td align="center">
      <img src=".github/images/Device%20Wireless%20Radio.png" alt="Wireless Radio Management" /><br>
      <sub><b>Wireless radios</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src=".github/images/Clients.png" alt="Client List" /><br>
      <sub><b>Client tracking</b></sub>
    </td>
    <td align="center">
      <img src=".github/images/Client%20Details.png" alt="Client Details" /><br>
      <sub><b>Client detail</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src=".github/images/Events.png" alt="Event Log" /><br>
      <sub><b>Event log</b></sub>
    </td>
    <td align="center">
      <img src=".github/images/Backups.png" alt="Backup Management" /><br>
      <sub><b>Backups</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src=".github/images/Login%20Page.png" alt="Login Page" width="70%" /><br>
      <sub><b>Sign-in, with optional SSO and two-factor</b></sub>
    </td>
  </tr>
</table>

---

## Get running in five minutes

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2, and MikroTik devices running
**RouterOS 6.x or 7.x** reachable on their API port (`8728`, or `8729` for API-SSL).

### Option A — pre-built images (recommended)

No source checkout, no build toolchain.

```bash
# 1. Grab the compose file and environment template
curl -O https://raw.githubusercontent.com/2GT-Media-Group-LLC/mikrotik-manager/main/docker-compose.ghcr.yml
curl -O https://raw.githubusercontent.com/2GT-Media-Group-LLC/mikrotik-manager/main/.env.example
mv .env.example .env

# 2. Set your domain in .env (secrets auto-generate if you leave them unset)
#    CORS_ORIGIN=https://manager.example.com

# 3. Start
docker compose -f docker-compose.ghcr.yml up -d
```

Open **https://localhost** (or your server's hostname) and sign in with `admin` / `admin`.
**Change that password immediately** under Settings → Users.

> **Updating:** `docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d`. This follows the stable channel (`:latest`); add `MTM_TAG=beta` to `.env` for betas of the next version. See [release channels](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/configuration/#release-channels).

### Option B — build from source

```bash
git clone https://github.com/2GT-Media-Group-LLC/mikrotik-manager.git
cd mikrotik-manager
cp .env.example .env       # edit CORS_ORIGIN for production
docker compose up -d
```

First run builds the frontend and backend, initialises PostgreSQL and InfluxDB, and generates a
self-signed TLS certificate. Accept the browser warning, or upload a real certificate under
**Settings → TLS Certificate**.

> **Updating:** `git pull && docker compose up -d --build backend nginx`. Migrations run automatically on startup. `main` is the stable channel; `git checkout dev` for betas of the next version. See [release channels](https://2gt-media-group-llc.github.io/mikrotik-manager/latest/configuration/#release-channels).

### If a device won't connect

API access is usually enabled already. If not:

```
/ip service enable api          # port 8728
/ip service enable api-ssl      # port 8729, TLS
```

Devices on the SSL port are reached over TLS automatically — RouterOS's default self-signed
certificates are accepted, so credentials are encrypted in transit with no manual trust step.

---

## Features

### Safety and change protection

The layers described [above](#what-makes-it-different), plus the surrounding machinery.

- **Change Guard** — device-side auto-revert for bridge, port, address, route, service and firewall changes, over the RouterOS API, no SSH required
- **Lockout prediction** — live-state simulation that refuses a change predicted to sever management, with the hop chain that explains why
- **Config Health** — scheduled audit for RouterOS's documented Layer 2 misconfigurations, surfaced on the device's Security tab and in the dashboard
- **Firewall lockout guard** — refuses an unscoped `input`-chain drop/reject that would lock you out, requiring explicit confirmation
- **CAPsMAN write protection** — a provisioned radio is owned by the controller, so local SSID creates, edits and deletes are refused rather than silently discarded
- **Capability probe** — `POST /api/devices/:id/change-guard/probe` reports what safety mechanisms a device actually supports, tested rather than assumed, and leaves nothing behind
- **Guard history** — every protected change recorded per device as `committed`, `reverted`, or `failed`

For the full behaviour — what the API returns when contact is lost, how binary and script
modes differ, and how to choose a timeout — see
[Change Guard and Config Health](docs/change-guard.md).

### Monitoring and operations

- **Live dashboard** — device counts, wireless clients, active alerts, fleet-wide 30-day availability, device-type distribution, firmware notifications, and a historical client graph (1h → 30d)
- **Operations view** — a second dashboard mode built for running the network:
  - **Things to handle** — a server-side insights engine, severity-ordered: offline devices, pending firmware, CPU/memory pressure, missing backups, connectivity flapping, WiFi quality problems, and Config Health findings
  - **Quick actions that actually run** — discovery, back up all online devices, sync config, or open an in-browser SSH terminal, each with inline progress
  - **Capacity &amp; health** — per-device CPU and memory meters sorted by pressure
  - **Security posture rollup** — fleet hardening score and the lowest-scoring devices
  - **Anomaly insights** — each device's last 30 minutes of client count and CPU compared against its **own same-hour-of-day 14-day baseline**, flagging ≥2.5σ deviations plus error-log bursts
- **Device graphs** — a Graphs tab with history for every chart over one range (1 hour to 30 days): interfaces, connections, NAT, firewall drops, per-core CPU, and CPU and memory peaks above the 5-minute average
- **Availability tracking** — per-device uptime %, outage count, and longest outage over 30 days
- **Alerts** — device up/down, CPU/memory thresholds, certificate expiry, firmware available, log errors and warnings, new device discovered, config drift, tunnel down and MLAG degraded, each with cooldowns. A device counts as offline only after a number of missed polls in a row, and when most of a site goes quiet at once there's one alert for the site
- **Delivery channels** — Email, Slack, Discord, Telegram, **Gotify**, and **ntfy** (self-hosted or `ntfy.sh`, with severity mapped onto ntfy priority so outages break through do-not-disturb and recoveries stay quiet)
- **Maintenance windows** — one-time or recurring (cron) windows per device that suppress alerts automatically

### Switching, VLANs and wireless

- **Switch faceplate** — a live front-panel view with copper staggered odd-above-even as the hardware is, SFP cages and QSFP breakout lanes grouped separately, and bridges and bonds alongside. Ports are classified by whether they physically have an SFP cage and by RouterOS's factory name, not by their display name, so renaming a port to something useful does not move it into the wrong group or cost it its label or its position. Every group wraps to the width available — set ports-per-row, or leave it to fit the card
- **Optics inventory** — negotiated link rate, module type, connector and vendor part number per port, read from the device rather than guessed from the port's name. An empty cage is distinguished from a copper port, which nothing derived from naming can do
- **VLAN management** — create, edit and delete VLANs; per-port membership with tagged/untagged control; VLAN interfaces with their addresses from the VLANs tab
- **Bridges** — addresses and MTU, any interface added as a port, **Q-in-Q** and **MVRP**, and spanning tree you can set: bridge port priority, path cost, edge, BPDU guard and more
- **802.1X** — ports that authenticate clients on switches and routers, with RADIUS from User Manager or your own server
- **Per-port connected clients** — selecting a port shows who is *physically* on it. Uplink and trunk ports are auto-detected (via an LLDP/MNDP neighbour, MACs spanning multiple VLANs, or a high MAC count) and show an explainer rather than every MAC reachable through them, with one-click disclosure of the full table
- **Copy VLANs between switches** — a three-step wizard with click-to-cycle port assignment, conflict detection, and a review summary before anything is applied
- **Wireless management** — SSID create/edit/enable/disable/delete, bulk SSID deployment across APs, WPA2/WPA3 security profiles, and support for both the RouterOS 7 `wifi` package and the legacy `wlan` package
- **Wireless Systems** — a device type for outdoor PTP, PtMP and CPE radios, with an **Antenna Aligner** showing live signal from one or both ends of a link and an optional tone
- **RF Health** — channel usage across 2.4/5/6 GHz with co-channel overlap highlighting, AP deployment density plotted against RSSI, TX-retry histograms, and a connectivity funnel (association → authentication → DHCP) derived from device logs
- **Spectral and AP scans** — scheduled or on demand, per radio
- **Rogue &amp; neighbour AP detection** — stored scan results cross-referenced against your own SSIDs and radio MACs; a foreign BSSID broadcasting your SSID is flagged as an evil twin
- **Device fingerprinting** — every client classified into a category (server, computer, phone, TV, camera, printer, console, IoT…) from OUI and hostname, overridable per client and persistent across polls
- **CAPsMAN** — role detection (standalone / CAP / controller / controller-with-local-radios), provisioned interfaces labelled with their controller, and a controller panel grouping every AP with its radios, live channel, provisioned SSID and client counts. CAPs are matched to managed devices by radio MAC — hardware identity, so it cannot confuse two devices on two segments. **Set up CAPsMAN** builds a controller and its access points, on both bands or one, on wifi and legacy CAPsMAN; editing an existing controller's provisioning isn't offered yet, see [CAPsMAN scope](docs/capsman.md#current-limits)
- **Guest WiFi** — a guided wizard that builds a full captive portal in one pass: guest SSID on every radio, VLAN segregation, IP pool, DHCP, hotspot profile, bandwidth-limited user profile and optional NAT. Plus batch vouchers with printable 3-up sheets, a live guests-online table, and an inline walled garden

### Firewall and network services

A Meraki/UniFi-grade firewall experience on the full RouterOS feature set.

- **Firewall zones** — group a router's interfaces into zones and set what may pass between each pair in a matrix, starting from presets (home, office with guests, management network, DMZ); the manager writes and keeps the RouterOS rules, with per-zone drop logging and custom rules by port, address, hostname or protocol
- **Quick rules** — common protections in one step, including brute-force protection that bans an address after repeated failed logins
- **IPv6 firewall** — filter rules, NAT (RouterOS 7) and address lists, edited like IPv4
- **Firewall Logs** — grouped by device, rule, interfaces, protocol and port, read in zones, with the rule that logged each line, the application behind each port, and filters by period, zone and rule
- **Sessions** — one row per connection from NetFlow, with the client, server, NAT, bytes each way and how it ended
- **Security Center** — fleet-wide hardening scores (known RouterOS CVEs included), per-device posture, and a "Common Findings" rollup aggregating identical issues across every device
- **Friendly rule builder** — action chips, address and address-list pickers, well-known port presets, connection-state chips, per-rule logging, and a plain-English preview of every rule
- **Address lists as reusable objects** — define `LAN`, `Trusted`, `Blocklist` once and reference them anywhere
- **Rule reordering** — order is decisive in RouterOS; move rules with one click
- **Hit counters** — per-rule packet and byte counts surface which rules match and flag dead ones
- **NAT wizards** — guided Port Forward, Masquerade and 1:1 NAT flows, plus a Custom mode
- **Security posture audit** — per-device hardening checklist with a score and one-click remediation
- **Bandwidth control** — simple queues per IP, subnet or interface, with a one-click "limit this client"
- **Active connections** — live connection-tracking table with search

Each network service supports multi-device management with conflict detection:

| Service | Capabilities |
|---|---|
| **DHCP** | IPv4 &amp; IPv6 servers, address pools, static leases, live lease table |
| **DNS** | Upstream servers, static records (A/AAAA/CNAME/MX/NS/PTR/TXT/SRV), cache flush, DoH |
| **NTP** | Server (broadcast/manycast), client (unicast/multicast), sync status |
| **WireGuard** | Interface management, peer configuration, public keys, RX/TX stats, client `.conf` and QR code |
| **Tunnels &amp; PPP** | Every IPsec peer, PPPoE server and client, PPP session, and EoIP, GRE and IPIP tunnel, problems first; disconnect sessions and turn PPP users off or on |
| **MLAG** | Each pair's state and role, the peer link, settings that differ between peers, and heartbeat and host-sync storms |
| **Reverse proxy** | Proxy rules on routers, with Let's Encrypt certificates for public hostnames |
| **Netinstall** | Install from a router running RouterOS's netinstall package |
| **Logging** | Syslog actions and routing rules, single-device or push-to-all with per-entry coverage |
| **NetFlow** | One-toggle Traffic Flow export per device, pointed at the built-in collector |
| **Discovery &amp; SNMP** | Fleet-wide LLDP toggle and SNMP v1/v2c/v3, scoped to all devices, routers, or switches |

### Visibility and troubleshooting

- **Network topology** — auto-discovered from LLDP, CDP and MNDP, with LLDP treated as ground truth and lower-priority protocols suppressed for the same neighbour. Bidirectional pairs merge into one edge with both port names. Neighbours are resolved to managed devices by MAC before IP, because a MAC is unique fleet-wide and an address is not. A tiered layout puts the gateway on top, links come from OSPF too for routers reached only over tunnels, and the map exports as PNG or SVG
- **Spanning-tree disambiguation** — LLDP often reports several neighbours on one port and cannot say which is upstream. Where the devices run STP they have already computed the answer, so the root port, STP domain and path cost are used to resolve the real upstream — and to decline where the root belongs to equipment outside the fleet, rather than naming the wrong switch. Config Health also flags bridges with spanning tree switched off and bridges still running classic STP instead of RSTP
- **Manual links** — drag between any two devices to record a connection discovery cannot see; stored persistently and drawn as purple dashed edges
- **Orphan detection** — devices with no known connections are grouped with a prompt to link them
- **Traffic analytics** — a built-in NetFlow v9/IPFIX collector on UDP 2055, per-client attribution, application breakdown (HTTPS, QUIC, DNS, SSH, email, WireGuard…), top talkers over 1h → 30d, automatic deduplication when a flow crosses two managed routers, and NAT-tolerant ingest for routers exporting from behind NAT or a VPN subnet router. Click an application to see its clients and where it goes, with names from AdGuard Home or Pi-hole query logs
- **Configuration history** — snapshots of each device's full `/export`, deduplicated by content hash so only real changes are stored, with side-by-side line diffs, a change summary, and **one-click rollback** through the proven restore path
- **Certificate inventory** — every certificate on every device, with expiry, key type, whether it is an authority, and whether it has been revoked. Revocation is read from the device rather than inferred, because a revoked certificate keeps a perfectly valid expiry date and would otherwise read as healthy. Optional alerting before expiry; see [alerting](docs/alerting.md#certificate-expiry)
- **Audit log** — every authenticated write recorded with user, timestamp, method, path, entity, IP and response status
- **Global search** — devices, clients and events from the top bar
- **Per-device tools**:

| Tool | Description |
|---|---|
| **Ping** | ICMP reachability with RTT and loss |
| **Traceroute** | Hop-by-hop path trace |
| **IP Scan** | ARP sweep of a subnet to find live hosts |
| **Torch** | Who is talking on an interface right now, flow by flow, narrowed by address, port and protocol |
| **Wake-on-LAN** | Magic packet sent from the MikroTik device |
| **Packet Capture** | RouterOS sniffer for 5–60s, downloaded as a `.pcap` for Wireshark (requires SSH) |
| **Bandwidth Test** | Throughput between two devices; the target's test server is enabled and disabled automatically |

### Fleet operations

- **Firmware orchestration** — fleet version overview, live update checks, and MikroTik's official release notes in-app. Staged rollouts run in **waves** (wave 1 = canary) through a verified pipeline per device: pre-upgrade backup → download and confirm the image landed → reboot → prove it restarted and came back healthy on the new version → next. **Halt on failure** stops the rollout if any device fails, and a device that comes back on the *old* version counts as a failure. Devices in a wave upgrade one at a time by default; raise **at once** to run them concurrently when a fleet of five-minute reboots would otherwise take all evening — waves stay sequential either way, so the canary still gates the rest. Rollouts can be scheduled, and cancelling never interrupts an in-flight flash
- **Backups** — on demand or on a daily/weekly/monthly schedule for all online devices. Filter by device, type and date range; read one in place instead of downloading it; and compare any two as a diff — they are `/export` text, not opaque blobs. Devices with SSH off are backed up over the API (RouterOS 7.13 and later). Config snapshots and their restorable `.rsc` are one artifact: delete either and both go, so they never drift apart, and a bulk delete says how many snapshots it will take with it
- **Configuration templates** — reusable sets (DNS, NTP, syslog) pushed to many devices with per-device result reporting, or started from a device's own configuration
- **Bulk commands** — one command across the fleet, in waves, now or on a schedule (once or repeating)
- **Jump hosts** — reach devices through an SSH connection to another router
- **Device adoption** — a factory-default MikroTik is visible the moment it is plugged in but unreachable: RouterOS ships on `192.168.88.1/24` with no DHCP client and no route, so adding it used to mean Winbox and a MAC address. **Adopt Device** borrows a managed neighbour on the same broadcast domain, reaches the new device through it, and gives it an address on your network — static or DHCP, optionally on a tagged management VLAN. The platform decides from the device's own address and identity whether it is new or already in service, and re-checks properly after connecting so a wrong choice cannot rewrite a switch that is already carrying traffic. A chosen address is verified free by both ARP *and* ping, operations are additive so a failure leaves the device as reachable as it was, and the borrowed neighbour is returned untouched on every path. See [the adoption guide](docs/adoption.md)
- **Bulk device add** — "Try All" on discovered devices runs as a server-side job that survives a closed browser tab, with live progress and cancel
- **Device organisation** — colour-coded tags assigned from the device page, renamed or recoloured in Settings, and usable as a selector for bulk commands, rack location, physical address with map support, and per-device notes. Tags are the one grouping that crosses sites and device types, which is what makes them worth having alongside both
- **Dark Site Mode** — every feature that reaches the internet on its own (maps, update checks, changelogs, the MAC vendor database, the docs link) listed with its destination and individually switchable, so an isolated network can be audited against a firewall log. All on by default. See [configuration](docs/configuration.md#dark-site-mode)
- **Sites** — group devices into sites and see each one's devices, clients, events, topology and dashboards on their own. A selector under the logo switches between them, and an all-sites view pins every site on a world map. Single-network installs are collected into one "Default Site" and never meet the concept. Polling stays fleet-wide — sites are a view over the data, not a change to how it is gathered. See [the sites guide](docs/sites.md)

### Access control and platform

- **Roles** — Admin, Operator (read/write), Viewer (read-only), fleet-wide or per site, with site admins for a site of their own
- **Two-factor authentication** — per-user TOTP via QR code, required at login once enabled
- **Single sign-on (OIDC)** — any standards-compliant provider (Entra ID, Okta, Google Workspace, Keycloak, Authentik…), with group-to-role mapping, auto-provisioning, and local login retained as break-glass. Configured entirely in the UI — see [the SSO guide](docs/sso-oidc.md)
- **Scoped API tokens** — `mtm_…` tokens with read or write scope and optional expiry, shown once and stored only as a SHA-256 hash. No token can perform admin actions or manage other tokens
- **AI connections** — read-only fleet review for AI tools over MCP or OpenAPI, with a token or your identity provider
- **Outbound webhooks** — subscribe to any of seventeen events, delivered as HMAC-SHA256-signed JSON POSTs through the same pipeline that respects alert rules, cooldowns and maintenance windows
- **Scheduled email reports** — daily, weekly or monthly HTML fleet summaries to any recipient list
- **Credential presets** — shared device credentials, optionally restricted to admins only
- **Encryption at rest** — device passwords encrypted with AES-256-GCM under a [self-healing key](docs/configuration.md#secret-management-self-healing)
- **TLS** — self-signed certificate generated on first run, replaceable via the Settings UI or issued by Let's Encrypt; nginx terminates TLS and redirects HTTP

---

## Documentation

Deeper reference material lives at **[the documentation site](https://2gt-media-group-llc.github.io/mikrotik-manager/)**, published per release so it matches the version you are running. The same pages are in [`docs/`](docs/README.md) if you would rather read them here.

| Document | Covers |
|---|---|
| [Release notes (1.1)](docs/release-notes.md) | What's new in 1.1, upgrading from 1.0, and every release since 1.0 |
| [Configuration](docs/configuration.md) | Environment variables, secret management and key rotation |
| [Devices](docs/devices.md) | The device list, the tabs on a device, ports and VLANs, and the per-device tools |
| [Clients](docs/clients.md) | Where client data comes from, identification, history, and per-port clients |
| [Topology](docs/topology.md) | How links are discovered, spanning-tree resolution, client devices, your own nodes and hand-drawn links |
| [Traffic analytics](docs/traffic.md) | The NetFlow collector, top talkers, application breakdown, retention |
| [Firewall logs](docs/firewall-events.md) | Structured RouterOS firewall events and per-rule monitoring |
| [Sessions](docs/sessions.md) | One row per connection from NetFlow: client, server, NAT, bytes each way, how it ended |
| [Wireless](docs/wireless.md) | Radios and SSIDs, RF health, signal bands, rogue APs, guest WiFi |
| [Antenna aligner](docs/antenna-aligner.md) | Wireless Systems, live signal from both ends of a PTP link and alignment tone |
| [Network services](docs/network-services.md) | DHCP, DNS, NTP, WireGuard, routing, tunnels and PPP, MLAG, Netinstall, logging, discovery and SNMP |
| [Adopting devices](docs/adoption.md) | Adding configured devices, and configuring factory-default ones so they can be managed |
| [Sites](docs/sites.md) | Grouping devices into sites, switching between them, and what each site scopes |
| [Change Guard and Config Health](docs/change-guard.md) | How the safety system works, its settings, and what to expect when it fires |
| [Security page](docs/security.md) | Firewall posture, certificates, and known vulnerabilities (CVEs) in the fleet's RouterOS versions |
| [Alerting](docs/alerting.md) | Alert rules, delivery channels, webhooks, scheduled reports, maintenance windows |
| [Single sign-on (OIDC)](docs/sso-oidc.md) | Identity provider setup, group-to-role mapping, break-glass behaviour |
| [CAPsMAN](docs/capsman.md) | How centrally provisioned access points are modelled, and current limits |
| [User Manager](docs/user-manager.md) | RouterOS's RADIUS server: sessions, users, groups and their attributes, and clearing a stuck session |
| [Cellular (LTE)](docs/cellular.md) | Signal, carriers, tower movement, and the data-cap reset SMS |
| [SSH keys](docs/ssh-keys.md) | Per-device keypairs, rotation, and what installing one costs |
| [Jump hosts](docs/jump-hosts.md) | Reaching devices through an SSH jump router, and what happens when it is down |
| [Bulk commands](docs/commands.md) | Running one command across a fleet, in waves |
| [Firmware rollouts](docs/firmware.md) | Waves, the upgrade pipeline, and what upgrading several at once costs |
| [Backups](docs/backups.md) | Finding, reading, comparing and deleting configuration backups |
| [Backing up MikroTik Manager](docs/platform-backup.md) | Backing up the manager itself, schedules, destinations, and restoring |
| [Device certificates](docs/certificates.md) | The manager's own CA, issuing and renewing device certificates, trusting the CA, and the reverse proxy |
| [Polling and scaling](docs/scaling.md) | Poller health, headroom, tuning, and clearing a backlog |
| [API and automation](docs/api.md) | Scoped tokens, authentication, and driving the platform from scripts |
| [AI connections](docs/ai-connections.md) | Read-only fleet review for AI tools, over MCP or OpenAPI, with a token or your identity provider |
| [Architecture](docs/architecture.md) | How the system is put together, for contributors |

### Tech stack

| Layer | Technology |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS |
| **State / data** | TanStack Query v5, React Router v7, Zustand |
| **Charts / topology / maps** | Recharts, @xyflow/react, Leaflet |
| **Backend** | Node.js, Express 5, TypeScript |
| **Data stores** | PostgreSQL 15, InfluxDB 2.7, Redis 7 + BullMQ |
| **Real-time** | Socket.IO |
| **Device comms** | RouterOS API (8728 / 8729), SSH2 |
| **Proxy / container** | nginx, Docker Compose |

---

## Contributing

Contributions are welcome. Please open an issue before submitting a pull request so we can discuss the
approach — several recent features started as exactly that conversation.

1. Fork the repository
2. Create a branch from `dev` (new features) or `main` (a fix for the stable release): `git checkout -b feature/your-feature`
3. Commit your changes
4. Push and open a pull request against the same branch

[CONTRIBUTING.md](CONTRIBUTING.md) has the details: branches, tests, and what a pull request needs.

---

## License

Licensed under the **GNU Affero General Public License v3.0** — see [LICENSE](LICENSE) for the full text.

- You are free to use, modify and distribute this software.
- If you run a modified version as a network service, you **must** make your modified source available
  to users of that service under the same license.
- Distributed copies and derivatives must also carry AGPLv3.

This license keeps improvements — including those deployed as a service — open and available.

---

## AI assistance

This project was designed and built with the help of [Claude](https://claude.ai) by Anthropic. AI
assistance was used throughout: architecture, backend services, frontend components, the CI/CD pipeline,
security configuration and unit tests.

We believe in being transparent about how software is made. The code is reviewed and tested with AI
assistance and maintained by the project authors.

---

## Disclaimer

Not affiliated with or endorsed by MikroTik. MikroTik and RouterOS are trademarks of SIA MikroTīkls.
Use at your own risk, and always test configuration changes outside production first.
