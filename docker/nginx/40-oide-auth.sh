#!/bin/sh
# Writes /etc/nginx/oide-auth.conf before nginx starts (the nginx image runs /docker-entrypoint.d/*.sh).
#   OIDE_WEB_AUTH      true (default) | false   HTTP basic auth on or off
#   OIDE_WEB_USER      user name (default: oide)
#   OIDE_WEB_PASSWORD  password; required while auth is on (the container refuses to start without one)
# The password is hashed (SHA-512 crypt) into a file only nginx reads; it is never logged.
set -eu

conf=/etc/nginx/oide-auth.conf
htpasswd=/etc/nginx/oide.htpasswd
auth=$(printf '%s' "${OIDE_WEB_AUTH:-true}" | tr '[:upper:]' '[:lower:]')

case "$auth" in
  false|0|no|off)
    {
      echo 'auth_basic off;'
      # No login: refuse host names nobody configured, so a page that reaches this port through DNS
      # rebinding gets nothing. OIDE_WEB_ALLOWED_HOSTS (checked by the oIDE server) opens other names.
      if [ -z "${OIDE_WEB_ALLOWED_HOSTS:-}" ]; then
        echo 'if ($host !~* "^(localhost|127\.0\.0\.1|\[::1\])$") { return 421; }'
      fi
    } > "$conf"
    rm -f "$htpasswd"
    echo "oide-auth: WARNING: authentication is OFF (OIDE_WEB_AUTH=$OIDE_WEB_AUTH). Anyone who can reach this port controls oIDE and can run commands in the container." >&2
    if [ -z "${OIDE_WEB_ALLOWED_HOSTS:-}" ]; then
      echo "oide-auth: only localhost, 127.0.0.1 and [::1] are accepted. Set OIDE_WEB_ALLOWED_HOSTS (host:port, comma-separated) to open oIDE under another name." >&2
    fi
    exit 0
    ;;
  true|1|yes|on) ;;
  *)
    echo "oide-auth: OIDE_WEB_AUTH must be true or false, not '$OIDE_WEB_AUTH'." >&2
    exit 1
    ;;
esac

user="${OIDE_WEB_USER:-oide}"
password="${OIDE_WEB_PASSWORD:-}"
if [ -z "$password" ]; then
  echo "oide-auth: OIDE_WEB_PASSWORD is empty. Set it (for example in .env next to docker-compose.yml), or set OIDE_WEB_AUTH=false to turn authentication off." >&2
  exit 1
fi
case "$user" in
  *:*|"") echo "oide-auth: OIDE_WEB_USER must be non-empty and must not contain ':'." >&2; exit 1 ;;
esac

umask 077
hash=$(printf '%s' "$password" | openssl passwd -6 -stdin)
printf '%s:%s\n' "$user" "$hash" > "$htpasswd"
chown root:nginx "$htpasswd" 2>/dev/null || true
chmod 640 "$htpasswd"
cat > "$conf" <<CONF
auth_basic "oIDE";
auth_basic_user_file $htpasswd;
CONF
echo "oide-auth: HTTP basic auth on for user '$user'." >&2
