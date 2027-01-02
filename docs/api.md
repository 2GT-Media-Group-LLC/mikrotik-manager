# API and automation

[← Documentation index](README.md)

The web UI is a client of the same REST API you can drive yourself. Anything the interface
does is available to a script.

## Scoped API tokens

Issue tokens under **Settings → Automation**.

- Prefix `mtm_…`, with **read** or **write** scope and an optional expiry
- Shown **once** on creation — only a SHA-256 hash is stored
- Mapped onto the role model: no token can perform admin actions or manage other tokens,
  regardless of scope

```bash
curl -sk https://manager.example.com/api/devices \
  -H "Authorization: Bearer mtm_your_token_here"
```

A token with `read` scope is rejected on any mutating request, so a monitoring integration
cannot change your network even if the token leaks. It is also refused on requests that make
a device do something, such as a firmware check or a wireless scan, and it gets device secrets
masked (see below).

### What read-only access can see

Viewers and `read` tokens see configuration, but not the secrets inside it. Wi-Fi keys,
WireGuard private keys, SNMP communities and hotspot user passwords come back as
`••••••••`, as do Slack and Discord webhook URLs for everyone. Operators and admins get the
real values, because the edit forms need them.

## Session authentication

The UI authenticates with a JWT obtained from `/api/auth/login`, optionally followed by
`/api/auth/totp/verify` when two-factor is enabled. Tokens are bearer credentials and are
sent in the same `Authorization` header. The short-lived token `/login` returns while waiting
for the two-factor code only works for `/api/auth/totp/verify`; it isn't a session. An account
gets 5 wrong codes per 15 minutes, from any address, and each code signs in once; before 1.0.1
only the per-address limit applied.

Setting up two-factor again (`/api/auth/totp/setup`) doesn't touch the authenticator in use:
the new secret replaces it only when `/api/auth/totp/confirm` accepts a code from it. Before
0.24.50 starting setup and abandoning it locked the user out.

For scripting, prefer an API token — it is scoped, revocable, and unaffected by password
or 2FA changes.

## Endpoints worth knowing

