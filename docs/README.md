# MikroMan documentation

Reference material for people already running the platform. If you are still deciding
whether to try it, the [project README](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/blob/main/README.md) is the better starting point.

| Document | Covers |
|---|---|
| [Finding pages](navigation.md) | Sidebar sections, device shortcuts, site switching, and mobile navigation |
| [Release notes](release-notes.md) | What's new in 1.2, upgrading from 1.1, and every release since 1.0 |
| [Configuration](configuration.md) | Environment variables, secret management and key rotation |
| [Kubernetes](kubernetes.md) | Installing with Helm or the manifests in `k8s/`, using your PostgreSQL, Redis and InfluxDB |
| [Devices](devices.md) | The device list, the tabs on a device, ports and VLANs, and the per-device tools |
| [Clients](clients.md) | Where client data comes from, identification, history, and per-port clients |
| [IPAM](ipam.md) | Subnets, the addresses in use and free in each, and reservations, IPv4 and IPv6 |
| [SNMP devices](gateways.md) | Other makes' gateways, switches, access points and more over SNMP: roles, interfaces, traffic, CPU and memory |
| [UniFi consoles](unifi.md) | A UniFi console's devices, ports, radios, clients, networks, Wi-Fi and firewall, read over its API; restart and PoE power-cycle |
| [Ping monitoring](ping-monitoring.md) | Ping map nodes and clients: online or offline, latency, uptime and alerts |
| [Topology](topology.md) | How links are discovered, spanning-tree resolution, client devices, your own nodes and hand-drawn links |
| [Traffic analytics](traffic.md) | The NetFlow collector, top talkers, protocol breakdown, retention |
| [Firewall logs](firewall-events.md) | Structured RouterOS firewall events and per-rule monitoring |
| [Sessions](sessions.md) | One row per connection from NetFlow: client, server, NAT, bytes each way, how it ended |
| [Client isolation](client-isolation.md) | Keep clients on tagged ports from reaching each other, across devices |
| [Shared address lists](shared-lists.md) | One address list, such as your trusted management addresses, kept in one place and written to several routers |
| [Country and AS lists](geo-lists.md) | Address lists of countries' or networks' ranges on your routers, for firewall rules |
| [Wireless](wireless.md) | Radios and SSIDs, RF health, signal bands, rogue APs, guest WiFi |
| [Site Wi-Fi](site-wifi.md) | One list of SSIDs per site, written as local SSIDs on each access point without CAPsMAN |
| [Antenna aligner](antenna-aligner.md) | Wireless Systems, live signal from both ends of a PTP link and alignment tone |
| [Network services](network-services.md) | DHCP, DNS, NTP, WireGuard, routing, tunnels and PPP, MLAG, Netinstall, logging, discovery and SNMP |
| [Site VLANs](site-vlans.md) | One list of VLAN IDs and names per site, deployed to device bridges with a preview of changes first |
| [WAN failover](wan-failover.md) | A main uplink with an LTE backup: setup, which uplink is in use, and alerts on each switch |
| [Adopting devices](adoption.md) | Adding configured devices, and configuring factory-default ones so they can be managed |
| [Sites](sites.md) | Grouping devices into sites, switching between them, and what each site scopes |
| [Change Guard and Config Health](change-guard.md) | How the safety system works, its settings, and what to expect when it fires |
| [Security page](security.md) | Firewall posture, certificates, and known vulnerabilities (CVEs) in the fleet's RouterOS versions |
| [Alerting](alerting.md) | Alert rules, delivery channels, webhooks, scheduled reports, maintenance windows |
| [Single sign-on (OIDC)](sso-oidc.md) | Identity provider setup, group-to-role mapping, break-glass behaviour |
| [CAPsMAN](capsman.md) | How centrally provisioned access points are modelled, and current limits |
| [User Manager](user-manager.md) | RouterOS's RADIUS server: sessions, users, groups and their attributes, and clearing a stuck session |
| [Cellular (LTE)](cellular.md) | Signal, carriers, tower movement, and the data-cap reset SMS |
| [SSH keys](ssh-keys.md) | Per-device keypairs, rotation, and what installing one costs |
| [Jump hosts](jump-hosts.md) | Reaching devices through an SSH jump router, and what happens when it is down |
| [Remote sites](remote-sites.md) | Routers behind NAT that dial a hub over WireGuard, and which way to reach a remote router |
| [Bulk commands](commands.md) | Running one command across a fleet, in waves |
| [Firmware rollouts](firmware.md) | Waves, the upgrade pipeline, and what upgrading several at once costs |
| [Backups](backups.md) | Finding, reading, comparing and deleting configuration backups |
| [Backing up MikroMan](platform-backup.md) | Backing up the manager itself, schedules, destinations, and restoring |
| [Support files](support-files.md) | Reading RouterOS support files (`supout.rif`) in your browser without uploading them |
| [Device certificates](certificates.md) | The manager's own CA, issuing and renewing device certificates, trusting the CA, and the reverse proxy |
| [Anonymous usage statistics](telemetry.md) | Opt-in anonymous daily report so the developers can see versions in use and install sizes |
| [Polling and scaling](scaling.md) | Poller health, headroom, tuning, and clearing a backlog |
| [API and automation](api.md) | Scoped tokens, authentication, and driving the platform from scripts |
| [AI connections](ai-connections.md) | Read-only fleet review for AI tools, over MCP or OpenAPI, with a token or your identity provider |
| [Architecture](architecture.md) | How the system is put together, for contributors |

## Conventions used here

- **Settings in the UI** are stored in the database and apply without a restart.
- **Environment variables** live in `.env` and require a container restart to change.
- Anything described as *read-only* makes no writes to your devices.

## Which version is this?

These pages describe a specific release, shown in the header. The platform ships
frequently, so if something here does not match what you see, check that the version you
are running matches the version you are reading.
