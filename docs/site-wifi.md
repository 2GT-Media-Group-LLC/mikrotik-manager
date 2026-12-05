# Site Wi-Fi

**Wireless → Site Wi-Fi** keeps one list of SSIDs per site and writes it onto every access point
in that site. Each AP gets ordinary local SSIDs on its own radios, the same as if you had added
them under **Radios & SSIDs**. So the Wi-Fi keeps working when MikroTik Manager is down, and there's
no controller to set up or lose.

It does the job CAPsMAN is usually picked for (the same SSIDs everywhere, changed in one place)
without CAPsMAN's limits. CAPsMAN can't hand out a VLAN to an AP whose bridge filters VLANs, and
the wifi-qcom-ac package can't take one from a controller at all. If you'd rather have a real
controller, [CAPsMAN](capsman.md) is still there.

## Networks

Add the site's networks at the top of the page:

- **SSID** and **password** (8 to 63 characters).
- **Band:** both, 2.4 GHz only, or 5 GHz only. 6 GHz radios are left alone.
- **Security:** WPA2/WPA3, or WPA2 for older devices. Legacy wireless APs get WPA2 either way.
- **VLAN ID**, optional. Leave it empty and the SSID joins the AP's bridge untagged.

Saving changes the list only. Nothing reaches an AP until you apply.

## Access points

Below the list, every access point in the site is read live and shown with what applying would
do, per network and radio:

| Chip | Meaning |
|---|---|
| ok | The AP already has it, as set. |
| adds | A new SSID goes on that radio. |
| changes | MTM's own SSID differs (password, security, VLAN) and is brought in line. |
| takes over | The radio already broadcasts that SSID, made some other way. MTM takes it over and changes what differs. |
| can't | Not possible on this AP; open it to see why. |

Open an AP to see the exact list of changes, and anything to read first. **Apply to** one AP, or
**Apply to N access points** to go through all of them. Each AP is changed on its own under
[Change Guard](change-guard.md): an AP that stops answering after its change is put back, and the
rest wait. **Review changes** shows the writes for one AP without making them.

MTM marks the SSIDs it makes with the comment `mtm-site-wifi:<id>`. Removing a network from the
list and applying removes those SSIDs from the APs. A radio's own SSID (the radio interface
itself, not a virtual AP) is never removed, and SSIDs MTM didn't make are left alone unless one
has the same name as a network on the list.

## VLANs

How a network's VLAN gets onto an AP depends on its bridge:

- **VLAN filtering on** (the usual way to run VLANs on a MikroTik AP): the SSID's bridge port gets
  the VLAN as its PVID, and it's an untagged member of that VLAN in the bridge VLAN table. If the
  bridge has no row for the VLAN yet, MTM adds one, tagged on the ports already tagged in other
  VLANs (the uplink). The plan says which. The switch port the AP plugs into must carry that VLAN
  tagged as well.
- **VLAN filtering off**, wifi or legacy wireless package: the SSID tags its own traffic
  (`datapath.vlan-id` on wifi, `vlan-mode=use-tag` on legacy wireless), and the bridge passes it on
  tagged.
- **VLAN filtering off, wifi-qcom-ac package**: that package can't tag a VLAN on an SSID, so
  the network shows **can't** until VLAN filtering is on. MTM never turns VLAN filtering on by
  itself, because doing it on a live bridge can cut off the AP. Use the **Bridges** tab, which
  checks the ports first.

MTM also won't put a VLAN into a bridge VLAN row that covers several VLANs (such as `20-40`).
Split the row on the **VLANs** tab first.

## What it needs

- The AP is in a site and online.
- Its radios aren't provisioned by a CAPsMAN controller. A CAP's radios show **can't**.
- MTM can tell which bridge the Wi-Fi belongs in: the bridge the radios are in, or the AP's only
  bridge.
- Room on the radio. The wifi package allows a set number of SSIDs per radio (`max-interfaces`,
  often 9).
