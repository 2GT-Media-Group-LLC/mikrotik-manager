# IPAM

**Inventory → IPAM** shows every subnet MikroMan can see, IPv4 and IPv6, what's in use in each,
what's free, and the addresses reserved for particular devices. See [IPv6](#ipv6) for how IPv6
subnets differ.

## Where subnets come from

You don't have to enter anything to start. Subnets come from three places, merged by site:

- **Managed routers.** Each address on a MikroTik interface (192.168.88.1/24 on a bridge) gives its
  subnet (192.168.88.0/24).
- **SNMP gateways and switches.** When another make's router, firewall or layer 3 switch is added as
  an [SNMP device](gateways.md) with the Gateway or Switch role, MikroMan also reads its own addresses from the
  standard SNMP address table. Any brand that answers standard SNMP works: UniFi, pfSense, OPNsense,
  Fortinet, Cisco, plain Linux. Its address on a subnet is taken as that subnet's gateway.
- **Added by hand.** **Add Subnet** for a network MikroMan can't read.

The VLAN is worked out from the interface name where it says so: `vlan10`, `eth0.10`, `switch0.10`,
`br10` and similar. A public range, usually a router's internet uplink, is marked **Internet**.

**Edit Subnet** gives any subnet a name, a VLAN, a gateway and notes, or hides it from the list. On a
discovered subnet, that's kept with it; deleting the edit puts the discovered values back.

## Addresses outside any subnet

Clients whose address isn't in a known subnet are grouped by /24 under **Addresses Outside Any
Subnet**. **Add as Subnet** turns one into a subnet, or add an SNMP source for the router that owns it.

## A subnet's page

Open a subnet for:

- **Usage**: addresses in use, in DHCP pools, and free.
- **Free Addresses**: the free ranges outside the DHCP pools, and **Next free**, the first one, to copy
  or reserve.
- **DHCP**: the pools on managed routers that cover the subnet, and how full they are.
- The address list: the gateway, devices (managed ones, and other switches, gateways and access
  points), clients (with the device that saw them and when), and reservations. **In use**, **Reserved** and **Problems** narrow it down.

Click a column's header to sort by it, here and in the list of subnets, and again to turn the order
round. **Usage** and **DHCP** start with the fullest. Empty cells stay at the bottom, and the
browser remembers the choice.

Clients are counted from the last day; network gear isn't a client, as on the Clients page, but its
address counts as in use. Each client counts once per site, at its current address: the one a device confirmed
most recently, a router's own (its DHCP lease or ARP table) first. A switch keeps the address it
was given for a client long after the client has moved to another, and that old address isn't
counted as in use.

## Reservations

A reservation keeps an address for one device.

- **Static DHCP leases** on managed routers are copied in automatically on every client poll, marked
  with the router and DHCP server. MikroMan keeps its copy even if the lease changes or is
  removed on the router, and shows the difference: **Gone from the router**, or the router now giving
  the address to another MAC. **Accept** takes the router's MAC and name into the copy.
- **Reserve** keeps an address in MikroMan, with a MAC, name and note, for a printer or
  camera with a fixed address, or any address on a network MikroMan doesn't run DHCP for.
  Where a DHCP pool on a managed router covers the subnet, it can also make the static lease there,
  on the DHCP server whose pool covers the address; with several servers and none covering it,
  you choose the server. If the client already has a dynamic lease for the address, that lease
  is made static, so it keeps its server.

Deleting a copied static lease removes only MikroMan's copy: while the lease is still on the
router, it comes back at the next poll.

## Problems

- **An address in use by two devices** at once: both seen with it in the last half hour, each at
  its current address. A client a device still lists with an address nothing has confirmed
  lately doesn't count.
- **A fixed address inside a DHCP pool**: a managed device or a reservation kept in MikroMan
  that the pool could also hand out.
- **Overlapping subnets**, within a site or between sites.
- **A DHCP pool 90% or more used.**
- **A reservation that differs from its router.**

## IPv6

IPv6 subnets come from the same three places: managed routers' IPv6 addresses
(2001:db8:10::1/64 gives 2001:db8:10::/64), SNMP gateways' IPv6 addresses (the standard IP-MIB
address table), and **Add Subnet**, which takes a prefix from /16 to /126. Link-local addresses
(fe80::) never make a subnet and aren't listed: every interface has one. A unique local prefix
(fd00::/8) is private like RFC 1918 space; anything else is marked **Internet**.

An IPv6 subnet has far too many addresses to count the free ones, so its row says how many are in
use, and its page lists them:

- the gateway, and managed devices' own IPv6 addresses;
- **clients**: the IPv6 neighbours managed routers (`/ipv6 neighbor`) and SNMP gateways (the
  standard neighbour table) see, with their MACs, named from the Clients list where the MAC is
  known. One unseen for a day drops off;
- reservations, which take an IPv6 address too.

**Next free** is the first address from ::1 up that nothing uses, which is where fixed addresses
usually go. IPv6 clients mostly set their own addresses (SLAAC), so there are no DHCP pools or
static leases to show. Problems cover an address used by two devices at once. A /64 inside its
site's /56 or /48 is the usual plan, so nested IPv6 prefixes aren't flagged as overlapping.

Neighbours outside any IPv6 subnet are grouped by /64 under **Addresses Outside Any Subnet**.

