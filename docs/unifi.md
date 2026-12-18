# UniFi consoles

[← Documentation index](README.md)

MikroTik Manager can read a UniFi network through its console's own API: the gateway, switches,
access points and other devices it has adopted, their ports and radios, the clients it sees, and
the site's networks, Wi-Fi and firewall. It's read-only apart from two actions, restarting a device
and power-cycling a PoE port, and those only when the console's key allows them.

This uses the console's local **Network API**, the one documented
under the console's own Integrations page. It isn't the cloud Site Manager API at unifi.ui.com, and
it doesn't log in as a user.

## Making a key

On the console, open the **Network** app, then **Settings → Control Plane → Integrations → Create
API Key**. Copy the key when it's shown: the console shows it only once.

The key does what the admin who made it can do:

- A key made by a **View Only** admin reads everything but can't restart devices or power-cycle
  ports. This is the safest choice if you only want to see your UniFi gear in MikroTik Manager.
- A key made by a full admin can do both actions as well.

A key made at unifi.ui.com (Site Manager) won't work: it has to come from the console.

## Adding a console

**Inventory → Devices → Add device → UniFi console** (a site's admin):

- **Site**: the MikroTik Manager site its devices and clients belong to.
- **Name**: what to call the console here.
- **Address**: `https://` and the console's address, with a port if it isn't 443, for example
  `https://192.168.1.1`.
- **API key**: the key from the step above. It's stored encrypted, like device passwords, and
  never shown again. To change it later, **Edit** the console and paste a new one; leave the box
  empty to keep the old one.
- **Check the certificate**: off by default, because consoles use a self-signed certificate. Turn
  it on only if you've given the console a certificate this server trusts.

**Test** checks the address and key without saving and shows the console's Network version. When
the console runs more than one UniFi site, pick which one; add the console again for each other
site you want.

Saving reads the console straight away. After that, MikroTik Manager reads its devices, their
statistics and its clients every minute, and the site's networks, Wi-Fi and firewall every five
minutes. **Read now** on the console's page reads it all at once.

## Where its devices show

Every adopted device is listed under **Inventory → Devices**, in its own **UniFi** group below the
MikroTik and SNMP ones, with its role, model, address, clients, CPU, memory, uptime and firmware.
The role comes from the console: **Gateway**, **Switch**, **Access point**, or **Other** for
anything else (a UPS, a PDU). Each role also shows under its own page in the menu (Gateways,
Switches, Wireless APs), as MikroTik and [SNMP devices](gateways.md) do.

A device you also read [over SNMP](gateways.md) is listed once, as its UniFi row, when the two
share an address (for a gateway, its WAN address counts). Its UniFi page links to the SNMP one for
interfaces, sensors and graphs.

### Offline devices and alerts

A device that's offline when the console is first read is shown in grey, with no alerts. Old
switches and APs that are still adopted but long unplugged stay quiet this way. Once it has been
online, it raises the usual **device offline** and **back online** alerts like any other device.

A device you also read over SNMP doesn't alert twice: its SNMP alerts are the ones you get.

If the console itself stops answering, you get one alert, and another when it's back. Its devices
keep showing what was last read.

## A device's page

Click a UniFi device for its page:

- **Device**: model, address, MAC address, firmware (and whether the console has an update for it),
  site.
- **Now**: uptime, CPU, memory, load, clients and, for a gateway, its uplink traffic. Consoles
  report the uplink traffic of a gateway only.
- **Where it connects**: the UniFi device it uplinks to, the UniFi devices connected to it, and
  any MikroTik device that sees it through neighbour discovery.
- **Ports**: a faceplate of its ports as the console last reported them, with link speed and PoE.
  Hover a port for its details.
- **Radios**, for an access point: band, Wi-Fi standard, channel, width, transmit power and retries.
- **Clients**: the clients connected to it, linked to their pages in MikroTik Manager.

## The console's page

Click the console's name above the UniFi group, or on a device's page, for the console's page:

- **Devices**: every device it has adopted.
- **Clients**: every client it sees, with a search.
- **Networks**: its networks and VLANs, its WANs and its VPN servers.
- **Wi-Fi**: its SSIDs, with security, bands and the network each one uses.
- **Firewall**: its zones, with the networks in each, and its firewall policies. Built-in policies
  are hidden until you tick **Show built-in policies**.

These are read-only. Change them on the console.

## Clients

Clients a UniFi console sees are matched to MikroTik Manager's clients by MAC address:

- A Wi-Fi client shows the UniFi access point it's on, and **Wi-Fi** as its port.
- A wired client on a UniFi switch shows that switch.
- A wired client the console only places on its gateway is behind something the console can't see
  (often a MikroTik switch), so it keeps the switch and port MikroTik Manager found.
- A client without an address or name gets the console's, marked **from UniFi**.

A client's page shows where the console sees it. Clients only a UniFi console sees, on no MikroTik
device, are counted at the top of **Clients** (**N more only UniFi sees**); the console's
**Clients** tab lists them.

## On the map

UniFi devices are drawn on the [topology map](topology.md) with a **UniFi** chip. One that
MikroTik neighbour discovery already drew (matched by MAC address, then address) takes over that
card; the others get cards of their own. A line labelled **UniFi uplink** joins each device to the
device it uplinks to, where discovery hasn't drawn that cable already. A UniFi gateway gets the
**Internet** cloud above it. Double-click a UniFi card for its page.

## Restart and PoE power-cycle

With a key that allows it, a site's admin or operator can:

- **Restart** a device that's online, from the button on its page.
- **Power-cycle** a PoE port that's supplying power: click the port on the faceplate.

Both ask first, and **Review changes** shows the exact request that would go to the console
without sending it. A key from a View Only admin gets a clear "not allowed" from the console.
Neither is a configuration change, so neither goes through [Change Guard](change-guard.md), the same
as restarting a MikroTik device or power-cycling one of its ports.

## What the API doesn't give

The console's Network API is narrower than its own web app. It has no:

- per-port VLANs, port profiles or neighbour (LLDP) tables,
- switch port for a wired client (only the device it's on),
- traffic history (only the rate now),
- way to change settings: MikroTik Manager doesn't configure UniFi gear.

For interfaces, traffic graphs and sensors, add the device [over SNMP](gateways.md) as well.
