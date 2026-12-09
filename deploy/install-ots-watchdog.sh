#!/bin/bash
# One-time setup so TAKweb may restart the OpenTAKServer services (and nothing else):
#   sudo bash deploy/install-ots-watchdog.sh [user that runs TAKweb]
# Copies deploy/takweb-ots.sh to /usr/local/sbin/takweb-ots (root-owned) and allows only this one file via sudo.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Please run with sudo." >&2; exit 1; }
USER_NAME="${1:-${SUDO_USER:-}}"
[ -n "$USER_NAME" ] && id "$USER_NAME" >/dev/null 2>&1 || { echo "Name the user that runs TAKweb: sudo bash $0 <user>" >&2; exit 1; }
DIR="$(cd "$(dirname "$0")" && pwd)"
install -o root -g root -m 0755 "$DIR/takweb-ots.sh" /usr/local/sbin/takweb-ots
TMP=$(mktemp)
echo "$USER_NAME ALL=(root) NOPASSWD: /usr/local/sbin/takweb-ots" > "$TMP"
visudo -cf "$TMP" >/dev/null
install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/takweb-ots
rm -f "$TMP"
echo "OK – $USER_NAME may run: sudo -n /usr/local/sbin/takweb-ots status|restart|eud|nginx"
/usr/local/sbin/takweb-ots status
