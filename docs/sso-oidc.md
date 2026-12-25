# Single sign-on (OIDC)

[← Documentation index](README.md)

Authenticate against any standards-compliant OpenID Connect provider — Microsoft Entra ID,
Okta, Google Workspace, Keycloak, Authentik and others.

Authorization Code flow with PKCE. The server validates the ID token (JWKS signature plus
`iss`, `aud`, `exp` and `nonce`) and then issues the platform's normal session, so SSO
users get the same experience as local ones.

**Configured in the UI by default**, with the client secret encrypted at rest: no environment
variables and no redeploy. Each setting can instead come from an `OIDC_*` environment
variable, so the setup can live in Git with the rest of your deployment. See
[Settings from the environment](#settings-from-the-environment).

## 1. Register the application with your provider

Create an OIDC/OAuth **web application** and note:

- **Issuer URL** — the base that serves `/.well-known/openid-configuration`
- **Client ID**
- **Client Secret** — optional; public clients with no secret work via PKCE. Changing the issuer
  asks for it again, so a saved secret is never sent to another provider

Set the redirect / callback URI to:

```
https://<your-host>/api/auth/oidc/callback
```

The exact value is shown in the settings panel, which is worth copying from rather than
typing.

## 2. Configure it in the app

As an admin, go to **Settings → SSO / OIDC**.

| Field | Purpose |
|---|---|
| **Issuer URL** | Your provider's base URL. **Test discovery** verifies it is reachable before you save. It has to be the issuer the provider names in its discovery document; a trailing slash either way doesn't matter, and the full `/.well-known/openid-configuration` URL works too. |
| **Client ID / Secret** | From step 1. The secret is write-only — leave it blank to keep the existing one. |
| **Scopes** | Default `openid profile email`. Add a groups scope if your IdP needs one to emit group membership. |
| **Username claim** | Default `preferred_username` |
| **Email claim** | Default `email` |
| **Groups claim** | Default `groups` |
| **Group → role mapping** | Map IdP groups to admin / operator / viewer, e.g. `net-admins → admin`. Highest-privilege match wins. |
| **Default role** | For users matching no mapping. Defaults to **viewer**. |
| **Auto-provision** | Create a local user automatically on first sign-in. |
| **Link by verified email** | Attach an SSO identity to an existing local account when the IdP's `email_verified` matches. |
| **Allowed email domains** | Optional allowlist restricting who may sign in. |
| **Public base URL** | Pin the redirect URI when your external URL differs from what the backend sees. |
| **Button label** | Text on the login button, e.g. "Sign in with Okta". |

Enable it and save. A **Sign in with SSO** button appears on the login page.

## Settings from the environment

Any of the settings above can come from an environment variable on the backend instead of
the UI. Set only the ones you want; the rest stay in the UI. If you set the client secret this way, set
the issuer this way too: it can't be changed in the UI then, as that would send the secret to
another provider.

| Variable | Field in the UI | Format | Example |
|---|---|---|---|
| `OIDC_ENABLED` | **Enabled** | Boolean | `true` |
| `OIDC_ISSUER_URL` | **Issuer URL** | URL | `https://login.example.com/realms/main` |
| `OIDC_CLIENT_ID` | **Client ID** | Text | `mikrotik-manager` |
| `OIDC_CLIENT_SECRET` | **Client Secret** | Text | `<secret from your provider>` |
| `OIDC_CLIENT_SECRET_FILE` | **Client Secret** | Path to a file holding the secret | `/run/secrets/oidc_client_secret` |
| `OIDC_SCOPES` | **Scopes** | Scopes separated by spaces | `openid profile email groups` |
| `OIDC_USERNAME_CLAIM` | **Username claim** | Claim name | `preferred_username` |
| `OIDC_EMAIL_CLAIM` | **Email claim** | Claim name | `email` |
| `OIDC_GROUPS_CLAIM` | **Groups claim** | Claim name | `groups` |
| `OIDC_GROUP_ROLE_MAP` | **Group → role mapping** | `group=role` pairs separated by commas; roles are `admin`, `operator`, `viewer` | `net-admins=admin,noc=operator` |
| `OIDC_DEFAULT_ROLE` | **Default role** | `operator` or `viewer` | `viewer` |
| `OIDC_AUTO_PROVISION` | **Auto-provision** | Boolean | `true` |
| `OIDC_LINK_BY_VERIFIED_EMAIL` | **Link by verified email** | Boolean | `false` |
| `OIDC_ALLOWED_EMAIL_DOMAINS` | **Allowed email domains** | Domains separated by commas | `example.com,corp.example.com` |
| `OIDC_BUTTON_LABEL` | **Button label** | Text | `Sign in with Okta` |
| `OIDC_PUBLIC_BASE_URL` | **Public base URL** | URL | `https://manager.example.com` |

Booleans take `true`/`false`, `1`/`0`, `yes`/`no` or `on`/`off`, in any case.

**A set variable wins, every time.** The backend reads the variables each time it reads the
SSO settings, rather than copying them into the database once. So the values in your Compose
file or manifest stay the source of truth: change one and restart the backend. A variable that
is unset or empty leaves its field to the UI, where it stays editable. Remove a variable and
the field goes back to the value saved in the UI, or the default.

**The secret stays out of the database.** A secret from `OIDC_CLIENT_SECRET` or
`OIDC_CLIENT_SECRET_FILE` is kept in memory only. It is never written to the database, so it
isn't in [platform backups](platform-backup.md) either. For Docker and Kubernetes secrets, set
`OIDC_CLIENT_SECRET_FILE` to the path of the mounted file. The backend reads it as UTF-8 and
removes one final LF or CRLF; everything else, spaces included, is kept. It reads the file
again at each sign-in, so a rotated secret takes effect without a restart; if the file goes
missing later, the last secret it read keeps working and the backend logs a warning. Set one
of the two variables, not both.

**Invalid values stop the backend at start**, as `INITIAL_ADMIN_PASSWORD` does, with an error
naming the variable in the backend log, such as `Invalid OIDC_ISSUER_URL: ...`. That covers
an issuer or public base URL that isn't a URL, a boolean or role it doesn't know, a malformed
`OIDC_GROUP_ROLE_MAP`, a group map or domain list with no entries (only commas), both secret
variables set, an `OIDC_CLIENT_SECRET` of only spaces (`Invalid OIDC_CLIENT_SECRET: it is
blank`), or a secret file that is empty or can't be read. `OIDC_DEFAULT_ROLE=admin` is
refused, as in the UI: admin comes from a group mapping, not the fallback for everyone.

**Locked fields in the UI.** On **Settings → SSO / OIDC**, a field set by a variable is locked:
no fill, a dashed edge and muted text, with a note under it naming the variable in use, for example *Set by the server's
environment (OIDC_ISSUER_URL).*, or `OIDC_CLIENT_SECRET_FILE` for a secret read from a file. A
secret from the environment shows as **(configured)**. The other fields save as usual, and
**Test discovery** still works. A request that tries to change a locked field, through the API
say, is refused with `409` and a message such as `issuer_url is set by the OIDC_ISSUER_URL
environment variable and can't be changed here.`, and nothing is saved.

**SSO-only from the first start.** With `OIDC_ENABLED`, `OIDC_ISSUER_URL` and `OIDC_CLIENT_ID`
set, SSO is configured before anyone signs in, so `PASSWORD_LOGIN=false` (see
[SSO-only sign-in](#behaviour-and-safety)) makes a new install SSO-only from its first start.
Nobody signs in with the local admin then, so make sure your provider can create an admin:
`OIDC_AUTO_PROVISION=true` and a group mapped to `admin` in `OIDC_GROUP_ROLE_MAP`. The
break-glass is unchanged: `PASSWORD_LOGIN=true` and a restart. To turn SSO off while
`OIDC_ENABLED` is set, change the variable, not the checkbox.

### Docker Compose

`docker-compose.yml` doesn't pass the `OIDC_*` variables, since SSO is optional. Add them with an
override file, as for [`INITIAL_ADMIN_PASSWORD`](configuration.md#first-login). Put the values in
`.env`, between single quotes if they contain `$`:

```dotenv
OIDC_ENABLED=true
OIDC_ISSUER_URL=https://login.example.com/realms/main
OIDC_CLIENT_ID=mikrotik-manager
OIDC_GROUP_ROLE_MAP=net-admins=admin,noc=operator
```

and pass them to the backend in an override file such as `compose.oidc.yml`, with the secret
as a Compose secret:

```yaml
services:
  backend:
    environment:
      OIDC_ENABLED: ${OIDC_ENABLED:-}
      OIDC_ISSUER_URL: ${OIDC_ISSUER_URL:-}
      OIDC_CLIENT_ID: ${OIDC_CLIENT_ID:-}
      OIDC_GROUP_ROLE_MAP: ${OIDC_GROUP_ROLE_MAP:-}
      OIDC_CLIENT_SECRET_FILE: /run/secrets/oidc_client_secret
    secrets:
      - oidc_client_secret

secrets:
  oidc_client_secret:
    file: ./oidc_client_secret.txt
```

The backend runs as UID 100, so that user has to be able to read the file
(`sudo chown 100 oidc_client_secret.txt`, then `chmod 600 oidc_client_secret.txt`). Or skip the
file: put `OIDC_CLIENT_SECRET` in `.env` and pass it like the others.

Start with `docker compose -f docker-compose.yml -f compose.oidc.yml up -d` (use
`docker-compose.ghcr.yml` in place of `docker-compose.yml` for prebuilt images). Every later
`docker compose` command needs both files too; `COMPOSE_FILE=docker-compose.yml:compose.oidc.yml`
in `.env` does that for you.

### Kubernetes

Put the settings in a ConfigMap and load it with `envFrom`, and mount the secret as a file:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: mikrotik-manager-oidc
data:
  OIDC_ENABLED: "true"
  OIDC_ISSUER_URL: https://login.example.com/realms/main
  OIDC_CLIENT_ID: mikrotik-manager
  OIDC_GROUP_ROLE_MAP: net-admins=admin,noc=operator
  OIDC_CLIENT_SECRET_FILE: /run/secrets/oidc/client-secret
---
apiVersion: v1
kind: Secret
metadata:
  name: mikrotik-manager-oidc
stringData:
  client-secret: <secret from your provider>
```

In the backend's Deployment:

```yaml
    spec:
      containers:
        - name: backend
          envFrom:
            - configMapRef:
                name: mikrotik-manager-oidc
          volumeMounts:
            - name: oidc
              mountPath: /run/secrets/oidc
              readOnly: true
      volumes:
        - name: oidc
          secret:
            secretName: mikrotik-manager-oidc
```

An `env` entry with `valueFrom.secretKeyRef` setting `OIDC_CLIENT_SECRET` works too, in place of
the file.

## Behaviour and safety

**Provisioning and linking.** First sign-in creates a user when auto-provision is on, or
links to an existing local account when `email_verified` matches — no duplicate account.
SSO users have no local password and are labelled with an **SSO** badge under
Users.

**Roles are resolved server-side** at every sign-in. With a group mapping configured, the
identity provider decides: a user's role is the one their groups map to, or the default role
if none do, so removing someone from the admin group takes effect at their next sign-in.
The one exception is the last admin account, which is never demoted, so a provider
misconfiguration can't leave the install with no admin. With no group mapping configured,
roles are managed here under Users and SSO never changes them. (Before 0.24.50 a
user kept a mapped role after leaving the group.)

**Allowed email domains need a verified email.** A new user is admitted by domain only when
the provider says the address is verified (`email_verified: true`). An unverified address is
whatever the user typed in, so it can't vouch for a domain. Some providers, Microsoft Entra
ID among them, don't send `email_verified`; there, admit users with a group mapping instead
of a domain list. Users already linked to their SSO identity aren't affected.

**Sign-in is tied to your browser.** Starting a sign-in sets a short-lived cookie that only
the SSO endpoints receive, and the sign-in can only be finished in the browser holding it.
The provider's redirect brings back a one-time code, not a session; the app exchanges it for
the session straight away and removes it from the address bar. So a sign-in link can't be
used to log someone else in to your account, and no session token is left in browser
history. A sign-in started before an admin turns SSO off is refused when it comes back.

**When sign-in fails.** The login page shows a short reason. The backend log has the full
one, starting `[OIDC] sign-in failed:`, including the provider's own error where it gave one
(for example `invalid_client` for a wrong client secret).

**Break-glass.** Local username and password login stays available unless you turn it off
(below). The seeded local admin can always get in, even if the IdP is misconfigured,
expired, or unreachable. Do not delete that account.

**SSO-only sign-in.** Set `PASSWORD_LOGIN=false` in `.env` and restart to make SSO the only
way in. The login page then shows just the SSO button, and password sign-in, password
changes and two-factor setup are refused; **My Account** disappears from Settings. API tokens
keep working. It only takes effect while SSO is configured, so a typo can't lock everyone out.
If SSO breaks, set `PASSWORD_LOGIN=true`, restart, and sign in with the local admin: that is
the break-glass, and nothing inside the app can turn it off.

**Turning SSO off while signed in through it.** An admin signed in through SSO has no local
password, so the app refuses to turn SSO off, or to point it at a different provider, from
that session: it would lock them out at their next sign-in. Make that change from a local
admin account.

**When the provider moves to a new address.** SSO accounts are linked by the issuer the
provider names in each sign-in and the user's ID there (the subject). Moving the provider to
a new address changes its issuer, so its users can't sign in, and the login page says their
account is linked to the provider's old address. Point **Issuer URL** at the new address
and save; **Accounts on an Old Issuer** then appears below the form, listing the accounts
still on the old one. **Move to the current issuer** moves them, and each keeps its role and
sites. Only do this when it's the same provider and it kept its users' IDs: another provider's
IDs could belong to different people. An account whose user already has a second account on
the new issuer (one created at a sign-in before the move) is left where it is; delete the one
you don't want under Users, then move again. Before 1.2.0-beta.9 such a sign-in
failed with a general error, or created that second account.

**Behind a reverse proxy.** The redirect URI is derived from the host and scheme of the
request. Behind a proxy set up as in [Behind a reverse proxy](configuration.md#behind-a-reverse-proxy)
that is your external URL. If it still differs (a tunnel, a proxy that rewrites the host),
set **Public base URL** to pin it, or the provider will reject the callback.
