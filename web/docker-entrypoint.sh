#!/bin/sh
set -eu

MAP_ASSETS_URL="${MAP_ASSETS_URL:-/map-assets}"
ESCAPED_URL=$(printf '%s' "$MAP_ASSETS_URL" | sed 's/\\/\\\\/g; s/"/\\"/g')

cat <<EOF > /usr/share/nginx/html/config.json
{
  "mapAssetsUrl": "${ESCAPED_URL}"
}
EOF

ORB_HTTP_PORT="${ORB_HTTP_PORT:-8080}"
ORB_GRPC_PORT="${ORB_GRPC_PORT:-5001}"
sed -i \
  -e "s|http://orb-server:8080|http://orb-server:${ORB_HTTP_PORT}|g" \
  -e "s|grpc://orb-server:5001|grpc://orb-server:${ORB_GRPC_PORT}|g" \
  /etc/nginx/conf.d/default.conf

exec "$@"
