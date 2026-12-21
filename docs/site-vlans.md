# Site VLANs

**Connectivity → Network Services → Site VLANs** keeps one list of VLAN IDs and names per site,
shows which of the site's devices have each one, and puts them on a device's bridge with the
same name everywhere (#662). It works on routers, switches and access points alike: anything
with a bridge.

MikroMan doesn't take over the devices' VLANs. The list is a reference you deploy from, one
device at a time, and every deploy shows exactly what it will change first. Devices keep their
VLANs if you remove one from the list.

## The list

Choose the site at the top of the page if you're looking at all sites. Then:

- **Add VLAN**: an ID from 1 to 4094, a name, and a description if you like. Each ID appears
  once per site.
- **Copy from Site**: take some or all of another site's VLANs. Tick **Use the other site's
  name where they differ** to rename the ones you already have.
- **Suggestions**: under the list are the VLANs the site already uses but the list doesn't
  have, from [IPAM](ipam.md) subnets, [Site Wi-Fi](site-wifi.md) networks and the devices'
  bridge VLANs. Select one to add it, or **Add the N named ones** to take every one that comes
  with a name. VLAN 1, the bridge default, isn't suggested.

Anyone who can see the site can read the list. Changing it, and deploying, needs the
operator role on the site.

## Which devices have them

**Devices** lists the site's devices with a column per VLAN in the list, from each device's
last poll:

| Mark | Meaning |
|---|---|
| ✓ | The VLAN is on the device's bridge, with the site's name |
| ≠ | It's there under another name (hover to see it) |
| ? | It's there with no name |
| — | It isn't there |

A VLAN's name on a device is the comment on its bridge VLAN entry, the same name the device's
**VLANs** tab shows. **Not in the List** shows VLANs the device has that the list doesn't; select
one to add it.

## Deploying to a device

Select **Deploy…** on a device's row. MikroMan reads the device live and shows:

- **VLANs**: the ones not yet right on this device are ticked. A tick mark next to a VLAN
  means it's already there with the right name.
- **Bridge**: the bridge with VLAN filtering on, or the device's only bridge. If there are
  several, choose one.
- **Tagged on**: the ports each VLAN is tagged on. It starts with the device's trunks: the
  ports (the bridge itself included) that every existing VLAN is tagged on.
- **Access ports**: ports to make untagged members of the VLAN. An access port's PVID changes
  to the VLAN, and it's taken out of the untagged ports of whatever VLAN it was in before. A
  port can be an access port in one VLAN only, and can't be tagged and untagged in the same one.
- **What changes**: per VLAN, *Added*, the name and ports it gets, or nothing to do.

Then **Deploy**, or **Review changes** to see each command first. Deploying runs under
[Change Guard](change-guard.md), so a change that cuts MikroMan off from the device is undone.

What a deploy changes, and what it leaves alone:

- A VLAN that isn't on the bridge is added, named, on the ports you chose.
- A VLAN that's already there gets the site's name and the ports you added. Ports it's already
  on stay; deploying never takes a VLAN off a port, apart from moving an access port.
- A VLAN that shares an entry with others (`vlan-ids=10,20,30`) keeps that entry: it's left
  as it is, and isn't renamed, since the name would apply to all of them. If you chose ports
  for it, split the entry on the device's **VLANs** tab first.
- VLAN entries RouterOS makes by itself ("added by pvid") are left alone.
- Bridge VLAN filtering isn't turned on for you. If it's off, the deploy warns that the VLANs
  do nothing until it's on (the device's **Bridges** tab).
- Nothing else changes: no VLAN interfaces, addresses, DHCP or firewall rules.

Repeat the deploy on each device that should have the VLANs. Deploying a VLAN that's already
right does nothing.

## Copying from one device

To copy every bridge VLAN from one device to another as it is, use **Copy Bridge VLANs** on the
target device's **VLANs** tab (see [Devices](devices.md)). It works between any two devices with
bridge VLANs, whatever their type.
