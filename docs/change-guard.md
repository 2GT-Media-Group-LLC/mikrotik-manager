# Change Guard and Config Health

[← Documentation index](README.md)

RouterOS applies every command immediately and independently. There is no transaction,
no rollback, and no cross-object validation — so it will accept a change that severs the
very path you are managing the device over. MikroTik's own documented advice for enabling
VLAN filtering is to have a serial console ready.

Three layers address that. This page covers how they behave and how to configure them;
the [README](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/blob/main/README.md#what-makes-it-different) has the short version.

## Change Guard — device-side auto-revert

Before applying a protected change:

1. The device saves a **restore point** locally.
2. A **scheduler** is armed to reapply it after a timeout.
3. The change is applied.
4. Reachability is proven **on a brand-new connection** — not the one that made the change.
5. Confirmed → the scheduler is disarmed and the restore point deleted.
   Unreachable → nothing is done, and the device restores itself.

The restore point is saved *before* the scheduler is armed, so a rollback returns a
configuration containing neither the scheduler nor the change. It is self-cleaning, and
a revert loop is impossible.

Everything runs over the RouterOS API, so it works on devices with no SSH credentials
configured.

### A backup to go back to later

The restore point is deleted once a change is confirmed, so it can't undo a change that
reached the device fine but turned out to be wrong an hour later. For that, MikroMan first
saves an ordinary backup of the device, of type `pre-change`, with the note
**Before change:** and what the change was (#515, from David Coulson's design). Restore it
from the [Backups](backups.md#restoring) page like any other.

- It's best effort. A device MikroMan can't export, or an export that takes more than
  20 seconds, never holds the change up: the change goes ahead without one, and the backend
  log says why.
- It's skipped when the device already has a backup from the last 10 minutes, so a run of
  changes makes one backup, not one each.
- Backup restores and firmware updates don't make one: a firmware rollout takes its own
  `pre-upgrade` backup.
- The newest 20 per device are kept; older `pre-change` backups are deleted as new ones are
  saved. Other backup types are never touched.
- It runs with Change Guard turned off too, where it's the only way back.
- **Review changes** doesn't make one, since nothing is applied.

Turn it off with **Back up before each change** in the Change Guard settings.

### Covered changes

Every write that can take a device off the network runs under Change Guard. Some are
also simulated first, so a change predicted to cut management is stopped before it is
applied; the rest are protected by auto-revert alone.

| Area | Operations | Predicted? |
|---|---|---|
| Firewall filter | add, edit, enable/disable, move, delete | Yes, in rule order (see [Firewall rules](#firewall-rules)) |
| Firewall address lists | add, edit, enable/disable, remove | Yes |
| IPv6 firewall | filter, NAT and address lists: add, edit, enable/disable, move, delete | No; auto-revert only, required when the manager connects over IPv6 (see [Firewall rules](#firewall-rules)) |
| Bridge | VLAN filtering toggle | Yes |
| Bridge | move ports between bridges, create a bridge with the move, delete an empty bridge | Yes |
| Ports | PVID and tagged/untagged membership | Yes |
| Ports | enable/disable | Yes |
| Ports | MTU, FEC, flow control, speed, PoE | Flagged when the port carries management |
| Bridge VLANs | add, update, delete, copy from another switch | Yes |
| Addressing | IP address add, edit, remove | Yes |
| VLAN interfaces | add, edit, enable/disable, remove | Yes; an MTU change is flagged when the interface carries management |
| Routing | static route add, remove | Yes |
| Routing | routing rules, OSPF, BGP, routing tables, route filters | No |
| Routing | [WAN failover](wan-failover.md) setup, edit, remove | No; auto-revert required |
| Bonding | create, edit, delete | Flagged when a member or the bond carries management |
| Services | management service enable/disable | Yes |
| NAT | add, edit, move, delete | No |
| Simple queues | add, edit, remove | Flagged when the queue's target (and destination, if set) matches the manager's connection: its address, the device's management address, or an interface that carries management |
| Queue Tree | add, edit, enable/disable, remove | Flagged when the queue hangs on global or on an interface that carries management (#675) |
| WireGuard | interface enable/disable, delete | Yes; the tunnel the manager arrives through is read-only, below |
| WireGuard | interface edit, peers | Flagged when the tunnel carries management; the manager's own tunnel is read-only, below |
| Wireless | interface edit, enable/disable, delete; security profile edit, delete | Enable/disable and delete predicted; edits flagged when the interface carries management |
| Guest Wi-Fi | hotspot setup, server enable/disable, remove | Setup flagged when the chosen interface carries management |

"Flagged" means the change can't be simulated, but because it touches something the
manager's connection runs through, auto-revert becomes mandatory for it (see
[When protection is required](#when-protection-is-required)).

### The manager's WireGuard tunnel

When the manager reaches a device through WireGuard, that tunnel is left alone from here
(#205). It's the WireGuard interface that either holds the address the manager connects to,
or carries the device's route back to the manager. IPv4 and IPv6 both count, so an
IPv6-only tunnel is found too, and so is a device added by hostname (the address the
connection actually reached is the one looked for).

- The WireGuard page marks it **Protected**, says why, and shows the interface and every
  peer on it read-only: no switching off, editing or deleting, and no adding peers. The peer
  carrying the manager's address is marked *Manager*.
- The API refuses any change to that interface or its peers, including moving another
  peer onto it, with the reason.

Change it on the device itself (WinBox or the terminal), or move management off the tunnel
first. Other WireGuard interfaces work as before, under Change Guard.

Where the device doesn't track connections, the manager can't see its own address there,
so the peer carrying it can't be singled out (*Maybe manager* on every peer). The tunnel is
protected either way.

Creating a bond also moves the member ports' VLAN membership onto the bond, and deleting
it gives the ports their VLANs back. Before 0.24.44 a port tagged on a VLAN became a bond
that wasn't, and that VLAN stopped crossing the link.

Each guarded change takes a few seconds longer than an unguarded one: the device saves a
restore point first, and the manager proves it can still connect before disarming.

### One change at a time per device

While a protected change is being applied or verified, other writes to the same device
are refused with HTTP 409 and `code: "device_busy"`. A revert restores a backup taken
before its change, so a write that slipped in between would be undone with it. Reads,
diagnostics and the manager's own records (location, monitoring) are not affected.

### What you see when it fires

Verified end to end on a CRS running RouterOS 7.23.3 by deliberately deleting a switch's
own management address:

```
T+0      restore point saved, revert scheduler armed, change applied
T+0s     device drops off the network
T+40s    manager gives up after 4 fresh connection attempts and reports back
T+120s   device restores its own backup and reboots
T+3m     device is back, change undone, scheduler and restore point gone
```

The request returns **HTTP 200** with `guard.auto_reverting: true` and the message
*"Contact with the device was lost while applying this change. It is restoring itself and
should come back shortly."* — deliberately not an error. A change that also touches something
else, such as User Manager or a remote site's record, says what became of that instead.

This matters. The most dangerous changes sever the very connection carrying them, so the
API call times out even though the change succeeded on the device. **Reachability, not the
exception, decides the outcome.** A change that throws while the device is still reachable
is a genuine failure, and the guard is disarmed immediately so nothing reboots for nothing.

The exception is a change that fails partway: a bond half built, a VLAN entry removed but
not re-added, a restore that stopped in the middle. The device is then in neither the old
state nor the new one, so the revert is left armed and puts it back (#281). A step the device
clearly rejected before anything was written is an ordinary failure; a lost reply counts as
possibly applied.

The manager also won't keep a change once the revert is within 20 seconds of firing, or
past it: cancelling it then would race the revert. It leaves the revert to run and says so.
To cancel a revert it disables the scheduler, reads it back disabled, and only then removes
it, so a lost reply can't be mistaken for a revert that has already started.

### Guard history

Every protected change is recorded per device:

| Status | Meaning |
|---|---|
| `committed` | Change applied, device confirmed reachable, guard disarmed and proven gone |
| `reverted` | Contact lost; the device was left to restore itself |
| `failed` | Change rejected by the device; nothing applied, guard disarmed |
| `uncertain` | Change applied and the device is reachable, but the revert scheduler could not be confirmed removed, or was already gone, so the revert may already have run. The device may restore (or have restored) its previous configuration; the UI gives the time and says which. |

Disarming is only counted once the manager has re-read the device's schedulers and seen
the revert gone. A failed read is a failure, not an empty list: before 0.24.36 a timed-out
read could record `committed` while the revert stayed armed and later undid the change.
While a revert may still fire, the device stays locked against other protected changes.

### Settings

**Settings → Change Control → Change Guard** has all four (admins only; before 0.48.0 they could only
be set through the API).

| Setting | Default | Description |
|---|---|---|
| `change_guard_enabled` | `true` | Master switch. When off, routine guarded changes apply with no safety net, and changes that need protection (see below) are refused. |
| `change_guard_mode` | `binary` | See below. |
| `change_guard_timeout_sec` | `120` | How long the device waits before rescuing itself. |
| `change_guard_pre_backup` | `true` | Save a `pre-change` backup before each change ([above](#a-backup-to-go-back-to-later)). |

**Choosing a mode:**

| Mode | What the revert does | Reboots? | Login needs |
|---|---|---|---|
| `binary` (default) | Restores a `/system backup` taken just before the change: the whole configuration, exactly | **Yes** | the `policy` permission (the `full` group has it) |
| `script` | Puts back only the menus the change could touch, exactly | No | the `write` group is enough |

`binary` puts everything back, whatever the change did, at the cost of a reboot when it fires.

`script` avoids the reboot (#258). Before the change it reads the menus that kind of change
can touch and writes a restore for exactly those, kept on the device as `/system script`
entries the revert scheduler runs:

- rows the change edited are set back to their old values, rows it deleted are added back,
  and rows it created are removed (matched by RouterOS's internal ids, which survive edits);
- firewall filter and NAT are rebuilt in their old order, and only if every rule could be
  added back;
- the scheduler removes itself first, so a revert runs once.

It covers bridge and port changes (VLANs, PVID, moving ports between bridges, VLAN filtering,
bonds), port settings, IP addresses, static routes, services, firewall filter, NAT and address
lists. Any other change (bulk commands, firmware, routing protocols, WireGuard, wireless, the
hotspot) is protected with a binary restore point instead, even in script mode, and the guard
record says so. RouterOS 6 devices always use binary.

Before 0.48.0 script mode saved a full `/export` and imported it on revert. `/import` stops at
its first error, and a full export starts by adding objects that already exist, so the revert
stopped on its first lines and restored nothing. If you had set `change_guard_mode` to `script`,
your changes were not protected until this release.

**Choosing a timeout:** it must exceed the time the manager needs to verify reachability —
roughly 40 seconds across four connection attempts — with margin for a slow device. Too
short and a healthy device reverts a good change; too long and an outage lasts longer than
it needs to.

## Lockout prediction

Rather than blocklisting operations someone once decided were dangerous, the platform
reads live device state, resolves how the manager actually reaches the device, simulates
the proposed change against that model, and reports any invariant that flips from
satisfied to violated.

Two details make the result precise rather than merely cautious:

- The **manager's own address**, as the device sees it, is read from the device's
  connection tracking — rather than being treated as unknowable behind NAT. When other
  hosts (a monitoring tool, WinBox) are connected to the API port too, the manager picks
  out its own session by its source port; if it can't, it says so and works from the
  default gateway instead of guessing.
- Only what's needed is read from the device: the connections to its API port, and the
  routes whose prefix covers the manager's address (the device picks the longest of
  those, and they always include the default route). A router carrying a full BGP table
  used to be asked for every route and every tracked connection, which could take
  minutes; the same is true of the WireGuard page's tunnel check (#313).
- The **ingress port** is taken from the bridge forwarding table, so it is the port the
  traffic actually arrives on, not a guess from topology.

What the model follows:

- the address, the interface holding it, and a VLAN interface's parent port, so
  disabling `ether1` under `vlan10` is caught;
- the bridge and its VLAN table, including a VLAN interface reached through an access
  port whose PVID is that VLAN (tagged at the CPU, untagged on the wire);
- a bond holding the address, under its VLAN interface, or as the ingress port;
- the port holding the address, or the parent port of its VLAN interface, being moved into
  a bridge, where it would stop receiving management (#281);
- the route back to an off-subnet manager: the one the device would actually pick (longest
  prefix, then distance) in the routing table (VRF) the management session uses (the API
  service's `vrf`, or the VRF its interface is in, else `main`), so a default route elsewhere
  doesn't count, and a blackhole route counts as no way back. The router is asked for the
  routes covering the manager's address in every table; the table is chosen afterwards. A
  route in any other table is not treated as affecting management, and if the table can't be
  confirmed (for example `/ip/vrf` is unreadable) the check reports uncertain;
- the API service and the input firewall chain.

A failed read during the check is never taken as "nothing there": the check fails, and the
change then requires auto-revert. VLAN edits are simulated with the same planning code the
device write uses, so the prediction and the write can't disagree about which rows change.
(Before 0.24.49 a port listed as both tagged and untagged for a VLAN was simulated as both;
the write leaves it untagged.)

The resulting warning names the mechanism:

> **This change is predicted to cut management access to 2GT-NW-100G.**
> Management arrives untagged on `sfp28-1` (PVID 1) — the gateway's MAC is learned there —
> but VLAN 1 has no bridge VLAN entry listing `bridge1` as an untagged member.

### Firewall rules

The input chain is evaluated the way RouterOS does it, first match wins, for the
connection the manager actually opens: a new TCP connection from its address to the API
port, arriving on the interface that holds the management address. Address lists,
interface lists and jumps into custom chains are followed. Anything the check can't
evaluate (tcp-flags, rate limits, marks, time) counts as "maybe", and a rule that maybe
matches makes the answer "can't tell" rather than a guess.

So enabling a staged drop rule with the toggle, moving a drop above the rule that
accepts the manager, deleting that accept rule, or removing or disabling the manager's entry in an
accepted address list is caught before it is applied. RouterOS's default configuration is
understood correctly: it lets LAN traffic reach the end of the chain, so appending a
drop-all to it is predicted as a lockout.

Only the IPv4 filter table is checked. Rules in the raw table are not, and a manager
connecting over IPv6 isn't affected by the IPv4 filter at all. IPv6 firewall changes (#312)
aren't predicted: when the manager connects to the device by IPv4 address they can't touch its
connection, and they run with auto-revert as usual. When it connects by IPv6 address or by
hostname, auto-revert is required for them. If the device has
connection tracking switched off (RouterOS turns it on only once firewall rules exist),
the manager's address isn't known, so rules scoped to a source address count as "can't
tell".

### Overriding a verdict

Deliberately awkward. The API requires `confirm_lockout: true` in the request body, and
the UI requires typing the device name. The change then runs under Change Guard regardless,
so an override is a decision to *rely on* auto-revert — not to bypass protection.

### When protection is required

Auto-revert is mandatory, not best effort, for a change that:

- you confirmed past a lockout warning,
- the prediction flagged as a warning, or
- could not be analysed (the device's state couldn't be read), or
- depends on something the check couldn't evaluate, including a check that failed to run,
  or a port change on a bridge where the port management arrives on isn't known.

A backup restore, and moving ports into a bridge after confirming that an address on them
will stop working, always need it. A restore still runs when Change Guard is turned off in
Settings, and says it ran without auto-revert.

A failed read of any part of the device's state counts as "could not be analysed". Before
0.24.44 a failed read was treated as an empty table, which could produce a confident
"safe".

If the device can't arm auto-revert for one of these (the API user can't save a backup or
add a scheduler, the flash is full, or Change Guard is turned off), the change is **refused
before anything is applied**, with HTTP 422 and `code: "guard_required"`. Until 0.24.36 it
ran unprotected and only said so afterwards. Bulk commands with Change Guard ticked follow
the same rule: a device that can't arm it is marked failed, which counts toward
halt-on-failure.

The lockout dialog checks this before you confirm, so it never promises protection the
device can't give:

```
POST /api/devices/:id/change-guard/check   ->  { "ready": true, "mode": "binary", "reason": null }
```

The check does what a real guard does, with throwaway names: it saves a restore point and
adds a scheduler, then removes both.

A pre-existing violation is reported separately from one your change would cause. That
distinction matters: if an invariant is already broken, that check cannot detect a new
break, and the verdict says so rather than implying a clean result. A pre-existing warning
that your change would make critical counts as caused by the change.

### Capability probe

```
POST /api/devices/:id/change-guard/probe
```

Reports what safety mechanisms a device actually supports, tested on the device rather
than assumed. Non-destructive — it creates and removes a harmless scheduler and leaves
nothing behind.

It also establishes whether `/system history` can revert a change without a reboot.
Measured on RouterOS 7.23 over the binary API:

| Command | Result |
|---|---|
| `/system/history/print` | works |
| `/system/history/undo` | no such command |
| `/undo numbers=<id>` | unknown parameter |
| `/undo` | works — reverts the newest action, no reboot |

Undo is therefore real but **untargeted**, and it cannot replace auto-revert: a dead-man
switch has to fire once the manager has already lost contact, and issuing an undo requires
the contact that was just lost. Binary restore remains the default.

## Reviewing a change before applying it

Most edit forms have a **Review changes** button next to Save (#255). It's optional: Save
works exactly as before, and the review only appears when you ask for it.

Review changes runs the form through the same code as Save, against the live device, but
nothing is sent: every write is recorded instead, and nothing is saved in the manager either.
A window then shows:

- **Changes**: each item that would be added, changed or removed. A change lists each
  setting with its current value and the new one. A removal shows the item being removed.
  Settings the device already has are listed as "Already set" rather than as changes.
- **Commands**: the same writes as RouterOS terminal commands, with a Copy button. Items are
  selected by name, or by their internal id where the menu has no names, never by comment.
- **Change Guard's prediction**: a warning or a predicted lockout appears at the top, the same
  verdict Save would give you, without the change being refused.

Passphrases, keys and passwords are shown as *(hidden)*, both as values and in the commands.
The window's apply button, labelled like the form's own (**Add VLAN**, **Save Rule**), applies
through the normal Save, with Change Guard as usual.
Close it to go back to the form.

The review is available on:
- **VLANs:** add and edit.
- **Ports:** the port editor (link settings and VLAN role).
- **IP addresses and routes:** adding, and editing an address in place. A network or broadcast
  address (192.168.33.0/24, 192.168.33.255/24) is refused, with a host address suggested.
  So is a route whose destination isn't an IPv4 address or prefix (10.100.32.256/24), or whose
  gateway reads as an address but isn't one.
- **Routing:** routing rules, OSPF instances, areas and area ranges, BGP connections, route filters, routing tables.
- **Firewall:** filter and NAT rules, and address lists.
- **Bandwidth queues:** simple queues and Queue Tree.
- **DHCP:** servers, pools and static leases.
- **DNS:** settings and static records.
- **NTP and WireGuard:** NTP settings, and WireGuard interfaces and peers.
- **Wireless:** interface settings on one AP.

Bulk commands and templates already show their commands before they run, and so do Config
Health fixes.

A preview is recorded in the audit log as `PREVIEW` followed by the request, so it isn't
mistaken for a change.

## Config Health

A scheduled, read-only audit for configurations RouterOS accepts without complaint and
then quietly fails to honour. Each finding explains what it does to the network, how to
fix it, how long it has been present, and links the relevant MikroTik documentation.

Findings appear at the top of the device's **Config** tab and in the dashboard's *Things to
handle*.

### One-click fixes

Findings with one clearly right fix have a **Fix it** button (#239). It shows the exact
change first, then runs it under Change Guard, and the audit runs again afterwards so the
finding clears:

| Finding | Fix |
|---|---|
| Spanning tree off on a bridge | `/interface/bridge set <bridge> protocol-mode=rstp` |
| Bridge running classic STP | `/interface/bridge set <bridge> protocol-mode=rstp` |
| VLAN interface whose VLAN the bridge is not tagged in | Adds the bridge to that VLAN's tagged ports, creating the entry if there is none. A VLAN that's part of a multi-VLAN entry is left for you to change on the device |
| Access port still in other VLANs | Saves the port as access again, as the port editor does: it stays untagged in its PVID's VLAN and leaves every other one. A VLAN in a range row that also covers the PVID is left, and the result says which |
| Fast roaming (802.11r) on without a controller | `/interface/wifi set <interface> security.ft=no security.ft-over-ds=no` |
| WPA (v1) offered without TKIP | `/interface/wifi set <interface> security.authentication-types=<the rest>`, WPA2 when WPA was all there was |
| 5 GHz on a 5.9 GHz channel the radio chose | `/interface/wifi set <radio> channel.frequency=5180-5825` |
| MLAG peer port not tagged in a VLAN its MLAG bonds carry | Adds the peer port to each missing VLAN's tagged ports, creating the entry if there is none. A VLAN that's part of a multi-VLAN entry is left for you to change on the device. Do the same on the other peer |

The others have no button, and say why: most have more than one reasonable fix (move the
address or take the port out of the bridge? lower the MTU or raise the L2 MTU?), and
device-mode can only be changed at the device. Their advice is unchanged.

### What it checks

| Finding | Consequence |
|---|---|
| IP address on a bridge slave port | The address is served by the bridge, or not at all |
| VLAN interface on a bridge slave port | The interface receives nothing; management may be unreachable |
| VLAN interface added as a bridge port, unless it's an edge port | BPDUs go out tagged, which 802.1w doesn't allow |
| Bond slave that is also a bridge port | Undefined forwarding path; the bond silently loses members |
| VLAN interface whose VLAN the bridge is not tagged in | The interface is up and carries nothing |
| Management surviving only on a dynamic VLAN entry | Works today; disappears the moment a port admits only tagged frames |
| Port in no VLAN on a filtering bridge | Links up, then every frame is dropped |
| Multi-VLAN bridge entry with untagged ports | Ambiguous; RouterOS warns and applies it anyway |
| PVID next to `frame-type=admit-only-vlan-tagged` | The PVID is stored but never applied |
| Access port (admits only untagged frames) still listed in other VLANs | The switch keeps sending those VLANs out of it and drops what comes back tagged. A trunk set to access before 1.0.4 was left like this |
| Several bridges competing for hardware offload on a device with one switch chip (not on a CHR or x86, which have none, #673) | One silently falls back to CPU forwarding |
| Routing between VLANs on the CPU of a switch chip that can do it in hardware | Inter-VLAN traffic runs at a fraction of the ports' speed; see [Routing between VLANs in hardware](devices.md#routing-between-vlans-in-hardware) |
| MTU above L2MTU | Large frames dropped without error |
| Duplicate address on two interfaces in the same VRF | Only one can answer; which is not stated by the config. `/32` addresses, including addresses without a prefix, are excluded only when their reported network differs from the address. VRF membership follows ordered VRF entries (RouterOS 7 `/ip/vrf` or RouterOS 6 `/ip/route/vrf`) and interface lists; interfaces without an explicit VRF are checked together in `main`. If membership cannot be determined, the audit reports it as unconfirmed instead. |
| Firewall differs from its [zones](devices.md#zones) | A rule was added, changed or removed outside MikroMan, so the table no longer does what the matrix says |
| Ingress port would reject the frames management arrives in | `admit-only-vlan-tagged` on a port carrying untagged management drops it at ingress, while every VLAN row still lists the port |
| Spanning tree off on a bridge with several active ports | Nothing stops a loop; the second cable someone plugs in becomes a broadcast storm |
| Bridge running classic STP rather than RSTP | Convergence takes tens of seconds where RSTP takes under one |
| Spanning tree off with switches on two or more ports (critical) | One stray cable between those switches is a loop nothing here will break |
| Spanning-tree root chosen by lowest MAC (default priority on every bridge) | Add or replace a switch and the root can move to it; the tree reconverges around a box nobody chose |
| An access point is the spanning-tree root over other switches | Its reboot or link flap reconverges the whole tree |
| Device-mode blocks the scheduler | Change Guard can't arm its automatic undo, so changes that could cut off management are refused |
| Device-mode blocks bandwidth-test, sniffer, hotspot or fetch | The bandwidth test, packet capture, Guest WiFi wizard or adopting through this device fail with "not allowed by device-mode" |
| RouterOS has flagged the device | RouterOS found configuration it considers suspicious; device-mode can't change until it's cleared |

Changing [device-mode](https://help.mikrotik.com/docs/spaces/ROS/pages/93749258/Device-mode)
needs someone at the device: RouterOS asks for a button press or power-cycle to confirm.

### Wi-Fi checks

These cover access points on the wifi package, whether you set them up by hand, with
[Site Wi-Fi](site-wifi.md) or from an old CAPsMAN trial. Each one keeps some devices off the
network, and RouterOS logs nothing about it, because it only logs joins that get going. All three
were found on one network in December 2026, where older smart plugs and a power strip sat offline
for days next to the AP, and two APs had no 5 GHz clients. Each fixed itself within seconds of the
change.

| Finding | What you see | Fix button |
|---|---|---|
| Fast roaming (802.11r) on, and the device is neither a CAPsMAN controller nor a CAP | Some older devices (smart plugs, cameras, printers) never try to join. Without a controller, RouterOS uses 802.11r only between one AP's own radios, never from one AP to the next, so turning it off costs nothing | Yes: clients on that SSID reconnect for a moment |
| WPA (v1) offered without TKIP | WPA devices need TKIP, so it lets in nothing WPA2 doesn't, while some older devices skip a network that offers WPA | Yes: keeps the other types, or WPA2 |
| WPA (v1) with TKIP (info) | The SSID still lets in TKIP devices, which has been broken for years | No: only you know whether something still needs it |
| 5 GHz radio on a 5.9 GHz channel (169 to 177) | Most phones and laptops can't use these channels, so they stay on 2.4 GHz. A radio picking its own channel often lands here because it looks empty | Yes, when the radio chose it: keeps it below 5.9 GHz, with radar channels as they were. A channel list set by hand gets advice instead |

SSIDs that CAPsMAN provisions are skipped: a change on the AP would be undone at the next
provisioning, so change them in the controller's configuration.

### MLAG checks

These cover switches with an MLAG bridge (a bridge with `mlag-peer-port` set), on RouterOS 7.
Each one follows a requirement in MikroTik's
[MLAG guide](https://manual.mikrotik.com/docs/high-availability-solutions/multi-chassis-link-aggregation-group/),
and is judged from one switch, so it shows up on that switch's Config tab. Checks that compare
the two peers are on the [MLAG page](network-services.md#mlag).

| Finding | Severity | What it does | Fix button |
|---|---|---|---|
| L3 hardware offloading on with MLAG | critical | MikroTik says it must be off on the whole switch chip with MLAG; off on single ports isn't enough | No: turning it off moves routing to the CPU, so pick the moment |
| VLAN filtering off on the MLAG bridge | warning | The guide sets MLAG up on a bridge with `vlan-filtering=yes`, and the peer port's VLAN check below needs it on | No: turning it on drops every port not set up for VLANs yet |
| MLAG peer port isn't a port of the bridge | critical | Nothing crosses the peer link, so the peers can't sync | No: it needs the port's VLAN settings too |
| MLAG peer port shares its untagged VLAN with other ports (info) | info | The guide keeps the peer port's untagged VLAN apart: a dedicated PVID, or `frame-types=admit-only-vlan-tagged` | No: more than one right answer |
| MLAG peer port not tagged in a VLAN its MLAG bonds carry | warning | Hosts in that VLAN can't sync between the peers ("peer failed to sync") | Yes |
| MLAG bond not in 802.3ad mode | critical | MLAG needs LACP (`mode=802.3ad`) on every MLAG bond | No: the device at the other end has to match |
| MLAG bond (with an `mlag-id`) that isn't in a bridge | warning | The `mlag-id` does nothing until the bond is a port of the MLAG bridge | No: it needs the bond's VLAN settings too |
| MLAG bond sending LACP every 30 seconds (info) | info | The guide sets `lacp-rate=1sec`, so a dead link leaves the bond in about 3 seconds rather than 90 | No: the device at the other end should match |

When a switch has an MLAG bridge, the "routing between VLANs on the CPU" check stays quiet, since
MLAG needs hardware routing off.

### Settings

| Setting | Default | Description |
|---|---|---|
| `config_health_enabled` | `true` | Runs the standing audit |
| `config_health_interval_min` | `60` | Cadence per device — one read-only snapshot over the API |

Both are under **Settings → Change Control → Config Health**. Before 0.24.37 the scheduler never
read them, so the audit always ran hourly whatever they said.

### A note on false positives

Rules are calibrated against real hardware rather than documentation alone. For example,
RouterOS 7 relocates an address configured on a bridge slave port onto the bridge itself
(`actual-interface`), so that stock configuration works — and is reported as informational
rather than critical. Similarly, a port that belongs to no VLAN is only reported when it
is actually active, because an unplugged port carrying no configuration is not a fault.
