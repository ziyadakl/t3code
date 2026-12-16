#!/usr/bin/env bash
# Helpers for .github/workflows/custom-ios-sideload.yml, which builds an unsigned .ipa that
# SideStore signs on the phone with a free Apple Personal Team. Tests:
# scripts/custom/ios-sideload-ipa.test.sh (runs on Linux).
#
#   ios-sideload-ipa.sh check-entitlements <file.entitlements>
#       fail if the prebuild left an entitlement a Personal Team can't hold: push
#       (aps-environment), Sign in with Apple, or app groups
#   ios-sideload-ipa.sh strip-entitlements <file.entitlements>
#       remove those keys. app.config.ts's withoutIosPersonalTeamCapabilities runs before
#       expo-notifications adds aps-environment, so the prebuild still carries push
#   ios-sideload-ipa.sh package <archive.xcarchive> <out.ipa>
#       find the one .app in the archive, refuse it if it embeds an app extension or a
#       blocked entitlement, and zip it as Payload/<name>.app, keeping symlinks
set -euo pipefail

blocked_keys=(aps-environment com.apple.developer.applesignin com.apple.security.application-groups)

# Prints each blocked key found in the given files; status 1 if any.
find_blocked() {
  local found=0 key
  for key in "${blocked_keys[@]}"; do
    if grep -lF "<key>$key</key>" "$@" >/dev/null 2>&1; then
      echo "$key"
      found=1
    fi
  done
  return "$found"
}

check_entitlements() {
  local file="$1" bad
  if [ ! -f "$file" ]; then
    echo "error: no entitlements file at $file" >&2
    return 1
  fi
  if ! bad="$(find_blocked "$file")"; then
    echo "error: $file holds entitlements a Personal Team can't sign: $(echo "$bad" | tr '\n' ' ')" >&2
    return 1
  fi
  echo "ok: $file holds no push, Sign in with Apple or app group entitlement"
}

strip_entitlements() {
  local file="$1"
  if [ ! -f "$file" ]; then
    echo "error: no entitlements file at $file" >&2
    return 1
  fi
  python3 -I - "$file" "${blocked_keys[@]}" <<'PY2'
import plistlib, sys
path, keys = sys.argv[1], sys.argv[2:]
with open(path, "rb") as f:
    data = plistlib.load(f)
removed = [k for k in keys if data.pop(k, None) is not None]
with open(path, "wb") as f:
    plistlib.dump(data, f)
print("removed: " + (" ".join(removed) if removed else "nothing"))
PY2
}

package() {
  local archive="$1" out="$2" apps app extensions bad
  shopt -s nullglob
  apps=("$archive"/Products/Applications/*.app)
  shopt -u nullglob
  if [ "${#apps[@]}" -ne 1 ]; then
    echo "error: expected one .app in $archive/Products/Applications, found ${#apps[@]}" >&2
    return 1
  fi
  app="${apps[0]}"

  extensions="$(find "$app" -name '*.appex' -prune -print)"
  if [ -n "$extensions" ]; then
    echo "error: $app embeds app extensions a Personal Team can't sign:" >&2
    echo "$extensions" >&2
    return 1
  fi

  local xcents=()
  while IFS= read -r -d '' f; do xcents+=("$f"); done \
    < <(find "$app" \( -name '*.xcent' -o -name '*.entitlements' \) -print0)
  if [ "${#xcents[@]}" -gt 0 ] && ! bad="$(find_blocked "${xcents[@]}")"; then
    echo "error: $app carries entitlements a Personal Team can't sign: $(echo "$bad" | tr '\n' ' ')" >&2
    return 1
  fi

  mkdir -p "$(dirname "$out")"
  # Python's zipfile, not zip: Linux test machines lack zip. Symlinks are stored as
  # symlinks (Unix mode in the high bits), as `zip -y` would.
  python3 -I - "$app" "$out" <<'PY'
import os, stat, sys, zipfile
app, out = sys.argv[1], sys.argv[2]
root = os.path.dirname(app)
name = os.path.basename(app)

def add_dir(z, arc):
    info = zipfile.ZipInfo(arc + "/")
    info.external_attr = (stat.S_IFDIR | 0o755) << 16 | 0x10
    z.writestr(info, b"")

tmp = out + ".tmp"
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
    add_dir(z, "Payload")
    for dirpath, dirnames, filenames in os.walk(app):
        dirnames.sort()
        rel = os.path.relpath(dirpath, root)
        add_dir(z, "Payload/" + rel)
        for entry in sorted(dirnames + filenames):
            path = os.path.join(dirpath, entry)
            arc = "Payload/" + os.path.join(rel, entry)
            if os.path.islink(path):
                info = zipfile.ZipInfo(arc)
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
                z.writestr(info, os.readlink(path))
            elif entry in filenames:
                z.write(path, arc)
        # A symlinked directory was stored as a link above; don't descend into it.
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
os.replace(tmp, out)
PY
  echo "ok: packaged $(basename "$app") into $out ($(wc -c <"$out" | tr -d ' ') bytes)"
}

case "${1:-}" in
  check-entitlements) check_entitlements "$2" ;;
  strip-entitlements) strip_entitlements "$2" ;;
  package) package "$2" "$3" ;;
  *)
    echo "usage: $0 check-entitlements <file> | strip-entitlements <file> | package <archive.xcarchive> <out.ipa>" >&2
    exit 2
    ;;
esac
