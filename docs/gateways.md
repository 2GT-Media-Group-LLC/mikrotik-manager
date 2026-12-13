# Gateways

[← Documentation index](README.md)

**Inventory → Devices → Gateways** shows the routers and firewalls MikroTik Manager reads over SNMP
that aren't MikroTiks: a UniFi gateway, pfSense, OPNsense, a FortiGate, a Cisco, plain Linux. It
appears under **Devices** once one is set up.

A gateway is added as a **client IP source** on its site (**Sites → edit → Client IP sources**),
which already gives clients their IP addresses from its ARP table and
[IPAM](ipam.md) its subnets. One firewall serving several sites is a source on each, so each
site's clients get their IPs; it's still shown once here, with its sites, and read once. Every five minutes MikroTik Manager also reads what the gateway says
about itself over standard SNMP, the same on any brand:

- **System**: its name, description (model and software), location, contact and uptime.
- **Make and model**: the maker, from the number every SNMP agent reports for it (sysObjectID),
  or from the description where the gateway runs a stock Linux or BSD agent (pfSense, OPNsense,
  UniFi). Where the agent has ENTITY-MIB, as most firewalls and enterprise routers do, also the
  model, serial number and software version.
- **Interfaces**: each one's status (up, down, or turned off), speed, traffic in and out now, and
  errors. Click one for its traffic graph over 2 hours, 24 hours or 7 days. The busiest real port
  is shown first; shaping, loopback and tunnel pseudo-interfaces are listed but not chosen.
- **CPU and memory**, with a graph, and the load average, where the agent publishes them
  (UCD-SNMP, as Linux-based gateways do; otherwise HOST-RESOURCES, as Windows, BSD and many
  appliances do). Memory counts buffers and cache as free, as Linux does.
- **Temperatures and fans**, where the agent publishes them through UCD-SNMP's sensor tables (a
  UniFi gateway does). The three hottest sensors are shown; hover for all of them.

Graphs fill in from the first two reads on.

## Deeper support for your make and model

Firewall sessions, VPN tunnels, failover state and the like aren't in the standard MIBs: each maker
publishes them in its own. MikroTik Manager reads only the standard ones so far, and support for a
maker's own data gets built one make at a time, from what real boxes say. To ask for yours:

1. On **Gateways**, click **Save SNMP walk** on the gateway (operators and admins). MikroTik
   Manager reads everything the gateway publishes over SNMP, which takes up to two minutes, and
   saves it as a text file.
2. Read the file. IP and MAC addresses are replaced with documentation addresses (the same one each
   time, so tables still line up), and the system name, contact, location, interface descriptions
   and community are removed. ARP and neighbour tables, routes, connections and the gateway's own
   address tables are left out altogether. Names inside the maker's own tables, such as VPN user
   names, can't all be told apart from other data, so look for anything you'd rather not share.
3. Open an issue on
   [GitHub](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/new/choose), say
   what you'd like to see, and attach the file.

New makes are marked untested until someone running one confirms the numbers.
