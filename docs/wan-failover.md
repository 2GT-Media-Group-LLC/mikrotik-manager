# WAN failover

[← Documentation index](README.md)

A router with a main uplink (fiber, or an ISP router) and a backup (LTE, built in or an
LTE unit on an Ethernet port) can move to the backup when the main uplink stops working,
and back when it recovers. RouterOS has no single "failover" setting: it's a combination of
routes, scopes and NAT, and it's easy to end up with a setup that only fails over when the
cable is pulled, not when the ISP fails further away. MikroTik Manager sets it up for you,
shows which uplink is in use, and alerts on each switch (#654).

Find it on a router's page under **Routing → WAN Failover**.

## How it works

The router pings one or two **probe addresses** beyond the ISP (public resolvers such as
`1.1.1.1` and `9.9.9.9` work well) through the main uplink only. While a probe answers,
the main default route stays in use. When every probe stops answering, the router moves to
the backup's default route; when they answer again, it moves back. RouterOS checks every
10 seconds and gives up on a probe after two missed answers, so a switch takes about 20 to
30 seconds.

With two probes, one going quiet isn't a failover: the second keeps the main uplink in use.

## What it writes

RouterOS 7, from MikroTik's "Failover (WAN Backup)" recipe. With a main uplink on `ether1`
via `192.0.2.1`, a backup on `lte1` and two probes:

```
/ip route add dst-address=1.1.1.1/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"
/ip route add dst-address=9.9.9.9/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"
/ip route add dst-address=0.0.0.0/0 gateway=1.1.1.1 check-gateway=ping target-scope=11 distance=1 comment="mtm wan-failover main"
/ip route add dst-address=0.0.0.0/0 gateway=9.9.9.9 check-gateway=ping target-scope=11 distance=2 comment="mtm wan-failover main"
/ip route add dst-address=0.0.0.0/0 gateway=lte1 distance=10 comment="mtm wan-failover backup"
/ip firewall nat add chain=srcnat out-interface=lte1 action=masquerade comment="mtm wan-failover nat"
/interface list member add list=WAN interface=ether1 comment="mtm wan-failover wan-list"
/interface list member add list=WAN interface=lte1 comment="mtm wan-failover wan-list"
```

- **Probe routes** send traffic to each probe through the main gateway only. Their scope
  of 10 lets the main default routes resolve through them.
- **Main default routes** are recursive: their gateway is the probe, reached through the
  probe route (`target-scope=11` allows that), and `check-gateway=ping` keeps each one in
  use only while its probe answers.
- **The backup default route** has a higher distance (10 by default), so it's used only
  when no main route is.
- **The masquerade rule** is added only when nothing already masquerades traffic leaving
  the backup, such as the default configuration's rule for the `WAN` list.
- **WAN list membership**: both uplinks join the `WAN` interface list (made if the router
  has none), so the default firewall treats the backup as the outside too.
- **Existing default routes** through either uplink are switched off, since a plain
  default route via the main gateway would stay in use whenever the cable is up. MikroTik
  Manager remembers them, and **Remove** switches them back on.

Everything it adds carries a comment starting `mtm wan-failover`, so you can find it in
WinBox, and so **Edit** changes those items in place and **Remove** finds them all.

### Edit and remove

**Edit** reads the router again and changes only what differs: a new gateway, a changed
distance, a probe added or dropped.

**Remove** first switches back on the default routes setup switched off (or, when there
were none and no other default route is left, adds a plain one via the main gateway, so
the router keeps its internet), then removes the routes, the masquerade rule and the list
memberships it added, and the `WAN` list if it made it and nothing else is in it.

Both, like setup, show **Review changes** before anything is written, and run under
[Change Guard](change-guard.md) with auto-revert required: a routing mistake can cut the
router off, so with Change Guard switched off they're refused.

## What it refuses, and why

The form checks the addresses as you type, then asks the router and lists anything that
would stop the setup working, before you can apply it:

| Situation | Why |
|---|---|
| The main uplink gets its address by DHCP | The gateway can change, and the probe routes need a fixed one; the DHCP client's own default route would also keep traffic on the main uplink whenever the cable is up. Give the interface a static address and gateway (most ISP routers can hand out a fixed address) |
| A PPPoE main uplink adds its own default route at a distance at or below the backup's | That route stays in use while the PPPoE session is up, even when the ISP fails further away. Set the PPPoE client's default route distance above the backup's (20, say); its route then waits behind the backup as a last resort |
| The backup adds its own default route at distance 1 (or 2 with two probes) | It would compete with the main uplink. An LTE APN's default of 2 is fine with one probe |
| Another default route goes through neither uplink at a distance at or below the backup's | It would be used instead of the backup |
| A gateway that isn't on the interface's network, or the router's own address | The route could never be used |
| An Ethernet port as its own gateway | Only point-to-point links (PPPoE, LTE, tunnels) can be the gateway themselves |
| An uplink that's a bridge port | An uplink needs its own interface |
| A probe on a network the router is connected to, or a gateway as the probe | A probe must be beyond the ISP, or a dead ISP behind a live gateway goes unnoticed |
| RouterOS 6 | Route scopes and `check-gateway` behave differently there |

It warns, without refusing, when a probe is one of the router's DNS servers: probe traffic
always goes through the main uplink, so while on the backup the router can't reach it.

## Which uplink is in use

The fast poll reads the router's default routes and records which one is in use: **On main
uplink**, or **On backup uplink since 14:02**. It shows on the router's overview, on the WAN
Failover tab with the recent switchovers, and as a badge beside the router's name in the
device list. A router on its backup is still polled and shown online; only the way it
reaches the internet has changed. If the manager reaches the router by its public address,
that address changes with the uplink, so manage it over a tunnel (WireGuard, for one) or
its LAN.

## Alerts

Each switch raises an alert and a webhook event (see [Alerting](alerting.md)):

| Event | When |
|---|---|
| `wan_failover` | A router with failover set up moved to its backup uplink |
| `wan_recovered` | It's back on its main uplink |

Both are on by default with no cooldown, so every switch is reported, and the webhook's
`details` carry the uplink state, both interfaces and the gateway in use. A moment with no
default route at all isn't counted as a switch either way.

## Not in this version

Choosing what may use the backup (per VLAN or interface list, so that metered LTE carries
the till and the card terminal but not the guest Wi-Fi) isn't part of this version. It
would add routing rules sending the chosen networks to a table that holds only the main
routes, so they lose internet when the router fails over.
