#!/bin/sh
# The app must stay reachable when the backend is recreated with a new address.
# Runs the real nginx with this repository's config on a Docker network of its
# own, and moves the "backend" name from one stub to another. $1: the image that
# run-acme-tests.sh built.
set -eu
IMAGE=$1
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
NET="mtm-backend-test-$$"
cleanup() {
    docker rm -f "$NET-web" "$NET-one" "$NET-two" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "$NET" >/dev/null
stub() {
    docker run -d --name "$NET-$1" --network "$NET" --network-alias backend --memory 64m \
        --entrypoint sh "$IMAGE" -c \
        "printf 'server { listen 3001; return 200 $1; }' > /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'" >/dev/null
}
answer() { docker exec "$NET-web" wget -q -T 3 -O - http://127.0.0.1/api/health 2>/dev/null || true; }
expect() {
    until=$(($(date +%s) + 30))
    while [ "$(date +%s)" -lt "$until" ]; do
        [ "$(answer)" = "$1" ] && return
        sleep 1
    done
    echo "nginx didn't reach the backend ($2)." >&2
    docker logs --tail 5 "$NET-web" >&2 || true
    exit 1
}

stub one
docker run -d --name "$NET-web" --network "$NET" --memory 256m -e TLS_MODE=http \
    -v "$ROOT/nginx/entrypoint.sh:/entrypoint.sh:ro" \
    -v "$ROOT/nginx/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$ROOT/nginx/mtm-app.conf:/etc/nginx/mtm-app.conf:ro" \
    -v "$ROOT/frontend/static-app.conf:/etc/nginx/static-app.conf:ro" \
    -v "$ROOT/nginx/mtm-https.conf:/etc/nginx/mtm-https.conf:ro" \
    --entrypoint sh "$IMAGE" /entrypoint.sh >/dev/null
expect one "at start"
# Start the second first, so it can't be given the first one's address.
stub two
docker rm -f "$NET-one" >/dev/null
expect two "after it moved to a new address"
echo "The backend is still reached after it moved to a new address."
