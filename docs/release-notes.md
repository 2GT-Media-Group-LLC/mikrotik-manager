# MikroMan 1.3 (beta)

1.3 is in beta on the `dev` branch and the `:beta` images
([release channels](configuration.md#release-channels)). For stable, stay on 1.2 below.

!!! warning "Make a backup before you update from 1.2"

    Going back to 1.2 means restoring a backup into an empty database
    ([Going back after an update](platform-backup.md#going-back-after-an-update)). Don't start 1.2 on a
    database 1.3 has used: it would delete recent sessions. Under **Settings → Server Backup**, make a
    **Configuration + database** backup and download it first.

## 1.3.0-beta.1

**Monitoring**

- **Ping monitoring.** MikroMan can ping things it doesn't manage: your own nodes on the topology map,
  and clients such as printers, servers and cameras. Tick **Monitor with ping** on the node or the
  client's page. You get online, offline or unknown, the latency, and uptime over a day, a week and a
  month, on the map, the client's page and the dashboard. It's off until you turn it on
  ([Ping monitoring](ping-monitoring.md), #708).
- **Alerts when something you monitor stops answering, and when it's back.** They follow your alert
  rules, channels and maintenance windows. When the switch in front of it is down, only the switch is
  alerted. Offline here means "doesn't answer ping", which Windows and many firewalls drop by default.
- **MikroMan Health.** **Settings → MikroMan Health** shows the CPU, memory, swap and disk of the server
  MikroMan runs on over the last hour, and what MikroMan's own backend uses
  ([MikroMan Health](configuration.md#mikroman-health), #771).

**Sessions and disk space**

- **Keeping fewer days of sessions gives disk space back.** The session log is now kept in one table per
  day, and old days are dropped whole. An existing log is changed over in the background after the
  update, without copying it. The old table goes once everything in it is past your retention, and until
  then the log can take up to twice the space. If there isn't room, it stays as it was until you press
  **Clear** once under **Settings → Data Retention → Storage**
  ([Updating from 1.2](sessions.md#updating-from-12), #771).
- **Fast pages.** A search runs once, and its next pages open at once, however long the search took. The
  list stays still until you press **Refresh** or **Search** (#751).
- **Export CSV** downloads every session a search found, up to 10,000, for Excel or a script (#751).
- **Show SQL** on the Storage card shows the query behind the table sizes, to run yourself (#771).

**Switch ports**

- **Access, hybrid and trunk.** Each port in a VLAN-filtering bridge has an A, H or T on the faceplate. A
  trunk that also takes untagged traffic is now called hybrid, and **Trunk** means tagged only. Only the
  names changed: nothing is written to your switches
  ([Access, hybrid and trunk ports](devices.md#access-hybrid-and-trunk-ports), #735).
- **Color ports by link speed**, so a 10G port that linked at 1G stands out. From
  [@nedetm](https://github.com/nedetm) (#757).
- **SFP modules are drawn in their cages**, fiber apart from RJ45. From
  [@nedetm](https://github.com/nedetm) (#759).

**Firewall**

- **Sort the grouped Firewall Logs by any column**, over all the groups (Stanley, Discussion #85).
- **Search finds names**: applications, zones and, with **Resolve names** on, clients (Stanley,
  Discussion #85).
- **Choosing a zone's interfaces is a list you can search**, and you can pick several at once. PPPoE
  sessions are left out and counted, and the "in no zone" warning is short, with the full list on demand.
  The device's Tools tab has the same search (#748).
- Fixed: Firewall Logs left out packets of connections that NAT had already changed.
- Fixed: IPv6 pings in the grouped view all fell into one group. They're now grouped by address.

**Everything else**

- **DHCP leases** show **Expires After** and **Status**, for IPv4 and IPv6, and a **Columns** menu picks
  which columns show (Stanley, Discussion #85).
- **Firmware** shows when the latest RouterOS version was released, and when each device was last
  upgraded and by whom, including upgrades made outside MikroMan (#755).
- **Rename a remote site** under **Devices → Remote Sites**. Only the name in MikroMan changes (#756).
- **Discovered Links** names computers that send LLDP without a name, such as Windows laptops, from your
  client list, and leaves out the ones nothing is known about (#750).
- Dependency updates, with new major versions of the SSH and email libraries.

# MikroMan 1.2

Released on Saturday 2 January 2027, after 85 betas and 15 release candidates, and now the stable line
on `main` and the `:latest` images ([release channels](configuration.md#release-channels)). Updates on
1.2.x only fix things.

1.1 ended with 1.1.54: it gets no more updates, security fixes included, so update to 1.2
([Upgrading from 1.1](#upgrading-from-11)).

## 1.2.2

- **Firewall Logs shows packets of connections that NAT has changed.** RouterOS adds the NAT addresses to
  those log lines, and MikroMan couldn't read them, so it left them out.
- **Going back from a 1.3 beta to 1.2** no longer deletes recent sessions. Restoring a backup into an
  empty database is still the safe way back
  ([Going back after an update](platform-backup.md#going-back-after-an-update)).

## 1.2.1

- **Keeps a busy network from filling the disk.** On a network with a lot of connections, the NetFlow
  session log can grow by tens of gigabytes a day. Three things help now
  ([When the disk fills up](configuration.md#when-the-disk-fills-up), #771):
    - **Settings → Data Retention → Storage** shows how full the disk is and which tables are the
      biggest. **Clear** empties the session log or the traffic destinations and gives the space back
      right away.
    - The new **Disk nearly full** alert tells you at 90%. It's on by default.
    - When the disk is nearly full, MikroMan stops recording sessions and traffic destinations until
      there's room again, so the database keeps running.
- **A lower retention takes effect within hours on a big table.** Cleanup stopped after 4 million rows
  an hour, so going from 3 days of sessions to 1 could take weeks on a busy network.

## 1.2.0

**MikroTik Manager is now MikroMan.** It's the same project, still free, with a new name and logo. The
image names, the database, your settings and what's on your devices all stay as they were. The
[announcement](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/658) says why.

### Upgrading from 1.1

1. **Make a backup and download it.** Under **Settings → Backup & Restore**, make a **Configuration +
   database** [platform backup](platform-backup.md). MikroMan also backs up its configuration by
   itself before this update, but that one leaves out history such as events, clients and outages, and
   it stays on the server.
2. **Update.** Keep your `.env`.

    With the published images, get the new compose file, then pull and start:

    ```bash
    curl -fsSLO https://raw.githubusercontent.com/2GT-Media-Group-LLC/mikrotik-manager/main/docker-compose.ghcr.yml
    docker compose -f docker-compose.ghcr.yml pull
    docker compose -f docker-compose.ghcr.yml up -d
    ```

    From a git checkout:

    ```bash
    git pull
    docker compose up -d --build backend nginx
    ```

    If you run extra poll workers, use [these commands](scaling.md#more-workers) instead, or the
    workers stay on 1.1.

3. **Sign in.** A notice says where the automatic backup is and which passphrase opens it. Download the
   backup, and keep the passphrase somewhere else.

The database updates itself on the first start. On a test install with 150 devices and 1.5 million
events that took a few seconds. PostgreSQL, Redis and
InfluxDB stay on the versions they had. If a page looks wrong afterwards, reload it.

Going back to 1.1 means restoring a backup, because the database only moves forwards. See
[Going back after an update](platform-backup.md#going-back-after-an-update).

On a 1.2 beta or release candidate, update as usual. To follow stable from here, remove
`MTM_TAG=beta` from `.env`, or run `git checkout main`, before you update.

### What's new

**Sites and remote access**

- **[Connect Remote Site](remote-sites.md)** brings in a router behind NAT, CGNAT or LTE. Paste one script
  into it and it dials a hub router over WireGuard. The devices behind it, and their NetFlow, can
  come too.
- **[Site Wi-Fi](site-wifi.md)** keeps one list of SSIDs per site and writes it to every access point,
  with no controller.
- **[Site VLANs](site-vlans.md)** keeps one list of VLANs per site, shows which devices have each one,
  and adds them where they're missing.
- **[Floor plans](sites.md#floor-plans)** put your devices on a drawing or satellite view of the
  building.

**More than MikroTik**

- **[SNMP devices](gateways.md)**: other makes of router, switch and access point, and SwOS switches,
  join your Devices with their own pages, graphs and alerts.
- **[UniFi consoles](unifi.md)**: add one with an API key, and its devices and clients appear beside
  your MikroTik ones.
- **[OPNsense and pfSense](gateways.md#firewall-api-opnsense-and-pfsense)** fill in client addresses
  and names.

**Addresses, clients and traffic**

- **[IPAM](ipam.md)**: every subnet, what's using it, the next free address, reservations and conflicts,
  for IPv4 and IPv6.
- **[Traffic by application](traffic.md#applications)** names the services behind the traffic, such as
  YouTube, Zoom or Steam.
- **[VPN and PPPoE users](clients.md#vpn-users)** are listed as clients, with their own traffic.
- **[Roaming](clients.md#roaming)**: a timeline of a wireless client's moves between access points, and
  how well each one went.
- **Block a client** from its page, for a time or until you unblock it.
- NextDNS and Technitium join AdGuard Home and Pi-hole as
  [sources for the names clients look up](traffic.md#names-looked-up-adguard-home-pi-hole-and-technitium).

**Routing and tunnels**

- Wizards for **[site-to-site IPsec](network-services.md#site-to-site-ipsec)** and
  **[WireGuard](network-services.md#site-to-site-wireguard)**, with a diagram of each tunnel, plus
  ZeroTier networks and Back To Home.
- **[WAN failover](wan-failover.md)** between two uplinks, with alerts and a history.
- **[Routing](network-services.md#routing)**: OSPF, BGP, BFD, VRFs and route filters can be edited, and
  IS-IS is shown.

**Security**

- **[Shared address lists](shared-lists.md)** and
  **[country and AS lists](geo-lists.md)** are kept up to date on the routers you choose.
- **[Ban after failed logins](devices.md#ban-after-failed-logins)** works like fail2ban, on one device, a
  site or all of them.
- **[Client isolation](client-isolation.md)** by port tag or VLAN, across every switch.
- [Zones](devices.md#zones) cover IPv6 too, and their rules can use address lists.

**Switches and changes**

- **[Port colors](devices.md#port-colors)** by VLAN, tag, bridge or 802.1X on the faceplate, and the
  [faceplates of several switches](devices.md#several-switches-at-once) on one page.
- **[Timed changes](devices.md#timed-changes)**: a port's VLAN change that puts itself back at a set time,
  even if MikroMan is down.
- **[Queue Tree](devices.md#queue-tree)** on the Bandwidth tab, and
  [802.1X on many ports at once](devices.md#8021x).
- **[A backup before each change](change-guard.md#a-backup-to-go-back-to-later)**, so a change that turns
  out wrong later can still be undone.
- [Restore only part of a backup](backups.md#restoring), and keep
  [RouterOS's own binary backups](backups.md#binary-backups) too.

**Alerts and the topology map**

- [Alert channels](alerting.md#channels-per-site) can be limited to chosen sites and alert types.
- A device [behind one that's down](alerting.md#devices-behind-one-thats-down) no longer alerts on its own.
- **[Pause alerts](alerting.md#quick-maintenance)** for a site while you work on it, and
  [planned downtime](alerting.md#planned-downtime) no longer counts against availability.
- The [topology map](topology.md) shows tunnels, the internet above your gateway and devices of other
  makes. Accounts that see [only the map](topology.md#topology-viewer-accounts) suit a wall screen or a
  customer.

**Running MikroMan**

- **[Kubernetes](kubernetes.md)**, with a Helm chart.
- [Single sign-on settings](sso-oidc.md#settings-from-the-environment) can come from the environment.
- [Displays](configuration.md#displays-tv-and-wall-screens): sign in a TV with a code instead of a
  password.
- [Backups of its own configuration](platform-backup.md#before-an-update) before an update to a new
  version.

The sections for each beta, further down, have the rest.

### Changes you may notice

- **The menu and Settings are rearranged.** Pages are grouped under **Monitor**, **Inventory**,
  **Connectivity**, **Security & Access** and **Operations**. In Settings, **Backup & Restore** is now
  **Server Backup** and **Dark Site Mode** is **Local-Only Mode**. [Finding pages](navigation.md) lists
  where everything went.
- **It asks a question once.** A fleet admin is asked whether to share
  [anonymous usage statistics](telemetry.md). It's off, and nothing is sent, unless you say yes.
- **You may see more clients.** VPN and PPPoE users used to be counted as unattributed traffic.
- **Tables are tighter.** **Settings → Appearance → Row spacing → Comfortable** brings the old
  spacing back.
- **Configuration snapshots follow changes.** One is taken after a device logs a change, and at least
  once a day, instead of every hour. **Only after a logged change**, under **Settings → Change Control →
  Configuration Snapshots**, turns that off.
- **Outages in a maintenance window don't count.** Neither do ones from a reboot or upgrade MikroMan
  did. Outages from before the update still count.

### Thank you

Most of 1.2 started with someone asking for it, testing it, or sending the code. Thank you to:

- [@ronchan44](https://github.com/ronchan44) (Ron): the IPsec, WireGuard and ZeroTier tunnels and their
  diagrams, OSPF, BGP, BFD, VRFs and route filters, guest Wi-Fi through CAPsMAN, what's behind a remote
  site, and testing nearly every beta.
- [@ebs-10](https://github.com/ebs-10): Site VLANs, shared address lists, binary backups, adoption on
  networks with VLAN filtering, replacing a radio's own SSID, Sessions filters, multicast and LAN
  traffic, and a long list of careful bug reports.
- [@cybr4nx](https://github.com/cybr4nx): port colors, faceplates for several switches, client isolation,
  addresses from OPNsense and pfSense, and printing.
- [@hawkinslabdev](https://github.com/hawkinslabdev): the new menu, Settings and sign-in page, the account
  menu, dark maps, traffic by application, the Export tab, the New client alert and making leases static.
- [@ninjoan](https://github.com/ninjoan) (Joan): Connect Remote Site, and single sign-on settings from the
  environment.
- [@ajnadox](https://github.com/ajnadox): private security reports, and fixes for the firewall presets,
  restores, the Clients page and more.
- [@judahrand](https://github.com/judahrand): Kubernetes, the Helm chart, and running behind your own HTTPS
  proxy.
- [@Chillwifi-dev](https://github.com/Chillwifi-dev): pausing alerts, channels per site and alert type,
  alerts that know what's behind what, topology viewers, and PPPoE subscribers as clients.
- [@trackersoft](https://github.com/trackersoft) (Stanley): notes on country lists, sortable IPAM and lease
  tables, Channel Usage, and IPsec on routers with very long lists.
- [@rem5411](https://github.com/rem5411): WAN failover, variables in command templates, and the case for
  remote sites.
- [@ddavehauser](https://github.com/ddavehauser): planned downtime, 802.1X on many ports, and VLANs with
  MVRP.
- [@revellion](https://github.com/revellion): IS-IS, zones on IPv6, Technitium, and GRE tunnels through NAT.
- [@azizfayziev](https://github.com/azizfayziev) (aziz) and
  [@FlavioPosto](https://github.com/FlavioPosto): SNMP devices, with Grandstream and Huawei support.
- [@pglusenko](https://github.com/pglusenko): restoring part of a backup, and SSH with your own key.
- [@FingerlessGlov3s](https://github.com/FingerlessGlov3s): country and AS lists.
- [@adelomer12](https://github.com/adelomer12): Queue Tree.
- [@gbil](https://github.com/gbil): NextDNS.
- [@Lithiuhm](https://github.com/Lithiuhm): Back To Home.
- [@eskyuu](https://github.com/eskyuu): searching and picking devices by site on the Firmware page.
- [@eableson](https://github.com/eableson): the MLAG configuration checks.
- [@davidcoulson](https://github.com/davidcoulson): the backup before each change.
- [@glassynet](https://github.com/glassynet): interface lists in firewall and NAT rules.
- [@twsteve](https://github.com/twsteve): testing releases on a package mirror.
- [@godlessmind](https://github.com/godlessmind): VPN users as clients.
- [@prpr19xx](https://github.com/prpr19xx): fewer logins for configuration snapshots.
- [@davorlevanic](https://github.com/davorlevanic): links to SwOS switches on the topology map.
- [@Vaso73](https://github.com/Vaso73): one line for a cable reported two ways.
- [@nedetm](https://github.com/nedetm): fixes for the port table and for failed update checks.
- [@Toryius](https://github.com/Toryius) (Manuel): updates from the package mirror on small devices.
- [@mahendranathdev](https://github.com/mahendranathdev): the guides missing from the documentation index.
- Ugur Celik (ucsurf), for reporting a security problem privately.

And to everyone who opened an issue, answered a question or simply ran a beta.

## 1.2.0-rc.16

- **CVEs already fixed in a device's own release line no longer show as open.** A router on 7.24.8 could still be marked for CVEs
  that 7.24.6 to 7.24.8 fixed, because MikroMan hadn't read the 7.24 release notes yet, and never did if 7.24.8 was the newest
  release it knew of. It now always reads the notes for the release line a device runs, within an hour of an update or of the
  device changing version
  ([#769](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/769), found by eskyuu).
- **Small devices can update from the package mirror again.** A device that downloads into memory had to keep 32 MB free
  besides the packages, which a cAP ac with 128 MB often can't. It's now 15% of the device's memory, and at least 16 MB
  (Discussion [#85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85), reported by Toryius).

Updating changes nothing in the database.

## 1.2.0-rc.15

- **Accounts limited to some sites no longer see the names of devices and clients in other sites** in eight more places:
  IS-IS neighbors, the MLAG page, IP address management (two), a client's roaming history, Wi-Fi channel usage, the
  dashboard's insights and a device's config health. They now show the MAC address, the name the network itself uses, or "in
  another site". Low severity; it only matters if you use site-limited accounts
  ([GHSA-xgq8-379q-5c6m](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-xgq8-379q-5c6m), reported by ajnadox).
- **The ZeroTier section says when your routers already have networks of their own.** It said "None yet" next to a router
  that was on one, because it only listed networks set up in MikroMan. It now counts the others and says where to find them. From
  [#768](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/768), reported by eableson.

A device's config health finding about its spanning-tree root is reworded at its next audit. Updating changes nothing in the
database.

## 1.2.0-rc.14

1.2.0-rc.13 was never published: new advisories for a library came out before its images were built, so it failed our
checks. This release brings its changes too, listed below.

- **Nobody can use up the server's memory through the live updates connection.** It opens before MikroMan checks
  the login, so anyone who could reach the web page could make the server hold on to memory until it ran out. A bug that could
  crash it is fixed as well. Both were in the `ws` library, updated to 8.23.4
  ([GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234),
  [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr)).

Updating changes nothing in the database.

## 1.2.0-rc.13

- **Accounts limited to some sites no longer see the names of devices in other sites** in four places. User Manager's
  RADIUS clients and package servers leave those devices out, and the warnings before disconnecting a PPP session or a Wi-Fi client
  that is a managed device still appear, without its name. Low severity; it only matters if you use site-limited
  accounts ([GHSA-cgwm-mqj7-837c](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-cgwm-mqj7-837c),
  reported by ajnadox).
- **The right device is named when sites reuse the same addresses.** User Manager's RADIUS clients and the PPP warning now
  look for a device in the same site first.
- **Linking a switch's 802.1X to User Manager keeps the same secret on both.** User Manager got the new secret before the
  switch had answered, so if the switch was offline, or Change Guard put it back, the two no longer matched and its 802.1X logins
  stopped. User Manager now follows the switch, and the page asks you to link them again when MikroMan can't tell which secret
  it has ([user manager](user-manager.md), [#766](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/766), by ajnadox).

Updating changes nothing in the database.

## 1.2.0-rc.12

- **The Clients page loads a little faster with very many clients.** Working out which VLAN each client is on no longer
  sorts every place it was seen. With 60,000 clients, the list loaded about 15% faster in our test. The VLANs shown stay the
  same ([#765](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/765), by ajnadox).

Updating changes nothing in the database.

## 1.2.0-rc.11

- **Changes on a slow device no longer show an error while they go through.** Many device changes, such as logging for a
  firewall rule, NAT, VLANs and routes, gave up after 30 seconds, though checking, applying and verifying can take longer, more so since 1.2
  saves a backup before each change. They now wait up to 4 minutes. From Discussion #85, reported by trackersoft.
- **A device no longer stays busy after the browser gives up on a change.** Closing the tab or timing out part-way let a second
  change start beside the first, and could then refuse every change to that device for 10 minutes. The device is now
  held until the change has finished, then freed.

Updating changes nothing in the database.

## 1.2.0-rc.10

- **Long-term releases aren't marked for CVEs they already fixed.** MikroTik often fixes the same CVE in both lines,
  but only the newer one was read, so 7.24.8 showed CVEs that 7.24.7 had fixed and was told to go to 7.25.2. Each device
  is now checked against its own line first. A CVE that MikroTik names only in a newer line still shows
  ([security](security.md#routeros-vulnerabilities)).
  From #764, reported by cybr4nx.
- **Stable releases aren't cleared by a long-term fix.** 7.25.1 could show no CVEs because the older 7.24.7 had the
  fix, when stable only got it in 7.25.2. **Some devices may show CVEs they didn't before**, and the CVE alert can fire for them.

Both take full effect at the next daily check, or when you choose **Check now** on the Security page. Updating changes
nothing in the database.

## 1.2.0-rc.9

- **A failed update check no longer counts as an available update.** When a device had no latest version to report, any
  error with the word "available" in it, such as "no DNS server available", showed as an update and could send an alert.
  It now shows **Not known** ([firmware](firmware.md),
  [#758](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/758), by nedetm).

Updating changes nothing in the database.

## 1.2.0-rc.8

- **Save SNMP walk masks more.** The MAC addresses inside spanning tree's bridge IDs stayed readable, though the file
  said MACs are masked. So did serial numbers and, on a Huawei switch, the list of clients it had learned. **If you've shared a
  walk saved before this version, delete it and save a new one**
  ([gateways](gateways.md#deeper-support-for-your-make-and-model)).
- **Small switches that don't answer SNMP bulk requests**, such as a D-Link DGS-1100, no longer time out with the role
  **Switch** or in **Save SNMP walk**. MikroMan asks them for one value at a time instead. From #737, reported by gbil.
  Reads of a UniFi gateway are also quicker: it never answered the largest requests either, which cost 10 seconds each time.
- **A device with the role Switch that answers over SNMP but gives no ARP table** is still read for its ports.

Updating changes nothing in the database.

## 1.2.0-rc.7

- **A switch's own ports aren't listed as clients.** A SwOS switch sends spanning tree from its ports' MACs, so each
  showed on the topology map as a client with no name or address ([clients](clients.md#the-list)). From #729,
  reported by davorlevanic.
- **`www` with WebFig and the REST API off is no longer a finding** on the Security tab. A router that
  keeps port 80 open just to renew a certificate was marked down for it ([security](security.md#webfig-over-https)).
  From #736, reported by ronchan44.
- **The port table keeps each kind of port together**: Ethernet, SFP, combo, SFP+, SFP28, then QSFP. Before, they
  were mixed by number. A combo port linked on copper says **copper** instead of **empty cage**
  ([#747](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/747), by nedetm).
- **A router taken off a shared address list just as the list was being written** now has it taken off. The removal
  could get lost, and the list stayed on the router.

Updating changes nothing in the database.

## 1.2.0-rc.6

- **Switches, gateways and access points read over SNMP or from a UniFi console aren't listed as
  clients** any more, in the client list, its counts and the topology map. Before, only a device that announces what
  it is was left out, and a switch running SwOS doesn't. Devices with the role **Other** stay clients
  ([clients](clients.md#the-list)). From #729.
- **IPAM counts the address of a switch, gateway or access point as in use**, listed as a device. Before, one that
  announced itself was left out, so its address looked free ([IPAM](ipam.md)).
- **An unplugged client goes offline within about 20 minutes** where the router's DHCP server adds ARP entries
  for its leases (add-arp). Those entries stay until the lease ends, and a client counted as online for more
  than half of it, 14 hours of a one-day lease. A device that stays silent for longer than that shows as
  offline until it's heard again, as it already did on other routers. From #703.
- **A client isn't shown on a switch that's off** when another device sees it, and **one moved to another
  switch shows on the new one** right away. Before, it could stay on the old switch for a day, with the
  old VLAN ([clients](clients.md#where-the-data-comes-from)). From #703.

Updating changes nothing in the database.

## 1.2.0-rc.5

- **The topology map joins two SNMP switches** when spanning tree proves the cable between them. Before,
  the second one was left on its own, and the devices below it said that no link led to the
  spanning-tree root (#729, reported by davorlevanic). See
  [Spanning tree](topology.md#spanning-tree).
- **Clients on a switch that doesn't report VLANs now show one.** When the switch a client is on doesn't
  know its VLAN, as on a hEX with VLANs in its switch chip, MikroMan uses the one the site's other
  devices see it in, if they agree. The VLAN filter on the Clients page and the map's VLAN groups
  use it too (#729).

Updating changes nothing in the database.

## 1.2.0-rc.4

- **The Dashboard no longer counts muted findings.** Its Security Posture card left them out of the
  score but still counted them as high-severity findings (#726, reported by ronchan44).
- **The last messages that said MTM now say MikroMan**, mostly on the Site Wi-Fi page. Names MikroMan
  writes on a device, such as `mtm-` comments, haven't changed.

Updating changes nothing in the database.

## 1.2.0-rc.3

- **MikroMan backs up its configuration before an update to a new version.** The first start after
  moving from 1.1 to 1.2, and from 1.2 to 1.3 later, saves a backup before the database changes, and
  tells a fleet admin where it is and how to open it. It's kept on the server, so download it. See
  [Before an update](platform-backup.md#before-an-update).
- **A platform backup that fails part-way no longer causes other errors.** On a full disk, for
  example, one of MikroMan's database connections was left unable to write, so some changes failed until
  a restart.

- **SNMP switches get their links on the topology map** (#729, reported by davorlevanic). A SwOS switch
  heard on a port together with other devices was left on its own. Where spanning tree proves the
  cable, it's now drawn. A link you drew by hand stays, and isn't doubled. See
  [Spanning tree](topology.md#spanning-tree).
- **A client's connection path names SNMP and UniFi devices** instead of calling them "not managed", and
  links to their pages (#729).
- **The map no longer says the spanning-tree root is outside the managed fleet when it's a managed
  device.** It names the device, and says that no link leads there (#729).

If you're already on a 1.2 beta or release candidate, this update isn't one to a new version, so no
backup is made.

Updating adds two columns to the platform backup settings.

## 1.2.0-rc.2

Fixes from a security review of our own before 1.2.0, four from ajnadox, and two reports. Please
update, especially if you give people accounts for single sites.

**Fixed: a site's maintenance window counted for every site.** A command scheduled to run **only
inside a maintenance window** took a window for one site, or **Quick Maintenance** there, as
covering every device it was meant for. So a reboot or an update could run on other sites outside
their windows. It now keeps to the site the window is for. If you use such schedules, look at their
recent runs.

**Security**

- **A saved password no longer follows a device to another port.** An operator could change a
  device's API or SSH port without its password, and the saved one was sent there. With a port
  forward on the router, that could be a machine of their own. Changing a port, or turning API-SSL
  off, now asks for the password. A fleet admin can still do it with the saved one.
- **A long command can't stall MikroMan.** Any signed-in account, viewers included, could send a
  very long command preview and hold up the whole server while it was checked.
- **A bulk command's text is no longer in backup notes.** The backup saved before a bulk command was
  named after it, so viewers could read the command, and any password in it. The notes already saved
  are cleaned up. If you ran a bulk command with a password in it on a 1.2 beta, consider changing
  that password.
- **An account for one site stays out of other sites.** A site operator could rewrite a ZeroTier
  Central network that had another site's routers in it, put a router back on a shared or country
  list it was being taken off, or change a country list that was on no router yet. The page to block
  a client, planned downtime and kept firewall zones could name devices of another site.
- **A new encryption key now covers every saved secret.** DNS server passwords and the AI
  Connections client secret stayed under the old key, while the settings page said the old one could
  be retired. If you retired a key before this version, open those two settings and enter the
  secrets again.

**Firewall**

- **A quick firewall preset no longer skips its final drop rule** ([#724](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/724), by ajnadox).
  If the router had a drop rule that only worked at some hours, or only for some packets, the preset
  counted it as already there and left the router open the rest of the time. If you used **Input
  Basics** or another preset on a router that already had rules, check that it ends with a full drop.
- **"Drop invalid" alone no longer counts as an input firewall** on the Security tab
  ([#726](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/726), reported by ajnadox). A router that drops only some traffic now gets a
  softer finding, so you may see new ones. Mute it where that's on purpose.

**Backups and changes**

- **A cut-off backup or restore is reported as one.** If the connection closed in the middle of an
  export, the half that had arrived was saved as a good backup. If it closed during a restore,
  MikroMan said nothing was changed and cancelled the automatic undo.
- A configuration restore works with more than 1,000 devices when one is behind another, and says
  what to do when remote sites are in the way.
- **Change back now** on a timed change is recorded once Change Guard is done with it.
- **Guest Wi-Fi setup** checks the gateway and pool addresses before it changes anything, and is
  undone if a later step fails. Before, it could leave the guest SSID up without its login page.
- A shared address list the router refuses part of keeps track of what it did add.

**Remote sites and tunnels**

- A remote site is removed only once its peer is gone from the hub for good, and not while its router
  is being added. A router added another way is matched to its site by its WireGuard key.
- Setting up a WireGuard tunnel or ZeroTier network no longer takes over an interface of the same
  name that somebody else made, or deletes it later.
- The subnet form says why OSPF's addresses can't go over a remote site's tunnel, and what to use
  instead ([#727](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/727), from Ron).

**Speed and reliability**

- **The Clients page is much faster with many devices** ([#723](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/723), by ajnadox). With 300
  devices it could take over 20 seconds or fail.
- **No more 502 after the backend is recreated** ([#725](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/725), by ajnadox). nginx now follows
  it to its new address.
- **The limit on changes is counted per user** ([#728](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/728), by ajnadox). Everyone behind one
  address used to share 120 changes a minute.
- A DNS server, UniFi console or firewall that stops in the middle of an answer no longer stops the
  reading of all of them until a restart.
- An account can run three **Sessions** searches at once, so they can't use up every database
  connection. Sessions name a client as its own site knows it.
- A bandwidth test that can't clean up its temporary user right away tries again. Long repeating
  maintenance windows no longer slow MikroMan down.

Updating cleans up the backup notes mentioned above and adds one column to a table of kept firewall
zones.

## 1.2.0-rc.1

The first release candidate for 1.2. From here on 1.2 only gets fixes, and new features go into
1.3. 1.2.0 is planned for January 2, 2027.

It's the same as 1.2.0-beta.85 apart from the version number and these notes. If you're on the
betas, update as usual: release candidates use the same `:beta` images.

If something doesn't work, please
[open an issue](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues) this week, so it
can be fixed before 1.2.0.

## 1.2.0-beta.85

- **Security: an operator could read passwords in a restore's result.** With **Include passwords and
  keys in backups** on, only admins may read such a backup, but operators may restore it. With
  **Skip what already exists**, the result listed the skipped commands as they are in the backup,
  passwords included. Everyone but admins now sees which entry was skipped, without its values.
  Thanks to ajnadox for reporting it privately.
- **Security: a saved login no longer follows a changed address.** An admin with access to the whole
  fleet could point a backup destination at another server, leave the password empty and press
  **Test**, and the saved password was sent there. A site's admin could do the same with an SNMP
  device's community or keys. The single sign-on and AI Connections client secrets had the same gap
  when the issuer changed. All of these now ask for the password, key or secret again. Thanks to
  ajnadox for reporting the first two privately.
- **A restore no longer leaves out a rule that only looks like one on the device**
  ([#722](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/722), by ajnadox). With **Skip what already exists**, a deleted "drop everything" firewall
  rule counted as present if a narrower drop rule was there, so it stayed missing and the restore
  said it was done. MikroMan now compares whole entries with a fresh export of the device. If you
  restored this way on an earlier beta, check your firewall rules.
- The DHCP lease tables can be sorted by any column (from Stanley in Discussion #85).

Updating changes nothing in the database, and logins already saved keep working.

## 1.2.0-beta.84

- **Taking an offline router off a country or AS list now works.** The removal failed, and the
  list was written back once the router returned. Deleting a list with an offline router on it
  never finished. MikroMan now remembers the removal, shows **Will be removed when it's back
  online**, and does it within about five minutes of reaching the router.
- Changing a country or AS list, or taking a router off it, while it's still being written is no
  longer ignored, and a router whose last write failed is tried again within six hours, not up to a
  week.

Updating changes nothing in the database. If you took a router off a list on an earlier beta while it
was offline and it's still on the list, take it off again.

## 1.2.0-beta.83

- **A country or AS list no longer fills up a small router** ([#715](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/715), thanks ronchan44 and
  ebs-10). These lists are saved in the router's storage, and a large country could use up what a
  hAP ac² has free. MikroMan now checks the free storage and memory first. If the list doesn't fit,
  it writes nothing and says why. The dialog shows about how much storage a list takes. See
  [Room on the router](geo-lists.md#room-on-the-router).
- **A tidier sidebar** ([#716](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/716), by hawkinslabdev). Only the page you're on is highlighted, sub-links
  line up without their small icons, and your browser remembers whether you collapsed the sidebar.
  The device count shows a status icon and leaves out disabled devices.
- **A cleaner login page** ([#717](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/717), by hawkinslabdev). The circuit lines no longer run behind the
  text, faint text is readable, and pasting a two-factor code with a space in it works. The
  background stands still if your system asks for reduced motion.

Updating changes nothing in the database. A list already on a router stays there: to free the
storage, take the router off the list.

## 1.2.0-beta.82

- **Security: the bandwidth test no longer uses a device's saved login.** A test between two devices
  sent the target's RouterOS login to the device the test ran from. It now signs in with a
  temporary user that can only run the test and is removed afterwards. If the target's saved login
  isn't allowed to add users (it lacks the `policy` permission), the test says so; see
  [The RouterOS login the manager uses](devices.md#the-routeros-login-the-manager-uses).
- A bandwidth test that can't connect or sign in to the target now shows an error, not a result of
  0 Mbps.

Updating changes nothing in the database.

## 1.2.0-beta.81

- **Security: the bandwidth test now checks both devices.** On an install with several sites, an
  operator or admin of one site could run a bandwidth test against a device in another site. That
  briefly changed the other device's bandwidth server settings, and could show them its RouterOS
  login. The test now needs access to both devices. Installs where every account can see every site
  aren't affected. Thanks to Ugur Celik (ucsurf) for reporting it privately.

If you give accounts access to single sites, please update.

Updating changes nothing in the database.

## 1.2.0-beta.80

- **NetFlow from a remote site** ([#711](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/711), thanks ronchan44). The tunnel only let
  MikroMan reach a site's devices, so NetFlow from there had no way back. Tick **Send NetFlow to
  MikroMan** under **Subnets**, and the commands for the site's router send that one address through
  the tunnel. See [NetFlow from the site](remote-sites.md#netflow-from-the-site).
- **Zones come back with a device** ([#713](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/713), thanks ronchan44). Removing a device
  threw its zones away while their rules stayed on the router. They're now kept for a year, and the
  Zones card offers them when you add the device again. This works for devices removed from this
  version on. See [Removing a device and adding it back](devices.md#removing-a-device-and-adding-it-back).
- **Fixes:**
    - A Wi-Fi client keeps its history after it goes offline ([#712](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/712), thanks
      ebs-10). Once a phone or laptop left, its page often called it a wired client and hid its
      roaming, signal and traffic. They now stay, and the connection path shows the access point it
      was last on, marked as its last one. For a client that was already offline when you updated,
      this may only start once it has been back on Wi-Fi.
    - A remote site no longer says **Not added yet** when you added its router at its own address
      instead of from the wizard ([#711](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/711), thanks ronchan44). Removing the site then
      removes that device too, as for any other site.

Updating adds one table and two columns by itself.

## 1.2.0-beta.79

- **Shared Address Lists** ([#709](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/709), thanks ebs-10). Keep one address list, such as your trusted
  management addresses, under **Security → Shared Address Lists**, and it's written to the routers
  you choose. Start from a list a router already has, see what each router would get before saving,
  and see which are in sync. Entries a router has of its own are left alone unless you say
  otherwise. See [Shared address lists](shared-lists.md).
- **Edit address list entries in place** ([#709](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/709), thanks ebs-10). The pencil on a device's
  Firewall tab changes an entry's list, address, comment or timeout.
- **Adopt a new device on a network with VLAN filtering**
  ([#702](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/702), thanks ebs-10). A new
  device sends untagged frames, so behind a port that only takes tagged ones it showed up in
  **Discover** and then couldn't be reached. The Adopt dialog now shows which port it's on and
  whether it can be reached there. If not, MikroMan can open the port with your OK, adopt the device
  onto its management VLAN, and put the port back as it was. If it loses contact part-way, the switch
  or router the new device is plugged into puts the port back by itself within 10 minutes. The
  management VLAN interface also gets a name in the style that device uses, such as
  `L3_VLAN10_Server`, which you can change. See
  [Networks with VLAN filtering](adoption.md#networks-with-vlan-filtering).
- **Site Wi-Fi can replace a radio's own SSID** ([#705](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/705), thanks ebs-10). Site Wi-Fi put its
  networks beside the SSID each radio already had, so a factory-default SSID stayed on the air.
  Under **Radios' Own SSID** you can now choose a network per band to go on the radio itself. Each
  AP's row shows the old and new SSID before you apply, and devices on the old one drop. MikroMan
  keeps what the radio had, encrypted, and puts it back if you turn the choice off, remove the
  network or leave that AP out. It's off unless you choose it. See
  [The radios' own SSID](site-wifi.md#the-radios-own-ssid).
- **Manage the devices behind a remote site's router** ([#711](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/711), thanks ronchan44). Name the
  networks behind the router when you connect a site, or later with **Subnets** under
  **Remote Sites**, and the hub sends them through the site's tunnel. Then add the devices at their
  own addresses through the hub's jump host. The site's script sets up the router's side; for a site
  that's already connected, **Subnets** shows the commands to paste. If you had added the network to
  the hub's peer by hand, it can now be taken in. Two sites with the same LAN can't both do this on
  one hub. See [Devices behind the router](remote-sites.md#devices-behind-the-router).
- **Remote sites are shown to fleet admins only** ([#707](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/707), thanks ronchan44). Site admins,
  operators and viewers no longer see the list, its hub or tunnel addresses, in the interface or the
  API. **If your operators connect sites themselves, turn on Settings → Polling → Remote Sites →
  Show remote sites to other accounts.** See
  [Who sees remote sites](remote-sites.md#who-sees-remote-sites).
- **NextDNS query logs** ([#710](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/710), thanks gbil). **Settings → DNS Logs** takes a NextDNS profile
  next to AdGuard Home, Pi-hole and Technitium: give its profile ID and an API key, and Traffic shows
  the names looked up and which were blocked. NextDNS sees a whole site as one public address, so a
  lookup is matched to a client only when a NextDNS app or its CLI reports the device's local
  address, or when it came over IPv6 from the client's own address. The rest count for the site. See
  [NextDNS](traffic.md#nextdns).
- **The Wi-Fi band on a client's page** ([#706](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/706), thanks ebs-10): 2.4, 5 or 6 GHz.
- **Fixes:**
    - **Change Guard waits for a change to take effect before calling it safe.** RouterOS answers a
      firewall change up to half a second before it acts on it, and the check that MikroMan can still
      reach the router could run in that gap. A change that locks MikroMan out could then be kept
      instead of undone. It now waits a second and a half first, so guarded changes take that much
      longer.
    - Turning on VLAN filtering no longer warns of a lockout when the bridge and uplink are set up
      correctly ([#704](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/704), thanks ebs-10).
    - Access points on the older wireless package that choose their own channel were missing from
      Channel Usage ([#706](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/706), thanks ebs-10).
    - Adoption refused a factory-reset device that calls itself by its product name, such as `hAP`
      ([#702](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/702), thanks ebs-10).
    - With a DHCP server set to add ARP entries for its leases, a device that had gone stayed online,
      and on the topology map, until its lease ran out ([#703](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/703), thanks ebs-10).
    - With **By VLAN** on, the topology map names the VLAN of a device whose clients are all in one
      ([#703](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/703), thanks ebs-10).
- Updated three packages with known flaws: `hono`, `semver` and `postcss-selector-parser`. The flaw
  in `hono` is in a part MikroMan doesn't use, and the other two are only build tools.

Updating adds the tables for shared lists, Site Wi-Fi and remote site subnets by itself.

## 1.2.0-beta.78

- **Sort the IPAM tables** ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85),
  thanks Stanley). Click a column's header, in the list of subnets or a subnet's addresses, to sort by
  it. Sorted by **Usage**, the subnets that are filling up come first. See [IPAM](ipam.md).

Updating changes nothing in the database.

## 1.2.0-beta.77

- **Roaming, told as roaming.** A wireless client's page now shows when it moved from one access
  point to another, on a timeline with a lane per access point and in plain words: *Roamed to Hall
  from Lobby*. Before, such a move showed as two unrelated sessions and a lost connection, because
  RouterOS logs it as a connect on one access point and, minutes later, a disconnect on the other.
  Each move is marked smooth, weak, late or dropped, quick back-and-forth is told as one entry, and
  the card names a radio that keeps causing trouble. See [Roaming](clients.md#roaming).
- **A shorter Client Details card.** Wake, Disconnect, Block and Limit are one row of buttons, and
  Block and Limit open their form below. The card now ends level with the charts beside it.
- **Fixes:**
    - The Signal Strength chart of a client that roams took in the last reading of the access point
      it had left, which lists it for about five minutes more. It now follows the client.
    - Impossible signals (RouterOS reports 129 dBm for some clients at times) no longer count, on the
      chart or as a client's signal on the Clients page, nor do readings within 10 minutes of one. The
      Roaming card says when an access point disconnected the client over one.
    - On a band switch, the signal shown as the old radio's was the new one's.
    - A client with more than 5,000 log lines lost its newest days from the roaming history, not its
      oldest.
    - Access points on the legacy wireless package have a roaming history too.

Updating changes nothing in the database.

## 1.2.0-beta.76

- **Choose how long a Sessions search may run**
  ([#684](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/684), thanks ebs-10).
  **Settings → General → Session Search Limit** allows up to 120 seconds for large searches on a
  slow server; it's 25 unless you change it. See [Filters](sessions.md#filters).
- **A Sessions search nobody is waiting for stops.** Leaving the page or starting another search
  left the old one running in the database until its time was up.

Updating adds one setting (`sessions_search_timeout_sec`, 25).

## 1.2.0-beta.75

- **The Clients page loads on sites with many VLANs**
  ([#697](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/697), thanks
  ronchan44). It still stopped after 25 seconds on some sites, even small ones. To place each
  client, the page needs the list of ports between your devices, and on those sites Postgres
  worked that list out again for every client. It's now worked out once: a test site with 5
  switches and 6,000 online clients went from over 25 seconds to under a second. The topology
  map with clients shown did the same with no time limit, and is fixed too. Also in
  1.1.37.

Updating changes nothing in the database.

## 1.2.0-beta.74

- **Backups of many devices no longer overload a small server.** Scheduled backups started every
  online device at the same moment, and **Backup all** ran 8 at once. On a Raspberry Pi, or where
  RADIUS checks each login, SSH logins timed out on devices that back up fine on their own. Both
  now back up 4 devices at a time, and **Settings → Device Backups → Backups at Once** changes it
  from 1 (one after another) to 20. A device that times out is tried once more after the others.
  See [Backing up every device](backups.md#backing-up-every-device). Also in 1.1.36.
- **Backup all shows its progress**, and a run that takes more than 3 minutes no longer shows an
  error while it's still going. Also in 1.1.36.

Updating adds one setting (`backup_concurrency`, 4).

## 1.2.0-beta.73

- **Connect Remote Site**
  ([#567](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/567),
  [PR #677](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/677) by ninjoan, thanks
  rem5411 for the use case). A router behind NAT (an ISP box, double NAT, a dynamic address, LTE
  or CGNAT) dials a managed router with a public address, the hub,
  over WireGuard, and the manager reaches it through the hub as its jump host. **Devices →
  Connect Remote Site** turns on SSH forwarding on the hub if needed, makes the site's key pair
  in your browser, adds its peer on the hub under Change Guard, and gives one script to paste
  into the site router, safe to run twice. Once the hub sees a handshake, **Add** adds the router.
  Nothing new listens on the internet, the manager never keeps the site's private key, removing
  a site takes its peer off the hub, and a hub that goes down alerts once rather than once per
  site. A site whose script isn't run within 30 minutes (**Settings → Polling → Remote Sites**)
  expires: its peer comes off the hub, through Change Guard, so an old script can't connect any
  more. A site's first connection, and an expiry, show on the **Events** page. For now it manages
  the site router, not the devices behind it. See [Remote sites](remote-sites.md), which also
  compares it with a jump host and Back To Home.
- **A jump host's managed router.** A jump host can name the router it is, once the manager
  monitors it. Devices reached through it, with nothing managed above them on the map, then have
  that router as their way up for alerts, so when it goes down it alerts once, saying how many
  devices are behind it. See [Jump hosts](jump-hosts.md#adding-one).

Updating adds one table (remote sites), one column to jump hosts (the managed router) and one
setting (`remote_site_enroll_minutes`, 30 minutes).

## 1.2.0-beta.72

- **Search Sessions when you're ready, with auto-refresh optional**
  ([#684](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/684), thanks ebs-10).
  Changing a filter no longer runs a search: press **Search** or Enter. **Auto-refresh** can be
  turned off to look back through history, and the choice is remembered. A search that fails
  or takes longer than 25 seconds says so, instead of showing "No sessions found". See
  [Filters](sessions.md#filters).
- **Remove finished timed changes** ([#700](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/700), thanks
  ebs-10). **Remove** on a finished one, or **Clear Finished** for all of them, takes it off the
  list. Nothing is changed on the switch. See [Timed changes](devices.md#timed-changes).
- **Duplicate a firewall rule, and Not on its addresses**
  ([#701](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/701), thanks ebs-10).
  Duplicate opens the add form filled in from a filter rule, and the copy goes right after it.
  The source and destination address or address list have **Not** (RouterOS's `!`): a negated
  list made in WinBox no longer opens as "choose list". The editor also names any setting the
  rule has that it doesn't show, which saving keeps. See
  [Editing settings](devices.md#editing-settings).
- **Fixes:**
    - The Clients page loads fast on a large site
      ([#697](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/697), thanks
      ronchan44). Today's traffic was added to the list in a way that took seconds per thousand
      clients, past the 30-second limit on a small host, and each refresh started another copy
      until every core was busy. On a test site with 6,000 online clients the list went from
      3.5 to 0.5 seconds, and a list that takes longer than 25 seconds is stopped with a message.
      Also in 1.1.35.
    - An IPAM reservation's static lease goes on the DHCP server whose pool covers the address,
      not on every server ([#683](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/683),
      thanks ebs-10). You can choose the server, and an address that already has a dynamic lease
      has that lease made static, keeping its server. See [IPAM](ipam.md).
    - The dashboard shows the right update command for published images and for a git checkout
      ([#699](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/699), thanks
      ronchan44). Also in 1.1.34.
    - The topology legend draws each link as the map does: the root port's moving dashes, down
      links, client links and the rest, in their default colors
      ([#682](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/682), thanks ebs-10).
      See [Topology](topology.md#spanning-tree).
    - A timed change that isn't back as it was no longer says "It ran" without knowing. The check
      reads the switch's log to say whether the script ran and which step failed, and says when
      the port was changed again after the timed change was set
      ([#700](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/700), thanks ebs-10).
    - Dependency updates from Dependabot.

Updating changes nothing in the database.

## 1.2.0-beta.71

- **A new major RouterOS version needs your OK.** If the update channel offers a device a new
  major version (RouterOS 7 to 8, for example), a rollout now skips that device unless you tick
  **Allow major upgrades**, and the Firmware page names the devices it affects. Updating a
  single device from its Firmware tab asks you to confirm first. Also in 1.1.33.
- **Fixes:**
    - **Check all for updates** now checks RouterBOOT too, and the RouterBOOT status is read
      again after a RouterOS upgrade. Also in 1.1.33.

Updating adds one column to the firmware rollouts table.

## 1.2.0-beta.70

- **Simple queues run under Change Guard.** Adding, editing or removing a simple queue on the
  Bandwidth tab, or with **Limit this client**, now goes through Change Guard like Queue Tree.
  A queue whose target matches MikroMan's own connection, or that has no target, applies only
  with auto-revert. See [Bandwidth queues and FastTrack](devices.md#bandwidth-queues-and-fasttrack).
- **Fixes:**
    - Topology links heard over a VLAN are drawn on the physical port the VLAN runs over, not
      on the VLAN interface ([#676](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/676), thanks ebs-10). See
      [How links are found](topology.md#how-links-are-found).
    - When a router's clock is more than 2 minutes off, its flows and sessions are placed by
      MikroMan's clock, so they no longer land outside the time window you're looking at, and
      a router behind NAT is still recognized. The NetFlow page shows how far off the clock
      is ([#671](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/671), thanks ebs-10). See [Limits](sessions.md#limits).

Updating adds one column to topology links.

## 1.2.0-beta.69

- **Planned downtime doesn't count** ([#674](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/674), thanks ddavehauser). An outage that
  begins in a maintenance window, or while MikroMan reboots or upgrades the device, is planned
  and left out of availability, outage counts and reports. So is one behind a device MikroMan is
  upgrading. Only the planned part is left out: a device still down after it counts from then
  on. Maintenance windows can now cover a site, repeat on chosen weekdays at a set time and
  length, carry a note, and be edited; operators can manage them for what they operate. The
  device page shows **In Maintenance** and an outage history that marks planned outages. See
  [Planned downtime](alerting.md#planned-downtime).
- **Queue Tree** ([#675](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/675), thanks adelomer12). The Bandwidth tab manages Queue Tree
  entries as a tree: parent, packet marks from the device's mangle rules, limits, burst,
  priority and queue type, with live rates. Removing a queue removes the queues below it. It
  runs under Change Guard, and a queue on global or the management path applies with
  auto-revert. See [Queue Tree](devices.md#queue-tree).
- **802.1X on many ports at once** ([#670](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/670), thanks ddavehauser). **Add many ports** on
  the 802.1X tab turns it on for every port you pick, with each port falling back to its own
  PVID, in one change. See [802.1X](devices.md#8021x).
- **Sessions by subnet and custom time range** ([#666](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/666), thanks ebs-10). The address
  boxes take a subnet such as `192.168.10.0/24`, and **Custom range…** sets a start and an end.
  See [Sessions](sessions.md#filters).
- **Each NetFlow flow is counted once** ([#671](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/671), thanks ebs-10). Deduplication kept,
  for each client, only the device that saw the most of its traffic, so traffic only another
  device saw, such as copies between clients behind one switch, was lost. Now the first device
  to report a flow owns it and other devices' copies of it are skipped; the NetFlow page shows
  how many. See [Flows several devices export](traffic.md#flows-several-devices-export).
- **Fixes** (also in 1.1.32):
    - A CHR no longer gets the hardware offload warning ([#673](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/673), thanks ddavehauser).
    - Devices that go offline on purpose stay out of Things to Handle, recent outages and
      Availability 30d ([#672](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/672), thanks ddavehauser).
    - Apply to all sends the Enable SNMP switch as shown ([#667](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/667), thanks ronchan44).
    - The DHCP server warning only counts servers in the same site ([#669](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/669), thanks
      ebs-10).

Updating adds four columns to the outage history and one to maintenance windows. Outages
recorded before the update stay counted.

## 1.2.0-beta.68

- **Multicast in Traffic** ([#664](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/664), thanks ebs-10). A stream sent to a
  multicast group from outside the site, such as IPTV from the ISP, has no local end, so it was
  dropped as transit and never counted. It's now counted as a download in a **Multicast** entry
  per site, under the **Multicast** application, with the groups under **Where it goes**. A
  stream that several routers export is counted once. See [Traffic](traffic.md).
- **Edit a static DHCP lease** ([#665](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/665), thanks ebs-10). A static lease's edit
  button changes its address, MAC address (DUID for IPv6), server and comment in place. An
  address another lease on the server has, or a MAC that already has a static lease, is
  refused in the form. See [DHCP](network-services.md#dhcp).

Updating changes nothing in the database.

## 1.2.0-beta.67

- **Site VLANs** ([#662](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/662), thanks ebs-10). **Network Services → Site VLANs** keeps
  one list of VLAN IDs and names per site and shows which devices have each one, under the
  site's name, another name, no name, or not at all. **Deploy…** puts them on any device's
  bridge, router, switch or AP alike, with their tagged and access ports, under Change Guard. It
  only adds: it never takes a VLAN off a port, except to move an access port. Suggestions come
  from IPAM, Site Wi-Fi and the devices, and a site can copy another's list. See
  [Site VLANs](site-vlans.md).
- **Copy Bridge VLANs on every device type** ([#662](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/662)). The button on the
  VLANs tab was on switches only, and copied only from switches. It's now on routers and APs
  too, from any other device.
- **MLAG configuration checks** ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85), thanks eableson). Config Health
  checks each MLAG switch against MikroTik's MLAG guide: L3 hardware offloading off, VLAN
  filtering on, the peer port in the bridge and tagged in every VLAN its bonds carry, LACP and
  its rate. The peer port's missing VLANs have a Fix it button. The MLAG page also compares the
  two peers' bridge priority and each bond's PVID, VLANs, spanning-tree settings and LACP rate;
  a PVID that differs is critical. See [MLAG checks](change-guard.md#mlag-checks).
- **Fixes:**
    - A hand-drawn link on the map can only be deleted in Connect Mode
      ([#663](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/663), thanks ebs-10).
    - A peer link that's down no longer makes every VLAN look missing on MLAG, and a bond
      without its LACP partner no longer hides its VLANs.
    - The "route between VLANs in hardware" advice is no longer given on MLAG switches, which
      need L3 hardware offloading off.

Updating adds one table and two columns. The MLAG pair checks show once both peers have been
read by a slow poll after the update.

## 1.2.0-beta.66

- **Wi-Fi checks in Config Health.** A device's Config Health now flags three Wi-Fi settings
  that keep devices off a network with nothing in the log: fast roaming (802.11r) on without
  CAPsMAN, which some older devices see and never try to join; WPA offered without TKIP, which
  lets in no extra devices but makes some skip the network; and a 5 GHz radio on a 5.9 GHz
  channel (169 to 177), which most phones and laptops can't use. Each has a one-click fix
  under Change Guard, except a channel list set by hand. See [Wi-Fi checks](change-guard.md#wi-fi-checks).
- **Site Wi-Fi: Advanced settings.** **Offer fast roaming (802.11r)** is now a site setting,
  off by default, and Site Wi-Fi turns it off where it was left on by hand. **Allow channels 169
  to 177** is off by default, so 5 GHz radios that have the 5.9 GHz channels pick below them. See
  [Advanced](site-wifi.md#advanced).
- **Site Wi-Fi: WPA works for WPA-only devices.** The WPA and WPA/WPA2 choices set AES only, so
  a device that can only do WPA (TKIP) still couldn't join. They now add TKIP, and the other
  choices take it off. Networks already on WPA or WPA/WPA2 change at the next apply.
- **OSPF follow-ups** ([#659](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/659), thanks ronchan44). The in and out filter chains are
  picked from Route Filters. The interface template form filters by name, hides PPPoE and other
  dynamic sessions unless asked, and offers interface lists. **Passive on All PPPoE Sessions**
  runs OSPF passive on every PPPoE session through one interface list. See
  [Routing](network-services.md#routing).

## 1.2.0-beta.65

- **OSPF interface templates and loopback** ([#659](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/659), thanks ronchan44). Under a
  router's Routing → **OSPF**: interface templates (which interfaces or networks run OSPF, the
  network type, cost, priority, passive and BFD), instances you can now change (router ID,
  originate default, in and out filter chains, redistribute), and the loopback's address, with
  **Advertise It** to put it in OSPF. See [Routing](network-services.md#routing).
- **Tunnel diagrams** ([#660](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/660), thanks ronchan44). **Diagram** on a site-to-site IPsec or
  WireGuard tunnel draws the two sites with their networks and addresses, the tunnel and its
  state, and what each site reaches through it. See
  [Tunnel diagrams](network-services.md#tunnel-diagrams).
- **A backup before each change** ([#515](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/515), thanks davidcoulson). Before Change Guard
  applies a change, MikroMan saves a `pre-change` backup of the device, so a change found wrong
  later can still be undone. Best effort, at most one per device every 10 minutes, and the newest
  20 are kept. See [A backup to go back to later](change-guard.md#a-backup-to-go-back-to-later).
- **Security fixes** from a code review:
    - Accounts limited to some sites can't change shared settings that reach other sites: geo
      address lists on other sites' routers, port tags and client isolation settings (fleet
      accounts only now), or another site's copy of an SNMP gateway or client IP source.
    - Accounts that can't see command output no longer see the command either, nor names,
      errors and remembered template values that could hold a password.
    - DHCP servers, pools and leases take only known settings, and no script settings.
    - Logouts, used 2FA codes and the 2FA lockout are kept in Postgres, so they hold while
      Redis is down. A sign-in waiting for its 2FA code ends when the password is changed,
      sessions are ended or 2FA is set up again.
    - A UniFi console's API key has to be typed again when its address changes or the
      certificate check is turned off.
    - An open terminal or Torch closes when the account loses access to that device.
    - How much a device's reply can fill memory is capped.
- **Fixes:**
    - A WAN failover, WireGuard, IPsec, ZeroTier, Site Wi-Fi, Guest Wi-Fi or wireless change that
      stops half-way keeps the automatic revert armed, and what MikroMan records about a change
      is saved once Change Guard knows whether it stands.
    - Platform backups include 1.2's settings (port tags, IPAM, Site Wi-Fi, tunnels, WAN
      failover, command schedules and more), and every stored secret is re-encrypted on restore.
    - A device password change whose last step went unanswered keeps whichever password logs
      in, and is checked again every few minutes.
    - An OSPF area that an interface template uses can't be removed.

## 1.2.0-beta.64

- **MikroTik Manager is now MikroMan**
  ([announcement](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/658)). The
  new name and logo are on the sign-in page, the menu, the browser tab, emails, alerts and these
  docs. Nothing changes for an install: the image names, the database and the settings stay as
  they were, and so do the comments and names MikroMan leaves on your devices. Authenticator apps
  set up before keep the old name on their entry.
- **Updated libraries**, among them React Flow 13 for the topology map and helmet 9. The map
  looks and works as before.

## 1.2.0-beta.63

- **WAN failover** ([#654](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/654), thanks rem5411). Under a router's Routing → **WAN Failover**,
  pick the main and backup uplinks and one or two addresses beyond the ISP to ping. MikroMan writes the
  recursive default route with check-gateway, the backup route, the masquerade and the WAN list,
  with Review changes and Change Guard. The device page and the device list show which uplink is
  in use, with a short history, and new alerts fire on failover and recovery. See
  [WAN failover](wan-failover.md).
- **Variables in command templates** ([#655](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/655), thanks rem5411). `{{var:name}}` with a
  type (text, IP, CIDR, VLAN ID, integer, interface) and a default. Running the template asks for
  the values, checks them, and the preview shows the final commands. Values that could break a
  command are refused, and values for a single device are remembered. See
  [Variables in templates](commands.md#variables-in-templates).
- **LAN destinations in Where it goes** ([#649](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/649), thanks ebs-10). Traffic to local addresses
  is kept and named after the device or client that has the address, with an All / LAN /
  Internet filter. Each destination links to Sessions filtered to that pair of addresses. LAN
  destinations start from this version. See [Local destinations](traffic.md#local-destinations).
- **802.1X fallback VLANs can follow the port's PVID** ([#656](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/656), thanks ddavehauser). The
  reject, server-down and guest VLANs can be set to the port's PVID, and change with it when the
  PVID is changed in MikroMan. The port colors show the VLAN 802.1X put a device in.
- **WireGuard responder peers** ([#651](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/651), thanks ronchan44). A **Responder** checkbox on the
  peer form makes the router wait for that peer instead of dialing it.
- **Forget an IPsec tunnel end that can't be reached** ([#652](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/652), thanks ronchan44). When a
  removal fails because a device can't be read, MikroMan offers to stop tracking the tunnel there
  without touching the device.
- **Docs: keeping logs for longer** ([#650](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/650), thanks ebs-10), with syslog-flow as an example.
  See [Keeping logs for longer](network-services.md#keeping-logs-for-longer).
- **Fix: clients behind a chain of switches land on the right port**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10), the map shows a client's current address, and the right ARP
  entry wins when a MAC answers on several subnets. Also in 1.1.29.

## 1.2.0-beta.62

- **Expand all clients on the map, and clients that stay with their device**
  ([#644](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/644), thanks cybr4nx). **Expand clients** opens every client chip at once. A
  chip and its clients now move with their device when it's dragged, and where you put them is
  kept next to the device rather than at a spot on the map. Before, a client or chip placed by
  hand stayed behind when its device moved, and could open far off screen. Places saved before
  are kept where they still make sense; ones left far behind are laid out afresh. See
  [Client devices](topology.md#client-devices).
- **Fix: a gateway added as an SNMP device in two sites is drawn once** on the all-sites map.
  The second copy sat on its own, linked to nothing, beside the one merged with UniFi.
- **Fix: the map's arrangement saves with By VLAN on.** A VLAN chip's name has spaces in it, and
  the server refused the whole save while one was on screen, so moves made then were lost. Also
  in 1.1.28.

## 1.2.0-beta.61

- **Fix: a client that moved to another subnet shows at its current address and port**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10). A client with a reservation in two subnets keeps both
  leases bound, and a switch keeps the old VLAN's host table entry until it ages out; the one
  listed last was used, so a moved client could show its old address and sit on its old port or
  a switch's uplink. Also in 1.1.27.

## 1.2.0-beta.60

- **Adopt a device that has no password**
  ([#648](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/648), thanks ebs-10). Older units, and ones reset without a printed
  password, log in as `admin` with none, and had to be given one in WinBox before they could be
  adopted. In **Adopt Device**, tick **This device has no password** and enter a new one: adoption
  sets it as soon as the device is confirmed factory-default, logs in with it, and only then goes
  on. See [What you need](adoption.md#what-you-need).

## 1.2.0-beta.59

- **Fix: blank map for topology viewers**
  ([#645](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/645), thanks cybr4nx). An account with the **Topology Only** role saw a blank
  page: such accounts aren't sent device addresses, and the map's device cards expected one.
  The map shows again, without addresses.
- **Fix: clients on the map sit where the Clients page puts them**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10). Also in 1.1.26.
- **Fix: a client's address follows it to a new VLAN**
  ([#595](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/595), thanks cybr4nx). An address learned from a MikroTik was kept for good,
  so a client moved to another VLAN showed its old address even when a firewall or UniFi console
  had the new one. An address no MikroTik has confirmed for 15 minutes is now replaced.
- **Fix: GRE tunnels through NAT on the map**
  ([#627](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/627), thanks revellion). A GRE, IPIP or EoIP tunnel was drawn only when
  its remote address belonged to another managed device, which isn't so behind NAT. The two ends
  are now also matched when their tunnel interfaces share a subnet, and IPv6 tunnels (GRE6,
  IPIPv6, EoIPv6) are read too.
- **Fix: one line for a cable reported by LLDP and CDP**
  ([#647](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/647), thanks Vaso73). Also in 1.1.26.

## 1.2.0-beta.58

- **UniFi consoles.** Add a UniFi console under **Devices → Add device → UniFi console** with
  its address and an API key made on the console (**Settings → Control Plane → Integrations**).
  Every device it has adopted joins **Devices** by role, in its own **UniFi** group, with its own
  page: ports, radios, uplink and connected clients. The console's page shows its clients,
  networks, Wi-Fi and firewall zones and policies. UniFi devices are drawn on the topology map,
  and clients get the UniFi access point they're on. Devices that are offline when the console is
  first read stay quiet until they've been online. With a key that allows it, you can restart a
  device or power-cycle a PoE port, with **Review changes** first. Read-only otherwise. See
  [UniFi consoles](unifi.md).
- **Fix: firewall API keys after a key change**
  ([#595](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/595)). Changing MikroTik Manager's encryption key now
  re-encrypts the OPNsense and pfSense API keys and secrets too, so those firewalls keep working.

## 1.2.0-beta.57

- **Isolate clients by VLAN**
  ([#590](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/590), thanks cybr4nx). **Client Isolation** has a new **By VLAN** section next
  to port tags: add a VLAN, turn isolation on and pick a horizon, then apply it device by device
  under Change Guard. It covers the access ports whose untagged VLAN is that VLAN, on bridges with
  VLAN filtering on. Trunks and each device's way up to its upstream device are left alone. See
  [By VLAN](client-isolation.md#by-vlan).
- **Horizon column in the port table**
  ([#643](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/643), thanks cybr4nx). A switch's **Ports** tab shows each bridge port's
  horizon next to its PVID, blank when it has none. See
  [Ports and the faceplate](devices.md#ports-and-the-faceplate).

## 1.2.0-beta.56

- **Pick bridge colors on the faceplate**
  ([#642](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/642), thanks cybr4nx). With **Port colors** on **Bridges**, click a
  bridge's color in the list beside the switch to pick another. It changes for every bridge of
  that name on every device; the **×** puts back the color it started with. See
  [Port colors](devices.md#port-colors).
- **Fixed: a scheduled backup skipped after its time was moved**
  ([#641](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/641), thanks ebs-10). A scheduled run within an hour of the last one was
  skipped without a word, even after a restart, so moving the time a few minutes ahead to test it
  did nothing. Each scheduled time now runs, and a device whose scheduled backup fails is logged
  with the reason.

## 1.2.0-beta.55

- **Binary backups**
  ([#641](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/641), thanks ebs-10). **Settings → Device Backups → Backup format** can now make
  RouterOS's own `.backup` file next to the `.rsc` export, or instead of it, for scheduled,
  manual and pre-upgrade backups. Sites and devices can choose differently. A binary backup
  brings the same router back exactly, users and certificates included. It's saved over SSH,
  can have a password, is encrypted on disk, and only admins can download it; you load it on
  the router yourself. See [Binary backups](backups.md#binary-backups).
- **Sort the route tables by more than one column**
  ([#638](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/638), thanks Ron). Shift-click a second header, for example Table and then
  Destination. Up to three columns. See [Routing](network-services.md#routing).

## 1.2.0-beta.54

- **Fixed: discovered devices at a new site marked as another site's**
  ([#640](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/640), thanks dougoman-afk), as in 1.1.24.

## 1.2.0-beta.53

- **Client addresses from OPNsense and pfSense**
  ([#595](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/595), thanks cybr4nx). pfSense doesn't publish its ARP table or DHCP leases over
  SNMP, so its clients stayed without addresses. A gateway's page now has a **Firewall API**
  card: OPNsense (API key and secret), pfSense 26.07's built-in API (username and password) or
  the pfSense REST API package (API key). Its ARP table fills in client addresses on every
  network it routes, and its DHCP leases fill in missing host names, read only, with each SNMP
  read. See [Firewall API](gateways.md#firewall-api-opnsense-and-pfsense).
- **More BGP settings, and BGP instances**
  ([#629](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/629), thanks Ron). A connection can have default originate, redistribute, keep sent
  attributes, remove private AS and an accepted-prefixes list. BGP instances (RouterOS 7.20 and
  later) can be added, changed and removed on the BGP sub-tab. An instance a connection or area
  still uses can't be removed, BGP or OSPF, and removing one asks for its name. See
  [Routing](network-services.md#routing).
- **Sort the route tables**
  ([#638](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/638), thanks Ron). Click a column header of a device's IPv4 or IPv6 routes to sort
  by it; addresses sort as addresses, and the choice is remembered in your browser.
- **Fixed: a country list on routers in two sites couldn't be deleted**
  ([#639](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/639), thanks Ron). With one site picked at the top, **Delete** and **Sync Now** now
  work on that site's routers, and the list stays on the other sites'. With **All sites**
  picked, Delete removes it everywhere. See [Country and AS lists](geo-lists.md).

## 1.2.0-beta.52

- **Technitium DNS Server as a DNS log source**
  ([#636](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/636), thanks revellion). **Settings → DNS Logs** reads Technitium's query log, next
  to AdGuard Home and Pi-hole, with an API token or a username and password. It needs a query
  log app (Query Logs (Sqlite) from its App Store, say), and like AdGuard Home it logs the
  addresses each name answered with. See
  [Names looked up](traffic.md#names-looked-up-adguard-home-pi-hole-and-technitium).
- **A Huawei switch's CPU, memory, temperature and model**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks FlavioPosto). Read from Huawei's own MIB, where the standard ones leave
  them out, and the model from the switch's description.
- **Port VLANs on a bridge running MVRP**
  ([#637](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/637), thanks ddavehauser). Changing a port's VLAN on such a bridge sets only its PVID
  and frame types, and leaves the bridge VLAN table to MVRP. See
  [Q-in-Q and MVRP](devices.md#q-in-q-and-mvrp).

## 1.2.0-beta.51

- **More BGP connection settings**
  ([#629](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/629), thanks Ron). A connection can now have its **advertised networks** (an address
  list, `output.network`), a **local address** and the **nexthop choice**. The input and output
  filters are picked from the route filter chains on the device, and on RouterOS 7 the remote AS
  can be left empty, so the connection takes the AS the peer gives. See
  [Routing](network-services.md#routing).
- **BFD on a device's Routing tab**
  ([#629](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/629), thanks Ron). The new **BFD** sub-tab sets up which interfaces run BFD, for
  which addresses and how fast, and lists the sessions. The Routing sub-tabs are now in the order
  a router is usually set up: VRFs, Tables, Route Filters, IPv4 and IPv6 Routes, Rules, BFD,
  IS-IS, OSPF and BGP.
- **Testing releases on a package mirror**
  ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85), thanks twsteve). A mirror can be set to the **testing** channel. Its
  release candidates and betas are offered only to devices whose own update channel is testing or
  development. See [Local package mirror](firmware.md#local-package-mirror).
- **Whether an SNMP device is up, on the map**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks FlavioPosto). An SNMP device's box has a status dot like a managed
  device's: green when its last read worked, red when it failed.
- **Fixed: Save SNMP walk failing with a 504**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks FlavioPosto). A walk takes up to two minutes, longer than a reverse
  proxy in front of MikroTik Manager may wait. It now carries on in the background, and the page
  saves the file when it's done.
- **Fixed: IPAM duplicates from addresses nothing had confirmed**
  ([#628](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/628), thanks azizfayziev). A device still listing a client with an old address made
  IPAM report it in use twice. An address now also has to have been seen in the last half hour.
- **Fixed: a Grandstream access point's total one higher than its radios'**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks azizfayziev). A client row with only a MAC, one joining or just gone, is
  left out.
- **Fixed: an idle wifi radio showing "Enabled, not running"**
  ([#634](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/634), thanks hoga2443), as in 1.1.23.
- **Fixed: long addresses running out of their box on the map**
  ([#635](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/635), thanks revellion), as in 1.1.23.

## 1.2.0-beta.50

- **Faceplates for several devices at once**
  ([#631](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/631), thanks cybr4nx). The **Devices** page has a **Table | Faceplates** switch:
  **Faceplates** shows the faceplate of every device the list's filters leave, one above the
  other, all with the same **Port colors**. Ports are selected and changed as on each device's
  **Ports** tab, and **All faceplates** on that tab opens the view for every switch. See
  [Several switches at once](devices.md#several-switches-at-once).
- **Port colors by bridge and by 802.1X**
  ([#631](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/631)). **Port colors** has two more choices: **Bridges** colors each port by the
  bridge it's in, and **802.1X** marks the ports that authenticate clients. See
  [Port colors](devices.md#port-colors).
- **PoE ports on the faceplate**
  ([#632](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/632), thanks cybr4nx). A port that can give PoE has a small bolt, amber while it's
  powering something and gray while it isn't.
- **BGP connection options, and editing connections**
  ([#629](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/629), thanks Ron). A BGP connection can now have its input and output filters,
  a TCP MD5 key, multihop, BFD and the input and output affinity, and a connection can be
  edited rather than deleted and added again. See [Routing](network-services.md#routing).
- **Printing**
  ([#630](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/630), thanks cybr4nx). A printed page leaves out the menus and prints in full, in
  the light theme: a faceplate is fitted to the paper, and so is the map. See
  [Printing](configuration.md#printing).
- **Every SNMP device on the map**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks FlavioPosto). An SNMP device the map doesn't find as a neighbour,
  one on a VLAN shared with many others say, is now drawn anyway, where you can place it. See
  [On the map](gateways.md#on-the-map).
- **Fixed: editing a country or AS list for one site took it off the other sites' routers**
  ([#594](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/594), thanks Ron). With one site picked at the top, or with an account for some
  sites only, saving a list now leaves its routers in other sites as they were.
- **Fixed: adopting a device onto a management VLAN cut off management**
  ([#633](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/633), thanks ebs-10). The new VLAN interface wasn't in the LAN interface list, so
  the factory firewall dropped everything but ping on it. It now joins the same lists as the
  bridge. See [Addressing](adoption.md#addressing).
- **Fixed: read-only accounts could see BGP, OSPF and tunnel keys.** BGP's TCP MD5 key, OSPF's
  authentication key and a tunnel's IPsec secret are now masked for them, as passwords are.

## 1.2.0-beta.49

- **Site-to-site WireGuard**
  ([#626](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/626), thanks Ron).
  **Network Services → Tunnels** has a wizard that joins two routers with a WireGuard tunnel,
  its own interface on each, with static routes or OSPF over it. MikroTik Manager makes the
  keys, and an end behind NAT connects out to the other one. A tunnel MikroTik Manager reaches
  a router through locks itself, and you can lock any other: a locked tunnel can only change
  its networks. See [Site-to-site WireGuard](network-services.md#site-to-site-wireguard).
- **Grandstream access points**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks
  azizfayziev). A Grandstream GWN access point read over SNMP shows its model, radios, SSIDs
  and a list of connected clients on its page. See [SNMP devices](gateways.md).
- **Add a discovered neighbour over SNMP**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks
  FlavioPosto). A device in **Discovered Devices** that's already added over SNMP is marked
  **SNMP** and no longer offered for adoption. Any other gets **Add over SNMP**, which fills in
  its name and address.
- **IPAM no longer reports old addresses as conflicts**
  ([#628](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/628), thanks
  azizfayziev). A client that moved to a new address could still be listed at the old one, from
  a switch or an SNMP table that hadn't caught up, and show up as a duplicate. IPAM and the
  Clients page now use the address it was last seen with. See [Problems](ipam.md#problems).
- **Save SNMP walk** now also masks MAC addresses written as text in a table's index, as in
  Grandstream's client table, and leaves out the access point's name and clients' host names.

## 1.2.0-beta.48

- **A warning when a tunnel's networks already go somewhere else**
  ([#605](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/605), thanks Ron).
  **Show the plan** for a site-to-site IPsec tunnel now warns when a device already routes the
  other site's networks through another interface, a WireGuard tunnel to the same site say, or
  has them on one of its own interfaces. Their traffic can go that way instead of through the
  tunnel. See [Site-to-site IPsec](network-services.md#site-to-site-ipsec).

## 1.2.0-beta.47

- **Tunnels on the topology map**
  ([#627](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/627), thanks Ron).
  Tunnels between your managed routers are drawn from their settings, dotted: IPsec, EoIP, GRE
  and IPIP by their remote address, WireGuard by its endpoint or a single allowed address, and
  the IPsec tunnels MikroTik Manager set up from end to end, through NAT. A policy-based IPsec
  tunnel, which has no interface, now shows too. A tunnel is red and dashed when it's down, and
  the **Tunnels** tick box above the map hides them all. See
  [How links are found](topology.md#how-links-are-found).
- **Pick a VLAN's color**
  ([#590](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/590), thanks cybr4nx).
  With **Port colors** on **VLANs**, click a VLAN's color beside the faceplate to choose another.
  It changes for that VLAN on every device, and the **×** puts back the color it started with.
  See [Port colors](devices.md#port-colors).

## 1.2.0-beta.46

- **An access point's radios and SSIDs**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607)). A UniFi
  access point read over SNMP now shows its radios on its page, with band, channel, transmit
  power, clients and how busy the channel is, and each SSID with its clients on each band. A
  graph shows its client count over time, and the **SNMP-connected** group on the Devices page
  gets a **Clients** column. The model comes from Ubiquiti's own MIB. Over SNMP the access
  point gives how many clients are on each SSID and band, not which ones. See
  [SNMP devices](gateways.md).
- SNMP devices that answer have their green status dot again, and the CPU and memory bars on
  their page fill in. Both went missing in beta.45.

## 1.2.0-beta.45

- **SNMP devices, with roles, among your Devices**
  ([#607](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/607), thanks
  azizfayziev). What were Gateways are now SNMP devices, and each has a role: **Gateway**,
  **Switch**, **Access point** or **Other**. They're listed in **Inventory → Devices**, in an
  **SNMP-connected** group under your MikroTik gear in the same card, and in the collection
  for their role (Gateways, Switches, Wireless APs). Add one with **Add device → SNMP device**;
  a click opens its own page, with **Read now**, **Edit** and **Remove**. Only a gateway gets
  the internet cloud on the map and becomes a client's way out, so an access point read over
  SNMP is no longer drawn as the site's exit. Every role is monitored, drawn on the map with
  its role's icon, can be placed on floor plans, and sends an alert when it stops answering and
  again when it's back. A gateway's or switch's ARP table still fills in client addresses. A
  device name shared by several devices in one site no longer matches any of them on the map.
  Existing gateways keep the Gateway role. See [SNMP devices](gateways.md).
- **IPsec through NAT to a DNS name**
  ([#605](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/605), thanks Ron). A
  policy-based tunnel whose starting end is behind NAT and known by a DNS name stopped on the
  waiting MikroTik with "DNS can not be used with passive peer". That end now waits for any
  address and the two ends know each other by name, while its firewall still takes IKE and ESP
  only from the name's address. A router can wait for any address for one tunnel only. See
  [Site-to-site IPsec](network-services.md#site-to-site-ipsec).
- **A route filter rule the fields can't show stays as text**
  ([#544](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/544), thanks Ron). A
  rule with several if-blocks, or one that sets a comment, could lose those parts when you
  switched it to **Fields**. **Fields** is now off for such a rule, with a note saying why, so
  it's edited as text.
- **Recent alerts from the top bar**
  ([#624](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/624), thanks
  hawkinslabdev). Fleet admins and operators can open the **Notifications** bell to see the
  last ten alert deliveries without leaving the page, with **Show more** for a long message and
  **View alert history** for the rest. See [Settings](navigation.md#settings).
- **Settings lines up with the rest of the app**
  ([#622](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/622), thanks
  hawkinslabdev). The Settings panel uses the app's margins and keeps its width as you switch
  sections, **Back to app** sits above the heading, each preference says what it changes, and
  Alert History times are easier to read in Light mode.
- The fix in [1.1.21](#1121): the ASN database download no longer hangs when the connection
  drops.

## 1.2.0-beta.44

- **Tidier routing tables**
  ([#606](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/606), thanks Ron). The
  OSPF interface templates and neighbors and the BGP sessions no longer show RouterOS's internal
  `.nextid` column, and yes/no settings read **yes** and **no** instead of true and false.

## 1.2.0-beta.43

- **Edit OSPF areas, and area ranges**
  ([#606](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/606), thanks Ron). On
  the **OSPF** sub-tab an area can now be edited as well as added and removed: its type
  (**Normal**, **Stub** or **NSSA**), the default cost a stub or NSSA area is given, **No
  summaries** for a totally stubby area, and a comment. **Area Ranges** are listed and can be
  added, edited and removed: a prefix an area border router sums up into one route for the other
  areas, or keeps out of them with **Advertise** off. All of it runs under Change Guard with
  **Review changes**, and the forms check what you type as the server would. The tab's
  interface templates, read under a name the page didn't use, show again. See
  [OSPF areas and ranges](devices.md#ospf-areas-and-ranges).
- **Address lists in zone rules**
  ([#600](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/600), thanks Ron). A
  zone pair's custom rule can match one of the router's address lists as its source or
  destination: switch the box from **address** to **list**, and pick from the lists the router
  has. A list can hold both families, so with **Also IPv6** on the rule goes in both tables. See
  [Zones](devices.md#zones).
- **Country lists write their notes on the router**
  ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85),
  thanks Stanley). Each entry's comment is `mtm-geo:` and the first line of the list's **Notes**,
  such as `mtm-geo: BG_SK`, instead of only `mtm-geo`. Changing the notes relabels the entries
  already there at the next sync. See [Country and AS lists](geo-lists.md).
- **Site-to-site tunnels stay in their sites**
  ([#605](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/605), thanks Ron). The
  IPsec and ZeroTier lists on **Tunnels & PPP** showed every tunnel whatever site was chosen;
  now they show the ones with an end in it. Their **New tunnel** and **New network** forms offer
  the devices of every site you can see, not only the chosen one's, since a tunnel joins two.
- **Interface graphs at 7 and 30 days on a busy router**
  ([#603](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/603), thanks Ron). On a
  PPP concentrator, finding the busiest ports read every client session's counters, so a week or
  a month took longer than the page waited and the **Interfaces** graphs vanished without a
  word. Only the interfaces that can be picked are read now, a long range gets up to two
  minutes, and the section says when it's still reading or couldn't read the traffic. Also in
  1.1.20.
- **The buttons on each Devices row show in dark mode**
  ([#602](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/602)). **Sync**,
  **Reboot**, **Edit** and **Delete** were drawn in the faintest text color, hard to see on the
  dark theme. Also in 1.1.20.

## 1.2.0-beta.42

- **The connection path and the map go on to the internet.** Where a site has an SNMP
  [gateway](gateways.md) and neighbour discovery shows it cabled to the top of the site, a
  client's **Connection Path** goes past the spanning-tree root to the gateway, with the ports at
  each end, and then to **Internet**. The topology map draws the internet as a cloud above the
  gateway, joined by its WAN, red and dashed while the WAN is down; double-click it to open
  **Gateways**. The WAN is the interface the gateway reports a public address on, and the ISP
  that owns that address and its AS number come from the IP-to-ASN database that names traffic
  destinations, so nothing is looked up online. A topology viewer account sees the ISP's name and
  whether the WAN is up, not the address. See [Where the data comes from](clients.md#where-the-data-comes-from)
  and [Layout](topology.md#layout).

## 1.2.0-beta.41

- **Lock the topology map.** The lock button with the map's zoom buttons, at the bottom left,
  stops the map from moving: dragging doesn't pan it or move cards, the scroll wheel and a pinch
  don't zoom, and the minimap doesn't move the view, so scrolling down the page past the map
  leaves it alone. Clicking a card or a link still opens it, and the zoom and fit buttons still
  work. The lock is remembered in your browser; **Connect Mode** unlocks it. See
  [Arranging the map](topology.md#arranging-the-map).
- **Pause alerts from the Topology page**
  ([Discussion #589](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/589),
  thanks Chillwifi-dev). The toolbar has the same **Pause alerts** as the Operations dashboard,
  for the site in view, and reads **Manage alert pause** while it's on. The toolbar now wraps onto
  a second line instead of running off the page. See
  [Quick maintenance](alerting.md#quick-maintenance).

## 1.2.0-beta.40

- **Pause alerts moved to the Operations dashboard**
  ([#601](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/601), thanks
  hawkinslabdev). Quick maintenance is now **Pause alerts** among the quick actions under
  **Dashboard → Operations**, naming the site it covers before you pick how long. While alerts
  are paused it reads **Manage alert pause**, and the banner under the top bar still shows the
  site, the end time and who turned it on, with **Turn off**. The top bar button is gone, so the
  full search box fits on small screens again. See [Quick maintenance](alerting.md#quick-maintenance).
- **PPPoE subscribers behind a managed CPE get their traffic**
  ([Discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507),
  thanks Chillwifi-dev). When the subscriber's CPE was itself a managed device, its PPPoE address
  counted as the device's own, so the concentrator's flows for it were left out as router
  traffic and the subscriber showed none. That address now belongs to the subscriber; only the
  exporting router's own addresses are still left out.

## 1.2.0-beta.39

- **The Maintenance button is labelled while it's off**
  ([Discussion #589](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/589),
  thanks Chillwifi-dev). The top bar button now reads **Maintenance** in an outline when alerts
  aren't paused, so it's easier to find next to the theme and docs icons, and turns amber while
  maintenance is on. Phones still show just the wrench. See
  [Quick maintenance](alerting.md#quick-maintenance).

## 1.2.0-beta.38

- **Floor plans.** Each site can have floors, opened with the floor plans button on its row
  under **Inventory → Sites**. A floor is an uploaded PNG or JPEG of its plan, or a satellite
  view. **Place gear** puts the site's devices, SNMP gateways, topology nodes, neighbours
  discovery saw, and your own labels where they really are: drag them on, or pick one and click.
  Pins show live status, and clicking a device opens it. Floors are kept in the database, so
  they're the same in every browser and included in server backups. Satellite floors use your
  own Mapbox or MapTiler key, set under **Settings → General → Satellite Imagery**. See
  [Floor plans](sites.md#floor-plans).
- **Top Talkers opens on the Traffic page**
  ([#524](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/524), thanks
  hawkinslabdev). Selecting a client shows what it did in the range on the same page: its
  traffic over time, and its protocols, applications, destinations and names looked up.
  **Open client** goes to its page. See [Traffic analytics](traffic.md).
- **Settings stays on the left.** On a wide screen the Settings page was centered, while every
  other page starts at the left.

## 1.2.0-beta.37

- **Gateways**, under **Devices**. Any brand's router or firewall set up as a client IP source
  now has its own page, built from standard SNMP. It shows the maker, and the model, serial number
  and software where the agent gives them, plus uptime, CPU, memory, temperatures and fans. Every
  interface is listed with its traffic graph. One gateway serving several sites is shown and read
  once. **Save SNMP walk** downloads everything it publishes, with addresses, names and the
  community masked, to attach to an issue asking for deeper support for that make and model.
  See [Gateways](gateways.md).
- **IPv6 in IPAM.** Routers' IPv6 addresses and neighbors, and SNMP gateways' IPv6 tables, now
  give IPv6 subnets and the addresses in use in each, beside IPv4. See [IPAM](ipam.md).
- **Interface lists in firewall and NAT rules**
  ([#600](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/600), thanks glassynet).
  In and out interface can each be an interface or an interface list, with **Not** for RouterOS's
  `!`, in filter rules and every NAT pattern. Rule summaries show the lists too.
- **Client isolation across devices**
  ([#590](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/590), thanks cybr4nx).
  Under **Security & Access → Security → Client Isolation**, turn it on for a port tag, and every
  port with that tag gets the same bridge horizon on every device, so clients reach the uplink but
  not each other. See
  [Client isolation](client-isolation.md).
- **Country and AS address lists**
  ([#594](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/594), thanks
  FingerlessGlov3s). Fill a RouterOS address list with every range of the countries or AS numbers
  you pick, kept current weekly, for use in firewall rules. MikroMan refuses a list that could lock it
  out. See [Country and AS lists](geo-lists.md).
- **SSH with a key you already have**
  ([#562](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/562), thanks pglusenko).
  Paste a private key and its passphrase on a device, or on a credential preset to share it. MikroMan
  checks it before saving and stores it encrypted. See
  [SSH keys](ssh-keys.md#a-key-you-already-have).
- **Quick maintenance** ([Discussion #589](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/589),
  thanks Chillwifi). A switch in the top bar pauses the alerts of the site in view for 30 minutes,
  1 hour, 2 hours or until you turn it off, with a banner while it's on. See
  [Alerting](alerting.md#quick-maintenance).

## 1.2.0-beta.36

- **IPAM**, under **Inventory**. Every IPv4 subnet MikroMan can see, from managed routers' own
  addresses, from any router or firewall that answers standard SNMP (a client IP source), or
  added by hand. Each subnet shows its VLAN, gateway, DHCP pools, usage, free ranges and the next
  free address, and lists every address in use: the gateway, managed devices and clients.
  Static DHCP leases on managed routers are kept as reservations, and MikroMan flags one that changes
  or disappears on the router. You can reserve addresses in MikroMan too, and create the static lease
  on the router from the same dialog. It also flags addresses used by two devices, overlapping
  subnets and nearly full DHCP pools, and groups client addresses outside any subnet so each group
  can become one. See [IPAM](ipam.md).

## 1.2.0-beta.35

- **Kubernetes and a Helm chart** ([#513](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/513),
  [#599](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/599), thanks judahrand).
  Reference manifests and a Helm chart run the frontend and backend on Kubernetes behind a
  Gateway API route, with PostgreSQL, Redis and InfluxDB of your own. The chart is published at
  `oci://ghcr.io/2gt-media-group-llc/charts/mikrotik-manager`, with a new static
  `mikrotik-manager-frontend` image beside the backend. Compose installs are unchanged. See
  [Kubernetes](kubernetes.md).
- **Headings in title case.** The **Security & Access** menu section and some 35 card and dialog
  headings that were in sentence case now match the rest.

## 1.2.0-beta.34

- **A new Settings page** ([#597](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/597),
  thanks hawkinslabdev). Settings has its own sidebar, grouped by task (My Account, Access &
  Security, Fleet, Platform), with one panel per page and a section picker on phones. Some
  sections have shorter names: **Users**, **Login Limits**, **DNS Logs**, **Change Control**,
  **General** and **Server Backup**. **Dark Site Mode** is now **Local-Only Mode**. Links to a
  section (`?tab=…`) still work. [Finding pages](navigation.md) shows where each moved.
- **PPPoE subscribers are clients**
  ([Discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507),
  thanks Chillwifi). On a PPPoE concentrator the subscribers have no ARP entries, so none of them
  were clients and all their traffic went to **Unattributed (local)**. Each connected subscriber
  is now a client by user name, shown as **PPPoE**, and their traffic is booked to them. See
  [VPN users](clients.md#vpn-users).

## 1.2.0-beta.33

- **Alert channels per alert type**
  ([Discussion #589](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/589),
  thanks Chillwifi). Beside **Sites**, a channel can take every alert type or only the ones you
  tick, so one bot can serve your team's chat with everything and a customer's chat with just
  devices going offline and tunnels down. See
  [Channels per alert type](alerting.md#channels-per-alert-type).
- **Firmware checks wait for the router's answer**
  ([#586](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/586)). A router slow to
  hear back from MikroTik showed as **Not known** though an update was out. Also in 1.1.19.

## 1.2.0-beta.32

- **Port colors** ([#590](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/590)).
  Above the faceplate on a device's **Ports** tab, choose **Off**, **Tags** or **VLANs** to light
  a strip under each port, like Etherlighting. **VLANs** shows each port's native VLAN, with a
  tick per tagged VLAN; each VLAN has the same color on every device. **Tags** shows port tags:
  named colors you put on ports with **Tags…**, kept in MikroTik Manager and never sent to the
  router. Set per device, off to start with. See [Port colors](devices.md#port-colors).
- **Channel Usage counts every SSID's clients**
  ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85),
  thanks Stanley). An access point with two SSIDs on one radio showed only the first one's
  clients. Also in 1.1.18.
- "Colour" is now spelled "color" throughout, as the rest of MikroTik Manager is in US English.

## 1.2.0-beta.31

- **Change several firewall rules at once**
  ([#591](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/591)). Tick filter rules
  on the **Firewall** tab, then enable, disable, delete, move or comment them together. A move
  keeps their order. Each action is one change under Change Guard, with **Review changes** for
  moves and comments. See [Several firewall rules at once](devices.md#several-firewall-rules-at-once).
- **Add switch VLAN on CRS1xx/2xx switches**
  ([#592](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/592)). On a CRS112 and
  its kin, a new switch chip VLAN had no ports to tick, so it couldn't be saved. Every switch
  port is listed now. Also in 1.1.17.
- **Bridge VLANs on switch-chip devices**
  ([#593](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/593)). **Add VLAN** and
  **Copy from Switch** are back where the switch chip keeps its own VLAN table, with a note that
  the CPU switches them there. Also in 1.1.17.

## 1.2.0-beta.30

- **A new sidebar** ([#588](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/588),
  thanks hawkinslabdev). The same pages, grouped under **Monitor**, **Inventory**,
  **Connectivity**, **Security & Access** and **Operations**. Credentials and Certificates are
  now under Security & Access, and Sites under Inventory. [Finding pages](navigation.md) maps
  every page to its place.
- **Readings on the device Overview charts**
  ([#587](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/587), thanks
  hawkinslabdev). Hover over, tap or arrow through the CPU Load and Memory charts to see each
  five-minute reading and its time. Click a reading to open **Graphs** with that time marked on
  every chart, and click a card's title to open its graph.
- **Alert channels per site**
  ([Discussion #589](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/589)).
  A channel can be limited to chosen sites, so each branch's team gets only its own alerts, for
  example in its own Telegram chat on the same bot. Alerts about the manager as a whole go to
  channels set to every alert. See [Channels per site](alerting.md#channels-per-site).

## 1.2.0-beta.29

- **2 4 6 on the faceplate's top row**
  ([#582](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/582)), with port 1 at the
  bottom left as on MikroTik's switches. Only a few models were drawn that way; now every switch
  is. **top row** in the faceplate header still changes it. Also in 1.1.16.

## 1.2.0-beta.28

- **The switch faceplate is drawn like the unit, scaled to fit**
  ([#582](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/582)). The ports are laid
  out on one line as on the front panel (Ethernet in two rows, 24 over 24 on a 48-port switch,
  then the SFP and QSFP cages) and the whole faceplate shrinks to fit the page instead of
  wrapping. The header shows the size, such as **Fit to width (80%)**. The spacing between ports
  is tighter too. See [Ports and the faceplate](devices.md#ports-and-the-faceplate).
- **CRS354:** the CRS354-48G gets the same built-in layout as the 48P (2 4 6 on top, SFP+ in
  pairs, QSFP+ stacked), and ether49, the management port, is shown on its own under **MGMT**.
- **QSFP cages:** an empty cage is drawn as one port, named Q1, Q2 and so on, rather than four
  lanes; the lanes show once a breakout cable links. The cages share one heading and line up with
  the rows of ports beside them.
- **Port Info shows the port's name and comment**, and its factory name if it was renamed.

## 1.2.0-beta.27

- **Device Overview cards** ([#585](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/585),
  from hawkinslabdev). **CPU Load** and **Memory** show a graph of the last hour (five-minute
  peaks) under the reading, **Uptime** is shorter and shows when the device last booted, and
  **Version** lists RouterOS and RouterBOOT separately.
- **Dashboard card titles open their pages**
  ([#584](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/584), from hawkinslabdev).
  **Top Talkers** opens Traffic, **Activity** opens Events with the same severities ticked, and
  **Connected Clients**, **Devices**, **Mix**, **Locations**, **Capacity & Health**, **Security
  Posture** and **Fleet** open theirs.
- **Create a tag from the tag picker**
  ([#583](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/583), from hawkinslabdev).
  With no tags yet, the device tag picker and the bulk tag bar link to **Settings → Tags** for
  fleet admins.
- **Site Wi-Fi: Networks and Radio settings side by side** on a wide screen, instead of a short
  list above a long card.
- The fixes in 1.1.15: **Not known** on the Firmware page and cancelling a rollout stops a
  download in progress ([#586](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/586)).

## 1.2.0-beta.26

- **A port's VLANs in Port Info**
  ([#582](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/582)). Selecting a
  bridge port now shows, under its link details, whether it's access or trunk, the VLAN untagged
  traffic goes into, and the VLANs it carries tagged, with their names. See
  [Ports and the faceplate](devices.md#ports-and-the-faceplate).
- **Roaming between standalone APs in Site Wi-Fi.** RouterOS hands a client from one AP to
  another (fast roaming, 802.11r; AP suggestions, 802.11k/v) only when one router manages all
  the APs, as CAPsMAN does. For APs that each run on their own, **Radio settings** now has what
  does work: **Disconnect clients with a weak signal** (an access-list rule per network that drops
  a client once when it stays below the level for 10 seconds, so it joins a nearer AP; a client
  that can only hear one AP rejoins it), **Move dual-band clients to 5 GHz**, **2.4 GHz channel:
  spread the APs over 1, 6 and 11**, and **Avoid radar (DFS) channels**. See
  [Roaming](site-wifi.md#roaming).
- **Roaming options in CAPsMAN setup** (wifi package). **Fast roaming (802.11r)** and **Suggest
  a better AP (802.11k/v)**, with the signal to suggest a move at, are on for new setups; **Move
  dual-band clients to 5 GHz** is there to turn on. An existing setup shows what its configuration
  has. Legacy CAPsMAN has none of these and says so. See
  [Roaming between APs](capsman.md#roaming-between-aps).
- **More Site Wi-Fi options for older devices.** Security can be WPA, WPA/WPA2, WPA2, WPA2/WPA3 or
  WPA3 (legacy wireless refuses WPA3), and **Radio settings** sets the channel width per band on
  every AP radio carrying the site's networks. A width a radio can't do is left alone with a note.
- **The radio and SSID editors offer only values RouterOS takes.** The Radios tab and Wireless
  Settings offered widths, bands and modes the wifi or legacy package doesn't have; 80 MHz on a
  2.4 GHz radio was accepted and left it off the air ("no available channels"). Both now list,
  per package and per radio, only what that radio can do, show the configured value rather than
  the running one, and the manager refuses a width or band the radio's own capability list
  doesn't have. A virtual SSID no longer offers a band, frequency or width: RouterOS takes them
  there and ignores them, so the editors say to set them on the radio. Bulk deploy now puts the
  SSID on each matching radio. See [Radios and SSIDs](wireless.md#radios-and-ssids).

## 1.2.0-beta.25

- **Timed changes: a port's VLAN change that changes back by itself**
  ([#580](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/580)). In the port
  editor, tick **Change back at a set time** and pick when. The manager adds a one-time
  scheduler entry and script to the switch, which put back only what the change touched (the
  port's PVID, frame admission and VLAN memberships) at that time, even if the manager is down.
  The new **Timed Changes** page, under Operations, lists them, lets you change the time, cancel
  or change back now, and afterwards checks the port is back as it was. A new **Timed change
  failed** alert says when one didn't run or didn't put everything back. See
  [Timed changes](devices.md#timed-changes).
- **Topology links to RouterOS 6 routers over LLDP**
  ([Discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).
  RouterOS 6 doesn't say which protocol found a neighbour, so every one counted as MNDP, and a
  v6 CPE in router mode (no bridge, so no spanning tree) got no link. A v6 neighbour with
  system capabilities or a system description, which only LLDP fills in, now counts as LLDP.

## 1.2.0-beta.24

- **Sign in a TV or wall screen without typing a password**
  ([#581](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/581)). On the screen,
  choose **Sign in a TV or wall screen** on the sign-in page; it shows a code. In **Settings →
  Users & Roles**, **Pair a display**, enter the code and pick a viewer account. The screen signs
  in read-only, whatever the account's role, and renews its session itself, so it stays signed in.
  The new **Sign out everywhere** button on an account ends every session it has, displays
  included. See [Displays](configuration.md#displays-tv-and-wall-screens).
- **IPv6 rules in Configure Firewall Monitoring**
  ([#565](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/565)). The dialog on
  Firewall Logs only listed the IPv4 filter rules; an **IPv4 / IPv6** switch now picks the table,
  so logging can be turned on for IPv6 rules too.
- **VLANs RouterOS added itself are marked**
  ([#579](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/579)). The **VLANs** tab
  labels a dynamic VLAN with what added it, as WinBox does: **MVRP** for one a neighbour
  registered, **PVID** for one made for a port's PVID.
- **A port can take a VLAN the switch doesn't have yet**
  ([#579](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/579)). With MVRP a VLAN
  only reaches a switch once some port uses it, so the Access and Native VLAN lists couldn't offer
  it. Both now have **Other VLAN ID…**; saving adds the VLAN to the bridge. The port editor also
  showed "{what}" in its native VLAN hint instead of "port" or "bond".
- Dependencies: axios 1.22.0, vite 8.4.1, bullmq 6.7.12, nodemailer 10.6.3, eslint 10.16.0 and
  other small updates (Dependabot #568–#578).

## 1.2.0-beta.23

- **Topology cards no longer land on top of each other.** A card without a place saved by hand
  goes where the layout puts it next to its parent, but nothing checked whether a card arranged
  by hand was already there. Once the map changed (neighbours hidden by **Network gear only**, or
  shown again, or a device added) a card could cover another one exactly, so an access point
  looked missing. Such a card now moves along its row to the nearest free place; cards you
  arranged stay where you put them.
- **Root port lines all flow up.** The moving dashes on a switch's uplink ran from whichever end
  happened to be stored first, so some flowed down, away from the root bridge. They now all
  flow from the switch with the root port towards the root.

## 1.2.0-beta.22

- **Fields you can't change look it.** A locked or disabled field had the same fill as one you
  can type in, so the SSO fields set by `OIDC_*` variables looked editable. It now has no fill, a
  dashed edge and muted text, everywhere in the app; a disabled secondary button fades too and
  no longer lights up on hover.
- A Postgres test's clean-up ran past Jest's 5-second default on slower machines (seen on WSL2
  in [#566](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/566)); it gets the same
  limit as the other Postgres suites.

## 1.2.0-beta.21

- **Site Wi-Fi leaves another MikroTik Manager's SSIDs alone.** With two installs reaching the
  same access points, one's **Apply** took the other's SSIDs for its own deleted networks and
  removed them. The comment on an SSID now carries a mark of the install that made it
  (`mtm-site-wifi:<install>:<id>`), and each install changes, takes over and removes only its own.
  The same SSID run by another install shows **can't** rather than being taken over or doubled.
  SSIDs tagged by earlier betas are claimed when their number is one of the site's networks, and
  their comment is brought up to date on the next apply; others are left alone with a note.
  Apply once in the install that owns the SSIDs to stamp them.
  [Details](site-wifi.md#more-than-one-mikroman).
- **Topology: network gear only.** **Display → Discovered neighbours → Network gear only** leaves
  out the computers, servers, phones, printers and UPSes discovery found over LLDP or CDP, with
  their links, so the map shows switches, routers, access points and modems. One you've linked
  by hand stays; one you've given a type follows it. [Details](topology.md#network-gear-only).
- **Topology: computers that claim more.** A neighbour RouterOS reports as `station-only` is
  labelled a computer, though some PCs and UPS cards announce bridge, access point and router
  too, and a Mac (platform Darwin) is a computer though it advertises bridge and access point.
  They showed as access points or switches.

## 1.2.0-beta.20

- **SSO settings from the environment.** Each SSO setting can come from an `OIDC_*` variable on
  the backend (`OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` or
  `OIDC_CLIENT_SECRET_FILE`, `OIDC_GROUP_ROLE_MAP` and so on), so the setup can live in Git. A set
  variable wins over the UI every time, and its field is locked on the settings page; the secret
  is never written to the database. Invalid values stop the backend at start. With
  `PASSWORD_LOGIN=false`, a new install can be SSO-only from its first start. From
  [@ninjoan](https://github.com/ninjoan) ([#508](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/508),
  [#566](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/566)).
  [Details](sso-oidc.md#settings-from-the-environment).

## 1.2.0-beta.19

- **IS-IS.** IS-IS adjacencies are listed with BGP and OSPF on **Network Services → Routing**,
  raise the **Routing peer down** alert, and are links on the topology map, matched to managed
  devices by MAC. A device's Routing tab has an **IS-IS** sub-tab: instances, interfaces,
  neighbours and the link-state database, each LSP opening to the neighbours and prefixes it
  advertises. Asked for by revellion (#564). [Details](network-services.md#routing).
- **Zones on IPv6 too.** **Also the IPv6 firewall** writes the same zones and matrix to the IPv6
  filter table, with ICMPv6 and DHCPv6 prefix delegation let in and no FastTrack. From revellion
  (#565). [Details](devices.md#ipv6).
- **IPv6 Quick Rules:** Management access and Brute-force protection now work on IPv6.
- **IPv6 login bans:** Ban after failed logins bans IPv6 addresses too, on the IPv6 `mtm-banned` list.
- **Static IPv6 routes** can be added and removed on the Routing tab.
- Zones no longer write the manager's IPv6 address into an IPv4 rule when MikroMan reaches a device
  over IPv6.
- The Dashboard's Locations map is taller.

## 1.2.0-beta.18

- **Bonds: VLANs on the bond, not its members.** The bond is the bridge port, so that's where its
  VLANs go. On the faceplate each bond has its own color, shading its member ports (SFP and QSFP
  too, not only copper), the bond tile and its tags in the port table, with a legend above.
  Configuring a member port says which bond it's in and opens the bond instead of offering VLAN
  settings. The bond's own dialogs, edit and create, have the same access and trunk settings as a
  port; a new bond shows the bridge and VLANs it takes over from its members. The server and the
  VLANs tab refuse a bond member in a VLAN change, naming the bond. [Details](devices.md#bonds).

## 1.2.0-beta.17

- **VPN users as clients.** People connected to a router's VPN server (L2TP, SSTP, OpenVPN,
  PPTP, IPsec road warriors, WireGuard peers on single host addresses) are listed on the Clients
  page with a key icon, named by their VPN user name, with the address the VPN gave them. Their
  traffic is booked to them in Top Talkers instead of to **Unattributed (local)**. The client page
  shows the protocol, where they connected from and since when. Asked for by godlessmind
  (Discussion #486). [Details](clients.md#vpn-users).
- **Trust SSID on the rogue AP card.** If you broadcast your SSIDs from other access points too
  (UniFi next to MikroTik, say), **Trust SSID** lists them as trusted in that site instead of as
  evil twins. The rogue list is grouped by SSID now. [Details](wireless.md#rogue-and-neighbour-aps).
- **Shorter `.env.example` and compose comments**, one line each. Nothing about how they run
  changes. From hawkinslabdev (#557).
- **Commit message conventions** in CONTRIBUTING.md and a new AGENTS.md. From hawkinslabdev (#563).
- **Beta tags on the right commit.** Every beta's git tag pointed at a commit on main, so a
  checkout of a beta tag got the stable code. They're fixed, and new ones are tagged where they
  were built.
- glob 14.0.6 for the test tools (Dependabot).
- Also everything in 1.1.13.

## 1.2.0-beta.16

- **Topology: a router-mode AP's cable to its core router, again.** The rule for devices heard
  through a switch counted every MAC of both devices, so an AP's EoIP tunnel or other port seen
  on a third device could still hide its real cable. Only the two MACs the LLDP frames came from
  count now. From Chillwifi-dev (Discussion #85).
- **Firewall Logs: an interface with "proto" in its name.** A line from an interface called,
  say, `vlan.proto` read the wrong word as the protocol. Found by the fuzz tests.

## 1.2.0-beta.15

- **Site Wi-Fi.** **Wireless → Site Wi-Fi** keeps a list of SSIDs per site (password, band,
  security, optional VLAN) and writes them onto every access point's own radios as ordinary local
  SSIDs, one AP at a time under Change Guard, with **Review changes**. No controller, so Wi-Fi keeps
  working when MikroTik Manager is down, and VLANs work on APs whose bridge filters VLANs, which
  CAPsMAN can't do. [Details](site-wifi.md).
- **Channel Usage, without the red.** Overlap between neighbouring APs was drawn in red as if
  something were broken. The card now lists each AP's channels per band, and shows the channel
  plan as a grid of channels by width, each block as wide as its channel (as UniFi draws it),
  DFS channels hatched. Overlap is said in plain words, with a tip for 2.4 GHz at 40 MHz.
- **Band of a virtual SSID.** An SSID made without a band of its own (as Site Wi-Fi makes them)
  showed no band on Radios & SSIDs; it shows its radio's now.
- **IPsec setup on a big address list.** The plan read its three address lists with three
  queries, so a router with a 20,000-entry blocklist went through it three times. One query now,
  and the log says how long the lists took apart from the rest. From Stanley (Discussion #85).
- **Topology: a router-mode AP's cable to its core router.** beta.12's rule for devices heard
  through a switch could count a MAC heard over Wi-Fi as a switch port, and hide a real cable.
  Only wired sightings count now. From Chillwifi-dev (Discussion #85).
- Also everything in 1.1.12: the CAPsMAN wizard's country, and rogue APs from old scans.

## 1.2.0-beta.14

- **Maps keep still.** The dashboard map was rebuilt every time the device list refreshed (every
  30 seconds, and on each status change), so it reloaded and lost any pan or zoom; the Sites map
  did the same whenever the page changed. Both are made once now: pins update in place, and
  the view moves only when a pin does.

## 1.2.0-beta.13

- **Usage statistics question.** Closing it without answering now asks again at the next
  update; only **No thanks** holds for the release line. If what's sent ever changes, everyone
  who answered is asked again, with the new report to look at. [Details](telemetry.md).
- **IPsec setup on slow routers.** The plan reads both routers at the same time, and the page
  now waits up to almost five minutes for it instead of one. From Stanley (Discussion #85).
- **"MikroTik Manager was updated" notice.** A page loaded before an upgrade now says so, with a
  **Reload** button, instead of quietly running the old version against the new server (which
  showed the new Port congestion alert as a raw key). If reloading doesn't help, it says the web
  container wasn't updated. Topology viewer screens reload themselves. From Chillwifi-dev
  (Discussion #85).

## 1.2.0-beta.12

- **Support files.** **Operations → Support Files** reads a RouterOS support file (supout.rif)
  in your browser, without sending it anywhere: its sections, with search across all of them. Or
  make one on a device (RouterOS 7.13 or later) and open it in one step; it's removed from the
  device once read. [Details](support-files.md) (#483).
- **Ban after failed logins.** **Security → Ban after failed logins** works like fail2ban from
  the failed logins RouterOS logs (SSH, WinBox, WebFig, API, FTP, Telnet): enough from one address
  bans it on the device, its site or every device, through the Brute-force protection preset's
  list. Off by default. [Details](devices.md#ban-after-failed-logins) (#405).
- **Restore part of a backup, past what already exists.** Restoring (Backups, or rollback in
  Config History) can now restore only the sections you tick, with disks and board settings
  unticked by default, and **Skip what already exists**: each command runs on its own, so what's
  already there (or a disk partition the hardware won't take) is skipped and listed, and the
  rest still runs. It adds back what was deleted without adding a second copy of a firewall rule
  or route. From [@pglusenko](https://github.com/pglusenko) ([#560](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/560), [#561](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/561)). [Details](backups.md#restoring).
- **Port congestion apart from bad frames.** Receive overflow (a full receive buffer) no longer
  counts as bad frames in **Interface errors**; a new **Port congestion** alert (off by default)
  covers it, with advice about traffic rather than the optic and cable. From Chillwifi-dev
  (Discussion #85).
- **No LLDP link between siblings.** Two devices on the same switch that hear each other's LLDP
  over a management VLAN are no longer drawn as cabled to each other, when a managed switch sees
  them on two of its ports. From Chillwifi-dev (Discussion #85).
- **IPsec setup on routers with long address lists.** Its read of the router gets two minutes
  instead of 30 seconds; a 20,000-entry list timed it out. From Stanley (Discussion #85).
- **Fewer logins on switches** (#461), as in 1.1.10.

## 1.2.0-beta.11

- **Anonymous usage statistics (opt-in).** **Settings → General → Anonymous usage statistics**
  sends a daily report of the version and how many devices, sites and clients the install has,
  with a random id, so we can see how MikroTik Manager is used. Off unless a fleet admin turns it
  on; **Show what's sent** displays the report exactly. Stable releases ask once per release
  line; betas never ask. [Details](telemetry.md).
- **Traffic by Application.** The Traffic page names the service behind the traffic (YouTube,
  Netflix, Zoom, Steam, Microsoft 365 and over 50 others) from the names clients looked up and
  who owns each address, with who's using each and where it goes. What doesn't match is listed
  by owner. Device pages show their top applications too. Best effort: RouterOS can't see inside
  connections. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#524](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/524)). [Details](traffic.md#applications).
- **Topology viewer role.** An account that sees the topology map and nothing else: names and
  status only, read-only, nothing to open, enforced by the server. For NOC screens and showing
  customers their network. From Chillwifi-dev (Discussion #85). [Details](topology.md#topology-viewer-accounts).
- **Alert dependencies.** A device behind one that's down (the site's router, a switch, a
  tunnel's far end) isn't alerted on its own; the device that went down says how many are behind
  it. Missed polls in the first 3 minutes after the manager starts aren't counted. From
  Chillwifi-dev (Discussion #507). [Details](alerting.md#devices-behind-one-thats-down).
- **Edit device** can remove a separate SSH login again: emptying the SSH username now clears it
  and its password, and SSH uses the API login. Also in 1.1.9.

## 1.2.0-beta.10

- **Change a device's password.** **Password** on a device's page, or **Change device password…**
  for the devices selected in the list, changes the password of the RouterOS user MikroTik
  Manager logs in as, on the devices themselves, and saves it. Each device is logged in to with
  the new password before it is saved; if that fails, the device gets its old password back.
  With **Generate** and **Review changes**. Changing it with Commands used to be undone by
  Change Guard.
- **Block a client.** On a client's page, for 1 hour, 1 day, 1 week or until unblocked: a raw
  drop on its router and a reject in every access point's (or CAPsMAN controller's) access list,
  then it is disconnected. Timed blocks are lifted by MikroTik Manager; blocked clients are
  listed at the top of the Clients page.
- **Client IPs from a gateway that isn't a MikroTik.** **Sites → Client IP sources** reads a
  firewall's ARP table over SNMP (v2c or v3) every five minutes and fills in the addresses of
  the site's clients no MikroTik reports. **Test** says how many it would fill first. The Clients
  page points there when many clients have no address.
- **Fewer config snapshot logins.** The scheduled snapshot exports over SSH, which showed in the
  device's log every hour. It now exports only after the device logs a configuration change, and
  at least once a day; **Settings → General → Only after a logged change** turns that off.
  From [@prpr19xx](https://github.com/prpr19xx) ([#461](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/461)).
- **Protocols, not Applications.** Traffic classifies by port and protocol (RouterOS has no
  deep packet inspection), so the device page's **Top protocols** and the Traffic page's
  **Traffic by Protocol** say so. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#524](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/524)).

## 1.2.0-beta.9

- **Back To Home.** **Network Services → Back To Home** turns on MikroTik's own remote-access
  VPN on every device that can run it (ARM, ARM64 or TILE, RouterOS 7.12 or later) and manages
  its users, with each user's client config and QR for the roles that may see device secrets.
  Turning it off revokes every user, and the page says so first. WireGuard and Back To Home pages
  filter devices by status. From [@Lithiuhm](https://github.com/Lithiuhm) ([#554](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/554)).
- **SSO: when the identity provider moves.** After its address changes, Settings → SSO / OIDC
  lists the accounts still on the old one and moves them, each keeping its role and sites. A
  sign-in from a provider that moved says so instead of failing in general or making a second
  account. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#559](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/559)).
- **DHCP leases.** **IPv4 Leases** has **All**, **Static** and **Dynamic** at the top, remembered
  in your browser, and the IPv6 bindings follow it. A client's page shows its lease next to its
  address, with **Make static** for a dynamic one. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#555](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/555)).
- **Shorter `.env.example` and compose file.** Grouped into required and optional settings, a
  line or two each, with the details in the docs. The configuration they make is the same as
  before. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#557](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/557)).
- The RouterOS 6 configuration fix: the same as 1.1.8 below.

## 1.2.0-beta.8

- **Site-to-site IPsec.** **Tunnels & PPP** sets up an IKEv2 tunnel between two sites' networks:
  two devices in MikroTik Manager, or one and a device elsewhere, whose settings you get to enter
  by hand. Policy-based works through NAT; route-based runs GRE over IPsec with one or two links,
  and the second link's routes take over by themselves when the first goes down. DH group 19 and
  AES-256-GCM by default, the firewall opened only where needed, each end applied on its own
  under Change Guard. From [@ronchan44](https://github.com/ronchan44) ([#469](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/469)).
- **ZeroTier.** **Tunnels & PPP** puts routers on one ZeroTier network, hosted by one of them
  (RouterOS's own controller, with fixed addresses and, if you like, each site's LANs routed
  through it) or by ZeroTier Central. Each router is checked first, and the package installed
  where there's room for it. ZeroTier networks also show in the tunnel list and raise **Tunnel
  down**. From [@ronchan44](https://github.com/ronchan44) ([#465](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/465)).
- **Guest WiFi through CAPsMAN.** On a CAPsMAN controller, the guest SSID goes to every AP that
  joins it: tunnelled back to the controller on legacy CAPsMAN, on a VLAN on wifi CAPsMAN.
  Removing a guest network now takes its guest SSID with it. Each portal can show RouterOS's
  login page or MikroTik Manager's. From [@ronchan44](https://github.com/ronchan44) ([#517](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/517)).
- **VRFs.** The **Routing** tab's **VRFs** adds, changes and removes VRFs, always above `main`,
  and never with the interface MikroTik Manager reaches the router on. **IPv4 Routes** can resolve
  a gateway in another VRF, which leaks the route, and **Route leaks** lists the ones that do.
  From [@ronchan44](https://github.com/ronchan44) ([#484](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/484)).
- **Routing filters from fields.** **Route Filters** builds RouterOS 7 filter rules from
  RouterOS 6-style fields (match, then set and accept, reject or jump), shows the rules chain by
  chain with what uses each chain, and moves, turns off, edits and removes them under Change
  Guard. Any other rule is edited as text. From [@ronchan44](https://github.com/ronchan44) ([#544](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/544)).
- **Export tab.** Each device's **Export** tab downloads its configuration a section at a time
  (interfaces, firewall, DHCP server, address lists and so on) as `.rsc` files, from a Config
  History snapshot, so no passwords or keys. From [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#550](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/550)).
- **New client alert.** A **New client** alert (off by default) names a client the first time
  it's seen on the network, once, and only from the devices you choose. More than ten at once
  arrive as one alert. From [@hawkinslabdev](https://github.com/hawkinslabdev) ([#549](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/549)).
- **The DHCP server follows the bridge.** When an address edit moves an interface to a new
  subnet and it has a DHCP server, the card offers to move the server's network, gateway, DNS
  and pool with it. From [@ronchan44](https://github.com/ronchan44) ([#466](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/466)).

## 1.2.0-beta.7

- **DHCP: make a dynamic lease static.** The DHCP page's IPv4 list has **Show dynamic leases**,
  each with **Make static**, and IPv6 bindings have it too. So does the dynamic-lease warning in
  a client's **Address lists** window, which used to send you elsewhere to do it. From
  [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#555](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/555)).
- **Limit this client goes on the router.** The bandwidth queue used to go on the device the
  client is connected to, usually an access point or switch, where a router's FastTrack means
  it does nothing. It now defaults to the router the client goes through, and you can pick
  another device, with a warning if it isn't a router. If the client's address is a dynamic
  lease, the form says the limit would stay behind when the address changes, and offers
  **Make static**.
- Dependency updates: the same as 1.1.7 below.

## 1.2.0-beta.6

- **Top bar: an account menu.** Your username opens **My Account** (password and two-factor)
  and **Sign out**, with the theme switch and Docs beside it, and the search box fits a narrow
  phone. From [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#548](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/548)).
- **Config History: download a snapshot** as an `.rsc` file, from the icon in its row. A
  snapshot holding passwords and keys is for admins only, as on the Backups page. From
  [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#551](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/551)).
- **Spanning Tree card: no warning for standalone bridges.** A bridge alone in its tree with no
  port leading to another managed device, such as a router-mode device's LAN with management
  on a port outside the bridge, is listed under **Standalone** and no longer raises the
  separate-trees or lowest-MAC warnings. Trees are counted per site, so two sites in view no
  longer raise it either. Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev)
  ([Discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).
- Top Talkers without NetFlow, the WireGuard stale alert and the DHCP confirmations: the same
  fixes as 1.1.6 below.

## 1.2.0-beta.5

- **Clients keep their names everywhere**, the same fix as 1.1.5 below.

## 1.2.0-beta.4

- **Traffic: a router's own internet traffic is left out behind an ISP modem**, the same fix as
  1.1.4 below (Discussion #486).

## 1.2.0-beta.3

- **Security:** engine.io 6.6.13 and cross-spawn 7.1.2, the same fixes as 1.1.3 below.
- **Firmware: search and pick by site**
  ([#523](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/523)). A filter above the
  table matches name, address, site, model, identity, type, version or tag. With devices in more
  than one site, the table is grouped by site, with a checkbox that adds a site's shown devices
  as the next wave. **Select all updatable** and the tag chips only pick devices the table shows,
  and a line says when selected devices are hidden by the filter. Thanks to
  [@eskyuu](https://github.com/eskyuu) ([Firmware](firmware.md)).
- **Dark maps**
  ([#539](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/539)): in dark mode the
  street maps, their zoom buttons and popups are dark too, on the Dashboard, Sites and a
  device's page. Thanks to [@hawkinslabdev](https://github.com/hawkinslabdev).
- **PPP sessions on Graphs**
  ([#545](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/545)). The
  interface a PPP server adds for each connected client (`<pppoe-user>` and the like) no longer
  fills the Interfaces picker: **Show PPP sessions (N)** lists them, with a filter, 200 at a
  time. A session is also no longer picked as one of the busiest, since its traffic is already
  counted on the port it arrives on ([Devices](devices.md)).
- **Port chart in bps with Rate**
  ([D546](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/546)): until you
  choose B/s or bps on a port's throughput chart, it follows **Settings → Appearance → Traffic
  graphs**, bps with Rate ([Configuration](configuration.md)).
- Bulk Commands and maintenance windows always show the device search, not only past 10 devices,
  and it matches site, identity and type as well.

## 1.2.0-beta.2

- **Link speed drop alert**, from a request in
  [D85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85). Each port
  remembers its usual speed, the fastest it has linked at, and an alert fires when it links
  slower (a 1G uplink at 100M) or at half duplex: usually a damaged cable, connector or PoE
  injector. Off by default in **Settings → Alerting**, with a cooldown per port. A port that
  stays slower for 30 days takes that speed as its new usual
  ([Alerting](alerting.md)).
- **Top traffic on device pages**
  ([#524](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/524)): a card on the
  Overview tab with the five busiest clients and apps over 1h, 24h or 7d. A router shows its
  site's traffic; a switch or AP shows the clients plugged into it. It needs NetFlow
  ([Traffic](traffic.md)).
- **Topology makes room**
  ([#522](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/522)): opening a hosts
  or clients chip moves the cards in its way aside instead of drawing on top of them
  ([Topology](topology.md)).
- **Firewall Logs remembers its filters**
  ([#489](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/489)), with a
  **Reset filters** button and a **Custom…** period with From and To times
  ([Firewall Logs](firewall-events.md)).
- **Bridges:** an **ARP** mode on each bridge
  ([#485](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/485)), and **Trusted**
  and **Horizon** on bridge ports
  ([#506](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/506)), both through
  Review changes ([Devices](devices.md)).
- **Firmware rollouts show download progress**
  ([#503](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/503)): a bar with the
  MiB downloaded so far for each device ([Firmware](firmware.md)).
- **Fewer logins** ([#461](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/461)):
  with kept sessions on, Config Health and config snapshots reuse the slow lane's session
  instead of logging in again ([Scaling](scaling.md)).
- **Gentler start-up**
  ([D507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)): after a
  restart or for a new device, each device's first polls are spread over the first minute
  instead of all landing in the same second, which small units such as an SXTsq felt.
- **Reverse DNS names**
  ([D486](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/486)):
  **Enable reverse DNS** now works through every client without a name; it kept retrying the
  same first 50. Addresses with no name wait six hours before the next try
  ([Clients](clients.md)).
- **A client's page names the device it is connected to**, linked, above the port.
- **Compact rows.** Lists and tables are tighter, with short values such as device names kept
  on one line, so more rows fit. **Settings → Appearance → Row spacing → Comfortable** brings
  back the spacing from before ([Configuration](configuration.md)).
- **Clean up adoption**, a button beside Discovered Devices for fleet-wide operators and admins,
  removes temporary addresses a failed adoption left behind ([Adoption](adoption.md)).
- The port throughput chart can show bytes or bits per second
  ([#488](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/488)).
- The Dashboard's **Connected Clients** bars show each time slot's peak, with its low on hover,
  and refresh every 30 seconds ([Sites](sites.md)).

**Database:** two small additions made on start-up, no action needed: download progress columns
on firmware rollouts, and each port's usual link speed.

## 1.2.0-beta.1

Groundwork for running the manager on Kubernetes and behind your own HTTPS proxy, from
[@judahrand](https://github.com/judahrand)
([#508](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/508)).

- **`TLS_MODE=http`** serves the app over plain HTTP only, for a reverse proxy or gateway that
  handles all HTTPS. nginx starts without a certificate, and **Settings → Certificate** points
  you to the proxy. `TLS_MODE=proxy` is unchanged: HTTP for the proxy, and HTTPS with the
  manager's own certificate ([Behind a reverse proxy](configuration.md#behind-a-reverse-proxy),
  [#509](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/509)).
- **`BACKEND_UPSTREAM`** sets the backend address nginx sends the API and live updates to.
  Unset or empty, it stays `backend:3001`
  ([#509](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/509)).
- **A first admin password of your own.** On a new install, `INITIAL_ADMIN_PASSWORD` or
  `INITIAL_ADMIN_PASSWORD_FILE` (a mounted secret) creates the admin account with that
  password, so there's no admin/admin step. It's read only when there are no accounts yet
  ([First login](configuration.md#first-login),
  [#510](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/510)).
- nginx's rules for the web pages now live in one file that a Kubernetes image can share. Static
  files are cached with a single `immutable` header, and nginx answers `/health`
  ([#512](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/512)).
- **A tidier sidebar**, from [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#541](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/541)): the current
  page is shown by its highlight alone, section labels are in sentence case, the footer shows
  one line such as **12 of 12 devices online** (its dot turns amber when a device is down), and
  the collapse button sits beside **Settings**.
- The fix in [1.1.2](#112): on Bulk Commands, **All** and the tag chips select only the devices
  the search shows.
- Dependency updates.

# MikroTik Manager 1.1

Released on Monday 30 November 2026, after 75 betas and 19 release candidates (1.1.0-rc.1 to
rc.19). 1.1 ended with 1.1.54 when 1.2.0 was released on 2 January 2027: it gets no more updates,
security fixes included ([Upgrading from 1.1](#upgrading-from-11)).

1.0 ended with 1.0.46: it gets no more updates, security fixes included, so update to 1.1
([Upgrading from 1.0](#upgrading-from-10)).

## 1.1.54

- **CVEs already fixed in a device's own release line no longer show as open.** A router on 7.24.8 could still be marked for CVEs
  that 7.24.6 to 7.24.8 fixed, because the manager hadn't read the 7.24 release notes yet, and never did if 7.24.8 was the newest
  release it knew of. It now always reads the notes for the release line a device runs, within an hour of an update or of the
  device changing version
  ([#769](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/769), found by eskyuu).
- **Small devices can update from the package mirror again.** A device that downloads into memory had to keep 32 MB free
  besides the packages, which a cAP ac with 128 MB often can't. It's now 15% of the device's memory, and at least 16 MB
  (Discussion [#85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85), reported by Toryius).

Updating changes nothing in the database.

## 1.1.53

- **Accounts limited to some sites no longer see the names of devices in other sites** in four more places: the MLAG page,
  Wi-Fi channel usage, the dashboard's insights and a device's config health. They now show the MAC address, or say "in
  another site". Low severity; it only matters if you use site-limited accounts, and your sites share a network or a CAPsMAN
  controller ([GHSA-xgq8-379q-5c6m](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-xgq8-379q-5c6m), reported by ajnadox).

A device's config health finding about its spanning-tree root is reworded at its next audit. Updating changes nothing in the
database.

## 1.1.52

1.1.51 was never published: new advisories for a library came out before its images were built, so it failed our
checks. This release brings its changes too, listed below.

- **Nobody can use up the server's memory through the live updates connection.** It opens before the manager checks
  the login, so anyone who could reach the web page could make the server hold on to memory until it ran out. A bug that could
  crash it is fixed as well. Both were in the `ws` library, updated to 8.23.4
  ([GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234),
  [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr)).

Updating changes nothing in the database.

## 1.1.51

- **Accounts limited to some sites no longer see the names of devices in other sites** in four places. User Manager's
  RADIUS clients and package servers leave those devices out, and the warnings before disconnecting a PPP session or a Wi-Fi client
  that is a managed device still appear, without its name. Low severity; it only matters if you use site-limited
  accounts ([GHSA-cgwm-mqj7-837c](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-cgwm-mqj7-837c),
  reported by ajnadox).
- **The right device is named when sites reuse the same addresses.** User Manager's RADIUS clients and the PPP warning now
  look for a device in the same site first.

Updating changes nothing in the database.

## 1.1.50

- **Changes on a slow device no longer show an error while they go through.** Many device changes, such as logging for a
  firewall rule, NAT, VLANs and routes, gave up after 30 seconds, though checking, applying and verifying can take longer.
  They now wait up to 4 minutes. From Discussion #85, reported by trackersoft.
- **A device no longer stays busy after the browser gives up on a change.** Closing the tab or timing out part-way let a second
  change start beside the first, and could then refuse every change to that device for 10 minutes. The device is now
  held until the change has finished, then freed.

Updating changes nothing in the database.

## 1.1.49

- **Long-term releases aren't marked for CVEs they already fixed.** MikroTik often fixes the same CVE in both lines,
  but only the newer one was read, so 7.24.8 showed CVEs that 7.24.7 had fixed and was told to go to 7.25.2. Each device
  is now checked against its own line first. A CVE that MikroTik names only in a newer line still shows
  ([security](security.md#routeros-vulnerabilities)).
  From #764, reported by cybr4nx.
- **Stable releases aren't cleared by a long-term fix.** 7.25.1 could show no CVEs because the older 7.24.7 had the
  fix, when stable only got it in 7.25.2. **Some devices may show CVEs they didn't before**, and the CVE alert can fire for them.

Both take full effect at the next daily check, or when you choose **Check now** on the Security page. Updating changes
nothing in the database.

## 1.1.48

- **A failed update check no longer counts as an available update.** When a device had no latest version to report, any
  error with the word "available" in it, such as "no DNS server available", showed as an update and could send an alert.
  It now shows **Not known** ([firmware](firmware.md),
  [#758](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/758), by nedetm).

Updating changes nothing in the database.

## 1.1.47

- **`www` with WebFig and the REST API off is no longer a finding** on the Security tab. A router that
  keeps port 80 open just to renew a certificate was marked down for it ([security](security.md#webfig-over-https)).
  From #736, reported by ronchan44.
- **The port table keeps each kind of port together**: Ethernet, SFP, combo, SFP+, SFP28, then QSFP. Before, they
  were mixed by number. A combo port linked on copper says **copper** instead of **empty cage**
  ([#747](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/747), by nedetm).

Updating changes nothing in the database.

## 1.1.46

- **The Dashboard no longer counts muted findings.** Its Security Posture card left them out of the
  score but still counted them as high-severity findings (#726, reported by ronchan44).

Updating changes nothing in the database.

## 1.1.45

- **A platform backup that fails part-way no longer causes other errors.** On a full disk, for
  example, one of the manager's database connections was left unable to write, so some changes failed
  until a restart.

Updating changes nothing in the database.

## 1.1.44

A round of fixes from a security review of our own, and three from ajnadox. Please update,
especially if you give people operator or viewer accounts.

- **Security: a saved password no longer follows a device to another port.** An operator could
  change a device's API or SSH port without its password, and the saved one was sent there. With a
  port forward on the router, that could be a machine of their own. Changing a port, or turning
  API-SSL off, now asks for the password, as changing the address already did. A fleet admin can
  still do it with the saved one.
- **Security: a long command can't stall the manager.** Any signed-in account, viewers included,
  could send a very long command preview and hold up the whole server while it was checked. The
  check is quick now, and a command is limited to 100,000 characters.
- **A new encryption key now covers every saved secret.** DNS server passwords and the AI
  Connections client secret stayed under the old key, while the settings page said the old one could
  be retired. They now move with the rest. If you retired a key before this version, open those two
  settings and enter the secrets again.
- **A quick firewall preset no longer skips its final drop rule**
  ([#724](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/724), by ajnadox). If the router had a drop rule that
  only worked at some hours, or only for some packets, the preset counted it as already there and
  left the router open the rest of the time. If you used **Input Basics** or another preset on a
  router that already had rules, check that it ends with a full drop.
- **A cut-off backup or restore is reported as one.** If the connection closed in the middle of an
  export, the half that had arrived was saved as a good backup. If it closed during a restore, the
  manager said nothing was changed and cancelled the automatic undo.
- **A DNS server that stops in the middle of an answer** no longer stops the reading of all of them
  until a restart.
- **The Clients page is much faster with many devices** ([#723](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/723), by ajnadox). With 300
  devices it could take over 20 seconds or fail.
- **The limit on changes is counted per user** ([#728](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/728), by ajnadox). Everyone behind one
  address used to share 120 changes a minute.
- **Guest Wi-Fi setup** checks the gateway and pool addresses before it changes anything, and is
  undone if a later step fails. Before, it could leave the guest SSID up without its login page.
- The **Sessions** page names a client as its own site knows it, not by the name it has in another
  site.
- A bandwidth test that can't clean up its temporary user right away now tries again.
- Long repeating maintenance windows no longer slow the manager down.

Updating changes nothing in the database.

## 1.1.43

- **Security: a saved login no longer follows a changed address.** An admin with access to the whole
  fleet could point a backup destination at another server, leave the password empty and press
  **Test**, and the saved password was sent there. The single sign-on and AI Connections client
  secrets had the same gap when the issuer changed. All three now ask for the password, key or
  secret again. Thanks to ajnadox for reporting the backup destination privately.

Updating changes nothing in the database, and logins already saved keep working.

## 1.1.42

- **Security: the bandwidth test no longer uses a device's saved login.** A test between two devices
  sent the target's RouterOS login to the device the test ran from. It now signs in with a
  temporary user that can only run the test and is removed afterwards. If the target's saved login
  isn't allowed to add users (it lacks the `policy` permission), the test says so; see
  [The RouterOS login the manager uses](devices.md#the-routeros-login-the-manager-uses).
- A bandwidth test that can't connect or sign in to the target now shows an error, not a result of
  0 Mbps.

Updating changes nothing in the database.

## 1.1.41

- **Security: the bandwidth test now checks both devices.** On an install with several sites, an
  operator or admin of one site could run a bandwidth test against a device in another site. That
  briefly changed the other device's bandwidth server settings, and could show them its RouterOS
  login. The test now needs access to both devices. Installs where every account can see every site
  aren't affected. Thanks to Ugur Celik (ucsurf) for reporting it privately.

If you give accounts access to single sites, please update.

Updating changes nothing in the database.

## 1.1.40

- Updated `axios`, the package the web interface makes its requests with, which had a known flaw. It
  only affects a setup the manager doesn't use, so nothing here was exposed.

Updating changes nothing in the database.

## 1.1.39

- **A Wi-Fi client keeps its history after it goes offline**
  ([#712](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/712), thanks ebs-10). Once a phone or laptop left, its page often called it a
  wired client and hid its roaming, signal and traffic. They now stay, and the connection path
  shows the access point it was last on, marked as its last one. For a client that was already
  offline when you updated, this may only start once it has been back on Wi-Fi.

Updating adds one column to the clients table.

## 1.1.38

- **Change Guard waits for a change to take effect before calling it safe.** RouterOS answers a
  firewall change up to half a second before it acts on it, and the check that the manager can still
  reach the router could run in that gap. A change that locks the manager out could then be kept
  instead of undone. It now waits a second and a half first, so guarded changes take that much
  longer.
- **No false lockout warning when turning on VLAN filtering**
  ([#704](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/704), thanks ebs-10). While filtering is off, RouterOS lists each VLAN's active
  ports as empty, and Change Guard took that to mean the bridge and the uplink weren't in the
  management VLAN. It now goes by the ports you've configured, and still warns when one is missing.
- **Older access points set to choose their own channel show up in Channel Usage**
  ([#706](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/706), thanks ebs-10). On the older wireless package, a radio with its frequency set
  to `auto` was left out. The channel it's using is now read from the radio.
- **Adoption accepts a reset device named after its product**
  ([#702](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/702), thanks ebs-10). A factory-reset hAP ac calls itself `hAP`, not `MikroTik`,
  so adoption refused it until it was renamed.
- **A device that's gone no longer stays online until its DHCP lease ends**
  ([#703](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/703), thanks ebs-10). This happened when the DHCP server is set to add ARP entries
  for its leases. A laptop's unplugged USB adapter could stay online, and on the topology map, for
  up to a day. It now goes offline once it's clearly late renewing its lease.
- Updated three packages with known flaws: `hono`, `semver` and `postcss-selector-parser`. The
  flaw in `hono` is in a part the manager doesn't use, and the other two are only build tools.

Updating changes nothing in the database.

## 1.1.37

- **The Clients page loads on sites with many VLANs**
  ([#697](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/697), thanks
  ronchan44). It still stopped after 25 seconds on some sites, even small ones. To place each
  client, the page needs the list of ports between your devices, and on those sites Postgres
  worked that list out again for every client. It's now worked out once: a test site with 5
  switches and 6,000 online clients went from over 25 seconds to under a second. The topology
  map with clients shown did the same with no time limit, and is fixed too.

Updating changes nothing in the database.

## 1.1.36

- **Backups of many devices no longer overload a small server.** Scheduled backups started every
  online device at the same moment, and **Backup all** ran 8 at once. On a Raspberry Pi, or where
  RADIUS checks each login, SSH logins timed out on devices that back up fine on their own. Both
  now back up 4 devices at a time, and **Settings → General → Backups at Once** changes
  it from 1 (one after another) to 20. A device that times out is tried once more after the
  others. See [Backing up every device](backups.md#backing-up-every-device).
- **Backup all shows its progress**, and a run that takes more than 3 minutes no longer shows an
  error while it's still going.

Updating adds one setting (`backup_concurrency`, 4).

## 1.1.35

- **The Clients page loads fast on a large site**
  ([#697](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/697), thanks
  ronchan44). Today's traffic was added to the list in a way that took seconds per thousand
  clients, past the 30-second limit on a small host, and each refresh started another copy
  until every core was busy. On a test site with 6,000 online clients the list went from
  3.5 to under half a second, and a list that takes longer than 25 seconds is stopped with a
  message.
- **A Sessions search that fails says so**
  ([#684](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/684), thanks ebs-10).
  A search that timed out showed "No sessions found", and kept running in the database. It now
  stops after 25 seconds and shows why.

Updating changes nothing in the database.

## 1.1.34

- **The dashboard shows the right update command**
  ([#699](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/699), thanks
  ronchan44). It said `docker compose pull && docker compose up -d` for every install. That
  only works if your compose file uses the published images and is named
  `docker-compose.yml`. From a git checkout, `pull` skips backend and nginx because they're
  built locally, so nothing changed. It now shows both commands:
    - published images:
      `docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d`
    - from source: `git pull && docker compose up -d --build backend nginx`

Updating changes nothing in the database.

## 1.1.33

- **Check all for updates now checks RouterBOOT too.** It only looked at RouterOS, so a device
  whose RouterBOOT was behind didn't show it until something else read the device. The
  RouterBOOT status is also read again after a RouterOS upgrade.
- **A new major RouterOS version needs your OK.** If the update channel offers a device a new
  major version (RouterOS 7 to 8, for example), a rollout now skips that device unless you tick
  **Allow major upgrades**, and the Firmware page names the devices it affects. Updating a
  single device from its Firmware tab asks you to confirm first.

Updating adds one column to the firmware rollouts table, nothing else.

## 1.1.32

- **A CHR no longer gets the hardware offload warning**
  ([#673](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/673), thanks
  ddavehauser). RouterOS turns hardware offload on for every bridge port by default, even on a
  device with no switch chip, so Config Health asked a CHR with two bridges to move one to
  software. The check now runs only on a device with one switch chip.
- **Devices that go offline on purpose stay out of the dashboard**
  ([#672](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/672), thanks
  ddavehauser). A device marked as expected to go offline at times no longer shows in Things to
  Handle or recent outages while it's off, unless it's been off longer than its alert time.
  Availability over 30 days leaves those devices out, and its tooltip says how many.
- **Apply to all sends the Enable SNMP switch as shown**
  ([#667](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/667), thanks
  ronchan44). The form shows the picked device's settings, and only fields you changed were
  sent, so devices with SNMP off got the contact and location but stayed off. When the devices
  differ, the switch is now sent too, and the confirmation says how many it changes.
- **The DHCP server warning only counts servers in the same site**
  ([#669](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/669), thanks ebs-10).
  With several sites, every site's DHCP servers counted as a second server on your network.

Updating changes nothing in the database.

## 1.1.31

- **A hand-drawn link on the map can only be deleted in Connect Mode**
  ([#663](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/663), thanks ebs-10).
  Its × showed, and worked, all the time, so a stray click removed it.
- **A peer link that's down no longer makes every VLAN look missing on MLAG.** The check read
  the ports RouterOS lists as active, which leave out a port that's down; it now reads the
  configured ones. A bond without its LACP partner no longer hides its VLANs either.

Updating changes nothing in the database.

## 1.1.30

Security fixes from a review of 1.2, where they shipped in 1.2.0-beta.65.

- **Security fixes:**
    - Accounts that can't see command output no longer see the command either, nor a run or
      schedule name made from it, nor device errors that echo it: a command can hold a password.
    - DHCP servers, pools and leases take only known settings, and no script settings.
    - Logouts, used 2FA codes and the 2FA lockout are kept in Postgres, so they hold while Redis
      is down. A sign-in waiting for its 2FA code ends when the password is changed, sessions
      are ended or 2FA is set up again.
    - An open terminal or Torch closes when the account loses access to that device.
    - How much a device's reply can fill memory is capped.
- **Fixes:**
    - A CAPsMAN setup that stops half-way keeps the automatic revert armed.
    - Configuration backups include command schedules, firewall zones and DNS sources, and a
      package mirror's login is re-encrypted on restore.

Updating adds one table and three columns, nothing else. Anyone halfway through a 2FA sign-in
when the server restarts signs in again, and a logout now says so if it couldn't be recorded.

## 1.1.29

- **Clients behind a chain of switches land on the right port**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10).
  When switches only hear each other on a management VLAN, their uplinks looked like access
  ports, so each switch along the chain claimed the client and it jumped between them. A port
  where a switch learns another managed device's MAC now counts as an uplink.
- **The map shows a client's current address.** It took the address from the switch that
  places the client, which can keep an old one; it now uses the same address as the Clients page.
- **The right ARP entry wins when a MAC answers on several subnets.** A reachable entry, one in
  the interface's own subnet, and the lease seen most recently now come before a permanent
  leftover or a Docker bridge's 172.17.0.1.

## 1.1.28

- **The topology map's arrangement saves with By VLAN on.** A VLAN chip's name has spaces in it,
  and the server refused the whole save while one was on screen, so cards moved then went back
  on the next visit.

## 1.1.27

- **A client that moved to another subnet shows at its current address and port**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10). A client with a DHCP reservation in two subnets keeps
  both leases bound until the old one expires, and a switch keeps the old VLAN's host table
  entry until it ages out. Clients and the map took whichever came last in each list, so a
  moved client could show its old address for the rest of the lease, and sit on its old port or
  on a switch's uplink. They now use the lease the router has live in ARP (else the one seen
  most recently), and the host table entry in the VLAN the client is live in.

## 1.1.26

- **The map puts clients on the same device as the Clients page**
  ([#646](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/646), thanks ebs-10). A client seen by several devices could sit under a
  downstream switch on the map while the Clients page showed the right router. The map missed
  some uplinks (bonds whose member ports carry LLDP, links reported only from the far end) and
  then picked whichever device had seen the client most recently. It now uses the Clients page's
  rules.
- **A cable reported by LLDP at one end and CDP at the other is drawn once**
  ([#647](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/647), thanks Vaso73). The two reports of the same cable showed as two lines when
  the ends used different discovery protocols.

## 1.1.25

- **A scheduled backup runs after its time is moved**
  ([#641](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/641), thanks ebs-10). A scheduled run within an hour of the last one was
  skipped without a word, even after a restart, so moving the time a few minutes ahead to test it
  did nothing. Each scheduled time now runs, and a device whose scheduled backup fails is logged
  with the reason.

## 1.1.24

- **Discovered devices at a new site can be added when another site uses the same addresses**
  ([#640](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/640), thanks dougoman-afk). Sites behind their own jump hosts often reuse the same
  private addressing, and a new site's discovered devices were marked as already managed, as
  another site's devices at the same address, so they couldn't be adopted or added with **Try
  All**. An address or name now only matches a managed device in the same site or behind the
  same jump host; a MAC still matches anywhere.

## 1.1.23

- **An idle wifi radio shows as running**
  ([#634](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/634), thanks hoga2443). With the wifi package, RouterOS only marks a radio running
  while a client is connected, so a radio on the air with nobody on it showed **Enabled, not
  running**. Whether the radio is inactive decides now.
- **Long addresses stay inside their box on the map**
  ([#635](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/635), thanks revellion). An IPv6 address too long for a device's box is shortened in
  the middle, keeping the network and the host, with the whole address on hover.

## 1.1.22

- **Viewers no longer see BGP, OSPF and tunnel keys.** BGP's TCP MD5 key, OSPF's
  authentication key and the IPsec secret on EoIP, GRE, IPIP and L2TP tunnels were shown in
  full to viewers and read-only API tokens. They're now masked for them, as passwords are.
  If someone you don't trust with them has a viewer account, consider changing those keys.
- **Adopting a device onto a management VLAN no longer cuts off management**
  ([#633](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/633), thanks ebs-10). The new VLAN interface wasn't in the LAN interface list, so
  the factory firewall dropped everything but ping on it. It now joins the same lists as the
  bridge. See [Addressing](adoption.md#addressing).

## 1.1.21

- **The ASN database download no longer hangs when the connection drops**
  ([#623](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/623), thanks
  ofri-peretz). If the download server dropped the connection partway through, the download
  never finished or failed: the status never said it failed, and a partial file stayed behind.
  It now fails the way other download errors do, and the partial file is removed.

## 1.1.20

- **Interface graphs at 7 and 30 days on a busy router**
  ([#603](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/603), thanks Ron). On a
  PPP concentrator, finding the busiest ports read the counters of every client session, so a
  week or a month took longer than the page waited and the **Interfaces** graphs vanished
  without a word. Only the interfaces that can be picked are read now, a long range gets up to
  two minutes, and the section says when it's still reading or couldn't read the traffic.
- **The buttons on each Devices row show in dark mode**
  ([#602](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/602)). **Sync**,
  **Reboot**, **Edit** and **Delete** were drawn in the faintest text color, hard to see on the
  dark theme. They're brighter now.

## 1.1.19

- **Firmware checks wait for the router's answer**
  ([#586](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/586)). The result of a
  check for updates was read 3 seconds after asking. A router that hadn't heard back from
  MikroTik yet had no version to give, and showed as **Not known** though an update was out. The
  result is now read once the router has it, for up to 20 seconds.

## 1.1.18

- **Channel Usage counts every SSID's clients**
  ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85),
  thanks Stanley). A radio's other SSIDs were left out of the count, so an access point with two
  SSIDs on one radio showed only the first one's clients. It now matches the Clients column on
  Wireless.

## 1.1.17

- **Add switch VLAN on CRS1xx/2xx switches**
  ([#592](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/592)). On a CRS112 and
  its kin, a new switch chip VLAN had no ports to tick, so it couldn't be saved, and saving would
  have failed anyway. Every switch port is listed now. Tagging on these chips is still set in
  WinBox.
- **Bridge VLANs on switch-chip devices**
  ([#593](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/593)). **Add VLAN** and
  **Copy from Switch** were hidden where the switch chip keeps its own VLAN table. They're back:
  RouterOS allows bridge VLANs there, switched by the CPU.

## 1.1.16

- **2 4 6 on the faceplate's top row**
  ([#582](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/582)). MikroTik switches
  have the even ports on top and port 1 at the bottom left, but only two models were drawn that
  way. Every switch now is; **top row** in the faceplate header still changes it.
- **An empty QSFP cage is one port**
  ([#582](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/582)). An empty QSFP+
  or QSFP28 cage was drawn as its four lanes. It's now one port, its first lane, as a 40G or
  100G module uses; the lanes show once a breakout cable links on any of them.

## 1.1.15

- **Firmware: "Not known" instead of "Up to date"**
  ([#586](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/586)). A device whose
  own update check reported no newest version, such as an x86 router without internet access,
  showed **Up to date**. **Fleet Versions** now says **Not known**, doesn't count it as up to date
  or hide it, and the device's **Firmware** tab says why it may be out of date.
- **Cancelling a rollout stops a download in progress**
  ([#586](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/586)). Cancel only
  stopped before the next device, so a device still downloading finished the download and was
  rebooted into it, while the page said cancelled; after leaving the page and coming back, Cancel
  was offered again. The download is now stopped on the device, which isn't rebooted and stays on
  its version, and the page says **Cancelling** until the rollout has stopped. A device already
  rebooting into its new version still finishes first. See
  [Scheduling and cancelling](firmware.md#scheduling-and-cancelling).

## 1.1.14

- **The radio and SSID editors offer only values RouterOS takes.** The Radios tab and Wireless
  Settings offered widths, bands and modes the wifi or legacy package doesn't have; 80 MHz on a
  2.4 GHz radio was accepted and left it off the air ("no available channels"), with every
  2.4 GHz SSID on it. Both editors now list, per package and per radio, only what that radio can
  do, and show the configured value rather than the running one. The manager also refuses a width
  or band the radio's own capability list doesn't have.
- **No band, frequency or width on a virtual SSID.** RouterOS takes them there and ignores them
  (the SSID runs at its radio's), so the editors leave them out and say to set them on the radio.
- **Bulk deploy puts the SSID on each matching radio**, instead of sending none. A cleared
  frequency or width is now unset on the wifi package, and the country is spelled the way each
  package takes it. See [Radios and SSIDs](wireless.md#radios-and-ssids).

## 1.1.13

- **Firewall Logs: an interface with "proto" in its name.** A line from an interface called,
  say, `vlan.proto` read the wrong word as the protocol. Found by the fuzz tests.

## 1.1.12

- **CAPsMAN wizard country.** The wizard sent the country in lower case ("united states"), which
  the wifi CAPsMAN refuses, so setup failed whenever a country was given. It's now spelled the
  way each CAPsMAN takes it: capitalised for wifi, lower case for legacy.
- **Rogue APs: your own AP isn't a spoof.** One of your radios heard on a different channel from
  the one it's on counted as a spoofed copy, but the channel was compared with today's even for an
  old scan, so an AP that auto channel had since moved showed up red. Only a scan taken within
  15 minutes of the radio's channel reading is compared now.

## 1.1.11

- **Maps keep still.** The dashboard map was rebuilt every time the device list refreshed (every
  30 seconds, and on each status change), so it reloaded and lost any pan or zoom; the Sites map
  did the same whenever the page changed. Both are made once now: pins update in place, and
  the view moves only when a pin does.

## 1.1.10

- **Fewer logins on switches.** With **Keep sessions open** on, each switch's MAC scan (every
  5 minutes) closed the switch's kept sessions, so it logged in again on every lane every few
  minutes. The scan now uses its own connection and leaves them open (#461).

## 1.1.9

- **Edit device** can remove a separate SSH login: emptying the SSH username now clears it and
  its password, and SSH uses the API login. An empty field used to keep the old one.

## 1.1.8

- **No more false "Configuration changed" on RouterOS 6.** RouterOS stamps the time on every
  export, and only the RouterOS 7 format was ignored, so every snapshot of a RouterOS 6 device
  (or an early 7) looked changed and raised an alert. Both formats are ignored now, and the
  last snapshot stored before updating is cleaned too, so there's no last false alert. From
  [@kamils777](https://github.com/kamils777) ([#558](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/558)).

## 1.1.7

- **Dependency updates.** `ws` 8.23.1 everywhere (GHSA-37g9-w4hg-h9qr, memory exhaustion
  through ping replies): socket.io-adapter 2.5.9 moves the backend's last old copy, and the
  frontend's socket.io client takes the same version. Neither copy could be reached: the
  manager's own WebSocket connections already used a fixed one, the old backend copy only built
  outgoing messages, and the browser uses its own WebSocket. minimatch 11.0.8 for the build
  tools (GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4); it isn't in the images.

## 1.1.6

- **Top Talkers name clients without NetFlow too.** With no NetFlow data, the Dashboard's Top
  Talkers card uses the devices' own per-client counters, and that list sent no custom name or
  vendor and only the hostname of the access point's row, which has none, so it showed MAC
  addresses. It now names clients as the NetFlow list does: your custom name, then the DHCP
  hostname from whichever device learned it, then the vendor. A client is listed once.
- **No more stale WireGuard alerts on working tunnels.** The **WireGuard peer stale** alert
  added the time since the last slow poll to the handshake's age, as if no handshake had
  happened since. A working tunnel re-handshakes every two minutes, so with a threshold shorter
  than the slow poll, healthy tunnels were reported stale between polls. It now goes by the
  handshake's age when polled. Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev)
  ([Discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).
- **DHCP: deleting a lease or disabling a server asks first.** Deleting a static lease (IPv4) or
  binding (IPv6) now asks, naming the address and MAC or DUID, and so does disabling a DHCP
  server, as deleting a server or pool already did. From
  [@hawkinslabdev](https://github.com/hawkinslabdev)
  ([#552](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/552),
  [#556](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/556)).

## 1.1.5

- **Clients keep their names everywhere.** MTM keeps a client once for each device that sees it,
  and a rename only reached the devices that had seen the client by then. A switch or access
  point that saw it later had no name for it, so Top Talkers, on the Dashboard and the Traffic
  page, and a device's client list could show the vendor where the client's own page had your
  name. A device that sees a client for the first time now uses the custom name and category
  it already has in that site, and updating fills in the ones that were missing (it only fills
  blanks, and changes no name). Top Talkers also takes a client's DHCP hostname from whichever
  device learned it, usually the router.

## 1.1.4

- **Traffic: a router's own internet traffic is left out behind an ISP modem.** A router whose
  WAN address is private (behind an ISP modem or CGNAT) had its own traffic with the internet,
  such as the packets of a VPN server or tunnels on it, counted in **Unattributed (local)**, so a
  VPN user's traffic was counted twice. A managed device's own traffic with the internet is now
  left out, as it already was with a public WAN address. Traffic already recorded stays where it
  is. Thanks to [@godlessmind](https://github.com/godlessmind)
  ([Discussion #486](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/486)).

## 1.1.3

- **Security: Engine.IO denial of service**
  ([GHSA-v775-f652-7rv6](https://github.com/advisories/GHSA-v775-f652-7rv6), high). The live
  updates run over Socket.IO, and a malformed connection upgrade, dropped at the right moment,
  could crash the backend. Someone who can reach the web interface may be able to send one
  without signing in. The backend restarts on its own, but polling and the web interface stop
  until it does. engine.io is now 6.6.13.
- cross-spawn is now 7.1.2
  ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)). That advisory
  is for Windows only, and the manager runs on Linux, so it didn't affect you; it's updated so the
  dependency checks stay clean.

## 1.1.2

- **Bulk Commands: All selects only what the search shows.** With a search typed in the device
  list, **All** and the tag chips still selected every device, including ones the search hid, so
  a command could run on devices you couldn't see. They now select only the devices the search
  shows. The device list also says when selected devices are hidden by the search, here and in
  maintenance windows. Thanks to [@eskyuu](https://github.com/eskyuu) for spotting it.

## 1.1.1

- **New device discovered alerts each neighbour once**
  ([#521](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/521)). Every
  neighbour the manager doesn't manage was reported again each time the rule's cooldown ran out
  (an hour by default) and after every restart. Each is now reported once per site, known by its
  MAC, or its address when it has none. Neighbours already heard when you update aren't
  reported. Thanks to [@hawkinslabdev](https://github.com/hawkinslabdev) for the report.

## 1.1.0

Everything 1.1 adds beyond the latest 1.0.x, for anyone coming from 1.0. Fixes aren't listed
here; the release candidate and beta entries below have every change, release by release.

### New

**Firewall zones** ([Zones](devices.md#zones))

- Group a router's interfaces into zones and set what may pass between each pair, in a matrix;
  the manager writes and keeps the RouterOS rules, under Change Guard with **Review changes**.
- Presets to start from: home or small office, an office with a guest network, a management
  network, or servers in a DMZ.
- Custom rules in a zone pair can name ports, addresses, hostnames, ICMP of one type, or any IP
  protocol by number. NAT rules can name the WAN interface.
- **Log drops** per zone, capped at 5 a second so logging can't overload a small router, and
  **Log** on a rule (or **Log some of it** on an allow-all pair) for what a zone accepts.
- Zones can limit what the manager itself reaches on the router to the API, API-SSL and SSH
  ports.
- With zones on, the Firewall tab reads as zones; the chains and jumps behind them are under
  **Show RouterOS rules**.
- Zones work on routers without FastTrack offload.

**Firewall** ([Devices](devices.md#quick-firewall-rules))

- **Quick rules**: common protections in one step, including
  [brute-force protection](devices.md#brute-force-protection), which bans an address after
  repeated failed logins and shows bans across the fleet on the Security page. Management access
  adds the manager's own address.
- The IPv6 firewall can be edited like IPv4: filter rules, NAT (RouterOS 7) and address lists,
  with reordering, counters and **Review changes**.
- A rule that logs gets a short tag in its log prefix, so Firewall Logs can say which rule logged
  a line; rules that would read the same show their tags.
- Known RouterOS CVEs count in a device's hardening score.

**Firewall Logs and Sessions**, now under **Security** ([Firewall logs](firewall-events.md),
[Sessions](sessions.md))

- Firewall Logs opens grouped: one line per device, rule, interfaces, protocol and port, with
  counts. **Raw** shows every line.
- It reads in zones, with zones as colored badges, and filters **From any zone** and **To any
  zone**.
- A period (1 hour to 30 days), an **All rules** filter for one rule's lines, and **Hide rules**
  for everything but the rules you pick.
- An **Application** column naming the service behind each port, with row colors for DHCP and
  multicast. Port names, ranges and colors are set under **Settings → Firewall Logs**.
- **Resolve names** shows client hostnames and reverse DNS in place of addresses.
- The Firewall tab can show only the rules that log.
- **Sessions**: one row per connection from NetFlow, with the client, server, NAT, bytes each way
  and how it ended.
- Routers behind NAT are told apart in NetFlow, so their flows aren't lumped together.

**Traffic** ([Traffic analytics](traffic.md))

- Click an application to see the clients behind it, each with its share, and **Where it goes**:
  its destinations and Top Destinations.
- Names behind addresses, from the DNS query logs of AdGuard Home or Pi-hole
  (**Settings → DNS Query Log**), including AdGuard Home as a Home Assistant add-on.
- Port names from Settings → Firewall Logs name Traffic's applications too.
- Drag across a chart to zoom the whole page into that window.
- Graphs as rates (bits and packets per second) rather than totals, under **Settings → General →
  Appearance**.
- A new layout: Top Talkers beside Traffic by Application, with Top Destinations below.

**Network services** ([Network services](network-services.md))

- **Tunnels & PPP**: the state of every IPsec peer, PPPoE server and client, PPP session, and
  EoIP, GRE and IPIP tunnel, problems first, with a **Tunnel down** alert. **PPP Users and
  Sessions** reads a router live: disconnect a session, and turn a PPP user or a PPPoE server off
  or on.
- **Netinstall** from a router running RouterOS's netinstall package: install the package,
  entries that name the device to install, the package cache, and starting an install.
- **MLAG**: each pair's state and role, the peer link, settings that differ between peers, and
  heartbeat and host-sync storms from the logs, with an **MLAG degraded** alert.
- **Routing rules** on a device's Routing tab, in order, with what each one looks up.
- **DNS over HTTPS** on Network Services → DNS.
- **WireGuard**: a peer's client `.conf` and QR code, and **Add Peer** can generate the client's
  key pair.
- DHCP, DNS, NTP and PPP open on the device when a site has only one.
- **Reverse proxy** rules on routers, with Let's Encrypt certificates for public hostnames, on a
  new tab of **Operations → Certificates** ([Device certificates](certificates.md#reverse-proxy)).

**Switching, VLANs and bridges** ([Devices](devices.md#bridges))

- VLAN interfaces can be added, edited and removed from the VLANs tab, with addresses, and a
  change to the one the manager reaches the device through is predicted as a lockout.
- **Q-in-Q** (a bridge's VLAN tag type, and a port's tag stacking) and **MVRP**, on bridges,
  bridge VLANs (forbidden ports) and VLAN interfaces.
- A bridge's addresses can be edited from the Bridges tab, and EoIP, wireless, VLAN and other
  interfaces not on the faceplate can be added to a bridge.
- Spanning tree you can set: a **Spanning Tree** card on the topology page for every tree in
  view, and each bridge port's priority, path cost, edge, point-to-point, BPDU guard and
  restricted role and TCN.
- A bridge's MTU can be set, and a port's MTU form says the most its hardware takes.
- **802.1X** on switches and routers: ports that authenticate clients, with RADIUS from User
  Manager or your own server ([802.1X](devices.md#8021x), [User Manager](user-manager.md#8021x-with-user-manager)).
- Drawn ports on the faceplate (RJ45 jacks, SFP cages, QSFP), sized to the device with its model
  name, virtual interfaces in a box of their own, and ports per row remembered per device.
- Config Health finds access ports left tagged in other VLANs.

**Device pages** ([Device tabs](devices.md#device-tabs))

- A **Graphs** tab: history for every chart over one range (1 hour to 30 days), with a shared
  hover cursor, interfaces, connections, NAT, firewall drops and per-core CPU
  ([Device graphs](devices.md#device-graphs)).
- **Peaks and drops**: CPU and memory peaks as a band above the 5-minute average, and dropped
  packets counted.
- A **Firmware** tab for the RouterOS and RouterBOOT check and install.
- **Torch** in Tools: who is talking on an interface right now, flow by flow, narrowed by
  address, port and protocol.
- An **SMS inbox** on the LTE tab, and the data-cap rule can delete the carrier's replies to its
  reset SMS ([Cellular](cellular.md)).
- A **Wireless Systems** device type for outdoor PTP, PtMP and CPE radios, with an **Antenna
  Aligner** tab: live signal from one or both ends of a link and an optional tone
  ([Antenna aligner](antenna-aligner.md)).
- Backups over the API when SSH is off, on RouterOS 7.13 and later
  ([Backups](backups.md#devices-with-ssh-off)).
- **Force add without checking connectivity** in Add Device, for a device that isn't reachable
  yet.
- The **Configuration changed** alert says what changed, as a diff.

**Wireless and CAPsMAN** ([CAPsMAN](capsman.md#set-up-capsman))

- **Set up CAPsMAN** on the Wireless page: a controller and its access points, on both bands or
  one, with a 5 GHz SSID of its own if you want one, on wifi and legacy CAPsMAN.
- A controller with radios of its own shows as **Controller and AP**.
- AP Radio TX Retries remembers the band you picked.

**Topology** ([Topology](topology.md))

- Curved links leaving the bottom of one card and entering the top of the next, with **Links** to
  switch back to straight lines.
- A tiered layout with the gateway on top, then core, access and APs, drawn top-down or
  left-to-right, and **Arrange** to lay the cards out again.
- A **Compact** view of icons with a role chip (Gateway, CAPsMAN, CAP, STP root).
- Port labels on links, short port names, bonds shown at both ends, and parallel links over
  VLAN, VRRP or bond interfaces merged into one with a **+N**.
- Links heard over tunnels drawn dotted; links from OSPF neighbours, for routers reached only
  over tunnels.
- Hosts that send LLDP without a name collapse into one **N hosts** chip.
- Your own firewall, ISP modem or other gateway as a node on top of the map.
- **Export** the whole map as PNG or SVG.
- **Display** holds the Cards, Links, Layout and Port labels choices in one place.

**Clients and sites** ([Clients](clients.md), [Sites](sites.md))

- Client columns can be hidden and resized.
- Clients leaves out the manager's own network devices, and switches, routers and access points
  it doesn't manage.
- **Connection Path** goes from a client's device all the way to the top of the site.
- A site can be placed on the map by latitude and longitude, and has its own map zoom, used
  wherever its devices show; the sites map opens on the default site.

**Dashboard**

- A readable **Capacity & health** card: busiest devices first, shared name prefixes shown once,
  24-hour CPU graphs, and each metric opens its device graph.

**Operations and the manager itself**

- [Jump hosts](jump-hosts.md): reach devices through an SSH connection to another router, with
  RouterOS's reason when forwarding is off.
- **Scheduled bulk commands**, once or repeating ([Bulk commands](commands.md#schedules)).
- **A template from a device**: start a command template from a device's configuration
  ([Templates](commands.md#a-template-from-a-device)).
- **AI connections**: read-only fleet review for AI tools over MCP or OpenAPI, with a token or
  your identity provider ([AI connections](ai-connections.md)).
- **Let's Encrypt** certificates for the manager ([Let's Encrypt](configuration.md#lets-encrypt-acme)).
- **12- or 24-hour time**, as a fleet default and per account
  ([Time display](configuration.md#time-display)).
- **Appearance**: a System theme that follows your computer, seven accent colors or your own,
  and Midnight dark surfaces ([Appearance](configuration.md#appearance)).
- Source builds behind a network proxy (`HTTPS_PROXY`).
- Settings tabs can be linked to and stay put on reload.
- User Manager is in the sidebar only where a device runs it.

**Scale and reliability** ([Polling and scaling](scaling.md))

- Polls no longer stall on large networks: clients are written in batches.
- A device is marked offline only after a number of missed polls in a row (**Missed polls
  before offline**, 2 by default); when most of a site goes quiet at once there's one alert for
  the site; and a reboot the manager sent, a rollout step or a maintenance window doesn't alert.
- Device Logs and Firewall events open quickly on large log tables.
- New major versions underneath: Express 5, BullMQ, openid-client 6, recharts 3, zustand 5 and
  TypeScript 6, and property-based fuzz tests on code that reads outside input.

### Changes you may notice

- **Who sees Settings.** Admins change everything. Fleet operators see every Settings tab
  read-only (SSH Keys apart) and can no longer change alerting, webhooks, report schedules or
  clear the poll queue; write API tokens, which act as an operator, lose them too. Viewers and
  accounts limited to particular sites see only their own account
  ([Who sees Settings](configuration.md#who-sees-settings)).
- **Netinstall and scheduled commands need an admin.** Netinstall changes need an admin for the
  router's site, and a scheduled bulk command runs only while the account that made it is still
  an admin ([Netinstall](network-services.md#netinstall), [Bulk commands](commands.md)).
- **Menu**: Firewall Logs and Sessions moved under **Security**.
- **Zones fold their rules away.** With zones on, a device's Firewall tab reads as zones; the
  chains and jumps that carry them out are behind **Show RouterOS rules**.

### Upgrading from 1.0

1. Update to the latest 1.0.x first if you can, then take a [platform backup](platform-backup.md)
   (**Settings → Backup & Restore**).
2. Get the 1.1 compose file as well as the images, and keep your `.env`
   ([Updating and image versions](configuration.md#updating-and-image-versions)). A 1.0 compose
   file with 1.1 images also starts, so an update half done isn't stuck.
3. Start it. Database migrations run on their own. PostgreSQL and Redis restart once, because
   1.1's compose file pins newer builds of their images (still PostgreSQL 15 and Redis 7).

Going back to 1.0 means restoring that platform backup: migrations only go forwards.

Every security fix made during 1.1 also shipped on 1.0.x, so an up-to-date 1.0 install already
has them ([1.0 release notes](#mikrotik-manager-10)).

### Thank you

1.1 is mostly features people asked for. Thank you to everyone who suggested one, tested a
beta, sent a fix or reported a problem:

- [@ronchan44](https://github.com/ronchan44) (Ron): firewall zones and everything around them
  (custom rules with addresses, hostnames and protocols, logging per zone and per rule, which rule
  logged a line, presets), the Firewall Logs redesign and Sessions, Tunnels & PPP and Netinstall,
  the reverse proxy with Let's Encrypt, scheduled bulk commands, 802.1X with User Manager,
  placing sites on the map and their zoom, routing rules, backups without SSH, drawn ports, Torch,
  the CAPsMAN quick set, NAT rules naming the WAN, dashboard metrics that open their graph, Q-in-Q
  and MVRP, zooming into Traffic, the only device chosen for you, bridge addresses and interfaces
  from the Bridges tab, DNS over HTTPS, AP Radio TX Retries, and testing nearly every beta.
- [@azizfayziev](https://github.com/azizfayziev) (aziz): Traffic from an application to its
  clients, destinations and names; the more readable topology map, with its tiered layout,
  compact view, port labels and export; the Capacity & health card; MLAG monitoring and its peer
  link; the Graphs tab with peaks and drops; Clients leaving out network devices and the
  Connection Path; and code for Firewall Logs' period, **All rules** and **Hide rules** filters
  and for fewer false offline alerts.
- [@eskyuu](https://github.com/eskyuu) (Steven Wilton): Let's Encrypt for the manager, source
  builds behind a proxy, adding a device without checking it first, fewer refreshes from busy
  pages, the RouterBOOT restart check, and Config Health's check of VLAN interfaces as bridge
  ports.
- [@KevinGinger](https://github.com/KevinGinger): jump hosts, and RouterOS's reason when one
  can't forward.
- [@jenserling](https://github.com/jenserling): 12- or 24-hour time, and Wireless Systems with
  the antenna aligner.
- [@JohnDepon](https://github.com/JohnDepon): traffic graphs as rates, and performance on large
  fleets.
- [@davidcoulson](https://github.com/davidcoulson): the Firmware tab, and security reports.
- [@Bigben83](https://github.com/Bigben83): the read-only MCP connector that AI connections grew
  from.
- [@cybr4nx](https://github.com/cybr4nx): Quick firewall rules and zone presets, and resizable
  client columns.
- [@Lithiuhm](https://github.com/Lithiuhm): WireGuard client configs and QR codes.
- [@thanhtrung5763](https://github.com/thanhtrung5763): log tables that open quickly.
- [@pimlie](https://github.com/pimlie): topology links from OSPF, and security reports.
- [@dlemery](https://github.com/dlemery): editing the IPv6 firewall.
- [@rvanderwouw](https://github.com/rvanderwouw): VLAN interfaces on the VLANs tab.
- [@kraken-XIV](https://github.com/kraken-XIV): the System theme and accent colors.
- [@simonkrebsd3](https://github.com/simonkrebsd3): brute-force protection.
- [@kamils777](https://github.com/kamils777): the Configuration changed alert's diff.
- [@HectorUrrea24](https://github.com/HectorUrrea24) (Hector): PPP users and sessions.
- [@Toryius](https://github.com/Toryius) (Manuel): a template from a device.
- [@trackersoft](https://github.com/trackersoft) (Stanley): the SMS inbox and deleting the
  carrier's replies, and readable chart labels.
- [@schmitt330](https://github.com/schmitt330): device tools on RouterOS 6.
- [@orshih6](https://github.com/orshih6): a security report on the release workflow.
- [@ofri-peretz](https://github.com/ofri-peretz): a fix for failed backup downloads.

## 1.1.0-rc.19

One fix, and two dependency updates:

- The fix in 1.0.46 below: the topology map no longer takes another switch for a managed
  device with the same name.
- @tanstack/react-query 5.108.4 and openid-client 6.9.1.

## 1.1.0-rc.18

Two fixes:

- **Zones leave a hotspot's placeholder rule alone.** A hotspot, such as Guest WiFi, adds a
  disabled rule commented `place hotspot rules here`, and RouterOS puts the hotspot's own rules
  just above it. The Zones card reported it as a change made outside MTM, and **Apply** would
  have deleted it (#517). Zones now leave it in place, and when it sits below the zones' rules
  the card says so and **Apply** moves it to the top, so the hotspot's rules come before the
  zones' drops.
- The fixes in 1.0.45 below: Guest WiFi skips radios a legacy CAPsMAN controller owns, and a
  failed backup download no longer stops the backend.

## 1.1.0-rc.17

Three fixes:

- **The topology map no longer shows a managed device's port as a client.** With Show clients
  on, a router cabled to an access point appeared as a client of that AP, because the AP learns
  the router's port MAC on its uplink. The map now leaves out managed devices' own MACs, as the
  Clients page already did, and a client placed on an AP takes its name and address from another
  device in the same site that knows them (#514).
- **New credential presets are admin-only until shared.** "Allow operator accounts to select
  this preset" now starts unticked, and a preset created through the API without
  `allow_operator_use` is admin-only. Existing presets keep their setting (#516).
- The fixes in 1.0.44 below: a repeater no longer lists its upstream access point as a client,
  clients show their name and address when an access point places them, and no rate limiter
  warning after a restart.

## 1.1.0-rc.16

Two fixes:

- **Sessions names a server on your LAN.** The Client column names a client from the Clients
  list, but the Server column only used DNS answers, so a LAN host acting as the server (a NAS,
  a printer) showed only its address. A server that is a known client in the same site now shows
  its hostname, linked to the client, as the Client column does.
- The fix in 1.0.43 below: a Redis outage no longer floods the backend log.

## 1.1.0-rc.15

The fix in 1.0.42 below: adopting a device reports its result instead of a false failure.

## 1.1.0-rc.14

The fix in 1.0.41 below: changing only an SSID's VLAN ID in Wireless Settings applies it.

## 1.1.0-rc.13

The fix in 1.0.40 below: turning on VLAN filtering on a new device warns instead of predicting a
lost connection.

## 1.1.0-rc.12

The Redis fix in 1.0.39 below: polling recovers when Redis starts after the backend. 1.1 already
accepted ID tokens signed with ES256.

## 1.1.0-rc.11

One fix for 1.1:

- **Clients are saved in batches again.** The batch insert added in beta.47 for large networks
  ([#442](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/442)) was refused by
  Postgres on every poll, so every device's clients were saved one at a time instead and
  Postgres logged an error each poll. No clients were lost. The batch works now, and if one
  ever fails the backend log says so.

## 1.1.0-rc.10

The fixes in 1.0.38 below; update as soon as you can.

## 1.1.0-rc.9

The fixes in 1.0.37 below, and one for 1.1:

- **The SMS inbox shows its count straight away.** The inbox on the LTE tab was read only when
  you clicked **Show**, so its header gave no count until then. It's read when the tab opens;
  the messages stay folded until you click. Thanks to [@trackersoft](https://github.com/trackersoft)
  (Stanley) for the report ([discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85)).

## 1.1.0-rc.8

The fix in 1.0.36 below.

## 1.1.0-rc.7

The fixes in 1.0.35 below. On 1.1 the address check also covers the **Bridges** tab.

## 1.1.0-rc.6

The fix in 1.0.34 below.

## 1.1.0-rc.5

The fix in 1.0.33 below, and dependency updates: nodemailer 10.6.1, openid-client 6.9.0,
cron-parser 5.10.6, bullmq 6.7.8, recharts 3.11.0, @tanstack/react-query 5.108.1,
tailwind-merge 3.7.1, and CodeQL 4.39.4 for the security scans.

## 1.1.0-rc.4

The fix in 1.0.32 below.

- **Downloads through a router with a private WAN address are counted for the right client.**
  A router behind an ISP modem or CGNAT (its WAN address 192.168.x, 10.x or 100.64.x) had nearly
  all of its downloads shown in Traffic as **Unattributed (local)**, while uploads went to the
  right clients. Downloads are recorded at the WAN, addressed to the router, and the LAN client
  was taken from the post-NAT address only when the WAN address was public. It is now taken
  whenever that address is local. Traffic already recorded stays where it is. The Traffic page
  docs now say what Unattributed (local) means (Discussion #486, from
  [@godlessmind](https://github.com/godlessmind)).

## 1.1.0-rc.3

The security fix and hardening in 1.0.31 below, from an outside review of rc.1.

- **Viewers and read-only API tokens could read command output, which can contain secrets**
  ([GHSA-rr75-cq8g-v6gq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-rr75-cq8g-v6gq)). What
  each device printed for a command run, and the run's CSV export, needed only viewer access, and
  only `{{secret:...}}` values were masked in it. A run that printed Wi-Fi or WireGuard keys showed
  them to accounts that see `••••••••` everywhere else. Output is now for operators and admins;
  viewers see each device's status and errors, with a note saying why. If viewers or `read` tokens
  may have read such a run, consider changing those secrets.
- **Removing one device's SSH key could remove another's.** The match was on the start of the key's
  comment, so revoking device 1's key also took device 12's, which then lost SSH. It now matches
  that device's keys only.
- **Changing your password, and setting up or turning off two-factor, have a limit per account**
  (10 tries per 15 minutes), so a stolen session can't keep guessing the account password. The
  two-factor lockout counter can no longer be left without an expiry by a restart.
- **Smaller hardening**: scripts, styles and images carry the same security headers as pages; a
  negative or non-numeric `?limit=` gets the default instead of an error; only admins are told the
  admin account still has its default password; the username in the SSH key import is quoted.

## 1.1.0-rc.2

The fix in 1.0.30 below.

- **Devices that get their updates from the package mirror now show them everywhere.** The
  Firmware page knew the mirror held a newer version for a device, but the Dashboard, the device
  list, the device's Firmware tab, alerts and reports only went by the device's own check with
  MikroTik, which finds nothing on a switch with no internet. They now count the mirror too,
  within about ten minutes of a sync, in Dark Site Mode as well. **Install & Reboot** on such a
  device says to upgrade it with a mirror rollout instead of calling it up to date
  ([Local package mirror](firmware.md#switching-devices-to-the-mirror)). Thanks to
  [@ddavehauser](https://github.com/ddavehauser) for [#482](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/482).

## 1.1.0-rc.1

The first release candidate for 1.1. Nothing new goes in from here, only fixes: please run it as
you would a stable release and [open an issue](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues)
for anything that's wrong. What 1.1 adds is [above](#110). Since beta.75:

- **An RC install is told about the next RC.** The update notice compared release candidates with
  stable, as it did for 1.0's, so a 1.1 RC wouldn't have heard about rc.2. RCs now compare with
  `dev`, and their images get a version tag (`:1.1.0-rc.1`) as betas do
  ([Release channels](configuration.md#release-channels)).
- **The docs, checked against 1.1**: the device tabs as they are now (802.1X, Bandwidth, Firmware,
  Antenna Aligner, and Torch in Tools), Settings paths that had drifted, who can change alerting,
  DNS query logs and platform backups, and the adoption sweep, which has no button: it's
  `POST /api/adoption/cleanup`.

## 1.1.0-beta.75

The fixes in 1.0.29 below, two of them security fixes, and more hardening from the 1.1
security review.

- **A long version string from a device could stall the manager**
  ([GHSA-vf5h-hmmw-67wq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-vf5h-hmmw-67wq)),
  **site-limited operators could rename neighbours on other sites' maps**
  ([GHSA-3cq7-qcrg-vqj5](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-3cq7-qcrg-vqj5)), and **RouterBOOT upgrades said a
  device didn't restart when it had**, from Steven Wilton ([@eskyuu](https://github.com/eskyuu))
  on [#481](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/481): see 1.0.29.
- **More hardening**: URLs and paths lose their trailing slashes without a regex that slowed on
  long runs of them; firewall zone names such as `constructor` are only ever names; and three
  more log lines can't be given extra lines by what they quote.

## 1.1.0-beta.74

A security fix, also in 1.0.28, and tighter roles, both from the 1.1 security review.

- **Accounts limited to some sites saw, and could rearrange, other sites' parts of the map**
  ([GHSA-97cq-mgp7-9p5f](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-97cq-mgp7-9p5f)): the fix in 1.0.28 below.
- **Settings by role.** Admins change settings. Fleet operators now see every Settings tab,
  read-only, apart from SSH Keys. They can no longer change alerting rules and channels,
  webhooks or report schedules, or clear the poll queue: those are admin-only now, for write
  API tokens too, since they act as an operator. Viewers, and accounts limited to particular
  sites, see only their own account in Settings: time format and password.
- **Netinstall changes need an admin.** An install wipes whatever netboots on that network,
  so installing or removing the package, entries, the cache and starting an install need an
  admin for the router's site. Operators and viewers see the page read-only.

## 1.1.0-beta.73

- **AP Radio TX Retries says why it's empty under legacy CAPsMAN**: the fix in 1.0.27 below,
  from Ron on [#470](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/470).

## 1.1.0-beta.72

- **Performance on large fleets**, from [@JohnDepon](https://github.com/JohnDepon): the
  changes in 1.0.26 below (no JIT for the app's queries, pages that refresh on their own
  timers, client counts every 15 seconds, no repeated vendor lookups, cheaper log times, and
  a clients table that stays small), plus the wider site list. 1.1 already stored a device's
  clients in batches.
- **Traffic graphs as rates.** **Settings → General → Appearance → Traffic graphs** shows the
  Traffic page and a client's usage and app charts as bits and packets per second (Mbps,
  Kpps) instead of bytes and packets per point, the way links are rated. The newest point is
  divided by the time it has covered so far, so the chart doesn't dip at the end. Also from
  JohnDepon ([#479](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/479)). See
  [Configuration](configuration.md#appearance).

## 1.1.0-beta.71

- **DNS over HTTPS.** **Network Services → DNS** takes a DoH server URL, such as
  `https://cloudflare-dns.com/dns-query`, and the router sends its lookups there over HTTPS.
  **Verify the server's certificate** says whether the router can check it with RouterOS's
  built-in trusted roots, and the page warns when the router would have no way to look up the
  DoH server's own name. See [DNS](network-services.md#dns). Thanks to Ron
  ([@ronchan44](https://github.com/ronchan44)) for
  [#468](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/468).
- **EoIP, wireless and other interfaces into a bridge.** Under a bridge's ports on the
  **Bridges** tab, **+ Add EoIP, wireless, VLAN…** adds interfaces that aren't on the Ports
  tab's faceplate: EoIP, VXLAN, VPLS, veth, VLAN, wifi and wlan. Click a port for **Remove from
  bridge**. Routed interfaces such as WireGuard and GRE are refused with the reason. See
  [Bridges](devices.md#bridges). Also from Ron, on
  [#466](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/466).
- **Log what a zone rule accepts.** A custom rule in a zone pair has a **Log** box, and a pair
  that allows everything can **Log some of it**: the connections that match are logged (up to
  20 a second) and show in Firewall Logs as accepted. See [Zones](devices.md#zones). From Ron
  on [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369).
- **Firewall Logs shows rules in your own chains.** RouterOS logs a rule in a jump chain under
  that chain's name, and those lines were left off the page. They show now, with the chain's
  name, and the zone columns and filters place them correctly.
- **Two zone rule fixes, found by the new fuzz tests.** A custom rule set to **Protocol #** 6
  or 17 with no ports or addresses was dropped on save as if blank; it's now kept as all of TCP
  or UDP, as the form showed. A **Protocol #** 1 rule could be refused for an ICMP type left in
  the hidden ICMP field; that field is now ignored for it. The form also reads spaces inside
  an address the way the server does.
- **Fuzz testing.** Code that reads outside input has property-based fuzz tests in every CI
  run, and a weekly **Fuzz** workflow runs them at far greater length along with
  coverage-guided fuzzing of the NetFlow decoder and the firewall log parser. See
  [CONTRIBUTING.md](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/blob/dev/CONTRIBUTING.md).

## 1.1.0-beta.70

A security fix, also in 1.0.24, reported by [@davidcoulson](https://github.com/davidcoulson);
update as soon as you can.

- **Replacing a device by its serial kept its saved SSH password at the new address**
  ([GHSA-p885-qw7f-rgx2](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-p885-qw7f-rgx2)).
  An operator could point a device at a host that answered with its serial and have the next
  backup log in there with that password. As when a device is edited, the saved SSH login now
  stays only when the address and route are unchanged, or for a fleet admin. Replacing a device
  also needs operator or admin on its site, in single and bulk adds alike.
- **Your firewall or modem on top of the map.** Where the network meets the outside through
  something the manager doesn't manage, add it as a node (Internet, ISP modem, Firewall or
  another vendor's router) and the map hangs everything below it, through the unmanaged
  switches too. A device only goes under one it has a link to: CDP heard through an unmanaged
  switch had put devices under switches they aren't cabled to, and a router off an access
  switch on top. Every detailed card is now the same width, so a device sits centred over the
  ones below it. See [Layout](topology.md#layout).
- **Top down or left to right.** **Display → Layout** draws the map growing down (the default)
  or to the right. **Arrange** lays the cards out again and keeps the sides links attach at;
  **Reset layout** still forgets both.
- **Top Talkers names on the Dashboard** use the row's width instead of stopping at 20
  characters, and **the Dashboard on a phone** stacks its cards instead of squeezing them side
  by side. Also in 1.0.24.

## 1.1.0-beta.69

- **Filter Firewall Logs by zone.** With zones on a device in the selected site or group,
  **From any zone** and **To any zone** narrow the page to traffic from one zone, to one, or one
  direction such as WAN to LAN. **Router** is traffic from or to the router itself. See
  [Zones](firewall-events.md#zones). Thanks to Ron
  ([#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415)).

## 1.1.0-beta.68

- **Less load from the Devices page and Dashboard.** Every device poll told an open Devices page
  or Dashboard to fetch the whole device list again, which on a large fleet meant several times a
  second. They now wait a second and fetch once for everything that changed in it. Also in
  1.0.23. Thanks to eskyuu
  ([#467](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/467)).

## 1.1.0-beta.67

- **Add a device without checking it first.** **Force add without checking connectivity** in
  Add Device saves a device straight away with an unknown status, for one that isn't reachable
  yet. Its first poll connects (finding the API port when none was given) and checks its serial:
  a duplicate of a device in the same site is removed if that device is online, or merged into it
  if not. Until that first poll succeeds it isn't marked offline and can't be synced. See
  [Adding devices](devices.md#adding-devices). Thanks to eskyuu
  ([#441](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/441)).

## 1.1.0-beta.66

- **A bridge's addresses from the Bridges tab.** **Edit** next to a bridge's addresses opens
  them under it: add, change or remove one, through Change Guard as on **Config**, **IP
  Addresses**. See [Bridges](devices.md#bridges). Thanks to Ron
  ([#466](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/466)).
- **The only router is chosen for PPP too.** **PPP Users and Sessions** on Tunnels & PPP opens on
  the router when the selected site or group has just one, as DHCP, DNS and NTP do since
  beta.64. Thanks to Ron
  ([#464](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/464)).

## 1.1.0-beta.65

- **Chart text you couldn't read.** A client's Signal Strength chart drew its Excellent, Good
  and Fair names over bars of the same color; they sit beside the chart now. Every chart was
  then checked in light, dark and Midnight: axis text is the theme's muted ink throughout,
  tooltips follow the theme, a client's traffic tooltips say Download and Upload again, RF Health
  numbers are dark where white didn't read, and the roaming timeline shows signal as a colored
  dot. Also in 1.0.22. Thanks to Stanley
  ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85)).

## 1.1.0-beta.64

- **Port ranges in port names.** Under **Settings → Firewall Logs**, a port name can cover a
  range such as `5000-5100`, for TCP, UDP or both. It names every port in it in the Firewall Logs
  Application column and in Traffic; a single port listed too keeps its own name. See
  [Firewall Logs](firewall-events.md#application-and-row-colors). Thanks to Ron
  ([#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415)).
- **The only device is chosen for you.** On DHCP, DNS and NTP under Network Services, a site or
  group with one device opens on that device rather than asking you to choose it. Thanks to Ron
  ([#464](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/464)).

## 1.1.0-beta.63

- **Zoom in on a time in Traffic.** Drag across the Network Traffic or Inbound Packets chart and
  the whole page covers just that window: the totals, the charts in steps down to a minute, Top
  Talkers, Traffic by Application, Top Destinations and the names looked up. **Back to** returns
  to the range you were on. See [Traffic](traffic.md#zooming-in-on-a-time). Thanks to Ron
  ([#463](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/463)).
- **MVRP on VLAN interfaces.** A VLAN interface can declare its VLAN to MVRP neighbours on its
  parent: tick **MVRP** in the VLAN Interfaces card (RouterOS 7.15 and later). See
  [Devices](devices.md#vlan-interfaces)
  ([#449](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/449)).

## 1.1.0-beta.62

- **MVRP forbidden ports.** Adding or editing a VLAN on a bridge running MVRP can name ports
  that never register or declare it, so MVRP can't carry that VLAN over those links (RouterOS
  7.15 and later). The VLANs table lists them when any VLAN has some. See
  [Devices](devices.md#q-in-q-and-mvrp)
  ([#449](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/449)).
- **Editing a bridge VLAN dropped its name.** An edit removes the entry and adds it back, and
  the new one lost the entry's comment, which the manager shows as the VLAN's name, along with
  whether it was disabled and its forbidden ports. All of them carry over now.

## 1.1.0-beta.61

- **Your port names name Traffic's applications too.** A name added under **Settings → Firewall
  Logs** now also names traffic on that port where Traffic would count it as Other TCP or Other
  UDP, so a VPN on UDP 1198 becomes an application of its own in the chart, Where it goes and
  Sessions. Built-in names stay as they are, and traffic already recorded keeps its name. See
  [Traffic](traffic.md#names-for-addresses). Thanks to aziz
  ([#366](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/366)).
- **Top Destinations says when recording began**, so right after the upgrade that added it a
  24-hour view doesn't read as missing traffic.
- **AdGuard Home as a Home Assistant add-on**: how to set its port, and why its **ssl** option
  without certificates stops the add-on, DNS included. See
  [Traffic](traffic.md#names-looked-up-adguard-home-pi-hole-and-technitium).

## 1.1.0-beta.60

- **Spanning tree you can set, site by site.** A **Spanning Tree** card under the topology map
  lists every tree in view: its root, and each bridge's priority, root port and cost to the root,
  with the priority editable in place. It warns when one network has split into several trees
  (a link dropping BPDUs, so neither protects the other from a loop), when a root won only by
  having the lowest MAC, and when a root isn't managed. See
  [Topology](topology.md#the-spanning-tree-card).
- **A bridge port's spanning tree.** Click a port on the **Bridges** tab to set its priority and
  path cost, edge, point-to-point, BPDU guard, restricted role and restricted TCN, under Change
  Guard. BPDU guard warns first on a port that's hearing a switch. See
  [Devices](devices.md#a-ports-spanning-tree).
- **Connection Path goes all the way up.** A client's page shows each step from its device to
  the top of the site, with the ports, following spanning tree where it says and neighbour
  discovery where it doesn't. A managed device's own address starts at the device rather than
  leading back to it, a client seen only on uplinks is placed where it really is, and a path
  follows a cable into another site when the neighbour proves which device it is. See
  [Clients](clients.md).
- **The spanning-tree role fix in 1.0.20 below.**
- **Layout.** Traffic: Top Talkers shows five rows and scrolls, beside Traffic by Application at
  the same height, with Top Destinations below it. Dashboard: Devices shows five and scrolls, and
  on Operations so do Capacity & Health (every device, not eight), Security Posture (every
  device, not the worst three) and Recent Activity. A healthy fleet's status dot is a pulsing
  green. Headings across the app are in title case.

## 1.1.0-beta.59

- **Device tools work on RouterOS 6, and Traceroute shows its hops on every version**, as in
  1.0.19 below ([#460](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/460)).

## 1.1.0-beta.58

- **Traffic: where it goes, and the names behind it**
  ([#366](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/366), steps 2 and 3).
  An application's card has **Where it goes**, the Traffic page has **Top destinations**, and a
  client's page lists its own. Each address is named by the organisation that owns it, with its
  country and reverse DNS name, from a list built into each release and refreshed weekly unless
  Dark Site Mode turns that off. Add your AdGuard Home and Pi-hole servers (as many as share a
  site's DNS) under **Settings → DNS Query Log** to see the names each client looked up and which
  were blocked. Destinations, Firewall Logs and Sessions show the name behind each address, from
  AdGuard Home's answers or the DNS cache of routers that answer DNS. See
  [Traffic](traffic.md#where-traffic-goes). Thanks to aziz for the request.
- **WireGuard: a peer's client config and QR code**
  ([#444](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/444), PR #445 by
  [@Lithiuhm](https://github.com/Lithiuhm)). **View** on a peer shows the `.conf` and a QR code
  when the router keeps the client's key, as WinBox's wizard does, and **Add Peer** can generate a
  key pair to do the same. See [Network services](network-services.md#client-config-and-qr-code).
- **802.1X, with User Manager**
  ([#360](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/360)). Switches and
  routers have an **802.1X** tab: ports that authenticate (802.1X and MAC, with guest, reject
  and server-down VLANs), who's authenticated now, RADIUS servers, and a supplicant for an
  uplink, all under Change Guard. User Manager can now add and edit users, with a VLAN for
  802.1X, and link a switch to itself in one step with a fresh shared secret on both ends. See
  [Devices](devices.md#8021x) and [User Manager](user-manager.md#8021x-with-user-manager).
  Thanks to Ron for the request.
- **Zone presets** ([#330](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/330)).
  Setting up zones can start from a preset: home or small office, an office with a guest
  network, a management network, or servers in a DMZ. See [Zones](devices.md#turning-zones-on).
  Thanks to Ron for the idea.
- Dependency updates (Dependabot #450 and #452 to #459).

## 1.1.0-beta.57

Security fixes, reported by [@davidcoulson](https://github.com/davidcoulson); update as soon as
you can.

- **The fixes in 1.0.18 below**: saved alert passwords and tokens stay with the server they
  were saved for, command templates and post-upgrade commands are admin-only, and site checks
  read every spelling of an address the same way.
- **Scheduled commands run only while their creator is an admin**
  ([GHSA-fv5m-vfmw-8h9v](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-fv5m-vfmw-8h9v)).
  A schedule kept running after its creator lost admin, and a tag or site in it could reach
  devices where the creator was only an operator. Those devices are now left out, and a
  schedule whose creator is no longer an admin is marked missed.
- **AI Connections settings are no longer readable by every account**
  ([GHSA-qm4w-hmcg-7rq9](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-qm4w-hmcg-7rq9)).
  The general settings list included them, with the OAuth client secret encrypted. They're now
  read only through their own admin page, like the single sign-on settings.
- **Turning the session log on or off checks the device's site for every spelling of the
  address** ([GHSA-4rjj-7mfg-vrpg](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-4rjj-7mfg-vrpg)).

## 1.1.0-beta.56

- **Firewall Logs: an Application column, and colors for DHCP and multicast**
  ([#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415)). Each line names
  the service behind its port (443 HTTPS, 587 SUBMISSION, 8291 WINBOX) from a built-in list based
  on `/etc/services`. DHCP lines and multicast/broadcast lines are tinted. Change the colors and
  add or rename ports under **Settings**, **Firewall Logs**
  ([how](firewall-events.md#application-and-row-colors)). Thanks to Ron.
- **Bridges: Q-in-Q and MVRP**
  ([#449](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/449)). A bridge's VLAN tag
  type (0x8100, the 802.1ad 0x88a8, or 0x9100) and MVRP, a port's tag stacking and MVRP applicant
  and registrar, and the 802.1ad service tag on VLAN interfaces. A bridge running MVRP lists each
  port's registered and declared VLANs ([how](devices.md#q-in-q-and-mvrp)). Thanks to Ron.

## 1.1.0-beta.55

- **Saving a site could remove its map pin**
  ([#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362)). Changing only a
  site's map zoom, its name or its group cleared its position. A save now changes the pin only
  when it sends one or when the address changes. Also in 1.0.17. Thanks to Ron.

## 1.1.0-beta.54

- **CAPsMAN quick set: a 5 GHz SSID of its own now reaches radios already joined**
  ([#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438)). Legacy CAPsMAN
  applies provisioning rules only when a radio joins, so a joined 5 GHz radio kept the old SSID.
  When the rules change, the setup now provisions the joined radios again (their clients
  reconnect). On wifi CAPsMAN, joined access points take new rules when they next connect, and
  the form says so. Thanks to Ron.
- **A legacy controller's own radios count as its own**
  ([#447](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/447)). A controller
  serving its own wlans showed 0 clients on the Wireless page and a banner calling its own CAP an
  access point not in the fleet. Wireless Settings now marks wlans CAPsMAN manages and shows the
  SSID the controller puts on the air. Thanks to Ron.
- **Capacity & health metrics open their graph**
  ([#448](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/448)). On the dashboard,
  a device's CPU opens its CPU graph and its memory the Memory graph; the name still opens the
  device. Thanks to Ron.
- **The sites map opens on the default site** when it has a pin
  ([#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362)), at its map zoom.
  Thanks to Ron.

## 1.1.0-beta.53

- **CAPsMAN quick set couldn't go back to both bands on legacy CAPsMAN**
  ([#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438)). After a one-band
  run, choosing 2.4 GHz and 5 GHz again stopped with "no such command": legacy `/caps-man` has no
  `unset`, so the band match is now cleared by setting it empty, and the controller's own CAP takes
  both radios again. Thanks to Ron.

## 1.1.0-beta.52

- **CAPsMAN quick set can give 5 GHz an SSID of its own**
  ([#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438)). With both bands,
  tick **A different SSID on 5 GHz**: 2.4 GHz radios take the first SSID and 5 GHz radios the
  second, with the same password. Unticking it removes the second one again. Thanks to Ron.
- **Wifi CAPsMAN is controller only in the quick set.** A wifi controller can't serve its own
  radios through its own CAP, so **Controller and AP** did nothing there, and the only way
  RouterOS offers replaces the radios' own SSIDs and virtual APs for good. Legacy CAPsMAN keeps
  the option. See [CAPsMAN](capsman.md#current-limits).
- **A site's map zoom applies wherever its devices show**
  ([#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362)). The dashboard map
  no longer ignores it when some devices have no site, and centres on the site's pin; a device's
  own map opens at its site's zoom too. Thanks to Ron.

## 1.1.0-beta.51

- **Zones dropped a CAPsMAN's own CAP**
  ([#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369)). A controller that
  serves its own radios has its CAP broadcast discovery in on the loopback interface, `lo`, which
  no zone holds, so the final drop caught and logged it. On RouterOS 7 the loopback rule now
  accepts everything in on `lo`, not only traffic to 127.0.0.1. A device with zones already
  applied says so on its Zones tab: **Apply** once to update the rule. Thanks to Ron for the report.

## 1.1.0-beta.50

- **CAPsMAN quick set with one band took the other band's radio too**
  ([#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438)). On legacy CAPsMAN
  with **Controller and AP**, choosing 5 GHz only handed every wlan to the controller, so the
  2.4 GHz one matched no rule and lost its own SSID. Now only the chosen band's wlans join, and
  running the setup again takes the other band's wlan back out. Thanks to Ron for the report.
- **Known limit:** on wifi CAPsMAN, **Controller and AP** doesn't hand the device's own radios over
  yet; they keep their own settings. See [CAPsMAN](capsman.md#current-limits).

## 1.1.0-beta.49

- **Firewall Logs can hide rules**, from aziz's request and patch in
  [#446](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/446). **Hide rules** shows
  everything except the rules you pick, for example a busy drop rule you already know about. It
  hides a rule on its own device only, works in the grouped view too, and remembers your choice in
  this browser. Up to 20 rules.
- **Rules that would read the same in All rules show their tags**
  ([#443](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/443)), so two rules with
  the same comment on one device can be told apart.
- **After an update, the dashboard said the latest release was older than the one running**
  ([#443](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/443)). Also in 1.0.16.

## 1.1.0-beta.48

- **Firewall Logs can show one rule's lines**, from aziz's request and patch in
  [#443](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/443). **All rules** sits
  next to actions and protocols. It lists the log prefixes that logged in the period, busiest
  first, named by the rule's comment when a device is picked. Unlike the search box, it matches
  the whole prefix, so `PERMIT-ZT` doesn't bring in `PERMIT-ZT-ADMIN`. Picking a rule picks its
  device too. See [Firewall Logs](firewall-events.md).

## 1.1.0-beta.47

- **Fewer false "device offline" alerts**, from aziz's report and patch in
  [#442](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/442). A device is marked
  offline only after a number of missed polls in a row (**Missed polls before offline** in
  Settings → Alerting, 2 by default), and when most of a site goes quiet at once you get one
  alert for the site, and one "back online" for it, instead of one per device. See
  [When a device counts as offline](alerting.md#when-a-device-counts-as-offline).
- **Polls no longer stall on large networks** (#442). Clients were written to the database one
  at a time, and a campus switch sees every MAC on the network, so polls queued behind each other
  and some ran out of time, which made healthy devices look offline. They're now written in
  batches. Poller health also shows how long the server was busy and how many database queries
  were waiting in the last 15 seconds. See [Is it keeping up?](scaling.md#is-it-keeping-up).
- **Down on purpose doesn't alert** (#442). A reboot sent from the manager (Reboot, RouterBOOT
  upgrade, firmware rollout), a rollout step in progress, or a maintenance window holds the alert.
  If the device is still down afterwards, it alerts then. Maintenance windows used to hide the
  alert and never send one later.
- **Set up CAPsMAN on one band**, from Ron's request in
  [#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438). **Radios** picks
  2.4 GHz and 5 GHz, 2.4 GHz only or 5 GHz only, so a 5 GHz network can be tried without touching
  an existing 2.4 GHz one. See [Set up CAPsMAN](capsman.md#set-up-capsman).
- **Source builds behind a proxy**, from eskyuu in
  [#436](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/436): set `HTTPS_PROXY`
  in `.env` and `docker compose build` uses it. The GHCR images don't need it. See
  [Configuration](configuration.md).
- **The faceplate fits the device**: it's sized to the ports and centred, with the model name top
  right as on the real device, and virtual interfaces in their own box. See
  [Ports and the faceplate](devices.md#ports-and-the-faceplate).

## 1.1.0-beta.46

- **Set up CAPsMAN**, from Ron's request in
  [#438](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/438). The Wireless page
  has a **Set up CAPsMAN** button: pick a device, an SSID, a password and a bridge, and it becomes
  a CAPsMAN controller (wifi or legacy), either controller only or serving its own radios too.
  Running it again on the same device changes the same setup. It goes through Change Guard and
  Review changes. See [Set up CAPsMAN](capsman.md#set-up-capsman).
- **A controller with radios of its own shows as Controller and AP.** A wifi controller whose own
  radios are managed by it was shown as Controller only.
- **Log drops per zone**, from Ron in
  [#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415). Each zone has a
  **Log drops** checkbox, so a noisy zone such as WAN can stay out of Firewall Logs while the
  rest still logs. See [Zones](devices.md#zones).
- **Logged drops are capped at 5 a second**
  ([#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369)). Logging every
  dropped packet kept rebooting Ron's hAP ac². The final drops now log at most 5 packets a second
  and drop the rest unlogged. Zones applied before this keep logging every drop until they're
  applied again; the Zones card says so and **Apply** updates them.

## 1.1.0-beta.45

- **Firewall Logs looks more like Ron's mockup** in
  [#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415): zones show as
  colored badges (untrust/WAN red, trust/LAN green, DMZ/guest amber, Router grey, any other zone
  its own color), each action has an icon, and the pager has page numbers with "Showing 1–100 of
  N". See [Zones](firewall-events.md#zones).
- **NAT rules can name the WAN interface**, from Ron's request in
  [#440](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/440). The Custom pattern
  has In. Interface and Out. Interface, so a netmap can say which uplink it uses, and 1:1 NAT has
  an optional WAN in-interface. The rule summary names the interface.

## 1.1.0-beta.44

- **Firewall Logs reads in zones**, from Ron's request in
  [#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415). On a device running
  [zones](devices.md#zones), In and Out become **From zone** and **To zone**, with "Router" for
  traffic to or from the router itself, and the chain is left out. A device already on zones
  shows them within the hour, or as soon as its Zones tab is opened.
- **Resolve names** on Firewall Logs shows client hostnames and reverse DNS in place of
  addresses, with the address on hover (#415). Off by default. See
  [Resolve names](firewall-events.md#resolve-names).

## 1.1.0-beta.43

- **nginx kept restarting after updating to beta.42** with an existing compose file
  ([#439](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/439), reported by Ron).
  The Let's Encrypt support needed a directory that only the new compose file provided, and on
  the read-only container nginx stopped before starting. It now uses space every compose file
  already has, so no compose change is needed, and if it can't, Let's Encrypt turns off and nginx
  starts anyway. The `acme_challenge` volume is gone from the compose files; an existing one is
  unused and can be removed with `docker volume rm`.

## 1.1.0-beta.42

- **Let's Encrypt certificates for the manager**, contributed by eskyuu in
  [#420](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/420). With a public DNS name
  and port 80 open, **Settings → Certificate** can get and renew a certificate by itself, show the
  last Certbot attempt, and use staging or a private ACME server with its own CA. The settings can
  also come from `.env`. Nothing changes until a domain is set. See
  [Let's Encrypt](configuration.md#lets-encrypt-acme).
- The nginx image is about 100 MB larger, for Certbot.

## 1.1.0-beta.41

- **Zone rules can name a hostname**, from Ron's request in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369): trust to untrust on
  587 to `smtp.outlook.com`, say. The router keeps an address list of every address the name
  resolves to, and the rule matches the list. See [Zones](devices.md#zones).
- **Zones can limit what the manager reaches on the router** to the API, API-SSL and SSH ports,
  the only ones it uses, instead of everything (#369).
- **Each site can have a map zoom** (#362): 1 (the world) to 19 (a building), 12 being about
  street level. The dashboard map opens at it when it shows only that site's devices. See
  [Sites](sites.md).
- **Switching to API-SSL or HTTPS explains "not enough permissions"**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)): which step the
  router refused, and that the user the manager logs in as needs the `full` group or the missing
  policies.
- **A bridge's MTU can be set**, from the bridge's **Edit** on the **Bridges** tab: a number, or
  `auto` for RouterOS's default. It's the MTU for the router's own traffic on the bridge; jumbo
  frames switched between ports only need the ports' MTU raised. A bridge can't carry more than
  the smallest L2 MTU of its ports, and RouterOS only answers "could not set mtu", so the manager
  says which ports are too small, and which can't go higher at all and have to leave the bridge.
  See [Bridges](devices.md#bridges).
- **A port's MTU stops at what its hardware takes**, and the form says what that is ("up to 10218
  on this port"). RouterOS quietly kept a lower MTU than asked when a port couldn't take it (a
  CRS510's management port stops at 2028), and the save reported success; now the manager
  refuses it, and says so if the device keeps a different value. The fixed 9216 limit is gone,
  so CRS3xx and CRS5xx ports can go to 10218. See [A port's MTU](devices.md#a-ports-mtu).
- **Saving a port no longer lowers its L2 MTU.** Every save sent the MTU, and setting it also
  set the L2 MTU to the MTU plus 8, so a comment edit on a port raised for VLAN tags or jumbo
  frames brought it back down. The MTU is now sent only when it changes, and the L2 MTU is only
  ever raised.

## 1.1.0-beta.40

- **Zone rules can be ICMP, or any IP protocol by number**, from Ron's request in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369). A custom rule can
  allow ICMP of one type (`8`) or type and code (`3:4`), or every type, and **Protocol #** takes a
  protocol number such as `89` for OSPF or `47` for GRE. Both can take a source and destination
  address. See [Zones](devices.md#zones).
- **Zones are easier to edit.** The matrix says that a cell opens what one zone can reach in
  another, and a zone that holds bridge ports says so on the zone itself. Rules can't see traffic
  through a bridge port, so the warning says what to use instead.
- **Switching to API-SSL or HTTPS works behind Cloudflare**, as in 1.0.14 below.

## 1.1.0-beta.39

**This update restarts Postgres, Redis and InfluxDB once**, because their settings changed. Your
data stays as it is.

- **Redis repairs a damaged data file instead of refusing to start, and the databases get 60
  seconds to stop cleanly**, as in 1.0.13 below. See
  [The databases during an update](configuration.md#the-databases-during-an-update).

## 1.1.0-beta.38

- **Zone rules can name addresses**, from Ron's request in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369). A custom rule in a
  zone pair now takes a source and a destination as well as ports: an address, a subnet or a range,
  with TCP, UDP or any protocol. WAN to DMZ can let one partner reach one server on 443, and LAN
  to the router can take SSH from the admin subnet only. Setups saved before keep exactly the rules
  they had. See [Zones](devices.md#zones).
- **Firewall Logs: a period, and logged rules on the Firewall tab**, contributed by aziz in
  [#437](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/437). Firewall Logs reads
  the last hour, 24 hours, 7 days or 30 days, in Grouped and Raw, and a link can open it with
  `?range=`. **Logged (N)** on the Firewall tab shows only the rules that log.
- **Clients hides more network devices**
  ([#363](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/363)): switches, routers
  and access points the manager doesn't manage, when they announce themselves over LLDP, CDP or
  MNDP as one. An IP phone that also reports itself as a bridge stays a client.
- **Clients no longer kept online by stale ARP entries, mirror rollouts on 16 MB-flash devices,
  and the CRS354's QSFP+ cages**, as in 1.0.12 below.
- **Dependencies**: vitest 5, vite 8.3.6, react-router 7.18.5, TanStack Query 5.106.1, lucide
  1.70, openid-client 6.8.9, otpauth 9.6.0, bullmq 6.7.1, and current Postgres, Redis and nginx
  images.

## 1.1.0-beta.37

- **Trunk ports carry a native VLAN**, as in 1.0.11 below: a trunk now accepts untagged frames
  into its native VLAN instead of dropping them, so a device that doesn't use VLANs works on a
  trunk port. **Tagged only** in the port editor keeps the old behaviour. See
  [Changing a port's VLAN](devices.md#changing-a-ports-vlan).

## 1.1.0-beta.36

- **PPP users and sessions**, from Hector's request in
  [Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85):
  **Tunnels & PPP** now reads one router's PPPoE servers, sessions and PPP users live. Operators
  can disconnect a session, turn a PPP user off or on, and turn a PPPoE server off or on. User
  and server changes run under Change Guard and can be reviewed first, and everything is in the
  audit log. Passwords aren't read. See
  [PPP users and sessions](network-services.md#ppp-users-and-sessions).
- **Clients leaves out your network devices**, as promised in
  [#363](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/363): the MAC addresses
  of managed devices (any interface or radio) and VRRP's virtual MACs no longer show as clients.
  The filter bar says how many are hidden, with **show** to bring them back.
- **Place a site on the map by hand**, as promised in
  [#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362): when editing a
  site, type a latitude and longitude or press **Pick on map** and click. It wins over the
  address, for sites the geocoder can't find or puts in the wrong place. See
  [Sites](sites.md).
- **A template from a device**, from Manuel's idea in
  [Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85):
  **Templates → From a device…** reads DNS, NTP, IP services, SNMP, remote syslog and the time
  zone off a device you've set up, and writes them as the commands that set them, in a new
  template to check before saving. Nothing secret is taken. See
  [A template from a device](commands.md#a-template-from-a-device).
- **Zones hide the RouterOS rules behind them**, from Ron's request in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369). With zones on, the
  Firewall tab reads as zones and what each can reach: the chains, jumps and returns that carry
  them out are folded away. **Show RouterOS rules** opens them, with their counters, and the
  browser remembers the choice. Following a log line's link to its rule opens them too.
- **Switch to API-SSL: a failure now says why**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)). When the
  manager's reply never reached the browser, for example because a reverse proxy in front of
  MikroTik Manager gave up while a router signed its certificate, the page said only "Could not
  enable API-SSL". It now says what happened, such as a lost reply with its HTTP status or no
  answer in time, and that the switch may still finish, and the device list refreshes to show it.
  Failures are also written to the backend log. Tested on RouterOS 6.49.21.
- **Switch to API-SSL could refuse its own check.** When a device that had been on API-SSL
  before was switched again and kept the certificate already on api-ssl, the certificate pinned
  the first time no longer matched, so the login that decides the switch was refused. The old pin
  is now cleared when a switch starts.

## 1.1.0-beta.35

- **Sessions**, the second part of Ron's
  [#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415): a new
  **Security → Sessions** page lists connections from NetFlow, one row each, the way a Palo Alto
  or Check Point traffic log reads. Each row has the client and server, the addresses NAT
  changed, application, bytes and packets each way, duration, and how it ended (closed, reset
  by client or server, no reply, aged out). Both directions of a connection, which RouterOS
  exports separately, become one row, through masquerade and port forwards too, and a long
  connection stays one row as it goes on. Turn it on per router with the new **Sessions**
  switch on **Network Services → NetFlow**; it is off by default and kept for 3 days. See
  [Sessions](sessions.md).
- **Menu: Firewall Logs and Sessions move under Security.** **Security** opens the security
  page as before and now unfolds to **Firewall Logs** and **Sessions** under it. **Events** is
  a single entry for device logs. Page addresses haven't changed, so bookmarks still work.
- **Routers behind NAT are recognised.** When NAT sits between the routers and MikroTik Manager,
  their flows all arrive from one address and couldn't be told apart. Now each router is
  recognised by when it booted, which every NetFlow packet carries and polling records, so its
  flows count under its own name and site on Traffic and NetFlow. Two routers that booted
  together still can't be told apart.
- **Zones on routers without FastTrack offload**, fixing Ron's failed **Turn on zones** in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369): the FastTrack rule
  was always written with `hw-offload=yes` on RouterOS 7, and some builds don't take that
  parameter, so the whole change was refused and Change Guard put the old firewall back.
  MikroTik Manager now asks the router which parameters a firewall rule takes and adds
  `hw-offload` only where it is listed. The **Forward basics** preset had the same problem and
  the same fix.

## 1.1.0-beta.34

- **Torch**, from Ron's request in
  [#416](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/416): a new card on a
  device's **Tools** tab shows the traffic on an interface live, flow by flow, refreshed every
  second, busiest first. Narrow it by source, destination, port and protocol. It stops when you
  press Stop or leave the page, and by itself after 10 minutes, and a device runs at most two at
  once ([Torch](devices.md#torch)).
- **Firewall Logs open grouped**, the first step on Ron's
  [#415](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/415): one line per device,
  rule, interfaces, protocol, source, destination and port, with a count and first and last seen,
  the way Palo Alto and Check Point show their logs. Retries and scans no longer fill the page.
  **Raw** shows every line as before, and a group's count opens its lines
  ([Grouped and raw](firewall-events.md#grouped-and-raw)). Lines on the input chain no longer show
  an output interface of "(unknown".
- **Zones**: **Review changes** works while Change Guard is holding the device after an earlier
  change. It only reads, but it was refused with "a protected change is still in progress"
  ([#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369)).
- Running and scheduling **bulk commands** is now for admins too, as in 1.0.9; operators can still
  cancel a run. Schedules an operator saved earlier keep running.
- Fixes from 1.0.9.

## 1.1.0-beta.33

- **Zones**, phase 2 of Ron's
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369): on the Firewall tab,
  group interfaces into zones and fill in a matrix of what each zone can reach, the other zones and
  the router itself: deny, everything, or chosen services and ports. MTM writes the whole IPv4
  filter table from it, one chain per open pair, and reports any change made outside MTM as drift,
  on the card and in Config Health. Applying keeps the rules that are already right and runs through
  Change Guard ([Zones](devices.md#zones)).
- **Change Guard**: Quick rules and **Tag all** now get a script-mode restore of just the firewall
  tables they touch, so with script mode on a revert no longer reboots the device.
- **Drawn ports** on the Ports tab, from Ron's mockup in
  [#412](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/412): RJ45 jacks, SFP cages,
  QSFP28 and QSFP-DD cages, and broken-out cages as their lanes in one cage outline, with link and
  activity lights. Up ports take your accent color. **Settings → General → Appearance → Faceplate
  ports → Tiles** brings back the old squares ([Appearance](configuration.md#appearance)).
- Broken-out QSFP lanes are labelled `1/1`, `1/2` and so on again, rather than `qsfp`.
- The faceplate's ports-per-row choice is remembered for each device, in this browser. A device
  you haven't set yet uses the last choice you made.
- **AP Radio TX Retries** remembers the band you picked, in this browser
  ([#410](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/410)).
- Fixes from 1.0.8.

## 1.1.0-beta.32

- **Scheduled bulk commands**, from Ron's request in
  [#359](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/359): **Schedule…** on
  Bulk Commands runs a command once, daily, weekly or monthly, or on your own cron expression, on
  chosen devices plus every device with a tag or in a site at the time it runs. Options to run only
  inside maintenance windows and to alert when it fails or doesn't run (a new **Scheduled command
  failed** alert). A time that passes while the manager is down is marked missed, never run late
  ([Schedules](commands.md#schedules)).
- **Which rule logged it**, from Ron's request in
  [#369](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/369): a firewall or NAT rule
  that logs gets a short tag in its log prefix, so a line on Firewall Events links to its rule, and
  a rule links to its lines. **Tag all** on the Firewall tab tags rules made elsewhere
  ([Which rule logged it](firewall-events.md#which-rule-logged-it)).

## 1.1.0-beta.31

- **Appearance**: a **System** theme that follows your computer's light or dark setting, seven
  accent colors or your own, and **Midnight** dark surfaces, under Settings → General, from
  [@kraken-XIV](https://github.com/kraken-XIV)'s proposal in
  [#329](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/329)
  ([Appearance](configuration.md#appearance)). Blue on Slate looks exactly as before.
- **Routing rules** on a device's Routing tab, from Ron's request in
  [#370](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/370): in order, each
  lookup's table and routes, and flags for a rule that repeats or is covered by an earlier one, a
  missing table, or a table with no active routes; add and remove through Change Guard
  ([Routing rules](devices.md#routing-rules)).
- **Traffic**: click an application to see the clients behind it, with each one's share, from
  [@azizfayziev](https://github.com/azizfayziev)'s
  [#366](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/366) step 1
  ([Traffic](traffic.md#what-it-shows)).
- **Graphs**: VRRP interfaces are left out of the busiest pick (their traffic is already counted on
  the VLAN and bond under them), and a PPPoE client's utilisation uses its port's speed
  ([#402](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/402)).
- **Topology**: a link colored by hand still turns red when it goes down or is blocked
  ([#403](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/403)).
- From 1.0.7: stale Change Guard restore points are cleared from devices, Postgres gets 256 MB of
  shared memory, and `minimatch` is updated in the build tooling.

## 1.1.0-beta.30

- **Device Logs and Firewall events open quickly on large log tables**, from
  [@thanhtrung5763](https://github.com/thanhtrung5763)
  ([#407](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/407)): indexes for the rows
  each page shows, built in the background after startup; pages read only the columns they show,
  keep the table on screen while the next page loads, and wait for you to stop typing before
  searching.
- **Config Health** no longer flags a VLAN interface added as a bridge port when it's an edge
  port, since an edge port sends no BPDUs, and says why the setup is a problem (the bridge's
  BPDUs go out tagged), from [@eskyuu](https://github.com/eskyuu)
  ([#404](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/404))
  ([What it checks](change-guard.md#what-it-checks)).

## 1.1.0-beta.29

- **Graphs, interfaces**, from [@azizfayziev](https://github.com/azizfayziev)'s check on beta.28
  ([#402](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/402)): the busiest pick
  no longer counts the same traffic twice (a bond rather than its members, a PPPoE client rather
  than its port); the picker lists ports in number order; a bond's utilisation uses its running
  members' speed together, and a port with no known speed is named; and a series that started
  inside the range says **Recorded since** ([Device graphs](devices.md#device-graphs)).
- **SMS inbox** on the LTE tab, and the data-cap rule can **delete the carrier's replies** to the
  reset SMS, from Stanley's request in
  [discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85)
  ([SMS inbox](cellular.md#sms-inbox)).

## 1.1.0-beta.28

- **Graphs**, a new device tab, from [@azizfayziev](https://github.com/azizfayziev)'s proposal
  ([#402](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/402), steps 2–4): CPU with
  peaks and per core, memory, connections (active, by protocol, NAT translations, new per second),
  firewall drops per chain with the top drop rules, several interfaces at once with utilisation and
  packets per second, and temperatures. One range for the tab, a shared hover cursor, section
  summaries, and sections only where the device has the data
  ([Device graphs](devices.md#device-graphs)).
- MLAG's **last flap** recognises a reboot whose RouterOS took minutes to come back (the link drops
  when the reboot starts), from [@azizfayziev](https://github.com/azizfayziev)'s check on his WAN
  pair ([#376](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/376)).
- **Brute-force protection**, a new Quick rules preset, from
  [@simonkrebsd3](https://github.com/simonkrebsd3)'s request
  ([#405](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/405)): bans an address that
  keeps opening new connections to SSH, WinBox, FTP, Telnet or a VPN server (L2TP/IPsec, PPTP,
  OpenVPN, SSTP), for an hour, a day or a week. The manager and any addresses you choose are never
  banned. Banned addresses show on the Firewall tab, with **Unban** and **Never ban**, and across
  the fleet on the Security page ([Brute-force protection](devices.md#brute-force-protection)).
- The **Configuration changed** alert says what changed, as a diff, from
  [@kamils777](https://github.com/kamils777)'s request
  ([#406](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/406)), cut to fit each
  channel ([Alerting](alerting.md)).
- Quick rules finds the manager's own address on devices without connection tracking (most
  switches), from its API session, so Management access adds it there too.

## 1.1.0-beta.27

- **Quick firewall rules**, from [@cybr4nx](https://github.com/cybr4nx)
  ([#330](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/330)): **Quick rules** on the
  Firewall tab adds presets close to MikroTik's defconf: input basics, management access (WinBox,
  SSH, the API and WebFig only from an address list, the manager's own address included), forward
  basics with optional FastTrack, and masquerade, with IPv6 versions of the input and forward
  presets. You choose the LAN and WAN, the dialog shows each rule and where it goes, rules already
  there are skipped, and Change Guard checks the whole preset against the manager's connection first.
  The Security tab's missing input firewall finding opens it
  ([Quick firewall rules](devices.md#quick-firewall-rules)).
- Follow-ups from [@azizfayziev](https://github.com/azizfayziev)'s testing of beta.26:
  - **Peaks** on the Hardware tab's CPU and memory chart are a light band from the average up to the
    peak, instead of a dashed line that zig-zagged; memory's only where it differs by more than two
    points, and the chart is taller ([#402](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/402)).
  - A port's **Errors & drops** says "0 errors · 0 drops in this range" when there were none, so it's
    clear it was checked.
  - MLAG's **last flap** is marked **(reboot)** when a peer restarted around then
    ([#376](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/376)).

## 1.1.0-beta.26

- **MLAG peer link**, from [@azizfayziev](https://github.com/azizfayziev)'s proposal
  ([#376](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/376)): a block of its own
  between the two peers, with each member side by side (state, speed, link-downs, errors in the
  last 24 hours), the VLANs it carries with VLAN 1 called out, a check that each side's LACP partner
  is the other peer, and the last flap. A peer link cabled to another device is a critical finding.
  Peers are also paired when neighbour discovery only reports the link from one end
  ([MLAG](network-services.md#mlag)).
- **Peaks and drops**, from [@azizfayziev](https://github.com/azizfayziev)
  ([#402](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/402), the first step):
  CPU and memory history on the **Hardware** tab shows the highest reading in each 5 minutes as a
  dashed line over the average, and a port's traffic panel shows its **Errors & drops** on their
  own scale. Drop counters are recorded from this release.
- **Let's Encrypt for reverse proxy rules**, for [@ronchan44](https://github.com/ronchan44)
  ([#358](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/358)): for a public host
  name, choose **Let's Encrypt** as the rule's certificate. The router requests it (RouterOS 7.22 and
  later) and renews it itself; the rule shows its progress, Let's Encrypt's reason if it fails, and
  **Try again**, **Get the real certificate** (after testing on the staging server) and **Renew now**
  ([Let's Encrypt](certificates.md#lets-encrypt)).
- **Change Guard leaves no restore points behind.** Each protected change saves a restore point
  on the device and removes it afterwards, but one could be left on its flash when a revert fired,
  the manager restarted mid-change, or the device couldn't be reached to clean up. Every protected
  change now also removes older restore points whose revert is no longer armed.

## 1.1.0-beta.24

- **Firmware tab** on the device page, from [@davidcoulson](https://github.com/davidcoulson)
  ([#400](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/400),
  [#401](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/401)): the RouterOS and
  RouterBOOT check and install moved off the Config tab into a tab of their own, between Config and
  Config History, with a link to the fleet Firmware page. The dashboard's "Updates available"
  banner opens each device's Firmware tab, and has its own link to upgrade several devices
  ([Firmware](firmware.md)).
- **MLAG** fixes from [@azizfayziev](https://github.com/azizfayziev)'s testing
  ([#376](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/376)):
  - The first poll after an upgrade no longer counts as a state or role change, which had turned
    every pair amber for a day.
  - A pair with only warnings is labelled **warning**, not **degraded**.
  - A bond set up for a switch that isn't cabled yet shows as grey **unused** rather than red.
    One that was up and went down on both peers stays red, with a warning.
  - The primary is on the left in every pair.

  ([MLAG](network-services.md#mlag))

## 1.1.0-beta.23

- **Reverse proxy**, a new tab on **Operations → Certificates** (now **PKI** and **Reverse proxy**),
  for [@ronchan44](https://github.com/ronchan44)
  ([#358](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/358)): RouterOS's reverse
  proxy (7.22 and later) across the fleet. Add, edit and remove host-name rules that pass HTTPS to
  web servers behind a router, with a certificate from the device or one the manager's CA issues
  and renews. When WebFig's HTTPS would clash with the proxy on port 443, you choose which moves
  ([Reverse proxy](certificates.md#reverse-proxy)).

## 1.1.0-beta.22

The fix of [1.0.6](#106): Change Guard expands interface lists such as `tagged=all` in a bridge's
VLAN table, so editing one port's VLANs no longer warns that a different port, the one management
arrives on, would leave the VLAN ([Change Guard](change-guard.md)).

## 1.1.0-beta.21

- **Netinstall**, a new page under Network Services, for
  [@ronchan44](https://github.com/ronchan44)
  ([#310](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/310)): reinstall RouterOS
  on a device from a router running the netinstall package (RouterOS 7.24 or later). Install or
  remove the package, add server entries, watch devices etherboot and start their installs, and
  download install files ahead of time. An entry always names the device it installs, or waits
  for each install to be started, and the manager won't let an install's downloads fill flash or
  RAM ([Netinstall](network-services.md#netinstall)).

## 1.1.0-beta.20

- **Tunnels & PPP**, a new page under Network Services, for
  [@ronchan44](https://github.com/ronchan44)
  ([#310](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/310)): every IPsec peer,
  PPPoE server and client, active PPP session, and EoIP, GRE and IPIP tunnel across the fleet,
  with its state, how long it's been up and when it changed. Problems are listed first.
  Read-only, from the slow poll ([Tunnels and PPP](network-services.md#tunnels-and-ppp)).
- **Known CVEs count in the hardening score.** A device whose RouterOS version has known
  vulnerabilities gets a **Known RouterOS vulnerabilities** finding, at the severity of the worst
  one, which counts against its score and the fleet's like any other finding and can be muted.
  Before, CVEs were listed on the Security page but didn't affect the score
  ([RouterOS vulnerabilities](security.md#routeros-vulnerabilities)).
- **MLAG**, a new page under Network Services, from
  [@azizfayziev](https://github.com/azizfayziev)'s proposal
  ([#376](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/376)): each MLAG pair's
  state and roles, the peer link, the MLAG bonds side by side, and checks for what goes wrong:
  split brain, a peer link down, single-homed and miswired bonds, VLANs missing from the peer
  link, settings that differ, and heartbeat and host-sync storms from the logs. An **MLAG
  degraded** alert reports the critical ones ([MLAG](network-services.md#mlag)).
- **Topology links from OSPF**, from [@pimlie](https://github.com/pimlie)
  ([#373](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/373)): routers that only
  see each other across a tunnel are joined on the map by their OSPF adjacency, an unmanaged one
  is a node named by router ID, and a lost adjacency shows as down
  ([How links are found](topology.md#how-links-are-found)).
- **Tunnel down** alert: an IPsec peer, EoIP, GRE or IPIP tunnel, or PPPoE client that was up has
  been down for the threshold ([Alerting](alerting.md)).
- **Clients** columns can be hidden and resized, as on Devices, from
  [@cybr4nx](https://github.com/cybr4nx)
  ([#336](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/336),
  [Clients](clients.md#the-list)).
- Topology port labels show the near end's bond too, from the device's own bonds, so an uplink
  between two LAGs reads `Po9·sfp9 ↔ Po1·sfp2`, from
  [@azizfayziev](https://github.com/azizfayziev)
  ([#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)).

## 1.1.0-beta.19

- **Config Health finds access ports left in other VLANs.** Before 1.0.4, setting a trunk to
  access in the port editor left it tagged in the VLANs it had carried, so the switch kept
  sending them out of it. The check names the port and the VLANs, and **Fix it** saves it as
  access again, under Change Guard
  ([Config Health](change-guard.md#what-it-checks)).
- **Backups without SSH**, for [@ronchan44](https://github.com/ronchan44)
  ([#392](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/392)). A device with
  SSH off or refusing is backed up over the API instead, on RouterOS 7.13 or later: the same
  export, written to a file on the device, read back and deleted. It only runs with plenty of
  storage free, and the result is byte for byte what SSH gives
  ([Devices with SSH off](backups.md#devices-with-ssh-off)).
- Dependency updates: React 19.3.1, TanStack Query 5.106, date-fns 4, lucide-react 1.68,
  eslint-plugin-security 4.2.1 and @types/node 26.6.6.

## 1.1.0-beta.18

- **Port labels** on the topology map, a new choice under **Display**, from
  [@azizfayziev](https://github.com/azizfayziev)
  ([#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)). Short labels in
  beta.15 dropped the bond a port is in, so a LAG looked like a plain cable. The new default,
  **Short + bond**, keeps it (`Po1·sfp1`). **Short**, **Full** (as RouterOS reports it) and
  **Off** are the others, and hovering a link shows its full port names
  ([How links are found](topology.md#how-links-are-found)).
- A device's **SSH key** card links to **Settings → SSH Keys**, which installs keys on every
  device in a site at once
  ([#393](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/393),
  [SSH keys](ssh-keys.md#fleet-wide-deployment)). Settings tabs can now be linked to and stay
  put on reload.

## 1.1.0-beta.17

**AI connections**, built on [@Bigben83](https://github.com/Bigben83)'s read-only MCP connector
([#340](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/340),
[AI connections](ai-connections.md)):

- AI tools can review what the manager has stored: sites, devices, security findings, config
  health, CVE matches, interfaces and event metadata. They can't change anything or connect to
  devices, passwords and keys are never included, and each call is in the audit log.
- Set up under **Settings → AI Connections**: switch on **MCP** (Claude, ChatGPT, LM Studio,
  Open WebUI), **OpenAPI** (Open WebUI tool servers) or both. Each lists its addresses once on.
- MCP signs in with an **AI connection token** or with **OAuth** through your identity
  provider. OpenAPI uses a token. Tokens are made on the same page, can be limited to some
  sites, and work nowhere else in the API.

## 1.1.0-beta.16

Less clutter:

- The topology page's **Cards** and **Links** settings are in one **Display** popup at the top
  of the page ([Topology](topology.md#compact-view)). What you'd chosen is kept.
- **User Manager** is in the sidebar only once a device in the selected site is found running
  it. **Sync** on a device now always checks for it, so after switching it on, Sync that device
  and the page appears ([User Manager](user-manager.md#which-devices-are-shown)).

## 1.1.0-beta.15

Follow-ups to the topology map from [@azizfayziev](https://github.com/azizfayziev)
([#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)):

- An opened **N hosts** chip puts its hosts in a row under it. Before, a host could land far
  across the map, wherever it had been saved when it had a card of its own.
- Shorter port names on links: `e17` and `sfp1`, without the `bridge/` and `bridge/bonding/`
  RouterOS puts in front in LLDP. Hover a label for the full names
  ([How links are found](topology.md#how-links-are-found)).
- A Cisco AP whose platform is only "Cisco" is recognised by its LLDP system description, which
  discovery now keeps. It shows as an access point after the next slow poll.

## 1.1.0-beta.14

**A more readable topology map, part three**, from
[@azizfayziev](https://github.com/azizfayziev)'s proposal
([Topology](topology.md#layout), [#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)):

- A tiered layout. Each device hangs under its way up, the uplink the client connection path
  already follows, so the gateway router is on top, then core, access and APs. Before, the
  spanning-tree root was on top, often a switch above its router. Two gateway routers share the
  top row; a WireGuard or other tunnel peer sits beside its router instead of among the switches;
  an unmanaged switch a device goes up through is drawn between them. Arrangements saved by hand
  are kept; **Reset layout** applies the new one.
- A **Compact** view (**Cards** at the top of the page): icons with a status dot, name and
  address, and a chip for the role (Gateway, CAPsMAN, CAP, STP root). **Detailed** stays the
  default.
- A neighbour that advertises only "bridge" but calls itself an access point (a Cisco 9120) is
  shown as an access point, not a switch.

## 1.1.0-beta.13

The fix of [1.0.5](#105), reported by [@ronchan44](https://github.com/ronchan44): after Backup
all or Sync config, the dashboard lists each device that failed and why, rather than only the
count ([Backing up every device](backups.md#backing-up-every-device)).

## 1.1.0-beta.12

**Capacity & health card, after a fleet of 152 devices**, from
[@azizfayziev](https://github.com/azizfayziev)'s testing of beta.9
([#368](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/368)):

- Memory moves a device up only when it's 75 % or more **and** at least 10 points above that
  device's own lowest in the last 7 days. Access points such as the wAP ax sit near 90 % all
  week; they no longer fill the card and push the busy routers off it, and memory that climbs
  (a leak) still comes first. High memory is still colored, and its hover says which it is.
- The shared name prefix is worked out from the rows on show, so one differently named device
  further down the list (an out-of-band `99-SITE-MGMT`) no longer stops `01-SITE-` being hidden.
- Faster. The 14-day baselines behind the "unusual for this hour" insights were read again on
  every dashboard refresh, and were most of its time; they're now kept for the hour. The 24h
  CPU graphs and the 7-day memory low are refreshed in the background, and dashboards loading at
  the same time share one query. The response's `Server-Timing` header shows where the time went.
- In a narrow window the Capacity and Security posture cards stack instead of squeezing the
  device names to nothing, and on a phone the card drops its 24h graphs.

**A more readable topology map, part two**, from aziz's testing of part one
([Topology](topology.md#how-links-are-found),
[#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)):

- Two devices heard again over VLAN, VRRP, bridge or bond interfaces draw one line, the cable,
  with a **+N** that lists the rest on hover. Two routers with one cable and fifteen CDP
  sightings on `vlan10`...`vrrp98` drew sixteen lines.
- Computers that send LLDP with no name or capabilities become one **N hosts** chip per switch,
  opened with a click, instead of a row of "Unknown" cards.
- Links leaving the same side of a card are spread along it in the order of where they go, so
  their lines and labels no longer pile up at the middle.
- A link heard over a tunnel (WireGuard, EoIP, GRE...) is drawn dotted.

## 1.1.0-beta.11

**A more readable topology map, part one**, from
[@azizfayziev](https://github.com/azizfayziev)'s proposal. Links are curved now, leaving the
bottom of the upper card and entering the top of the lower one, so the map reads top-down.
**Links** at the top of the page switches back to straight lines. A device heard over CDP or MNDP
on a port where LLDP names a different neighbour is no longer drawn as cabled to that port: it's
behind that neighbour. Those links tied routers straight to access points behind a switch
([Topology](topology.md#arranging-the-map),
[#367](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/367)).

**Export the topology map** as a PNG or SVG with **Export** on the Topology page: the whole map
as it's shown now, not only the part on screen ([Exporting the map](topology.md#exporting-the-map)).

Also the fix of [1.0.4](#104): setting a trunk port to access now takes it out of the VLANs it
was tagged on, and the port editor shows such a port as access.

## 1.1.0-beta.10

**Jump hosts say why, in time**, from [@KevinGinger](https://github.com/KevinGinger). With
forwarding off on a RouterOS jump router, editing a device to go through it used to end in
"Timed out connecting to the device". It now gives RouterOS's reason and the command that fixes it
(`/ip ssh set forwarding-enabled=local`) within the same 10 seconds, and polls, **Test** and
SSH commands do the same within their own time. A device added over SSH only gives the jump
host's reason once instead of twice ([Jump hosts](jump-hosts.md),
[#391](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/391)).

## 1.1.0-beta.9

**A more readable Capacity & health card**, from [@azizfayziev](https://github.com/azizfayziev)'s
proposal. On the dashboard's **Operations** tab the card now lists the busiest CPU first, and
memory only moves a device up once it reaches 75 %. RouterOS memory use hardly changes, so it
used to decide the order on its own. A name prefix shared by every device (`01-SITE-`) is shown
once above the list instead of cutting off every name, and each row shows the model under the
name. Loads under 50 % are grey, so the one device running hot stands out. A small graph shows
each device's CPU over the last 24 hours, with a dashed line at 75 % and a dot at the day's
peak, and a tick on the bar marks that peak too, so a spike can be told from a steady load
([#368](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/368)).

## 1.1.0-beta.8

**The IPv6 firewall.** The **Firewall** tab has an **IPv4** / **IPv6** switch. IPv6 has the same
address lists, filter rules and NAT as IPv4 (IPv6 NAT needs RouterOS 7), with the same editing,
reordering, counters and **Review changes**. Change Guard can't predict IPv6 lockouts yet, so
IPv6 changes run with auto-revert, which is required when the manager connects to the device
over IPv6 ([Change Guard](change-guard.md#firewall-rules),
[#312](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/312)).

Also: if Change Guard is set to script mode, an IPv6 firewall change or a VLAN interface change
that has to be undone is now reverted on its own, without restoring a backup and rebooting the
device.

## 1.1.0-beta.7

**Add, edit and remove VLAN interfaces.** The **VLAN interfaces** card on a device's **VLANs**
tab used to be read-only. Now it can create a VLAN interface on a port, bond or bridge (with an
IP address if you like), change its VLAN ID, parent, name, MTU or comment, disable it, or remove
it along with its addresses. Every change runs under Change Guard and can be previewed with
**Review changes**. Changing the VLAN ID or parent of the VLAN interface the manager reaches the
device through is now predicted as a lockout, including a VLAN it's stacked on
([VLAN interfaces](devices.md#vlan-interfaces),
[#309](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/309)).

## 1.1.0-beta.6

**Jump hosts**, from [@KevinGinger](https://github.com/KevinGinger): reach devices the manager
can't connect to directly through an SSH connection to a router (or any SSH server) that can.
Add jump hosts under **Credentials**, then pick one per device, or as a site's default for new
devices. Device API and SSH connections go through it, one shared connection per jump host, with
its host key pinned. On a RouterOS jump router, allow forwarding with
`/ip ssh set forwarding-enabled=local`. While devices use a jump host, only a fleet admin can
change its address, port or host key ([Jump hosts](jump-hosts.md),
[#375](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/375)).

## 1.1.0-beta.5

The fixes of [1.0.3](#103), for the beta channel: the dashboard no longer warns about missing
backups for devices whose configuration hasn't changed, and co-channel overlap is counted per
controller and per site. Also routine dependency updates.

## 1.1.0-beta.4

The first new features of 1.1, both from
[@jenserling](https://github.com/jenserling):

- **12- or 24-hour time.** Times show in 24-hour format by default. Fleet admins set the
  default for everyone under **Settings → General**, and each account can choose its own
  ([Time display](configuration.md#time-display),
  [#343](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/343)).
- **Wireless Systems and the antenna aligner.** A new device type, shown as **WS**, for outdoor
  point-to-point, point-to-multipoint and CPE radios. These devices get an **Antenna aligner**
  tab with live signal from one or both ends of a link, per-chain readings, SNR, CCQ, link
  rates, a signal history and an optional tone. It only reads from the radios and never
  changes their settings. Existing radios keep their type until you change it in Edit Device
  ([Antenna aligner](antenna-aligner.md),
  [#344](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/344)).

## 1.1.0-beta.3

The fixes of [1.0.2](#102), for the beta channel: log collection uses much less CPU (thanks to
[@KevinGinger](https://github.com/KevinGinger),
[#374](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/374)), and the backend image
no longer copies a checkout's local packages into the build.

## 1.1.0-beta.2

The security fixes of [1.0.1](#101), for the beta channel. Update as soon as you can.

## 1.1.0-beta.1

No new features yet. This beta upgrades the major libraries underneath the app, so they get
tested before the 1.1 features land on top of them: Express 5, BullMQ 6 and ioredis 6,
openid-client 6 (SSO), recharts 3, zustand 5 and TypeScript 6. Pages, charts and sign-in
should look and work as they did on 1.0. If something doesn't,
[open an issue](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues) and say you're
on the beta.

One thing to check if you use SSO: the **Issuer URL** has to be the issuer your provider
names in its discovery document. A trailing slash either way is fine, but an IP address or a
different hostname for the same provider is now refused, and **Test discovery** gives the URL
to use instead ([SSO / OIDC](sso-oidc.md)). Signing in with the local admin isn't affected.

# MikroTik Manager 1.0

Released on Sunday 1 November 2026, after a week of release candidates (1.0.0-rc.1 to rc.9)
tested on real fleets.

1.0 is the first stable release: a version to run in production, where updates on the 1.0.x
line only fix things. 1.0.46 was its last release: from 1.1.0, only 1.1.x gets fixes. It's the result of more than 130 beta releases since April 2026, many of them
shaped by people running MikroTik Manager on their own fleets.

## 1.0.46

Released on Sunday 29 November 2026. One fix.

- **The topology map no longer takes another switch for a managed device with the same name.**
  A neighbour with no address and a MAC the manager doesn't know was matched to a managed
  device by name alone. Replacing a UniFi switch with a MikroTik that took its name, while the
  UniFi was still connected, drew the UniFi's links on the MikroTik, on ports like "Port 13" it
  doesn't have. A name now only matches a neighbour that reports itself as MikroTik, or reports
  no platform. The map corrects itself on the next poll.

## 1.0.45

Released on Sunday 29 November 2026. Two fixes.

- **Guest WiFi no longer adds dead SSIDs on a legacy CAPsMAN access point.** On the legacy
  wireless package, the setup didn't see that a CAP hands its radios to the controller, so it
  added the guest SSID to them, and RouterOS left those interfaces disabled (#517). It now skips
  the controller's radios and says so, as it already did on the newer wifi package, or stops if
  every radio is the controller's. A guest network for CAPs belongs on the controller.
- **A failed backup download no longer stops the backend.** If the file behind a Settings →
  Backup & Restore download couldn't be read, the error went unhandled and took the backend down
  with it. The download now just fails, and a cancelled one no longer leaves the file open.
  Thanks to [@ofri-peretz](https://github.com/ofri-peretz) for the fix (#518).

## 1.0.44

Released on Sunday 29 November 2026. Three fixes.

- **A repeater no longer lists its upstream access point as a client.** A legacy wireless device
  running as a station (a repeater with no cable) lists the access point it's connected to in its
  registration table, and MTM took that for a wireless client, so the router showed up as a
  client of the repeater (#514). That entry is left out now.
- **Clients show their name and address when an access point places them.** Each device that
  sees a client keeps its own record of it, and the Clients page shows the one that says where
  the client is, often an access point or switch. Only the DHCP server, or a device with the
  client in ARP, knows its name and address, so those clients were listed without either. A
  blank is now filled from another device in the same site that knows it (#514).
- **No rate limiter warning after a restart.** The rate limiter connected to Redis on the first
  request, which then found it still connecting and logged "Redis unavailable, using in-memory
  fallback". It connects at startup now, and during a real Redis outage the warning is logged
  once a minute rather than for every request.

## 1.0.43

Released on Sunday 29 November 2026. One fix.

- **A Redis outage no longer floods the backend log.** While Redis was down, the job queues
  printed every failed reconnect in full, dozens a second, repeating the one-line "Redis error"
  the backend already logs. When the backend shut down after Redis, which can happen during a
  host reboot, ioredis also printed "Unhandled error event" for each retry. Both are gone, and
  any other queue error is still logged.

## 1.0.42

Released on Saturday 28 November 2026. One fix.

- **Adopting a device reports its result instead of a false failure.** The page gave up on the
  adoption after 30 seconds, and a static adoption takes about that long, so it could report a
  failure just before the device was registered, and the device then showed up anyway. The page
  now waits up to four minutes, which also covers DHCP adoptions that wait for a lease. When the
  device doesn't answer ping or rejects the password, the backend log now says so.

## 1.0.41

Released on Saturday 28 November 2026. One fix.

- **Changing only an SSID's VLAN ID in Wireless Settings applies it.** The page sends only what
  changed, and the VLAN ID was applied only together with a bridge, so a VLAN-only edit saved
  without changing anything on the device. The VLAN is now set on the radio's bridge port
  whenever it's sent: its PVID, an untagged member of that VLAN, and out of the VLAN it was
  untagged in before. Before, a radio moved to a new VLAN could stay listed in the old one too.
  Its tagged VLANs are left alone, so a wireless link that carries tagged VLANs keeps them.

## 1.0.40

Released on Friday 27 November 2026. One fix.

- **Turning on VLAN filtering on a new device warns instead of predicting a lost connection.**
  On a default config the bridge's VLAN table is empty and every port is on PVID 1. Change Guard
  showed turning on VLAN filtering in red, as cutting management. RouterOS adds VLAN 1 from the
  PVIDs, so management keeps working, but only through that automatic entry. It's now a warning
  that says which entry to add first: VLAN 1 with the bridge and the port management arrives on
  as untagged members. A management port on another PVID, or one that takes only tagged frames,
  is still shown in red.

## 1.0.39

Released on Friday 27 November 2026. Two fixes.

- **Polling recovers when Redis starts after the backend.** After a host reboot Docker restarts
  the containers in any order, so the backend could start before Redis. Polling, the scheduler and
  live updates then stayed broken, with "Connection is closed", until the backend was restarted
  by hand. The backend now waits for Redis before starting them, and its log says "Waiting for
  Redis" until it answers. Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev) for the
  report ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).
- **OIDC sign-in works with providers that sign ID tokens with ES256**, such as Kanidm
  ([#511](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/511)). Sign-in expected
  RS256 and failed with "unexpected JWT alg received". When the provider doesn't offer RS256, the
  algorithm it does offer is used. Thanks to [@judahrand](https://github.com/judahrand).

## 1.0.38

Released on Thursday 26 November 2026. A security fix, reported by [@judahrand](https://github.com/judahrand);
update as soon as you can. And one topology fix.

- **Firmware and wireless pages keep to the account's role and sites**
  ([GHSA-mcr6-fpx6-h5p9](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-mcr6-fpx6-h5p9)).
  - Starting a rollout needs what creating it does: admin on every device in it when it holds
    post-upgrade commands, operator otherwise. An operator could start a rollout an admin had
    made, and so run its post-upgrade commands.
  - A scheduled rollout is checked again when it comes due, against the account that scheduled
    it as that account is now. One that has since lost access to its devices, or was removed,
    no longer upgrades them: the rollout is cancelled with the reason on each device. Rollouts
    scheduled before this release have no account recorded and run as before.
  - A firmware mirror is managed by the site its package server is in now, not the site it was
    set up in, and only clients in a site you administer are reconfigured. A device moved to
    another site could still be changed from the one it left.
  - **Wireless → RF** TX quality, with no device chosen, showed every device in the fleet to an
    account limited to some sites. It shows that account's sites only.
  - **CAPsMAN** under a controller showed a CAP's name, status and interfaces even when the CAP
    was in a site the account can't see.
- **Two RouterOS 6 devices on a wireless link are joined on the topology map.** RouterOS 6
  doesn't report a bridge id, only its MAC, so a v6 bridge never matched the device below it.
  The id is now built from the bridge's priority and MAC. Thanks to
  [@Chillwifi-dev](https://github.com/Chillwifi-dev) for the report
  ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).

## 1.0.37

Released on Thursday 26 November 2026. Two fixes: duplicate addresses and RouterOS 6 on the topology map.

- **Duplicate addresses are checked per VRF, and point-to-point addresses are left alone.** The
  configuration audit warned about the same address on two interfaces even when they were in
  different VRFs, or on point-to-point links (a /32 whose network is the far end, MikroTik's
  equivalent of IP unnumbered). It now groups addresses by VRF, from `/ip/vrf` on RouterOS 7
  and `/ip/route/vrf` on RouterOS 6, and skips a /32 whose network differs from the address.
  The same loopback on two interfaces is still flagged. Thanks to
  [@eskyuu](https://github.com/eskyuu) (Steven) for the pull request
  ([#490](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/490)).
- **A RouterOS 6 device gets its spanning-tree link on the topology map.** RouterOS 6 names the
  bridge at the far end of a root port `designated-bridge`, where RouterOS 7 says
  `designated-bridge-id`, and only the v7 name was read, so a v6 device with a valid root port
  showed "No known connections". Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev)
  for the report and the prints ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).

## 1.0.36

Released on Wednesday 25 November 2026. A fix for static routes.

- **A route with an invalid destination is refused before you add it.** The **Routing** tab
  took a destination such as 10.100.32.256/24, Review changes didn't flag it, and only the
  router refused it at apply. The form now says why and holds **Add Route** and **Review
  changes** until it's fixed, and the server refuses the same. A gateway that reads as an
  address but isn't one (192.168.1.256) is refused too. Thanks to
  [@ronchan44](https://github.com/ronchan44) (Ron) for the report
  ([#505](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/505)).

## 1.0.35

Released on Tuesday 24 November 2026. Two fixes from Ron's reports.

- **Editing an IP address has Review changes.** Changing an address in place on the device's
  **Config** tab now has a **Review changes** button, as adding one does, so you see what the
  change does before you save it. An address that is the network or broadcast address of its
  prefix, such as 192.168.33.0/24 or 192.168.33.255/24, is refused, with a host address
  suggested. Thanks to [@ronchan44](https://github.com/ronchan44) (Ron) for the report
  ([#505](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/505)).
- **The Connected Clients tooltip shows whole clients.** It read 3.8 when the chart averaged
  samples; it now rounds to 4 ([#504](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/504)).

## 1.0.34

Released on Tuesday 24 November 2026. A fix for CAPsMAN.

- **A CAP's Connected Clients chart counts its clients.** On a CAP of the legacy CAPsMAN, the
  chart on the device's **Radios** tab read 0 all the time: the CAP's own registration table is
  empty, since its clients are listed on the controller. It now takes the controller's count for
  that radio when it's the higher one. Thanks to [@ronchan44](https://github.com/ronchan44) (Ron)
  for the report ([#504](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/504)).

## 1.0.33

Released on Monday 23 November 2026. A label fix for Traffic.

- **Traffic's data health labels say what they count.** **Attribution rate** counted packets from
  a device MTM recognised as the exporter, not packets matched to a client, so it could read 100%
  while **Unattributed (local)** was large. It's now **From known exporters**, and **Flows
  attributed** is now **Flows counted**, since it includes flows in Unattributed (local). Thanks to
  [@godlessmind](https://github.com/godlessmind) for the screenshots
  ([Discussion #486](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/486)).

## 1.0.32

Released on Sunday 22 November 2026. A fix for Traffic.

- **Downloads through a router with a private WAN address are counted for the right client.**
  A router behind an ISP modem or CGNAT (its WAN address 192.168.x, 10.x or 100.64.x) had nearly
  all of its downloads shown in Traffic as **Unattributed (local)**, while uploads went to the
  right clients. Downloads are recorded at the WAN, addressed to the router, and the LAN client
  was taken from the post-NAT address only when the WAN address was public. It is now taken
  whenever that address is local. Traffic already recorded stays where it is. The Traffic page
  docs now say what Unattributed (local) means (Discussion #486, from
  [@godlessmind](https://github.com/godlessmind)).

## 1.0.31

Released on Saturday 21 November 2026. A security fix, and hardening from an outside review of
1.1; update soon if you have viewers or `read` API tokens.

- **Viewers and read-only API tokens could read command output, which can contain secrets**
  ([GHSA-rr75-cq8g-v6gq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-rr75-cq8g-v6gq)). What
  each device printed for a command run, and the run's CSV export, needed only viewer access, and
  only `{{secret:...}}` values were masked in it. A run that printed Wi-Fi or WireGuard keys showed
  them to accounts that see `••••••••` everywhere else. Output is now for operators and admins;
  viewers see each device's status and errors, with a note saying why. If viewers or `read` tokens
  may have read such a run, consider changing those secrets.
- **Removing one device's SSH key could remove another's.** The match was on the start of the key's
  comment, so revoking device 1's key also took device 12's, which then lost SSH. It now matches
  that device's keys only.
- **Changing your password, and setting up or turning off two-factor, have a limit per account**
  (10 tries per 15 minutes), so a stolen session can't keep guessing the account password. The
  two-factor lockout counter can no longer be left without an expiry by a restart.
- **Smaller hardening**: scripts, styles and images carry the same security headers as pages; a
  negative or non-numeric `?limit=` gets the default instead of an error; only admins are told the
  admin account still has its default password; the username in the SSH key import is quoted.

## 1.0.30

Released on Saturday 21 November 2026.

- **Devices that get their updates from the package mirror now show them everywhere.** The
  Firmware page knew the mirror held a newer version for a device, but the Dashboard, the device
  list, the device's own page, alerts and reports only went by the device's own check with
  MikroTik, which finds nothing on a switch with no internet. They now count the mirror too,
  within about ten minutes of a sync, in Dark Site Mode as well. **Install & Reboot** on such a
  device says to upgrade it with a mirror rollout instead of calling it up to date
  ([Local package mirror](firmware.md#switching-devices-to-the-mirror)). Thanks to
  [@ddavehauser](https://github.com/ddavehauser) for [#482](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/482).

## 1.0.29

Released on Friday 20 November 2026. Two security fixes from the 1.1 security review, and a
RouterBOOT fix from Steven Wilton ([@eskyuu](https://github.com/eskyuu)); update soon.

- **A long version string from a device could stall the manager**
  ([GHSA-vf5h-hmmw-67wq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-vf5h-hmmw-67wq)). The poller compares the RouterBOOT
  versions a device reports before storing them, and the parser slowed with the square of their
  length: 200,000 characters held up the web UI, API and polling for about 19 seconds. Real
  RouterOS doesn't send such a thing, but a fake RouterOS API server added as a device could.
  Version strings are now cut to 64 characters before they're read.
- **Site-limited operators could rename neighbours on other sites' maps**
  ([GHSA-3cq7-qcrg-vqj5](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-3cq7-qcrg-vqj5)). The part of 1.0.28's fix that was
  missed: the name and type of a discovered neighbour, which show on every site's map. A
  site-limited account now names only the neighbours on its own part of the map.
- **RouterBOOT upgrades said a device "didn't restart when asked (twice)" when it had.** The
  check compared uptime with a reading taken just after the first reboot, so a device that took
  longer than that to come back from the second looked like it never went down. It now counts
  the time since that reading, and a changed bootloader version also proves the restart. Thanks to
  Steven Wilton ([@eskyuu](https://github.com/eskyuu)) for [#481](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/481).
- **Hardening from the review**: pasted certificates are read in linear time (a 10 MB field of
  BEGIN lines took a long while), and generated command secrets use every character equally
  often.

Also in 1.1.0-beta.75.

## 1.0.28

Released on Friday 20 November 2026. A security fix; update soon if you use per-site roles.

- **Accounts limited to some sites saw, and could rearrange, other sites' parts of the map**
  ([GHSA-97cq-mgp7-9p5f](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-97cq-mgp7-9p5f)). The discovered-devices list showed neighbours
  heard anywhere in the fleet, with their addresses and the names of devices managed in other
  sites, and the topology map sent every site's hidden links, positions and link colors. An
  operator in one site could also move, recolor, hide or show links on another site's map. A
  site-limited account now sees only what its own sites' devices heard and its own part of the
  saved map, and changes it only where it's an operator or admin. No device logins or settings
  were exposed. Found in the 1.1 security review.

Also in 1.1.0-beta.74.

## 1.0.27

Released on Thursday 19 November 2026.

- **AP Radio TX Retries says why it's empty under legacy CAPsMAN.** The card works from each
  client's CCQ, which a legacy `wireless` radio reports in its own registration table. Once
  CAPsMAN manages the radio, its clients show only on the controller, whose
  `/caps-man registration-table` has no CCQ, so there is nothing to chart. The card now says
  so, rather than suggesting only Wi-Fi 6/7 radios lack it. Thanks to Ron
  ([@ronchan44](https://github.com/ronchan44)) for
  [#470](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/470) and the prints that
  confirmed it.

Also in 1.1.0-beta.73.

## 1.0.26

Released on Thursday 19 November 2026. Performance on large fleets, all from
[@JohnDepon](https://github.com/JohnDepon), who measured MikroTik Manager polling 126 devices
and fixed what held it back, one cause at a time. On that install the database went from
about 365% CPU to 13%, and polls stopped timing out and marking healthy devices offline.

- **The Clients list and counts no longer spend seconds compiling.** Postgres compiled every
  client query (JIT) for about 2.7 s before running it in 0.1 s. It's off for the app's
  connections ([#471](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/471)).
- **Pages refresh on their own timers, not on every device poll.** The Dashboard, Clients,
  Events and Firewall Logs refetched their heaviest queries each time any device was polled,
  several times a second on a big fleet. They refresh every 30 to 60 seconds, as before
  ([#473](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/473)), and the
  Dashboard's wireless count asks for the total alone
  ([#478](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/478)).
- **Less work per poll:** the fleet and site client totals are counted once every 15 seconds
  in one query ([#474](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/474)); a
  device's clients are stored in one statement
  ([#475](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/475)); a client whose
  MAC has no known vendor isn't looked up again every poll
  ([#476](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/476)); and log times
  are read with far fewer time zone lookups
  ([#472](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/472)).
- **The clients table stays small.** An index nothing needed made every client update write
  to every index and leave dead rows behind. It's dropped, and the table leaves room on each
  page so updates stay in place
  ([#477](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/477)). This runs once
  when the backend starts after the update and takes well under a second.
- **The site list is as wide as its longest name**, so long site names aren't cut to a few
  letters, with the device counts lined up and the full name on hover
  ([#480](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/480)).

Also in 1.1.0-beta.72.

## 1.0.25

Released on Thursday 19 November 2026.

- **Firewall Logs shows rules in your own chains.** RouterOS logs a rule in a chain of your own
  (a jump target, such as `LAN-to-WAN`) under that chain's name rather than input, forward or
  output, and Firewall Logs left those lines off the page. They show now, with the chain's
  name, and the **Action** filter reads them from their log prefix as it does any other line.
  Also in 1.1.0-beta.71.

## 1.0.24

Released on Thursday 19 November 2026. A security fix, reported by
[@davidcoulson](https://github.com/davidcoulson); update as soon as you can.

- **Replacing a device by its serial kept its saved SSH password at the new address**
  ([GHSA-p885-qw7f-rgx2](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-p885-qw7f-rgx2)).
  Adding a device whose serial a managed device already has can replace that device, at the
  address given. It kept the device's saved SSH login, so an operator could point a device at a
  host that answered with its serial and have the next backup log in there with that password.
  As when a device is edited, the saved SSH login now stays only when the address is unchanged,
  or for a fleet admin; otherwise the device has only the logins given with the add. Replacing a
  device also needs operator or admin on its site, in single and bulk adds alike: a viewer role
  there was enough.
- **Top Talkers names on the Dashboard** stopped at 20 characters however much room the row had.
  They use the row now, shortened only where they run out of it, with the whole name on hover.
- **The Dashboard on a phone.** Its rows of cards kept two or three columns at any width, so on a
  phone Top Talkers was a narrow strip and the fleet tiles were a few pixels each. They stack
  now, and the layout from 1024 pixels up is as before.

## 1.0.23

Released on Thursday 19 November 2026.

- **Less load from the Devices page and Dashboard.** Every device poll told an open Devices page
  or Dashboard to fetch the whole device list again, which on a large fleet meant several times a
  second. They now wait a second and fetch once for everything that changed in it. Thanks to
  eskyuu ([#467](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/467)).

## 1.0.22

Released on Wednesday 18 November 2026.

- **Chart text you couldn't read.** A client's Signal Strength chart drew its Excellent, Good
  and Fair names in green and amber over bars of the same color; they now sit beside the chart.
  Thanks to Stanley ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85)).
  Going through every chart in light and dark mode found more, also fixed:
    - Axis numbers and titles were a faint grey on the dark theme. They now use the theme's
      muted text color everywhere.
    - Tooltips on the client page, Hardware, a port's packets and Radios were always dark, or
      had no background. They follow the theme now.
    - A client's traffic tooltips had lost the words Download and Upload.
    - RF Health on the Wireless page put white numbers on bright green, lime and amber. They're
      dark where that reads better, and empty retry tiles no longer show light grey in dark mode.
    - The roaming timeline wrote signal values in those same bright colors; the color is a dot
      beside the value now.
    - The Dashboard's Connected Clients times fell back to a serif font.

## 1.0.21

Released on Tuesday 17 November 2026.

- **Editing a bridge VLAN dropped its name.** An edit on the VLANs tab removes the entry and
  adds it back, and the new one lost the entry's comment, which the manager shows as the VLAN's
  name, along with whether it was disabled. Both now carry over, as do MVRP forbidden ports set
  on the device.

## 1.0.20

Released on Monday 16 November 2026.

- **Spanning-tree roles were lost seconds after being read.** Each poll read the spanning tree
  and marked every link's role, then re-read neighbours, which rebuilt the links without it. The
  topology map rarely showed a blocked link for long, and a client's way up couldn't use the
  root port to tell which way is up, so on some networks two switches each named the other as
  their way up. Roles now survive the rebuild.

## 1.0.19

- **Device tools: Ping failed on RouterOS 6, and Traceroute showed no results**
  ([#460](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/460)). Ping asked for
  `/tool/ping`, which only RouterOS 7 has; it now uses `/ping`, which both have. Traceroute
  results were dropped on every version: RouterOS sends a snapshot of the whole route per round
  of probes, and the last one is now shown. Ping's summary also showed the totals after the first
  packet, and loss in red when there was none. Thanks to schmitt330 for the report.

## 1.0.18

Released on Monday 16 November 2026. Security fixes, reported by
[@davidcoulson](https://github.com/davidcoulson); update as soon as you can.

- **Saved alert passwords and tokens could be sent to another server**
  ([GHSA-qm4w-hmcg-7rq9](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-qm4w-hmcg-7rq9)).
  Changing an alert channel's server needs its password or token typed again, but a request
  that left the secret out skipped that check, so an operator could point the channel at their
  own server and press **Test**. A left-out secret is now treated like the masked one, turning
  off an email channel's TLS or certificate check counts as a new server, and a secret that
  arrives already encrypted is refused everywhere the manager would decrypt it (alert channels,
  webhook signing secrets and bulk device adds).
- **Operators could run commands as the router's admin through a firmware rollout**
  ([GHSA-fv5m-vfmw-8h9v](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-fv5m-vfmw-8h9v)).
  Running commands has been admin-only since 1.0.9, but an operator could still write a command
  template and pick it as a rollout's post-upgrade command. Templates are now written by fleet
  admins only, and a post-upgrade command needs admin access to every device in the rollout
  ([Bulk commands](commands.md#templates)).
- **Site-scoped accounts could reach other sites through a differently spelled address**
  ([GHSA-4rjj-7mfg-vrpg](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-4rjj-7mfg-vrpg)).
  `/api/firmware/ROLLOUTS/…` or a trailing slash reached the same action as the usual address
  but skipped the site check, so a rollout, update channel, tag, metric or backup in another
  site could be reached. The checks now read every spelling the same way. Installs without
  site-scoped accounts weren't affected.

## 1.0.17

Released on Sunday 15 November 2026.

- **Saving a site could remove its map pin**
  ([#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362)). Renaming a site
  or changing its group, without touching the address, cleared its position. A save now changes
  the pin only when it sends one or when the address changes. Thanks to Ron for the report.

## 1.0.16

Released on Friday 13 November 2026.

- **After an update, the dashboard said the latest release was older than the one running**
  ([#443](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/443)). The update check
  keeps its answer for a day, and the new version kept using the answer the old one had saved. The
  saved answer now records which version and channel asked, and the check runs again when either
  changes.

## 1.0.15

Released on Wednesday 11 November 2026.

- **Switching to API-SSL or HTTPS explains "not enough permissions"**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)): which step the
  router refused, and that the user the manager logs in as needs the `full` group or the missing
  policies.

## 1.0.14

Released on Monday 9 November 2026.

- **Switching a device to API-SSL or WebFig to HTTPS failed behind Cloudflare**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)). On an older
  router, creating and signing the certificate can take a few minutes, and Cloudflare gives up on a
  request after 100 seconds and shows its own 502, while the switch carried on unseen. Now a switch
  that takes longer than about 25 seconds carries on in the background, the page checks back
  every few seconds and shows the outcome when it's ready, and no other change can reach the device
  until it's done. See [Behind a reverse proxy](configuration.md#behind-a-reverse-proxy).

## 1.0.13

Released on Monday 9 November 2026. Updates are safer for the databases.

**This update restarts Postgres, Redis and InfluxDB once**, because their settings changed. Your
data stays as it is.

- **Redis repairs a damaged data file instead of refusing to start.** If Redis's append-only
  file is damaged, for example because the disk lost a write in a power cut or a hard reset,
  Redis wouldn't start, and the whole manager waited for it. This happened on a production
  install: the damage sat unnoticed for a day, because Redis reads the file only when it starts,
  until an update restarted it. The file is now checked before Redis starts and, if it's
  damaged, repaired with Redis's own tool, which cuts it at the last good record. Redis holds
  only the job queue, which refills itself, so nothing else is lost. A copy of the damaged files
  is kept, and Redis's log says what happened. See
  [The databases during an update](configuration.md#the-databases-during-an-update).
- **Postgres, Redis and InfluxDB get 60 seconds to stop cleanly** when an update or a restart
  stops them, instead of Docker's 10, so none is cut off mid-write.
- **A Redis password with quotes or `$` in it broke Redis's health check.** The password now
  reaches Redis and the check through the container's environment instead of being pasted into
  a shell command.

## 1.0.12

Released on Monday 9 November 2026. Clients that stayed online, mirror rollouts on small
switches, and the CRS354's QSFP+ ports.

- **Clients stayed online long after they'd left**
  ([#363](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/363)). RouterOS keeps
  `stale` and `failed` ARP entries, MAC and all, for days on a quiet VLAN, and any that wasn't
  `failed` counted as the client being there, so phones stayed online all weekend. Only entries
  the router is in touch with count now (`reachable`, `delay`, `probe`, or static). A `stale` one
  keeps a client that's already online for 15 minutes, so a quiet printer doesn't flicker, but
  never brings one online. Thanks to aziz for tracking down the cause. See
  [Clients](clients.md#where-the-data-comes-from).
- **Mirror rollouts refused switches with 16 MB of flash.** A device such as a CRS309 or hAP ac²
  runs from RAM and downloads packages into RAM, but the rollout measured them against its free
  flash, about 3 MB, and stopped with "Not enough space". It checks free memory on those devices
  now, keeping a margin for the device itself. Reported by Manuel in
  [Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85).
- **The CRS354's QSFP+ ports drew as eight separate cages.** The CRS3xx names its QSFP+ lanes
  `qsfpplus1-1` to `qsfpplus2-4`, which didn't fit the lane naming the faceplate knew, so each lane
  was a cage of its own (Q1, Q1, Q2, Q2 and so on). They're two cages of four lanes now. Also
  reported by Manuel.

## 1.0.11

Released on Sunday 8 November 2026. Trunk ports and their native VLAN.

- **A trunk port dropped untagged traffic.** Setting a port to trunk wrote
  `frame-types=admit-only-vlan-tagged`, so the native VLAN the port editor offered never
  applied: a laptop, printer or unmanaged switch plugged into a trunk port couldn't talk at all.
  A trunk now accepts both kinds of frame. Tagged frames go to its tagged VLANs, and untagged
  frames join the native VLAN, which the port carries untagged. Tick **Tagged only** for a trunk
  that should drop untagged frames, as before. Saving a trunk also takes the port out of any
  untagged VLAN other than its native one. Trunks saved by older versions open with
  **Tagged only** ticked and keep working as they did until you untick it and save. See
  [Changing a port's VLAN](devices.md#changing-a-ports-vlan).

## 1.0.10

Released on Sunday 8 November 2026. Switching a device to API-SSL.

- **Switch to API-SSL: a failure now says why**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)). When the
  manager's reply never reached the browser, for example because a reverse proxy in front of
  MikroTik Manager gave up while a router signed its certificate, the page said only "Could not
  enable API-SSL". It now says what happened, such as a lost reply with its HTTP status or no
  answer in time, and that the switch may still finish, and the device list refreshes to show it.
  Failures are also written to the backend log. Tested on RouterOS 6.49.21.
- **Switch to API-SSL could refuse its own check.** When a device that had been on API-SSL
  before was switched again and kept the certificate already on api-ssl, the certificate pinned
  the first time no longer matched, so the login that decides the switch was refused. The old pin
  is now cleared when a switch starts.

## 1.0.9

Released on Sunday 8 November 2026. Who can open a shell or run commands, and the site switcher.

- **The web terminal is for admins only**
  ([#411](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/411)). A shell signs in
  as the router's admin account and skips Change Guard and Review changes, so operators no longer
  get one; a site admin still gets one on devices in their sites. For the same reason, running
  **bulk commands** is admin-only too. Operators keep every guarded edit on the device tabs, and
  can still cancel a bulk command run.
- **Switching sites left you on another site's device**
  ([#414](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/414)). Picking a site in
  the selector while a device page was open kept showing that device, even when it belonged to
  another site. The page now goes back to the device list when the new site doesn't include the
  device; picking the device's own site keeps it open.

## 1.0.8

Released on Saturday 7 November 2026. Fixes for the device page's update check and for RouterBOOT
upgrades.

- **The update check forgot the update channel.** On a device's **Config** tab (the **Firmware** tab
  in 1.1), the channel showed after **Check for Updates** until the page was reloaded, then went back
  to *not checked yet*. The manager saves the channel each device reports, but the device page
  didn't load it. It does now
  ([#413](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/413)).
- **A RouterBOOT upgrade could be reported as failed when only its reboot hadn't happened.** In a
  rollout, a CRS310 took the new RouterBOOT but not the reboot after it, and stayed up. The rollout
  waited 12 minutes and reported *device did not come back*, although the device was reachable the
  whole time, and it showed as up to date after its next reboot. Now, if a device is still up two
  minutes after the reboot was sent, the manager sends it again. If it still doesn't restart, the
  rollout says so: the RouterBOOT was written, the device is running, and a reboot finishes it.

## 1.0.7

Released on Saturday 7 November 2026. Housekeeping: restore points left on devices, Postgres's
shared memory, and two development-only dependency alerts.

- **Old Change Guard restore points are cleared from devices.** Each guarded change saves a
  restore point (`mtm-rp-….backup`) that only its revert scheduler reads. They were left behind
  when a revert fired, when the manager restarted mid-change, or when the clean-up couldn't reach
  the device, and piled up in the device's files. After each change, Change Guard now removes any
  restore point whose revert scheduler is gone, in binary and script mode, and keeps one that's
  still armed ([Change Guard](change-guard.md)).
- **Postgres gets 256 MB of shared memory** (`shm_size` in both compose files). Docker's default
  is 64 MB, and on a large events table Postgres's parallel queries and parallel `VACUUM` could
  fail with *could not resize shared memory segment … No space left on device*. If you keep your
  own copy of the compose file, add `shm_size: 256m` to the `postgres` service.
- `minimatch` in the build and test tooling is updated to 11, clearing two Dependabot alerts.
  Neither it nor `deepmerge` (an alert with no fix yet) is in the images.

## 1.0.6

Released on Thursday 5 November 2026. A fix for Change Guard on bridges whose VLAN table names
an interface list.

- **Change Guard warned about the wrong port.** On a bridge where a VLAN's row tags an interface
  list, such as `tagged=all`, editing one port's VLANs could be blocked with a warning that a
  different port, the one management arrives on, "would not be a member of VLAN 1 at all". The
  change didn't touch that port. Change Guard's prediction didn't expand the list into the ports
  it covers, so it lost track of them. It now expands `all`, `none` and named lists as RouterOS
  does ([Change Guard](change-guard.md)).

## 1.0.5

Released on Tuesday 3 November 2026. A fix reported by [@ronchan44](https://github.com/ronchan44).

- **Backup all didn't say which devices failed.** It showed a count, such as "Backed up 2/5
  devices", but not which devices failed or why, though the server knew. The dashboard now
  lists each one with its reason, and its name opens the device. Sync config does the same
  ([Backing up every device](backups.md#backing-up-every-device)).

## 1.0.4

Released on Monday 2 November 2026. A fix for switching a port from trunk to access.

- **A port set to access stayed tagged on its old VLANs.** Saving a trunk port as access set its
  PVID and made it admit only untagged frames, but left it a tagged member of every VLAN it had
  carried, so the switch kept sending those VLANs out of it tagged. Opening the port again showed
  it as a trunk, as if the change hadn't happened. An access port now leaves every VLAN but its
  PVID's, and Change Guard predicts that, so taking the port that carries tagged management to
  access is caught as a lockout. The port editor now shows a port in the mode its frame
  admission says. A port left half-changed by the old save opens as access; save it again to
  finish the change ([Changing a port's VLAN](devices.md#changing-a-ports-vlan)).

## 1.0.3

Released on Monday 2 November 2026. Two dashboard warnings that showed when nothing was wrong,
both reported by [@azizfayziev](https://github.com/azizfayziev).

- **"No recent backup" for devices that hadn't changed.** A configuration snapshot is only
  stored when the configuration changes, so a device unchanged for a week was flagged even
  though its newest backup was current. The hourly check that finds the configuration unchanged
  now counts as a fresh backup ([Backups](backups.md#finding-one),
  [#377](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/377)).
- **"Co-channel overlap" counted radios that don't overlap.** It counted a CAPsMAN controller's
  copies of its CAPs' radios as extra radios, and compared radios across the whole fleet. It
  now uses the Channel Usage analysis, which compares radios per controller and per site. In
  Channel Usage, standalone APs are now grouped by site too ([Wireless](wireless.md#rf-health),
  [#365](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/365)).

## 1.0.2

Released on Sunday 1 November 2026.

- **Log collection uses much less CPU.** Turning device log times into real times built a new
  time zone formatter for every line; it now reuses one per zone, which makes a large log poll
  around 7 to 15 times cheaper. Times come out exactly as before. Thanks to
  [@KevinGinger](https://github.com/KevinGinger)
  ([#374](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/374)).
- **Building from a checkout no longer picks up its local packages.** The backend image copied
  the checkout's own `node_modules` into the build, so a checkout last used on another branch
  could build a broken image. Only matters if you build the images yourself.

## 1.0.1

Released on Sunday 1 November 2026, the same day as 1.0.0. Security fixes, reported by
[@pimlie](https://github.com/pimlie); update as soon as you can.

- **Site-scoped accounts could reach other sites' devices**
  ([GHSA-j9x4-qwcj-p8v8](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-j9x4-qwcj-p8v8)).
  An id written in an unusual way (`"20"` in a list, `0x14`, `+5`, `5x`) passed the site check
  but still reached the device, backup or rollout, so an operator limited to one site could run
  commands on any device. Ids are now read one way everywhere, a second site check can't raise
  the role the first one set, and security-check mutes are limited to the account's sites.
  Installs without site-scoped accounts weren't affected.
- **Device passwords could be sent unencrypted, or to another address**
  ([GHSA-63v6-w7qf-349f](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-63v6-w7qf-349f)).
    - Adding a device with no port tried API-SSL and the plain API at the same time, so the
      password crossed the network unencrypted even when API-SSL worked. The plain API is now
      tried only when API-SSL isn't available ([Devices](devices.md#adding-devices)).
    - Moving a device to another address sent its saved SSH password there. Now only the
      passwords entered with the move are used ([Devices](devices.md#device-credentials)).
    - Alert email didn't check the mail server's certificate. It does now, and requires STARTTLS
      before sending a login; untick **Check the server's certificate** on the channel for a
      server with a self-signed certificate ([Alerting](alerting.md#email)).
    - Two-factor codes are limited per account as well as per address, and each code signs in
      once.
- **RouterBOOT upgrades stayed pending after they were done**, and after a RouterOS downgrade an
  older RouterBOOT was offered as an upgrade
  ([#372](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/372)).

**Check after updating:** if alert email stops arriving, open the channel and use **Send test**.
A mail server with a self-signed certificate, or one that doesn't offer STARTTLS, now needs
**Check the server's certificate** unticked.

## What it does

MikroTik Manager is a self-hosted manager for fleets of MikroTik routers, switches and access
points on RouterOS 6 and 7.

- **Inventory and health.** Devices grouped into sites and site groups, live status, resources,
  availability and reboots, hardware sensors, optics and PoE. Adoption of configured and
  factory-default devices. [Devices](devices.md), [Sites](sites.md), [Adopting devices](adoption.md)
- **Configuration from one place.** Ports, bridges, VLANs (bridge, switch-chip and VLAN interfaces),
  IPv4 and IPv6 routes with routing tables, firewall and NAT, queues, wireless, DHCP, DNS, NTP,
  WireGuard, logging, SNMP and LLDP, bulk commands, templates and firmware rollouts in waves.
- **Change Guard.** Every change that could cut the manager off is checked against the device's
  real management path first, and protected by an automatic revert if the device stops answering.
  [Change Guard](change-guard.md)
- **Security.** A posture check for every device (management services, firewall input rules,
  IPv6, RoMON, certificates), known RouterOS vulnerabilities in the fleet, device certificates
  from the manager's own CA, SSH keys, and fixes you can apply in one click.
  [Security page](security.md)
- **Clients, wireless and traffic.** Client history and identification, roaming, Wi-Fi radios,
  RF health, rogue APs, guest Wi-Fi, CAPsMAN, NetFlow traffic analytics, firewall logs, LTE.
  [Clients](clients.md), [Wireless](wireless.md), [Traffic analytics](traffic.md)
- **Operations.** Topology from LLDP and spanning tree, configuration backups and diffs, alerting
  with webhooks and reports, maintenance windows, platform backup and restore, single sign-on,
  per-site roles, scoped API tokens and an audit log. [Alerting](alerting.md),
  [Backups](backups.md), [API and automation](api.md)
- **Scale.** A poller built for large fleets: batched reads, optional persistent sessions,
  separate worker processes, and a health view that says when it's falling behind.
  [Polling and scaling](scaling.md)

## Upgrading from a beta

No settings need changing. Database migrations run automatically on startup.

1. Take a [platform backup](platform-backup.md) first (**Settings → Backup & Restore**). It's
   cheap insurance.
2. Update as you always have, including the compose file, not only the images
   ([Updating and image versions](configuration.md#updating-and-image-versions)):
    - from a git checkout: `git pull`, then `docker compose pull && docker compose up -d`
      (or `docker compose up -d --build backend nginx` if you build locally);
    - with the GHCR compose file: download `docker-compose.ghcr.yml` again, keep your `.env`,
      then pull and start.

### Release channels

From 1.0 there are two channels ([details](configuration.md#release-channels)):

- **Stable**, the default: `main` and the `:latest` images. 1.0.x, fixes only.
- **Beta**: `dev` and the `:beta` images. New features as betas of the next minor version.

If you update from `main` or run `:latest` today, you're on stable and don't need to do
anything. The update notice in the app now understands release candidates and follows your
channel.

## Known issues

- On access points using the legacy wireless driver with RouterOS 6, the security of
  neighbouring networks in AP scans shows as *unknown*: their scan doesn't report encryption
  over the API, and RouterOS 6 can't return a script's output the way RouterOS 7 can. On
  RouterOS 7, MikroTik Manager reads it from the scan run as a script
  ([#295](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/295),
  [Wireless](wireless.md)).

## After 1.0

Planned for the next minor version, on the beta channel: finer user roles and permissions,
editing the IPv6 firewall, adding and editing VLAN interfaces, quick firewall presets, IPsec,
PPPoE, EoIP and Netinstall views, resizable client list columns, a read-only MCP connector for
AI-assisted reviews, and major dependency upgrades. Issues labelled
[post-stable](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/labels/post-stable) are
the running list.

## Thank you

To everyone who reported a bug, asked for a feature, tested a build or sent a pull request.
Code contributors: @davidcoulson, @thanhtrung5763, @tomk1s and @denis-ev. Security reports:
@otuva and Artur Chlebicki. And the many people whose reports and ideas shaped it, among them
@Orhideous, @azizfayziev, @henkb-gh, @ronchan44, @cybr4nx, @dlemery, @trackersoft, @rvanderwouw,
@kraken-XIV, @thadrumr, @devaux, @gbil, @Bigben83 and many more.
