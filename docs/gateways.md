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
- **Interfaces**: each one's status (up, down, or turned off), speed, traffic in and out now, and
  errors. Click one for its traffic graph over 2 hours, 24 hours or 7 days. The busiest real port
  is shown first; shaping, loopback and tunnel pseudo-interfaces are listed but not chosen.
- **CPU and memory**, with a graph, and the load average, where the agent publishes them
  (UCD-SNMP, as Linux-based gateways do; otherwise CPU from HOST-RESOURCES). Memory counts
  buffers and cache as free, as Linux does.

Graphs fill in from the first two reads on. Vendor-specific data (firewall sessions, rule hits,
VPN tunnels, failover, temperatures) isn't in the standard MIBs, so it isn't shown; a UniFi gateway
publishes none of it over SNMP.
