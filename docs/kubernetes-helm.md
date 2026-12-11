# Kubernetes (Helm)

The Helm chart deploys the frontend, API backend, and optionally PostgreSQL, Redis,
and InfluxDB. It supports bundled services for a self-contained installation, or
existing services managed separately.

## How traffic reaches the application

The chart uses Gateway API `HTTPRoute` by default. It requires the Gateway API CRDs
and a Gateway controller; it does not install either. Configure the route to attach
to a Gateway in the release namespace and set its public/internal hostname.

The `nginx` container is the application's frontend, not a Kubernetes ingress
controller. It serves the compiled web interface, including SPA fallback and
static-asset caching. By default, the HTTPRoute sends `/api`, `/socket.io`, and the
MCP OAuth discovery path directly to the backend Service; other paths go to nginx.
This avoids an extra proxy hop for API traffic.

Set `httpRoute.routeThroughNginx: true` to send the configured route matches through
nginx instead. This retains the upstream nginx proxy behavior for deployments that
need it. The Gateway handles external routing and TLS; nginx runs in proxy TLS mode
and receives HTTP from the Gateway. The backend and frontend use separate Pods, so
the data-services NetworkPolicy grants database access only to the backend.

`HTTPRoute` is also the appropriate Gateway API resource for these WebSocket
requests; there is no separate WebSocket route type. For long-running HTTP
requests, set `httpRoute.timeouts` to configure the generated route rules. The
`request` and `backendRequest` timeout fields are standard in Gateway API v1.2 and
later, but support still depends on the installed Gateway controller. See the
Gateway API [HTTPRoute reference](https://gateway-api.sigs.k8s.io/reference/api-types/httproute/)
and [HTTP timeout guide](https://gateway-api.sigs.k8s.io/guides/user-guides/http-timeouts/).

## Install

Create a namespace and, with the bundled services enabled, three Secrets before
installing. The chart never puts passwords or tokens into Helm values or creates
Secrets. With the default release name `mikrotik-manager`, it expects:

| Secret | Key(s) | Used by |
|---|---|---|
| `mikrotik-manager-postgres` | `password` | PostgreSQL and backend |
| `mikrotik-manager-redis` | `password` | Redis and backend |
| `mikrotik-manager-influxdb` | `token`, `admin-password` | InfluxDB and backend |

Use your cluster's secret-management system or create the Secrets from protected
files kept outside source control. For example:

```sh
kubectl create namespace mikrotik-manager
kubectl --namespace mikrotik-manager create secret generic mikrotik-manager-postgres \
  --from-file=password=/secure/path/postgres-password
kubectl --namespace mikrotik-manager create secret generic mikrotik-manager-redis \
  --from-file=password=/secure/path/redis-password
kubectl --namespace mikrotik-manager create secret generic mikrotik-manager-influxdb \
  --from-file=token=/secure/path/influxdb-token \
  --from-file=admin-password=/secure/path/influxdb-admin-password
```

Each Secret name and key can be configured independently under its component's
`auth` values. The backend reads the same configured credentials as the
corresponding service. To use different names or keys:

```yaml
postgres:
  auth:
    existingSecret: app-postgres-credentials
    passwordKey: password
redis:
  auth:
    existingSecret: app-redis-credentials
    passwordKey: password
influxdb:
  auth:
    existingSecret: app-influxdb-credentials
    tokenKey: token
    adminPasswordKey: admin-password
```

To share one Secret instead, set the components' `auth.existingSecret` values to
the same name.

Set chart values in a private values file, for example:

```yaml
app:
  corsOrigin: https://mtm.example.com

httpRoute:
  parentRefs:
    - name: shared-gateway
  hostnames:
    - mtm.example.com
```

Published chart packages use the product version for both the chart and app
versions. By default, the backend and frontend image tags follow that version.
Install the latest published chart from GHCR:

```sh
helm upgrade --install mikrotik-manager \
  oci://ghcr.io/2gt-media-group-llc/charts/mikrotik-manager \
  --namespace mikrotik-manager \
  --values /secure/path/mikrotik-manager-values.yaml
```

To pin a release, add `--version <product-version>` to the command.
The chart's default route attaches to a Gateway named `gateway` in the release
namespace and uses `mtm.example.com`; override these for your cluster. TLS
certificates and HTTP-to-HTTPS redirects belong in the Gateway/listener
configuration.

## Use an enterprise image registry

The app images default to GHCR; bundled service and utility images default to
`docker.io`. `global.image.registry` overrides that fallback, while a component's
`image.registry` takes precedence over the global value. Repository paths, tags,
and digests are retained. `global.image.pullPolicy` and
`global.image.pullSecrets` provide defaults for each component; component image
settings override them. For example:

```yaml
global:
  image:
    registry: registry.example.internal
    pullPolicy: IfNotPresent
    pullSecrets:
      - name: enterprise-registry

backend:
  image:
    registry: ""

nginx:
  image:
    registry: ""
```

Component overrides are available at `backend.image.registry`,
`backend.waitForServices.image.registry`, `nginx.image.registry`,
`postgres.image.registry`, `redis.image.registry`, and `influxdb.image.registry`.
If neither a component nor global registry is set, Helm renders `docker.io` in the
image reference. This is not a Kubernetes cluster-wide default-registry setting:
cluster operators can configure runtime registry mirrors (for example, RKE2 can
mirror `docker.io` pulls to an internal endpoint) without changing the image
reference. To have Helm render a different registry directly, set
`global.image.registry`; the backend and nginx images have component-level GHCR
defaults, so set those two registries to `""` in a Helm override (or comment them
out in chart defaults) to inherit the global registry. Bundled data-service and
wait-container images already inherit the global value.
Each component's `image.pullPolicy` can also override the global setting.
`image.pullSecrets` is Pod-level; for the backend it applies to both the backend
container and its dependency-wait init container. Set a registry value to a path
prefix as well if your proxy requires one.

## Use external data services

Set a component's `enabled` value to `false` and supply its external hostname and
port. The required credentials are still read from Kubernetes Secrets:

```yaml
postgres:
  enabled: false
  external:
    host: postgres.example.internal
    port: 5432
    sslMode: verify-full
  auth:
    username: mikrotik
    database: mikrotik_manager

redis:
  enabled: false
  external:
    host: redis.example.internal
    port: 6379
    tls: true
  auth:
    enabled: true

influxdb:
  enabled: false
  external:
    host: influxdb.example.internal
    port: 8086
    scheme: https
```

If using a Redis endpoint without authentication, set
`redis.auth.enabled: false`.

The bundled PostgreSQL, Redis, and InfluxDB Deployments are single-instance
installations with persistent storage; they are not substitutes for a managed
database service's HA and backup features. Configure backend claim sizes and
storage classes under `backend.persistence.*`, and data-service claims under
`postgres.persistence.*`, `redis.persistence.*`, and `influxdb.persistence.*`.
Claims are retained when the release is uninstalled to reduce accidental data
loss. Back up application data and databases independently.

## Network and storage notes

- `networkPolicy.enabled` defaults to `true`. It restricts ingress to bundled
  PostgreSQL, Redis, and InfluxDB Pods to the backend Pods. Enforcement depends on
  a CNI plugin that implements Kubernetes NetworkPolicy.
- `backend.persistence.appData` stores application-generated secrets and must
  survive Pod replacement. `backend.persistence.backups` and
  `backend.persistence.certs` mount the backend's corresponding data directories.
  Set `existingClaim` to use a pre-created PVC.
- The backend needs the `NET_RAW` capability for its device discovery behavior.
- If `httpRoute.routeThroughNginx` is enabled, configure `nginx.trustedProxies` with
  the Gateway/controller source addresses so forwarded client addresses and schemes
  are trusted correctly.
- NetFlow uses unauthenticated UDP. Its Service is disabled by default; if enabled,
  restrict the reachable sources using the network or load balancer, including
  `netflow.service.loadBalancerSourceRanges` for LoadBalancer Services.
- The chart does not create an Ingress resource or install an ingress controller.
  Configure access policy and source restrictions in your Gateway/controller.
