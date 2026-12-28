#!/bin/sh
set -eu

MAP_ASSETS_URL="${MAP_ASSETS_URL:-/map-assets}"
ESCAPED_URL=$(printf '%s' "$MAP_ASSETS_URL" | sed 's/\\/\\\\/g; s/"/\\"/g')

cat <<EOF > /usr/share/nginx/html/config.json
{
  "mapAssetsUrl": "${ESCAPED_URL}"
}
EOF

validate_port() {
  name="$1"
  val="$2"
  case "$val" in
    ''|*[!0-9]*)
      echo "Invalid ${name}: '${val}' (must be an integer between 1 and 65535)" >&2
      exit 1
      ;;
  esac
  if [ "$val" -lt 1 ] || [ "$val" -gt 65535 ]; then
    echo "Invalid ${name}: '${val}' (must be an integer between 1 and 65535)" >&2
    exit 1
  fi
}

ORB_HTTP_PORT="${ORB_HTTP_PORT:-8080}"
ORB_GRPC_PORT="${ORB_GRPC_PORT:-5001}"
validate_port ORB_HTTP_PORT "$ORB_HTTP_PORT"
validate_port ORB_GRPC_PORT "$ORB_GRPC_PORT"
sed -i \
  -e "s|http://orb-server:8080|http://orb-server:${ORB_HTTP_PORT}|g" \
  -e "s|grpc://orb-server:5001|grpc://orb-server:${ORB_GRPC_PORT}|g" \
  /etc/nginx/conf.d/default.conf

exec "$@"
