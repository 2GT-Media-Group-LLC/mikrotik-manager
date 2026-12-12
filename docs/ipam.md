# IPAM

**Inventory → IPAM** shows every IPv4 subnet MikroTik Manager can see, what's in use in each, what's
free, and the addresses reserved for particular devices. IPv6 comes later.

## Where subnets come from

You don't have to enter anything to start. Subnets come from three places, merged by site:

- **Managed routers.** Each address on a MikroTik interface (192.168.88.1/24 on a bridge) gives its
  subnet (192.168.88.0/24).
- **SNMP gateways.** When a third-party router or firewall is set up as a client IP source for a site
  (**Sites → edit → Client IP sources**), MikroTik Manager also reads its own addresses from the
  standard SNMP address table. Any brand that answers standard SNMP works: UniFi, pfSense, OPNsense,
  Fortinet, Cisco, plain Linux. Its address on a subnet is taken as that subnet's gateway.
- **Added by hand.** **Add Subnet** for a network MikroTik Manager can't read.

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
- The address list: the gateway, managed devices, clients (with the device that saw them and when),
  and reservations. **In use**, **Reserved** and **Problems** narrow it down.

Clients are counted from the last day; network gear's own MAC addresses are left out, as on the
Clients page.

## Reservations

A reservation keeps an address for one device.

- **Static DHCP leases** on managed routers are copied in automatically on every client poll, marked
  with the router and DHCP server. MikroTik Manager keeps its copy even if the lease changes or is
  removed on the router, and shows the difference: **Gone from the router**, or the router now giving
  the address to another MAC. **Accept** takes the router's MAC and name into the copy.
- **Reserve** keeps an address in MikroTik Manager, with a MAC, name and note, for a printer or
  camera with a fixed address, or any address on a network MikroTik Manager doesn't run DHCP for.
  Where a DHCP pool on a managed router covers the subnet, it can also make the static lease there.

Deleting a copied static lease removes only MikroTik Manager's copy: while the lease is still on the
router, it comes back at the next poll.

## Problems

- **An address in use by two devices** at once (seen in the last half hour).
- **A fixed address inside a DHCP pool**: a managed device or a reservation kept in MikroTik Manager
  that the pool could also hand out.
- **Overlapping subnets**, within a site or between sites.
- **A DHCP pool 90% or more used.**
- **A reservation that differs from its router.**
