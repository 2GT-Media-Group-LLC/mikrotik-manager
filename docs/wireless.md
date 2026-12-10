# Wireless

Expand **Connectivity → Wireless** in the sidebar for **Overview**, **Radios & SSIDs**,
[Site Wi-Fi](site-wifi.md), and **Guest WiFi**.

Outdoor PTP/PtMP bridges and CPE can use the **Wireless Systems** device category.
The [antenna aligner](antenna-aligner.md) is available only on Wireless Systems devices;
these radios also remain visible in the shared Wireless management pages.

Radios, SSIDs, RF health and guest access. Both the RouterOS 7 `wifi` package and the legacy
`wlan` package are supported; the platform detects which a device uses.

**Which devices count.** The wireless pages cover any device with radios of its own,
whatever type it was added as. All-in-one routers such as the hAP ac² (RBD52G) are
usually added as routers, and they get their **Radios** tab, a place on the wireless
pages, and live radio stats like any access point. CAPsMAN controllers are covered too, but a
controller with no radios of its own isn't counted as an access point
([CAPsMAN](capsman.md)). The manager checks whether a device has radios when it first sees it,
and checks a device with none again about once a day and on a manual **Sync**, so CAPsMAN switched
on later is found. A check that times out, or that the device cuts off, isn't recorded, and a device
that had a role only loses it when two checks in a row agree. It looks in both places: radios under the
legacy package's `/interface/wireless`, or under `/interface/wifi`, which every RouterOS 7.13+
device has because CAPsMAN is built in. A device counts only if one of those lists
interfaces. Many RouterOS 6 routers have the legacy package and no radios, and a hAP ac² on the
legacy package lists nothing under `/interface/wifi`.

## Radios and SSIDs

**Wireless → Radios & SSIDs** manages wireless interfaces and security profiles: create, edit,
enable, disable and remove SSIDs, with WPA2 and WPA3 profiles. An SSID can be deployed across
many access points in one action rather than configured per device.

Each new SSID is a virtual one on a radio: pick the radio for one access point. For several,
choose which radios (every radio, 2.4 GHz or 5 GHz) and MTM puts the SSID on each matching radio
of every AP, skipping radios CAPsMAN provisions and radios in station mode.

