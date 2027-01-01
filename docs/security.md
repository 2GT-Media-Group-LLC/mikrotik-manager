# Security page

[← Documentation index](README.md)

The Security page brings together the fleet's firewall posture, certificates, and known
vulnerabilities in the RouterOS versions it runs.

Select **Security & Access → Security** to open this page. Use the chevron beside
**Security** to show [Firewall Logs](firewall-events.md), [Sessions](sessions.md),
[Client Isolation](client-isolation.md), [Shared Address Lists](shared-lists.md) and
[Country & AS Lists](geo-lists.md).

Each device's checks are read in the background, a few devices at a time, and kept for up to
15 minutes, so the page opens at once on a large fleet and fills in as readings arrive (#302).
**Re-scan fleet** reads every device again. A change made to a device drops its cached reading,
so a fixed finding clears straight away. **RouterOS update available** and **RouterBOOT upgrade
pending** come from the manager's own record rather than the cached reading, so they always match
the Firmware page, including straight after an upgrade (#371). So does **Known RouterOS
vulnerabilities** ([below](#routeros-vulnerabilities)).

**Input firewall.** A device is flagged when nothing on its input chain, or in a chain it jumps to,
drops new connections in general: every one, those from an interface or list, or those not from a
trusted address or list. Rules that drop only invalid packets, a blocklist or certain ports aren't
enough, and are said more softly (#726). IPv6 has its own check, for a device with a routable IPv6
address (#312). If a router has no input rules on purpose, say one managed only over its own VRF,
mute the finding for that device.

## Encrypted management (API-SSL)

The manager talks to each device over the RouterOS API. On the plain API (port 8728) the
device's username and password cross the network unencrypted on every poll, every 30
seconds. API-SSL (port 8729) encrypts the whole session.

While any device is still on the plain API, the Security page shows a notice listing them
("N devices are managed over the unencrypted API"). Once every device is on API-SSL the
notice goes away. Muting the *MikroMan connects over the plain API* check hides it
too: muted fleet-wide, the notice goes; muted on a device, that device isn't counted. **Switch to API-SSL** (per device, or **Switch all online** when more
than one is online) does this on the device:

1. Uses the certificate already assigned to the `api-ssl` service if it has a working one.
   Otherwise it creates a self-signed certificate named `mtm-api-ssl` (valid 10 years) and
   signs it on the device, which takes a few seconds, longer on small devices.
2. Enables `api-ssl` on port 8729 with that certificate. If the plain `api` service only
   accepts connections from certain addresses (its *Available From* list) and `api-ssl`
   accepts any, `api-ssl` gets the same list. A list already set on `api-ssl` is kept.
3. Logs in over API-SSL on a new connection. Only if that works does the manager move its
   connection for the device to 8729.

If the login over API-SSL fails, the device stays on 8728 and the card says why. The usual
cause is a firewall rule, or the `api-ssl` service's *Available From* list, that lets 8728 in
but not 8729. The plain `api` service is left running unless you tick **Then turn off plain
API on each** before switching.

### Turning the plain API off

Once a device is on API-SSL, plain `api` is only an open door (#201). **Turn off plain API**
(on the device's **Security** tab, or for every device at once under *Unencrypted API (api) is
enabled* in Common Findings on the Security page) first checks two things:

- the manager can log in over API-SSL right now, on a fresh connection;
- nothing else is connected to plain API (a script or monitoring tool). If something is, the
  device is skipped and the message names the addresses still using it, so they can be moved
  to 8729 first.

The change then runs under Change Guard. A device managed over the plain API is refused; switch
it to API-SSL first.

The same switch is on each device's **Security** tab, next to the *MikroMan connects
over the plain API* finding.

### Which addresses a service accepts

The **Management Services** table on a device's **Security** tab shows each service's
*Allowed From* list (RouterOS's *Available From*; empty means any address). **edit** changes
it: enter addresses or prefixes separated by commas, or leave it empty for any. On the
service the manager connects through, a list that leaves out the address the device sees the
manager connecting from is refused, since saving it would cut the manager off. The change
also runs under [Change Guard](change-guard.md), which undoes it if the manager loses the
device anyway.

Before 0.25.0 the column showed *any* for every service on current RouterOS 7, which renamed
the field, and a service with an open session could be listed as that session instead.

The certificate is self-signed, so there is no certificate authority to check it against.
Instead the manager pins it, below.

## Certificate, host key and serial number pinning

The first time the manager connects to a device over API-SSL it remembers the device's
certificate, and the first time over SSH its host key. Every later connection has to present
the same one. If it doesn't, the manager stops **before sending the device's login**, so
someone posing as the device on the network never receives the password.

When that happens:

- the device shows as offline, and its page shows a red banner with the fingerprint the
  manager trusts and the one the device now presents;
- the Security page lists it at the top;
- a critical event is logged and the `device_identity_changed` alert fires (on by default).

A changed certificate or host key usually has an ordinary cause: the device was reset, its
certificate was regenerated, or it was replaced. Check the new fingerprint on the device
before trusting it:

- **Certificate:** on the device, **System → Certificates**, open the certificate the
  `api-ssl` service uses and compare its **Fingerprint**. The manager shows it in the same
  form.
- **SSH host key:** from a computer on a network you trust, run
  `ssh-keyscan -p PORT ADDRESS | ssh-keygen -lf -` and compare the `SHA256:` value.

An admin then clicks **Trust new certificate** (or **Trust new host key**) on the banner, and
the manager reconnects. When the manager replaces a device's certificate itself, through
**Switch to API-SSL** or [device certificates](certificates.md), it updates the pin on its own.
A device with a certificate from the manager's CA must also present one the CA signed.

### Serial numbers

The manager also remembers each device's serial number, and checks it right after logging in,
before it reads or changes anything. If a device with a different serial answers at the
address, the manager stops there: nothing is collected into the old device's record, and
backups, restores, firmware and commands meant for it don't run on the other device. The
device page shows **A different device is answering at this address**, with both serials.

Two things cause this:

- **The device was replaced** (an RMA, or new hardware at the same address). Check the serial
  on the label or in **System → RouterBOARD**, then click **This is the new device**.
- **Two devices swapped addresses**, usually through DHCP. Don't accept it; correct the
  address in **Edit Device** instead, or give the devices static addresses.

Devices without a serial number (CHR, x86) aren't checked. The serial already on record is
the first one pinned, so a swap that happened before upgrading is caught too.

Pinning starts silently on upgrade: devices already managed are pinned the next time the
manager connects to them. Manage each device by its own address; two devices sharing an
address (a VRRP address, for example) would look like one device whose certificate keeps
changing.

## WebFig over HTTPS

Plain WebFig (the `www` service, port 80) sends whoever signs in to it, and everything they
do, unencrypted. The manager never uses WebFig itself; this is for the people who do.

The *Unencrypted WebFig (www) is enabled* finding on a device's **Security** tab has a
**Switch to HTTPS** button. On the Security page, expand the same finding under **Common
Findings** for **Switch all to HTTPS**, which does each listed device in turn. It does this
on the device:

1. Uses a working certificate already assigned to `www-ssl`. Otherwise it shares the one
   `api-ssl` uses, and otherwise creates and signs the self-signed `mtm-api-ssl` certificate
   described above.
2. Enables `www-ssl` with that certificate, on the port it already has (443 by default). If
   `www` only accepts certain addresses and `www-ssl` accepts any, `www-ssl` gets the same
   list.
3. Checks from the manager that WebFig answers over HTTPS (through the device's
   [jump host](jump-hosts.md), if it has one). Only then does it turn plain `www` off.

If HTTPS doesn't answer, `www` is left on and the result says why. The usual cause is a
firewall rule, or `www-ssl`'s *Available From* list, that lets port 80 in but not 443.

The certificate is self-signed, so browsers warn the first time. A certificate from your own
CA can be assigned to `www-ssl` on the device instead; a working one is kept from then on.

If you need `www` for something else, such as renewing a Let's Encrypt certificate, turn off WebFig and the
REST API on it instead, in WinBox's **Web Server** window or with
`/ip/service/webserver/set webfig-plain=no rest-plain=no`. Nobody can sign in over plain HTTP then, and the finding
goes away (#736). With only the REST API left on, it's called *Unencrypted REST API (www) is enabled*.

A related finding, *HTTPS WebFig (www-ssl) has no certificate*, appears when `www-ssl` is
enabled without one. It can't complete an HTTPS connection like that; the same button fixes
it.

## RoMON

RoMON reaches a device over layer 2 when its IP path fails, from WinBox or another router's
`/tool romon ssh`, but only if it was turned on beforehand (#311). Set what's expected on the
**Sites** page under **RoMON**: keep it on, and the secret its RoMON network uses, as a fleet
default and per group or site (a site's setting wins over its group's, and both over the fleet
default). Secrets are stored encrypted and never shown again.

Each device's checks then include **RoMON is off**, or **RoMON secret differs from its site's**,
with a button that applies the setting. On this page, the finding offers to apply it on every
device it names, one at a time, after asking. Nothing is changed on its own. The secret is
compared only where the device shows it (the API user needs the *sensitive* policy); RoMON
ports are left as they are, so with the default entry every interface takes part.

RoMON authenticates with its secret but doesn't encrypt; WinBox and SSH over it are encrypted
as usual.

## RouterOS vulnerabilities

Every RouterOS version in use in the current site is listed with the known vulnerabilities
(CVEs) filed against it. Versions with the most serious problems come first, and a version
with none says so.

Open a version to see its devices and each CVE:

- **Severity and score** (CVSS), from the newest scoring the entry has
- **Actively exploited**: CISA lists it as one attackers are using. Treat these first
- **Fixed in**: the first release on that line that isn't affected, when the entry says
- A short description, and a link to the full write-up

**Where it comes from.** The list is NIST's National Vulnerability Database (NVD) entries for
RouterOS, with CISA's Known Exploited Vulnerabilities catalogue marking the exploited ones.
The manager downloads both once a day (one request to each), and **Check now** fetches them
on demand. An NVD API key is optional; set `NVD_API_KEY` to use one.

**MikroTik's release notes.** NVD can take weeks to list the versions a new CVE affects, and
until it does, the CVE can't be matched. MikroTik's release notes name the fix straight away,
for example "system - improve stability (includes CVE-2026-84411)" in 6.49.23. So the manager
also reads the release notes of each release from the start of a line you run (7.24, say) to the
newest one known for that major version. A CVE a release says it fixes counts against earlier
versions of the same major version. It shows as **Fixed in** that release, with MikroTik's line
quoted.

MikroTik often fixes the same CVE in the long-term and the stable line, so a device's own line
decides: 7.24.8 isn't marked for a CVE that 7.24.7 and 7.25.2 both fixed, and 7.25.1 is.
If only a newer line's notes name the CVE, it counts against your version. MikroTik may have fixed it in
your line without saying so.

- **Fetching:** release notes never change, so each one is read once. Once an hour the manager checks
  whether a device runs a release whose notes it hasn't read, and reads them then.
- **When NVD has the CVE:** if it has the CVE but doesn't list your version, the match still
  shows. A *may not apply* match is confirmed when the release notes for your line name the CVE.
- **Description and rating:** for a CVE that NVD's RouterOS list doesn't have yet, the manager
  looks it up in NVD by id, a few a day. If NVD has no entry yet, the CVE shows as *unrated*.
- **Alerts:** the [CVE alert](alerting.md) fires for these too, once they're rated critical or
  high.

**In the hardening score.** A device whose version has known CVEs gets a **Known RouterOS
vulnerabilities** finding in its checklist, and it counts against the score like any other.
Its severity is that of the worst CVE: critical or high (or any CISA lists as exploited) is
high, medium is medium, the rest low. One finding covers all the device's CVEs, naming them and
the release that fixes them. Matches that *may not apply*, and hardware-specific ones that
aren't known to be exploited, don't count. The finding comes from the manager's own CVE list,
not the cached reading, so it follows an upgrade or a new CVE straight away. Mute it like any
finding, on a device or fleet-wide, if you've judged the CVEs don't apply. Before 1.1.0-beta.20
CVEs were listed here but didn't affect the score.

**What a match means.** A match says the version is *listed* as affected. It doesn't say the
device can be attacked: many CVEs need a particular service (SSH, winbox, btest, the web
interface, hotspot) to be reachable. Read each one before acting. A few NVD entries give no
usable version range; they aren't matched, and the page says how many.

**Matches that may not apply.** NVD often lists a CVE as "before 7.5" with no starting
version, which takes in every RouterOS 6 release even when the flaw was only ever in v7. On a
v6 device such a match is shown greyed out as *may not apply*, with the reason, and isn't
counted in the version's total. Actively exploited CVEs are never greyed out.

**Corrections.** A few entries are known to be wrong for a release line and are left out,
with a note saying so. For example, CVE-2025-6443 is a VXLAN flaw listed as "before 7.20",
but RouterOS 6 has no VXLAN. If you find another, please
[open an issue](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues) with the CVE id.

**Local-Only Mode.** The download is listed under **Settings → Local-Only Mode** as
*RouterOS vulnerability list*. Turned off, nothing is fetched and the card says so. The release
notes also follow the *RouterOS changelogs* switch.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/security/cves` | The versions in the current site, with their CVEs |
| `POST` | `/api/security/cves/refresh` | Download the lists now |
