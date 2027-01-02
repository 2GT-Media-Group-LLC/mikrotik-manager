# Network services

Expand **Connectivity → Network Services** in the sidebar for DHCP, [Site VLANs](site-vlans.md), DNS, NTP,
WireGuard, routing, tunnels and PPP, MLAG, logging, NetFlow, and discovery.
**Overview** shows which devices run each service across the fleet. Search or sort
the table, then select a row to open the device.

The Overview and the NetFlow fleet view show what was last read from each device and when,
refreshing anything older than ten minutes in the background; **Refresh** reads every device
again. On a large fleet the page fills in over a few seconds rather than contacting every device
at once (see [Scaling](scaling.md#pages-that-show-something-from-every-device)).

DHCP, DNS and NTP show one device at a time, chosen at the top of the page. When the selected
site or group has only one device, it is chosen for you (from [@ronchan44](https://github.com/ronchan44)'s #464), and
so is the router for **PPP Users and Sessions** when there's only one.

Most of it writes to the device (Routing and MLAG only read). Changes go through [Change Guard](change-guard.md) where
they could affect reachability.

## DHCP

Servers, address pools and leases, per device. A lease list shows the first 100; **Show all**
lists the rest.

- **IPv4 Leases** lists a device's leases. Click a column's header to sort by it;
  this browser remembers it. **All**, **Static** and **Dynamic** at the top of
  the list (with how many of each) pick which ones it shows, and this browser remembers the
  choice; the IPv6 bindings follow it too. **Expires After** is the time left on a lease when the
  list was read: hover over it for the time of day. A lease no client holds, as with a static one
  that isn't in use, has none. **Status** is the router's own word: *bound* is in use, *waiting* is
  a static lease no client has asked for. **Columns** picks which columns show, in both lists, and
  this browser remembers it. Add a reservation with **Static**, remove one with
  its delete button (it asks first). Each dynamic lease has **Make static**, which turns it
  into a reservation for the address it has now, as WinBox's Make Static does (#555).
  A static lease's edit button changes its address, MAC address (DUID for IPv6), server and
  comment in place, so the lease keeps its other settings
  ([#665](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/665)). The form, and
  the device, refuse an address that another lease on the same server has, unless that lease
  is the same client's own dynamic one, and a MAC address that already has a static lease. A
  client holding the lease moves to the new address when it renews. That makes the usual flow
  quick: a new device gets a dynamic lease, **Make static** keeps it, and editing it sets the
  address you want. Dynamic leases are also on the [Clients](clients.md) page, which knows far more about each
  client. (Before 1.2.0-beta.9 the list showed static leases unless you clicked **Show dynamic
  leases** under it.)
- **Pools** and **servers** can be created, edited and removed. When another managed device in
  the same site already runs a DHCP server, the page warns before you add one, since two on one
  network hand out clashing addresses. Devices in other sites aren't counted. Before 1.1.32 and
  1.2.0-beta.69 they were, so a multi-site setup always showed the warning
  ([#669](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/669)).
- A static **IPv6 binding** is matched by the client's DUID, not its MAC address, and assigns
  a prefix. Before 0.24.51 the form asked for a MAC address, which RouterOS refused.

A DHCP server bound to an interface that later changes VLAN is a common way to hand out
addresses on the wrong segment; the lease list is the quickest way to notice.

**DHCP Pool Usage**, at the top of the page (and on Wireless → Overview), shows how full every
IPv4 address pool across the fleet is, read on each slow poll (#156): yellow from 80%, red from
95%. A pool that runs out is a quiet failure, since clients connect but get no address, so
a nearly full pool is also listed on the dashboard. Widen the range or shorten the lease
time.

## DNS

The resolver configuration on each device, plus static entries.

- **Static DNS** entries are managed per device, including regexp entries. The record types
  are RouterOS's own: A, AAAA, CNAME, MX (with a preference), NS, TXT, SRV (with port,
  priority and weight) and FWD (forward that name to another DNS server). RouterOS has no
  static PTR record. Before 0.24.51 MX, NS and SRV targets went into the wrong field and the
  record wasn't created.
- **Flush cache** clears the resolver cache on a device, which is worth doing after changing
  an upstream server or a static entry.
- **Upstream DNS servers** are edited one entry at a time (#207): type an address and press
  Enter, or paste a list; × removes one. Only IP addresses are accepted. A device's own DNS
  servers, under its **Config** tab, work the same way.
- **DNS over HTTPS (DoH)** (#468, 1.1): give the router a DoH server URL, such as
  `https://cloudflare-dns.com/dns-query` or `https://dns.google/dns-query`, and it sends its
  lookups there over HTTPS instead of to the upstream servers. Leave it empty for plain DNS.
  The router still has to look up the DoH server's own name, so keep an upstream server (or a
  static A record for that name); the page warns when there's neither. **Verify the
  server's certificate** is recommended: recent RouterOS checks it against its built-in
  trusted roots, and the page says when a router has none, in which case the server's CA
  certificate has to be imported first or every lookup fails.

## NTP

Client and server configuration. Worth more attention than it usually gets: a device with the
wrong clock produces logs that cannot be correlated, certificates that appear
invalid — see [Alerting](alerting.md#certificate-expiry) — and scheduled work that fires at
the wrong time.

**NTP servers** are edited one entry at a time, like the DNS servers; addresses and host names
(`pool.ntp.org`) are both accepted.

[Configuration templates](devices.md) can push the same NTP servers to many devices at once.

On RouterOS 6 the NTP server comes with the optional ntp package, so a stock device shows the
client only. Its client takes up to two IP addresses plus any number of names, and its mode
follows from the servers: unicast when some are set, broadcast when none are. Before 0.24.51
saving NTP settings on such a device failed with an error 500.

## WireGuard

Interfaces and peers per device: create, edit, enable, disable and remove. Peer public keys and
allowed addresses are shown so a tunnel can be checked against the far end without leaving the
platform.

Every device in view gets a status filter (All / With interfaces / Without interfaces). A device
without one shows a **+ New Interface** control directly, with no live read of the device until
there's actually something to add; one the overview couldn't read yet gets a one-click **Show
details** instead. `back-to-home-vpn`, MikroTik's own WireGuard tunnel for Back To Home below,
doesn't show up here — it has its own page.

A peer's persistent keepalive is in seconds; leave it empty to turn keepalive off.

**Responder** makes the router wait for a peer to connect and never dial it (#651). Use it for a
peer behind NAT, or on an address that changes: the peer keeps the tunnel up with its own
keepalive, and the router answers from wherever it comes. The peer list marks these peers. It
needs a RouterOS 7 build with the WireGuard responder setting; on others, leave it off. A peer
made with **Generate a client key pair now** is always a responder.

### Client config and QR code

**View** (the eye) on a peer shows the client's `.conf` and a QR code to scan into the WireGuard
app, when the router keeps the client's private key for that peer. Peers made with WinBox's
WireGuard wizard do, and so do peers made here with **Generate a client key pair now** (#444):

- The key pair is made in your browser. The public key goes into the peer, and the private key
  is saved on the router with the client's address, DNS and endpoint, as WinBox does. Anyone who
  can read the router's configuration can read it.
- **Client endpoint host** is where the client reaches this router. It starts as the management
  address, which is often not the address the client should use, so check it. The router's
  listen port is added unless you give one.
- **Client allowed IPs** is what the client sends through the tunnel. Narrowing it from the
  full tunnel needs RouterOS 7.21 or later.
- Turning it on when editing a peer replaces the peer's key, so the client using the old one
  needs the new config.

A peer whose private key isn't on the router has no config to show; View says so. Operators and
admins see View; read-only accounts never receive private keys.

## Back To Home

MikroTik's own WireGuard relay/direct VPN for remote access (`/ip/cloud`'s `back-to-home-vpn`
property and `back-to-home-user` sub-menu) — a separate menu from WireGuard above, with its own
page here.

Needs ARM, ARM64 or TILE hardware and RouterOS 7.12 or later; enabling it is refused, with the
specific reason, on anything else. The device list is filtered by status (Enabled / Not enabled /
Unsupported), not grouped by site, so it reads the same whether a fleet has a handful of devices
or thousands.

Turning it off revokes every user below and deletes their key immediately — that's RouterOS's own
behavior, not something added here. The page confirms this before sending it, and the server
refuses the request outright unless that's acknowledged, so a direct API call can't skip the
warning either.

Each user is a real WireGuard peer under the hood; the users table shows its live TX/RX and last
handshake alongside the fields `/ip/cloud` itself tracks (client address, expiry, LAN access).

**View** on a user shows the client `.conf` and QR the same way WireGuard's own peer viewer does
above; only roles that can see device secrets are shown it, same as everywhere else a private key
is involved.

## Routing

**Network Services → Routing** lists every BGP peer, OSPF neighbour and IS-IS adjacency across the fleet, or the
selected site (#279): the device, the peer's address, AS or router ID, whether it's up, how long
for, and when it last changed. Down peers are listed first. They're read with each device's slow
poll, so a change shows up within that interval. Configure BGP and OSPF on a device's **Routing**
tab, and turn on the **Routing peer down** alert ([Alerting](alerting.md)) to be told when a
session drops.

- **BGP:** one row per configured connection (a `peer` on RouterOS 6). It's up when its session
  is established; a connection with no session is *idle*, one still trying is *connecting*, and a
  disabled one is *disabled*.
Adding a BGP connection on a device's Routing tab asks for the name, remote address, remote AS,
role and local AS. On RouterOS 7 the remote AS can be left empty: the connection then takes the AS
the peer gives, and the table shows it as *any*. RouterOS 6 needs it. On RouterOS 7.20 and later a connection belongs to a BGP instance, which
carries the local AS: the device's instance is used (you choose when it has several), and on a
device with none, one called `default` is created with the local AS you enter. On 7.0 to 7.19 the
local AS goes on the connection itself, and on RouterOS 6 a peer is added. Before 0.59.1 adding a
connection failed on 7.20 and later with *missing =instance=*.

The form also takes the connection's other settings (#629): **Multihop** for a peer more than one
hop away (a loopback, say), **BFD**, a **TCP MD5 password** (both ends need the same one), the
**input and output filters**, picked from the route filter chains on the device (make one under
**Route Filters** first), the **nexthop choice** (`default`, `force-self` or `propagate`), and,
on RouterOS 7: the **advertised networks** (the address list whose networks are sent to the peer,
`output.network`), the **local address** the connection is made from, and the **input and output
affinity** (which CPU core handles the connection's routes). The pencil on a connection's row
changes it: its name, peer, role and these settings. Its instance and local AS stay as they are.
Clearing a filter, list, address or affinity removes it from the connection. Read-only accounts
see the MD5 password masked.

More settings (#629): **Default Originate** sends the peer a default route (never, always, or
if-installed: only while this router has one), **Remove private AS** strips private AS numbers
from the path sent to the peer, and on RouterOS 7 **Redistribute** picks the kinds of routes sent
besides BGP's own (connected, static, OSPF and so on), **Accepted Prefixes** takes from the peer
only the prefixes in an address list (`input.accept-nlri`), and **Keep sent attributes** keeps
what was sent so a refresh doesn't need the routes again. RouterOS 6 peers have only the first
two.

**BGP Instances** (RouterOS 7.20 and later, #629) are listed above the connections, and can be
added, changed (local AS, router ID, comment) and removed there. An instance can't be renamed,
since its connections name it, and can't be removed while a connection still belongs to it:
RouterOS would remove it anyway and leave the connection broken. Removing one asks you to type
its name.

The **OSPF** sub-tab sets up OSPF on RouterOS 7 (from
[@ronchan44](https://github.com/ronchan44)'s #659), top to bottom in the order it's usually done:

- **Instances.** The router ID, **Originate default** (send a default route into the areas:
  never, always, or only while this router has one), the **in and out filter chains** (picked
  from the chains on **Route Filters**; add a rule there to start a new one), and what else is **redistributed** into OSPF
  (connected, static, BGP and so on). The pencil changes these; an instance can't be renamed,
  since its areas name it, and can't be removed while an area belongs to it. Removing one asks
  for its name. An empty router ID goes back to RouterOS's own choice.
- **Areas** and **Area Ranges**, as above. An area can't be removed while an interface template
  uses it: RouterOS would remove it anyway and leave the template inactive.
- **Interface Templates.** Which interfaces or networks run OSPF, and in which area: the
  **network type** (broadcast, point-to-point, point-to-multipoint, point-to-point unnumbered
  or NBMA), **cost**, **priority** (which router becomes the designated router; 0 never does),
  **Passive** (the networks are advertised but no neighbor forms: a loopback or a LAN) and
  **Use BFD** (set up BFD on the BFD sub-tab too). Choose interfaces, type networks, or both. An
  empty cost or priority is RouterOS's default (1 and 128). **Filter** narrows the interface
  list by name. PPPoE, L2TP, SSTP and other sessions are dynamic interfaces that come and go, so
  they're hidden unless you tick **Show dynamic interfaces**; choose an **interface list** for
  them instead, which also covers interfaces that join the list later.
- **Passive on All PPPoE Sessions** shows on a router that runs a PPPoE server. Every session
  then runs OSPF passive: its address is advertised, but no neighbor forms with a subscriber. It
  adds the interface list `pppoe-sessions`, sets `interface-list=pppoe-sessions` on the PPP
  profiles the sessions use (each PPPoE server's default profile, and the profiles of secrets
  for PPPoE or any service), and adds one passive point-to-point template for the list. Sessions
  already connected join the list the next time they connect. A profile that already puts its
  sessions in another list is left alone, and applying says so: that list may be in firewall
  rules, so add it to a passive template yourself instead.
- **Loopback.** The addresses on the router's loopback interface `lo`, which stays up while
  any link does, so it makes a stable router ID. Add a /32 there, and **Advertise It** adds a
  passive template for `lo`. RouterOS versions without `lo` say so; an empty bridge does the
  same job, with its address added on the IP Addresses card.

Every change runs under [Change Guard](change-guard.md), with **Review changes**. RouterOS 6
shows its OSPF interfaces read only.

The **BFD** sub-tab sets up BFD (RouterOS 7), which notices a dead link to a BGP or OSPF
neighbour in well under a second: the interfaces it runs on (or all), optionally only for
neighbours at some addresses, the minimum receive and send intervals and the multiplier (how
many missed packets mean the neighbour is down). Below are its sessions. A BGP connection uses it
with **BFD** ticked. On RouterOS 6 the tab shows the BFD interfaces and neighbours, read only.

The Routing tab's sub-tabs follow the order a router is usually set up in: VRFs, Tables, Route
Filters, IPv4 and IPv6 Routes, Rules, then the protocols, BFD, IS-IS, OSPF and BGP.
The IPv4 and IPv6 route tables sort by any column: click its header, and again to reverse it
(#638). Shift-click another header to sort by it as well, for example Table and then
Destination. Up to three columns can be combined, and a small number shows each column's
place. Shift-click a column that's already in the sort to reverse it; a plain click goes back
to sorting by one column. Rows that are still equal stay in destination order. Addresses sort
as addresses (10.2.0.0/16 before 10.10.0.0/16), and the choice is remembered in your browser.

- **OSPF:** one row per neighbour. RouterOS forgets a neighbour once it stops hearing it, so the
  manager keeps the last row and marks it *down*. A neighbour gone for a week is dropped from the
  list. *2-Way* counts as up: on a LAN, two routers that are neither DR nor BDR stop there by
  design.
- **IS-IS** (RouterOS 7.13 and later, #564): one row per adjacency and level, named by the
  neighbour's system ID. A neighbour that is a managed device is named and linked, matched by its
  MAC on the link. RouterOS gives no adjacency uptime, so **Up for** is blank. Like OSPF, a lost
  adjacency is kept and marked *down* for a week.

A device's **Routing** tab has an **IS-IS** sub-tab, read from the device when opened: its
instances (system ID, areas, address families, what's redistributed), the interfaces IS-IS runs
on, its neighbours, and the link-state database. Each LSP opens to the neighbours and IPv4 and IPv6
prefixes it advertises, with their metrics; an LSP ID ending in a pseudonode number other than `00`
is the designated router speaking for a LAN. IS-IS is set up in WinBox or the terminal.

## Tunnels and PPP

**Network Services → Tunnels & PPP** lists, across the fleet or the selected site (#310), every
IPsec peer, PPPoE server, PPPoE client, active PPP session, EoIP, GRE and IPIP tunnel, and ZeroTier network. It
shows each one's local and remote address, its state, how long it's been up and when it last
changed. Problems are listed first. Everything is read with each device's slow poll, in one
batched request, so a change shows within that interval; **Refresh** asks for a fresh poll.
Apart from site-to-site IPsec, ZeroTier and PPP (below), set these up on the device.

| Type | One row per | Up when |
|---|---|---|
| IPsec | configured peer, including the dynamic ones an EoIP or GRE tunnel with an IPsec secret creates | a peer that matches it is *established*. A passive peer with nobody connected is *waiting*, not down |
| PPPoE server | server (service name on an interface) | it has sessions; with none it's *waiting* |
| PPP session | active session in `/ppp active` (PPPoE, L2TP, SSTP, OpenVPN...) | always: an ended session is removed |
| PPPoE client | client interface | it's connected |
| EoIP, GRE, IPIP | tunnel interface | it's running |
| ZeroTier | network joined (`/zerotier/interface`) | its status is OK and it's running; *access denied* until it's authorized |

An active IPsec peer is matched to the configured peer whose address is the most specific match,
as RouterOS does; a peer that takes many clients (`0.0.0.0/0`) shows how many are connected.
RouterOS doesn't say which PPPoE server a session is on, so with more than one server the count
covers all of them. Secrets (the IPsec secret on an EoIP or GRE tunnel) are never stored or
shown, and PPP passwords aren't read at all. Up to 5,000 sessions are kept per device, and the page shows the first 500
that match the filters.

### Site-to-site IPsec

**Site-to-site IPsec**, at the top of the page, sets up an IKEv2 tunnel that joins two sites'
networks (from [@ronchan44](https://github.com/ronchan44)'s #469). The two ends are two devices in
MikroMan, or one device and another one elsewhere (another vendor's firewall, say), for
which you get the settings to enter by hand. Operators and admins press **New tunnel** and choose:

- **Type.** *Route-based* makes each link a GRE interface inside IPsec: routes to the other
  site's networks go through it, and a second link can take over. Both ends need their public
  IPv4 address on the device itself (no NAT in front, no DNS name). *Policy-based* works with any
  IKEv2 device and through NAT: one IPsec policy for each pair of networks, with one link.
- **Each site's device and networks.** Choosing a device fills in its networks (keep only the ones
  the other site should reach) and the address the other end reaches it at: a public address on it,
  or its IP Cloud name. The two sites' networks can't overlap.
- **Who starts the tunnel.** The other end waits for it. With policy-based, an end without a fixed
  address (behind NAT, or with a dynamic one) has to be the one that starts; leave its address
  empty and the two ends know each other by name instead. The same happens when the end that
  starts has only a DNS name, such as its IP Cloud name, and the end that waits is a MikroTik:
  RouterOS can't wait for a DNS name, so that end waits for any address, and its firewall still
  takes IKE and ESP only from the name's address. A router can wait for any address for one
  tunnel only.
- **Links** (route-based). Each link is its own GRE interface with a small subnet of its own (a /30
  or /31; the first site takes the first address) and a distance. GRE keepalive (every 5 seconds)
  takes a link's interface down after 20 seconds without an answer, so the routes through it go
  inactive and, with **a second link** over another WAN and a higher distance, the second link's
  take over by themselves, with no scripts. With one link you get a warning that nothing takes
  over. Each link needs its own address at the far end; a router with two WANs must also route to
  that address out of the right WAN (see MikroTik's
  [Firewall and routing for IPsec](https://manual.mikrotik.com/docs/virtual-private-networks/ipsec/firewall-and-routing/)).
- **Security.** A pre-shared key (one is generated; MikroMan sends it to the devices and
  doesn't keep it), the Diffie-Hellman group (19, ECP 256, by default; groups 14 to 16 are offered
  with a warning) and the encryption (AES-256-GCM by default). Phase 1 is AES-256 with SHA-256, and
  the group is used for PFS in phase 2 as well.

**Show the plan** reads both devices and lists what each one gets, any problem that stops it, and
what to know first. That includes a device that already sends the other site's networks somewhere
else, through a route over another interface (a WireGuard tunnel to the same site, say) or
because they overlap one of its own: their traffic can go that way instead of through the tunnel
(#605). It only looks at routes in the main table: static routes, and routes to exactly those
networks. Then **Set up** applies one device at a time under [Change Guard](change-guard.md),
in the order shown: when MikroMan reaches a device at an address in the networks the tunnel
carries, that device goes first. **Review changes** shows exactly what both would be sent.

On each device it adds a profile, a proposal, a peer and an identity named `mtm-<name>` (the
second link's `mtm-<name>-2`), the policies, and for route-based the GRE interfaces, their
addresses and the routes, all commented `mtm ipsec <name>`. A route-based link's IPsec policy
encrypts only GRE between the two addresses (transport mode), so it can't take any other traffic.
The firewall gets only what it needs:

- IKE (UDP 500 and 4500) and ESP from the other end accepted, before the input chain's first drop
  rule, and for route-based GRE from it, only when it arrived through IPsec.
- A source NAT bypass before the first NAT rule that would rewrite the tunnel's traffic. The default
  configuration's masquerade (`ipsec-policy=out,none`) needs none.
- For policy-based, a FastTrack bypass when the forward chain has a FastTrack rule without the
  default configuration's IPsec accept rules before it.

**Edit** changes a tunnel in place (its name, type and devices stay; leave the key empty to keep
it), and **Remove** takes everything it added off each device, one at a time. Each end's state
comes from the list below, and a tunnel that goes down raises the **Tunnel down** alert like any
IPsec peer.

When a device can't be read to remove the tunnel (it's offline, or it was only reachable through
the tunnel), **Forget it on … without removing** appears after the failed attempt (#652). It stops
tracking the tunnel on that device without changing it: the IPsec items, routes and firewall
rules the tunnel added stay there until you remove them on the device. Once no managed end has
the tunnel, it leaves the list.

### Site-to-site WireGuard

**Site-to-site WireGuard**, on the same page, joins two routers with a WireGuard tunnel (from
[@ronchan44](https://github.com/ronchan44)'s #626). Operators and admins press **New tunnel**:

- **Name.** The interface on each router is `wg-<name>`. Each tunnel has its own, so a main
  router with several sites gets one interface, and one tunnel, per site.
- **Each site:** the router, its networks the other site reaches (with static routes; with OSPF
  they come from OSPF), where the other end reaches it
  (an IPv4 address or a DNS name, filled in from its internet side) and its listen port (13231
  by default). Leave the address empty for a router behind NAT: it connects to the other end,
  with a keepalive every 25 seconds so its NAT keeps the connection open, and the other end
  waits for it. At least one end needs an address.
- **Link subnet.** A /30 or /31 for the two ends of the tunnel, typed in (**Suggest** finds a free
  one): the first site takes the first address, the second site the second.
- **Routing.** *Static routes* adds routes on each router to the other's networks, through the
  far end's link address, and its peer allows only those networks and that address. *OSPF* puts
  the new interface in OSPF on each router (point-to-point, in its backbone area, or its only
  area): both routers must already run OSPF, and the networks come from it, so the peer allows
  any address.

MikroMan makes the keys: each router gets its private key with its interface, and
MikroMan keeps only the public keys. The second router's private key is kept, encrypted,
until that router is set up, then dropped.

**Show the plan** reads both routers and lists what each one gets, any problem that stops it (the
link subnet or port already in use, no OSPF to join), and what to know first: an end reached at a
private address, the far networks already routed elsewhere. **Set up** applies one router at a
time under [Change Guard](change-guard.md), the router MikroMan reaches through its own
tunnel networks first. **Review changes** shows exactly what both would be sent, without the
private keys.

On each router it adds the interface, its address, the peer and, for static routing, the
routes, all commented `mtm wireguard <name>`. The firewall gets only what it needs: WireGuard's
UDP port accepted before the input chain's first drop rule where the router is reached (not on
an end behind NAT), OSPF on the interface where OSPF runs, and a source NAT bypass before a NAT
rule that would rewrite the tunnel's traffic.

**Locked tunnels.** A tunnel MikroMan reaches one of its routers through is locked by
itself, and **Lock** locks any other. A locked tunnel can change only its networks, which is what
its peers allow; it can't be removed or have anything else changed, here or under WireGuard on
the router's page. **Unlock** frees one locked by hand. One MikroMan reaches a router
through stays locked.

**Edit** changes a tunnel in place (its name and routers stay), and **Remove** takes everything
it added off each router, one at a time. Each end's state is its last handshake, from the slow
poll.

### Tunnel diagrams

**Diagram** on a site-to-site IPsec or WireGuard tunnel's row draws it (from
[@ronchan44](https://github.com/ronchan44)'s #660): each site with its networks, where the other
end reaches it on the internet (or *behind NAT*), and its address inside the tunnel; the tunnel
between them with its state (from the last handshake, or the IPsec peer's state, at the slow
poll); and what each site reaches through it. An IPsec tunnel with two links shows both, the
preferred one first. **Key Details** lists the tunnel's settings. The diagram is drawn from what
MikroMan stored when it set the tunnel up, so nothing is read from the routers to show it.

### ZeroTier

**ZeroTier**, on the same page, puts routers on one ZeroTier network (from
[@ronchan44](https://github.com/ronchan44)'s #465). Operators and admins press **New network** and choose
where it is hosted:

- **One of these routers.** RouterOS's own ZeroTier controller runs on the router you choose: it
  creates the network, admits each router you add, and gives each a fixed address in the subnet
  you enter (the host gets the first). Optionally each router shares its own networks: the others
  get routes to them through it, so the sites reach each other's LANs over ZeroTier. Members
  added later (a laptop, a phone) get addresses from the top half of the subnet once you
  authorize them on the host; **Every member (live)** lists them.
- **ZeroTier Central.** The routers join a network you have on my.zerotier.com, by its network ID.
  Authorize each one there by its ZeroTier address, which the form shows.

ZeroTier runs only on ARM and ARM64 routers, with the `zerotier` package, and needs internet
access to ZeroTier's root servers, also when one of your routers hosts the network. The form
checks each router first:

- **Needs the package.** **Install the package** downloads and installs it, and the router
  reboots. It is refused when the flash is too small for it (a 16 MB router with little free space,
  such as a hAP ac², never gets it), when other package changes are waiting, or when RouterOS
  would install a newer release along with it.
- **Can't run ZeroTier.** Another architecture, or ZeroTier turned off in device mode. Device mode
  can only be changed at the router: run `/system/device-mode/update zerotier=yes`, then press the
  reset button or power-cycle it within 5 minutes.

**Show the plan** lists what each router gets; **Set up** applies one router at a time under
[Change Guard](change-guard.md), the host first, since the network ID is made there. Each router
gets its ZeroTier instance turned on, the interface `zt-<name>` on the network and, when **Let the
network's members reach the routers** is on and its input chain drops traffic, an accept rule for
that interface before the first drop rule. **Edit** adds or removes routers and changes what they
share; **Remove** takes a router out of the network, and on the host deletes the network for
everyone. Each router's state shows in the list below, and a ZeroTier network that goes down
raises the **Tunnel down** alert.

This section manages only the networks you set up in it. One that was already on a router is counted here and
shown in the list at the bottom of the page with its status, but you change it on the router.

### PPP users and sessions

**PPP Users and Sessions**, at the top of the page, reads one router live: its PPPoE servers,
who is connected, and its PPP users (`/ppp secret`). Choose the router, or press **manage** on
a PPPoE server or PPP session row. Operators and admins can:

- **Disconnect** a session. Its client usually dials straight back in; turn the user off first
  to keep it out. A session whose address is a managed device asks again, since ending it cuts
  the manager off from that device until it reconnects.
- **Turn a user off or on.** Off stops it logging in; a session it already has stays up until
  you disconnect it. Each user shows whether it is connected, its last caller and when it last
  logged out.
- **Turn a PPPoE server off or on.** Off ends every PPPoE session on the router, so it asks
  first.

User and server changes run under [Change Guard](change-guard.md) and can be reviewed first;
every action is in the audit log. Passwords aren't read.

## MLAG

**Network Services → MLAG** shows each MLAG pair (#376), and is in the sidebar only once a device
in view has a bridge with an MLAG peer port. For each pair: both peers' state, role, priority and
settings, the peer link and how many of its members are up, and the MLAG bonds side by side by
`mlag-id`, with the downstream device each one's LACP partner is. The two peers are found from
neighbour discovery on the peer link, and the primary is shown on the left. It's read with the slow
poll, and only on devices with MLAG.

Between the two peers, the **peer link** has a block of its own, since it's the first thing to
check when MLAG goes wrong:

- **Members side by side:** each physical port of the peer link on both switches, up or down (and
  "not active" when the link is up but LACP hasn't taken it), with the speed, RouterOS's link-downs
  count and the errors in the last 24 hours. The two ends of each cable are paired from neighbour
  discovery, or by name when discovery doesn't say.
- **VLANs carried**, with VLAN 1 called out, since host sync needs it, and any VLAN that's on an
  MLAG bond but missing from the peer link.
- **LACP partner:** each side's partner should be the other peer. One that's something else means
  the peer link is cabled to another device, which is a critical finding.
- **Last flap:** the last time a member went down that the manager saw (it keeps 7 days), marked
  **(reboot)** when one of the peers restarted around then, so a real flap stands out from a
  maintenance window.

A pair is **critical** when it has a critical finding, **warning** when it has only warnings, and
**healthy** otherwise. A bond down on both peers that has never been seen up, for example one set up
for a switch that isn't cabled yet, shows as grey **unused** and isn't a problem. A bond that has
been up and is now down on both peers stays red, with a warning.

It checks, worst first:

| Check | Severity |
|---|---|
| A peer isn't *connected* | critical |
| Both peers primary (split brain), or both secondary | critical |
| The peer link is down / some of its members aren't active | critical / warning |
| One `mlag-id` with different LACP partners on the two peers (cabled to two devices) | critical |
| The peer link's LACP partner isn't the other peer | critical |
| An `mlag-id` up on one peer only (single-homed) | warning |
| An `mlag-id` that was up, now down on both peers | warning |
| A VLAN on an MLAG bond that isn't tagged on the peer link, VLAN 1 included. Hosts in it can't sync between the peers: the "peer failed to sync" storm | warning |
| `mlag-heartbeat`, `mlag-init-delay`, `mlag-lacp-fallback` or the RouterOS version differ | warning |
| State or role changed in the last 24 hours (the first value the manager reads doesn't count) | warning |
| Heartbeat timeouts in the last hour (critical over 30), host sync failures in the last hour, peer link down in the last 24 hours, from the devices' logs | warning |

It also compares the two peers' settings, as MikroTik's
[MLAG guide](https://manual.mikrotik.com/docs/high-availability-solutions/multi-chassis-link-aggregation-group/)
asks for the same on both (Discussion #85). They appear once both peers have been read by a slow poll
after the update:

| Check | Severity |
|---|---|
| The two MLAG bridges have different bridge priorities | warning |
| An `mlag-id`'s bond has a different PVID on the two peers: untagged traffic lands in a different VLAN depending on the link | critical |
| An `mlag-id`'s bond carries different VLANs on the two peers | warning |
| An `mlag-id`'s bond has different STP settings (priority, path cost, edge) on the two peers | warning |
| An `mlag-id`'s bond has a different LACP rate on the two peers | warning |

Checks that need only one switch (L3 hardware offloading, VLAN filtering, the peer port's VLANs,
LACP mode) are in [Config Health](change-guard.md#mlag-checks).

The **MLAG degraded** alert ([Alerting](alerting.md)) reports critical findings. It's on by
default, and does nothing on a fleet without MLAG.

## Netinstall

**Network Services → Netinstall** reinstalls RouterOS on a device from a router running
MikroTik's netinstall package (#310), instead of from a PC with the Netinstall tool. The package
needs RouterOS 7.24 or later, and isn't made for SMIPS devices. The device being installed must be
on the same layer 2 segment as that router, and etherboot to it. **An install reformats that
device**: what's kept depends on the entry (below).

Because of that, every change here (installing or removing the package, entries, the cache,
starting an install) needs an admin for the router's site: a fleet admin, or a site admin there.
Operators and viewers see the page read-only.

The page lists the devices in view in three groups:

- **Netinstall servers**: devices with the package installed. Each one is read live: its entries,
  the devices that have etherbooted to it, and its cache.
- **Can run Netinstall**: **Install package** installs it. The device reboots to do it, and
  shows as a server once it's back and polled. Installing the package changes nothing else:
  the device doesn't answer etherboot until an entry is added. **Remove package** on a server
  takes it off again, also with a reboot. Either is refused while another package change is
  waiting on the device, or when its flash is too full. When the device's last update check
  found a newer RouterOS, RouterOS may install that too while it applies the change (a test
  switch went from 7.25 to 7.25.1 this way), so the manager asks first. Tick **Also upgrade
  RouterOS** to go ahead, or upgrade it from [Firmware](firmware.md) first.
- **Can't run Netinstall**: older than 7.24, SMIPS, or not polled yet.

### Entries

An entry makes the server answer etherboot on one interface. **Every entry has to name the MAC
address of the device it installs, or have Wait on**, so each install is started from this page.
Without either, any device on that segment that etherboots would be reformatted, so the manager
refuses to save or enable one, and flags one made outside it in red. A new entry has Wait on and
FlashFig off.

| Setting | What it does |
|---|---|
| MAC address | Install only this device. RouterOS can't clear it later: delete the entry and add a new one |
| Address range | The addresses handed out while installing, at most 256 |
| RouterOS version | Empty installs the latest in the server's update channel |
| Extra packages | Installed with RouterOS, which is always installed |
| After installing | Reboot, shut down, or do nothing |
| Keep the old configuration | Puts the device's configuration and users back after the install (files and containers aren't kept). Off with **Apply the default configuration** for a clean device |
| Install each device only once | Ignore a device again after it's been installed, until the server restarts |
| Wait | Hold each device that etherboots until its install is started here |
| Answer etherboot / FlashFig | What the entry responds to |

Entries are written under [Change Guard](change-guard.md), and **Review changes** shows the
commands first. Script and mode files aren't offered yet.

### Installing a device

A device that etherboots to a server is listed under **Devices Seen**, with its model,
architecture and progress. The list refreshes every five seconds while it has devices in it.
When the MAC address is one a managed device has, the device is named.
**Reinstall…** starts the install. You can choose a version and packages, and it asks you to
type the device's MAC address back first.

### Cache

Install files download from MikroTik when an install needs them. **Download files** fetches them
first, so installs don't wait and work without internet access. The header shows where the
cache is. On a device with a `flash` folder (a CRS309, say) the root folder is RAM, so files there
use RAM and are gone after a reboot. On other devices they use flash. **Cache folder** points
it at a disk instead, a USB drive or a RAM disk (`/disk add type=tmpfs`).

Flash and RAM are never filled. Before an entry is enabled, files are downloaded or an install is
started, the manager estimates the download (about 20 MB for RouterOS, plus the extra
packages) and refuses when it wouldn't fit. It keeps 5% of flash free, and at least 32 MB of RAM.

## Logging (syslog)

Where each device sends its logs — remote actions and the rules that select which topics go to
them. Rules can be toggled without deleting them.

On current RouterOS 7, a remote action with a facility and severity is sent in syslog format
(`remote-log-format=syslog`), and **BSD syslog** picks the BSD timestamp style over ISO 8601.
Older RouterOS takes the same settings in its own form. The built-in actions (memory, disk,
echo, remote) can be edited but not renamed or changed to another kind. Before 0.24.51 adding
an action failed on every device.

This is separate from the events the platform collects itself. The platform reads
`/log/print` on its own cadence regardless of whether you forward logs anywhere.

### Keeping logs for longer

MikroMan keeps the device events it reads, but it isn't a log archive. To keep and
search every log line for months, add a remote action pointing at a syslog server and send the
topics you want to it. Any syslog server works. [syslog-flow](https://github.com/inventor7777/syslog-flow)
is a small one with a web page for searching, and runs in Docker next to MikroMan; a user
running both suggested it (#650). It isn't part of MikroMan.

Logging firewall rules or every DHCP event can produce a lot of lines, so pick the topics with
care.

## NetFlow

Configuration of the exporters on each device, and the collector built into the platform. See
[Traffic analytics](traffic.md) for what is done with the data.

The **Sessions** switch on each device keeps one row per connection from its flows, on
**Security & Access → Security → [Sessions](sessions.md)**. It is MikroMan's own setting; nothing is written
to the device.

## Discovery and SNMP

Neighbour discovery protocol settings (LLDP, CDP, MNDP) per device, and SNMP configuration.

Discovery is what populates the topology map and finds devices to adopt. Turning it off on a
device makes that device invisible to its neighbours — and this platform.

The LLDP section covers every online device in the current site: routers, switches, wireless
APs and anything else running RouterOS. Use the tabs to narrow it to one type. **Enable** and
**Disable** only touch the devices listed.

The API is `GET /api/network-services/lldp` and `PUT /api/network-services/lldp` with
`{"enabled": true, "device_types": ["wireless_ap"]}`. Leave out `device_types` to target
every type. The older `/api/routers/lldp` and `/api/switches/lldp` still work.

### Applying SNMP settings

The SNMP section covers every online device in the current site: routers, switches, wireless
APs and anything else running RouterOS (it used to cover routers and switches only). Use the
tabs to narrow the list to one type.

Choose where a change goes with **Choose devices** (one or several, with Select all), then
**Apply to selected**, or use **Apply to all**. Nothing is pushed automatically, and Apply
asks you to confirm the exact changes and the devices they go to first.

**The form shows what the chosen devices have now**, or, with none chosen, what every listed
device has. A setting they don't all share shows as *differs* (the slider sits in the middle)
instead of a made-up default.

**Only what you change is sent.** The form remembers which fields you edited and
highlights them; everything else is left as it is on each device, so setting a trap
destination doesn't also rewrite each device's community or turn SNMP on or off. **Reset**
discards your edits. A community name a device doesn't have is **added** next to its existing
ones; nothing is renamed or removed. Before 0.24.37 the form was filled in from one device and every field was sent, so
Apply copied that device's community, version and on/off state to the whole fleet, renaming
each device's first community.

One exception: the **Enable SNMP** switch. It shows the chosen devices' state, so with one
device chosen it can read *on* while the others are off. **Apply to all** then sends the switch
as shown too, and the confirmation says how many devices it turns on or off. Before 1.1.32 and
1.2.0-beta.69 it was left out, so SNMP stayed off on the others
([#667](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/667)).

For SNMPv3, leaving the privacy password blank keeps the current one and keeps the user
encrypted. It used to drop the user to authentication only.

The API is `GET /api/network-services/snmp` (every device type) and
`PUT /api/network-services/snmp`, which needs `device_ids`: a list of device ids, or `"all"`
(optionally with `device_types`). Only the settings in the body are changed, for example
`{"device_ids": [8, 12], "trap_target": "10.0.0.5"}`. The older `/api/routers/snmp` and
`/api/switches/snmp` still work.

### SNMP contact and location per device

Contact, location and trap target can use variables, filled in per device:

| Variable | Value |
|---|---|
| `{identity}` | RouterOS identity (`/system identity`). `{$systemidentity}` also works |
| `{name}` | Device name in the manager |
| `{ip}` | Management address |
| `{model}`, `{serial}` | From the device |
| `{site}` | Site name |
| `{location}` | The device's location, or its site's address if it has none |

For example, contact `{identity}@example.com` or location `{site} / {location}`. An unknown
variable is rejected before anything is written.

The form remembers the last contact, location and trap destination you applied, variables
and all, and shows them when you come back (the table shows each device's filled-in value).
A remembered value isn't sent unless you change it or press **Send it** under the field,
which is how you apply the same template to devices added later.

A blank field keeps each device's current value. Before 0.24.26 a blank field overwrote it
with nothing.
