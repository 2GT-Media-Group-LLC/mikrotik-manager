# Anonymous usage statistics

MikroTik Manager can send a small, anonymous daily report so the developers can see which
versions are in use and how large installs get. It's **off** unless a fleet admin turns it on.

## Turning it on or off

**Settings → General → Anonymous usage statistics.** It's also listed in
[Dark Site Mode](configuration.md#dark-site-mode). Only a fleet admin can change it: it's one
switch for the whole install.

On a new stable release line (1.2, then 1.3 and so on), a fleet admin is asked once, at the top
of the page: **Yes, share** or **No thanks**. Closing the question counts as no thanks. Fixes on
the same line (1.2.1, 1.2.2) and betas never ask. Once it's on, it doesn't ask again.

## What's sent

Once a day, at a random time, an install that opted in sends this to
`https://mtm-telemetry.2guystek.tv/v1/report`:

```json
{
  "schema": 1,
  "install_id": "3b241101-e2bb-4255-8caf-4136c566a962",
  "version": "1.2.0",
  "devices": 42,
  "sites": 3,
  "clients": 512
}
```

| Field | What it is |
|---|---|
| `install_id` | A random id made when you turn this on. It identifies nothing; turning the setting off deletes it, and turning it on again makes a new one |
| `version` | The MikroTik Manager version |
| `devices` | Managed devices |
| `sites` | Sites |
| `clients` | Distinct clients seen in the last 24 hours, not counting network equipment |

**Show what's sent** in the setting displays the next report exactly, with your numbers.

**Never sent:** names, IP or MAC addresses, serial numbers, host names, site names, settings,
or anything else. The receiving end doesn't store the address a report comes from.

A report that can't be sent (no internet, a firewall) isn't retried until the next day, and the
setting shows the last result. Nothing else is affected.

The receiving end is open source too: [`telemetry/`](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/tree/dev/telemetry)
in the repository.

## Backups

Restoring a [MikroTik Manager backup](platform-backup.md) keeps the install's own choice and id:
a backup never opts an install in, and two installs never end up sharing an id.
