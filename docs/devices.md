# Devices

Open **Inventory → Devices** to see your devices. If Devices expands into type shortcuts,
choose **All Devices** for the full list in the current site or group. This guide covers
getting devices in, the tabs on a device, and actions that write to hardware.

## Adding devices

Use **Wireless Systems** for outdoor PTP/PtMP bridges, antennas and CPE. It has a
dedicated device filter and an **Antenna Aligner** tab for watching both ends of
a link. Existing devices can be reclassified in Edit Device. See the
[antenna aligner guide](antenna-aligner.md).

**Devices → Discover** finds MikroTik hardware your managed devices can already see, over
LLDP, CDP and MNDP. Each discovered device offers one button, **Adopt Device**, and the
platform decides what that means — a factory-default unit is configured first, an already
configured one is simply registered. See [Adopting devices](adoption.md).

**+ Add Device** is the manual route when discovery cannot see it: address, credentials, and
optionally a [credential preset](#device-credentials) so the same username and password are not
retyped per device.

**Connect Remote Site** adds a router behind NAT that the manager can't reach: it dials a managed
hub over WireGuard and is reached through it. See [Remote sites](remote-sites.md).

**Site** chooses the [site](sites.md) it joins: the one in view to begin with, or with a group in
view, that group's first site. A fleet-wide account can pick **New site…** to make one on the
spot, with a group (customer) for it, existing or new (#306). An install with one site shows
**Add it to a new site…** instead. A site made this way stays if the device then can't be added;
adding again with the same name finds it.

The address can be a LAN IP, a public IP, an IPv6 address, or a hostname (a local DNS name, or
a router's own `/ip cloud` DDNS name). Pasting a full URL like `https://203.0.113.5:8729/`
works too — the port is pulled out into the API Port field automatically. The same goes for an
address with a port sent through the API: it is used as the API port, and refused if a
different port is also given.

Leave **API Port** blank and the manager tries **API-SSL (8729) first**, falling back to the
plain API (8728) only if API-SSL isn't available (turned off, firewalled, or without a
certificate). If API-SSL answers but refuses the login, or presents a different certificate from
the one pinned, the manager stops there rather than trying the plain API. Before 1.0.1 both were
tried at once, which sent the password unencrypted even when API-SSL worked. A port you enter, or one in the credential preset, is used as
given. The plain API sends the login unencrypted on every poll, so a device that ended up on
8728 is listed on the [Security page](security.md#encrypted-management-api-ssl), where it
can be switched over. Choosing 8728 for a public address still shows a warning.

**Force add without checking connectivity** saves the device with unknown status without
connecting. If no API port was specified in the form, address, or credential preset, it
stores port `0` until a poll can connect: the poll tries API-SSL first, then the plain API
when API-SSL is unavailable, and saves the working port. An explicit API-SSL choice uses
its corresponding standard port instead. A specified port is kept as given. If **The API
isn't enabled on this device yet** is also ticked, the first poll uses SSH instead; later
polls retry the API as described below.

On the first successful connection, a **force-added** device's serial is checked before it is
collected. Failed polls leave it unknown and pending until it connects; polling statistics retain the
failure details. Manual sync and API checks are available after that first poll succeeds.
If it matches one device in the same site, the new record is removed when the
existing device is online. Otherwise the new connection settings are merged into the existing
record, preserving its history and combining tags; the new record is removed. A disabled
existing device stays disabled. Matches in another site, multiple matches, or conflicting
identity pins disable the new device and record an event for an administrator instead. If
the device does not report a serial, no duplicate can be identified this way.

When you enter a port, an **API-SSL (encrypted)** box appears under it. It is ticked for 8729
and clear for any other port. Tick it when api-ssl runs on another port: a port forwarded
through NAT to reach several devices behind one address, say, or a network where 8729 is
blocked (#257). The box is in Edit Device too. Before 0.46.0, any port other than 8729 was
taken to be the plain API, and the device logged TLS errors. Ports outside 1–65535 are
refused.

### Devices without the API enabled (SSH only)

Many fleets start with the RouterOS API services (`api`, `api-ssl`) turned off. Tick **The API
isn't enabled on this device yet** in Add Device, or put `yes` in the `ssh_only` column of a
[CSV import](#importing-from-csv) (#174).

Unless force add is selected, the manager tries the API briefly first, and if it answers, the device is added normally. If
it doesn't, the manager logs in over SSH instead. That reads the device's identity, model,
RouterOS version and serial number (the serial still catches duplicates), and pins its SSH host
key. The same login is used for SSH now and tried on the API later. A credential preset works
too: its SSH login is used, or its API login when it has no SSH one.
With force add, neither connection is checked until the first poll, which uses SSH.

The device is listed as **SSH ONLY** in the API column. Until the API is on:

- **These work:** bulk commands, command templates, the terminal, backups and config history.
  The manager checks over SSH every minute that the device is up. An outage alerts as usual,
  and the name, version and model stay current.
- **These wait for the API:** live status and graphs, clients, ports, VLANs and the other device
  tabs, firmware upgrades, and Change Guard. The device page shows only Overview and Config
  History, with a note explaining why.

To turn the API on, run a bulk command or template on these devices with **Change Guard
off**, since Change Guard needs the API itself. For example:

```
/ip service enable api-ssl
```

You can also create a separate user for the manager at the same time. If you do, set it as the
device's API login in Edit Device.

The manager tries the API every minute, or every 15 minutes after a refused login, so a wrong
password doesn't fill the router's log. Once the API answers, the device becomes an ordinary
one: API-SSL is preferred, its certificate is pinned, a full sync starts, and an event is
logged. **Check API** on the device page tries straight away and says why it failed, if it did.

### IPv6 addresses

Enter an IPv6 address with or without brackets: `2001:db8::1` and `[2001:db8::1]` both work,
and `[2001:db8::1]:8729` puts 8729 in the API Port field.

Reaching IPv6 devices is **off by default**, because it changes how Docker sets up the
host's networking. Turn it on only if you have devices you can reach only over IPv6.

**Before you turn it on**, check the host:

- **It has IPv6 itself.** If `curl -6 https://ipv6.google.com` fails on the host, the
  manager can't reach IPv6 devices either.
- **Docker 27 or later.** Check with `docker version`.
- **`accept_ra=2` on its network interface.** Docker enables IPv6 forwarding when it creates
  an IPv6 network, and most Linux distributions then stop accepting router advertisements.
  A host that gets its IPv6 address and default route automatically can lose its own IPv6
  connectivity. Setting `accept_ra` to 2 keeps it, for example for `eth0`:

  ```bash
  echo 'net.ipv6.conf.eth0.accept_ra = 2' | sudo tee /etc/sysctl.d/99-docker-ipv6.conf
  sudo sysctl --system
  ```

  Hosts with a static IPv6 address and gateway don't need this.

**To turn it on**, add this line to `.env` next to your compose file:

```bash
ENABLE_IPV6=true
```

then recreate the stack. Your data is kept, and the manager is down for about a minute:

```bash
docker compose down
docker compose up -d
```

With the pre-built images, add `-f docker-compose.ghcr.yml` to both commands.

To turn it off, remove the line and run the same two commands.

The web UI (nginx) and the backend listen on both IPv4 and IPv6 inside their containers
whenever the host's kernel has IPv6, whether or not this setting is on. With it on, they
accept IPv6 connections directly, including from a reverse proxy of your own. On a host
booted with IPv6 disabled they listen on IPv4 only.

Use `down` then `up` rather than just `up -d`. Docker has to rebuild the network when this
setting changes. Recent Compose versions do that on a plain `up -d`, but older ones can keep
the old network and not apply the change. `down` then `up` works on all of them.

IPv4 devices work the same either way.

!!! note "Reachable over a VPN but not over its public IP?"
    RouterOS's own `IP → Services` list restricts each service (`api`, `api-ssl`) by an
    **"Available From"** address list. It accepts the TCP connection from anywhere, then
    silently drops it mid-login if the source isn't on that list — which shows up here as
    "The device closed the connection during login," not a normal refused/timed-out error.
    If a device connects fine over WireGuard (or another VPN) but not from its public IP,
    check that field: either add the reachable range, or leave it restricted and keep using
    the VPN, which is the safer choice for internet-facing management anyway.

**Try All** runs a bulk add across every discovered device as a server-side job. It survives a
closed browser tab and reports progress and failures per device.

A discovered device that's already managed is marked **managed** with that device's name, and
isn't offered for adding. It's recognized by any of its MACs anywhere, or by its address or
name when the managed device is in the same site as the device that heard it, or reached the
same way (the same jump host, or both directly). So sites behind their own jump hosts can reuse
the same private addresses: a new site's devices aren't taken for another site's (#640).

### Importing from CSV

**Import CSV** on the Devices page adds up to 500 devices from a spreadsheet.

1. In the import dialog, click **Download template**.
2. Open it in Excel or Google Sheets. It has one column per field and a few example rows.
3. Replace the example rows with your devices, one per row, and save as CSV.
4. Choose the file in the same dialog.

| Column | Needed | What to put in it |
|---|---|---|
| `ip_address` | Required | The device's IP address or hostname |
| `name` | Optional | What to call it. Blank uses the address |
| `type` | Optional | `router`, `switch`, `ap`, `wisp` or `other`. Blank means router |
| `preset` | Login | The name of a saved [credential preset](#device-credentials) |
| `username`, `password` | Login | The RouterOS login, if not using a preset |
| `port` | Optional | The API port. Blank tries API-SSL (8729), then 8728 |
| `api_ssl` | Optional | `yes` when `port` runs api-ssl on a port other than 8729, `no` for the plain API on 8729 |
| `ssh_username`, `ssh_password` | Optional | Only if SSH uses a different login. Blank uses the one above |
| `ssh_only` | Optional | `yes` when the API isn't enabled yet; see [SSH only](#devices-without-the-api-enabled-ssh-only) |
| `tags` | Optional | Existing tags. Create them under Settings → Tags first |
| `site` | Optional | The [site](sites.md) it joins, by name. One that doesn't exist yet is made (fleet-wide accounts). Blank joins the site in view |
| `site_group` | Optional | The [group](sites.md#groups) (customer) a new site goes in, made if it's new. Also read as `customer` or `client` |
| `notes` | Optional | Anything you like |

A `group` column is read as tags, as it always was; the dialog says so. The group of a site
that already exists is left as it is. The dialog lists the sites an import will make.

For several tags on one device, separate them with a vertical bar: `branch|lab`.

Each device needs a login: a preset, or a username and password. An `ssh_only` row can use
`ssh_username` and `ssh_password` instead. `port` and `ssh_port` can
be added as extra columns if yours aren't the defaults (8728 and 22).

The file is checked before anything is sent. Each row shows as ready, skipped or a problem,
with the reason. Skipped rows are:

- devices that are already managed
- the template's example rows, if they were left in (they use `192.0.2.x`, an address range
  reserved for examples)

Columns can be separated by commas, semicolons (which Excel uses in many countries) or tabs.
Unknown columns are listed and ignored.

The import runs as the same server-side job as **Try All**, so the tab can be closed.

!!! note "Credentials are stored encrypted"
    API passwords are encrypted at rest with the key from `ENCRYPTION_KEY`. Losing that key
    means re-entering every device password; see [Configuration](configuration.md).

## Device credentials

Use **Security & Access → Credentials** to save a RouterOS username and password, with an
optional SSH login and [SSH key](ssh-keys.md#a-key-you-already-have), as a preset. Select the preset when you add a device. Passwords are
encrypted and never sent back to the browser.

A preset is either **fleet-wide** or belongs to **one site**:

- Fleet admins manage every preset. A site admin manages the presets of the sites they
  administer.
- A site's preset is only offered, and only accepted, for devices in that site. The Add
  Device, CSV import and Try All dialogs list fleet-wide presets and those of the site the
  new device joins (the selected site, or the default site when none is).
- **Operator access** off makes a preset usable by admins only: fleet admins for fleet-wide
  presets, and that site's admins for a site's preset. A new preset starts with it off, so
  operators can use one only once an admin turns it on.
- Names are unique within a site, so CSV import matches a preset name against that site's
  presets and the fleet-wide ones.
- With a site or group chosen in the site selector, the list shows its presets and the
  fleet-wide ones, and says how many it hides. A new preset starts in the chosen site.

Before 0.30.0 presets were fleet-wide only and lived under Settings.

**Edit Device** offers the same presets (#259): picking one replaces the device's login, SSH login
included, with the preset's. The manager logs in with it first, and nothing is saved if that
fails.

**Changing a device's address or ports.** Anyone but a fleet admin has to enter the device's API
password (or pick a preset) to move it to another address, API port or SSH port, or to turn API-SSL
off, and the saved passwords stay behind: after the move the device has only the passwords entered
with it, and SSH uses the API password unless an SSH password was entered too (changing only the API
port leaves the SSH login alone). So moving a device can't send its saved passwords to a host
someone else runs, not even one behind a forwarded port. A fleet admin may move a device with its saved passwords. Before 1.0.1 any API
password was accepted and the saved SSH password went to the new address.

### Changing the login for many devices

Select devices in the device list and choose **Change login…** in the bar above it (#259). Pick a
preset, or type a username and password (optionally an SSH login too). This changes the login the
manager uses, not anything on the devices. Each device is logged in to with the new login first,
and keeps its current one if that fails; the result lists every device and why any were left
alone. Presets are offered only when every selected device's site can use them.

A typical use: devices added with a shared admin login, then moved to a dedicated manager user
once that user exists on them.

### Changing the password on the devices

**Change login** changes only what the manager stores. To change the password of the RouterOS
user the manager logs in as **on the devices themselves**, use **Password** on a device's page,
or select devices in the list and choose **Change device password…**. Type the new password
twice, or **Generate** one. For each device the manager:

1. keeps the new password as pending, so a restart mid-change can still log in;
2. changes it on the device, on its open session (`/password`);
3. logs in again with the new password;
4. only then saves it as the device's login, and the SSH login too when it is the same user.

If the new login fails, the still-open session puts the old password back and nothing changes.
**Review changes** shows the command without sending it. Other RouterOS users are left alone: an
SSH login that is a different user keeps its password, and an SSH key on the user keeps working.
It needs the admin role on the device's site. Devices added over SSH only are skipped.

Changing the password with **Commands** (`/user set ... password=`) doesn't work with Change
Guard on: the guard confirms the change with a new login using the stored, old password, which
fails, and the device restores its previous configuration. Use this instead.

### The RouterOS login the manager uses

Give the manager a RouterOS user in the built-in **`full`** group. It reads and changes
configuration over the API, takes backups, upgrades firmware and runs bulk commands, and
between them those need most of RouterOS's permissions.

[Change Guard](change-guard.md) in particular needs the **`policy`** permission. Before every
protected change it saves a restore point with `/system backup save`, which RouterOS refuses
without `policy`, and the revert it schedules runs with the permissions of the user that
created it. RouterOS 7's built-in **`write`** group has every permission except `policy` and
`ftp`, so with a `write` user the restore point fails with "not enough permissions" and:

- protected changes are applied without auto-revert, and the result says so: *Applied without
  auto-revert protection: Could not arm auto-revert on this device (not enough permissions
  (9))*;
- changes that could cut the manager off are refused rather than applied unprotected.

A user in the `read` group can be monitored but not changed.

To check a device, run `/user print` and look at the group of the user the manager logs in as.
To fix it, `/user set [find name=<user>] group=full`. If you'd rather use a group of your own,
Change Guard needs `read`, `write`, `test`, `api` and `policy` (tested on RouterOS 7.24.5:
saving the restore point, and a revert firing and restoring it).

If the login has to stay in the `write` group, set **Settings → Change Control → Change Guard → How it
reverts** to **Targeted, no reboot** ([script mode](change-guard.md#settings)): it needs no
`policy` permission and never reboots.
Changes script mode doesn't cover still need a binary restore point, so those stay unprotected
for a `write` user.

## The device list

Filter by status, type, tag, rack or location, and sort by any column. The search box matches
name, address, serial and MAC. **All** clears the status and the AP/SW/RTR type filter; clicking
the selected type again also clears it.

Two columns show how the manager reaches each device, and each has a filter:

- **API**: **SSL** for API-SSL (8729, or another port set to API-SSL), **PLAIN** for the
  unencrypted API (8728). See
  [Encrypted management](security.md#encrypted-management-api-ssl).
- **Login**: **PW** when the manager has only the password, **PW+KEY** when it also has a
  verified [SSH key](ssh-keys.md) (SSH then uses the key), **KEY** for a key without a password.

The list updates by itself as polls finish; there is no need to reload.

The power icon on a device's row reboots it, after a confirmation (#292). It isn't offered
for a device added over SSH only.

**Columns** at the end of the filter bar shows or hides columns, apart from the status dot,
the name and the action buttons (#283). Drag a column header's right edge to make it wider or
narrower, and double-click that edge to put it back. **Reset columns** restores the
defaults. The choice is remembered in your browser.

### Device names

A device's name follows its RouterOS identity (`/system identity`): rename a router on the
device, or from its Config tab here, and the new name shows up at the next poll.

A name you choose yourself is kept instead. That happens when you type a name in **Add
Device** that differs from the router's identity, or rename a device in **Edit Device**. The
name then stays put whatever the identity says, and Edit Device shows "Set manually". Click
**Use the router's identity** there to go back to following it.

When the two differ, the device's **System Information** shows both: **Name** (in the
manager) and **Identity on the router**. **Use this name** beside the identity switches to it
straight away and follows it from then on (#253).

A device added without a name (from a CSV row with no `name`, or **Try All**) starts out named
after its address, and switches to its identity at the first poll.

Tags appear beside the device name. They are the only grouping that crosses both sites and
device types — see [Bulk commands](commands.md) for selecting a fleet by tag.

To tag many devices at once, tick them in the list (the box in the header selects every device
the current filters show), then choose **Add tag…** or **Remove tag…** in the bar that appears.
Tags can also be picked when adding a device, and set per row in a [CSV import](#importing-from-csv).
Fleet admins create tags under **Settings → Tags**. When no tags exist, **Create a tag**
opens that tab from the device tag picker or the bulk tag bar.

## Status colors

| Color | Meaning |
|---|---|
| Green | Online |
| Amber | **Degraded**: online, but a power supply or fan reports a failure, or a temperature is at or over the limit |
| Red | Offline |
| Grey | Unknown, or offline when the device is marked as expected to drop out |

### Hardware health

The manager reads `/system/health` every few minutes, and on **Sync**. A device is degraded
when:

- a power supply state (`psu1-state`, `psu2-state`, …) is anything other than `ok`
- `fan-state` is anything other than `ok` (a fan speed of 0 on its own is not a failure, as
  some models stop their fans when cool)
- any temperature reaches the limit, 85 °C by default, set under **Settings → Alerting**

Voltages are not judged, since normal ranges depend on the model and power source.

The device's Overview tab lists the problem. If it is deliberate, for example a dual-supply
switch fed from one supply, click **Ignore on this device** and that reading no longer counts.
Ignored readings stay listed so they aren't forgotten.

Becoming degraded, and recovering, raise the `device_degraded` and `device_health_restored`
alerts, and are written to the device's event log.

### Devices that go offline on purpose

On a device's Overview tab, tick **Expected to go offline at times** for solar or battery
powered devices, or anything else that drops out normally. Such a device:

- shows grey rather than red when offline, and isn't counted as unreachable on the dashboard
- sends no offline alert when it drops out
- alerts once if it stays offline longer than its limit (24 hours by default; 0 means never),
  and then sends a recovery alert when it returns
- isn't listed in the dashboard's **Things to Handle** while offline, nor for its outages that
  week, until it has been offline longer than its limit (never with 0)
- isn't counted in the dashboard's **Availability 30d**; hovering it says how many devices
  were left out. Before 1.1.32 and 1.2.0-beta.69, both still counted them
  ([#672](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/672)).

### Availability, uptime and reboots

Two figures sound alike and aren't (#326):

- **Availability** (the dashboard's *Availability 30d*, and the device page's 30-day card) is the
  share of the last 30 days the manager could reach the device, leaving out
  [planned downtime](alerting.md#planned-downtime): maintenance windows, and reboots and
  upgrades the manager runs (#674).
- **Uptime** (on the device page) is how long since the device last booted, with the boot time
  under it.

A reboot that's over before the next poll never shows as an outage, so availability alone misses
it. The manager also watches each device's uptime counter: when the boot time it implies moves
later, the device rebooted since the last look, however quickly. Those are counted as **Reboots**
on the device page (hover for the last one) and next to *Availability 30d* on the dashboard.
Counting starts from the upgrade to 0.73.0.

### Resetting a device's outage count

The dashboard lists a device that went offline several times in the last week as *had N
outages this week*. Once you've dealt with the cause, or the drops were expected (an LTE link
reconnecting, say), **Reset count** on that item counts the device's outages from now on, so
the item goes away until it drops again (#85). Only the count is reset: the availability
history, uptime figures and reports keep every outage. **Snooze** instead hides the item for
24 hours.

## Device tabs

| Tab | What it is for |
|---|---|
| **Overview** | Status, uptime, model, firmware, resource graphs, location |
| **Ports** | The switch faceplate, per-port configuration, bonds, VLAN membership |
| **Bridges** | Every bridge, its ports, VLAN filtering and spanning tree; create, rename, edit, delete |
| **VLANs** | The bridge VLAN table, **Copy Bridge VLANs** from any other device (a router or AP with bridge VLANs too, #662; for a site-wide list, see [Site VLANs](site-vlans.md)), and VLAN interfaces (`/interface vlan`) with their parent and addresses, which you can add, edit and remove |
| **802.1X** | Port authentication on switches and routers, with RADIUS from User Manager or your own server. See [802.1X](#8021x) |
| **Routing** | IPv4 and IPv6 routes, routing rules, OSPF, IS-IS, BGP, routing tables and filters |
| **Firewall** | Filter and NAT rules and address lists, for IPv4 and IPv6 (the **IPv4** / **IPv6** switch at the top), with reordering and counters, [several filter rules at once](#several-firewall-rules-at-once) and [Quick rules](#quick-firewall-rules). IPv6 NAT needs RouterOS 7 |
| **Security** | Baseline hardening checks and the posture score |
| **Bandwidth** | Simple queues, Queue Tree and FastTrack. See [Bandwidth queues and FastTrack](#bandwidth-queues-and-fasttrack) |
| **Connections** | The live connection tracking table: the total, and the first 200, 500 or 2,000 connections, filtered by protocol on the router. A busy router isn't asked for its whole table, and refreshing is on request unless you turn on auto-refresh (#300). Every column sorts, ports included (before 0.71.0, RouterOS 7.24's ports were missing) |
| **Config** | System settings, certificates, SSH keys, clock |
| **Firmware** | Check for and install RouterOS and RouterBOOT updates for this device, with a link to the fleet [Firmware](firmware.md) page |
| **Config History** | Snapshots of `/export`, diffs, and rollback ([what rollback can do](backups.md#restoring)) |
| **Export** | The configuration a section at a time (firewall, DHCP, routes and so on), to move it to another device. See [Exporting a section](backups.md#exporting-a-section) |
| **Hardware** | Health sensors, PoE, SFP module detail, and CPU and memory history: 5-minute averages as lines, with a light band up to the highest reading in each 5 minutes, so a short burst to 100% doesn't hide in the average (#402). Memory's band only shows where the peak is more than two points above the average |
| **Graphs** | History for this device, one range for every chart (1h to 30d), with a hover cursor shared across them. See [Device graphs](#device-graphs) |
| **Radios** | Wireless interfaces, SSIDs, channels, connected clients |
| **Antenna Aligner** | Live signal while you aim a point-to-point link. See [Antenna aligner](antenna-aligner.md) |
| **LTE** | Signal, carrier, bands and the data cap — see [Cellular](cellular.md) |
| **Tools** | Ping, traceroute, IP scan, Torch, Wake-on-LAN, packet capture, bandwidth test |

Tabs appear only where they apply: a switch has no Radios tab, a device without a modem has no
LTE tab, an access point has no 802.1X tab, and Antenna Aligner shows only on Wireless System
devices managed over the API.

### Editing settings

A save changes only what you changed. The Config tab, radio settings and SSIDs send just the
fields you edited, so renaming a device no longer resets its clock to the time the form was
opened, and editing an SSID no longer pins a radio set to choose its channel automatically.
The Config tab edits the first two NTP servers and keeps any others the device has.

Clearing a field clears it on the device. Emptying a firewall or NAT rule's address, port or
comment, a queue's comment, or a WireGuard peer's endpoint removes that setting from the item.
Switching a rule's source or destination between an address and an address list removes the
other one. The same goes for a rule's in and out interface: each can be an **Interface** or an
**Interface List** (WAN, LAN or your own), with **Not** to match everything except it, in filter
rules and every NAT pattern. Before 0.24.39 an emptied field was left out of the save and the device kept the old
value, while the page showed it gone.

A filter rule's source and destination address or address list have **Not** too, RouterOS's
`!`: a rule set up in WinBox as `!LAN` opens as LAN with Not ticked, and the rule's summary says
"not list:LAN". Settings a rule has that the editor doesn't show (a connection mark or TCP flags,
say) are listed under the preview, and saving keeps them: an edit only sets the editor's fields.

**Duplicate** (the copy button on a filter rule) opens the add form filled in from the rule, and
the copy goes in right after it. It only takes what the editor shows, so the form lists anything
the original has that the copy won't. A copy of a rule that logs gets its own
[rule tag](firewall-events.md#which-rule-logged-it).

On a switch port, changing flow control in one direction leaves the other direction alone.

On the Firewall tab, **Address Lists** entries can be turned off and on with the power button
without removing them, as in WinBox. A disabled entry stays in its list, struck through, and no
longer matches. Change Guard checks it like a removal, so disabling the entry that lets the
manager in is caught before it is applied. The pencil edits an entry in place: its list, address,
comment and timeout (#709). To keep the same list on several routers, use
[Shared Address Lists](shared-lists.md).

### IP addresses

The **Config** tab's **IP Addresses** card lists the device's IPv4 addresses. Add one with the
form below the list, remove one with the bin, or click the pencil to edit it in place: the
address and prefix, the interface, the comment, and whether it's enabled (#285). A bridge's
addresses can also be edited from its row on the **Bridges** tab (see [Bridges](#bridges)). Only the
fields you change are sent. Dynamic addresses (from a DHCP client, say) can't be edited.

Every change runs through [Change Guard](change-guard.md). Changing, disabling or moving the
address the manager connects to is predicted as a lockout and stops for confirmation, and
moving it to another interface counts too, since the manager reaches it through the old one.

When an edit moves an address to a new subnet (`192.168.88.1/24` to `10.0.5.1/24`) and a DHCP
server on that interface still hands out the old one, the card offers to move the server along
(#466). It lists what would change before you agree:

- **The DHCP network:** its address, and its gateway, DNS and NTP servers where they're in the
  old subnet. A DNS server elsewhere, such as `1.1.1.1`, stays. The netmask follows a new
  prefix.
- **The server's pool:** its ranges.

**Review changes** shows the RouterOS commands. Each address keeps its place in the subnet, so
`.1` stays `.1` and a pool of `.10` to `.254` stays `.10` to `.254`. When something wouldn't fit,
such as a `/24` pool going into a `/25`, nothing is changed, and the card says what to fix on
**Network Services**, **DHCP**. Static leases in the old subnet aren't moved; the card says how
many there are.

### Bandwidth queues and FastTrack

The **Queues** tab, and **Limit** on a client's page, create a RouterOS simple
queue. FastTracked connections skip simple queues, so on a device with an enabled FastTrack
rule a queue only limits traffic that isn't FastTracked. When the device has one, the queue
dialog says so (#280). To limit a target, exclude it from FastTrack (for example, an accept rule
for it above the FastTrack rule) or turn FastTrack off.

**Limit** puts the queue on the router the client goes through (the first router on
its [connection path](clients.md#where-the-data-comes-from)), or failing that a router in its
site, and you can pick another device. Before 1.2.0-beta.7 it went on the device the client is
connected to, usually an access point or switch, where it limited nothing: traffic a bridge
forwards, or a switch chip offloads, never reaches its queues. Picking a switch or access point
still says so. The queue is for the client's address, so when that's a dynamic DHCP lease the
form offers **Make static**, or the limit stays behind when the client gets another address.

Simple queues run under [Change Guard](change-guard.md). A queue whose target covers
MikroMan's address or the device's management address, an interface the manager's connection
uses, or everything (no target, or `0.0.0.0/0`) can slow that connection, so it's applied only
with auto-revert. A destination that leaves both out narrows this. When the device can't tell
which address MikroMan connects from, any address target is treated this way.

#### Queue Tree

Below the simple queues, the **Bandwidth** tab lists the device's Queue Tree (`/queue/tree`,
#675). Each queue sits under its parent: **global** (everything the router handles), an
interface (traffic leaving it), or another queue. The table shows each queue's packet marks,
limit at, max limit, priority and queue type, and the rate, bytes and dropped packets RouterOS
reports, as of the last **Refresh**. A queue RouterOS marks invalid, because its parent is
missing or turned off, is labeled so.

**Add Queue** and the pencil open the form:

- **Parent** offers global, the device's interfaces and its other queues. A queue's own
  children aren't offered, since a queue can't sit under itself.
- **Packet Marks** lists the marks the device's mangle rules set (IPv4 and IPv6), and takes
  any other mark you type, including `no-mark` for packets no rule marked. RouterOS 7 takes
  several marks per queue; RouterOS 6 takes one. A queue with children gets its traffic from
  them, so a parent usually has no mark.
- **Limit At**, **Max Limit**, **Burst Limit** and **Burst Threshold** are bits per second:
  `512k`, `10M`, `1.5G`. Leave one empty for no limit. **Burst Time** is in seconds (`10s`).
- **Priority** is 1 (served first) to 8, and **Queue Type** comes from the device's
  `/queue type` list.

The form says what RouterOS would refuse before anything is sent: a name another queue
already has (or that is `global` or an interface's name, which would make parents
ambiguous), a rate it can't read (a lower-case `m` isn't megabits), a max limit below the
limit at, a burst limit below the max limit or without a burst time, a burst threshold above
the burst limit, and a priority outside 1 to 8.

The power button turns a queue off and on. Removing a queue also removes the queues below it,
which RouterOS would otherwise leave behind as invalid; the confirmation says how many.

Every change runs under [Change Guard](change-guard.md), and **Review changes** shows the
commands first. A queue on global, or on an interface the manager's connection uses, can slow
that connection if its marks catch it, so Change Guard applies it only with auto-revert.
Mangle rules aren't checked, so this applies to any such queue, marked or not.

FastTrack matters here too: FastTracked packets skip queues on global and the mangle rules
that set packet marks, so a queue that picks its traffic by mark doesn't see them. Exclude
that traffic from FastTrack, as for simple queues above.

## Device graphs

The **CPU Load** and **Memory** cards on a device's **Overview** show current usage and five-minute peaks over the last hour. Hover over or tap a chart, or focus it and use the arrow keys, to see the reading and its timestamp. Memory history includes the amount of RAM used. Gaps in the graphs indicate missing samples. The **Uptime** card shows the elapsed time since boot and the boot timestamp when known. The **Version** card lists RouterOS and RouterBOOT separately.

Select the **CPU Load** or **Memory** title to open its section in **Graphs**. Select a timestamped
reading under either chart to mark that time across the graphs, so you can compare CPU, memory,
traffic, and connections. **Clear time** removes the marker.

The **Graphs** tab (#402) shows a device's history in sections, each with a one-line summary in its
header. Click a header to fold a section, or use the chips at the top to hide ones you don't need;
both are remembered in your browser. Sections only appear where the device has the data: a switch
without connection tracking has no Connections section, a single-core device no per-core chart.

On the dashboard's **Capacity & Health** card, a device's CPU opens this tab at its CPU graph and
its memory at the Memory graph; the name opens the device.

| Section | What it shows |
|---|---|
| **CPU** | Load as 5-minute (or longer) averages, with a light band up to the highest reading in each window, and each core on its own when there are several: one core pinned at 100% hardly moves the overall load |
| **Memory** | Memory used, with the peak band where it differs |
| **Connections** | Active connections (with the peak, and the share of the table's maximum), connections by protocol and NAT translations (src-nat, dst-nat), and new connections per second where the router counts them (below). Only where connection tracking is running |
| **Firewall Drops** | Packets per second dropped by drop and reject rules, per chain (input, forward, and raw), and the rules that dropped the most in the range |
| **Interfaces** | The four busiest ports and bonds in the range (or the ones you pick, up to eight), in and out on one chart each, their utilisation of the link speed, and packets per second. The same traffic isn't picked twice: a bond is picked rather than its members, a PPPoE client rather than the port under it, and VLAN, VRRP and PPP server session interfaces are left out (their traffic is counted on the port or bond they ride on). A bond's speed is its running members' together and a PPPoE client's is its port's; an interface whose speed isn't known is named under the utilisation chart. The picker lists ports in number order (ether1, ether2 … ether48, then SFP and QSFP ports, bonds and VLANs). The interfaces a PPP server adds for each connected client (`<pppoe-user>` and the like, for PPPoE, L2TP, SSTP, OpenVPN and PPTP) aren't listed, since a concentrator can have thousands: **Show PPP sessions (N)** lists them, with a filter, 200 at a time, and is remembered in your browser (#545) |
| **Temperature** | Each temperature sensor the device reports |

A series that started inside the range, such as one new in this release or a device added
recently, says **Recorded since** when, so an empty start isn't read as nothing happening.

What it costs the router: per-core load, the connection-tracking totals and the rule counters ride
along with the fast poll's existing read. The protocol and NAT split counts the connection table on
the router, so it runs with the slow poll, and not at all on a table of more than 200,000
connections.

**New connections per second.** RouterOS has no counter for it. Add a rule that counts them, and
the Connections section draws it:

```
/ip firewall mangle add chain=prerouting connection-state=new action=passthrough comment=mtm:new-conn
```

## Several firewall rules at once

On the **Firewall** tab, tick the filter rules to change, then pick what to do from the bar above
the table ([#591](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/591)):

- **Enable** or **Disable** them.
- **Move…** them to the top, to the bottom, or before another rule. They keep their order, and
  stay below RouterOS's own dynamic rules at the top.
- **Comment…** sets the same comment on all of them; leave it empty to clear their comments.
- **Delete** them, after a confirmation.

The box in the table's header ticks every rule shown. Only the rules on screen change: with a
chain or **Logged** filter on, ticked rules it hides are left alone. Dynamic rules can't be
ticked, as RouterOS makes them itself.

Each action is one change under [Change Guard](change-guard.md), checked as a whole for a
lockout, and **Review changes** beside **Move** and **Set comment** shows the RouterOS commands
first. With [zones](#zones) on, the rules change from the Zones card instead.

## Quick firewall rules

**Quick rules** on the Firewall tab adds the rules nearly every router needs, close to MikroTik's
own default configuration (#330). Pick a preset:

| Preset | Adds |
|---|---|
| **Input Basics** | Accept established, related and untracked; drop invalid; accept ping (ICMP, or ICMPv6 with traceroute and DHCPv6 prefix delegation for IPv6); accept to the loopback (IPv4, for CAPsMAN); then drop everything else not coming from the LAN |
| **Management Access** | An address list (`mtm-management` unless you name another) holding the manager's own address and any you add, an accept for WinBox, SSH, the API and WebFig from that list, and a drop for those ports from anywhere else. Only services that are enabled are covered, on their configured ports |
| **Forward Basics** | For the traffic passing through: accept established, related and untracked; drop invalid; drop new connections from the WAN that aren't port forwards (IPv6: drop everything not from the LAN). **FastTrack** is optional; with it, IPsec traffic is accepted first so it isn't FastTracked |
| **Masquerade** (IPv4) | NAT out of the WAN, for a WAN address that changes |
| **Brute-Force Protection** | Bans an address that keeps opening new connections to SSH, WinBox, FTP, Telnet or a VPN server. See [Brute-force protection](#brute-force-protection) |

You choose what the LAN and WAN are: an interface list (the form starts on `LAN` and `WAN` when the
device has them, as defconf makes) or a single interface. Before anything is added, the dialog shows
each rule and where it goes:

- **Accepts and the invalid drop go to the top** of the table, so they work whatever else is there.
- **Catch-all drops go to the end**, so the accepts you already have keep working. The management
  drop is the exception: it goes to the top, right after its accept, since that's its purpose.
- **A rule that's already there is skipped**: one with the same chain, action and matchers, enabled,
  whatever its comment.

Every rule is commented `mtm quick: …`. **Review changes** shows the commands, and the preset is
added in one [Change Guard](change-guard.md) change: the whole preset is checked against the
manager's own connection first, so a LAN that doesn't include the interface management arrives on
is caught as a lockout before anything is added. For IPv6 the usual auto-revert applies.

The manager adds its own address to the management list when it can see it on the device: from
connection tracking, or, where that isn't running (most switches), from its own API session in
**System > Users > Active**. When neither shows it, the form asks for the addresses that manage the
router, the manager's included.

On the **IPv6** side, Management access and Brute-force protection write the same rules to the IPv6
firewall and take IPv6 addresses and prefixes (#565). The manager's own address goes on the list only
when it reaches the device over IPv6: over IPv4, IPv6 rules can't cut it off, and the dialog says so.
Masquerade is IPv4 only.

### Brute-force protection

RouterOS can't see a failed login, so this preset counts new connections instead, the usual way on
MikroTik (#405). Each new connection to a protected port moves the source address through three
one-minute stages (`mtm-bf-1` to `mtm-bf-3`); the fourth within those minutes puts it on
`mtm-banned` for the ban time you choose (1 hour, 1 day or 1 week), and everything from that list is
dropped, not only the protected ports.

What can be protected:

| Choice | Ports |
|---|---|
| SSH, WinBox, FTP, Telnet | The service's configured port, when it's enabled |
| L2TP/IPsec | UDP 500, 4500 and 1701 |
| PPTP | TCP 1723 |
| OpenVPN | The OpenVPN server's port (1194 unless changed), TCP and UDP |
| SSTP | TCP 443. Off unless you tick it: WebFig HTTPS and the [reverse proxy](certificates.md#reverse-proxy) share the port, so busy web clients could be counted too |

The form starts with the enabled services and the VPN servers that are on. Addresses under **Never
ban**, and the manager's own address, go in `mtm-bf-exempt` and are never counted: the manager
opens SSH sessions for backups and the terminal, and a ban would drop its API connection too. If the
manager can't see its own address on the device, the form won't add the rules until you enter it
under Never ban.

The rules: a drop for `mtm-banned` and a jump for new connections to the protected ports at the top
of the input chain, and the counting rules in their own `mtm-bruteforce` chain. A ban rule already
there is kept as it is; to change its ban time, edit its `address-list-timeout` on the Firewall tab.

Banned addresses show in a **Banned** card at the top of the Firewall tab, with the time left.
**Unban** removes the address from `mtm-banned`; **Never ban** also adds it to `mtm-bf-exempt`. An
unbanned address that keeps connecting is banned again. The **Security** page lists what's banned
across the fleet, as of each device's last slow poll.

The Security tab's **No input-chain firewall rule** finding (IPv4 or IPv6) has an **Add input rules**
button that opens Quick rules on Input basics.

### Ban after failed logins

The preset bans on connections, so a user who reconnects a lot can be banned too. RouterOS does
log every failed login, with the address it came from, such as
`login failure for user admin from 203.0.113.9 via ssh`, and MikroMan collects those lines.
**Security & Access → Security → Ban after failed logins** bans from them, the way fail2ban does (#405):

- **Failed logins … within (minutes):** that many failures from one address within that time
  (5 within 10 minutes unless changed) bans it. Failures are counted as they arrive, whatever
  the device's clock says.
- **Ban for:** an hour, a day or a week. The ban is an `mtm-banned` entry with RouterOS's own
  timeout, so the device lifts it itself; its comment says why
  (`mtm login-ban: 5 failed logins (ssh, user admin)`).
- **On:** the device it failed on, every device in that device's site (failures on any of them
  count together), or every device.
- **Private addresses too:** off unless ticked, so someone mistyping a password on the LAN isn't
  locked out. Loopback addresses are never banned.

A ban only takes effect where something drops `mtm-banned`: the Brute-force protection preset's
rule, or one of your own in the filter or raw table. Devices without one are skipped, and
MikroMan doesn't add firewall rules for this. Addresses on the device's `mtm-bf-exempt`
list (the preset's **Never ban**) and the address the manager reaches the device from are never
banned.

It covers logins RouterOS logs with an address: SSH, WinBox, WebFig, the API, FTP and Telnet.
VPN logins (L2TP, PPTP, SSTP, OpenVPN) don't log the address they came from, so for those the
preset's connection counting is still the way. An IPv6 address is banned on the IPv6 firewall's
`mtm-banned` list, which the IPv6 Brute-force protection preset drops (#565); unique local
(`fd00::/8`) and link-local addresses count as private.

It's off by default, and only a fleet admin can turn it on. Bans show on the **Security** page's
**Banned Addresses** card with the reason, next to the preset's own.

## Zones

**Zones** on the Firewall tab (IPv4 side) builds the whole filter table from a matrix, the way
zone-based firewalls work (#369). A zone is an interface list (`LAN`, `WAN`, `DMZ`…). For each pair
of zones, and from each zone to the router itself, you choose **Deny**, **Allow everything**, or
**Only these services**:

| To | Services to pick from |
|---|---|
| Another zone | Ping, Web (80, 443), DNS, SSH, Remote Desktop, File sharing (SMB), NTP |
| The router | Ping, WinBox, SSH, WebFig, API, DNS, DHCP, NTP, SNMP. WinBox, SSH, WebFig and the API use the ports set in **IP > Services** |

Any pair can also have up to 10 rules of your own, under **+ Custom rule**: TCP or UDP ports
(`8080`, `5000-5010,6000`), a source address, a destination address, or any of them together. An
address can be one address, a subnet (`10.0.0.0/24`) or a range (`10.0.0.10-10.0.0.20`). With an
address the ports are optional, and the protocol can be **Any**. So WAN to DMZ can let one partner's
address reach one server on 443 and nothing else, and LAN to the router can take SSH from the admin
subnet only.

A custom rule can also be **ICMP**, with an optional type (`8` for echo request) or type and code
(`3:4`); left empty it allows every ICMP type. Or it can be any other IP protocol by number under
**Protocol #**: `89` for OSPF, `47` for GRE, `112` for VRRP. RouterOS shows a protocol it has a name
for by that name, so the rule appears on the device as `protocol=ospf`. Neither takes ports, and
both can take addresses. **Protocol #** 1, 6 or 17 is saved as ICMP, TCP or UDP; on its own it
allows all of that protocol.

A source or destination can also be a **hostname**, such as `smtp.office365.com`. The router looks
it up with its own DNS (**IP > DNS**) and keeps an address list of every address it resolves to,
updated as the name's records change, so a service behind several changing addresses stays
matched. The manager keeps one list per name, called `mtm-zone-<name>`, holding a single entry
commented `mtm zone host`, and removes it once no rule uses the name. If the router can't
resolve a name, rules using it match nothing.

Or switch the source or destination from **address** to **list** to match one of the router's
address lists (from [@ronchan44](https://github.com/ronchan44)'s #600): a list you keep by hand,
a [country list](geo-lists.md), or brute-force protection's `mtm-banned`. The box suggests the
lists the router already has. The rule matches `src-address-list` or `dst-address-list`, and,
since a list can hold both IPv4 and IPv6 addresses, goes in both tables when **Also IPv6** is
on. The manager doesn't change the list itself.

Tick **Log** on a custom rule to log the connections it accepts (from
[@ronchan44](https://github.com/ronchan44)'s #369). The manager puts an `action=log` rule with
the same protocol, ports and addresses just before the accept, with the log prefix
`zone accept`, so [Firewall Logs](firewall-events.md) shows them as accepted. Established
traffic is accepted before the pair's rules, so each new connection is logged once, not every
packet. Logging stops at 20 a second (bursts of 40) to spare the router; past that the
connections are still accepted, just not logged.

A pair set to **Allow everything** can log some of what it lets through: **+ Log some of it**
adds a row of ports, protocol and addresses whose connections are logged the same way, while
everything is still allowed (LAN to WAN logging mail to `smtp.office365.com`, say). The matrix
cell reads **Allow all, 1 logged**. Switching a pair from **Only these** to **Allow
everything** keeps only its rules that log.

Traffic between interfaces of the same zone is allowed unless you turn it off for that zone.

### Turning zones on

Zones replace the whole IPv4 filter table, so they can be turned on only when the table is empty or
holds just MikroTik's default rules (comments starting `defconf`). Click **Set up zones**: the form
starts from the device's interface lists. When it has `LAN` and `WAN`, the cells start like the
defaults: LAN reaches everything, WAN only gets ping to the router.

Add interfaces to a zone, or a new zone (which creates an interface list on the device). Put routed
interfaces in zones: a bridge, a VLAN interface, the WAN port. The firewall sees routed traffic on
the bridge, not on its ports, so a zone made of bridge ports gets a warning. So do interfaces
with an address that are in no zone, since nothing reaches the router or another zone through them:
the warning counts them and names a few, and **Show all** lists the rest.

**+ interface** opens a list you can type into, by name, address or comment. Pick as many as you
like; the zone's own are ticked, and picking one again takes it out. PPPoE clients' sessions
(`<pppoe-user>`) aren't in the list, only counted, as they come and go by the thousand. To put them
in a zone, set the zone's name as the **Interface List** of their PPP profile on the router
(PPP → Profiles). RouterOS then adds each session to the list as it connects, and the zone shows how
many it has.

**Start from a preset** (#330) lays out the zones and matrix for a common network, and replaces
whatever the form held:

| Preset | Zones | What it allows |
|---|---|---|
| Home or small office | LAN, WAN | LAN reaches everything; WAN gets ping to the router |
| Office with a guest network | LAN, GUEST, WAN | Guests get the internet and the router's DNS and DHCP, not the LAN or each other |
| Management network | MGMT, LAN, GUEST, WAN | Only MGMT manages the router and reaches every zone; LAN and guests get the internet and DNS, DHCP (and NTP for LAN) from the router |
| Servers in a DMZ | LAN, DMZ, WAN | WAN reaches the DMZ on web ports only (add a port forward per server); the DMZ can't reach the LAN |

A zone named like an interface list already on the device keeps that list's interfaces; the
others start empty, for you to fill. Then check the cells, and nothing is sent until you turn
zones on or apply.

As you change the matrix, the form shows what applying will do: the lists and members it changes,
and how many rules it adds, removes and keeps. **Show the rules** lists them all.

### The rules

Every rule is commented `mtm zone: …`. In order:

- **Input** (traffic to the router): accept established, related and untracked; drop invalid;
  accept what the router sends itself (in on `lo` on RouterOS 7, so a CAPsMAN's own CAP isn't
  dropped; to `127.0.0.1` on RouterOS 6); accept the manager's own address, when MikroMan can see it on
  the device; a jump per zone that can reach the router, to `<zone>-to-router`; then drop the rest.
- **Forward** (traffic between zones): FastTrack established and related (optional, with hardware
  offload on RouterOS 7); accept established, related and untracked; drop invalid; an accept per
  zone for same-zone traffic; a jump per open pair, to `<from>-to-<to>`; then drop the rest.
- **One chain per open pair**, holding its accepts and ending in a return.

The manager's rule lets its address reach everything on the router by default. To narrow it,
set **The manager can reach** to **only the API, API-SSL and SSH ports**. Those are all the
manager connects to: the API for everything it reads and changes, and SSH for the terminal,
SSH-only devices and keys. It doesn't ping devices or poll them over SNMP. The ports are the ones
set in **IP > Services**, so an SSH server moved to 2222 is the port allowed. The choice only
appears when MikroMan can see its own address on the device.

The two final drops log by default with the prefixes `zone drop in` and `zone drop fwd`, tagged so
[Firewall Logs](firewall-events.md#which-rule-logged-it) links each line to its rule. Untick **Log
what's dropped** to leave them quiet. The returns and the final drops aren't shown in the matrix.

A logged drop logs at most 5 packets a second (bursts of 10, `limit=5,10`). What goes past that
is dropped by an unlogged rule right after it, `… past the log limit`, so a scan or a flood
can't overload a small router with logging. Zones applied before 1.1.0-beta.46 log every drop;
the Zones card says so, and **Apply** updates them.

To quiet one zone, such as an untrusted zone the internet knocks on all day, untick **Log drops**
on that zone. Its traffic is then dropped just before each final drop by an unlogged rule, `drop
the rest from <zone>`, so the rest of what's dropped is still logged. Only traffic coming *from*
the zone is affected; a drop on the way into it still logs.

Replies always get back: a connection allowed one way is tracked, and the stateful accepts let its
replies through. Port forwards (dstnat) are matched after the address is changed, so allow the
service from the outside zone to the zone the server is in.

### Applying

**Apply** runs as one [Change Guard](change-guard.md) change. The whole new table is checked
against the manager's own connection first, including the jumps into each zone's chain and any
interface moved between lists, so a matrix that would cut the manager off is caught before anything
is written. **Review changes** shows the commands.

Rules that are already right stay as they are, with their counters; the rest are added in place or
removed. New rules go in disabled and are turned on with the drops last, so no step along the way
drops anything the old table let through.

### While zones are on

Zones own the IPv4 filter table, and the IPv6 one too when **Also the IPv6 firewall** is ticked.
The RouterOS rules that carry them out (one chain per zone, with its jumps and returns) are folded
away on the Firewall tab, so the tab reads as zones and what each can reach. **Show RouterOS rules**
opens them, with their counters, and the browser remembers the choice; following a log line's rule
link opens them too. They can't be edited, moved or deleted there, and Quick rules other than
masquerade are refused. NAT and address lists are unchanged.

### IPv6

Tick **Also the IPv6 firewall** and the same zones and matrix are written to the IPv6 filter table
as well, in the same Apply (#565). It can be ticked when the IPv6 table is empty or holds only
MikroTik's defaults, as for IPv4. The IPv6 rules differ where IPv6 needs them to:

- ICMPv6 is accepted to the router and between zones, before any zone's rules: neighbour
  discovery, router advertisements and path MTU discovery are ICMPv6, and IPv6 stops working
  without them.
- DHCPv6 replies from a link-local address (UDP 546) are accepted, for prefix delegation.
- Loopback is `::1`, or the `lo` interface on RouterOS 7.
- There's no FastTrack.
- **Ping** is ICMPv6, and the router's **DHCP** service is DHCPv6 (UDP 547).
- A custom rule with an IPv4 address only goes in the IPv4 table, and one with an IPv6 address
  (or prefix, or range) only in the IPv6 table. Rules without an address, and hostnames, go in both.
- The manager's own address is accepted in the table of its family only.

Drift is reported for each table separately (**IPv6 firewall differs from its zones** in Config
Health). Unticking IPv6 stops managing that table; its rules stay as they are and can be edited by
hand again.

If the table is changed outside MikroMan (in WinBox, say), the Zones card says what differs, and
[Config Health](change-guard.md#config-health) reports **Firewall differs from its zones**.
**Apply** puts the rules back.

A hotspot (such as [Guest WiFi](wireless.md#guest-wifi)) adds a disabled rule commented
`place hotspot rules here`, and RouterOS puts the hotspot's own rules just above it. Zones leave
that rule in place and don't count it as a change. If it sits below the zones' rules, the card
says so and **Apply** moves it to the top, so the hotspot's rules come before the zones' drops.
RouterOS places the hotspot's rules again when the hotspot server restarts.

**Turn zones off** stops managing the table. Nothing on the device changes: the rules stay as
ordinary rules you can edit. Turning zones on again starts from the same matrix.

### Removing a device and adding it back

Zones are kept by MikroMan: a router only has the rules they made. When you remove a device with
zones on, MikroMan keeps its zones for a year, by serial number. Add the device again and its Zones
card offers **Use these zones again**. That changes nothing on the router. If its firewall has
changed since, the card lists what's different, and nothing is written until you click **Apply**.

A device without a serial number, and one removed while its zones were off, has nothing kept.

## Ports and the faceplate

The faceplate mirrors the physical front panel — copper staggered odd above even as the
hardware is, SFP cages and QSFP breakout lanes grouped separately. Bridges and bonds aren't on
the front panel, so they sit in a **Virtual** strip below it. A QSFP cage is drawn as one port when
it's empty or holds one 40G or 100G module; clicking it selects its first lane, which that
module uses. Its lanes are drawn one by one, each with its own state, once a breakout cable
links on any of them. Every lane is always listed in the port table below.

A port that can supply PoE has a lightning bolt in its top corner: gray when it isn't powering
anything, yellow when it is, with the watts it's drawing under it (#632).

Some models have their layout built in, so the faceplate matches the panel without any setting:
CRS354-48P-4S+2Q+, CRS510-8XS-2XQ, CRS317-1G-16S+, CRS328-24P-4S+, CCR2216-1G-12XS-2XQ and
CRS518-16XS-2XQ (#288). Other models use the generic layout.

Four models are drawn to scale, like the front of the unit (#762): CRS328-4C-20S-4S+, CRS326-24S+2Q+,
CRS317-1G-16S+ and CRS310-1G-5S-4S+. The drawing shrinks and grows with the page, so **ports per row**
and **top row** aren't offered. Each port's link lights are where the unit has them, in the color of
the link's speed (the same colors as **Speed** under [Port colors](#port-colors)). A light printed
**1G** or **10G**, and the second light of an SFP+ port, is lit only at that speed. A combo port shows both its
sockets, `1F` for SFP and `1T` for copper, and the link is on the one in use; clicking either selects the
port. The serial console is only there to match the unit. If a device's ports don't match the
drawing, or **Settings → Preferences → Appearance → Faceplate ports** is set to **Tiles**, the usual
faceplate is used.

Ports are identified by RouterOS's **factory name**, not their display name, so renaming a port
to something useful does not move it into the wrong group or cost it its label or position.
Where a port has been renamed, the factory name is shown beneath it.

Negotiated link rate and SFP module details — type, connector, vendor part number — are read
from the device rather than guessed from the port's name, which also distinguishes an empty
cage from a copper port. A combo port linked on its copper socket says **copper**. A module is drawn
in its cage whether or not it has a link: two bores for fiber, a small jack for RJ45. Hover the port
for its part number. The port table lists each
kind of port together: Ethernet, SFP, combo, SFP+, SFP28, then QSFP.

A port's **Comment** is its interface comment, or, where that's empty, the comment on its
bridge port (Bridge → Ports in WinBox), which is where many people put them (#290). Editing a
port's comment here sets the interface comment. The column is hidden when no port has a
comment.

By default (**Fit to width**) the faceplate is laid out on one line like the front of the unit
(#582): Ethernet in two rows when there are more than 12 ports (24 over 24 on a 48-port switch),
then the SFP and QSFP cages, with a management port such as a CRS354's ether49 apart at the end
under **MGMT**. The whole faceplate is scaled as one piece to fit the page, so the ports grow
and shrink with the window instead of wrapping onto more lines; the header shows the size, such
as **Fit to width (65%)**. It's never drawn larger than full size. Hover a port for its name when
the numbers get small.

Use **ports per row** in the faceplate header if the default does not suit your hardware;
it's remembered for each device in your browser, and a device you haven't set yet uses the last
choice you made. Next to it, **top row** says which ports are on top: `2 4 6`, as on
MikroTik's switches, with port 1 at the bottom left (#582), or `1 3 5` if you'd rather (#277). It appears
when the Ethernet ports sit in two rows, and is remembered per model in your browser. A choice you make there overrides the model's built-in Ethernet layout.

Selecting a port shows its throughput for the chosen range, in bytes per second (**B/s**) or bits
per second (**bps**, as WinBox and link speeds show); your choice is remembered in this browser.
Until you choose, it follows **Settings → Preferences → Appearance → Traffic graphs**: bps with **Rate**, B/s
with **Volume**.
Under it, **Errors & drops** shows how
many receive and transmit errors, drops and transmit-queue drops the port had in that range, with
a small chart of them when there were any, or "0 errors · 0 drops in this range" when there were
none (#402). They're kept apart from the throughput so a few
aren't flattened by gigabit traffic. Drops are counted from 1.1.0-beta.26 on.

The **Port Info** card beside the graphs shows the port's name, its factory name if it was
renamed, and its comment (or the bridge port's comment when the port has none), then the link
(status, rate, duplex, auto-negotiation, flow control) and, for a port in a bridge, its **VLANs** (#582): access, hybrid or
trunk, the VLAN untagged traffic goes into (PVID, or the native VLAN on a hybrid port), and the VLANs it carries
tagged, with their names. A long tagged list is shortened to ranges; hover it for the names. When
the bridge has VLAN filtering off, it says so instead, as the port then passes every VLAN as it
comes.

### Access, hybrid and trunk ports

Each port in a VLAN-filtering bridge has a small letter on the faceplate
([#735](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/735)), with the count of each
above it:

- **A**, access: one VLAN, untagged. A port left as RouterOS adds it is an access port in VLAN 1.
- **H**, hybrid: tagged VLANs, plus one untagged VLAN for devices that don't use VLANs.
- **T**, trunk: tagged VLANs only. Untagged frames are dropped (`frame-types=admit-only-vlan-tagged`).

A bond's members show the bond's letter. A port outside a bridge, or in one that doesn't filter
VLANs, has none.

### Port colors

**Port colors**, above the faceplate, lights a strip under each port, like Etherlighting
([#590](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/590)). It's set per device
and starts **Off**.

- **VLANs**: the strip is the port's native (untagged) VLAN, with a small tick under it for each
  VLAN it carries tagged: up to four, then **+N**. An access port is a plain strip. A
  trunk has a dark strip with its ticks, and a port outside a VLAN-filtering bridge a dark strip
  alone. A bond's members show the bond's VLANs. Each VLAN keeps its color on every device; VLAN 1
  is grey. Hover a strip for its VLANs by name; the VLANs on the device are listed beside the
  switch. Click a VLAN's color in that list to pick another: it changes for that VLAN on every
  device. The **×** beside it puts back the color it started with. Like tags, VLAN colors are kept
  in MikroMan; nothing is sent to the router.
- **Tags**: the strip is the port's tags' colors (below). A port with two or three tags gets a
  piece for each; with more, the first two and a grey piece.
- **Speed**: the strip is the speed the port is linked at: amber for 10M and 100M, green for 1G,
  cyan for 2.5G and 5G, blue for 10G, purple for 25G and pink for 40G and faster. It's dark with
  no link. The speeds in use are listed beside the switch, so a 10G port that linked at 1G stands out.
- **Bridges** (#631): the strip is the color of the bridge the port is in, dark when it's in
  none. A bond's members show the bond's bridge. A bridge's color comes from its name, so
  `bridge` is the same color on every switch. The bridges are listed beside the switch. Click a
  bridge's color in that list to pick another (#642): it changes for every bridge of that name, on
  every device. The **×** beside it puts back the color it started with. Like VLAN colors, it's
  kept in MikroMan; nothing is sent to the router.
- **802.1X** (#631): the ports an 802.1X server runs on are lit green. It's read from the device
  when you choose it. Hover a port for the VLAN 802.1X put its device in.

When 802.1X puts a port's device in a VLAN other than the port's PVID, from RADIUS or a fallback
VLAN, the **VLANs** strip shows it (#656): a short unlit piece in the PVID's color, then the
802.1X VLAN's color, lit. Hover it to see which VLAN and how the device got there. It's read at
each poll, and at **Refresh** on the Ports tab, from the device's 802.1X sessions.

### Several switches at once

**Faceplates**, beside the device table on the Devices page, shows the devices the filters leave
as their faceplates, one above the other (#631). Pick **SW** for every switch, or narrow it by
site, tag or search. **Port colors** above them colors all of them the same way, without changing
what each device's own Ports tab shows, and is remembered in your browser. The first 12 are drawn
at once (each is read from its device), the rest with **Show the other N**. Click a device's
name to open its Ports tab. Select and double-click ports to change them, as on each device's
own faceplate. **All faceplates**, above the faceplate on a device's Ports tab, opens this view
for every switch. Devices read over SNMP have no faceplate and are left out.

### Port tags

Tags are names with a color, such as `guest-isolated` or `cameras`, that you put on ports. They're
kept in MikroMan and shared by every device; nothing is sent to the router.

Select one or more ports on the faceplate (shift-click for more) and click **Tags…**. Tick a tag to
put it on them, untick it to take it off; a half-ticked tag is on some of them, and stays so unless
you click it. Type a name and click **Add** for a new tag, picking its color from the dots first or
leaving the next free one. The color square beside a tag changes its color, and the bin deletes the
tag from every port on every device. Set **Port colors** to **Tags** to see them.

A tag can also keep clients on its ports apart: see [Client isolation](client-isolation.md).

### A port's MTU

A port's edit form takes its MTU, from 576 up to what the port's hardware takes. RouterOS calls
that `max-l2mtu`, and the field shows it ("up to 10218 on this port"). It varies by port: most
SFP+ and QSFP28 ports on CRS3xx and CRS5xx switches take 10218, while a CRS510's management port
(ether1) stops at 2028. RouterOS doesn't refuse a higher MTU; it keeps the most it can without
saying so. So the manager refuses one the port can't take, and reports it if the device keeps a
different value than asked.

The port's L2 MTU is raised with the MTU when it's too small, and is never lowered, so a port
raised for VLAN tags or jumbo frames keeps it. The MTU is only sent when you change it.

Jumbo frames switched between ports only need those ports' MTU raised. The bridge's own MTU
(see [Bridges](#bridges)) is only for the router's own traffic on the bridge.

### Power-cycling a PoE port

On a port that supplies PoE, **Power-cycle PoE** turns its power off for 5 seconds and back on,
which restarts the access point, camera or phone it powers (#291). It's in the selection bar
when that port is selected, and as a lightning icon on the port's row in the port table. If
management traffic reaches the device through that port, it asks first: the device being
powered may be carrying the manager's connection.

### Changing a port's VLAN

Selecting a port and setting it to **access**, **hybrid** or **trunk** writes three things: the PVID, the
bridge VLAN membership, and frame admission (`frame-types` and `ingress-filtering`).

For a hybrid port, pick the native VLAN and tick the tagged VLANs. It accepts both kinds of
frame: tagged frames for its tagged VLANs, and untagged frames, which join the native VLAN
(the PVID). So a device that doesn't use VLANs, such as a laptop or an unmanaged switch, works
on a hybrid port and lands in the native VLAN. The native VLAN is greyed out in the tagged list
because it is carried untagged. The text box below the checkboxes holds the same list, for
copying between switches, and accepts ranges such as `10,20,100-110`. A VLAN typed there that
the switch does not have yet is created on the bridge when you save.

For a trunk, tick the tagged VLANs. It drops untagged frames (`frame-types=admit-only-vlan-tagged`),
so it has no native VLAN. Before 1.3 both kinds were called a trunk: what's now hybrid was
**Trunk**, and what's now a trunk was **Trunk** with **Tagged only** ticked. Nothing changes on
the switch; only the names did.

Saving either one also takes the port out of any untagged VLAN other than its native one, so a
former access port stops sending its old VLAN untagged.

Unticking a VLAN removes the port from it. One exception: if the switch holds several VLANs
in one bridge VLAN entry (for example `vlan-ids=100-110`) and the port keeps some of them,
that entry is left alone and the editor tells you which VLANs are still tagged. Split the
entry on the VLANs tab to remove them.

An access port carries one VLAN, its PVID, untagged. Setting a port to access takes it out of
every other VLAN it was in, tagged or untagged, so a former trunk stops sending its VLANs. The
editor opens a port in the mode its frame admission says: a port that only admits untagged
frames shows as access, one that only admits tagged frames as a trunk, and one that admits both
and has tagged VLANs as hybrid.

!!! warning "This is a guarded change"
    Moving the port that carries management traffic is the most common way to lock a MikroTik
    out of itself. Every VLAN change runs through [Change Guard](change-guard.md), which
    predicts lockout before applying and lets the device restore itself if contact is lost.

### Timed changes

A port's VLAN change can change back by itself at a set time, from David's request in #580:
an event port moved to another VLAN for a day, say. In the port editor, tick **Change back at
a set time** under the VLAN settings and pick when. It's in your browser's time, and suggests
this time tomorrow.

After the change is applied, and once Change Guard has confirmed it, the manager adds a
`/system script` and a one-time `/system scheduler` entry to the switch, both named
`mtm-timed-<number>`. At that time the switch runs the script, which puts back only what the
change touched: the port's PVID, frame admission and its membership of each bridge VLAN entry.
Other ports in those entries, and anything else changed on the switch in the meantime, are left
alone. A VLAN entry the change created is removed again once it's empty. Then the entry and the
script remove themselves. The switch does all this by itself, so it happens even if the manager
is down. The switch's own clock decides when, so the manager sets the entry by that clock: a
switch whose clock is off still changes back at the right moment, and the editor says if its
clock is more than two minutes off.

**Operations → Timed Changes** lists them all. A device's **Ports** tab shows its own.
You can change the time, cancel (the port keeps its current settings, and the entry is removed
from the switch) or **Change back now**, which runs under Change Guard. Afterwards the manager
reads the port and marks it:

| Status | Meaning |
| --- | --- |
| Changed back | The port is as it was before the change |
| Not back as it was | The port isn't as it was before the change; the list says what. It also says whether the switch's log shows the script ran (and any step that failed), and whether the port was changed again after the timed change was set |
| Didn't run | The switch was off or restarting at that time. RouterOS doesn't run a one-time entry whose time has passed, so the entry is removed. Use **Change back now** |
| Removed from switch | The entry disappeared before its time: removed by hand, or the configuration was reset |

The last three also raise the **Timed change failed** alert (see [Alerting](alerting.md)). A
switch the manager can't reach is checked again every few minutes.

A finished timed change can be removed from the list with **Remove**, or all of them at once with
**Clear Finished**. This only deletes the manager's record: nothing is left on the switch by then
(the entry and its script remove themselves when they run, and cancelling or a missed or removed
entry takes them away), so the switch isn't contacted. A timed change still to happen has to be
cancelled first.

### Bonds

A bond's member ports don't take part in the bridge: the bond is the bridge port, so its PVID,
VLANs, VLAN interfaces and addresses all go on the bond. The members keep only their link
settings (speed, flow control, FEC). On the faceplate, each bond has its own color: its member
ports are shaded in it, the bond tile and its tags in the port table use it, and the legend above
the faceplate names each bond.

Configuring a member port says which bond it's in and has a button to open the bond instead; it
has no VLAN settings. The bond's own dialog has the same VLAN settings as a port, once the bond is
in a bridge (select it and use **Move to bridge** if it isn't). Only a change is sent.

Creating a bond from ports that are in a bridge puts the bond in their place: it joins the same
bridge with the first member's port settings and takes over every VLAN its members were on. Leave
the VLAN mode at **No change** to keep that, or set access, hybrid or trunk to change it as the
bond is created.

The VLANs tab and the server refuse a bond member in a VLAN's port list, naming the bond to use
instead.

### Moving ports between bridges

Select one or more ports on the faceplate (shift-click for several) and choose **Move to
bridge** (#258). Pick an existing bridge, **New bridge…** to create one (RSTP, VLAN filtering
off), or **No bridge** to take the ports out, for a routed port with an address of its own. A
bond moves as one; its member ports, and ports a service such as CAPsMAN added to a bridge by
itself, can't be moved by hand.

A port's VLAN settings belong to its old bridge, so after the move its PVID is 1 and it admits
all frames, and the old bridge's VLAN table no longer lists it. Set its VLANs again in the new
bridge if it uses VLAN filtering.

If a port being moved into a bridge has an IP address or a DHCP client, the move stops and
says so: an address on a port stops working once the port is in a bridge, which is how a
router's WAN port gets cut off. You can still go ahead with **Move anyway**.

The **Bridge** column of the port table shows each port's bridge, marked **HW** when the
switch chip forwards its traffic and **CPU** when the CPU does. A MikroTik switch chip
hardware-switches one bridge, so ports in a second bridge are switched by the CPU: slower, and
CPU load grows with traffic. MikroTik documents CRS1xx and CRS2xx as able to offload several
bridges, but a CRS112 on RouterOS 7.24.5 didn't, so the move dialog warns on every model. The
result reads the device's own flag after the move (and waits a little longer for it where the
target bridge is already hardware switched), and the Bridge column shows the answer. To keep
networks apart on a switch, VLANs on one bridge keep hardware switching; on a router, a separate
bridge for a guest or IoT network is common, and usually carries little traffic.

The **Horizon** column shows each bridge port's horizon (#643), blank when it has none. Ports of a
bridge that share a horizon don't forward to each other; [Client isolation](client-isolation.md)
sets them.

To delete a bridge, double-click it on the faceplate and choose **Delete bridge**. Only a bridge
with no ports, addresses, VLAN interfaces or DHCP server can be deleted.

Moving ports and deleting bridges run through [Change Guard](change-guard.md): moving the port
management traffic arrives on out of its bridge is predicted as a lockout before anything is
applied.

### VLANs in the switch chip's table

Older switch chips, such as the Atheros 8327 in a hAP ac² and the chips in the RB951 and hEX
lite, can't hardware-switch a bridge with VLAN filtering on: turning it on moves that bridge's
switching to the CPU. On these chips VLANs belong in the switch chip's own table (**Switch,
VLAN** in WinBox), with each port's VLAN mode, VLAN header and default VLAN.

On such a device the **VLANs** tab shows a **Switch Chip VLANs** card with that table and the
port settings (#278), and no longer suggests turning on bridge VLAN filtering. Bridge VLANs can
still be added or copied from another switch below it
([#593](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/593)); on these chips
they're switched by the CPU, which suits low traffic. You can edit the switch chip's table in the
card:

- **Add switch VLAN** adds an entry: a VLAN ID and its member ports. Include the CPU port
  (`switch1-cpu`) for a VLAN the router itself needs to reach, such as one with a VLAN interface
  on it; it's ticked to start with.
- The pencil on an entry changes its ports or turns it on or off; the bin removes it.
- Each port's **VLAN mode**, **VLAN header** and **default VLAN** are set in the table below,
  with a save button that appears once you change a value. Hover a mode or header to see what
  it does. `secure` with `always-strip` and a default VLAN is a typical access port;
  `add-if-missing` a typical trunk.

The CRS1xx/2xx switches (CRS112, CRS125, CRS226 and others) have a switch chip of their own kind
([#592](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/592)). Their entries
name no switch, and their ports have no VLAN mode or header, so the card has the VLAN table
alone. Tagging on those chips is set in the switch's egress VLAN tags and ingress VLAN
translation, which MikroMan doesn't edit yet: set them in WinBox (**Switch**).

Every change runs through [Change Guard](change-guard.md) with auto-revert required. The
lockout check can't model the switch chip, so it can't tell you in advance that a change is
safe; instead, if the device stops answering, it restores its previous configuration. These
changes use a binary restore point, so a revert also restarts the device. Where auto-revert
can't be armed (Change Guard turned off, or a login without the `policy` permission), the
change is refused rather than run unprotected. Chips that do VLAN
filtering in hardware on RouterOS 7 (CRS3xx and other Marvell switches, and the hEX's MT7621)
use bridge VLAN filtering as described above and don't show the card.

### VLAN interfaces

Routers often carry VLANs as VLAN interfaces (`/interface vlan`, **Interfaces, VLAN** in WinBox)
on a port, with no bridge VLAN table at all: the router-on-a-stick layout on a CCR, CHR or RB.
When a device has any, the **VLANs** tab lists them in a **VLAN Interfaces** card (#309): VLAN
ID, name, parent, addresses (IPv4, and IPv6 other than link-local), MTU, state and comment.

The label next to the parent says what it is:

- **port**: a physical port, the usual router-on-a-stick layout
- **bridge, filtering**: a bridge with VLAN filtering; the VLAN interface is how the device
  itself joins that VLAN, and the bridge VLAN table above decides which ports carry it
- **bridge, no filtering**: a bridge without VLAN filtering; only the device itself sees the
  tag, nothing is enforced on the bridge's ports
- **bond**, or **Q-in-Q** for a VLAN stacked on another VLAN interface

A VLAN interface tagged with the 802.1ad service tag (0x88a8) rather than 802.1Q is marked
**service tag**. Tick **Service tag (802.1ad)** in the form for one on a Q-in-Q bridge (see
[Q-in-Q and MVRP](#q-in-q-and-mvrp)) (#449).

A VLAN interface with **MVRP** on is marked **MVRP**: it declares its VLAN to MVRP neighbours on
its parent, so switches running MVRP add the VLAN to their links toward this device. Tick
**MVRP** in the form to turn it on. It needs RouterOS 7.15 or later, and the form only offers it
on a device that has it.

The card is read live from the device each time the tab opens and every minute while it's open.

With write access you can add, edit and remove VLAN interfaces there. **Add VLAN interface**
takes a VLAN ID, the parent it's tagged on, a name (`vlan` and the ID if left blank), an MTU, a
comment, and optionally an IP address to put on it straight away. The pencil edits the same
settings except the address; change addresses under **Config**, **IP Addresses**. Every change
runs under [Change Guard](change-guard.md):

- Changing the VLAN ID or the parent of the VLAN interface the manager reaches the device
  through, or disabling or removing it, is predicted as a lockout and needs your confirmation.
  That includes a VLAN it's stacked on (Q-in-Q).
- Changing that interface's MTU can't be simulated, so it requires auto-revert.
- Renaming moves nothing: RouterOS renames every reference to the interface with it.

On a bridge with VLAN filtering, a new VLAN interface only gets traffic once the bridge itself
is a tagged member of that VLAN in the bridge VLAN table; the form reminds you when the parent
is a bridge. Removing a VLAN interface removes its addresses too; RouterOS would otherwise keep
them on a missing interface, marked invalid.

## Bridges

The **Bridges** tab lists every bridge on the device (#284): whether it's running, its spanning
tree mode and priority, its comment, its ports, whether VLAN filtering is on and which VLANs
have entries, and the addresses on it. Each VLAN is listed once; VLANs that RouterOS only added
by itself, for a port's PVID or a wifi interface, are marked **(dynamic)**. A port switched by the CPU rather than the switch chip
has a small chip icon; hover a port for its PVID and spanning tree role.

- **New bridge** creates an empty one, with RSTP unless you choose otherwise. Add ports to it
  on the **Ports** tab (see [Moving ports between bridges](#moving-ports-between-bridges)).
- **Edit** renames it, changes its spanning tree mode or priority (0 to 61440 in steps of
  4096; the lowest wins the root election), changes its comment or MTU, or turns it off.
  Renaming keeps its ports, VLANs and addresses.
- **MTU** is `auto` by default: RouterOS uses the lowest MTU of the bridge's ports. Set a
  number, or `auto` to go back. The bridge's MTU is for the router's own traffic on the bridge:
  its address, routing in and out, and VLAN interfaces on it. Jumbo frames switched between
  ports don't use it; they only need those ports' MTU raised (see
  [A port's MTU](#a-ports-mtu)).

  A bridge's MTU can't be more than the smallest L2 MTU of its ports, and the field says what
  that is. Asked for more, the manager names the ports that are too small, because RouterOS's
  own answer is only "could not set mtu". Raise those ports' MTU on the **Ports** tab first. A
  port whose hardware can't go that high, such as a CRS510's 2028-byte management port, has to
  leave the bridge instead.
- **turn on / turn off** next to VLAN filtering works as it does from the faceplate.
- **Edit** (or **Add one**) next to the addresses opens the bridge's addresses under it: add
  one, change one in place, or remove one, the same as **Config**, **IP Addresses** (see
  [IP addresses](#ip-addresses)) but only for this bridge (from
  [@ronchan44](https://github.com/ronchan44)'s #466). Moving an address to a new subnet offers
  to move the bridge's DHCP server too; see [IP addresses](#ip-addresses).
- **+ Add EoIP, wireless, VLAN…** under a bridge's ports adds an interface that isn't on the
  **Ports** tab's faceplate: EoIP, VXLAN, VPLS, veth, VLAN, wifi or wlan interfaces (from
  [@ronchan44](https://github.com/ronchan44)'s #466). One already in another bridge moves
  from it. A wifi interface CAPsMAN added to a bridge by itself is listed but can't be chosen.
  An interface with an address of its own asks first, because the address stops working once
  it's a bridge port, and then runs with auto-revert. Routed interfaces (WireGuard, GRE, IPIP,
  PPP and the like) carry IP rather than Ethernet frames, so RouterOS can't bridge them and
  the manager says so.
- Click a port, then **Remove from bridge** to take it out. This works for any static port,
  Ethernet and SFP included.
- The bin deletes a bridge with no ports, addresses or VLAN entries.

Everything runs through [Change Guard](change-guard.md). Renaming the bridge the manager
connects through, or changing its spanning tree or MTU, can't be simulated, so it runs with
auto-revert required; turning that bridge off is predicted as a lockout and asks first.

### Q-in-Q and MVRP

The bridge's **Edit** form and its ports cover 802.1ad Q-in-Q, tag stacking and MVRP (#449).

- **VLAN tag (EtherType)** is the tag the bridge reads as the VLAN: 0x8100 (802.1Q, the
  default), 0x88a8 (the 802.1ad service tag) or 0x9100. It takes effect with VLAN filtering on.
  With 0x88a8, a customer's 802.1Q tags pass through inside the service VLAN, and a VLAN
  interface on the bridge needs **Service tag** ticked. A bridge reading anything other than
  0x8100 shows a **Q-in-Q** label. Some switch chips only do 0x8100 in hardware (MikroTik lists
  the 88E6393X, 88E6191X and 88E6190 as having no Q-in-Q), and switch the rest on the CPU.
- **MVRP** registers VLANs with neighbouring switches. A VLAN a neighbour registers makes that
  port a tagged member of it, dynamically. The setting only shows when the device's RouterOS
  has MVRP.
- Both are VLAN filtering settings: RouterOS only shows them with VLAN filtering on, so on a
  bridge with filtering off the form asks you to turn it on first.
- Click a port to set its **tag stacking**: every frame in is treated as untagged and gets the
  port's PVID as an outer tag, over any tag it had. On a bridge with MVRP, the same panel sets the
  port's **applicant** (normal, or non-participant: sends nothing) and **registrar** (normal, or
  fixed: ignores registrations and stays in its configured VLANs). A port with tag stacking is
  marked **TS**.
- On a bridge running MVRP, a table lists each port's **registered** and **declared** VLANs, read
  from the device when the tab opens.
- Changing a port's VLANs on a bridge running MVRP (#637) sets only its PVID and frame types:
  nothing is added to the bridge VLAN table, which is MVRP's to keep. RouterOS puts the port in
  its PVID's VLAN by itself, and MVRP carries the VLANs over the links between switches. The port
  is still taken off the VLANs it leaves.
- **MVRP forbidden ports** are set per VLAN, on the **VLANs** tab: adding or editing a VLAN on a
  bridge running MVRP shows the field. A forbidden port never registers that VLAN from a
  neighbour and never declares it, so MVRP can't extend the VLAN over that link. It needs
  RouterOS 7.15 or later. The VLANs table shows the forbidden ports in their own column when any
  VLAN has some.
- A **VLAN interface** can declare its VLAN over MVRP too: tick **MVRP** on it in the VLAN
  Interfaces card (see [VLAN interfaces](#vlan-interfaces)).
- The **VLANs** tab marks a VLAN RouterOS added by itself with a **Dynamic** label and what
  added it, as RouterOS reports it: **MVRP** for one a neighbour registered, **PVID** for one
  made for a port's PVID (#579). It goes away when nothing needs it any more. **+ dynamic** means
  a configured VLAN that RouterOS also added ports to.
- A port's **Access VLAN** and **Native VLAN** take a VLAN the switch doesn't have yet: pick
  **Other VLAN ID…** and type it. With MVRP, a VLAN only reaches a switch once a port somewhere
  uses it, so it may not be in the list. Saving adds it to the bridge.

On the bridge or port the manager connects through, these run with auto-revert required.

Editing a VLAN on the **VLANs** tab keeps the parts of the entry the form doesn't show: its
comment (shown as the VLAN's name), whether it's disabled, and its forbidden ports. Before
1.1.0-beta.62, an edit dropped them.

### ARP, DHCP snooping trust and horizon

- **ARP** on the bridge's **Edit** form sets how the bridge answers ARP (#485): **Enabled** (the
  default), **Proxy ARP**, **Local proxy ARP**, **Reply only** (only addresses with a static ARP
  entry, which DHCP can add with "Add ARP for leases") or **Disabled**. Reply only and Disabled
  show a warning, because anything without a static entry, the manager included, can't reach the
  router through the bridge. On the bridge the manager connects through, the change runs with
  auto-revert.
- Click a port for **Trusted** and **Horizon** (#506). With DHCP snooping on the bridge, only
  trusted ports may carry DHCP server replies, so tick it on the port towards your DHCP server;
  the panel says when snooping is off on that bridge and Trusted has no effect yet. Ports with
  the same **Horizon** number don't forward to each other; leave it empty for none. On the port
  the manager connects through, both run with auto-revert.

### A port's spanning tree

Click a port on a bridge running spanning tree to set how it takes part. The panel shows the
port's role now (root, designated, alternate) and whether it's running as an edge port.

- **Port priority** (0 to 240 in steps of 16, default 0x80) and **path cost** decide which of
  two links to the same switch becomes the root port: the lower path cost, then the lower
  priority. RouterOS works out the path cost itself unless you set one, and doesn't show it
  then; empty the field to go back to that.
- **Edge**: an edge port goes straight to forwarding, for end devices. **Auto** treats a port as
  an edge until a BPDU arrives. **Yes** and **No** force it; the **discover** choices start
  that way and change on what the port hears.
- **Point-to-point**: whether the port is a direct link to one other switch, which lets RSTP
  change its state quickly. **Auto** goes by duplex.
- **BPDU guard** shuts the port the moment a BPDU arrives: for ports to end devices only. The
  panel warns before you turn it on for a port that is the root, alternate or backup port,
  since a switch is sending it BPDUs.
- **Restricted role**: the port can never become the root port, so equipment beyond it can't
  take over as root. For ports facing equipment you don't control.
- **Restricted TCN**: topology changes heard on the port aren't passed on, so they don't flush
  the MAC tables of the rest of the network.

These run under [Change Guard](change-guard.md), with auto-revert on the port the manager
connects through: BPDU guard, an edge setting or a restricted role on the wrong port can take a
link down. Each bridge's own priority is set from its **Edit** form, or for a whole site from
the **Spanning Tree** card on the [Topology](topology.md#the-spanning-tree-card) page.

## 802.1X

Switches and routers have an **802.1X** tab (#360) for port authentication: a port with 802.1X
passes nothing until a device on it authenticates against a RADIUS server, such as
[User Manager](user-manager.md#8021x-with-user-manager).

- **Ports that authenticate:** turn 802.1X on for a port, with 802.1X, MAC authentication or
  both (MAC is tried after three unanswered 802.1X attempts). A port can put devices in a
  **guest VLAN** when they don't do 802.1X (only with 802.1X alone, as RouterOS requires), a
  **reject VLAN** when RADIUS says no, and a **server down VLAN** when RADIUS doesn't answer.
  These, and VLANs RADIUS assigns, need VLAN filtering on the bridge. Each port shows its
  state: authorized, un-authorized, rejected or down.
- **The port's PVID as the fallback** (#656): each of the three VLANs can be **None** (the
  device is blocked), the **port's PVID**, or another VLAN. A new port starts with the port's
  PVID, so a device RADIUS doesn't know lands where it would without 802.1X, and only the
  devices RADIUS knows get a VLAN from it. That suits MAC authentication with most devices not
  in RADIUS: RADIUS refuses an unknown MAC, and the reject VLAN puts it in the PVID. An existing
  port keeps what it has; when one of its VLANs is None, the form offers to put those devices in
  the port's PVID. The PVID choice needs a bridge with VLAN filtering.
- **Many ports at once** (#670): **Add many ports** turns 802.1X on for every port you pick,
  with the same settings. A fallback set to **Each port's PVID** uses each port's own PVID, so
  access ports in different VLANs each fall back to their own. The list shows each port's PVID;
  **Those with a PVID** picks the ports in a bridge with VLAN filtering, and ports without one are
  named, with an offer to leave them out. It's one change under Change Guard: **Review changes**
  lists every port, and picking the port the device is managed through asks first. RouterOS adds
  the ports one by one, so if it refuses one, the ports before it stay and the message says how
  far it got.
- **Changing the PVID:** a fallback VLAN that's the same as the port's PVID moves with it when
  you change the port's PVID in MikroMan, in the same change. **Review changes** shows
  both: the bridge port and the 802.1X server. A timed change leaves them, since the switch
  puts back only the port when the time comes. A fallback VLAN set to anything else stays as it
  is, and so does 802.1X on an interface list.
- **Authenticated now:** each device that's in, with its MAC, user, how it got in (802.1X, MAC,
  or one of the fallback VLANs) and its VLAN.
- **RADIUS servers:** the servers this device asks for 802.1X. Shared secrets are never shown;
  leave the field empty when editing to keep the one there.
- **This device authenticating upstream:** a supplicant on an uplink into a switch that requires
  802.1X, with its EAP methods, identity and password or client certificate.

Turning 802.1X on blocks a port until something authenticates, and a refused supplicant loses
its uplink. Both run under Change Guard: on the port the device is managed through, it asks
first and arms auto-revert. **Review changes** shows the RouterOS commands before they're sent.
RouterOS has no 802.1X on SMIPS devices (hAP lite, hAP mini); the tab says so there.

## Routing between VLANs in hardware

On a device whose switch chip supports it (Marvell 98DX: CRS3xx, CRS5xx, CCR2116, CCR2216),
the **VLANs** tab has an **L3 Hardware Offloading** card (#254). It shows:

- whether offloading is on, and the switch chip;
- which VLAN interfaces have addresses, so which VLANs the device routes between;
- while it's on, how many hosts and routes the chip handles, and how many entries go to the CPU
  (that count always includes the device's own addresses);
- routed VLANs whose bridge doesn't have VLAN filtering on: only VLAN interfaces on a
  hardware-offloaded, VLAN-filtering bridge are routed in hardware;
- how many forward-chain firewall rules and NAT rules the device has.

**Turn on** / **Turn off** sets `/interface/ethernet/switch l3-hw-offloading` under Change Guard,
since the chip reprograms its tables and forwarding can stop briefly. Offloaded traffic
bypasses the CPU, so **firewall filter and NAT rules no longer apply to traffic routed between
the VLANs**. When the device has forward-chain or NAT rules, turning offloading on asks you to
confirm that nothing relies on them for that traffic. FastTracked connections can still be
offloaded on chips that support it.

When a supported device routes between two or more VLANs with offloading off, Config Health
reports *Routing between VLANs runs on the CPU*. There's no one-click fix: whether to trade the
firewall for speed is your call.

## Routes

The **Routing** tab's **IPv4 Routes** lists the device's routes with their routing table (VRF),
and adds or removes static routes through [Change Guard](change-guard.md); a route can be put in
any routing table the device has (#328). **IPv6 Routes** lists the IPv6 routing table (#312):
destination, gateway, table, distance, whether it's active and how it was learned (static,
connected, OSPF, BGP and so on), and blackhole or unreachable routes. Static IPv6 routes can be added
and removed as on IPv4 (#565): a prefix (`::/0` for the default route), and a gateway that's an IPv6
address or an interface. A link-local gateway names its interface, `fe80::1%ether1`, since every
interface has the same `fe80::/64`. Like other IPv6 changes, these run with Change Guard's
auto-revert.
Devices with IPv6 turned off, or without the ipv6 package, say so rather than showing an empty table.

### Routing rules

**Rules** lists the device's policy routing rules (`/routing/rule`, or `/ip/route/rule` on
RouterOS 6) in the order RouterOS tries them, from Ron's request in #370. Each shows what it
matches (source, destination, routing mark, in interface) and what it does; for a lookup, click
the action to see that table's routes under the rule. The first rule that matches decides, so
the tab flags:

- a rule that's the **same as an earlier one**, or that an earlier rule **already covers** (for
  example `192.168.52.0/24` after `192.168.0.0/16`): it never applies;
- a lookup in a **table that doesn't exist** (RouterOS 7);
- a lookup in a **table with no active routes**; with *Look up only in table* that traffic is
  unreachable.

A rule with `min-prefix` can pass traffic on to the next rule, so it's never counted as covering
the ones after it. Rules can be added (at the end) and removed through
[Change Guard](change-guard.md), with **Review changes** first if you like.

### VRFs

**VRFs** (from [@ronchan44](https://github.com/ronchan44)'s #484) lists the router's VRFs in the order RouterOS
matches them, each with its interfaces and how many connected and static routes its table has.
A VRF is a separate routing instance: its interfaces' connected routes go into its own routing
table, named after it. Operators and admins can add, change and remove VRFs through
[Change Guard](change-guard.md), with **Review changes** first if you like:

- A new VRF goes above the built-in `main`, which takes every interface no VRF above it lists.
  One that sits below `main` gets no interfaces; the tab says so and offers **Move it above main**.
- An interface belongs to one VRF. The interface MikroMan reaches the router on can't be
  put in a VRF: services such as the API answer in `main`, so the router would be cut off.
- Removing a VRF puts its interfaces back in `main`; its static routes stay in their table until
  you remove them.

**Route Leaks** lists the static routes that cross between VRFs: a route in one table whose
gateway is in another. To add one, use **IPv4 Routes**: when the device has VRFs and the gateway
is an address, **Gateway is in** chooses the table it resolves in. It defaults to the route's own
VRF (RouterOS resolves a gateway in `main` unless told otherwise, so MikroMan adds
`@vrf` for you); choosing another VRF, or `main` for a route in a VRF, leaks the route, and the
form shows the gateway it sends, such as `172.16.1.1@main`.

### OSPF areas and ranges

The **OSPF** sub-tab lists the router's instances, areas, area ranges, interface templates and
neighbours. Areas and ranges can be added, edited and removed there (from
[@ronchan44](https://github.com/ronchan44)'s #606), under [Change Guard](change-guard.md), with
**Review changes** to see what would be sent first.

- An **area** has a name, an area ID (`0.0.0.1`, or just `1`), its instance and a type: **Normal**,
  **Stub** or **NSSA**. A stub or NSSA area can have a **Default cost** for the default route it is
  given, and **No summaries** makes it totally stubby. The backbone, `0.0.0.0`, is always normal.
- An **area range** is for an area border router: it sums up the area's networks inside a prefix
  (`10.1.0.0/16`) into one route for the other areas. Untick **Advertise** to keep those networks
  out of the other areas instead. Leave **Cost** empty for RouterOS to work it out.

These are RouterOS 7's OSPF settings.

### Routing filters

**Route Filters** (from [@ronchan44](https://github.com/ronchan44)'s #544) shows a RouterOS 7 router's filter rules
chain by chain, in the order RouterOS runs them (a route that reaches the end of a chain is
rejected), each in words above its rule text, with the BGP connections, BGP templates and OSPF
instances that use the chain. RouterOS 7 writes each rule as a script; MikroMan builds
it from fields, as on RouterOS 6:

- **Match**: destination (a prefix, and its subnets or exactly it, or an address list), prefix
  length (`24` or `16-24`), protocol, address family, BGP AS path, the BGP peer's AS, OSPF route
  type and the routing table the route came from. Empty matches any.
- **Then**: set the distance, local preference, MED, prepend the router's own AS, add BGP
  communities, set the preferred source or blackhole, and accept, reject, return to the calling
  chain, or jump to another chain.

The form shows the rule it will write, such as
`if (dst in 10.0.0.0/8 && dst-len in 8-24) { set bgp-local-pref 200; accept; }`. **Text**
edits the rule as RouterOS writes it, for anything the fields don't cover (`else`, `||`, other
properties); RouterOS checks it when it's saved and says what's wrong. **Edit** opens a rule in
the fields when it's of their shape, and as text otherwise. Rules can be moved up and down within
their chain, turned off and on, and removed. Every change runs under
[Change Guard](change-guard.md), with **Review changes** first if you like.

The AS path is RouterOS 7's own kind of regular expression, which matches AS numbers rather than
text: `^65001` (from AS 65001), `65001$` (originated by it), `^(65001|65002)`. RouterOS 6
patterns such as `^65001_` don't carry over. On RouterOS 6 the tab keeps the simple form
(chain, action, prefix).

## Tools

All of these run **on the device**, not from the manager, so they see the network from where
the device sits.

Where a tool takes an interface, type to find it by name or comment. PPPoE clients'
sessions (`<pppoe-user>`) aren't listed, only counted; type a name to find one, to watch a
subscriber with Torch, say.

| Tool | Notes |
|---|---|
| Ping | Reachability with RTT and loss |
| Traceroute | Hop-by-hop path |
| IP Scan | ARP sweep of a subnet |
| Wake-on-LAN | Magic packet sent from the device |
| Packet capture | 5–60s sniff, downloaded as `.pcap`. Requires SSH |
| Bandwidth test | Between two managed devices; the target's test server is enabled and disabled for you, and the test signs in with a temporary user (`mtm-bandwidth-test`) that is removed afterwards. Adding it needs the [`policy` permission](#the-routeros-login-the-manager-uses) |
| Torch | Live traffic on one interface, flow by flow, refreshed every second (below) |

### Torch

**Torch** shows who is talking on an interface right now: protocol, source and destination
with ports, and each flow's TX and RX rate, busiest first, refreshed every second. Narrow it
by source, destination (IPv4 or IPv6, a single address or a prefix), port and protocol before
starting. It is RouterOS's own `/tool torch`, read over the API.

Torch costs the router CPU while it runs, so it is bounded: it stops when you press **Stop**
or leave the page, and by itself after 10 minutes. A device runs at most two at once. Traffic
that a switch chip forwards in hardware never reaches the CPU, so on a CRS switch Torch shows
only what the CPU handles. Operators and admins can use it, and each start is in the audit log.

### Web Admin

**Web Admin** at the top of a device's page opens its web interface (WebFig) in a new tab. It
asks the device where WebFig answers: over HTTPS when `www-ssl` is on (even with plain `www`
off, as [WebFig over HTTPS](security.md#webfig-over-https) leaves it), otherwise over HTTP,
each on the port the device uses (#335). If both are off it says so instead, and if `www-ssl`
has no certificate it warns that HTTPS may not answer (the Security tab's **Switch to HTTPS**
sets one up). When the device doesn't answer
the manager, it falls back to `http://` on the device's address.

### Terminal

The terminal opens an SSH shell on the device, for admins in the device's site. Operators
don't get one: a shell skips Change Guard and Review changes, so they make their changes
through the tabs and bulk commands instead.
The audit log records each session's start, who opened it, from which address, and when it
was refused (for example by the rate limit). **What is typed in the shell is not recorded.**
If you need a record of commands, turn on logging on the device itself (`/system logging`), or
use bulk commands, whose commands and output are kept.

Before 0.24.49 the address recorded was the manager's own proxy, not the user's.

## Syncing and polling

Devices are polled on three cadences — see [Polling and scaling](scaling.md) for the model and
for switching individual collectors off.

**Sync** forces a full collection immediately rather than waiting for the next cycle. It
honours the collector settings, so a collector you have switched off stays off.
When it finishes, every tab on the device's page reloads, so what you're looking at reflects
the sync straight away.

A tab's own **Refresh** reads what that tab shows. Most tabs read the device live each time.
The **VLANs** and **Radios** tabs show what the poller stored, so for operators and admins their
Refresh first reads just that part from the device (interfaces and VLANs, or the radios), then
reloads; for read-only accounts it reloads what's stored.
