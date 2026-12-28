# SNMP devices

[← Documentation index](README.md)

MikroMan reads other makes' devices over SNMP (read-only): a UniFi gateway or access
point, pfSense, OPNsense, a FortiGate, a Cisco switch, a UPS, plain Linux. They're listed with your
MikroTik devices under **Inventory → Devices**, in their own **SNMP-connected** group below the
MikroTik one, in the same card, with the columns SNMP gives: role, make and model, address, site,
CPU, memory and uptime.

For UniFi gear, adding the [UniFi console](unifi.md) brings in every device it has adopted, with
ports, radios and clients; SNMP can still add interfaces, graphs and sensors.

## Adding one

**Add device → SNMP device** (a site's admin): pick its **role**, its site, address and SNMP
login (v2c community, or v3 user and keys). **Test** reads it once without saving. Its role decides
what it does and where it's listed:

| Role | Listed under | What MikroMan does with it |
|---|---|---|
| **Gateway** | Gateways | The site's way out: the **Internet** cloud above it on the [topology map](topology.md), its WAN and ISP, and the end of the [client's connection path](clients.md#where-the-data-comes-from). Its ARP table fills in client IP addresses and its subnets go to [IPAM](ipam.md). |
| **Switch** | Switches | Monitored. A layer 3 switch's ARP table fills in client IPs and its subnets go to IPAM. |
| **Access point** | Wireless APs | Monitored. |
| **Other** | All Devices | Monitored: a UPS, server, printer or anything else. |

Every role is monitored, named and given its role's icon on the topology map, can be placed on a
[floor plan](sites.md), and raises the usual **device offline** and **back online** alerts when it
stops or starts answering. Only a gateway gets the internet above it, so an access point that keeps
a vendor's dummy address on its own bridge (a Grandstream's 2.2.2.2) isn't taken for a WAN.

**From Discovered Devices.** A MikroTik neighbour that has no RouterOS API, such as a switch
running SwOS, can't be adopted, but it can be read over SNMP: **Add over SNMP** on its row opens
this form with its name and address filled in, as a switch. Once added, the row is marked
**SNMP** and **Hide duplicates** hides it, as it does devices already managed over the API.

A device that serves several sites (one firewall for several sites' VLANs) is added on each site,
so each site's clients get their IPs; it's listed once, with its sites, read once, and its role is
the same in all of them. Installs from before roles had only gateways, so their devices start as
gateways.

## Its page

Click a device's row, or double-click it on the topology map, for its page. Every five minutes
MikroMan reads what it says about itself over standard SNMP, the same on any brand:

- **System**: its name, description (model and software), location, contact and uptime.
- **Make and model**: the maker, from the number every SNMP agent reports for it (sysObjectID),
  or from the description where the device runs a stock Linux or BSD agent (pfSense, OPNsense,
  UniFi). Where the agent has ENTITY-MIB, as most firewalls and enterprise devices do, also the
  model, serial number and software version.
- **Interfaces**: each one's status (up, down, or turned off), speed, traffic in and out now, and
  errors. Click one for its traffic graph over 2 hours, 24 hours or 7 days. The busiest real port
  is shown first; shaping, loopback and tunnel pseudo-interfaces are listed but not chosen.
- **CPU and memory**, with a graph, and the load average, where the agent publishes them
  (UCD-SNMP, as Linux-based devices do; otherwise HOST-RESOURCES, as Windows, BSD and many
  appliances do; or, for a Huawei switch, Huawei's own MIB, averaged over the boards in a stack).
  Memory counts buffers and cache as free, as Linux does.
- **Temperatures and fans**, where the agent publishes them through UCD-SNMP's sensor tables (a
  UniFi gateway does), or each board's temperature on a Huawei switch. The three hottest sensors
  are shown; hover for all of them.

- **Wireless**, for a UniFi access point: its radios (band, channel, transmit power, clients, and
  how busy the channel is: with the radio's own traffic, other networks', and other interference),
  its SSIDs with their clients on each band, and a graph of its clients. These come from
  Ubiquiti's own MIB. The access point gives how many clients are on each SSID and band, not
  which ones. A 6 GHz radio reports itself as 5 GHz, so the band is told from its channel. The
  Devices list shows the client count in a **Clients** column.
- **Wireless**, for a Grandstream GWN access point: its radios (band, channel, transmit power,
  clients), its SSIDs with their clients on each band, a graph of its clients, and the clients
  themselves: name, MAC and IP address, SSID, band, signal, rates and how long each has been
  connected. These come from Grandstream's own MIB, which has no figures for how busy a channel
  is. A GWN access point answers as a plain Linux box, so MikroMan asks for its model
  to recognise it.

Graphs fill in from the first two reads on. A site's admin can **Read now**, **Edit** (role, name,
SNMP login) or **Remove** it there; client addresses it already filled in stay.

