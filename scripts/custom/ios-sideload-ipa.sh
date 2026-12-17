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
#   ios-sideload-ipa.sh publish <tag> <file.ipa> [runtime version]
#       point the pre-release <tag> at $GITHUB_SHA and swap its T3Code-sideload.ipa for the
#       file, then record the runtime version in runtime-version.txt. Needs gh with GH_TOKEN
#       and GH_REPO; writes the link to $GITHUB_STEP_SUMMARY
#   ios-sideload-ipa.sh native-needed <runtime version> <recorded file> <force: true|false>
#       print true when the native app must be rebuilt: forced, nothing recorded, or the
#       recorded runtime version differs; false otherwise. The reason goes to stderr
#   ios-sideload-ipa.sh ota-pack <dist dir> <runtime version> <commit sha> <out dir>
#       tar the `expo export` output under dist/ (dist/metadata.json, dist/expoConfig.json) as
#       ota-ios-<runtime>-<sha12>.tar.gz and write latest-ios.json beside it
#   ios-sideload-ipa.sh ota-publish <tag> <dir from ota-pack>
#       upload the tarball to the pre-release <tag> (created if missing), swap its
#       latest-ios.json, and delete all but the newest $OTA_KEEP (default 10) tarballs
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

asset_id() { # asset_id <tag> <name>
  gh api "repos/${GH_REPO}/releases/tags/$1" --jq ".assets[] | select(.name == \"$2\") | .id"
}
rename_asset() { gh api -X PATCH "repos/${GH_REPO}/releases/assets/$1" -f name="$2" >/dev/null; }
delete_asset() { gh api -X DELETE "repos/${GH_REPO}/releases/assets/$1"; }

# swap_asset <tag> <file> <asset name>: uploads under a temporary name, then swaps, so the
# fixed link is missing only between two renames. The old asset is renamed aside, not
# deleted, so a failed swap can put it back. X.ext goes up as X.next.ext; the old one becomes
# X.prev.ext.
swap_asset() {
  local tag="$1" file="$2" asset="$3"
  local next="${asset%.*}.next.${asset##*.}" prev="${asset%.*}.prev.${asset##*.}"
  local stale new_id old_id staging
  # A failed run can leave its temporary or set-aside asset behind.
  for stale in "$next" "$prev"; do
    stale="$(asset_id "$tag" "$stale")"
    if [ -n "$stale" ]; then retry delete_asset "$stale"; fi
  done

  staging="$(mktemp -d)"
  cp "$file" "$staging/$next"
  retry gh release upload "$tag" "$staging/$next"
  rm -rf "$staging"
  new_id="$(asset_id "$tag" "$next")"
  if [ -z "$new_id" ]; then
    echo "error: the upload of $next to $tag is not on the release" >&2
    return 1
  fi
  old_id="$(asset_id "$tag" "$asset")"
  if [ -n "$old_id" ]; then retry rename_asset "$old_id" "$prev"; fi
  if ! retry rename_asset "$new_id" "$asset"; then
    echo "error: could not rename $next to $asset on $tag" >&2
    if [ -n "$old_id" ] && retry rename_asset "$old_id" "$asset"; then
      echo "the previous $asset is back" >&2
    fi
    return 1
  fi
  if [ -n "$old_id" ]; then retry delete_asset "$old_id" || echo "warning: $prev left on $tag" >&2; fi
}

# behind_live <live commit>: true when this run's commit is older than the one already
# published, so publishing would roll the phone back. A manual or weekly run can finish
# after a newer push. Unknown (nothing live, an API error, diverged history) means publish.
behind_live() {
  local live="$1" status
  if [ -z "$live" ] || [ "$live" = "$GITHUB_SHA" ]; then return 1; fi
  status="$(gh api "repos/${GH_REPO}/compare/${live}...${GITHUB_SHA}" --jq .status 2>/dev/null)" || return 1
  [ "$status" = behind ]
}

publish() {
  local tag="$1" ipa="$2" runtime="${3:-}" notes staging live
  : "${GH_REPO:?GH_REPO is required}" "${GITHUB_SHA:?GITHUB_SHA is required}"
  if [ ! -f "$ipa" ]; then
    echo "error: no ipa at $ipa" >&2
    return 1
  fi
  live="$(gh api "repos/${GH_REPO}/git/ref/tags/${tag}" --jq .object.sha 2>/dev/null || true)"
  if behind_live "$live"; then
    echo "skipped: $tag already holds $live, which is newer than $GITHUB_SHA" >&2
    return 0
  fi
  notes="Unsigned build for SideStore (Personal Team). Last built from ${GITHUB_REF_NAME:-?} at ${GITHUB_SHA}."
  if [ -n "$runtime" ]; then notes="$notes Runtime version: ${runtime}."; fi
  if gh release view "$tag" >/dev/null 2>&1; then
    gh api -X PATCH "repos/${GH_REPO}/git/refs/tags/${tag}" -f sha="$GITHUB_SHA" -F force=true >/dev/null
    gh release edit "$tag" --prerelease --notes "$notes" >/dev/null
  else
    gh release create "$tag" --target "$GITHUB_SHA" --prerelease \
      --title "iOS sideload build (latest)" --notes "$notes" >/dev/null
  fi

  swap_asset "$tag" "$ipa" T3Code-sideload.ipa
  echo "- https://github.com/${GH_REPO}/releases/download/${tag}/T3Code-sideload.ipa" >>"${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  # Recorded only once the build it describes is live: a missing or stale record costs one
  # extra native build, never a skipped one.
  if [ -n "$runtime" ]; then
    staging="$(mktemp -d)"
    printf '%s\n' "$runtime" >"$staging/runtime-version.txt"
    swap_asset "$tag" "$staging/runtime-version.txt" runtime-version.txt
    rm -rf "$staging"
  fi
}