Band, frequency, channel width, power and country belong to the radio, not the SSID: every SSID
on a radio shares them. RouterOS lets you set them on a virtual SSID and ignores them there, so
MTM offers them only when you edit the radio itself (on Radios & SSIDs, or **Configure** on the
device's **Radios** tab). There each list holds only values that package accepts, and on the
wifi package only what that radio's hardware can do:

| Setting | wifi package (RouterOS 7) | legacy wireless |
|---|---|---|
| Band | `2ghz-g/n/ax/be`, `5ghz-a/an/ac/ax/be`, `6ghz-ax/be` | `2ghz-b/g/n`, `2ghz-onlyn`, `5ghz-a/n/ac`, ... (same band as the card) |
| Width | 20, up to 40 (or 40 above/below), up to 80, up to 160 MHz | the same, with the extension channels named (`20/40mhz-XX`), plus 10 and 5 MHz |
| Frequency | empty for the radio to choose, one, or a list (`5180,5200`) | empty for auto, or one |
| TX power mode | none (only a power limit) | default, card rates, all rates fixed, manual table |
| Installation | indoor, outdoor | indoor, outdoor, any |
| Country | `United States` | `united states` (MTM fixes the case for you) |

"Up to" widths let a device that can't do the full width connect at its own. Older devices that
struggle with anything wider than 20 MHz are best served with 20 MHz on that radio; Site Wi-Fi
can set it for a whole site (see [Site Wi-Fi](site-wifi.md#radio-settings)).

The form shows what the radio is *set* to. Where nothing is set (the wifi package's default is
the widest width and newest standard the radio has), it says so, with what the radio is
running at now. EAP authentication needs a RADIUS server, which this form has no place for, so
it's offered only on an SSID that already uses it.

A device's own **Radios** tab shows the same interfaces with live channel, connected client
count and signal distribution for that device alone.

Disabling a wireless interface, with the power button or by ticking **Disabled** when editing
it, asks first, naming the SSID: its clients will be disconnected, and if the device is managed
over that wireless link the manager may lose contact (#294). Enabling one doesn't ask.

## RF Health

**Wireless → Overview** aggregates the fleet:

- **Channel usage** across 2.4, 5 and 6 GHz, with co-channel overlap highlighted. Overlap is
  only counted between radios that can hear each other: each CAPsMAN controller's radios are
  one location, and each site's standalone APs are another. The dashboard's **co-channel
  overlap** warning uses the same analysis.
- **AP deployment density** — client count plotted against signal, so an AP serving many
  clients at poor signal is visible as a cluster in the wrong corner.
- **TX-retry histogram**, derived from per-client CCQ. Only a legacy `wireless` radio that
  isn't managed by CAPsMAN reports CCQ. `wifi` (Wi-Fi 6/7) radios don't, and a legacy radio
  under CAPsMAN doesn't either: its clients show only in the controller's
  `/caps-man registration-table`, which has no CCQ (#470). With no CCQ to read, the panel
  says so rather than showing an empty chart.
- **DHCP Pool Usage**: how full each address pool is (see
  [DHCP](network-services.md#dhcp)). It replaced the log-derived "WiFi Connectivity Success"
  funnel, which counted ordinary disconnects as failures (#156). An exhausted pool is the
  quiet failure worth watching: clients connect and get no address.

## Signal quality

Bands are **−70 / −55 / −45 dBm**:

| Band | Range |
|---|---|
| Poor | below −70 |
| Fair | −70 to −55 |
| Good | −55 to −45 |
| Excellent | above −45 |

An average phone drops off a network around −75 dBm and −85 is effectively the noise floor, so
the Poor band is genuinely poor rather than merely unimpressive.

Dedicated point-to-point radios — SXTsq, GrooveA and similar — run normally at around −80 dBm
and will read Poor here. One scale cannot serve both jobs.

## Rogue and neighbour APs

Scan results are stored and cross-referenced against your own SSIDs and radio MACs. A foreign
BSSID broadcasting one of your SSIDs is flagged as an evil twin. The flags are grouped by SSID,
since one access point often broadcasts an SSID from several BSSIDs.

If you broadcast the same SSIDs from access points MikroTik Manager doesn't manage (UniFi next to
your MikroTiks, say), an operator can click **Trust SSID** on that group. Foreign access points on
that SSID are then listed under **trusted SSIDs**, in that site only, instead of as rogues.
**Untrust** flags them again. Trusting an SSID means a real evil twin on it isn't flagged either,
but a copy of one of your MikroTik access points' own addresses always is.

Scans run on demand or on a schedule; spectral scans are configured per radio.

With the newer **wifi** package a network's security shows its authentication types (for example
`wpa2-psk,wpa3-psk`). The older **wireless** package only says whether a network is encrypted,
so its networks show **secured** or **open**.

Some routers on the older package leave that flag out of the scan's API reply: a hAP ac² returns
address, channel, SSID, signal, noise and SNR, and nothing about privacy (#295), though the same
scan in the terminal has it. On those, MikroTik Manager runs the scan as a script, as the
terminal would, and reads the flag from its output; once a router is known to need this, later
scans go straight to the script. The first scan of such a router after the manager starts runs
twice, and a scan briefly takes the radio off its clients, as any scan on the older package does.

Where even that doesn't work (RouterOS 6, which can't return a script's output over the API, or
an API user without permission to run scripts), networks show **unknown**, with an explanation
on hover, rather than being guessed open or protected; betas before 0.73.0 showed them as open,
which was wrong.

The backend log notes, for every scan, which path it took and which fields came back, names
only (`[ap-scan] <device> <radio> (legacy wireless…): 179 rows, fields: …`), so a report like
this can be settled from one line.

A scan takes the radio off its channel: its clients drop for a few seconds, and so does the
radio's own link if it is itself connected to another access point (a wireless link, say). Avoid
scanning a radio the manager reaches the device through.

## CAPsMAN

Centrally provisioned access points are modelled separately — see [CAPsMAN](capsman.md).
**Set up CAPsMAN** makes a device a controller with one SSID; see
[Set up CAPsMAN](capsman.md#set-up-capsman).

## Guest WiFi

**Wireless → Guest WiFi** builds a captive portal in one pass: a guest SSID on every radio (or,
on a CAPsMAN controller, on every AP that joins it),
VLAN segregation, an address pool, DHCP, a hotspot profile, a bandwidth-limited user profile
and optionally NAT.

On an access point whose radios a CAPsMAN controller provisions (including a legacy CAP), the
guest SSID isn't added to those radios, since the controller owns their SSIDs: the setup skips
them and says so, or stops if every radio is the controller's.

### Guest SSID through CAPsMAN

On a CAPsMAN controller, **Guest SSID on every CAPsMAN AP** serves the guest network through the
controller instead (from [@ronchan44](https://github.com/ronchan44)'s #517): it adds a guest configuration,
`mtm-guest-<name>`, as a second SSID on the controller's provisioning rules (the ones
[Set up CAPsMAN](capsman.md#set-up-capsman) made, or every enabled rule when there are none of
those), so every AP that joins broadcasts it, and the portal runs on the controller.

- **Legacy CAPsMAN** (`/caps-man`): the APs send guest traffic back to the controller, into a
  guest bridge of its own (`<name>-br`), where the portal runs. Guests are kept apart without any
  VLANs. Radios that have already joined are provisioned again, so their clients reconnect.
- **Wifi CAPsMAN** (`/interface/wifi`) can't send traffic back to the controller, so the guest SSID
  needs a VLAN: the APs put guests on that VLAN of their bridge, the controller gets a VLAN
  interface for the portal, and guests can't reach each other. Every switch between the APs and
  the controller must carry the VLAN tagged. APs that have joined take the guest SSID when they
  next connect.

**Remove** on a guest network takes its guest SSID with it: the CAPsMAN configuration (off the
rules first), or the virtual APs the setup put on the device's own radios.

### Login page

Each portal has a **Login page** choice: **RouterOS default**, or **MikroTik Manager**'s, a clean
page that asks for the voucher code (with a link for a user name and password) and works in light
and dark mode, with status and logout pages to match. MikroTik Manager's pages are a copy of the
router's own page directory, `mtm-hotspot` (in `flash` on routers that have it), with only the
login, status and logout pages replaced, so CHAP logins, redirects and the rest keep working. The
profile's `html-directory-override` points at the copy; switching back clears it.

It also provides batch vouchers with printable sheets, a live guests-online table, and a walled
garden editor.

Because it writes across several subsystems at once, review the summary step before applying.
