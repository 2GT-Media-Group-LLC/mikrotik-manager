# Backups

[← Documentation index](README.md)

Open **Operations → Backups** to find, read and compare device configuration backups.
You can take backups on demand or on a schedule.

## What a backup actually is

`/export compact` run over SSH (or [over the API](#devices-with-ssh-off) when SSH is off), stored as a `.rsc` file — **plain RouterOS script, not
the binary `.backup` blob**.

That distinction shapes everything else on this page. A `.rsc` can be read, diffed,
edited and applied selectively; a `.backup` can only be restored wholesale onto the
same device. It also means a backup is human-readable text, which is why previewing
and comparing them is possible at all.

It also means a backup does **not** capture things `/export` omits: user passwords,
certificates and files on disk. A `.rsc` restores a configuration, not a device.

For that, MikroMan can also save RouterOS's own binary backup, next to the `.rsc` or instead of it.
See [Binary backups](#binary-backups).

### Large configurations

A big configuration takes a while to export: tens of thousands of address-list entries can
take a minute or more on a busy router. A backup only fails if the export goes **60 seconds
without sending anything**, or is still running after 10 minutes, so a slow export that is
making progress finishes. The Backups page waits as long, and if a backup does fail it says
why. Before 0.24.50 an export was cut off after 30 seconds in total, and the page showed
only "Backup failed".

When the device has an SSH key from the manager, backups use it. The password is tried only
if the device refuses the key at login. Before 0.24.50 a key backup that timed out also fell
back to the password, which RouterOS refuses once a key is installed, so the device logged a
"login failure" and the real reason was lost.

### Devices with SSH off

A device with SSH turned off, or refusing the login, is backed up over the API instead, on
RouterOS 7.13 or later (#392). The manager runs the same export to a file on the device,
reads the file back over the API and deletes it, so the backup is the same script, byte for
byte, as one taken over SSH. **Sync config** and Config History snapshots work the same way.
After that has worked, the device tries the API first for six
hours, so one whose SSH is filtered doesn't wait out an SSH timeout each time.

The file sits on the device's own storage for about a second, so the export only runs when
there's room to spare: twice the size of the device's last backup (512 KiB if it has none),
plus 1 MiB or 5 % of the disk, whichever is more, left free. Otherwise the backup fails and
says how much is free. A file a failed run left behind (`mtm-backup-<12 hex digits>.rsc`) is
deleted at the next backup; no other file is touched. The API user needs the read, write and
ftp policies, and sensitive too for [passwords and keys](#passwords-and-keys).

A host key that doesn't match the one on record is never worked around this way: that backup
fails and says so. Before 7.13 RouterOS can't read files over the API, so those devices still
need SSH.

### Backing up every device

**Backup all** on the dashboard backs up every online device in view, a few at a time, and
shows how many are done. It keeps running on the server if you leave the page. When it finishes it says how many worked, and lists each device that didn't, with the reason.
Click a device's name to open it. Because a backup is an SSH export, the reason is usually
the SSH login, the SSH port, or SSH being turned off on a device before RouterOS 7.13. Before 1.0.5 only the
count was shown. **Sync config** does the same.

**Settings → Device Backups → Backups at Once** sets how many devices are backed up at the
same time, by **Backup all** and by scheduled backups: 4 unless you change it, and 1 backs them
up one after another. Choose a lower number if backups fail with *Timed out while waiting for
handshake* or a RADIUS timeout, for example on a Raspberry Pi. A device that times out is tried
once more after the others.

## Passwords and keys

By default RouterOS v7 also leaves out Wi-Fi keys, VPN and PPP secrets, WireGuard private
keys and SNMP communities, so a restore brings back the configuration without them.

**Settings → Device Backups → Include passwords and keys in backups** (admins only, off by default)
adds them, using `/export compact show-sensitive`. A backup that holds them:

- is **encrypted on disk** with `ENCRYPTION_KEY`, the same key that protects device logins
- is marked with a green lock in the Backups list
- can be **previewed, compared and downloaded only by admins**; the download is the readable
  `.rsc`, decrypted
- can still be **restored by operators**, since restoring sends the secrets back to the device
  without showing them to anyone

Config History snapshots never include secrets, because their text is kept in the database
and shown in diffs.

RouterOS v6 is the other way round: its `/export` includes secrets unless told
`hide-sensitive`. v6 devices now follow the same setting as v7: with it off, backups and
snapshots use `/export compact hide-sensitive`; with it on, backups carry the secrets and are
encrypted and admin-only. Until 0.24.35, v6 snapshots kept secrets in Config History. Those
older snapshots are now admin-only.

A device whose RouterOS version hasn't been read yet (before its first poll) is treated as
possibly v6: its backups are marked as holding secrets, and no snapshot is taken until the
version is known.

!!! warning "Keep ENCRYPTION_KEY safe"
    An encrypted backup can only be read with the key it was written under (or an older key
    still configured for rotation). Lose the key and those backups can't be read.

## Binary backups

**Settings → Device Backups → Backup format** chooses what a backup makes (#641):

- **RSC export**: the `.rsc` script only, as before. This is the default.
- **RSC and binary**: the `.rsc`, plus RouterOS's own `.backup` file.
- **Binary only**: just the `.backup` file.

A site or a device can choose differently: under **Polling and Backups** on the site, or on
the device's Overview. The format applies to every backup: **Create Backup**, scheduled
backups, **Backup all** and the backup before a firmware upgrade. Config History snapshots stay
`.rsc` only, since they exist to be compared.

A binary backup brings the same router back exactly, users, certificates and all, which a
`.rsc` can't. It's also only good for that router, or the same model, and you can't read
it. MikroMan runs `/system backup save` over SSH, copies the file off the router with SFTP, then
deletes it from the router. The file name on the router is `mtm-binary-<12 hex digits>.backup`.
This needs SSH even where `.rsc` backups go [over the API](#devices-with-ssh-off), and the SSH
user needs the sensitive and ftp policies as well as read and write.

In the Backups list a binary backup has a **Binary** badge. Since it holds the whole
configuration, it's always encrypted on disk and only admins can download it, like a backup
with [passwords and keys](#passwords-and-keys). You can't preview, compare or restore it from
MikroMan. To restore it, download it, upload it to the router in **Files**, then load it in
**System → Backup**. The router reboots with that configuration.

With **RSC and binary**, each is tried even if the other fails. If one fails, the backup is
reported as failed and the message says which one was saved.

### Binary backup password

Set a **Binary backup password** under the format, and RouterOS encrypts each binary backup
with it (AES-SHA256). Without one, RouterOS doesn't encrypt the file, though MikroMan still keeps it
encrypted on disk. The badge says **Binary · password** when a backup was saved with it.

You need the password to load the backup, so keep it somewhere outside MikroMan too. MikroMan never
shows it again once it's set. Changing it only affects new backups, so an older backup still
needs the password it was saved with. Removing it makes new backups without a password. The
password is stored encrypted with `ENCRYPTION_KEY`, and key rotation covers it.

## Finding one

The table filters by **device**, **type**, a **date range** and free text across
device name, filename and notes, and shows 100 backups to a page. Date ranges include both ends — "to: 3 September"
covers everything that happened on the 3rd.

Types:

| Type | Created by |
|---|---|
| `manual` | The Create Backup button |
| `scheduled` | The daily/weekly/monthly schedule |
| `pre-upgrade` | A firmware rollout, before it touches the device |
| `pre-change` | Change Guard, before a change, so it can be undone after it was confirmed ([details](change-guard.md#a-backup-to-go-back-to-later)); the newest 20 per device are kept |
| `config-snapshot` | Config History, when it captures a change |

A `config-snapshot` is only stored when the configuration changes, so a device that hasn't
changed in weeks can have an old newest backup that's still current. The dashboard's
**no recent backup** warning knows this. A device counts as backed up while its configuration
check (hourly by default) keeps finding it unchanged. The warning shows when a device has no
backup at all, or when neither a backup nor a successful check happened in the last 7 days.

### Only after a logged change

The check is an export, and an export logs in over SSH, so it shows in the device's log
every interval. RouterOS logs every configuration change (`address added by admin`,
`filter rule changed by api:...`), and MikroMan already reads that log. With
**Settings → Change Control → Configuration Snapshots → Only after a logged change** on (the
default, #461), each interval exports only when:

- the device's log shows a change since the last export, or
- the log hasn't been read since then (log polling off, or the device unreachable), or
- the last export is a day old, for changes the log didn't keep (a reboot, a full buffer).

Turn it off to export every interval as before, and turn it off if you've taken the `info`
topic out of the device's logging (`/system logging`): without those lines no change is seen,
and only the daily export would catch one. **Capture snapshot** in Config History always
exports.

## Reading and comparing

Click any row to read the backup in place. Select exactly two and choose **Compare**
for a line diff — the same diff Config History uses for snapshots.

The comparison is always ordered oldest to newest regardless of the order you clicked,
so additions read as additions.

The **filename** is not a column in the table; it appears in the preview and diff
headers instead. It is a device name and a timestamp — useful when you are looking at
a specific file or quoting it to someone, less useful as a column competing for width
with the device and date you actually filter on.

## Downloading a configuration snapshot

On a device's **Config History** tab, the download icon in a snapshot's **Actions** column saves
that snapshot as an `.rsc` file, named by device, snapshot and the time it was taken, in UTC
(`device-1-snapshot-2_20261201_073818Z.rsc`). A snapshot holding passwords and keys can only be
downloaded by an admin, as on the Backups page. From
[@hawkinslabdev](https://github.com/hawkinslabdev) (#551).

## Exporting a section

A device's **Export** tab downloads its configuration a section at a time, to move it to another
device (from [@hawkinslabdev](https://github.com/hawkinslabdev), #550). The sections are:

- interfaces, bridges and VLANs
- wireless
- IP addresses
- DHCP server
- DHCP leases
- routing
- firewall address lists
- firewall
- users and RADIUS
- scripts and the scheduler
- everything else

Each is an `.rsc` file for `/import`, with the device's model and software ID at the top.
**Download selected as one file** puts the sections you tick into one, and
**Whole configuration** downloads the lot.

The files come from a [Config History](#reading-and-comparing) snapshot, the latest unless you
pick another, so they don't need the device to be online. **Take a snapshot now** gets the
current configuration first. Snapshots never hold passwords or keys, so neither do the files:
users come without passwords, and WireGuard and certificates without private keys.

Sections refer to each other. A firewall rule names an interface list, and a DHCP server names
its bridge and pool. Import separate files in the order the tab lists them, or download them
together, which keeps the device's own order. Interface names differ between models, so read a
file through before importing it somewhere else.

Live tables (the ARP table, active routes, the log) and support files aren't in the export. The
tabs that show them have their own views, and reading support files is planned separately
(#483).

## Deleting, and the one thing to know first

A backup and its Config History snapshot are **one artifact**. They are joined in the
database with `ON DELETE CASCADE` precisely so they cannot drift apart — a snapshot
whose restorable `.rsc` had been deleted would offer a rollback it could not perform.

So deleting a `config-snapshot` backup also removes that snapshot from the device's
Config History, and the ability to roll back to it.

Single deletes of a snapshot-linked backup ask for confirmation and say this plainly.
**Bulk delete** does the same, but with the numbers: it reports how many backups per
device will go, and how many Config History snapshots will go with them, before you
confirm. There is no undo.

Bulk delete is capped at 200 per action and is scoped to the [current site](sites.md),
so it cannot reach into another site's history.

## Restoring

Restore (and Config History's rollback) uploads the `.rsc` and runs it with `/import`.
This is a real configuration change with all the risk that implies, so it runs under
[Change Guard](change-guard.md): if the device stops responding during the import, or
the import stops partway, it puts its previous configuration back by itself. With Change
Guard on, a restore runs only once auto-revert is armed, with a timer of at least six minutes
so the import can finish. With Change Guard turned off in Settings it runs without, and the
result says so. It signs in with the device's SSH key when one is deployed.

**Know what `/import` does before relying on it.** It replays the backup's commands onto
the *running* configuration, one line at a time, and stops at the first one that fails.
A full backup starts by creating things (`/interface bridge add name=bridge`), and on a
device that still has them the very first `add` fails. So on a working device, a restore
usually changes nothing. It is most useful on a device that has been reset, or for a
backup trimmed down to the part you want back.

Two choices in the restore dialog (and above the table while you confirm a rollback) get
round that (#560, #561):

- **What to restore:** the backup's sections, the same ones as the
  [Export tab](#exporting-a-section) (interfaces, IP addresses, the firewall and so on), each
  with its number of lines. Untick what you don't want back. **Disks and board settings**
  (`/disk`, `/system routerboard`) start unticked: they describe the hardware the backup was
  taken on, and a disk partition RouterOS won't recreate ("partition table modification only
  possible for guid-partition-table") stops a restore. A backup with passwords and keys is
  restored whole by a non-admin, who can't read its sections.
- **Skip what already exists** (ticked by default): every command runs on its own, so one that
  fails is skipped and the rest still runs. What's missing is added; what's already there
  keeps its current settings, so it adds back what was deleted rather than undoing every
  change. The device is exported first to compare: a rule or route counts as there only when it's
  the same in every setting. One that was changed or disabled since the backup stays, and the
  backup's is added next to it, at the end of its list, so check the order of firewall rules
  afterwards. The result says how many commands ran and lists the ones skipped, with RouterOS's
  reason on 7.13 and later (`already have interface list with such name`). If the backup
  holds passwords and keys, only an admin sees the skipped commands in full; others see which entry
  it was, without its values. Unticked, the restore stops at the first command that fails, as
  before.

The result tells you exactly what happened:

| Result | Meaning |
|---|---|
| **Restored** | RouterOS ran every line, and the device was confirmed reachable afterwards |
| **Restored what could be** | With **Skip what already exists**: it ran every command it could and lists the ones it skipped |
| **Nothing was changed** | It stopped before running any command, and the message gives the line and reason |
| **Partly restored** | With Change Guard off only: it ran some commands, then stopped at the line given. The device now has a mix of the backup and its previous configuration |
| **Restoring itself** | The device stopped responding, or the import stopped partway, so Change Guard is putting the previous configuration back |

`/import` exits successfully even when it fails, so before 0.24.36 every restore reported
success. Each restore also uploads under a name of its own and deletes the file afterwards,
since a backup can hold secrets.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/backups` | List, with `deviceId`, `type`, `from`, `to`, `search`; add `limit` (up to 500) and `offset` to page it, with the total in the `X-Total-Count` header |
| `GET` | `/api/backups/types` | Types present, with counts |
| `POST` | `/api/backups` | Create one for a device |
| `GET` | `/api/backups/:id/content` | Read the text (capped at 2 MB) |
| `GET` | `/api/backups/:from/diff/:to` | Both texts, for a client-side diff |
| `GET` | `/api/backups/:id/download` | Download the `.rsc`, or the `.backup` file for a binary backup |
| `POST` | `/api/backups/:id/restore` | Apply it to the device (`.rsc` only) |
| `GET` | `/api/backups/binary-password` | Whether binary backups get a password (admins only) |
| `PUT` | `/api/backups/binary-password` | Set it with `{"password": "..."}`, or remove it with `null` (admins only) |
| `DELETE` | `/api/backups/:id` | Delete one |
| `GET` | `/api/backups/bulk-delete/preview` | What a bulk delete would remove |
| `POST` | `/api/backups/bulk-delete` | Delete many |
