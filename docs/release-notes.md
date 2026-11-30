# MikroTik Manager 1.0

Released on Sunday 1 November 2026, after a week of release candidates (1.0.0-rc.1 to rc.9)
tested on real fleets.

1.0 is the first stable release: a version to run in production, where updates on the 1.0.x
line only fix things. It's the result of more than 130 beta releases since April 2026, many of them
shaped by people running MikroTik Manager on their own fleets.

## 1.0.46

Released on Sunday 29 November 2026. One fix.

- **The topology map no longer takes another switch for a managed device with the same name.**
  A neighbour with no address and a MAC the manager doesn't know was matched to a managed
  device by name alone. Replacing a UniFi switch with a MikroTik that took its name, while the
  UniFi was still connected, drew the UniFi's links on the MikroTik, on ports like "Port 13" it
  doesn't have. A name now only matches a neighbour that reports itself as MikroTik, or reports
  no platform. The map corrects itself on the next poll.

## 1.0.45

Released on Sunday 29 November 2026. Two fixes.

- **Guest WiFi no longer adds dead SSIDs on a legacy CAPsMAN access point.** On the legacy
  wireless package, the setup didn't see that a CAP hands its radios to the controller, so it
  added the guest SSID to them, and RouterOS left those interfaces disabled (#517). It now skips
  the controller's radios and says so, as it already did on the newer wifi package, or stops if
  every radio is the controller's. A guest network for CAPs belongs on the controller.
- **A failed backup download no longer stops the backend.** If the file behind a Settings →
  Backup & Restore download couldn't be read, the error went unhandled and took the backend down
  with it. The download now just fails, and a cancelled one no longer leaves the file open.
  Thanks to [@ofri-peretz](https://github.com/ofri-peretz) for the fix (#518).

## 1.0.44

Released on Sunday 29 November 2026. Three fixes.

- **A repeater no longer lists its upstream access point as a client.** A legacy wireless device
  running as a station (a repeater with no cable) lists the access point it's connected to in its
  registration table, and MTM took that for a wireless client, so the router showed up as a
  client of the repeater (#514). That entry is left out now.
- **Clients show their name and address when an access point places them.** Each device that
  sees a client keeps its own record of it, and the Clients page shows the one that says where
  the client is, often an access point or switch. Only the DHCP server, or a device with the
  client in ARP, knows its name and address, so those clients were listed without either. A
  blank is now filled from another device in the same site that knows it (#514).
- **No rate limiter warning after a restart.** The rate limiter connected to Redis on the first
  request, which then found it still connecting and logged "Redis unavailable, using in-memory
  fallback". It connects at startup now, and during a real Redis outage the warning is logged
  once a minute rather than for every request.

## 1.0.43

Released on Sunday 29 November 2026. One fix.

- **A Redis outage no longer floods the backend log.** While Redis was down, the job queues
  printed every failed reconnect in full, dozens a second, repeating the one-line "Redis error"
  the backend already logs. When the backend shut down after Redis, which can happen during a
  host reboot, ioredis also printed "Unhandled error event" for each retry. Both are gone, and
  any other queue error is still logged.

## 1.0.42

Released on Saturday 28 November 2026. One fix.

- **Adopting a device reports its result instead of a false failure.** The page gave up on the
  adoption after 30 seconds, and a static adoption takes about that long, so it could report a
  failure just before the device was registered, and the device then showed up anyway. The page
  now waits up to four minutes, which also covers DHCP adoptions that wait for a lease. When the
  device doesn't answer ping or rejects the password, the backend log now says so.

## 1.0.41

Released on Saturday 28 November 2026. One fix.

- **Changing only an SSID's VLAN ID in Wireless Settings applies it.** The page sends only what
  changed, and the VLAN ID was applied only together with a bridge, so a VLAN-only edit saved
  without changing anything on the device. The VLAN is now set on the radio's bridge port
  whenever it's sent: its PVID, an untagged member of that VLAN, and out of the VLAN it was
  untagged in before. Before, a radio moved to a new VLAN could stay listed in the old one too.
  Its tagged VLANs are left alone, so a wireless link that carries tagged VLANs keeps them.

## 1.0.40

Released on Friday 27 November 2026. One fix.

- **Turning on VLAN filtering on a new device warns instead of predicting a lost connection.**
  On a default config the bridge's VLAN table is empty and every port is on PVID 1. Change Guard
  showed turning on VLAN filtering in red, as cutting management. RouterOS adds VLAN 1 from the
  PVIDs, so management keeps working, but only through that automatic entry. It's now a warning
  that says which entry to add first: VLAN 1 with the bridge and the port management arrives on
  as untagged members. A management port on another PVID, or one that takes only tagged frames,
  is still shown in red.

## 1.0.39

Released on Friday 27 November 2026. Two fixes.

- **Polling recovers when Redis starts after the backend.** After a host reboot Docker restarts
  the containers in any order, so the backend could start before Redis. Polling, the scheduler and
  live updates then stayed broken, with "Connection is closed", until the backend was restarted
  by hand. The backend now waits for Redis before starting them, and its log says "Waiting for
  Redis" until it answers. Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev) for the
  report ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).
- **OIDC sign-in works with providers that sign ID tokens with ES256**, such as Kanidm
  ([#511](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/511)). Sign-in expected
  RS256 and failed with "unexpected JWT alg received". When the provider doesn't offer RS256, the
  algorithm it does offer is used. Thanks to [@judahrand](https://github.com/judahrand).

## 1.0.38

Released on Thursday 26 November 2026. A security fix, reported by [@judahrand](https://github.com/judahrand);
update as soon as you can. And one topology fix.

- **Firmware and wireless pages keep to the account's role and sites**
  ([GHSA-mcr6-fpx6-h5p9](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-mcr6-fpx6-h5p9)).
  - Starting a rollout needs what creating it does: admin on every device in it when it holds
    post-upgrade commands, operator otherwise. An operator could start a rollout an admin had
    made, and so run its post-upgrade commands.
  - A scheduled rollout is checked again when it comes due, against the account that scheduled
    it as that account is now. One that has since lost access to its devices, or was removed,
    no longer upgrades them: the rollout is cancelled with the reason on each device. Rollouts
    scheduled before this release have no account recorded and run as before.
  - A firmware mirror is managed by the site its package server is in now, not the site it was
    set up in, and only clients in a site you administer are reconfigured. A device moved to
    another site could still be changed from the one it left.
  - **Wireless → RF** TX quality, with no device chosen, showed every device in the fleet to an
    account limited to some sites. It shows that account's sites only.
  - **CAPsMAN** under a controller showed a CAP's name, status and interfaces even when the CAP
    was in a site the account can't see.
- **Two RouterOS 6 devices on a wireless link are joined on the topology map.** RouterOS 6
  doesn't report a bridge id, only its MAC, so a v6 bridge never matched the device below it.
  The id is now built from the bridge's priority and MAC. Thanks to
  [@Chillwifi-dev](https://github.com/Chillwifi-dev) for the report
  ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).

## 1.0.37

Released on Thursday 26 November 2026. Two fixes: duplicate addresses and RouterOS 6 on the topology map.

- **Duplicate addresses are checked per VRF, and point-to-point addresses are left alone.** The
  configuration audit warned about the same address on two interfaces even when they were in
  different VRFs, or on point-to-point links (a /32 whose network is the far end, MikroTik's
  equivalent of IP unnumbered). It now groups addresses by VRF, from `/ip/vrf` on RouterOS 7
  and `/ip/route/vrf` on RouterOS 6, and skips a /32 whose network differs from the address.
  The same loopback on two interfaces is still flagged. Thanks to
  [@eskyuu](https://github.com/eskyuu) (Steven) for the pull request
  ([#490](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/490)).
- **A RouterOS 6 device gets its spanning-tree link on the topology map.** RouterOS 6 names the
  bridge at the far end of a root port `designated-bridge`, where RouterOS 7 says
  `designated-bridge-id`, and only the v7 name was read, so a v6 device with a valid root port
  showed "No known connections". Thanks to [@Chillwifi-dev](https://github.com/Chillwifi-dev)
  for the report and the prints ([discussion #507](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/507)).

## 1.0.36

Released on Wednesday 25 November 2026. A fix for static routes.

- **A route with an invalid destination is refused before you add it.** The **Routing** tab
  took a destination such as 10.100.32.256/24, Review changes didn't flag it, and only the
  router refused it at apply. The form now says why and holds **Add Route** and **Review
  changes** until it's fixed, and the server refuses the same. A gateway that reads as an
  address but isn't one (192.168.1.256) is refused too. Thanks to
  [@ronchan44](https://github.com/ronchan44) (Ron) for the report
  ([#505](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/505)).

## 1.0.35

Released on Tuesday 24 November 2026. Two fixes from Ron's reports.

- **Editing an IP address has Review changes.** Changing an address in place on the device's
  **Config** tab now has a **Review changes** button, as adding one does, so you see what the
  change does before you save it. An address that is the network or broadcast address of its
  prefix, such as 192.168.33.0/24 or 192.168.33.255/24, is refused, with a host address
  suggested. Thanks to [@ronchan44](https://github.com/ronchan44) (Ron) for the report
  ([#505](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/505)).
- **The Connected Clients tooltip shows whole clients.** It read 3.8 when the chart averaged
  samples; it now rounds to 4 ([#504](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/504)).

## 1.0.34

Released on Tuesday 24 November 2026. A fix for CAPsMAN.

- **A CAP's Connected Clients chart counts its clients.** On a CAP of the legacy CAPsMAN, the
  chart on the device's **Radios** tab read 0 all the time: the CAP's own registration table is
  empty, since its clients are listed on the controller. It now takes the controller's count for
  that radio when it's the higher one. Thanks to [@ronchan44](https://github.com/ronchan44) (Ron)
  for the report ([#504](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/504)).

## 1.0.33

Released on Monday 23 November 2026. A label fix for Traffic.

- **Traffic's data health labels say what they count.** **Attribution rate** counted packets from
  a device MTM recognised as the exporter, not packets matched to a client, so it could read 100%
  while **Unattributed (local)** was large. It's now **From known exporters**, and **Flows
  attributed** is now **Flows counted**, since it includes flows in Unattributed (local). Thanks to
  [@godlessmind](https://github.com/godlessmind) for the screenshots
  ([Discussion #486](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/486)).

## 1.0.32

Released on Sunday 22 November 2026. A fix for Traffic.

- **Downloads through a router with a private WAN address are counted for the right client.**
  A router behind an ISP modem or CGNAT (its WAN address 192.168.x, 10.x or 100.64.x) had nearly
  all of its downloads shown in Traffic as **Unattributed (local)**, while uploads went to the
  right clients. Downloads are recorded at the WAN, addressed to the router, and the LAN client
  was taken from the post-NAT address only when the WAN address was public. It is now taken
  whenever that address is local. Traffic already recorded stays where it is. The Traffic page
  docs now say what Unattributed (local) means (Discussion #486, from
  [@godlessmind](https://github.com/godlessmind)).

## 1.0.31

Released on Saturday 21 November 2026. A security fix, and hardening from an outside review of
1.1; update soon if you have viewers or `read` API tokens.

- **Viewers and read-only API tokens could read command output, which can contain secrets**
  ([GHSA-rr75-cq8g-v6gq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-rr75-cq8g-v6gq)). What
  each device printed for a command run, and the run's CSV export, needed only viewer access, and
  only `{{secret:...}}` values were masked in it. A run that printed Wi-Fi or WireGuard keys showed
  them to accounts that see `••••••••` everywhere else. Output is now for operators and admins;
  viewers see each device's status and errors, with a note saying why. If viewers or `read` tokens
  may have read such a run, consider changing those secrets.
- **Removing one device's SSH key could remove another's.** The match was on the start of the key's
  comment, so revoking device 1's key also took device 12's, which then lost SSH. It now matches
  that device's keys only.
- **Changing your password, and setting up or turning off two-factor, have a limit per account**
  (10 tries per 15 minutes), so a stolen session can't keep guessing the account password. The
  two-factor lockout counter can no longer be left without an expiry by a restart.
- **Smaller hardening**: scripts, styles and images carry the same security headers as pages; a
  negative or non-numeric `?limit=` gets the default instead of an error; only admins are told the
  admin account still has its default password; the username in the SSH key import is quoted.

## 1.0.30

Released on Saturday 21 November 2026.

- **Devices that get their updates from the package mirror now show them everywhere.** The
  Firmware page knew the mirror held a newer version for a device, but the Dashboard, the device
  list, the device's own page, alerts and reports only went by the device's own check with
  MikroTik, which finds nothing on a switch with no internet. They now count the mirror too,
  within about ten minutes of a sync, in Dark Site Mode as well. **Install & Reboot** on such a
  device says to upgrade it with a mirror rollout instead of calling it up to date
  ([Local package mirror](firmware.md#switching-devices-to-the-mirror)). Thanks to
  [@ddavehauser](https://github.com/ddavehauser) for [#482](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/482).

## 1.0.29

Released on Friday 20 November 2026. Two security fixes from the 1.1 security review, and a
RouterBOOT fix from Steven Wilton ([@eskyuu](https://github.com/eskyuu)); update soon.

- **A long version string from a device could stall the manager**
  ([GHSA-vf5h-hmmw-67wq](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-vf5h-hmmw-67wq)). The poller compares the RouterBOOT
  versions a device reports before storing them, and the parser slowed with the square of their
  length: 200,000 characters held up the web UI, API and polling for about 19 seconds. Real
  RouterOS doesn't send such a thing, but a fake RouterOS API server added as a device could.
  Version strings are now cut to 64 characters before they're read.
- **Site-limited operators could rename neighbours on other sites' maps**
  ([GHSA-3cq7-qcrg-vqj5](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-3cq7-qcrg-vqj5)). The part of 1.0.28's fix that was
  missed: the name and type of a discovered neighbour, which show on every site's map. A
  site-limited account now names only the neighbours on its own part of the map.
- **RouterBOOT upgrades said a device "didn't restart when asked (twice)" when it had.** The
  check compared uptime with a reading taken just after the first reboot, so a device that took
  longer than that to come back from the second looked like it never went down. It now counts
  the time since that reading, and a changed bootloader version also proves the restart. Thanks to
  Steven Wilton ([@eskyuu](https://github.com/eskyuu)) for [#481](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/481).
- **Hardening from the review**: pasted certificates are read in linear time (a 10 MB field of
  BEGIN lines took a long while), and generated command secrets use every character equally
  often.

## 1.0.28

Released on Friday 20 November 2026. A security fix; update soon if you use per-site roles.

- **Accounts limited to some sites saw, and could rearrange, other sites' parts of the map**
  ([GHSA-97cq-mgp7-9p5f](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-97cq-mgp7-9p5f)). The discovered-devices list showed neighbours
  heard anywhere in the fleet, with their addresses and the names of devices managed in other
  sites, and the topology map sent every site's hidden links, positions and link colours. An
  operator in one site could also move, recolour, hide or show links on another site's map. A
  site-limited account now sees only what its own sites' devices heard and its own part of the
  saved map, and changes it only where it's an operator or admin. No device logins or settings
  were exposed. Found in the 1.1 security review.

## 1.0.27

Released on Thursday 19 November 2026.

- **AP Radio TX Retries says why it's empty under legacy CAPsMAN.** The card works from each
  client's CCQ, which a legacy `wireless` radio reports in its own registration table. Once
  CAPsMAN manages the radio, its clients show only on the controller, whose
  `/caps-man registration-table` has no CCQ, so there is nothing to chart. The card now says
  so, rather than suggesting only Wi-Fi 6/7 radios lack it. Thanks to Ron
  ([@ronchan44](https://github.com/ronchan44)) for
  [#470](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/470) and the prints that
  confirmed it.

## 1.0.26

Released on Thursday 19 November 2026. Performance on large fleets, all from
[@JohnDepon](https://github.com/JohnDepon), who measured MikroTik Manager polling 126 devices
and fixed what held it back, one cause at a time. On that install the database went from
about 365% CPU to 13%, and polls stopped timing out and marking healthy devices offline.

- **The Clients list and counts no longer spend seconds compiling.** Postgres compiled every
  client query (JIT) for about 2.7 s before running it in 0.1 s. It's off for the app's
  connections ([#471](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/471)).
- **Pages refresh on their own timers, not on every device poll.** The Dashboard, Clients,
  Events and Firewall Logs refetched their heaviest queries each time any device was polled,
  several times a second on a big fleet. They refresh every 30 to 60 seconds, as before
  ([#473](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/473)), and the
  Dashboard's wireless count asks for the total alone
  ([#478](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/478)).
- **Less work per poll:** the fleet and site client totals are counted once every 15 seconds
  in one query ([#474](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/474)); a
  device's clients are stored in one statement
  ([#475](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/475)); a client whose
  MAC has no known vendor isn't looked up again every poll
  ([#476](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/476)); and log times
  are read with far fewer time zone lookups
  ([#472](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/472)).
- **The clients table stays small.** An index nothing needed made every client update write
  to every index and leave dead rows behind. It's dropped, and the table leaves room on each
  page so updates stay in place
  ([#477](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/477)). This runs once
  when the backend starts after the update and takes well under a second.
- **The site list is as wide as its longest name**, so long site names aren't cut to a few
  letters, with the device counts lined up and the full name on hover
  ([#480](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/480)).

## 1.0.25

Released on Thursday 19 November 2026.

- **Firewall Logs shows rules in your own chains.** RouterOS logs a rule in a chain of your own
  (a jump target, such as `LAN-to-WAN`) under that chain's name rather than input, forward or
  output, and Firewall Logs left those lines off the page. They show now, with the chain's
  name, and the **Action** filter reads them from their log prefix as it does any other line.

## 1.0.24

Released on Thursday 19 November 2026. A security fix, reported by
[@davidcoulson](https://github.com/davidcoulson); update as soon as you can.

- **Replacing a device by its serial kept its saved SSH password at the new address**
  ([GHSA-p885-qw7f-rgx2](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-p885-qw7f-rgx2)).
  Adding a device whose serial a managed device already has can replace that device, at the
  address given. It kept the device's saved SSH login, so an operator could point a device at a
  host that answered with its serial and have the next backup log in there with that password.
  As when a device is edited, the saved SSH login now stays only when the address is unchanged,
  or for a fleet admin; otherwise the device has only the logins given with the add. Replacing a
  device also needs operator or admin on its site, in single and bulk adds alike: a viewer role
  there was enough.
- **Top Talkers names on the Dashboard** stopped at 20 characters however much room the row had.
  They use the row now, shortened only where they run out of it, with the whole name on hover.
- **The Dashboard on a phone.** Its rows of cards kept two or three columns at any width, so on a
  phone Top Talkers was a narrow strip and the fleet tiles were a few pixels each. They stack
  now, and the layout from 1024 pixels up is as before.

## 1.0.23

Released on Thursday 19 November 2026.

- **Less load from the Devices page and Dashboard.** Every device poll told an open Devices page
  or Dashboard to fetch the whole device list again, which on a large fleet meant several times a
  second. They now wait a second and fetch once for everything that changed in it. Thanks to
  eskyuu ([#467](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/467)).

## 1.0.22

Released on Wednesday 18 November 2026.

- **Chart text you couldn't read.** A client's Signal Strength chart drew its Excellent, Good
  and Fair names in green and amber over bars of the same colour; they now sit beside the chart.
  Thanks to Stanley ([Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85)).
  Going through every chart in light and dark mode found more, also fixed:
    - Axis numbers and titles were a faint grey on the dark theme. They now use the theme's
      muted text colour everywhere.
    - Tooltips on the client page, Hardware, a port's packets and Radios were always dark, or
      had no background. They follow the theme now.
    - A client's traffic tooltips had lost the words Download and Upload.
    - RF Health on the Wireless page put white numbers on bright green, lime and amber. They're
      dark where that reads better, and empty retry tiles no longer show light grey in dark mode.
    - The roaming timeline wrote signal values in those same bright colours; the colour is a dot
      beside the value now.
    - The Dashboard's Connected Clients times fell back to a serif font.

## 1.0.21

Released on Tuesday 17 November 2026.

- **Editing a bridge VLAN dropped its name.** An edit on the VLANs tab removes the entry and
  adds it back, and the new one lost the entry's comment, which the manager shows as the VLAN's
  name, along with whether it was disabled. Both now carry over, as do MVRP forbidden ports set
  on the device.

## 1.0.20

Released on Monday 16 November 2026.

- **Spanning-tree roles were lost seconds after being read.** Each poll read the spanning tree
  and marked every link's role, then re-read neighbours, which rebuilt the links without it. The
  topology map rarely showed a blocked link for long, and a client's way up couldn't use the
  root port to tell which way is up, so on some networks two switches each named the other as
  their way up. Roles now survive the rebuild.

## 1.0.19

Released on Monday 16 November 2026.

- **Device tools: Ping failed on RouterOS 6, and Traceroute showed no results**
  ([#460](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/460)). Ping asked for
  `/tool/ping`, which only RouterOS 7 has; it now uses `/ping`, which both have. Traceroute
  results were dropped on every version: RouterOS sends a snapshot of the whole route per round
  of probes, and the last one is now shown. Ping's summary also showed the totals after the first
  packet, and loss in red when there was none. Thanks to schmitt330 for the report.

## 1.0.18

Released on Monday 16 November 2026. Security fixes, reported by
[@davidcoulson](https://github.com/davidcoulson); update as soon as you can.

- **Saved alert passwords and tokens could be sent to another server**
  ([GHSA-qm4w-hmcg-7rq9](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-qm4w-hmcg-7rq9)).
  Changing an alert channel's server needs its password or token typed again, but a request
  that left the secret out skipped that check, so an operator could point the channel at their
  own server and press **Test**. A left-out secret is now treated like the masked one, turning
  off an email channel's TLS or certificate check counts as a new server, and a secret that
  arrives already encrypted is refused everywhere the manager would decrypt it (alert channels,
  webhook signing secrets and bulk device adds).
- **Operators could run commands as the router's admin through a firmware rollout**
  ([GHSA-fv5m-vfmw-8h9v](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-fv5m-vfmw-8h9v)).
  Running commands has been admin-only since 1.0.9, but an operator could still write a command
  template and pick it as a rollout's post-upgrade command. Templates are now written by fleet
  admins only, and a post-upgrade command needs admin access to every device in the rollout
  ([Bulk commands](commands.md#templates)).
- **Site-scoped accounts could reach other sites through a differently spelled address**
  ([GHSA-4rjj-7mfg-vrpg](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-4rjj-7mfg-vrpg)).
  `/api/firmware/ROLLOUTS/…` or a trailing slash reached the same action as the usual address
  but skipped the site check, so a rollout, update channel, tag, metric or backup in another
  site could be reached. The checks now read every spelling the same way. Installs without
  site-scoped accounts weren't affected.

## 1.0.17

Released on Sunday 15 November 2026.

- **Saving a site could remove its map pin**
  ([#362](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/362)). Renaming a site
  or changing its group, without touching the address, cleared its position. A save now changes
  the pin only when it sends one or when the address changes. Thanks to Ron for the report.

## 1.0.16

Released on Friday 13 November 2026.

- **After an update, the dashboard said the latest release was older than the one running**
  ([#443](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/443)). The update check
  keeps its answer for a day, and the new version kept using the answer the old one had saved. The
  saved answer now records which version and channel asked, and the check runs again when either
  changes.

## 1.0.15

Released on Wednesday 11 November 2026.

- **Switching to API-SSL or HTTPS explains "not enough permissions"**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)): which step the
  router refused, and that the user the manager logs in as needs the `full` group or the missing
  policies.

## 1.0.14

Released on Monday 9 November 2026.

- **Switching a device to API-SSL or WebFig to HTTPS failed behind Cloudflare**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)). On an older
  router, creating and signing the certificate can take a few minutes, and Cloudflare gives up on a
  request after 100 seconds and shows its own 502, while the switch carried on unseen. Now a switch
  that takes longer than about 25 seconds carries on in the background, the page checks back
  every few seconds and shows the outcome when it's ready, and no other change can reach the device
  until it's done. See [Behind a reverse proxy](configuration.md#behind-a-reverse-proxy).

## 1.0.13

Released on Monday 9 November 2026. Updates are safer for the databases.

**This update restarts Postgres, Redis and InfluxDB once**, because their settings changed. Your
data stays as it is.

- **Redis repairs a damaged data file instead of refusing to start.** If Redis's append-only
  file is damaged, for example because the disk lost a write in a power cut or a hard reset,
  Redis wouldn't start, and the whole manager waited for it. This happened on a production
  install: the damage sat unnoticed for a day, because Redis reads the file only when it starts,
  until an update restarted it. The file is now checked before Redis starts and, if it's
  damaged, repaired with Redis's own tool, which cuts it at the last good record. Redis holds
  only the job queue, which refills itself, so nothing else is lost. A copy of the damaged files
  is kept, and Redis's log says what happened. See
  [The databases during an update](configuration.md#the-databases-during-an-update).
- **Postgres, Redis and InfluxDB get 60 seconds to stop cleanly** when an update or a restart
  stops them, instead of Docker's 10, so none is cut off mid-write.
- **A Redis password with quotes or `$` in it broke Redis's health check.** The password now
  reaches Redis and the check through the container's environment instead of being pasted into
  a shell command.

## 1.0.12

Released on Monday 9 November 2026. Clients that stayed online, mirror rollouts on small
switches, and the CRS354's QSFP+ ports.

- **Clients stayed online long after they'd left**
  ([#363](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/363)). RouterOS keeps
  `stale` and `failed` ARP entries, MAC and all, for days on a quiet VLAN, and any that wasn't
  `failed` counted as the client being there, so phones stayed online all weekend. Only entries
  the router is in touch with count now (`reachable`, `delay`, `probe`, or static). A `stale` one
  keeps a client that's already online for 15 minutes, so a quiet printer doesn't flicker, but
  never brings one online. Thanks to aziz for tracking down the cause. See
  [Clients](clients.md#where-the-data-comes-from).
- **Mirror rollouts refused switches with 16 MB of flash.** A device such as a CRS309 or hAP ac²
  runs from RAM and downloads packages into RAM, but the rollout measured them against its free
  flash, about 3 MB, and stopped with "Not enough space". It checks free memory on those devices
  now, keeping a margin for the device itself. Reported by Manuel in
  [Discussion #85](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/discussions/85).
- **The CRS354's QSFP+ ports drew as eight separate cages.** The CRS3xx names its QSFP+ lanes
  `qsfpplus1-1` to `qsfpplus2-4`, which didn't fit the lane naming the faceplate knew, so each lane
  was a cage of its own (Q1, Q1, Q2, Q2 and so on). They're two cages of four lanes now. Also
  reported by Manuel.

## 1.0.11

Released on Sunday 8 November 2026. Trunk ports and their native VLAN.

- **A trunk port dropped untagged traffic.** Setting a port to trunk wrote
  `frame-types=admit-only-vlan-tagged`, so the native VLAN the port editor offered never
  applied: a laptop, printer or unmanaged switch plugged into a trunk port couldn't talk at all.
  A trunk now accepts both kinds of frame. Tagged frames go to its tagged VLANs, and untagged
  frames join the native VLAN, which the port carries untagged. Tick **Tagged only** for a trunk
  that should drop untagged frames, as before. Saving a trunk also takes the port out of any
  untagged VLAN other than its native one. Trunks saved by older versions open with
  **Tagged only** ticked and keep working as they did until you untick it and save. See
  [Changing a port's VLAN](devices.md#changing-a-ports-vlan).

## 1.0.10

Released on Sunday 8 November 2026. Switching a device to API-SSL.

- **Switch to API-SSL: a failure now says why**
  ([#417](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/417)). When the
  manager's reply never reached the browser, for example because a reverse proxy in front of
  MikroTik Manager gave up while a router signed its certificate, the page said only "Could not
  enable API-SSL". It now says what happened, such as a lost reply with its HTTP status or no
  answer in time, and that the switch may still finish, and the device list refreshes to show it.
  Failures are also written to the backend log. Tested on RouterOS 6.49.21.
- **Switch to API-SSL could refuse its own check.** When a device that had been on API-SSL
  before was switched again and kept the certificate already on api-ssl, the certificate pinned
  the first time no longer matched, so the login that decides the switch was refused. The old pin
  is now cleared when a switch starts.

## 1.0.9

Released on Sunday 8 November 2026. Who can open a shell or run commands, and the site switcher.

- **The web terminal is for admins only**
  ([#411](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/411)). A shell signs in
  as the router's admin account and skips Change Guard and Review changes, so operators no longer
  get one; a site admin still gets one on devices in their sites. For the same reason, running
  **bulk commands** is admin-only too. Operators keep every guarded edit on the device tabs, and
  can still cancel a bulk command run.
- **Switching sites left you on another site's device**
  ([#414](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/414)). Picking a site in
  the selector while a device page was open kept showing that device, even when it belonged to
  another site. The page now goes back to the device list when the new site doesn't include the
  device; picking the device's own site keeps it open.

## 1.0.8

Released on Saturday 7 November 2026. Fixes for the device page's update check and for RouterBOOT
upgrades.

- **The update check forgot the update channel.** On a device's **Config** tab (the **Firmware** tab
  in 1.1), the channel showed after **Check for Updates** until the page was reloaded, then went back
  to *not checked yet*. The manager saves the channel each device reports, but the device page
  didn't load it. It does now
  ([#413](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/413)).
- **A RouterBOOT upgrade could be reported as failed when only its reboot hadn't happened.** In a
  rollout, a CRS310 took the new RouterBOOT but not the reboot after it, and stayed up. The rollout
  waited 12 minutes and reported *device did not come back*, although the device was reachable the
  whole time, and it showed as up to date after its next reboot. Now, if a device is still up two
  minutes after the reboot was sent, the manager sends it again. If it still doesn't restart, the
  rollout says so: the RouterBOOT was written, the device is running, and a reboot finishes it.

## 1.0.7

Released on Saturday 7 November 2026. Housekeeping: restore points left on devices, Postgres's
shared memory, and two development-only dependency alerts.

- **Old Change Guard restore points are cleared from devices.** Each guarded change saves a
  restore point (`mtm-rp-….backup`) that only its revert scheduler reads. They were left behind
  when a revert fired, when the manager restarted mid-change, or when the clean-up couldn't reach
  the device, and piled up in the device's files. After each change, Change Guard now removes any
  restore point whose revert scheduler is gone, in binary and script mode, and keeps one that's
  still armed ([Change Guard](change-guard.md)).
- **Postgres gets 256 MB of shared memory** (`shm_size` in both compose files). Docker's default
  is 64 MB, and on a large events table Postgres's parallel queries and parallel `VACUUM` could
  fail with *could not resize shared memory segment … No space left on device*. If you keep your
  own copy of the compose file, add `shm_size: 256m` to the `postgres` service.
- `minimatch` in the build and test tooling is updated to 11, clearing two Dependabot alerts.
  Neither it nor `deepmerge` (an alert with no fix yet) is in the images.

## 1.0.6

Released on Thursday 5 November 2026. A fix for Change Guard on bridges whose VLAN table names
an interface list.

- **Change Guard warned about the wrong port.** On a bridge where a VLAN's row tags an interface
  list, such as `tagged=all`, editing one port's VLANs could be blocked with a warning that a
  different port, the one management arrives on, "would not be a member of VLAN 1 at all". The
  change didn't touch that port. Change Guard's prediction didn't expand the list into the ports
  it covers, so it lost track of them. It now expands `all`, `none` and named lists as RouterOS
  does ([Change Guard](change-guard.md)).

## 1.0.5

Released on Tuesday 3 November 2026. A fix reported by [@ronchan44](https://github.com/ronchan44).

- **Backup all didn't say which devices failed.** It showed a count, such as "Backed up 2/5
  devices", but not which devices failed or why, though the server knew. The dashboard now
  lists each one with its reason, and its name opens the device. Sync config does the same
  ([Backing up every device](backups.md#backing-up-every-device)).

## 1.0.4

Released on Monday 2 November 2026. A fix for switching a port from trunk to access.

- **A port set to access stayed tagged on its old VLANs.** Saving a trunk port as access set its
  PVID and made it admit only untagged frames, but left it a tagged member of every VLAN it had
  carried, so the switch kept sending those VLANs out of it tagged. Opening the port again showed
  it as a trunk, as if the change hadn't happened. An access port now leaves every VLAN but its
  PVID's, and Change Guard predicts that, so taking the port that carries tagged management to
  access is caught as a lockout. The port editor now shows a port in the mode its frame
  admission says. A port left half-changed by the old save opens as access; save it again to
  finish the change ([Changing a port's VLAN](devices.md#changing-a-ports-vlan)).

## 1.0.3

Released on Monday 2 November 2026. Two dashboard warnings that showed when nothing was wrong,
both reported by [@azizfayziev](https://github.com/azizfayziev).

- **"No recent backup" for devices that hadn't changed.** A configuration snapshot is only
  stored when the configuration changes, so a device unchanged for a week was flagged even
  though its newest backup was current. The hourly check that finds the configuration unchanged
  now counts as a fresh backup ([Backups](backups.md#finding-one),
  [#377](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/377)).
- **"Co-channel overlap" counted radios that don't overlap.** It counted a CAPsMAN controller's
  copies of its CAPs' radios as extra radios, and compared radios across the whole fleet. It
  now uses the Channel Usage analysis, which compares radios per controller and per site. In
  Channel Usage, standalone APs are now grouped by site too ([Wireless](wireless.md#rf-health),
  [#365](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/365)).

## 1.0.2

Released on Sunday 1 November 2026.

- **Log collection uses much less CPU.** Turning device log times into real times built a new
  time zone formatter for every line; it now reuses one per zone, which makes a large log poll
  around 7 to 15 times cheaper. Times come out exactly as before. Thanks to
  [@KevinGinger](https://github.com/KevinGinger)
  ([#374](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/pull/374)).
- **Building from a checkout no longer picks up its local packages.** The backend image copied
  the checkout's own `node_modules` into the build, so a checkout last used on another branch
  could build a broken image. Only matters if you build the images yourself.

## 1.0.1

Released on Sunday 1 November 2026, the same day as 1.0.0. Security fixes, reported by
[@pimlie](https://github.com/pimlie); update as soon as you can.

- **Site-scoped accounts could reach other sites' devices**
  ([GHSA-j9x4-qwcj-p8v8](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-j9x4-qwcj-p8v8)).
  An id written in an unusual way (`"20"` in a list, `0x14`, `+5`, `5x`) passed the site check
  but still reached the device, backup or rollout, so an operator limited to one site could run
  commands on any device. Ids are now read one way everywhere, a second site check can't raise
  the role the first one set, and security-check mutes are limited to the account's sites.
  Installs without site-scoped accounts weren't affected.
- **Device passwords could be sent unencrypted, or to another address**
  ([GHSA-63v6-w7qf-349f](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/security/advisories/GHSA-63v6-w7qf-349f)).
    - Adding a device with no port tried API-SSL and the plain API at the same time, so the
      password crossed the network unencrypted even when API-SSL worked. The plain API is now
      tried only when API-SSL isn't available ([Devices](devices.md#adding-devices)).
    - Moving a device to another address sent its saved SSH password there. Now only the
      passwords entered with the move are used ([Devices](devices.md#device-credentials)).
    - Alert email didn't check the mail server's certificate. It does now, and requires STARTTLS
      before sending a login; untick **Check the server's certificate** on the channel for a
      server with a self-signed certificate ([Alerting](alerting.md#email)).
    - Two-factor codes are limited per account as well as per address, and each code signs in
      once.
- **RouterBOOT upgrades stayed pending after they were done**, and after a RouterOS downgrade an
  older RouterBOOT was offered as an upgrade
  ([#372](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/372)).

**Check after updating:** if alert email stops arriving, open the channel and use **Send test**.
A mail server with a self-signed certificate, or one that doesn't offer STARTTLS, now needs
**Check the server's certificate** unticked.

## What it does

MikroTik Manager is a self-hosted manager for fleets of MikroTik routers, switches and access
points on RouterOS 6 and 7.

- **Inventory and health.** Devices grouped into sites and site groups, live status, resources,
  availability and reboots, hardware sensors, optics and PoE. Adoption of configured and
  factory-default devices. [Devices](devices.md), [Sites](sites.md), [Adopting devices](adoption.md)
- **Configuration from one place.** Ports, bridges, VLANs (bridge, switch-chip and VLAN interfaces),
  IPv4 and IPv6 routes with routing tables, firewall and NAT, queues, wireless, DHCP, DNS, NTP,
  WireGuard, logging, SNMP and LLDP, bulk commands, templates and firmware rollouts in waves.
- **Change Guard.** Every change that could cut the manager off is checked against the device's
  real management path first, and protected by an automatic revert if the device stops answering.
  [Change Guard](change-guard.md)
- **Security.** A posture check for every device (management services, firewall input rules,
  IPv6, RoMON, certificates), known RouterOS vulnerabilities in the fleet, device certificates
  from the manager's own CA, SSH keys, and fixes you can apply in one click.
  [Security page](security.md)
- **Clients, wireless and traffic.** Client history and identification, roaming, Wi-Fi radios,
  RF health, rogue APs, guest Wi-Fi, CAPsMAN, NetFlow traffic analytics, firewall logs, LTE.
  [Clients](clients.md), [Wireless](wireless.md), [Traffic analytics](traffic.md)
- **Operations.** Topology from LLDP and spanning tree, configuration backups and diffs, alerting
  with webhooks and reports, maintenance windows, platform backup and restore, single sign-on,
  per-site roles, scoped API tokens and an audit log. [Alerting](alerting.md),
  [Backups](backups.md), [API and automation](api.md)
- **Scale.** A poller built for large fleets: batched reads, optional persistent sessions,
  separate worker processes, and a health view that says when it's falling behind.
  [Polling and scaling](scaling.md)

## Upgrading from a beta

No settings need changing. Database migrations run automatically on startup.

1. Take a [platform backup](platform-backup.md) first (**Settings → Backup & Restore**). It's
   cheap insurance.
2. Update as you always have, including the compose file, not only the images
   ([Updating and image versions](configuration.md#updating-and-image-versions)):
    - from a git checkout: `git pull`, then `docker compose pull && docker compose up -d`
      (or `docker compose up -d --build backend nginx` if you build locally);
    - with the GHCR compose file: download `docker-compose.ghcr.yml` again, keep your `.env`,
      then pull and start.

### Release channels

From 1.0 there are two channels ([details](configuration.md#release-channels)):

- **Stable**, the default: `main` and the `:latest` images. 1.0.x, fixes only.
- **Beta**: `dev` and the `:beta` images. New features as betas of the next minor version.

If you update from `main` or run `:latest` today, you're on stable and don't need to do
anything. The update notice in the app now understands release candidates and follows your
channel.

## Known issues

- On access points using the legacy wireless driver with RouterOS 6, the security of
  neighbouring networks in AP scans shows as *unknown*: their scan doesn't report encryption
  over the API, and RouterOS 6 can't return a script's output the way RouterOS 7 can. On
  RouterOS 7, MikroTik Manager reads it from the scan run as a script
  ([#295](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/295),
  [Wireless](wireless.md)).

## After 1.0

Planned for the next minor version, on the beta channel: finer user roles and permissions,
editing the IPv6 firewall, adding and editing VLAN interfaces, quick firewall presets, IPsec,
PPPoE, EoIP and Netinstall views, resizable client list columns, a read-only MCP connector for
AI-assisted reviews, and major dependency upgrades. Issues labelled
[post-stable](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/labels/post-stable) are
the running list.

## Thank you

To everyone who reported a bug, asked for a feature, tested a build or sent a pull request.
Code contributors: @davidcoulson, @thanhtrung5763, @tomk1s and @denis-ev. Security reports:
@otuva and Artur Chlebicki. And the many people whose reports and ideas shaped it, among them
@Orhideous, @azizfayziev, @henkb-gh, @ronchan44, @cybr4nx, @dlemery, @trackersoft, @rvanderwouw,
@kraken-XIV, @thadrumr, @devaux, @gbil, @Bigben83 and many more.
