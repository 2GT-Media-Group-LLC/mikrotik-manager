# Client isolation

[← Documentation index](README.md)

**Security & Access → Security → Client Isolation** keeps clients on the same VLAN from reaching
each other, on as many devices as you like (#590). It works by [port tag](devices.md#port-tags):
every port with the tag gets the same bridge **horizon**, or [by VLAN](#by-vlan). Ports of a bridge that share a horizon
don't forward to each other, only to ports without it, such as the uplink to your router. So
clients on those ports still reach the gateway and the internet, but not each other.

## Setting it up

1. Tag the client ports. On each device's faceplate, select the ports, click **Tags…** and put
   a tag on them, such as `Clients`.
2. Open **Client Isolation**, click the tag, tick **Isolate clients on ports with this tag**,
   give the horizon number the ports share (any whole number; `1` is fine) and **Save**. Nothing
   is written to a device yet.
3. Each device carrying the tag is read: its tagged ports, the horizon each has now, and the
   change. A port that isn't a bridge port is shown but left alone. **Apply to …** writes each
   device in turn, under [Change Guard](change-guard.md); **Apply** and **Review changes** do one
   device.

Tag more ports later and open the tag again: they show as changes to apply. To undo, untick the
box, **Save** and apply: ports still carrying the tag's horizon go back to none. A horizon set
some other way, a different number on a port, is left as it is.

## By VLAN

Instead of tagging ports, you can isolate a whole VLAN's clients: under **By VLAN**, type the
VLAN ID and **Add VLAN**, tick **Isolate clients on this VLAN's access ports**, give the horizon
number and **Save**. Each device with access ports in that VLAN is read, and every access port
whose untagged VLAN (PVID) is that VLAN gets the horizon, applied one device at a time as with
tags.

- Only bridges with VLAN filtering on count: without it a port's PVID doesn't decide anything.
- Trunks are left alone: a port that admits tagged frames only, or that a bridge VLAN entry
  carries tagged, even when this VLAN is its native one.
- Each device's way up, the port towards the device above it on the
  [topology map](topology.md), is left alone and marked **the way up, left alone**. On a simple
  switch the uplink can be an access port of the same VLAN; with the horizon on it, the clients
  would lose the gateway. If MikroTik Manager doesn't know a device's way up, check the list
  before you apply.
- The ports come from each device when you open the VLAN. A port moved into the VLAN later shows
  up as a change to apply. A port moved out of it keeps its horizon until you clear it on the
  device's **Bridges** tab.

To undo, untick the box, **Save** and apply: the VLAN's access ports still carrying its horizon go
back to none. Then **Remove from list** takes the VLAN off the page.

## Across switches

A horizon works inside one bridge on one device. Two clients on different switches still meet
through the switches' uplinks, which have no horizon. To keep them apart as well, tag the ports
between switches too: on an aggregation switch, the downlinks towards your access switches. Never
tag the port towards your router, or clients lose their way out.

## Hardware offloading

Most MikroTik switches keep forwarding a port in hardware with a horizon on it (a CRS309 does). If
a switch doesn't, the page lists the isolated ports that aren't hardware offloaded: their traffic
goes through the CPU, which is fine for client ports on a quiet switch but worth watching on a
busy one.

One port at a time, the horizon is also on a device's **Bridges** tab: click a port of a bridge
and set **Horizon** ([Bridges](devices.md#arp-dhcp-snooping-trust-and-horizon)).
