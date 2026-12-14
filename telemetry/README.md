# MikroTik Manager telemetry endpoint

Where installs that turn on anonymous usage statistics send their daily
check-in. A Cloudflare Worker with a D1 database, at
`https://mtm-telemetry.2guystek.tv`. Not part of the app: nothing here goes into
the Docker images, and the data lives in D1, not in this repository.

| Path | Who | What |
|---|---|---|
| `POST /v1/report` | installs | One check-in: `{schema, install_id, version, devices, sites, clients}` |
| `GET /summary` | Cloudflare Access only | Active, stale and gone installs, versions, fleet sizes, weekly check-ins |
| `GET /summary.json` | Cloudflare Access only | The same, as JSON |
| `GET`/`POST /summary/remove` | Cloudflare Access only | Remove installs by hand (confirm page, then delete) |

`/summary?active=30&gone=90` moves the active/stale/gone lines (days since the
last check-in). Nothing is deleted on its own: "gone" installs still count in
the total.

To drop test installs that will never check in again, tick them under Latest
check-ins and press **Remove selected…**. The next page lists them; removing
deletes the install and its daily rows, so it leaves the counts and the weekly
chart. An install that does check in again comes back as a new one. The
`summary*` Access rule covers `/summary/remove` too, and the Worker checks the
Access token itself and only takes the delete from its own page.

**What is stored:** a random install id (UUID v4, made by the install), first
and last check-in time, the version, and the device, site and client counts,
plus one row per install per day. **Not stored:** IP addresses (the Worker
never reads them, and Workers Logs is off in `wrangler.toml`), or anything else
in the request.

## Tests

No install needed (Node 22.13 or later):

```sh
npm test
```

D1 is SQLite, so the tests run the Worker against Node's built-in SQLite.

## Run it locally

```sh
npx --yes wrangler@4.165.0 d1 migrations apply mtm-telemetry --local
npm run dev        # http://localhost:8787
```

## First deploy (once)

1. `npx --yes wrangler@4.165.0 login`: authorizes wrangler with the Cloudflare
   account that holds 2guystek.tv.
2. `npx --yes wrangler@4.165.0 d1 create mtm-telemetry`: copy the printed
   `database_id` into `wrangler.toml`.
3. `npm run migrate`: creates the tables.
4. `npm run deploy`: publishes the Worker. The `custom_domain` route adds the
   DNS record and certificate for `mtm-telemetry.2guystek.tv`.
5. Zero Trust → Access → Applications → Add an application → Self-hosted.
   Domain `mtm-telemetry.2guystek.tv`, path `summary*`. Policy: Allow, Include →
   Emails → your address. Leave `/v1/report` uncovered.
6. Put the team domain (Zero Trust → Settings, e.g. `2guystek.cloudflareaccess.com`)
   and the application's audience tag (its Overview, "Application Audience (AUD)
   Tag") into `[vars]` in `wrangler.toml`, then `npm run deploy` again. Until
   both are set, `/summary` answers 404 even through Access.
7. Security → Security rules → Create rule → Rate limiting rules (not a custom
   rule, which would block every report): expression
   `(http.request.uri.path eq "/v1/report")` (the Free plan allows only the
   path), same characteristics IP, 5 requests per 10 seconds, action Block.

Check: `/summary` asks you to sign in. Everything else, the root included,
is an empty 404, and a refused report an empty 400, so the address says
nothing about what it is.

## Changes later

- Code: `npm test`, then `npm run deploy`.
- Schema: add `migrations/0002_….sql`, then `npm run migrate` before deploying.
- A new field in the report: bump `schema` in the app and accept both here.
