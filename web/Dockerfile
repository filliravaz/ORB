FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
ARG ORB_VERSION=dev
ENV VITE_ORB_VERSION=$ORB_VERSION
COPY . .
RUN npm run build

FROM caddy:2-alpine AS caddy-bin
COPY Caddyfile /etc/caddy/Caddyfile
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

# Final image contains zero OS packages (no shell, apk, curl, busybox, zlib, etc.).
FROM scratch
COPY --from=caddy-bin /usr/bin/caddy /usr/bin/caddy
COPY --from=caddy-bin /etc/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/dist /srv

EXPOSE 80
ENTRYPOINT ["/usr/bin/caddy"]
CMD ["run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
