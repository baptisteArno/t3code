#!/bin/bash
# Rebase the fork onto the newest upstream nightly, build the signed macOS app
# here and the linux-x64 server archive on the home server, both with that
# nightly's exact version, and publish each on its own machine.
# See fork/README.md. macOS only; bash 3.2 compatible.
#
#   fork/nightly.sh               release the newest upstream nightly if the fork lacks it
#   fork/nightly.sh --no-publish  build and verify, publish nothing
#   fork/nightly.sh --next        release now, as the newest upstream nightly's next build number
#
# Exit codes: 0 released or already up to date, 2 rebase stopped on a conflict,
# 3 checkout not ready (wrong branch, dirty tree, rebase in progress), 4 released but the
# TestFlight upload failed, other: failure.
set -euo pipefail

BRANCH=custom-nightly
SIGNING_ENV="${T3CODE_FORK_SIGNING_ENV:-$HOME/.config/t3code-fork/signing.env}"
LINUX_BUILDER="${T3CODE_FORK_LINUX_BUILDER:-nuc}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
feed_url=http://127.0.0.1:43771

publish=1
next=0
retry=0
for arg in "$@"; do
  case "$arg" in
    --no-publish) publish=0 ;;
    --next) next=1 ;;
    --retry) retry=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 64 ;;
  esac
done

# Always the main checkout (the builder), even when started from one of its worktrees.
root="$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")"
cd "$root"
# Each line carries its time, so a slow step (Apple's notarization, say) shows in the log.
log() { printf '[fork-nightly] %s %s\n' "$(date +%H:%M:%S)" "$*"; }

# The 06:20 LaunchAgent backs up a missed 06:00 provider turn. The lock also covers manual runs.
mkdir -p release
today="$(date +%Y%m%d)"
if [ "$retry" = 1 ] && [ "$(cat release/started 2>/dev/null || true)" = "$today" ]; then
  log "Today's nightly already started."
  exit 0
fi
if [ "${T3_FORK_LOCKED:-}" != "$root" ]; then
  export T3_FORK_LOCKED="$root"
  # A sleeping Mac would drop the connections of an unattended run.
  exec caffeinate -i lockf -k -t 0 "$root/release/nightly.lock" /bin/bash "$root/fork/nightly.sh" "$@"
fi

git_dir="$(git rev-parse --git-dir)"
if [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ]; then
  log "A rebase is in progress: resolve it, run 'git rebase --continue', then rerun."
  exit 3
fi
if [ "$(git branch --show-current)" != "$BRANCH" ]; then
  log "Check out $BRANCH first."
  exit 3
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  log "Tracked files have uncommitted changes; commit or stash them first."
  exit 3
fi

# The fork's release tags reuse upstream's names on fork commits; only upstream's may exist locally.
git config remote.origin.tagOpt --no-tags
export GIT_SSH_COMMAND="ssh -o ConnectTimeout=20 -o ServerAliveInterval=15"
fetch() {
  local try
  for try in 1 2 3 4 5; do
    if git fetch --quiet "$@"; then return 0; fi
    log "Fetch $try of 5 failed."
    sleep $((try * 15))
  done
  return 1
}
fetch --force --tags upstream
fetch --no-tags origin
# Only now: a run the network stopped leaves the day to the 06:20 retry.
if [ "$publish" = 1 ] && [ "$next" = 0 ]; then echo "$today" >release/started; fi
# origin/custom-nightly is the source of truth: changes land there from any machine.
remote="origin/$BRANCH"
if git rev-parse --verify --quiet "$remote" >/dev/null; then
  if git merge-base --is-ancestor HEAD "$remote"; then
    git merge --quiet --ff-only "$remote"
  # Origin's history may be rewritten (fork/README.md); a HEAD origin once held has nothing unpushed.
  elif git reflog show --format=%H "$remote" | grep -Fx "$(git rev-parse HEAD)" >/dev/null; then
    log "$remote was rewritten; resetting $BRANCH to it."
    git reset --quiet --hard "$remote"
  # A rerun after this script rebased the branch finds the tip of $remote in its reflog, not its history.
  elif ! git merge-base --is-ancestor "$remote" HEAD &&
    ! git reflog show --format=%H "$BRANCH" | grep -Fx "$(git rev-parse "$remote")" >/dev/null; then
    log "$BRANCH and $remote have diverged: rebase the local commits onto $remote, then rerun."
    exit 3
  fi
