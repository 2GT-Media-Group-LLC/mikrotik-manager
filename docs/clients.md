# Clients

Open **Inventory → Clients** to see clients on the network, where they are connected,
and what they have been doing.

## Where the data comes from

Clients are assembled on the fast poll from several sources on each managed device: DHCP
leases, the ARP table, the bridge host table, and wireless registrations. A single client
usually appears in more than one of these, and they are merged by MAC address.

That merge is why a client shows a switch port *and* an access point: the MAC is known to both.

When several devices know a client, it's shown where it's connected: the access point it's
registered to, or else the switch that sees it on an edge port. Every switch between the client
and the router learns its MAC, most of them on an uplink, so a sighting on a port facing another
managed device (an uplink, bond or peer link) comes last (#363).

A sighting from the last day counts for where a client is, even if it has gone quiet: overnight
a switch forgets an idle PC while the router's ARP table still lists it, and the PC stays on its
switch port rather than moving to the router. A port that hears the client now comes before any it
was on earlier, so a laptop moved to another switch shows there. And once a device is offline, the
clients it had show where another device sees them; a client nothing sees any more stays on the port
it was last on (#703). Whether a client is online, and when it was last
seen, come from all of its sightings: online if any device sees it now.

An ARP entry only counts while the router is actually in touch with the client: `reachable`,
`delay`, `probe`, or a static entry. RouterOS keeps `stale` and `failed` entries, MAC and all,
until it gets round to clearing them, which on a quiet VLAN can take days, so counting them kept
phones online all weekend after they'd left (#363). A `failed` entry never counts. A `stale`
one keeps a client that's already online there for 15 minutes after the router last saw it
properly, since a printer or a phone on standby that's still there spends most of its time
`stale`, but it doesn't bring a client online, and it doesn't move **Last seen**.

A DHCP server with **add-arp** on keeps an entry for each lease until the lease ends, whether the
client is there or not. Where that network is on one of the router's bridges, the entry counts while
the bridge hears the client. After that, it's treated like a `stale` one: a client nothing has heard
goes offline about 20 minutes after it goes silent (#703).

A client's **VLAN** is the one that same sighting gives. Some switches can't say: a switch chip that
keeps VLANs in its own table reports none for its clients, and neither does a bridge without VLAN
filtering. Then it's the VLAN the site's other devices see the client in, usually the router's, as long
as all of those that see it now agree. If they don't, it stays blank (#729).

On the client's page, **Connection Path** shows the device the client is on and the whole way
from there to the top of the site, a step at a time, with the port each step leaves by and the
port it arrives at. Names wrap in full and link to the device.

Each step is spanning tree's answer where it has one, the same one the
[topology map](topology.md#spanning-tree) uses: the switch at the other end of the device's root
port, managed or not. An unmanaged switch is shown by the name discovery heard, marked
**not managed**, and the path ends there. One you read over [SNMP](gateways.md) or through a UniFi
console is named and linked as that device instead (#729). A device that is the root bridge is the top of its
tree, so from there the path only goes up a tier, to a router above a switch or a switch above
an access point, never back down into the tree. An access point whose bridge hears no BPDUs
calls itself root, and still goes up to its switch.

Where spanning tree has no answer, the step comes from neighbour discovery: a link on a bridge
port (or a member of a bonded one) rather than an out-of-band management port, and among those
a neighbour heard over LLDP. Bridges pass MNDP and CDP on but not LLDP, so an access point
behind a switch also hears the router through it, and only the LLDP neighbour, the switch, is at
the other end of the cable. When links still tie, a router comes before a switch, and a switch
before anything else, and a neighbour whose own way up is this device comes last (#365). A
neighbour the manager doesn't manage is a step only when there's no managed one, and only if it
was heard over LLDP. The top of a site has no way up: when the best neighbour goes up through
this device and is a tier below it, the path stops. Hover an arrow to see which way chose it.

A path can cross into another site. Discovery only matches a neighbour to a device in the same
site, so a switch cabled to one managed in another site looks unmanaged from here. The path
still shows it as that managed device when the neighbour proves it is: its MAC is one of that
device's own, no other device in the fleet has it, and it calls itself by that device's name.
The path then goes on in the other site. If you can't see that site, the step shows the name
discovery heard, marked **in a site you can't see**, and the path stops there.

Where the site has an [SNMP device](gateways.md) with the Gateway role and discovery shows it cabled to the top of
the path, the path goes on past the top: the gateway, with the ports at each end, and then
**Internet**. The gateway is the neighbour whose address is one of the gateway's own (the
address it's polled at, or one of its networks' gateway addresses), or whose name is its SNMP
system name when no other SNMP device in the site shares it. An SNMP switch or access point is
never taken for the way out. The arrow to the internet is the gateway's WAN, the interface it reports a public
address on, and the address is under **Internet** with the ISP that owns it and its AS number,
from the same IP-to-ASN database that names traffic destinations (nothing is looked up online).
A WAN the gateway reports down says so.
A gateway behind an ISP modem or carrier-grade NAT has no public address, so **Internet**
shows none. Without a discovered link to the gateway the path stops where it did: it doesn't
guess at a cable no one saw.

A client seen only on uplinks, behind equipment the manager doesn't manage, is placed on the
device deepest in the tree that sees it on a port leading down, rather than on one that sees it
on its way up (its root port, or a link to a device a tier above).

A managed device's own address is heard by every switch around it. Its page says so, links to
the device, and starts the path there; it used to start at a neighbour that heard it, and lead
back to the device itself.

### Client IPs from a gateway that isn't a MikroTik

Where another firewall routes a site's VLANs, no MikroTik sees those clients' addresses: the
switches and access points know their MACs only, and the list shows no IP. **Sites → Client IP
sources** reads that gateway's ARP table over SNMP instead (v2c or v3, read-only) and fills in the
addresses. Add the gateway's address and SNMP login; **Test** reads the table once and says how
many clients it would fill, without changing anything. The site's routers that neighbour
discovery reports, but that MikroMan doesn't manage, are offered as addresses.

Once saved, it is read every five minutes. It fills only clients that have no address, or whose
address it filled before (so it follows a DHCP change). An address a MikroTik reports always
wins, and replaces one from the gateway. Only clients in that site are filled. A client's page
marks an address from the gateway **from the gateway**. The community and SNMPv3 keys are stored
encrypted and never shown again, and changing the address or port asks for them again. Site admins
manage their own site's sources.

When many of a site's online clients have no IP and the site has no source, the Clients page
says where to add one (you can dismiss it for that site).
### VPN users

People connected to a router's VPN server are clients too, with a key icon and the type
**VPN**. They come from the five-minute poll, from what the router already reports:

- **L2TP, SSTP, OpenVPN and PPTP**: each user in **PPP → Active Connections**, by user name. The
  same user over L2TP one day and SSTP the next is one client.
- **PPPoE**: each subscriber connected to a PPPoE server on the router, by user name, with the
  type **PPPoE** and their session's `<pppoe-name>` interface as the port. On a PPPoE
  concentrator the subscribers have no ARP entries, so without this their traffic all went to
  **Unattributed (local)** (Discussion #507). A large concentrator lists every subscriber who's
  connected.
- **IPsec**: a road warrior given an address by mode-config, by its XAuth user or identity.
  Site-to-site peers aren't users.
- **WireGuard**: a peer whose allowed addresses are all single hosts (`/32` or `/128`) and which
  handshook in the last three minutes, by the peer's name or comment. A peer that routes networks
  is another site, not a user.

A VPN user has no MAC address, so in its place it gets a key of `vpn-` and 13 characters, which
appears in its page's URL. Its IP address is the one the VPN gave it, so its traffic is booked
to it in Top Talkers rather than to **Unattributed (local)**. The detail page shows the protocol,
where the user connected from, and when the session started (or, for WireGuard, the last
handshake). Actions that need a MAC address (Wake-on-LAN, Block, Disconnect, Make static) aren't
offered; **Limit** and **Address lists**, which work by IP address, are.

!!! note "This can be switched off"
    Client tracking is the heaviest collector on most fleets. **Settings → Polling →
    Collectors** can disable it, at the cost of this page and everything fed by it. See
    [Polling and scaling](scaling.md).

## The list

Network devices aren't clients, so the list leaves them out: the MAC addresses of managed
devices (any interface or radio), VRRP's virtual MACs, and switches, routers and access points
the manager doesn't manage but that announce themselves over LLDP, CDP or MNDP as a bridge,
router or WLAN access point (#363). So are the [SNMP devices](gateways.md) and [UniFi](unifi.md) devices
with the role Gateway, Switch or Access point (#729), since a switch running SwOS, for one, doesn't
announce what it is. That goes for their ports too: the MACs an SNMP device reports for them, and for a switch, the ones
just above its own that never had an IP address, which a SwOS switch sends spanning tree from. One with the role **Other**, such as a server or a printer, stays a client. An IP phone that also says it's a bridge, for its PC port,
stays a client. The filter bar says how many are hidden, with **show** to bring them back.

Filter by status (online, or all including inactive clients), type (wired or wireless), the
device a client is connected to, VLAN, or signal range, in the same filter bar as the device
list. Search matches hostname, MAC, IP address and vendor. **Refresh**, the automatic refresh
interval and **Purge stale** sit beside the page title.
**Refresh** asks the devices in view for a fresh poll and reloads the list as their answers
arrive over the next few seconds; the Wireless and Routing pages' Refresh works the same way.
A refresh doesn't start while the last one is still loading, and a list that takes longer than
25 seconds to read is stopped and says so; search, or filter by device, to list fewer.

Every column sorts. With **Wireless** selected, SSID, Signal and Rate replace the Type column and
sort too; Signal sorts strongest first on the first click. **Rate** is the client's current link
rate, seen from the access point: TX is towards the client, RX from it. It's also on the client's
page, and comes from the newer Wi-Fi package, the legacy wireless driver and legacy CAPsMAN alike.

The list has a minimum width, so in a narrow window it scrolls sideways rather than cutting off
IP addresses (#336). Hover a shortened name, vendor, SSID, interface or device to see all of it.

**Columns** at the end of the filter bar shows or hides columns, apart from the host (#336). Drag
a column header's right edge to make it wider or narrower, and double-click that edge to put it
back. **Reset columns** restores the defaults. The choice is remembered in your browser and
applies in every view: a hidden column stays hidden whether you're looking at wired, wireless or
all clients.

**Active** means the client was present at the most recent poll of the device it is attached
to. Clients that disappear are kept and marked inactive rather than deleted, so history
survives a laptop closing its lid; `retention_clients_days` (default 7) decides how long an
inactive client is kept.

## Identification

Each client is classified into a category — network gear, server, computer, phone, TV, camera,
printer, game console, voice assistant, smart home, IoT — derived from its MAC vendor prefix
and hostname.

This is a guess, and it is sometimes wrong. Both the category and the display name can be
overridden per client, and an override persists across polls rather than being re-derived. Use
**custom name** for the label you actually recognise the device by; the hostname it advertises
is kept alongside.

The custom name and category belong to the client, wherever it's seen: a switch or access point
that sees it for the first time after you renamed it uses them too, and so does every list,
Top Talkers included. Before 1.1.5 and 1.2.0-beta.5 a device that first saw the client after the rename had no
name for it, so some places showed the vendor instead; updating fills those in. Names stay
within a site: a client seen in two sites can have a different name in each.

A client with no DHCP hostname (a fixed address, say) can be named from reverse DNS:
**Settings → Polling → Reverse DNS Lookup** looks up its address with the manager's own resolver
every 5 minutes, 50 addresses at a time, and uses the name it finds as the client's hostname.
It's off by default, because it sends client addresses to that resolver. An address with no
name is asked again after six hours, so the rest of the list is worked through rather than the
same 50 each time (before 1.2.0-beta.2 it kept asking the first 50, D486).

## Client detail

Selecting a client opens its own page:

| Section | Shows |
|---|---|
| **Connectivity** | Where it is attached now: the **Device** it is connected to (linked to that device's page) and the **Interface**, the port or radio on it |
| **Presence** | When it has been seen, as a timeline |
| **Ping Monitoring** | Whether it answers ping, how fast, and its uptime, once you tick **Monitor with ping** (#708). See [Ping monitoring](ping-monitoring.md) |
| **Traffic** | Per-client throughput history |
| **Signal** | For wireless clients, the signal over time on the access point it was on. [Impossible readings](#where-it-comes-from) are gaps |
| **Roaming** | Each move between access points and bands, on a timeline and in words. See [Roaming](#roaming) |

Roaming and signal history are the two that answer questions nothing else can: a client that
keeps dropping is usually either roaming between two APs that both hear it weakly, or sitting
at the edge of one.

When a client goes offline, its page keeps its Wi-Fi history: traffic, signal and roaming stay, and
**Last Connection Path** shows the access point it was last on. The badge at the top says
**Offline**.

Signal quality bands are −70 / −55 / −45 dBm. A phone typically drops off a network around
−75 dBm, so anything in the Poor band is at or past the edge of usable. Dedicated
point-to-point radios are an exception and will read Poor while working perfectly.

## Roaming

A wireless client's page has a **Roaming** card: which access point it was on when, each move it
made, and which moves went badly.

- **The timeline** has a lane per access point, a bar while the client was there (darker or
  lighter by band) and a line at each move. Drag across it to look closer; the list under it
  follows.
- **The list** says what happened: *Roamed to Hall from Lobby*, *Switched to 2.4 GHz on Hall*,
  *Back on Hall after 3 h*. Four or more moves within three minutes of each other are told as one:
  *Bounced between Lobby and Hall: 6 moves in 5 min*.

| Shown | Means |
|---|---|
| **Smooth** | No break in the log, and no sign of a poor signal |
| **Weak signal** | It landed on a radio it hears at -80 dBm or less |
| **Late** | It held on to a signal of -80 dBm or less, and the next one was at least 10 dB better |
| **Dropped** | It was off every access point for 4 to 30 seconds in between. Longer counts as having left |

When most of the poor moves involve one radio, the card names it.
[Site Wi-Fi](site-wifi.md#roaming) has settings that make clients choose sooner.

### Where it comes from

Roaming happens between polls, so the access points' own logs are the only record of it.
RouterOS writes *roamed to* only for a move one router sees whole: between the bands of an access
point, or between a CAPsMAN controller's. Between other access points, the new one logs
*connected* and the old one *disconnected*, often five minutes later when it gives the silent
client up. MikroMan puts the two together: the client is where it last connected.

- **Times** are the access points' own clocks, in whole seconds, so keep them on
  [NTP](network-services.md). There's no roam time in milliseconds, because RouterOS doesn't log one.
- **Signal** is what the polls measured while the client was there. A stay too short to be polled
  has the log's reading, which can be low at the moment of connecting.
- **Impossible signals:** RouterOS reports nonsense for some clients at times, such as 129 dBm, and
  can even disconnect one over it. Readings above -10 dBm, and any from the same access point
  within 10 minutes of one, are left out, and the card says so. A true strong signal stays: -20 dBm
  is possible right beside an access point.
- **Not on a MikroTik access point** can also mean the client was on another brand's, with the same
  network name.
- **History** goes back as far as events are kept (**Settings → Data Retention**), to 30 days. It
  needs the access points to log wireless connections, which RouterOS does by default.

**Log lines this was read from**, at the bottom, shows the lines themselves. The same data is at
`GET /api/clients/:mac/roaming?range=24h`, under `journey`.

## Per-port clients

The **Ports** tab of a switch shows who is physically on each port. Uplink and trunk ports are
detected automatically — by an LLDP neighbour, by MACs spanning several VLANs, or by a high MAC
count — and show an explanation rather than listing every MAC reachable through them. The full
table is one click away if you want it.

## Actions

- **Make static**, next to a client's IP address on its page, when the router it goes through
  gave that address as a dynamic DHCP lease: it turns the lease into a reservation, so the
  client keeps the address (#555). A client that already has one shows **Static lease** there.
- **Address lists** (#145), on a client's page next to its IP address, or the list icon on its
  row: the router's firewall address lists, ticked where the client's address is already a
  member. Tick or untick, or type a new list name, then **Apply**. An address can be in several
  lists at once.
    - Entries a firewall rule added (dynamic) are shown but can't be changed here.
    - Lists a firewall rule matches on are marked *used by rules*. Every change runs through
      Change Guard, which asks before anything it predicts would lock the manager out.
    - If the address is a **dynamic** DHCP lease, a warning says so: the lists follow the
      address, not the device. **Make static** in the warning makes the lease a reservation
      for that address, keeping them together (#555).
- **Disconnect** (#338), on a wireless client's page or the Wi-Fi-off icon on its row, removes it
  from its access point's registration table, as **Remove** does in WinBox, so it reassociates,
  normally within seconds. It works with the Wi-Fi package, the legacy wireless driver and legacy
  CAPsMAN, and is for operators and admins in the client's site. If the client is one of your
  managed devices (a wireless backhaul in station mode, say), it asks again first, since that
  drops the device and everything reached through it until it reconnects. Each disconnect is in
  the audit log.
- **Block**, on its page, keeps it off the network for 1 hour, 1 day, 1 week, or until
  unblocked, with an optional reason. MikroMan writes it in two places:
    - the router the client goes up through: a raw drop on its MAC, first in
      `/ip firewall raw` and `/ipv6 firewall raw`, so connections that were fasttracked stop too.
      Change Guard watches this one;
    - every access point and CAPsMAN controller in its site: a reject first in the access list
      (Wi-Fi package, legacy wireless or legacy CAPsMAN). The client is then disconnected, and
      turned away when it tries to come back.

  Every entry has the comment `mtm-block <mac>`. **Unblock** removes them all; a timed block is
  lifted by MikroMan when the time is up, since access lists have no expiry (so a block
  outlasts its time while the manager is down). Blocked clients are listed at the top of the
  Clients page. **Review changes** shows every write first.

  What it can't do: stop two clients on the same switch or bridge talking to each other (that is
  switched in hardware and never reaches a firewall), or block a wired client in a site with no
  MikroTik router. It refuses network equipment (managed devices, routers and access points their
  neighbours report, VRRP addresses), and on the router it refuses its default gateway or the
  address the manager reaches it from. For operators and admins in the client's site.
- **Wake-on-LAN** sends a magic packet from the MikroTik nearest the client, not from the
  manager, so it reaches devices the manager cannot route to.
- **Notes** are free text kept against the MAC.
