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
- **Security:** one of these. The cipher is AES (CCMP) for all of them.

  | Choice | Who can join |
  |---|---|
  | WPA | Only devices too old for WPA2. Weak: use it only for a device that can't do better, ideally on a VLAN of its own. |
  | WPA/WPA2 | Old WPA-only devices next to newer ones. The WPA side is still weak. |
  | WPA2 | Nearly everything. |
  | WPA2/WPA3 | WPA3 for devices that do it, WPA2 for the rest. The default. |
  | WPA3 | Only devices that do WPA3. |

  Legacy wireless APs have no WPA3: WPA2/WPA3 goes on them as WPA2, and a WPA3 network shows
  **can't** on them.
- **VLAN ID**, optional. Leave it empty and the SSID joins the AP's bridge untagged.

Saving changes the list only. Nothing reaches an AP until you apply.

## Radio settings

**Channel width** is set per band: 2.4 GHz (20 or 20/40 MHz) and 5 GHz (20, 20/40, 20/40/80 or
20/40/80/160 MHz). **Leave as it is**, the default, doesn't touch the radios.

Width belongs to the radio, not to an SSID: every SSID on a radio shares its channel. RouterOS
lets you set a width on a virtual SSID, but ignores it. So MTM sets the width on each AP radio
that carries one of the site's networks, and it changes every SSID on that radio, including ones
MTM didn't make. Changing it restarts the radio, so its clients drop for a moment and reconnect.

Some older devices won't connect, or keep dropping off, on anything wider than 20 MHz. 20 MHz on
2.4 GHz is also the usual advice where there are other networks nearby.

A width a radio can't do (160 MHz on many 5 GHz radios) is left as it is, with a note. On legacy
wireless 80 MHz is the most MTM sets. Like the networks, saving the radio settings changes nothing
until you apply.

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

With a channel width set, each radio also shows a **width** chip: **ok**, **changes**, or **can't**.

Open an AP to see the exact list of changes, and anything to read first. **Apply to** one AP, or
**Apply to N access points** to go through all of them. Each AP is changed on its own under
[Change Guard](change-guard.md): an AP that stops answering after its change is put back, and the
rest wait. **Review changes** shows the writes for one AP without making them.

MTM marks the SSIDs it makes with the comment `mtm-site-wifi:<install>:<id>`: a mark of its own,
made once per MikroTik Manager, and the network's number. Removing a network from the list and
applying removes those SSIDs from the APs. A radio's own SSID (the radio interface itself, not a
virtual AP) is never removed, and SSIDs MTM didn't make are left alone unless one has the same
name as a network on the list.

### More than one MikroTik Manager

Two MikroTik Managers can reach the same access points: a test install next to the real one, say.
Each looks after only the SSIDs with its own mark. Another one's SSIDs are never changed, taken
over or removed; the AP says **belongs to another MikroTik Manager: left alone**. If both have a
network with the same name, the second one's shows **can't** on that radio rather than taking the
SSID over or adding a second copy. To move an SSID from one MikroTik Manager to the other, remove
the network in the first and apply, or clear the SSID's comment in WinBox, then apply in the
second.

Before 1.2.0-beta.21 the comment was `mtm-site-wifi:<id>`, without the install. An SSID with one of
those is taken as this install's when the number is one of the site's networks, and its comment is
brought up to date on the next apply. One whose number isn't on the list is left alone with a
note, as it may be another MikroTik Manager's: remove it by hand if it's a leftover. Until then
two installs with networks of the same number could still claim each other's SSIDs, so apply in
the install that should own them first. Legacy security profiles are renamed the same way
(`mtm-site-wifi-<install>-<id>`).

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