## On the map

Discovery hears an SNMP device as a neighbour: the neighbour whose address is one of the device's
own takes its name and its role's icon, and is shown even with **Network gear only** on. A name or
type you give the neighbour by hand still wins. The device's SNMP system name is used too, but
only when no other SNMP device in the site reports the same one: models that all call themselves
by their make (every Grandstream AP says "Grandstream") are known by address alone.

An SNMP device discovery doesn't put on the map is still drawn, on its own, with its role's icon
(#607). Discovery leaves out a neighbour it can't place: one a router hears on a VLAN or bridge
together with many others, say, since it can't tell which port that neighbour is cabled to. For a
switch that runs spanning tree, its links are drawn where
[spanning tree proves them](topology.md#spanning-tree) (#729). Otherwise, drag the device into place
and draw its links by hand. An SNMP device that's also managed as a MikroTik
device isn't drawn twice.

## Firewall API (OPNsense and pfSense)

Over SNMP, a firewall often gives MikroMan little or nothing of its clients: pfSense
doesn't publish its ARP table or DHCP leases over SNMP at all (#595). An OPNsense or pfSense
gateway can be read over its own API as well, from the **Firewall API** card on its page (site
admins). Its ARP table fills in the address of clients on every network it routes, including
VLANs no MikroTik sees, and its DHCP leases fill in the host names of clients that have none
yet. It's read only, with each SNMP read, every five minutes; **Test** reads it once without
saving. A failed API read shows on the card and doesn't stop the SNMP read, and the other way
round.

- **OPNsense** (23.1 or later; checked on 25.7): an API key and secret. Under **System → Access →
  Users**, make a user for MikroMan with the **Diagnostics: ARP Table** privilege, and
  for leases the one of the DHCP server you run: **Status: DHCP leases** (ISC DHCP),
  **Services: DHCP: Kea(v4)** (Kea) or **Services: Dnsmasq DNS/DHCP: Settings** (dnsmasq). Then
  create its API key (the key button on the user's row) and give the key and secret here.
  OPNsense has no read-only privilege for Kea's or dnsmasq's leases, so those two also allow
  changes, though MikroMan only reads. The address is the web interface's,
  `https://192.168.1.1` say.
- **pfSense 26.07 or later**: the built-in API, on port 8443 (`https://192.168.1.1:8443`), with a
  username and password; MikroMan logs in for each read. The port isn't covered by the
  anti-lockout rule, so add a firewall rule letting MikroMan reach it. Use an account
  without two-factor login.
- **pfSense REST API package**, for older pfSense: install `pfSense-pkg-RESTAPI`, turn on API key
  login under **System → REST API**, and give MikroMan a key that can read the ARP table
  and DHCP leases. Its makers put it in maintenance mode in October 2026, in favor of the
  built-in API above.

Keys, secrets and passwords are stored encrypted and never shown again. Changing the address,
the kind or turning off the certificate check needs them typed again, so a saved one is never
sent somewhere it wasn't saved for. A firewall's web interface usually has a self-signed
certificate: untick **Check the firewall's certificate** for it, on a network you trust.

An address filled in from the firewall is replaced when a MikroTik reports the client itself,
as with SNMP. A host name is only filled in where the client has none.

## Deeper support for your make and model

Firewall sessions, VPN tunnels, failover state and the like aren't in the standard MIBs: each maker
publishes them in its own. MikroMan reads the standard ones, and a maker's own data where
support for it has been built (so far, UniFi and Grandstream GWN access points' radios, SSIDs and clients, and a Huawei switch's CPU, memory and temperatures). That gets built one
make at a time, from what real boxes say. To ask for yours:

1. On the device's page, click **Save SNMP walk** (operators and admins).
   MikroMan reads everything the device publishes over SNMP, which takes up to two minutes, and
   saves it as a text file. Keep the page open meanwhile: the walk carries on in the background,
   so a reverse proxy that gives up sooner doesn't cut it short.
2. Read the file. IP and MAC addresses are replaced with documentation addresses (the same one each
   time, so tables still line up), also where a table is indexed by them, and the system name,
   contact, location, interface descriptions, serial numbers and community are removed, as are an access point's
   own name and its clients' host names in the makers' tables known to hold them. ARP and neighbour tables, routes, connections and the device's own
   address tables are left out altogether. Port names stay in. What's inside the maker's own tables, such as SSIDs,
   VPN user names or a list of clients by MAC, can't all be told apart from other data, so look for
   anything you'd rather not share.
3. Open an issue on
   [GitHub](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/new/choose), say
   what you'd like to see, and attach the file.

New makes are marked untested until someone running one confirms the numbers.