native_needed() {
  local runtime="$1" recorded_file="$2" force="$3" recorded=""
  if [ -z "$runtime" ]; then
    echo "error: empty runtime version" >&2
    return 1
  fi
  if [ -f "$recorded_file" ]; then recorded="$(tr -d '[:space:]' <"$recorded_file")"; fi
  if [ "$force" = true ]; then
    echo "native build: forced" >&2
    echo true
  elif [ -z "$recorded" ]; then
    echo "native build: no runtime version recorded with the current app" >&2
    echo true
  elif [ "$recorded" != "$runtime" ]; then
    echo "native build: runtime version changed from $recorded to $runtime" >&2
    echo true
  else
    echo "no native build: the current app already has runtime version $runtime" >&2
    echo false
  fi
}

ota_pack() {
  local dist="$1" runtime="$2" sha="$3" out="$4" name
  if [ ! -f "$dist/metadata.json" ] || [ ! -f "$dist/expoConfig.json" ]; then
    echo "error: $dist needs metadata.json (expo export) and expoConfig.json" >&2
    return 1
  fi
  if ! [[ "$runtime" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "error: runtime version '$runtime' is empty or not file-name safe" >&2
    return 1
  fi
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "error: '$sha' is not a full commit sha" >&2
    return 1
  fi
  name="ota-ios-${runtime}-${sha:0:12}.tar.gz"
  mkdir -p "$out"
  # The update server (tokenmaxxing tools/t3_ota) unpacks only entries under dist/.
  tar -czf "$out/$name" -C "$dist" --transform 's,^\./,dist/,;s,^\.$,dist,' .
  python3 -I - "$out/$name" "$runtime" "$sha" "$out/latest-ios.json" <<'PY'
import datetime, hashlib, json, os, sys
tarball, runtime, sha, out = sys.argv[1:5]
with open(tarball, "rb") as f:
    digest = hashlib.sha256(f.read()).hexdigest()
record = {
    "runtimeVersion": runtime,
    "commit": sha,
    "asset": os.path.basename(tarball),
    # Milliseconds are required: the iPhone client parses only yyyy-MM-dd'T'HH:mm:ss.SSSZ.
    "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
    "sha256": digest,
}
with open(out, "w") as f:
    json.dump(record, f, indent=2)
    f.write("\n")
PY
  echo "ok: packed $name"
}

ota_publish() {
  local tag="$1" dir="$2" keep="${OTA_KEEP:-10}" tarballs name old live
  : "${GH_REPO:?GH_REPO is required}" "${GITHUB_SHA:?GITHUB_SHA is required}"
  shopt -s nullglob
  tarballs=("$dir"/ota-ios-*.tar.gz)
  shopt -u nullglob
  if [ "${#tarballs[@]}" -ne 1 ] || [ ! -f "$dir/latest-ios.json" ]; then
    echo "error: $dir needs one ota-ios-*.tar.gz and latest-ios.json (from ota-pack)" >&2
    return 1
  fi
  name="$(basename "${tarballs[0]}")"
  live="$(gh release download "$tag" -p latest-ios.json -O - 2>/dev/null |
    python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("commit", ""))' 2>/dev/null || true)"
  if behind_live "$live"; then
    echo "skipped: latest-ios.json on $tag already names $live, which is newer than $GITHUB_SHA" >&2
    return 0
  fi
  if ! gh release view "$tag" >/dev/null 2>&1; then
    gh release create "$tag" --target "$GITHUB_SHA" --prerelease --title "iOS over-the-air updates" \
      --notes "JavaScript updates for the sideload app; latest-ios.json names the newest." >/dev/null
  fi
  retry gh release upload "$tag" "${tarballs[0]}" --clobber
  if [ -z "$(asset_id "$tag" "$name")" ]; then
    echo "error: the upload of $name to $tag is not on the release" >&2
    return 1
  fi
  swap_asset "$tag" "$dir/latest-ios.json" latest-ios.json
  # Oldest first; everything before the newest $keep goes. The tarball just uploaded is the
  # newest, so latest-ios.json never points at a deleted one.
  gh api "repos/${GH_REPO}/releases/tags/${tag}" \
    --jq '.assets[] | select(.name | startswith("ota-ios-")) | "\(.created_at) \(.id) \(.name)"' |
    sort | head -n "-$keep" | while read -r _ old _; do
      retry delete_asset "$old" || echo "warning: could not delete old asset $old" >&2
    done || echo "warning: could not list old updates on $tag to prune them" >&2
  echo "- update: https://github.com/${GH_REPO}/releases/download/${tag}/${name}" >>"${GITHUB_STEP_SUMMARY:-/dev/stdout}"
}

case "${1:-}" in
  check-entitlements) check_entitlements "$2" ;;
  strip-entitlements) strip_entitlements "$2" ;;
  package) package "$2" "$3" ;;
  publish) publish "$2" "$3" "${4:-}" ;;
  native-needed) native_needed "$2" "$3" "$4" ;;
  ota-pack) ota_pack "$2" "$3" "$4" "$5" ;;
  ota-publish) ota_publish "$2" "$3" ;;
  *)
    echo "usage: $0 check-entitlements <file> | strip-entitlements <file> | package <archive.xcarchive> <out.ipa> | publish <tag> <file.ipa> [runtime] | native-needed <runtime> <recorded file> <true|false> | ota-pack <dist> <runtime> <sha> <out dir> | ota-publish <tag> <dir>" >&2
    exit 2
    ;;
esac
