#!/usr/bin/env bash
# Every page has a nonce CSP, and every executable <script> carries that nonce (JSON-LD is data, exempt).
# Usage: scripts/check-csp.sh [base-url] [path...]   (against `next start`)
set -u
base=${1:-http://localhost:3000}; shift || true
paths=("$@"); [ ${#paths[@]} -eq 0 ] && paths=(/ /docs /blog /pricing /login /home /p/x /nope)
fail=0
for p in "${paths[@]}"; do
  out=$(curl -s -D - "$base$p"); hdr=${out%%$'\r\n\r\n'*}
  csp=$(grep -i '^content-security-policy:' <<<"$hdr" | grep -o "nonce-[A-Za-z0-9+/=]*" | head -1); n=${csp#nonce-}
  if [ -z "$n" ]; then echo "FAIL $p: no nonce CSP"; fail=1; continue; fi
  bad=$(grep -o '<script[^>]*>' <<<"$out" | grep -v 'application/ld+json' | grep -vc "nonce=\"$n\"")
  cc=$(grep -i '^cache-control:' <<<"$hdr" | tr -d '\r')
  if [ "$bad" != 0 ]; then echo "FAIL $p: $bad script(s) without the nonce"; fail=1; else echo "ok   $p ($cc)"; fi
done
exit $fail
