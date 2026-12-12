#!/usr/bin/env bash
set -euo pipefail

destination=${1:?Usage: bash scripts/package-helm-chart.sh OUTPUT_DIRECTORY}
chart=charts/mikrotik-manager
version=$(node -p 'require("./backend/package.json").version')
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+(\.[0-9]+)?)?$ ]]; then
  printf 'Invalid application version in backend/package.json: %s\n' "$version" >&2
  exit 1
fi

helm dependency build "$chart" --skip-refresh --repository-config /dev/null
helm package "$chart" --version "$version" --app-version "$version" --destination "$destination"
