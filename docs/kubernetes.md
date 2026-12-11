# Kubernetes

Install with Helm or use the manifests in
[`k8s/`](https://github.com/2GT-Media-Group-LLC/mikrotik-manager/tree/dev/k8s).
Both use your PostgreSQL, Redis and InfluxDB instances and an existing backend
credentials Secret.

The Gateway handles TLS and routing. The frontend is just static files; there is
no nginx edge container as in Compose.

## Before you start

- **Gateway API v1.2 or later**, with an implementation that supports
  `HTTPRouteRequestTimeout` (Envoy Gateway does). The route sets per-path
  timeouts; older CRDs drop the field and the Gateway's default applies.
- An existing `Gateway` with an HTTPS listener. The example points at `eg` in
  the `default` namespace and an `https` listener; change those in
  `k8s/httproute.yaml`.
- TLS managed by the Gateway (cert-manager or your own). Do not mount the app
  certificate volume; the Settings → Certificate card is for Compose. Until the
  external-TLS mode lands, leave that card alone. Device certificates are
  unaffected.

## Backend credentials

Create the namespace and the backend credentials Secret:

```sh
kubectl create namespace mikrotik-manager
kubectl -n mikrotik-manager create secret generic mikrotik-manager-backend \
  --from-literal=DB_PASSWORD='...' \
  --from-literal=INFLUXDB_TOKEN='...'
```

`DB_PASSWORD` is combined with `DATABASE_URL`; `INFLUXDB_TOKEN` is required.
Add `REDIS_PASSWORD`, `JWT_SECRET` or `ENCRYPTION_KEY` to the same Secret if you
want to pin them. Otherwise the JWT and encryption keys are generated into
`/app/data` on first start.

## Install with Helm

The chart in `charts/mikrotik-manager` uses the
[bjw-s common library](https://bjw-s-labs.github.io/helm-charts/docs/app-template/)
and requires Kubernetes 1.31 or later. Create a `values.local.yaml` with your
store endpoints, public origin and Gateway settings:

```yaml
backendSecretName: mikrotik-manager-backend

configMaps:
  backend:
    data:
      CORS_ORIGIN: https://mtm.example.com
      DATABASE_URL: postgresql://mikrotik@postgres:5432/mikrotik_manager
      REDIS_URL: redis://redis:6379
      INFLUXDB_URL: http://influxdb:8086

route:
  main:
    enabled: true
    parentRefs:
      - name: eg
        namespace: default
        sectionName: https
    hostnames:
      - mtm.example.com
```

Without `route.main.enabled`, the release exposes only internal Services.
Each published chart version defaults to the frontend and backend images
with the same application version. Set `VERSION` to a published version
without the leading `v`:

```sh
helm upgrade --install mtm oci://ghcr.io/2gt-media-group-llc/charts/mikrotik-manager \
  --version "$VERSION" --namespace mikrotik-manager -f values.local.yaml
```

To install from a source checkout, fetch the pinned OCI dependency and use
the local chart directory:

```sh
helm dependency build charts/mikrotik-manager --skip-refresh --repository-config /dev/null
helm upgrade --install mtm charts/mikrotik-manager \
  --namespace mikrotik-manager -f values.local.yaml
```

The source checkout defaults both images to `latest`. Set
`controllers.backend.containers.backend.image.tag` and
`controllers.frontend.containers.frontend.image.tag` to pin image versions
when installing from source.

Settings such as `BACKEND_TRUSTED_PROXIES` go under
`configMaps.backend.data`. Quote numeric and Boolean strings in that map.
The backend rolls out when the ConfigMap changes. Restart the backend
Deployment after changing the external Secret.

Set `persistence.data.storageClass` and `persistence.backups.storageClass` to
select storage classes, or set `existingClaim` under each to mount existing
claims. Helm retains chart-created PVCs on uninstall. Set
`service.netflow.enabled: true` for an internal UDP Service. For collectors
outside the cluster, choose a Service type that exposes UDP on your cluster.

To move an existing Kustomize installation to Helm, use a distinct release name
such as `mtm` in the same namespace. Set `persistence.data.existingClaim` to
`mikrotik-manager-data` and `persistence.backups.existingClaim` to
`mikrotik-manager-backups`. Reuse the credentials Secret and carry over your
ConfigMap settings. During the cutover, stop the old backend and wait for its
pod to exit before the Helm release mounts the claims. Remove the old HTTPRoute
before enabling the Helm route for the same hostname.

## Install with Kustomize

Edit `k8s/backend-configmap.yaml` for your database, Redis and InfluxDB
addresses and `CORS_ORIGIN`. Then set the image tags in
`k8s/kustomization.yaml` to the release you want:

```yaml
images:
  - name: ghcr.io/2gt-media-group-llc/mikrotik-manager-frontend
    newTag: "1.1.0"
  - name: ghcr.io/2gt-media-group-llc/mikrotik-manager-backend
    newTag: "1.1.0"
```

Finally set the Gateway parent and hostname in `k8s/httproute.yaml`, then apply:

```sh
kubectl apply -k k8s
```

## Routing

| Path | Goes to | Timeout |
|---|---|---|
| `/` | frontend:8080 | 30s |
| `/api` (including `/api/mcp`) | backend:3001 | 300s |
| `/api/backups` | backend:3001 | 660s |
| `/api/platform-backup` | backend:3001 | 3600s |
| `/.well-known/oauth-protected-resource/api/mcp` | backend:3001 | 300s |
| `/socket.io` | backend:3001 | none |

The timeouts are explicit because Envoy's default is 15 seconds; Change Guard,
device backups and platform restores need longer. Envoy Gateway does not buffer
request bodies unless asked, so the restore streams.

Socket.IO is long-lived. Its pings keep the connection active, so the route
leaves it unbounded. Keep the backend at one replica; if you scale it, give the
Gateway session affinity for `/socket.io`.

## Trusted proxies

With a single Gateway, the backend's default one-hop trust is correct: it uses
the address and scheme the Gateway forwards.

Set `BACKEND_TRUSTED_PROXIES` in `k8s/backend-configmap.yaml` only when another
proxy sits in front of the Gateway, or to restrict which pods may supply those
headers:

```yaml
BACKEND_TRUSTED_PROXIES: 10.244.0.0/16   # your Gateway/proxy pod range
```

The backend walks the forwarded chain and stops at the first untrusted address.
A malformed value stops it at startup.

## Backend and storage

- One backend replica with `Recreate`: it owns the schedule, migrations and
  background jobs. Extra poll workers are a separate Deployment with
  `POLLER_ROLE=worker` (see [Polling and scaling](scaling.md)).
- `/app/data` and `/app/backups` are PVCs (1 GiB and 10 GiB by default). Size
  them for your fleet and set a storage class if needed.
- The backend runs read-only with only `NET_RAW`, for server-side ARP discovery.
- NetFlow is UDP 2055 straight to the backend. Expose it with a UDP Service or a
  host port if you collect flows.

## Network

Allow the Gateway pods to reach the frontend and backend Services, and the
backend's API port only. The frontend and backend do not need to reach each
other. The backend needs its data stores, devices, and any OIDC provider.

Because the backend needs `NET_RAW`, it cannot run under the `baseline` or
`restricted` Pod Security Standard. Restrict access with NetworkPolicy and RBAC
instead.

## Verify

1. `kubectl get pods -n mikrotik-manager` shows both frontend replicas and the
   backend Ready.
2. `https://<hostname>/` loads, a deep link such as `/devices/1` works, and
   hashed assets carry `immutable`.
3. `/api/health` works through the Gateway; the frontend Service alone returns
   404 for `/api/health`.
4. Sign in, open a device, and watch live updates reconnect after a Gateway pod
   restart.
5. Download a platform backup and upload a restore.
6. Send a forged `X-Forwarded-For` from a pod outside the Gateway range and
   confirm the audit log shows the real address.

## Upgrading

For a published Helm chart, set `VERSION` to the new version and rerun
the install command. If you set explicit image tags in your values file,
update those too. For Kustomize, update both tags in
`k8s/kustomization.yaml` and rerun `kubectl apply -k k8s`.
Migrations run on backend start. The backend uses
`Recreate`, so expect a short API outage during the rollout; the frontend keeps
serving its static files.
