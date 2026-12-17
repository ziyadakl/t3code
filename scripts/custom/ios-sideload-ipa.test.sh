#!/usr/bin/env bash
# Tests for ios-sideload-ipa.sh. Runs on Linux, no Xcode needed: it fakes the archive and
# the prebuild output. Run: bash scripts/custom/ios-sideload-ipa.test.sh
set -uo pipefail
# Byte order for every sort and glob, whatever the machine's locale.
export LC_ALL=C

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/ios-sideload-ipa.sh"

fails=0
expect() { # expect <name> <expected> <actual>
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    fails=$((fails + 1))
  fi
}
status() { "$@" >/dev/null 2>&1; echo "$?"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# A fake archive the way xcodebuild lays it out, with one framework that has a symlink.
make_archive() { # make_archive <dir> <app name>
  local app="$1/Products/Applications/$2.app"
  mkdir -p "$app/Frameworks/hermes.framework"
  printf 'plist' >"$app/Info.plist"
  printf 'binary' >"$app/$2"
  printf 'lib' >"$app/Frameworks/hermes.framework/hermes"
  ln -s hermes "$app/Frameworks/hermes.framework/Current"
}

# --- package ---
make_archive "$tmp/ok.xcarchive" T3Code
expect "package succeeds on an archive with one app" \
  "0" "$(status "$script" package "$tmp/ok.xcarchive" "$tmp/out/T3Code-sideload.ipa")"
listing="$(unzip -Z1 "$tmp/out/T3Code-sideload.ipa" 2>&1 | sort | tr '\n' ' ')"
expect "the ipa holds the app under Payload/" \
  "Payload/ Payload/T3Code.app/ Payload/T3Code.app/Frameworks/ Payload/T3Code.app/Frameworks/hermes.framework/ Payload/T3Code.app/Frameworks/hermes.framework/Current Payload/T3Code.app/Frameworks/hermes.framework/hermes Payload/T3Code.app/Info.plist Payload/T3Code.app/T3Code " \
  "$listing"
mkdir -p "$tmp/unz" && (cd "$tmp/unz" && unzip -q "$tmp/out/T3Code-sideload.ipa")
expect "a symlink stays a symlink" \
  "hermes" "$(readlink "$tmp/unz/Payload/T3Code.app/Frameworks/hermes.framework/Current")"
expect "file contents survive" "binary" "$(cat "$tmp/unz/Payload/T3Code.app/T3Code")"

mkdir -p "$tmp/empty.xcarchive/Products/Applications"
expect "package fails when the archive has no app" \
  "1" "$(status "$script" package "$tmp/empty.xcarchive" "$tmp/empty.ipa")"
expect "and writes no ipa" "absent" "$([ -e "$tmp/empty.ipa" ] && echo present || echo absent)"

make_archive "$tmp/two.xcarchive" T3Code
make_archive "$tmp/two.xcarchive" Other
expect "package fails when the archive has two apps" \
  "1" "$(status "$script" package "$tmp/two.xcarchive" "$tmp/two.ipa")"

make_archive "$tmp/ext.xcarchive" T3Code
mkdir -p "$tmp/ext.xcarchive/Products/Applications/T3Code.app/PlugIns/ShareExtension.appex"
expect "package fails when the app embeds an app extension (Personal Team can't sign one)" \
  "1" "$(status "$script" package "$tmp/ext.xcarchive" "$tmp/ext.ipa")"

make_archive "$tmp/xcent.xcarchive" T3Code
printf '<key>aps-environment</key><string>production</string>' \
  >"$tmp/xcent.xcarchive/Products/Applications/T3Code.app/archived-expanded-entitlements.xcent"
expect "package fails when the app carries a push entitlement" \
  "1" "$(status "$script" package "$tmp/xcent.xcarchive" "$tmp/xcent.ipa")"

# --- check-entitlements: the prebuild's entitlements file ---
cat >"$tmp/ok.entitlements" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>keychain-access-groups</key><array><string>$(AppIdentifierPrefix)com.t3tools.t3code</string></array>
</dict></plist>
EOF
expect "check-entitlements passes without Personal Team blockers" \
  "0" "$(status "$script" check-entitlements "$tmp/ok.entitlements")"
for key in aps-environment com.apple.developer.applesignin com.apple.security.application-groups; do
  sed "s|<dict>|<dict><key>$key</key><string>x</string>|" "$tmp/ok.entitlements" >"$tmp/bad.entitlements"
  expect "check-entitlements fails on $key" \
    "1" "$(status "$script" check-entitlements "$tmp/bad.entitlements")"
done
expect "check-entitlements fails on a missing file" \
  "1" "$(status "$script" check-entitlements "$tmp/missing.entitlements")"

# --- strip-entitlements: expo-notifications re-adds push after app.config.ts's own stripper ---
cat >"$tmp/strip.entitlements" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>aps-environment</key><string>production</string>
  <key>com.apple.security.application-groups</key><array><string>group.x</string></array>
  <key>keychain-access-groups</key><array><string>$(AppIdentifierPrefix)com.t3tools.t3code</string></array>
</dict></plist>
EOF
expect "strip-entitlements names what it removed" \
  "removed: aps-environment com.apple.security.application-groups" \
  "$("$script" strip-entitlements "$tmp/strip.entitlements" 2>&1)"
expect "after stripping, check-entitlements passes" \
  "0" "$(status "$script" check-entitlements "$tmp/strip.entitlements")"
expect "stripping keeps the other entitlements" \
  "1" "$(grep -c '<key>keychain-access-groups</key>' "$tmp/strip.entitlements")"
expect "strip-entitlements fails on a missing file" \
  "1" "$(status "$script" strip-entitlements "$tmp/missing.entitlements")"


# --- publish: swap the release asset, with a stub gh on PATH that keeps assets as files ---
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
# Stub gh. State: $STUB/assets/<name> holds the asset id; $STUB/release marks the release.
set -uo pipefail
echo "$*" >>"$STUB/calls"
if [ "$1 $2" = "release view" ]; then [ -e "$STUB/release" ]; exit; fi
if [ "$1 $2" = "release create" ]; then touch "$STUB/release"; exit 0; fi
if [ "$1 $2" = "release edit" ]; then exit 0; fi
if [ "$1 $2" = "release download" ]; then [ -e "$STUB/pointer" ] && cat "$STUB/pointer"; exit; fi
if [ "$1" = api ] && [[ "$2" == */git/ref/tags/* ]]; then [ -e "$STUB/tag_sha" ] && cat "$STUB/tag_sha"; exit; fi
if [ "$1" = api ] && [[ "$2" == */compare/* ]]; then [ -e "$STUB/compare" ] && cat "$STUB/compare"; exit; fi
if [ "$1 $2" = "release upload" ]; then
  id=$(($(cat "$STUB/next_id") + 1)); echo "$id" >"$STUB/next_id"
  echo "$id" >"$STUB/assets/$(basename "$4")"; exit 0
fi
if [ "$1" = api ] && [ "$2" = -X ]; then
  method="$3" path="$4"
  case "$path" in
    */git/refs/tags/*) exit 0 ;;
    */releases/assets/*)
      id="${path##*/}"
      file="$(grep -lx "$id" "$STUB"/assets/* 2>/dev/null | head -1)"
      [ -n "$file" ] || exit 1
      if [ "$method" = DELETE ]; then rm "$file"; exit 0; fi
      name="${6#name=}"
      if [ "${file##*/}" = T3Code-sideload.next.ipa ] && [ "$(cat "$STUB/rename_fails")" -gt 0 ]; then
        echo $(($(cat "$STUB/rename_fails") - 1)) >"$STUB/rename_fails"; exit 1
      fi
      mv "$file" "$STUB/assets/$name"; exit 0 ;;
  esac
fi
if [ "$1" = api ] && [[ "$4" == *startswith* ]]; then # list: "<created_at> <id> <name>"
  for f in "$STUB"/assets/ota-ios-*; do
    [ -e "$f" ] && printf '2026-12-17T00:00:%03dZ %s %s\n' "$(cat "$f")" "$(cat "$f")" "${f##*/}"
  done
  exit 0
fi
if [ "$1" = api ]; then # asset id lookup: --jq '.assets[] | select(.name == "X") | .id'
  name="$(printf '%s' "$4" | sed -n 's/.*name == "\([^"]*\)".*/\1/p')"
  [ -e "$STUB/assets/$name" ] && cat "$STUB/assets/$name"
  exit 0
fi
echo "stub gh: unexpected: $*" >&2; exit 64
GH
chmod +x "$tmp/bin/gh"
printf 'new build' >"$tmp/T3Code-sideload.ipa"

# new_stub <release exists: yes|no> <renames of the new build that fail first>
new_stub() {
  export STUB="$tmp/stub-$RANDOM$RANDOM"
  mkdir -p "$STUB/assets"
  echo 100 >"$STUB/next_id"
  echo "$2" >"$STUB/rename_fails"
  if [ "$1" = yes ]; then touch "$STUB/release"; echo 7 >"$STUB/assets/T3Code-sideload.ipa"; fi
}
publish() {
  PATH="$tmp/bin:$PATH" GH_REPO=owner/repo GITHUB_SHA=abc123 GITHUB_REF_NAME=custom-v2 \
    GITHUB_STEP_SUMMARY="$STUB/summary" RETRY_DELAY=0 \
    "$script" publish ios-sideload-latest "$tmp/T3Code-sideload.ipa" >/dev/null 2>&1
  echo "$?"
}
assets() { (cd "$STUB/assets" && for f in *; do printf '%s=%s ' "$f" "$(cat "$f")"; done); }

new_stub yes 0
expect "publish replaces the asset on an existing release" "0" "$(publish)"
expect "and leaves only the new build under the fixed name" "T3Code-sideload.ipa=101 " "$(assets)"
expect "and writes the download link to the summary" \
  "- https://github.com/owner/repo/releases/download/ios-sideload-latest/T3Code-sideload.ipa" \
  "$(cat "$STUB/summary")"

new_stub no 0
expect "publish creates the release when there is none" "0" "$(publish)"
expect "with the build under the fixed name" "T3Code-sideload.ipa=101 " "$(assets)"

new_stub yes 2
expect "publish retries a rename that fails twice" "0" "$(publish)"
expect "and still ends with only the new build" "T3Code-sideload.ipa=101 " "$(assets)"

new_stub yes 9
expect "publish fails when the rename keeps failing" "1" "$(publish)"
expect "and puts the previous build back under the fixed name" \
  "T3Code-sideload.ipa=7 T3Code-sideload.next.ipa=101 " "$(assets)"

new_stub yes 0
echo 55 >"$STUB/assets/T3Code-sideload.next.ipa"
echo 56 >"$STUB/assets/T3Code-sideload.prev.ipa"
expect "publish clears leftovers of a failed run first" "0" "$(publish)"
expect "and ends with only the new build" "T3Code-sideload.ipa=101 " "$(assets)"

publish_rv() { # publish with a runtime version
  PATH="$tmp/bin:$PATH" GH_REPO=owner/repo GITHUB_SHA=abc123 GITHUB_REF_NAME=custom-v2 \
    GITHUB_STEP_SUMMARY="$STUB/summary" RETRY_DELAY=0 \
    "$script" publish ios-sideload-latest "$tmp/T3Code-sideload.ipa" "$1" >/dev/null 2>&1
  echo "$?"
}
new_stub yes 0
echo 8 >"$STUB/assets/runtime-version.txt"
expect "publish with a runtime version succeeds" "0" "$(publish_rv fp123)"
expect "and records the runtime version beside the new build" \
  "T3Code-sideload.ipa=101 runtime-version.txt=102 " "$(assets)"

new_stub yes 9
echo 8 >"$STUB/assets/runtime-version.txt"
expect "a failed build swap does not record the new runtime version" "1" "$(publish_rv fp123)"
expect "and keeps the old record" "8" "$(cat "$STUB/assets/runtime-version.txt")"

# --- native-needed ---
printf 'fp123\n' >"$tmp/recorded.txt"
expect "native-needed is false when the recorded runtime version matches" \
  "false" "$("$script" native-needed fp123 "$tmp/recorded.txt" false 2>/dev/null)"
expect "native-needed is true when it differs" \
  "true" "$("$script" native-needed fp456 "$tmp/recorded.txt" false 2>/dev/null)"
expect "native-needed is true when nothing is recorded" \
  "true" "$("$script" native-needed fp123 "$tmp/none.txt" false 2>/dev/null)"
: >"$tmp/empty.txt"
expect "native-needed is true when the record is empty" \
  "true" "$("$script" native-needed fp123 "$tmp/empty.txt" false 2>/dev/null)"
expect "native-needed is true when forced" \
  "true" "$("$script" native-needed fp123 "$tmp/recorded.txt" true 2>/dev/null)"
expect "native-needed fails on an empty runtime version" \
  "1" "$(status "$script" native-needed "" "$tmp/recorded.txt" false)"

# --- ota-pack ---
sha=0123456789abcdef0123456789abcdef01234567
mkdir -p "$tmp/dist/_expo/static/js/ios" "$tmp/dist/assets"
printf '{"version":0}' >"$tmp/dist/metadata.json"
printf '{"name":"T3"}' >"$tmp/dist/expoConfig.json"
printf 'hbc' >"$tmp/dist/_expo/static/js/ios/index.hbc"
expect "ota-pack succeeds on an export" \
  "0" "$(status "$script" ota-pack "$tmp/dist" fp123 "$sha" "$tmp/ota")"
expect "ota-pack names the tarball by runtime version and short sha" \
  "latest-ios.json ota-ios-fp123-0123456789ab.tar.gz" "$(cd "$tmp/ota" && echo *)"
expect "the tarball holds the export under dist/" \
  "dist/_expo/static/js/ios/index.hbc dist/expoConfig.json dist/metadata.json" \
  "$(tar -tzf "$tmp/ota/ota-ios-fp123-0123456789ab.tar.gz" | grep -v '/$' | sort | tr '\n' ' ' | sed 's/ $//')"
expect "latest-ios.json carries the contract fields" \
  "fp123 $sha ota-ios-fp123-0123456789ab.tar.gz $(sha256sum "$tmp/ota/ota-ios-fp123-0123456789ab.tar.gz" | cut -d' ' -f1) .000Z" \
  "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["runtimeVersion"], d["commit"], d["asset"], d["sha256"], d["createdAt"][-5:])' "$tmp/ota/latest-ios.json")"
expect "ota-pack fails without expoConfig.json" \
  "1" "$(status "$script" ota-pack "$tmp/unz" fp123 "$sha" "$tmp/ota-bad")"
expect "ota-pack fails on a short sha" \
  "1" "$(status "$script" ota-pack "$tmp/dist" fp123 abc123 "$tmp/ota-bad")"
expect "ota-pack fails on an unsafe runtime version" \
  "1" "$(status "$script" ota-pack "$tmp/dist" "../x" "$sha" "$tmp/ota-bad")"

# --- ota-publish ---
ota_publish() {
  PATH="$tmp/bin:$PATH" GH_REPO=owner/repo GITHUB_SHA="$sha" GITHUB_STEP_SUMMARY="$STUB/summary" \
    RETRY_DELAY=0 OTA_KEEP=3 "$script" ota-publish ios-ota "$tmp/ota" >/dev/null 2>&1
  echo "$?"
}
new_stub no 0
expect "ota-publish creates the release when there is none" "0" "$(ota_publish)"
expect "with the tarball and latest-ios.json" \
  "latest-ios.json=102 ota-ios-fp123-0123456789ab.tar.gz=101 " "$(assets)"

new_stub yes 0
rm "$STUB/assets/T3Code-sideload.ipa"
for i in 11 12 13 14; do echo "$i" >"$STUB/assets/ota-ios-old-$i.tar.gz"; done
echo 9 >"$STUB/assets/latest-ios.json"
expect "ota-publish on an existing release succeeds" "0" "$(ota_publish)"
expect "and keeps only the newest OTA_KEEP tarballs, the new one included" \
  "latest-ios.json=102 ota-ios-fp123-0123456789ab.tar.gz=101 ota-ios-old-13.tar.gz=13 ota-ios-old-14.tar.gz=14 " \
  "$(assets)"
expect "ota-publish fails on a directory without a tarball" \
  "1" "$(PATH="$tmp/bin:$PATH" GH_REPO=owner/repo GITHUB_SHA="$sha" status "$script" ota-publish ios-ota "$tmp/dist")"

# A manual or weekly run that finishes after a newer push must not roll the phone back.
new_stub yes 0
rm "$STUB/assets/T3Code-sideload.ipa"
echo 9 >"$STUB/assets/latest-ios.json"
printf '{"commit": "newer0000"}' >"$STUB/pointer"
echo behind >"$STUB/compare"
expect "ota-publish skips when the live update is from a newer commit" "0" "$(ota_publish)"
expect "and changes nothing on the release" "latest-ios.json=9 " "$(assets)"
echo ahead >"$STUB/compare"
expect "ota-publish publishes when this run is newer" "0" "$(ota_publish)"
expect "and swaps in its pointer" "latest-ios.json=102 ota-ios-fp123-0123456789ab.tar.gz=101 " "$(assets)"

new_stub yes 0
echo newer0000 >"$STUB/tag_sha"
echo behind >"$STUB/compare"
expect "publish skips when the live build is from a newer commit" "0" "$(publish)"
expect "and keeps the live build" "T3Code-sideload.ipa=7 " "$(assets)"
echo diverged >"$STUB/compare"
expect "publish goes ahead when history diverged" "0" "$(publish)"
expect "and swaps in the new build" "T3Code-sideload.ipa=101 " "$(assets)"

expect "an unknown command fails" "2" "$(status "$script" frobnicate)"

if [ "$fails" -eq 0 ]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