fi
tag="$(git tag -l 'v*-nightly.*' | awk -F'nightly.' '{print $2" "$0}' | sort -V | tail -1 | cut -d' ' -f2)"
[ -n "$tag" ] || { log "No upstream nightly tag found."; exit 1; }
version="${tag#v}"
nightly_pattern='^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$'
[[ "$version" =~ $nightly_pattern ]] || { log "Invalid upstream tag $tag."; exit 1; }
# Only the manifest at the mirror root commits a release. A stopped build can be retried.
mirror="$root/release/feed"
mkdir -p "$mirror"
current=""
if [ -f "$mirror/nightly-mac.yml" ]; then
  current="$(sed -n 's/^version: //p' "$mirror/nightly-mac.yml")"
  [[ "$current" =~ $nightly_pattern ]] || exit 1
fi
if [ "$next" = 1 ]; then
  if [ "${current%.*}" = "${version%.*}" ] && [ "${current##*.}" -gt "${version##*.}" ]; then
    version="$current"
  fi
  version="${version%.*}.$((${version##*.} + 1))"
fi
if [ "$publish" = 1 ] && [ -n "$current" ] &&
  [ "$(printf '%s\n' "$current" "$version" | sort -V | tail -1)" = "$current" ]; then
  curl -fsS "$feed_url/nightly-mac.yml" | cmp - "$mirror/nightly-mac.yml"
  log "Already released $current."
  exit 0
fi

if git merge-base --is-ancestor "$tag" HEAD; then
  log "Already based on $tag."
else
  log "Rebasing $BRANCH onto $tag."
  if ! git rebase --quiet "$tag"; then
    log "CONFLICT while rebasing onto $tag. Resolve it (see fork/README.md), run 'git rebase --continue', then rerun."
    exit 2
  fi
fi

commit="$(git rev-parse HEAD)"
lease="$(git rev-parse "$remote")"
TMPDIR="$(cd "${TMPDIR:-/tmp}" && pwd -P)/"
export TMPDIR
work="$(mktemp -d)"
out="$root/release/staging-$version"
ios_build="$(date -u +%Y%m%d%H%M)"
ios="$root-ios"
mac="$root-desktop"
checking=0
cleanup() {
  if [ "$checking" = 1 ]; then cancel_builds; fi
  wait
  rm -rf "$work"
  # A failed check or platform build must not leave a multi-GB orphan archive.
  if [ "$publish" = 1 ] || [ "$checking" = 1 ]; then rm -rf "$out"; fi
  if [ -n "${ios_pid:-}" ] && [ ! -f "$root/release/$version/nightly-mac.yml" ]; then
    rm -rf "$ios/release/ios/$ios_build.xcarchive"
  fi
}

cancel_builds() {
  local pid deadline groups=""
  for pid in $(jobs -pr); do
    [ "$pid" = "${mac_pid:-}" ] || [ "$pid" = "${ios_pid:-}" ] || continue
    log "Checks did not pass. Stopping build group $pid."
    kill -TERM -- "-$pid" 2>/dev/null || true
    groups="$groups $pid"
  done
  # A shell can exit before the packager has stopped its own children and released its lock.
  deadline=$((SECONDS + 10))
  for pid in $groups; do
    while kill -0 -- "-$pid" 2>/dev/null; do
      if [ "$SECONDS" -ge "$deadline" ]; then
        kill -KILL -- "-$pid" 2>/dev/null || true
        break
      fi
      sleep 0.1
    done
  done
}
trap cleanup EXIT

# Packaging temporarily rewrites package versions. Expo regenerates the native project.
# Only these dedicated, detached worktrees may be cleaned.
prepare_builder() {
  if [ ! -d "$1" ]; then git worktree add --quiet --detach "$1" "$commit"; fi
  cd "$1"
  [ -f .git ] && [ "$(git rev-parse --path-format=absolute --git-common-dir)" = "$root/.git" ] &&
    [ -z "$(git branch --show-current)" ] || { log "Unexpected builder $1."; exit 3; }
  git checkout --quiet --force --detach "$commit"
  git clean -qffdx -e node_modules -e target -e /release
  cp .env.example .env
  if [ -f "$root/.env.local" ]; then cp -p "$root/.env.local" .env.local; fi
  vp i >/dev/null
}

check_fork() {
  log "Checking the fork against $tag."
  vp i >/dev/null
  (cd apps/web && pnpm exec playwright install chromium >/dev/null)
  vp run check:changed "$tag" --timeout 3000
  [ "$(git rev-parse HEAD)" = "$commit" ]
  git diff --quiet HEAD
  log "Checks passed in ${SECONDS}s."
}

