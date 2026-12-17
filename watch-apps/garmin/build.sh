#!/usr/bin/env bash
# Build TAKweb Watch for Garmin.
#   ./build.sh fenix7            one device -> bin/TAKweb-fenix7.prg (sideload into GARMIN/APPS on the watch)
#   ./build.sh store             all devices of manifest.xml -> bin/TAKweb.iq (upload to the Connect IQ Store)
# Needs the Connect IQ SDK (monkeyc in PATH, or CIQ_SDK=<sdk folder>), its device files (SDK Manager)
# and a developer key (KEY=<file>, default ./developer_key.der – never commit it).
set -euo pipefail
cd "$(dirname "$0")"
MONKEYC=monkeyc
[ -n "${CIQ_SDK:-}" ] && MONKEYC="$CIQ_SDK/bin/monkeyc"
KEY="${KEY:-developer_key.der}"
if [ ! -f "$KEY" ]; then
  echo "No developer key ($KEY). Make one once:"
  echo "  openssl genrsa -out developer_key.pem 4096"
  echo "  openssl pkcs8 -topk8 -inform PEM -outform DER -in developer_key.pem -out developer_key.der -nocrypt"
  exit 1
fi
mkdir -p bin
TARGET="${1:-fenix7}"
if [ "$TARGET" = store ]; then
  "$MONKEYC" -e -r -f monkey.jungle -y "$KEY" -o bin/TAKweb.iq
  echo "bin/TAKweb.iq"
else
  "$MONKEYC" -d "$TARGET" -f monkey.jungle -y "$KEY" -o "bin/TAKweb-$TARGET.prg"
  echo "bin/TAKweb-$TARGET.prg"
fi
