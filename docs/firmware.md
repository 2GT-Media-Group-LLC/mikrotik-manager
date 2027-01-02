# Firmware rollouts

[← Documentation index](README.md)

Upgrade RouterOS across a fleet in waves, with a verified pipeline per device and
a stopping point before a bad build reaches everything.

## The Firmware page

Open **Operations → Firmware**. **Fleet Versions** lists each device's RouterOS,
the latest on its channel with the day MikroTik released it, RouterBOOT, and the last upgrade.
Devices with nothing to install are hidden by default; **Show up-to-date (N)** brings them
back, and the choice is remembered.

**Not known** in the Status column means the device's own update check reported no newest
version (#586), so it may well be out of date. It usually means the device can't reach
MikroTik's update server: an x86 or CHR without internet access, a DNS problem, or an update
channel it can't reach. These devices aren't counted as up to date and aren't hidden.

**Last Upgrade** says when a device's RouterOS last changed, and who did it (#755):

- An upgrade by a rollout, or by **Install** on the device's own page, shows the time and who
  started it. Rollouts from before this was added are included.
- Any other, such as one made in WinBox, shows the day MikroMan saw the new version, and **outside
  MikroMan**. A command you run yourself, as a bulk command or in the terminal, counts as outside too.
- Going back to an older version is shown as **Downgraded**.

Hover over it for the two versions. A device that hasn't changed version since it was added, or
since this was added to MikroMan, shows a dash.

The release day is the one in MikroTik's changelog for that version. It's read in the background the
first time a version is offered, so it can take a minute to show. In
[Local-Only Mode](configuration.md#local-only-mode), with **RouterOS changelogs** off, it isn't read or shown.

The filter narrows the table by name, address, site, model, identity, type, version or tag
(#523); every word typed has to match, in any order. **Select all updatable** replaces the
selection with the online, updatable devices the table shows, for the chosen upgrade kind: the
first is assigned to wave 1 and the rest to wave 2. With devices in more than one site, the table
is grouped by site, and a site's checkbox adds its updatable devices shown as the next wave.
Devices stay selected when the filter hides them, and a line under the filter says how many.

The page shows the running or latest rollout and the five before it. **All upgrade history**
opens every rollout, newest first, 25 to a page; click one to see its devices and steps.

**Check all for updates** asks every online device for its newest RouterOS and reads its
RouterBOOT too, so a bootloader upgrade that a new RouterOS brings shows straight away rather
than at the daily check. A rollout reads it as well once a device is back on its new version.

A single device's RouterOS and RouterBOOT check and install are on that device's **Firmware** tab, which
links to this page for upgrading several devices at once. The dashboard's "Updates Available" banner opens this page.

## Timeouts

Two settings, both in minutes, changed without a restart:

| Setting | Default | Covers |
|---|---|---|
| `firmware_download_timeout_min` | 10 | Waiting for the image to land on the device |
| `firmware_reboot_timeout_min` | 12 | Waiting for the device to come back after the flash |

Both are clamped to 1–120 minutes.

Raise the reboot timeout for slow hardware. CRS switches have been reported taking a full
twelve minutes to return, which is exactly the old fixed ceiling — so a slow board could fail
at the boundary through no fault of the upgrade. Raise the download timeout if MikroTik's
servers are stalling for you; a device that fails to download is not rebooted, so this is a
delay rather than a risk.

## The pipeline

Each device goes through the same sequence:

1. **Pre-upgrade backup** (optional, on by default)
2. **Check for updates** — a device already on the target version is *skipped*, not failed.
   So is one whose channel offers an **older** version (a stable device pointed at long-term,
   say): nothing is downgraded automatically, even though RouterOS calls that release "New
   version is available". The device's **Install** button follows the same rule.
   A **new major version** (RouterOS 6 to 7) is skipped too, unless the rollout has
   **Allow major upgrades** on: a major upgrade converts the configuration and can't simply be
   undone, and some hardware has to stay on RouterOS 6. A device on the testing channel is
   offered 7 like any update. The rollout form names the selected devices this applies to, and
   the device's **Install** button asks first
3. **Download the image, and confirm it landed**
4. **Reboot**
5. **Prove the reboot happened** — uptime must have gone *backwards*
6. **Verify the version** — the device must report exactly the version that was installed
7. **RouterBOOT** (optional) — a second flash and a second reboot. It waits for the device
   to settle after the first reboot and retries its first connection. A changed bootloader
   version proves the reboot happened; otherwise it compares uptime with the earlier reading
   and elapsed time. If the device is still running after two minutes, it asks it to reboot
   once more. It verifies the bootloader against the target version
8. **Post-upgrade commands** (optional, #163). **Then run** on the rollout picks a command
   template from the Templates page; its commands are copied into the rollout when it's
   created, so editing the template later doesn't change it. They run over SSH under Change
   Guard, the same way a bulk command does, only on a device that actually upgraded (not one
   skipped as already up to date), and only once its new version is verified. What they print
   is kept on the device's line in the rollout. If they fail, the upgrade still counts as done,
   but halt-on-failure applies: the same commands would likely fail on the next device too.
   Creating a rollout with them, and starting one that has them, needs admin access to every
   device in it. A template with [variables](commands.md#variables-in-templates) can't be
   picked here, since a rollout has no form to fill them in.

### RouterBOOT only

To upgrade the bootloader without touching RouterOS (#262), choose **Upgrade: RouterBOOT only**
above the fleet table. Only devices with a RouterBOOT upgrade pending can be picked, and the
rollout runs the optional pre-upgrade backup and then step 7 alone: it applies the pending
upgrade, proves the reboot happened, and checks the bootloader reports the version it was
upgrading to. A device already current is skipped, not failed. Waves, halt-on-failure,
scheduling and cancelling work as for any rollout; there are no post-upgrade commands.

RouterBOOT ships inside the RouterOS package, so the version a device can upgrade to is the one
that came with its RouterOS. Upgrade RouterOS first if you want a newer bootloader.

A RouterBOOT upgrade counts as pending only when the version RouterOS offers is newer than the
one installed, and the flag clears at the next poll once it's done, including when it was done
outside the manager. Before 1.0.1 it stayed until the next firmware check, and after a RouterOS
downgrade an older RouterBOOT was listed as an upgrade (#372).

Steps 3 and 5 exist because of a specific failure. `/system/package/update/install`
bundles download and reboot into one call whose progress cannot be observed, and a
CCR2216 was seen to accept it, do neither, and report nothing. That surfaced as
"rebooted but still reports 7.24.1", because nothing could tell a device that never
restarted from one that restarted unchanged.

Downloading first makes success verifiable *before* anything reboots, so a device is
never restarted for an image it does not have.

While a device downloads from MikroTik, its row in the rollout shows a progress bar with the
percentage and the MiB downloaded so far, as RouterOS reports them ("Downloaded 86% (11.6MiB)"),
and the total worked out from those once it's past 5% (#503). It refreshes every few seconds. A
download from the [local package mirror](#local-package-mirror) shows the Upgrading badge only.

!!! note "Downloads are slow, and that is normal"
    `/system/package/update/download` blocks until the image has landed — a minute or
    more on an ordinary link. It is given a ten-minute budget. If the command does not
    return cleanly the device is asked again on a fresh connection what actually
    happened, rather than being declared failed: a slow download is not a broken one.

## Local package mirror

By default each device downloads RouterOS from MikroTik's servers itself. On a big fleet a
device or two in every dozen can fail to download, and the rollout stops at them. A local
mirror moves that download to one place: the manager keeps a router you choose stocked with
the packages, and devices pull from it instead.

It uses RouterOS's own local update feature (`/system/package/local-update`), so devices
need **RouterOS 7.17 or later**. Older devices, and devices not set up for the mirror, keep
downloading from MikroTik.

Open it from **Firmware → Package mirror**.

### Setting it up

1. **Choose the package server.** Any RouterOS 7.17+ device the manager manages. It needs
   room for every architecture and package your devices run, roughly 10–25 MB per package
   file per version, so a CHR or a router with real storage is best. A 128 MB router can't
   hold one version for a mixed fleet.
2. **Store packages on.** Internal storage, or a disk the server has mounted: a microSD
   card, USB stick or NVMe drive. See [Keeping packages on a disk](#keeping-packages-on-a-disk).
3. **Address devices reach it on.** Leave it blank to use the address the manager uses. Set
   it when devices reach the server some other way (NAT, a VPN, another interface).
4. **Versions kept** (1–5, default 3), the **release channel** (stable, long-term or
   testing), and whether new releases are fetched automatically.

A mirror on **testing** holds MikroTik's release candidates and betas (7.26rc1, say). Only
devices whose own update channel is testing or development are offered them, as an update or
in a rollout from the mirror; to the others the mirror has nothing newer. For a site where some
devices are on testing and the rest on stable, give the testing ones their own site and mirror.

Setting it up creates a login named `mtm-mirror` on the server, with a password only the
manager knows, in a group of its own (also `mtm-mirror`). Devices use it to fetch packages
over Winbox (TCP 8291), so they need a route to the server on that port.

The group has RouterOS's built-in read permissions plus `ftp`. Local update lists packages
with read access but downloads them as files, and the built-in read group has no file access,
so with it devices see the packages and every download quietly fails. The login can't change
anything, but it can read every file on the server, so **use a package server that holds
nothing sensitive**, ideally one dedicated to the job, rather than a router with backups or
exports on it.

There's one mirror for the whole fleet, and optionally one per site, so a remote site can
pull from something local. A site's mirror serves that site's devices; the fleet mirror
serves the rest. Fleet administrators manage the fleet mirror; a site's administrators
manage its mirror.

### Syncing

**Sync now** fetches the latest release on the mirror's channel. With automatic fetching on,
the manager checks every six hours and syncs a new release by itself. A sync:

- Works out which files the devices it serves need: every installed package (routeros,
  wifi-qcom, container and so on) for every architecture in use, and nothing else.
- Downloads each file once from `download.mikrotik.com` over HTTPS, checks it against
  MikroTik's published SHA-256, and keeps it in the manager's data volume.
- Checks the server has room, then uploads what's missing over SFTP into the mirror's
  folder (`mtm-packages` by default) and confirms each file's size on the server.
- Removes versions beyond the number kept, from the server and the manager.

Packages go in a folder, never the server's top level, because RouterOS installs any
`.npk` file in its top level the next time it reboots. In a folder they're only ever served.

Nothing on the server changes unless every file has been fetched and verified first. If the
server is short of space the sync stops and says how much is needed.

Removing the mirror takes the packages, the login and its group off the server again.

### Keeping packages on a disk

Many routers have only 16 MB of internal storage, too little for even one version, but take
a microSD card or USB stick. When you choose the package server, its disks are listed with
their free space, and the one with the most room is chosen for you. The packages then go in
`<disk>/<folder>`, for example `sd1/mtm-packages`, and the free-space check before each sync
looks at that disk.

- **RAM disks** (`/disk add type=tmpfs`) are listed but never chosen for you: they're
  emptied on every reboot, so the mirror would need a sync after each one.
- **Changing the disk later**, in the mirror's settings, removes the packages from the old
  one; the next sync, automatic or **Sync now**, puts them on the new one. Devices keep the
  same address and login.
- **A disk that disappears** (card pulled, stick unplugged) stops the sync with a message
  naming it, rather than filling internal storage instead.

### Switching devices to the mirror

The **Devices** table lists the devices a mirror serves. Select some and choose **Use this
mirror**: the manager adds the package server to each device's local update sources. **Stop
using it** removes it again. Devices older than 7.17 can't be selected.

A device whose mirror holds a newer version than it runs counts as having an update
everywhere in the manager: the Dashboard, the device list, alerts and reports, not only
the Firmware page. That matters for devices with no internet, whose own check with
MikroTik finds nothing. The manager looks within about ten minutes of a sync or of a device
joining the mirror, without contacting any device, so it works in Local-Only Mode too.
**Install & Reboot** on a device's page installs from MikroTik's servers. For a device that
can only get the update from the mirror, it says so; upgrade it with a rollout instead.

### Rollouts from the mirror

When any selected device uses a mirror, the rollout bar offers **Packages from: Local mirror**
(the default) or **MikroTik**. With the mirror chosen, each of those devices:

1. Is upgraded to the newest version the mirror holds **every one of its packages** for.
   Upgrading routeros alone would leave, say, wifi-qcom at the old version, and RouterOS
   disables a mismatched package on reboot, so an access point would come back with no
   wireless. A device whose packages aren't all on the mirror fails before anything changes.
2. Is checked for room for those packages. That's free storage on most devices. A device with
   16 MB of flash (a CRS309 or hAP ac², say) runs from RAM with its flash mounted as `flash`,
   and downloads into RAM, so for it the check is free memory, leaving some for the device to
   run on: 15% of its memory, and at least 16 MB.
3. Asks the mirror for them and downloads them through local update.
4. Is confirmed to have every file, at the size the mirror recorded, before it reboots.
   RouterOS's download runs in the background and can fail without saying so, so the files
   themselves are the proof. If they don't all arrive, the ones that did are removed (a
   partial set would be installed by the next reboot) and nothing is rebooted.

From there the pipeline is the same: reboot, prove it, verify the version, RouterBOOT.
Devices in the same rollout that don't use a mirror download from MikroTik as before.

The **Fleet Versions** table shows a mirror device's newest available version under
**Latest**, and offers it for upgrade when it's newer than what the device runs, even if the
device hasn't asked MikroTik.

## Waves

Waves are the point. Devices are assigned to waves 1 to 9, and **waves run strictly
in sequence**. Wave 1 is your canary: put one device in it, let it finish, and the
rest of the fleet is still untouched if it goes wrong.

**Halt on failure** stops the rollout rather than continuing into the next wave.
Devices never reached are marked `skipped`, not `failed` — they did not run.

A device counts as upgraded only when it comes back reporting the exact version that was
installed. Coming back on the old version, on some other version, or with a version that
can't be read is a failure. RouterBOOT is checked against its target version the same way.

### Waves from tags

[Tags](devices.md) are how devices are grouped. Next to **Select all updatable** there is a
chip for each tag in use. Clicking one adds that tag's updatable devices the table shows as the
next wave; devices the filter hides are left out, so filtering to one site and clicking a tag
never reaches devices you can't see. A typical rollout is one canary device in wave 1, then
`lab`, then `branch`, then `core`.

## Update channels

RouterOS checks for updates on a channel: `stable`, `long-term`, `testing` or `development`.
The **Update Channel** card sets it.

- **Fleet default** applies to every device. *Leave each device on its own channel* means the manager never changes a
  device's channel.
- **Overrides** pick a tag or a single device and give it a different channel, or set it back
  to *follow fleet default*. A device override wins over the fleet default.
- Devices with an override are **listed** under the card, with the channel each one reports now.
  **Clear** removes one override, **Clear all** removes them all. With no fleet default set, a
  cleared device stays on whatever channel it is on.

The channel is written to the device (`/system/package/update/set channel=...`) the next time
the manager checks it for updates, and only if it differs. The card also shows the channel
each device last reported.

!!! note "RouterOS v6 to v7"
    Moving a v6 device to v7 is not the same as changing channel. MikroMan doesn't install a
    new major version unless you allow it: **Allow major upgrades** on a rollout, or confirming
    on the device's **Install** button. Check MikroTik's notes for the model before you do.

## Upgrading several devices at once

By default the devices inside a wave upgrade **one at a time**. That is safe and slow:
a CRS switch can take five minutes to reboot, so ten of them is most of an hour spent
waiting.

The **At once** control raises how many devices in the same wave may upgrade
simultaneously. Waves remain sequential either way, so the canary still gates
everything after it.

There are two costs, and both are worth understanding before you raise it.

**Halting becomes less precise.** A failure stops any further device from *starting*,
immediately — but devices already running finish, because interrupting one mid-write is
how you brick it. So with **At once** set to five, up to five devices can carry a bad
build before anything stops. At the default of 1 nothing else has started, so a failure
stops the rollout exactly as it always has.

**Devices reboot together.** That is fine for independent routers. It is not fine for
a switch that the others are reached *through*: rebooting it alongside them cuts the
path to devices that are mid-upgrade. Change Guard does not cover this — it protects
configuration, and a device that is unreachable because its uplink rebooted has no
configuration change to revert.

The rollout builder warns when it can see that one selected device carries another's
traffic. That warning is deliberately conservative: it fires only when a link is the
device's spanning-tree root port *and* that port resolves to exactly one neighbour.
Discovered topology is often ambiguous — a trunk port can resolve to several
neighbours at once — and naming the wrong switch would be worse than saying nothing.
**Absence of a warning is not proof that it is safe to reboot everything together.**

A reasonable pattern for a large fleet on a well-known patch release:

| Wave | Devices | At once |
|---|---|---|
| 1 | one representative device | 1 |
| 2 | the access layer | 5–10 |
| 3 | anything upstream of wave 2 | 1 |

## Scheduling and cancelling

A rollout can be scheduled; pair it with a maintenance window by scheduling inside
one. One rollout runs at a time.

A scheduled rollout only starts inside its window: from its scheduled time until **Don't
start after**, or an hour later if that's left blank. If the manager can't start it in time
(it was down, or an earlier rollout ran long) the rollout is marked **missed** and nothing is
upgraded; schedule it again when it suits. When a scheduled rollout comes due it's checked against the
account that scheduled it, as that account is now: if it has since lost access to one of the
devices (or to post-upgrade commands), or was removed, the rollout is cancelled with the reason
on each device's line, and nothing is upgraded. Before 0.24.39 a late rollout started whenever the
manager got to it, which could mean rebooting devices in the middle of the day.

Devices already belonging to an unfinished rollout are refused by name when you try
to create another for them, before anything is written.

**Cancelling never interrupts an in-flight flash.** No more devices start. A device still
downloading its image has the download stopped on the device and isn't rebooted (#586):
nothing installs before the reboot, so that's safe, and it stays on its version. A device
already rebooting into its new version finishes first, because interrupting a device
mid-write is how you brick it. The page says **Cancelling** until the rollout has stopped,
also after you leave the page and come back.

## If the manager restarts mid-rollout

The active rollout is tracked in memory, so a manager restart — a crash, an OOM kill,
or pulling a new image — ends it. Nothing resumes automatically: a device may have been
mid-reboot, and continuing an upgrade from an unknown state is how hardware gets
bricked.

On startup any rollout still marked running is closed out and reported honestly:

- devices it never reached are **skipped** — "not reached"
- a device that was mid-upgrade is **failed**, saying its real state is unknown and to
  check it before re-running
- devices that already finished keep their result

This matters beyond tidiness. An unfinished rollout blocks its devices from joining a
new one, which is right while it is genuinely running and wrong for one that can never
finish — without this, an interrupted rollout left its devices permanently unable to be
upgraded.

## When it fails

Failure messages name the mechanism rather than the symptom. "Device did not finish
downloading within ten minutes. Nothing was rebooted. The device reports 91.6 MB free"
tells you where to look; "upgrade failed" does not.

If a rollout reports a device stuck at the old version, check the device's own
`/system/package/update` state before re-running — it may have the image already.
