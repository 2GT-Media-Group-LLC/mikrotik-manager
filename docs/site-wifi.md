# Site Wi-Fi

**Connectivity → Wireless → Site Wi-Fi** keeps one list of SSIDs per site and writes
it onto every access point in that site. Each AP gets ordinary local SSIDs on its
own radios, as if you had added them under **Radios & SSIDs**. The Wi-Fi keeps
working when MikroMan is down, and there's no controller to set up or lose.

It does the job CAPsMAN is usually picked for (the same SSIDs everywhere, changed in one place)
without CAPsMAN's limits. CAPsMAN can't hand out a VLAN to an AP whose bridge filters VLANs, and
the wifi-qcom-ac package can't take one from a controller at all. If you'd rather have a real
controller, [CAPsMAN](capsman.md) is still there.

## Networks

Add the site's networks at the top of the page:

- **SSID** and **password** (8 to 63 characters).
- **Band:** both, 2.4 GHz only, or 5 GHz only. 6 GHz radios are left alone.
- **Security:** one of these. The cipher is AES (CCMP); WPA and WPA/WPA2 add TKIP for old
  devices (see [Advanced](#advanced)).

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
lets you set a width on a virtual SSID, but ignores it. So MikroMan sets the width on each AP radio
that carries one of the site's networks, and it changes every SSID on that radio, including ones
MikroMan didn't make. Changing it restarts the radio, so its clients drop for a moment and reconnect.

Some older devices won't connect, or keep dropping off, on anything wider than 20 MHz. 20 MHz on
2.4 GHz is also the usual advice where there are other networks nearby.

A width a radio can't do (160 MHz on many 5 GHz radios) is left as it is, with a note. On legacy
wireless 80 MHz is the most MikroMan sets. Like the networks, saving the radio settings changes nothing
until you apply.

**2.4 GHz channel.** **Spread the APs over 1, 6 and 11** puts each AP's 2.4 GHz radio on one of the
three channels that don't overlap, in turn, with the site's APs in name order: the first AP gets 1,
the second 6, the third 11, the fourth 1 again. **Leave as it is** doesn't touch the channel.

**Avoid radar (DFS) channels** sets the 5 GHz radios to skip DFS channels
(`skip-dfs-channels=all`). A radio on a DFS channel has to move when it hears radar, and goes
quiet for a minute while it checks the new one. RouterOS still picks the channel, from those the
country allows. A radio set to DFS channels only is left as it is, with a note, since skipping
them would leave it none. Turning the box off later leaves the radios as they are.

The width and channel settings for one radio go in one write, so its clients drop only once.

## The radios' own SSID

Every radio has one SSID of its own, set on the radio interface itself: on a new or reset AP, the
factory one. The site's networks go beside it as virtual SSIDs, so the factory SSID stays on the
air. Under **Radios' Own SSID**, choose a network per band to put it on the radio itself instead.
**Leave as it is**, the default, doesn't touch it.

With a network chosen, applying does this on each AP:

- The radio stops broadcasting the SSID it had and broadcasts the chosen network, with its
  password, security and VLAN. **Devices on the old SSID drop**, and can't come back unless they
  know the new one. The AP's row names both SSIDs and how many devices are on the old one, and
  applying asks first.
- If the network was there as a virtual SSID, that one is removed, so it isn't on the air twice.
  The other networks stay virtual.
- What the radio had (SSID, password, security, VLAN and bridge port settings) is recorded before
  anything is written. The record is encrypted, like the passwords MikroMan keeps for your devices,
  and is part of its [backups](platform-backup.md).
- A radio that is switched off stays off.

### Putting it back

The next apply gives a radio its recorded settings back when:

- the band goes back to **Leave as it is**,
- the network is taken off the list, or moved to the other band only,
- you tick **Keep this access point's own SSIDs on its radios** in the AP's row, which leaves that
  AP out, or
- the AP moves to a site that hasn't chosen a network for its radios.

If the network is still on the list, it goes back beside the radio's own SSID as a virtual one. The
factory SSID of many APs has no password: the AP's row says so before you put one of those back on
the air. If the SSID the radio had is now one of the site's networks itself, that network goes on
the radio instead.

A radio you change by hand afterwards is yours: clear its Site Wi-Fi comment
(`mtm-site-wifi:...`) and MikroMan won't write the old settings over it. Deleting an AP from MikroMan
deletes its record too, so put its SSID back first if you want it.

### When it can't

MikroMan leaves the radio's own SSID alone, says why in the AP's row, and puts the network beside it as a
virtual SSID, when:

- a CAPsMAN controller provisions the radio, or a station (an uplink to another AP) or WDS runs
  on it,
- MikroMan reaches the AP through that radio, or can't tell which way it reaches it,
- another device MikroMan manages is connected through that SSID, such as an AP with a wireless uplink,
- the radio isn't in the AP's bridge, or carries another MikroMan's SSID, or
- its password can't be read, so it couldn't be put back. The AP's login needs the `sensitive`
  policy.

## Roaming

Without a controller, APs can't hand a client to each other. RouterOS does fast roaming
(802.11r) and the 802.11k/v "move to that AP" hints only between APs one router manages, which
is CAPsMAN (see [CAPsMAN](capsman.md#roaming-between-aps)). Its automatic neighbour lists cover
only the AP's own radios. Clients still roam by themselves, with a full reconnect that usually
takes under a second. These settings help them do it sooner:

| Setting | What it does |
|---|---|
| **Disconnect clients with a weak signal** | One access-list rule per network on each AP: clients above the signal (-65 to -80 dBm) are accepted, and one whose signal then stays below it for 10 seconds is disconnected, so it can join a nearer AP. A client that matches no rule connects as usual, so a client that can only hear one AP joins it again and stays: it's never locked out. |
| **Band steering** | On networks broadcast on both bands, the 2.4 GHz SSIDs wait before answering a dual-band client (`steering.2g-probe-delay`), so it finds 5 GHz first. Turning it off takes it off the site's SSIDs again. |

Both are on the wifi package only. Legacy wireless APs get a note instead.

The weak-signal rules carry the comment `mtm-site-wifi-roam:<install>:<network>`. They go at the
end of the AP's access list, after its own rules, so a rule of yours that matches a client first
decides for it. A rule you add by hand later goes after MikroMan's, and the next Apply moves MikroMan's back
to the end. A network taken off the list, or the setting turned off, removes its rule.

A good start is **Below -75 dBm** and the 2.4 GHz spread. If clients still cling to a far AP,
try -70 dBm. Going higher than that can disconnect clients that are only in reach of one AP
more often than it helps.

## Advanced

Both settings are off unless you choose them, because each one keeps some devices off the network
with nothing in the log. [Config Health](change-guard.md#wi-fi-checks) flags them on access points
Site Wi-Fi doesn't manage too.

| Setting | Off (the default) | On |
|---|---|---|
| **Offer fast roaming (802.11r)** | `security.ft=no` on the site's SSIDs, also where it was set by hand or left from a CAPsMAN trial. Applying shows "fast roaming on → off" for those | `security.ft=yes` on the site's SSIDs. Without CAPsMAN it only speeds up a move between one AP's own radios, never from one AP to the next, and some older devices (smart plugs, cameras) see it offered and never try to join |
| **Allow channels 169 to 177** (5.9 GHz) | 5 GHz radios that have these channels (in the US and Canada) get `channel.frequency=5180-5825`, or `5180-5240,5745-5825` with radar channels avoided, so RouterOS picks below 5.9 GHz | The list MikroMan set is removed, so the radio picks from every channel again |

Most phones and laptops can't use the 5.9 GHz channels. A radio choosing its own channel often
picks one because it looks empty, and then has no 5 GHz clients: everyone near it stays on
2.4 GHz. A channel list you set on a radio by hand is left alone; if it includes 5.9 GHz channels,
the AP's row says so. Both settings are on the wifi package only.

On **Security**, WPA and WPA/WPA2 are for old devices that can only do WPA, which means TKIP. They
set `security.encryption=ccmp,tkip` and `security.group-encryption=tkip` on the SSIDs (`tkip,aes-ccm`
and `tkip` on a legacy security profile); the other choices take TKIP off again. TKIP has been
broken for years and isn't part of Wi-Fi 4, 5 or 6: RouterOS warns that some devices may not work
on such an SSID, and offering WPA makes some older devices skip the network. So put WPA-only devices
on a network of their own and keep WPA2 for everything else. Applying shows "TKIP off → on" or
"TKIP on → off" for each SSID that changes.

## Access points

Below the list, every access point in the site is read live and shown with what applying would
do, per network and radio:

| Chip | Meaning |
|---|---|
| ok | The AP already has it, as set. |
| adds | A new SSID goes on that radio. |
| changes | MikroMan's own SSID differs (password, security, VLAN) and is brought in line. |
| takes over | The radio already broadcasts that SSID, made some other way. MikroMan takes it over and changes what differs. |
| replaces SSID | The network goes on the radio itself, instead of [the SSID there](#the-radios-own-ssid). |
| can't | Not possible on this AP; open it to see why. |

With a channel width set, each radio also shows a **width** chip: **ok**, **changes**, or **can't**.
An **own SSID** chip says a radio gets its own SSID back (**put back**), or can't give it up (**can't**).

Open an AP to see the exact list of changes, and anything to read first. **Apply to** one AP, or
**Apply to N access points** to go through all of them. Each AP is changed on its own under
[Change Guard](change-guard.md): an AP that stops answering after its change is put back, and the
rest wait. **Review changes** shows the writes for one AP without making them.

MikroMan marks the SSIDs it makes with the comment `mtm-site-wifi:<install>:<id>`: a mark of its own,
made once per MikroMan, and the network's number. Removing a network from the list and
applying removes those SSIDs from the APs. A radio's own SSID (the radio interface itself, not a
virtual AP) is never removed, only replaced when you [choose to](#the-radios-own-ssid), and SSIDs
MikroMan didn't make are left alone unless one has the same name as a network on the list.

### More than one MikroMan

Two MikroMans can reach the same access points: a test install next to the real one, say.
Each looks after only the SSIDs with its own mark. Another one's SSIDs are never changed, taken
over or removed; the AP says **belongs to another MikroMan: left alone**. If both have a
network with the same name, the second one's shows **can't** on that radio rather than taking the
SSID over or adding a second copy. To move an SSID from one MikroMan to the other, remove
the network in the first and apply, or clear the SSID's comment in WinBox, then apply in the
second.

Before 1.2.0-beta.21 the comment was `mtm-site-wifi:<id>`, without the install. An SSID with one of
those is taken as this install's when the number is one of the site's networks, and its comment is
brought up to date on the next apply. One whose number isn't on the list is left alone with a
note, as it may be another MikroMan's: remove it by hand if it's a leftover. Until then
two installs with networks of the same number could still claim each other's SSIDs, so apply in
the install that should own them first. Legacy security profiles are renamed the same way
(`mtm-site-wifi-<install>-<id>`).

## VLANs

How a network's VLAN gets onto an AP depends on its bridge:

- **VLAN filtering on** (the usual way to run VLANs on a MikroTik AP): the SSID's bridge port gets
  the VLAN as its PVID, and it's an untagged member of that VLAN in the bridge VLAN table. If the
  bridge has no row for the VLAN yet, MikroMan adds one, tagged on the ports already tagged in other
  VLANs (the uplink). The plan says which. The switch port the AP plugs into must carry that VLAN
  tagged as well.
- **VLAN filtering off**, wifi or legacy wireless package: the SSID tags its own traffic
  (`datapath.vlan-id` on wifi, `vlan-mode=use-tag` on legacy wireless), and the bridge passes it on
  tagged.
- **VLAN filtering off, wifi-qcom-ac package**: that package can't tag a VLAN on an SSID, so
  the network shows **can't** until VLAN filtering is on. MikroMan never turns VLAN filtering on by
  itself, because doing it on a live bridge can cut off the AP. Use the **Bridges** tab, which
  checks the ports first.

MikroMan also won't put a VLAN into a bridge VLAN row that covers several VLANs (such as `20-40`).
Split the row on the **VLANs** tab first.

## What it needs

- The AP is in a site and online.
- Its radios aren't provisioned by a CAPsMAN controller. A CAP's radios show **can't**.
- MikroMan can tell which bridge the Wi-Fi belongs in: the bridge the radios are in, or the AP's only
  bridge.
- Room on the radio. The wifi package allows a set number of SSIDs per radio (`max-interfaces`,
  often 9).
