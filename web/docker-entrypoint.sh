#!/bin/sh
set -eu

MAP_ASSETS_URL="${MAP_ASSETS_URL:-/map-assets}"
ESCAPED_URL=$(printf '%s' "$MAP_ASSETS_URL" | sed 's/\\/\\\\/g; s/"/\\"/g')

cat <<EOF > /usr/share/nginx/html/config.json
{
  "mapAssetsUrl": "${ESCAPED_URL}"
}
EOF

exec "$@"
