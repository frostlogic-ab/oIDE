# The web server in front of oIDE (docker-compose.yml): HTTP basic auth from OIDE_WEB_USER /
# OIDE_WEB_PASSWORD (off with OIDE_WEB_AUTH=false), and a reverse proxy to the oIDE container.
FROM nginx:1.27-alpine
# `openssl passwd` hashes the password for the htpasswd file at start.
RUN apk add --no-cache openssl
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY 40-oide-auth.sh /docker-entrypoint.d/40-oide-auth.sh
RUN chmod +x /docker-entrypoint.d/40-oide-auth.sh && rm -f /etc/nginx/conf.d/default.conf
