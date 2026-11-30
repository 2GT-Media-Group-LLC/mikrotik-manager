# Active Directory Client Identity

MikroTik Manager discovers clients from router DHCP leases, ARP tables, bridge
host tables, and wireless registration tables. In an Active Directory network,
operators often need to see **which domain user is currently signed into a
workstation** alongside its IP, MAC address, and hostname.

## How it works

Plain LDAP holds directory objects (users and computers), not live
`IP -> signed-in user` bindings. Instead, MikroTik Manager uses a **push
collector model** — the same architecture used by enterprise identity-aware
firewalls:

1. Create an **AD identity source** under **Settings → Fleet → Active Directory**
   assigned to a specific site. MikroTik Manager generates a per-source bearer
   token (`mtm_ad_...`) and stores only its SHA-256 hash.
2. Run the included PowerShell collector (`scripts/ad-identity-collector.ps1`)
   on your Domain Controller(s) via Windows Task Scheduler (every 1–2 minutes),
   or trigger a one-liner from a GPO logon/logoff script.
3. The collector reads Windows Security Event IDs (`4624` Logon, `4768` Kerberos
   TGT, `4634`/`4647` Logoff), ignores machine accounts (`*$`) and built-in
   service accounts, and pushes JSON batches over HTTPS to
   `POST /api/ad-identities/ingest`.
4. MikroTik Manager matches each active session to clients in the same site by
   IP address and displays the AD user and AD hostname across:
   - **Clients** table (dedicated sortable **AD User** column + search by AD
     username, display name, or AD hostname)
   - **Client Detail** page (header badge + AD User, AD Hostname, and AD Logon rows)
   - **Global Search** (`Ctrl+K` / `Cmd+K`)

## Security design

- **No Domain Admin or LDAP credentials stored in MikroTik Manager.**
- **No outbound connections** from MikroTik Manager to your Domain Controllers
  (works behind NAT, firewalls, and site-to-site VPNs).
- **Per-site isolation**: bindings are keyed by `(site_id, ip_address)`, so
  overlapping private subnets across different sites never cross-match.
- **Constant-time token verification**: collector tokens are SHA-256 hashed at
  rest and verified with `crypto.timingSafeEqual`. Tokens can be rotated at any
  time from Settings.

## Ingest API

```http
POST /api/ad-identities/ingest
Authorization: Bearer mtm_ad_...
Content-Type: application/json

{
  "events": [
    {
      "ip": "10.0.10.42",
      "username": "jdoe",
      "domain": "CORP",
      "display_name": "Jane Doe",
      "hostname": "WS-FINANCE-04",
      "action": "logon",
      "timestamp": "2026-01-15T09:12:00Z"
    }
  ]
}
```

Supported `action` values: `logon`, `kerberos`, `heartbeat`, `logoff`.
Up to 500 events are accepted per request.