build_mac() {
  prepare_builder "$mac"
  set -a
  # shellcheck disable=SC1090
  . "$SIGNING_ENV"
  set +a
  export APPLE_API_KEY="$APPLE_API_KEY_PATH"
  export T3CODE_MACOS_SIGN_WITHOUT_PASSKEYS=1
  export T3CODE_DESKTOP_UPDATE_FEED="$feed_url"
  rm -rf "$out"
  log "Building, signing and notarizing $version."
  # electron-notarize parses both output streams as JSON. Time submit --wait out of band.
  cat >"$work/xcrun" <<'EOF'
#!/bin/bash
if [ "$1" != notarytool ] || [ "$2" != submit ]; then exec /usr/bin/xcrun "$@"; fi
/usr/bin/xcrun "$@"
status=$?
echo "$SECONDS" >"${0%/*}/notary-seconds"
exit "$status"
EOF
  chmod +x "$work/xcrun"
  PATH="$work:$PATH" vp run dist:desktop:artifact --platform mac --target zip --arch arm64 \
    --build-version "$version" --signed --output-dir "$out"
  if [ -f "$work/notary-seconds" ]; then
    log "Apple notarization (upload and wait) took $(cat "$work/notary-seconds")s."
  fi
  feed="$out/nightly-mac.yml"
  zip="T3-Code-$version-arm64.zip"
  grep -Fx "version: $version" "$feed"
  grep -Fx "path: $zip" "$feed"
  [ -s "$out/$zip.blockmap" ]
  grep -Fx "sha512: $(openssl dgst -sha512 -binary "$out/$zip" | openssl base64 -A)" "$feed"
  ditto -x -k "$out/$zip" "$work"
  app="$work/Cadence (Nightly).app"
  codesign --verify --deep --strict "$app"
  spctl --assess --type execute "$app"
  xcrun stapler validate "$app" >/dev/null
  config="$app/Contents/Resources/app-update.yml"
  grep -Fx "provider: generic" "$config"
  grep -Fx "url: $feed_url" "$config"
  grep -Fx "channel: nightly" "$config"
  log "Verified macOS signature, notarization and feed in ${SECONDS}s."
}

build_ios() {
  prepare_builder "$ios"
  export T3CODE_IOS_BUILD_NUMBER="$ios_build"
  fork/ios-testflight.sh --archive-only
  log "iOS archive ready in ${SECONDS}s."
}

linux() {
  ssh -o BatchMode=yes "$LINUX_BUILDER" bash -s -- "$1" "$commit" "$version" <fork/linux-cli-archive.sh
}

[ -f "$SIGNING_ENV" ] || { log "Missing signing env $SIGNING_ENV."; exit 1; }
log "Building $version from $commit."
checking=1
# Job control gives each build its own process group, including the tools it starts.
set -m
build_mac & mac_pid=$!
if [ "$publish" = 1 ]; then
  [ ! -e "$ios/release/ios/$ios_build.xcarchive" ] || { log "iOS build $ios_build already exists."; exit 1; }
  build_ios & ios_pid=$!
fi
set +m
check_fork
checking=0

if [ "$publish" = 0 ]; then
  wait "$mac_pid"
  log "Verified $out without publishing."
  exit 0
fi

# Start the NUC as soon as the checked source is available, while Apple is still signing.
git push --quiet --force-with-lease="$BRANCH:$lease" origin "$commit:refs/heads/$BRANCH"
linux build & linux_pid=$!
wait "$mac_pid"
wait "$linux_pid"

# The Mac advertises this version only after the NUC can serve the matching archive.
linux publish
release="$root/release/$version"
if [ -d "$release" ]; then mv "$release" "$work/interrupted"; fi
mv "$out" "$release"
for file in "$release"/*.zip "$release"/*.blockmap; do
  ln -f "$file" "$mirror/"
  curl -fsSI "$feed_url/${file##*/}" >/dev/null
done
cp "$release/nightly-mac.yml" "$root/release/next.yml"
mv -f "$root/release/next.yml" "$mirror/nightly-mac.yml"
curl -fsS "$feed_url/nightly-mac.yml" | cmp - "$mirror/nightly-mac.yml"
log "Released $version locally in ${SECONDS}s."

# Retain the current and two previous installers, including their differential blockmaps.
printf '%s\n' "$root"/release/[0-9]*-nightly.* | sort -Vr | tail -n +4 | while read -r old; do
  [[ "${old##*/}" =~ $nightly_pattern ]] || continue
  rm -f "$mirror"/T3-Code-"${old##*/}"-arm64.*
  rm -rf "$old"
done

# As before, iOS failure cannot withhold the desktop and server release.
if ! wait "$ios_pid"; then log "iOS archive failed; $version is released."; exit 4; fi
T3CODE_IOS_BUILD_NUMBER="$ios_build" "$ios/fork/ios-testflight.sh" --upload-only ||
  { log "Retry build $ios_build with --upload-only in $ios; $version is released."; exit 4; }
log "Released $version at $feed_url/nightly-mac.yml and sent iOS $ios_build to TestFlight in ${SECONDS}s."
