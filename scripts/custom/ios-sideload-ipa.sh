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
#   ios-sideload-ipa.sh publish <tag> <file.ipa>
#       point the pre-release <tag> at $GITHUB_SHA and swap its T3Code-sideload.ipa for the
#       file. Needs gh with GH_TOKEN and GH_REPO; writes the link to $GITHUB_STEP_SUMMARY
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

# Runs a command up to three times, RETRY_DELAY (default 3) seconds apart.
retry() {
  local attempt
  for attempt in 1 2 3; do
    if "$@"; then return 0; fi
    if [ "$attempt" -lt 3 ]; then sleep "${RETRY_DELAY:-3}"; fi
  done
  return 1
}

# Uploads under a temporary name, then swaps, so the fixed link is missing only between two
# renames. The old build is renamed aside, not deleted, so a failed swap can put it back.
publish() {
  local tag="$1" ipa="$2" asset=T3Code-sideload.ipa next=T3Code-sideload.next.ipa
  local prev=T3Code-sideload.prev.ipa notes stale new_id old_id staging
  : "${GH_REPO:?GH_REPO is required}" "${GITHUB_SHA:?GITHUB_SHA is required}"
  if [ ! -f "$ipa" ]; then
    echo "error: no ipa at $ipa" >&2
    return 1
  fi
  notes="Unsigned build for SideStore (Personal Team). Last built from ${GITHUB_REF_NAME:-?} at ${GITHUB_SHA}."
  if gh release view "$tag" >/dev/null 2>&1; then
    gh api -X PATCH "repos/${GH_REPO}/git/refs/tags/${tag}" -f sha="$GITHUB_SHA" -F force=true >/dev/null
    gh release edit "$tag" --prerelease --notes "$notes" >/dev/null
  else
    gh release create "$tag" --target "$GITHUB_SHA" --prerelease \
      --title "iOS sideload build (latest)" --notes "$notes" >/dev/null
  fi

  asset_id() {
    gh api "repos/${GH_REPO}/releases/tags/${tag}" --jq ".assets[] | select(.name == \"$1\") | .id"
  }
  rename_asset() { gh api -X PATCH "repos/${GH_REPO}/releases/assets/$1" -f name="$2" >/dev/null; }
  delete_asset() { gh api -X DELETE "repos/${GH_REPO}/releases/assets/$1"; }

  # A failed run can leave its temporary or set-aside asset behind.
  for stale in "$next" "$prev"; do
    stale="$(asset_id "$stale")"
    if [ -n "$stale" ]; then retry delete_asset "$stale"; fi
  done

  staging="$(mktemp -d)"
  cp "$ipa" "$staging/$next"
  retry gh release upload "$tag" "$staging/$next"
  rm -rf "$staging"
  new_id="$(asset_id "$next")"
  if [ -z "$new_id" ]; then
    echo "error: the upload of $next to $tag is not on the release" >&2
    return 1
  fi
  old_id="$(asset_id "$asset")"
  if [ -n "$old_id" ]; then retry rename_asset "$old_id" "$prev"; fi
  if ! retry rename_asset "$new_id" "$asset"; then
    echo "error: could not rename $next to $asset on $tag" >&2
    if [ -n "$old_id" ] && retry rename_asset "$old_id" "$asset"; then
      echo "the previous build is back under $asset" >&2
    fi
    return 1
  fi
  if [ -n "$old_id" ]; then retry delete_asset "$old_id" || echo "warning: $prev left on $tag" >&2; fi
  echo "- https://github.com/${GH_REPO}/releases/download/${tag}/${asset}" >>"${GITHUB_STEP_SUMMARY:-/dev/stdout}"
}

case "${1:-}" in
  check-entitlements) check_entitlements "$2" ;;
  strip-entitlements) strip_entitlements "$2" ;;
  package) package "$2" "$3" ;;
  publish) publish "$2" "$3" ;;
  *)
    echo "usage: $0 check-entitlements <file> | strip-entitlements <file> | package <archive.xcarchive> <out.ipa> | publish <tag> <file.ipa>" >&2
    exit 2
    ;;
esac
