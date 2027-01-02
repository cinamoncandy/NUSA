#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TARBALL="$TMP_DIR/ccxt-4.6.0.tgz"
SOURCE="$TMP_DIR/upbit.js"
URL="https://registry.npmjs.org/ccxt/-/ccxt-4.6.0.tgz"
EXPECTED_TARBALL_SHA512_BASE64="0eBGoU4nTcYCEmUyx2he4WOdsAevSS9HIJ4aHhZUVDXzG9xBS8Yb9wvcQCe8hIkg/vHlKdMM4q1ZXVU14F59Qg=="

curl --fail --silent --show-error --location "$URL" --output "$TARBALL"
ACTUAL_TARBALL_SHA512_BASE64="$(openssl dgst -sha512 -binary "$TARBALL" | openssl base64 -A)"
if [[ "$ACTUAL_TARBALL_SHA512_BASE64" != "$EXPECTED_TARBALL_SHA512_BASE64" ]]; then
  echo "CCXT_TARBALL_INTEGRITY_MISMATCH" >&2
  exit 1
fi

tar -xzOf "$TARBALL" package/js/src/upbit.js > "$SOURCE"
NUSA_CCXT_UPBIT_SOURCE="$SOURCE" node --test "$ROOT/.aipos/evidence/ccxt-upbit-4.6.0-mock-contract.test.cjs"
