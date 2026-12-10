#!/usr/bin/env bash
# The daily Upstream check, run by .github/workflows/custom-upstream-check.yml. It test-merges
# upstream/main into origin/custom-v2 with `git merge-tree` (no checkout) and:
#   nothing new  exits quietly
#   clean        pushes the merge as sync/upstream-<UTC date>, starts CI and the Mac and Linux
#                builds on it, and opens a draft pull request into custom-v2
#   conflicted   opens or updates the one issue titled "Upstream sync: conflicts"; a later clean or
#                nothing-new run closes it
# It never pushes custom-v2 and merges nothing. Conflicts are resolved by hand with
# scripts/custom/sync-upstream.sh start, as CUSTOM.md says.
# Needs: remotes origin (the fork) and upstream, GH_TOKEN, GITHUB_REPOSITORY, git 2.38+.
set -euo pipefail

base=custom-v2
issue_title="Upstream sync: conflicts"
repo="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to owner/name}"

note() {
  echo "$*"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$*" >>"$GITHUB_STEP_SUMMARY"; fi
}

# The number of the open conflicts issue, or nothing.
conflict_issue() {
  gh issue list --repo "$repo" --state open --search "\"$issue_title\" in:title" \
    --json number,title --jq ".[] | select(.title == \"$issue_title\") | .number" | head -1
}

close_conflict_issue() { # close_conflict_issue <comment>
  local n
  n="$(conflict_issue)"
  if [ -n "$n" ]; then
    gh issue close "$n" --repo "$repo" --comment "$1"
    note "Closed issue #$n."
  fi
}

# The head branch of an open sync pull request into custom-v2, or nothing.
open_sync_pr() {
  gh pr list --repo "$repo" --base "$base" --state open --json headRefName \
    --jq '.[] | select(.headRefName | startswith("sync/upstream-")) | .headRefName' | head -1
}

conflicted() { # conflicted <files> <upstream sha> <custom-v2 sha> <behind>
  local body n
  # shellcheck disable=SC2016 # the backticks are Markdown, not a command
  body="$(
    cat <<EOF
The daily Upstream check on $(date -u +%Y-%m-%d) could not merge \`upstream/main\` into \`$base\` cleanly.

- upstream/main: \`$2\` ($4 commits $base lacks)
- $base: \`$3\`

Conflicted files:

$(sed 's/^/- `/; s/$/`/' <<<"$1")

Resolve them on affinity-vps with \`scripts/custom/sync-upstream.sh start\`, as CUSTOM.md says. The next run that merges cleanly closes this issue.
EOF
  )"
  n="$(conflict_issue)"
  if [ -n "$n" ]; then
    gh issue edit "$n" --repo "$repo" --body "$body" >/dev/null
    note "Conflicts in $(wc -l <<<"$1") files; updated issue #$n."
  else
    gh issue create --repo "$repo" --title "$issue_title" --body "$body"
    note "Conflicts in $(wc -l <<<"$1") files; opened an issue."
  fi
}

clean() { # clean <tree> <upstream sha> <behind>
  local short msg commit branch body existing
  existing="$(open_sync_pr)"
  if [ -n "$existing" ]; then
    note "Upstream merges cleanly, but a sync pull request from $existing is already open. Nothing opened."
    return 0
  fi
  branch="sync/upstream-$(date -u +%Y-%m-%d)"
  if git ls-remote --exit-code --heads origin "$branch" >/dev/null; then
    note "Upstream merges cleanly, but $branch already exists on origin. Nothing opened."
    return 0
  fi

  short="$(git rev-parse --short "$2")"
  # The message sync-upstream.sh start writes, so either way of syncing reads the same.
  msg="chore(sync): merge upstream/main $short into $base"
  commit="$(git commit-tree "$1" -p "origin/$base" -p "$2" -m "$msg")"
  git push --quiet origin "$commit:refs/heads/$branch"

  # A push or pull request made with GITHUB_TOKEN starts no workflow, so start them by hand.
  gh workflow run ci.yml --repo "$repo" --ref "$branch"
  gh workflow run custom-mac-build.yml --repo "$repo" --ref "$branch"

  body="$(
    cat <<EOF
Made by the daily Upstream check: \`upstream/main\` at \`$short\` ($3 commits) merges into \`$base\` with no conflicts.

CI and the Mac and Linux builds were started on \`$branch\`. Run \`scripts/custom/sync-upstream.sh check\` for the React Compiler and release-link checks CI lacks. When CI is green and Ziyad says merge, merge by fast-forward as CUSTOM.md says ("Merging a sync"): \`git push origin $branch:$base\`.
EOF
  )"
  if ! gh pr create --repo "$repo" --base "$base" --head "$branch" --draft --title "$msg" --body "$body"; then
    note "Pushed $branch, but opening the pull request failed. If GitHub refused it, turn on Settings > Actions > General > Workflow permissions > \"Allow GitHub Actions to create and approve pull requests\"."
    return 1
  fi
  note "Upstream merges cleanly: pushed $branch ($commit) and opened a draft pull request."
}

main() {
  git fetch --quiet --no-tags upstream main
  git fetch --quiet --no-tags origin "$base"
  local ours="origin/$base" theirs behind out rc=0
  theirs="$(git rev-parse upstream/main)"
  behind="$(git rev-list --count "$ours..$theirs")"
  if [ "$behind" -eq 0 ]; then
    note "$base already has everything in upstream/main ($(git rev-parse --short "$theirs")). Nothing to do."
    close_conflict_issue "$base now has everything in upstream/main \`$theirs\`."
    return 0
  fi

  # Exit 0: clean, 1: conflicts; anything else is an error. First line: the merged tree.
  out="$(git merge-tree --write-tree --name-only --no-messages "$ours" "$theirs")" || rc=$?
  case "$rc" in
    0)
      clean "$(head -1 <<<"$out")" "$theirs" "$behind"
      close_conflict_issue "upstream/main \`$theirs\` now merges into $base without conflicts."
      ;;
    1) conflicted "$(tail -n +2 <<<"$out" | sed '/^$/d')" "$theirs" "$(git rev-parse "$ours")" "$behind" ;;
    *)
      echo "git merge-tree failed (exit $rc). It needs git 2.38 or newer; this is $(git --version)." >&2
      return "$rc"
      ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main
fi