| Endpoint | Purpose |
|---|---|
| `GET /api/devices` | Fleet inventory with status, model, versions and serials |
| `POST /api/devices/:id/sync` | Force an immediate full collection for one device |
| `GET /api/devices/:id/management-path` | How the manager reaches a device, with the reason for each hop |
| `POST /api/devices/:id/preflight` | Analyse a change **without applying it** |
| `POST /api/devices/:id/change-guard/check` | Can this device arm auto-revert right now? (`ready`, `reason`) |
| `POST /api/devices/:id/change-guard/probe` | Report which safety mechanisms the device supports |
| `GET /api/devices/:id/config-health` | Latest standing-audit findings |
| `POST /api/devices/:id/check-api` | For a device added over SSH only: does the API answer now? If so it becomes an ordinary device (`api: true`); otherwise `reason` says why |
| `GET /api/devices/:id/l3hw` | L3 hardware offloading state, routed VLANs and chip counters (`supported: false` on devices without a capable chip) |
| `PUT /api/devices/:id/l3hw` | Turn offloading on or off (`{"enabled": true}`) under Change Guard; returns 409 with `needs_acknowledgement` when forward or NAT rules would be bypassed, so resend with `"acknowledge_firewall": true` |
| `GET /api/topology` | Graph of devices, links, external nodes, and distrusted identifiers |
| `POST /api/operations/backup-all` | Back up every online device in scope, a few at a time. Answers when all are done with `total` and `results` (`id`, `name`, `ok`, `error`), which can take minutes. With `{"background": true}` it answers `202` at once with a `run_id` |
| `GET /api/operations/backup-all/:runId` | A background run you started: `running`, `done` and `total`, and `results` once it ends. Kept for an hour |
| `GET /api/operations/insights` | The dashboard's "things to handle" feed |
| `GET /api/sites` | Sites with device counts (see [Sites](sites.md)) |
| `GET /api/metrics/resources/latest` | Newest CPU and memory point per device: `{"devices": {"<deviceId>": {"cpu_load", "memory_used", "memory_total", "time"}}}`. `cpu_load` is a percentage, memory is in bytes, `time` is ISO 8601. Devices with no point in the last 15 minutes are omitted. Returns `503` if the metrics database cannot be read. Read-only; honours site scoping |
| `GET /api/metrics/interfaces/latest` | Newest byte counters per device and interface: `{"devices": {"<deviceId>": {"<interface>": {"rx_bytes", "tx_bytes", "time"}}}}`. See [Interface counters](#interface-counters). Returns `503` if the metrics database cannot be read. Read-only; honours site scoping |

### Interface counters

`rx_bytes` and `tx_bytes` from `/api/metrics/interfaces/latest` are the router's **cumulative counters** (`rx-byte` / `tx-byte` from `/interface/print stats`), not per-interval deltas. They only grow, and reset to zero when the device reboots or the interface is recreated. Each value is the newest sample in the last 15 minutes, and `time` is when that sample was collected.

To get a rate, poll the endpoint, keep the previous `rx_bytes` and `time` for each interface, and compute `(rx_now - rx_prev) / seconds_between_times`. Take the interval from the two `time` values, not from when you polled, and if the counter went down treat it as a reset and discard that interval. Multiply by 8 for bits per second.

### Scoping a request to one site

Collection endpoints accept an `X-Site-Id` header (or `?site_id=`) that limits the
response to devices in that site:

```bash
curl -H "Authorization: Bearer $TOKEN" -H "X-Site-Id: 2" \
     https://mtm.example.com/api/devices
```

**Omitting it means unscoped**, returning the whole fleet exactly as before sites
existed — existing scripts and tokens need no change. Per-device endpoints
(`/api/devices/:id/...`) are already scoped by the device itself and ignore the header.

One thing to know if you create devices via the API: a device joins the site the
request was scoped to, falling back to the default site. A device belonging to no site
is invisible whenever a site is selected, so this is set rather than left null.

`preflight` is the useful one for automation: it returns the same verdict the UI shows,
so a pipeline can refuse its own change before touching the device. See
[Change Guard](change-guard.md#lockout-prediction).

## Applying a guarded change from a script

Guarded endpoints return **409** with `lockout: true` and a verdict when a change is
predicted to sever management. To proceed anyway, resend with `confirm_lockout: true` —
the change then runs under Change Guard, so a mistake still recovers itself.

```bash
# Refused, with an explanation
curl -sk -X PUT https://manager.example.com/api/devices/8/ports/ether1/vlan \
  -H "Authorization: Bearer mtm_…" -H 'Content-Type: application/json' \
  -d '{"pvid":99,"tagged_vlans":[],"untagged_vlans":[99]}'

# Accepted, relying on auto-revert
curl -sk -X PUT https://manager.example.com/api/devices/8/ports/ether1/vlan \
  -H "Authorization: Bearer mtm_…" -H 'Content-Type: application/json' \
  -d '{"pvid":99,"tagged_vlans":[],"untagged_vlans":[99],"confirm_lockout":true}'
```

A confirmed override requires auto-revert. If the device can't arm it, the request fails
with **422** and `code: "guard_required"`, and nothing is applied. The same applies when
the prediction flagged a warning or couldn't read the device.

For a DELETE, which has no body, send `?confirm_lockout=true` instead.

Writes to one device run one at a time. While another change to the same device is being
applied or verified, a write returns **409** with `code: "device_busy"`; retry after a few
seconds. It is told apart from a lockout by `code`, and a lockout always carries
`lockout: true`.

`POST /api/devices/:id/routing` takes `dst_address`, `gateway`, optional `distance`,
`comment` and `routing_table`. `routing_table` must be a table that exists on the device
(`/routing/table`); omit it for the `main` table. `GET /api/devices/:id/routing` rows
include `routing-table`, `vrf-interface` and `type`.

Firewall, NAT, address-list, routing and WireGuard writes return a short `message` and the
`guard` block rather than the updated table; read the table again with the matching GET.

A successful guarded change returns a `guard` block describing what happened:
`confirmed`, `auto_reverting`, an `unprotected_reason` when a routine change ran without
the safety net, or `revert_may_fire_at` when the change was kept but its revert couldn't be
confirmed removed. Check it rather than relying on the HTTP status alone. Where a route
records something in the manager once the change stands, or undoes it when the change is
put back, and that step fails, the response still carries the `guard` block, and also
`follow_up_failed: true` or `undo_failed: true` as top-level fields of the response, next to
`guard` (not inside it).

Restores (`POST /api/backups/:id/restore`, and Config History rollback) return a `status`
of `applied`, `reverting`, `nothing_applied` or `partial`, with a `message`. The last two
come with HTTP 422, plus `failedLine` and `error` saying where RouterOS stopped. See
[Backups → Restoring](backups.md#restoring).

## Previewing a change

Send an edit request with the header `X-Preview-Changes: 1` to see what it would do without
applying it. This is what the [Review changes](change-guard.md#reviewing-a-change-before-applying-it)
button uses. The request is validated and run against the live device as usual, but no
RouterOS write is sent and nothing is saved. The reply is:

```json
{
  "preview": {
    "steps": [
      {
        "action": "set",
        "path": "/ip/dns",
        "host": "192.168.0.51",
        "params": { "servers": "1.1.1.1,9.9.9.9" },
        "target": { "servers": "172.24.1.15,172.24.1.16", "allow-remote-requests": "false" },
        "changes": [{ "field": "servers", "from": "172.24.1.15,172.24.1.16", "to": "1.1.1.1,9.9.9.9" }],
        "unchanged": [],
        "cli": "/ip dns set servers=1.1.1.1,9.9.9.9"
      }
    ],
    "verdict": null
  }
}
```

`verdict` carries Change Guard's lockout prediction for the changes it analyses, including a
`critical` one, which a preview reports rather than refusing. Secrets come back as
`(hidden)`. An invalid request returns its usual error. Requests that can't be previewed,
because they act rather than configure (reboot, flush, tools) or don't go through the
RouterOS API, return 400 with `code: "preview_unsupported"`.

```bash
curl -sk -X PUT 'https://manager.example.com/api/network-services/dns?deviceId=8' \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'X-Preview-Changes: 1' \
  -d '{"servers":["1.1.1.1","9.9.9.9"]}'
```

## Remote sites

A router behind NAT can dial a managed router with a public address, the hub, over WireGuard;
the hub then becomes the jump host the manager reaches it through, so nothing new listens on
the internet. The site's key pair is made by the client (the UI makes it in the browser): only
its public key is sent, and the manager never stores or sends its private key. The devices
in the subnets a site brings are reached through the same hub. Writes to the hub run under
[Change Guard](change-guard.md) and can be previewed with `X-Preview-Changes: 1`.

All of these are for fleet admins, and answer anyone else with 403 (`remote_sites_admin_only`) unless
the `remote_site_shared` setting is on. Then the account's role and sites decide, as below.

| Endpoint | Purpose |
|---|---|
| `GET /api/remote-sites` | The sites whose hub you can see: `id`, `name`, `hub_device_id`, `hub_name`, `wg_interface`, `tunnel_address` and `hub_tunnel_address` (with prefix), `hub_endpoint`, `public_key`, `site_id`, `jump_host_id`, `subnets` (the networks behind its router), `devices_behind` (how many devices are reached at an address in them), `device_id`, `device_name`, `has_device`, `first_connected_at`, `expired_at`, `expiry_refused`, `expiry_failing`, `expiry_failing_reason` and `state`. `has_device` says whether the site router was added as a device; `device_id` and `device_name` are null when you can't see the site router's site, even when `has_device` is true. `first_connected_at` is when the hub was first seen to have the site's handshake (null until then). `expired_at` is when the site expired: it didn't connect within `remote_site_enroll_minutes` (an app setting, default 30; 0 never expires one), so its peer was taken off the hub. `expiry_refused` is `peer_changed` or `management_tunnel` when the expiry left the peer alone (it changed on the hub, or is on the tunnel the manager reaches the hub through), else null; such a site is looked at again an hour later (its peer back as added is taken off, one gone expires it, one still changed or on that tunnel is left for another hour), or straight away for a `peer_changed` one once a status read finds its peer as it was added. `expiry_failing` is false while `expiry_refused` is set; else it is true, with a sentence in `expiry_failing_reason` (else null), once the site is past its time but its peer couldn't be taken off the hub in 3 tries or more: the hub couldn't be reached, or Change Guard refused, put the hub back or couldn't confirm the removal. It is tried again 2, 4, 8… minutes after each failed try, an hour at most and never before Change Guard's auto-revert of the last try could fire, and the third is recorded as a warning event on the hub, once. A site is marked expired only once Change Guard confirms the removal and its auto-revert can't fire any more, or once the peer is gone anyway. Sites made before `first_connected_at` existed whose router was added count as connected after the upgrade; the others are looked at as any site, and a site the hub has ever had a handshake from counts as connected. While a site's time isn't up, its hub's peers are looked at at most every 5 minutes (sharing what `GET /api/remote-sites/status` keeps), so its first connection is recorded with nobody watching. `state` is `expired` for an expired site and null otherwise (the other states come from the status endpoints). Honours site scoping (hub, site or device in the site) |
| `GET /api/remote-sites/hubs` | Online routers with a WireGuard interface (devices of other types aren't read, unless one is already a site's hub): each interface's `name`, `listen_port`, `public_key` and `addresses`, plus `networks` (the hub's own IPv4 addresses, which a site's subnets can't overlap), `ssh_forwarding`, `forwarding_on`, `jump_host` and a `problem` when it can't be a hub. Read from the routers a few at a time and kept for a minute; `?refresh=1` reads again, and `refreshing: true` means a read is still running |
| `POST /api/remote-sites` | Add a site's peer on the hub. Body: `hub_device_id`, `wg_interface`, `name`, `public_key`, optional `site_id` (where its router will be added), `endpoint` (the host name or address sites dial, default the hub's address) `hub_address` (when the interface has several IPv4 addresses) and `subnets` (private IPv4 networks behind the site's router, such as `["192.168.62.0/24"]`, up to 16: allowed on the peer too, each with a route on the hub; 409 when one overlaps the hub's networks, the tunnel's or another site's). The site gets the next free address in the interface's subnet; the peer gets that address `/32` and the subnets as its allowed addresses, the comment `mtm-remote-site:<id>`, and no endpoint. An address another site on the interface holds stays taken even when its peer was removed from the hub by hand, until that site is removed. Returns `remote_site`, `script` (`tunnelAddress`, `hubPublicKey`, `hubEndpoint`, `hubPort`, `hubTunnelAddress`), `warnings` and `guard`. If Change Guard puts the hub back, the site isn't kept (`remote_site` and `script` are null); `undo_failed: true`, a top-level field beside `guard`, means the manager couldn't forget it then |
| `POST /api/remote-sites/hubs/:deviceId/forwarding` | Let the hub forward the manager's connections (`/ip ssh forwarding-enabled=local`, or `both` where remote forwarding is on) and make sure it has a jump host the hub's own site's devices may use (fleet-wide or that site's): one that names it as its router, else one at its address, else one made from the hub's own login (fleet or site admins only). One found at its address with no router named is set to name the hub when you may set its managed router under Jump Hosts (an admin of its site, or a fleet admin for a fleet-wide one, and operator or more on the hub); otherwise it is left so and `warnings` says whom to ask. The jump host is made, or named the hub's, only once the change stands. Returns `forwarding`, `changed`, `jump_host` (`id`, `name`, `created`, true only when this request made it) and `warnings`, never a login. A made jump host pins the SSH host key pinned for the hub, even while the hub shows a different one; when the hub has none pinned, it trusts the first key it is shown and `warnings` says so. `follow_up_failed: true` means forwarding is on but the jump host step failed: check `jump_host` and ask again |
| `GET /api/remote-sites/status` | The status of every site `GET /api/remote-sites` lists, for a list that shows them all; `?hub=<id>` narrows to one hub's sites. Each hub's peers are read once for all its sites, a few hubs at a time, and kept for 30 seconds (a write to the hub drops them). Returns one entry per site: `id`, `hub_device_id`, `status` (as `GET /api/remote-sites/:id/status` gives it; null when the hub hasn't been read yet or couldn't be), `fetched_at`, `refreshing` (a read is still running) and `error` (why the hub couldn't be read). An expired site's `status` is `expired`, with `fetched_at` null: its hub isn't read for it. Like the single status, the first handshake seen is recorded as the site's first connection |
| `GET /api/remote-sites/:id/status` | The hub's peer for the site, read now: `state` is `waiting` (no handshake in the last 3 minutes), `connected`, `changed` (the hub has a peer with the site's key, but its interface, allowed address or comment changed: fix or remove it on the hub first), `missing` (the peer is gone) or `expired` (it didn't connect in time and the manager took its peer off the hub; the hub isn't read, and `reason` says how long it waited), with a `reason`, `last_handshake_sec`, `rx_bytes`, `tx_bytes`, `endpoint` (where the site called from), `has_device`, `device_id` (null, as in the list, when you can't see the site router's site), `ready_to_add`, `suggested_subnets` (for a peer `changed` only in the networks it allows: the subnets to send to set it right; else null), and `expiry_failing` and `expiry_failing_reason` as in the list. The first time a handshake is seen, the site's `first_connected_at` is set and an event recorded on the hub (`Remote site <name> connected to <hub> from <endpoint>.`), once; a site that connected never expires |
| `POST /api/remote-sites/:id/add` | Once connected, add the site router as a device at its tunnel address, through the hub's jump host: one the device's site may use, as in Add Device. Body: the login fields `POST /api/devices` takes (not its site or `force_add`). Returns the device, as that does, with `remote_site` and `warnings`. A jump host at the hub's address with no router named is set to name the hub, by the same rule as turning on forwarding. While one add of a site runs, another gets **409** `code: "already_adding"`; once it is added, **409** `code: "already_added"`; an expired site gets **409** `code: "expired"`, `state: "expired"`, without the hub being read. If the site is removed while its router is being added, the device made is taken back and the answer is **404**. When the router's login check through the hub takes more than about 45 seconds (a site firewall dropping the hub, say), the answer is **504** `code: "site_unreachable"`, saying to check the site's firewall; a device that check still makes afterwards is taken back, and until the check ends (or 5 minutes pass) another add gets **409** `code: "already_adding"`, saying the site is still being checked from the last try. An `api_port`, given or from the credential preset, other than 8728 or 8729 is refused with **400**: the site's firewall rule opens only those to the API |
| `PUT /api/remote-sites/:id/subnets` | Set the networks behind the site's router. Body: `subnets`, all of them; an empty list for none. Under Change Guard, sets the allowed addresses of the site's peer on the hub and the routes to them (comment `mtm-remote-site:<id>`), and takes off the routes no longer wanted. Refused with 409 as for `POST /api/remote-sites`, for an expired site (`expired`), and with `peer_changed` when the peer was changed in any other way, or allows a network that isn't in the list. Returns `remote_site`, `changed` (false when the hub already had them, or Change Guard put it back), `warnings` (devices that won't be reached any more) and `guard`. The site router's own rules aren't touched |
| `GET /api/remote-sites/:id/netflow` | Whether the commands for the site's router also send NetFlow through the tunnel (`enabled`), and the `collector` (`address`, `port`) they send to; null when no collector address is set. `PUT` with `enabled` changes it. Nothing is written to the hub or the site's router |
| `PUT /api/remote-sites/:id` | Rename the site. Body: `name`, 1 to 100 characters. Returns `remote_site`. Nothing is written to the hub or the site's router |
| `DELETE /api/remote-sites/:id` | Take the site's peer off the hub, then, once that stands, remove its device and record. The peer is matched again just before it is removed; one whose interface, allowed address or comment changed is left alone (**409**, `code: "peer_changed"`); one already gone is just forgotten (`peer: "missing"`), as is an expired site, without the hub being read (`peer: "expired"`). If Change Guard puts the hub back, the site and its device stay (`peer: "kept"`). `follow_up_failed: true`, a top-level field beside `guard`, means the peer is gone but the site couldn't be removed: remove it again |

Refusals: **400** for bad input or an IPv6-only interface (IPv6 tunnel addresses aren't
supported yet), **409** when the subnet is full, the key is already in use, the interface is a
[site-to-site tunnel](network-services.md#site-to-site-wireguard) or the one the manager reaches the hub through
(`management_tunnel: true`), the hub is itself reached through a jump host, or the site hasn't
connected (`code: "not_connected"`), its peer changed (`code: "peer_changed"`) or the hub isn't a jump
host for the device's site yet (`code: "hub_not_jump_host"`) when adding; **404** `Remote site not found`
alike for a site that doesn't exist and one whose hub you can't see; **502** when the hub can't be
read. Viewers and `read` tokens can only read.

A site's router, and a hub with sites, can't be deleted with `DELETE /api/devices/:id`
(**409**, `code: "remote_site_device"` or `"remote_site_hub"`): remove the site instead, so its
peer comes off the hub.

## Webhooks

For push rather than poll, see [Alerting → outbound webhooks](alerting.md#outbound-webhooks).
Deliveries are HMAC-SHA256 signed and respect alert rules, cooldowns and maintenance
windows.
