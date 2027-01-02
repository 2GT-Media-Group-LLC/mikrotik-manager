# Remote sites

[← Documentation index](README.md)

Some routers can't be reached from the manager at all, and have nothing in front of them that
can: they sit behind an ISP box, behind two layers of NAT, on a dynamic address, or on LTE behind
the carrier's NAT (CGNAT). **Connect Remote Site** turns that round. The site router dials a
router you already manage that has a public address, the **hub**, over WireGuard, and the
manager then reaches the site router through the hub as its [jump host](jump-hosts.md).

Nothing new listens on the internet. The manager isn't exposed, and the site router needs no
inbound port: it only has to reach the hub's WireGuard port. The hub's WireGuard interface is the
only thing that listens, and you give it one for sites before you start.

## Which way to reach a remote router

There are three ways to manage, or get into, a router that isn't on the manager's own network.

| | Needs | Pick it when |
|---|---|---|
| [Jump host](jump-hosts.md) | A router the manager can reach over SSH, which can itself reach the devices | Something reachable already sits in front of the devices, such as a branch gateway with a public address and the devices on its LAN |
| Remote site (this page) | A managed router with a public address as the hub, with a WireGuard interface for sites; the site router only needs to reach the hub | The router itself is behind NAT you don't control (ISP box, double NAT, dynamic address, LTE/CGNAT) and nothing in front of it can be reached either |
| [Back To Home](network-services.md#back-to-home) | ARM, ARM64 or TILE hardware and RouterOS 7.12 or later | You want a way in for people: each user gets a WireGuard client config and QR code for their laptop or phone |

- A **jump host** manages the devices behind the router too, each at its real address. It needs
  a way in to that router, which is what a site behind NAT doesn't have.
- A **remote site** is a jump host the site builds for itself: it dials out, so it works wherever
  the router can reach the internet. It manages the site router, and the devices behind it in the
  networks you name ([Devices behind the router](#devices-behind-the-router)).
- **Back To Home** is MikroTik's own remote-access VPN, through MikroTik's relay or directly.
  The manager turns it on and manages its users, but doesn't reach devices through it: a device
  is reached directly or through a jump host.

## What you need

- **A hub**: a router the manager already manages over the API, reached directly (not itself
  through a jump host), with a public address. A [CHR](https://mikrotik.com/download) on a small
  VPS works.
- **A WireGuard interface on the hub for sites**, with a listen port and an IPv4 address for the
  tunnel subnet, such as `10.255.0.1/24`. Sites get the next free addresses in that subnet. Make
  one under **Network Services → [WireGuard](network-services.md#wireguard)** if it has none. It
  can't be a [site-to-site tunnel](network-services.md#site-to-site-wireguard), the
  [tunnel the manager reaches the hub through](change-guard.md#the-managers-wireguard-tunnel), or
  `back-to-home-vpn`, and IPv6 tunnel addresses aren't supported yet.
- **The hub's WireGuard port open** to the sites: in the hub's own firewall, and in the cloud
  provider's firewall for a VPS.
- **SSH forwarding on the hub**, so it can act as a jump host. The wizard turns it on for you.
- **The site router on RouterOS 7**, and a way to open its terminal once: WinBox, or SSH from its
  LAN.

## Connecting a site

Open **Devices** and choose **Connect Remote Site**. The wizard has five steps: **Hub**,
**Site**, **Script**, **Handshake** and **Add**.

### 1. Hub

The list shows the online routers with a WireGuard interface, each interface with its subnet and
listen port. One that can't take sites says why: no address, IPv6 only, no listen port, or a hub
reached through a jump host. **Refresh** reads the routers again.

Each hub shows whether it's ready: **SSH forwarding off**, **Not a jump host yet**, or
**Jump host:** and its name. Until it's ready, **Turn on SSH forwarding** sets
`/ip ssh forwarding-enabled=local` on the hub under [Change Guard](change-guard.md), and makes
sure the hub has a jump host: one that already names the hub as its **Managed router**, else one
at its address, else one made from the hub's own login. **Review changes** shows what it will
change first. Who can use a jump host made this way is set out in
[Jump hosts](jump-hosts.md#adding-one).

`forwarding-enabled=local` lets any SSH user on the hub forward connections through it, not just
MikroMan: anyone who can log in to the hub over SSH can then reach the site routers' tunnel
addresses, and whatever else the hub can reach. Keep the hub's SSH users to those who need them,
with strong passwords or keys, and limit where SSH is allowed from (the `ssh` service's
`available-from` under `/ip service`, called `address` before RouterOS 7.25) to the manager and
your own admin addresses.

Only routers are listed: devices of another type aren't read, unless one is already a site's
hub.

### 2. Site

- **Name**, such as `Lyon shop`.
- **Hub address sites dial**, optional. Left blank, it's the address the manager reaches the hub
  at. When that's a private address (the manager reaches the hub over a VPN, say), give the hub's
  public host name or address instead; the form warns when the one in use is private. Leave the
  port out: sites dial the interface's listen port.
- **Subnet for sites**, only when the interface has several IPv4 addresses.
- **Subnets behind the router**, optional, such as `192.168.62.0/24`: networks whose devices you
  want to manage too ([Devices behind the router](#devices-behind-the-router)). You can also set
  them later.
- **Add the router to site**, only when you can add devices to several sites: the
  [site](sites.md) the router will join.

The site's WireGuard key pair is made here, in your browser. Only its public key is sent to the
manager.

**Add the site** adds a peer on the hub under Change Guard (**Review changes** shows it first):
the site's public key, its tunnel address as `/32` and any subnets behind it as the allowed
addresses, the comment `mtm-remote-site:` and a number, and no endpoint. Each subnet also gets a
route on the hub. The site gets the next free address in the
subnet. If Change Guard puts the hub back, the site isn't kept, and the next try uses a new key.

### 3. Script

The wizard shows one script to paste into the site router's terminal. It holds the site router's
private key, so:

- **It's shown once.** The key was made in your browser and is only in this script. The manager
  never stores it and doesn't put it on the hub (unlike a client key pair made on the
  [WireGuard page](network-services.md#client-config-and-qr-code), which is saved on the router).
- **Copy** it, or download it as an `.rsc` file, and keep it as safe as a password. Tick
  **I have copied or downloaded the script** to go on.
- Browsers only let a page copy to the clipboard over HTTPS or on `localhost`. On a plain `http`
  install, or when the copy or download fails, the wizard says so and selects the script, so you
  can copy it with Ctrl+C (⌘C on a Mac).
- Closing the wizard here asks first. Without the script, the only way to get another is to
  remove the site and start over. Closing while **Add the site** is still running asks too: the
  peer may still be added, but its script would never be shown.

Paste it into the site router's terminal. It ends by printing
`MikroMan: done. Interface mtm-hub dials …`. What it changes is under
[What the script does](#what-the-script-does), and the wizard lists it too.

### 4. Handshake

**Wait for the handshake** reads the hub every few seconds. It shows **Waiting for the first
handshake** until the hub's peer for the site has had a handshake in the last 3 minutes, then
**Connected**, with the address the site called from and the bytes each way.

You can close the wizard while you wait. The site stays under **Remote Sites**, below the device
table, and **Resume** there opens it again at this step.

Don't leave it too long: a site the hub hasn't had a handshake from 30 minutes after it was made
[expires](#expiry), and its script stops working.

The first handshake the manager sees is recorded on the **Events** page, on the hub:
`Remote site Shop connected to core from 198.51.100.7:41820.` It's recorded once per site, and
within about 5 minutes even when nobody has the wizard or the list open.

### 5. Add

**Add the router** asks for the site router's login, as Add Device does: a credential preset, or
a username and password, and optionally an API port (blank tries API-SSL on 8729, then the plain
API on 8728). **Add device** logs in to the router at its tunnel address through the hub's jump
host, checks it, and adds it as a device, reached through the hub from then on.

The script's firewall rule lets the hub reach the site router on TCP 8728 (API), 8729 (API-SSL)
and 22 (SSH) only, and 22 is only for SSH, so the API port must be 8728 or 8729: Add refuses
another one, typed or from the preset.

If the router doesn't answer within about 45 seconds, Add stops and says to check the site
router's firewall ([Add fails](#troubleshooting)). Nothing is left added. That login check can
still be running for a few minutes: until it ends, Add says the site is still being checked from
the last try, so wait a minute and add it again.

## What the script does

Everything the script makes carries the comment `mtm-remote-site`, and it finds its own items
again by that comment. On the site router it makes:

- **A WireGuard interface**, `mtm-hub`, with the site's private key.
- **The hub as its peer**: the hub's public key, the hub's address and port as the endpoint,
  the hub's tunnel address as the only allowed address, and a persistent keepalive of 25 seconds,
  which keeps the way open through NAT so the hub can reach the site.
- **The tunnel address** on that interface.
- **An input firewall rule** accepting TCP to API (8728), API-SSL (8729) and SSH (22) on
  `mtm-hub`, from the hub's tunnel address only. It's placed above the first enabled, static
  drop or reject rule on the input chain, and moved back there when it's run again.
- **The hub's tunnel address in `/ip service`** for API, API-SSL and SSH, only where a service is
  already limited to some addresses. A service open to any address stays open.
- **With subnets behind the router**, a forward firewall rule and a source NAT rule for each
  ([what they do](#on-the-site-router)).

It never turns on a disabled service: it prints a warning instead, and leaves enabling it to you.

**It's safe to run twice.** Each item is looked up first and added only when it's missing, then
set to the values above, so a second run leaves one of each. A hub peer it added before under
another public key is removed, so there's one hub peer. Peers, addresses and rules it didn't add
are left alone.

**It stops before changing anything** when a name or comment it needs belongs to something it
didn't make: an interface called `mtm-hub` that isn't WireGuard or doesn't carry its comment, a
peer with the hub's key that it didn't add, or a firewall or NAT rule with its comment that isn't
one it makes. The message starts with `MikroMan:` and says what to change.

## Devices behind the router

A site can bring the networks behind its router with it, so switches, access points and other
routers there are managed as well, each at its own address. Nothing extra is needed on those
devices.

Name the networks when you connect the site, or later with **Subnets** next to the site under
**Remote Sites**. Then add the devices as usual, with **Connect via** set to the hub's jump host.
A device discovery finds behind the site's router, in one of its subnets, starts with that
choice.

A subnet must be a private IPv4 network, up to 16 for each site. The hub can only send an address
one way, so a subnet can't overlap:

- a network the hub is on itself, or one it already has a route for by another way;
- the tunnel subnet;
- the subnets of another site on the same hub, or another peer's on the same WireGuard interface.

**Two sites with the same LAN**, two `192.168.88.0/24` say, can't both be reached this way
through one hub. Use another hub for one of them, or give one site another range. Both
site routers can still be managed: only the devices behind them are affected.

**OSPF over the tunnel** needs a tunnel of its own. All of a hub's sites share one WireGuard
interface, and WireGuard sends an address, multicast included, to one of them only. Once the site's
router is added, set up **Network Services → Tunnels & PPP → Site-to-site WireGuard** between it and
the hub, with OSPF as its routing.

### On the hub

**Save subnets** runs under Change Guard, and **Review changes** shows it first. It adds the
networks to the allowed addresses of the site's peer, and a route to each by the WireGuard
interface, with the site's comment (`mtm-remote-site:` and a number). An empty list takes both
off again. Saving the same list again puts back a route that went missing.

If you already added the network to the peer by hand, the site shows as **Changed**. **Subnets**
then starts with what you added, and saving takes it in, along with a route you made for it if
that has no comment. A route with a comment of its own is used but left as yours.

### On the site router

The site router needs to let the hub through. The site's script does that when the site was made
with subnets. Otherwise, or after a change, **Subnets** shows the commands to paste into the
router's terminal. They hold no key, so you can open them again at any time. For each subnet they
make, with the comment `mtm-remote-site`:

- **A forward firewall rule** accepting API (8728), API-SSL (8729) and SSH (22) from the hub's
  tunnel address, coming in by `mtm-hub`, to that subnet only. It goes above the first enabled,
  static drop or reject rule on the forward chain.
- **A source NAT rule** for the same traffic, above your own source NAT rules. The devices see
  the site router's address in their network and answer it, whatever their gateway is.

They're safe to run twice, and running them again after a change removes the rules for subnets no
longer listed. A device whose API or SSH is limited to some addresses needs the site router's
address in that list. One that uses other ports needs a rule of your own.

As with the site router itself, anyone who can log in to the hub over SSH can reach those ports
on the devices in these subnets.

### NetFlow from the site

The tunnel lets the manager reach the site, not the other way round, so NetFlow from the site's
devices has nowhere to go. To send it through the tunnel, open **Subnets** next to the site, tick
**Send NetFlow to MikroMan**, and paste the commands on the site's router again. They add:

- **The collector's address**, the **Collector Address** set under
  [Network Services → NetFlow](network-services.md), to the addresses the hub's peer accepts, and a
  route to it by `mtm-hub`. Only that one address goes through the tunnel.
- **A forward firewall rule** so the devices behind the router can send to it, on the collector's
  UDP port only.

They stop without changing anything if that address is on one of the router's own networks, or is
the address the router reaches the hub at. On the hub, a firewall that limits what it forwards also
has to accept that UDP port from the tunnel to the collector. The hub has to be able to reach the
collector itself.

Then turn on **Export** for the devices on the NetFlow page. If the collector address or port
changes later, paste the commands again. Untick it and paste them again to take it off.

### A router you added yourself

If you add the site's router with **Add Device** at its own address, such as `192.168.62.1`, instead
of from the wizard, the site takes it as its router once it has been read: it holds the site's
tunnel address and is reached through the hub. Removing the site then removes that device too.

## Renaming a site

Use the pencil under **Remote Sites**. It follows the same rules as the name of a new site, and needs
the same access. Only MikroMan keeps the name: the peer and routes on the hub are marked with the
site's number (`mtm-remote-site:<id>`), so nothing is written to the hub or the site's router, and
the tunnel stays up. The site's device keeps its own name, and **Events** from before keep the old one.

## Several routers at one site

Each router enrolls on its own: run **Connect Remote Site** once per router. Each gets its own
script, its own key, its own peer on the hub and its own tunnel address. The routers don't need
to know about each other, and can share the same LAN ranges, as long as only one of them brings
that range [as a subnet](#devices-behind-the-router). A router in a subnet that another one brings
doesn't need a site of its own.

## When the site's uplink changes

WireGuard follows a change of the site's address by itself: a new dynamic address, or a switch
from the main uplink to LTE and back. The keepalive makes the site say hello every 25 seconds, so
the hub hears it from the new address within that time and answers there. The hub's peer for a
site has no endpoint set, so it isn't pinned to the old address. The tunnel addresses don't
change, so the manager keeps reaching the router the same way.

## Alerts

The hub's jump host names the hub as its **Managed router**, so each site router's way up is the
hub ([Jump hosts](jump-hosts.md#adding-one)). When the hub goes down, that's one
**Device offline** alert for the hub, saying how many devices are behind it, rather than one per
site ([Devices behind one that's down](alerting.md#devices-behind-one-thats-down)). A site router
that goes down on its own still alerts.

A device in a site's [subnets](#devices-behind-the-router) has the site's router as its way up,
unless the topology shows another device above it. So when the site goes down, that's one alert,
for its router.

If the hub's jump host already names another router, it's left so, and the wizard says whom to
ask to change it.

## Who sees remote sites

Only fleet admins: the **Remote Sites** list, **Connect Remote Site** and the API behind them show
the hub, the tunnel addresses and how each tunnel stands, which is how the manager itself gets
in. Site admins, operators and viewers don't see them.

To let operators and site admins connect sites themselves, a fleet admin turns on **Show remote
sites to other accounts**, under **Settings → Polling → Remote Sites**. Then everyone who can see
a site's hub sees the site, and operators and admins on the hub can connect, change and remove
sites.

Either way, the devices are shown like any others, to the accounts that can see their site. That
includes the site router's address, which is its tunnel address, and the hub's own pages and
**Events** for those who can see the hub.

## States

**Remote Sites**, below the device table on the Devices page, lists each site with its hub,
tunnel address, subnets, device and state. The states come in one request for all sites, once a minute
while the list is on screen; the manager reads each hub's peers once for all its sites and keeps
that for 30 seconds.

- **Waiting**: the hub's peer for the site hasn't had a handshake in the last 3 minutes, or the
  peer is disabled on the hub. Before the first one, run the script on the site router. After
  that, check that the site router has internet and can reach the hub
  ([Troubleshooting](#troubleshooting)).
- **Connected**: the hub had a handshake from the site in the last 3 minutes. Until its router
  is added, **Resume** opens the wizard with **Add the router** ready.
- **Changed**: the hub still has a peer with the site's key, but its interface, allowed address
  or comment has been changed there. The manager leaves it alone, and the site can't be added or
  removed until you put the peer back or remove it on the hub (**Network Services → WireGuard**).
  When it only allows more networks than the site has, or fewer, **Subnets** can set it right
  ([Devices behind the router](#devices-behind-the-router)).
- **Missing**: the hub has no peer with the site's key any more. Remove the site and connect it
  again.
- **Expired**: the site didn't connect in time, so the manager took its peer off the hub
  ([Expiry](#expiry)). **Remove and start over** removes it and opens the wizard again.

## Expiry

The script has the site's private key in it, and it works as long as the hub has the site's
peer. So a site that never connects doesn't keep a way in open: if the hub hasn't had a
handshake from it 30 minutes after it was made, the manager takes its peer, and the routes to its
subnets, off the hub, through
Change Guard as removing a site does, and the site shows as **Expired**. An old copy of the
script then can't connect any more.

- The time is **Expire a site that hasn't connected after**, under **Settings → Polling →
  Remote Sites**: 5 to 1440 minutes, or 0 to never expire a site. Admins change it.
- A site that has connected once never expires, even if it goes offline later, and nor does one
  whose router was added.
- The manager checks about once a minute, and only reaches a hub when one of its sites is due:
  past its time, not connected, not tried too recently. A few hubs are reached at a time, and
  one hub never holds up another's sites.
- While a site's time isn't up, the manager looks at its hub's peers at most every 5 minutes,
  from what the **Remote Sites** list keeps (a recent look from the list counts), so its first
  connection is recorded within about 5 minutes even when nobody is watching. With no site
  waiting or due, or the setting at 0, no hub is contacted.
- A site the hub has ever had a handshake from counts as connected, however long ago.
- A site is marked **Expired** only once Change Guard confirms the peer is gone and its
  auto-revert can't bring it back, or once the peer is gone anyway. A hub it can't reach, or a
  removal Change Guard refuses, puts back or can't confirm (Change Guard turned off, for
  example), is a failed try. The site keeps waiting and is tried again 2, 4, 8… minutes later,
  an hour at most, and never before Change Guard's auto-revert of the last try could have
  fired. After three failed tries the site shows **Couldn't remove its hub peer yet —
  retrying** under **Remote Sites**, and a warning is recorded on the hub's **Events**, once:
  until its peer comes off, an old script can still connect.
- A peer that's been changed on the hub, or one on the WireGuard interface the manager reaches
  the hub through, is left alone, as when you remove a site. The site keeps waiting, the
  backend log says why, once, and it isn't shown as failing. The manager looks at it again every
  hour: a peer back as it was added is taken off then (or as soon as the site's status shows it
  so), a peer removed by hand expires the site, and one still changed or on that tunnel is left
  for another hour.
- Upgrading never expires a site whose router was added before the manager recorded first
  connections. Other sites from before then are looked at like any other: one the hub has ever
  had a handshake from counts as connected.
- The site is kept, as **Expired**, until you remove it: its router can't be added, and removing
  it just forgets it, since its peer is already gone.
- Each expiry is recorded on the **Events** page, on the hub, as a warning:
  `Remote site Shop expired: the script wasn't run within 30 minutes, so its peer was removed from core.`

## Removing a site

Remove a site with the bin under **Remote Sites**, or **Remove and start over** in the wizard.
It takes the site's peer, and the routes to its subnets, off the hub under Change Guard (**Review changes** shows it first), and
once that stands, removes the site's device and the site. Once the router is added, it needs
operator or admin on its device.

- A peer that's been changed on the hub is left alone, and the site isn't removed: put the peer
  back or remove it on the hub first.
- A peer that's already gone is just forgotten.
- An [expired](#expiry) site is just forgotten: its peer came off the hub when it expired, so
  there's nothing to review.
- If Change Guard puts the hub back, the peer, the site and its device stay.
- Devices in its subnets stay in MikroMan, but can't be reached any more. The dialog says how many
  there are.

The site router keeps the interface, address and firewall rules the script made (comment
`mtm-remote-site`): remove them there if it won't connect again. It also keeps the hub's tunnel
address on the API, API-SSL and SSH allowed lists in `/ip service`, where the script added it:
removing the site doesn't undo that on the router, and the remove dialog says so. Take it out
there if you no longer want it.

The site router can't be deleted as a device on its own, and a hub with sites can't be deleted:
the manager refuses and points to removing the sites, so their peers come off the hub.

## Troubleshooting

**No handshake.**

- The hub's WireGuard listen port must be open for UDP from the internet: in the hub's firewall,
  and in the VPS provider's firewall or security group.
- The address the site dials must be the hub's public one. It's in the script's first lines
  (`The router dials the hub at …`), and **Hub address sites dial** sets it.
- The WireGuard interface must be enabled on the hub; the wizard warns when it isn't.
- On the site router, `/interface wireguard peers print` should show the hub with the right
  endpoint, and the site needs a working way out to the internet.

**Add fails.**

- **Couldn't log in … within 45 s**: nothing answered through the hub. Usually the site router's
  firewall drops the hub: its input chain needs to accept API and SSH from the hub's tunnel
  address above its drop rules. The script places that rule; check it's there and above them
  (`/ip firewall filter print where chain=input`), then try Add again.
- Check the login: the user, password or preset is the site router's, as in Add Device.
- The connection comes from the hub's tunnel address, so the API, API-SSL or SSH service must be
  enabled (the script warns about a disabled one) and any `available-from` limit (called
  `address` before RouterOS 7.25) must allow it. The
  script adds the hub to limits that were there when it ran; a limit set later needs it too.
- The firewall rule covers the standard ports 8728, 8729 and 22. A router running them elsewhere
  needs its own rule for the hub's tunnel address.
- A drop rule in a chain the input chain jumps to isn't seen by the script, so its rule can still
  end up below one.
- **The hub isn't a jump host for devices in this site yet**: the hub's jump host isn't one the
  router's site can use. Turn on SSH forwarding in the hub step, which sets one up.

**A device behind the site doesn't answer.**

- Run the commands from **Subnets** on the site router, and check that the router itself can
  reach the device.
- **Connect via** must be the hub's jump host.
- The device's API or SSH must allow the site router's address in that network, and use the
  standard ports.
- Save the subnets again: it puts back a route that was removed from the hub.

**The hub's SSH host key isn't pinned.** A jump host made from the hub's login uses the SSH host
key pinned for the hub. When there is none, it trusts the first key it's shown, and the wizard
warns. Check that key under **Security & Access → Credentials → Jump Hosts**
([Host keys](jump-hosts.md#host-keys)).

## Limits

- **One site per network on a hub.** Sites that reuse the same private range (two
  `192.168.88.0/24` LANs, say) can't both have the devices behind them managed through one hub
  ([Devices behind the router](#devices-behind-the-router)).
- Devices behind a site are reached over the API and SSH only. A device read over SNMP isn't, as
  a jump host only carries TCP.
- A hub can't itself be reached through a jump host.
- IPv4 tunnel addresses only.
- The site's key isn't rotated: to change it, remove the site and connect it again.
