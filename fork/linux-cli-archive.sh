#!/bin/bash
# Build the fork's linux-x64 server archive (t3-<version>-linux-x64.tar.gz) from a pushed commit,
# replaying the per-target steps of upstream's release workflows. See fork/README.md.
# Runs on the home server (Linux x64); fork/nightly.sh pipes it there over SSH:
#
#   ssh nuc bash -s -- <build|publish> <commit> <version> < fork/linux-cli-archive.sh
#
# Only the version and commit cross the wire. The archive stays on this disk.
set -euo pipefail

# Read whole before running: the script arrives on stdin, which no build step may consume.
main() {
  local node_bin
  exec </dev/null
  [ "$#" -eq 3 ] || exit 64
  action="$1"
  commit="$2"
  version="$3"
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || exit 64
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$ ]] || exit 64
  checkout="$HOME/Dev/forks/t3code-fork"
  builder="$HOME/Dev/forks/t3code-fork-linux"
  releases="$HOME/Dev/forks/t3code-fork-linux-releases"
  export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.local/share/vite-plus/bin:$PATH"
  log() { printf '[fork-linux] %s %s\n' "$(date +%H:%M:%S)" "$*" >&2; }

  [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || { log "Run this on a Linux x64 host."; exit 1; }
  mkdir -p "$releases/feed"
  exec 9>"$releases/build.lock"
  flock -n 9 || { log "Another Linux build is running."; exit 3; }
  out="$releases/staging-$version"
  live="$releases/feed/v$version"
  name="t3-$version-linux-x64.tar.gz"
  if [ -d "$live" ]; then
    # SSH may have disconnected after the rename but before the Mac received confirmation.
    [ "$(cat "$live/commit")" = "$commit" ] || { log "Version already used by another commit."; exit 1; }
    (cd "$live" && sha256sum -c SHA256SUMS)
  elif [ "$action" = publish ]; then
    [ "$(cat "$out/commit")" = "$commit" ]
    (cd "$out" && sha256sum -c SHA256SUMS)
    mv -T "$out" "$live"
  elif [ "$action" != build ]; then
    exit 64
  fi
  if [ -d "$live" ]; then
    url="http://127.0.0.1:43771/v$version"
    curl -fsS "$url/SHA256SUMS" | cmp - "$live/SHA256SUMS"
    curl -fsSI "$url/$name" >/dev/null
    if [ "$action" != publish ]; then return; fi
    if [ -f "$releases/feed/nightly-linux.yml" ]; then
      current="$(sed -n 's/^version: //p' "$releases/feed/nightly-linux.yml")"
      [ "$(printf '%s\n' "$current" "$version" | sort -V | tail -1)" = "$version" ] ||
        { log "Refusing to replace a newer release."; exit 1; }
    fi
    printf 'version: %s\n' "$version" >"$releases/next.yml"
    mv -f "$releases/next.yml" "$releases/feed/nightly-linux.yml"
    curl -fsS http://127.0.0.1:43771/nightly-linux.yml | cmp - "$releases/feed/nightly-linux.yml"
    printf '%s\n' "$releases"/feed/v[0-9]*-nightly.* | sort -Vr | tail -n +4 | while read -r old; do
      rm -rf "$old"
    done
    log "Serving $version locally."
    return
  fi
  for tool in git node vp cargo patchelf; do
    command -v "$tool" >/dev/null || { log "Missing $tool (see fork/README.md)."; exit 1; }
  done

  # T3 also fetches in this checkout. Only download the checked commit so we never race its ref updates.
  git -C "$checkout" fetch --quiet --no-tags --no-write-fetch-head --refmap= origin "$commit"
  git -C "$checkout" cat-file -e "$commit^{commit}" || { log "Commit $commit is not on origin."; exit 1; }
  if [ ! -d "$builder" ]; then
    git -C "$checkout" worktree add --quiet --detach "$builder" "$commit"
  fi
  cd "$builder"
  git checkout --quiet --force --detach "$commit"
  # Dependencies and the Rust build cache survive; every other untracked or ignored file goes.
  git clean --quiet -ffdx -e node_modules -e target
  [ "$(git rev-parse HEAD)" = "$(git rev-parse "$commit^{commit}")" ] || { log "Checkout is not $commit."; exit 1; }

  log "Building the linux-x64 server archive of $version from $(git rev-parse --short HEAD)."
  # Public T3 Connect identifiers of the production deployment, as fork/nightly.sh uses.
  cp .env.example .env
  # Keep the root build runtime when vp pack enters apps/server. The NUC's node shim
  # would otherwise pick Node 24 from the server's runtime range, too old for --build-sea.
  node_bin="$(node -p 'require("node:path").dirname(process.execPath)')"
  export PATH="$node_bin:$PATH"
  vp i >&2
  node scripts/update-release-package-versions.ts "$version" >&2
  vp run build:desktop:bundle >&2
  brand=production
  if [[ "$version" =~ -nightly\.[0-9]{8}\.[0-9]+$ ]]; then brand=nightly; fi
  node scripts/apply-web-brand-assets.ts "$brand" apps/server/dist/client >&2

  vp run build:resource-monitor >&2
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  mkdir -p "$work/resource-monitor/linux-x64"
  cp native/resource-monitor/target/release/t3-resource-monitor "$work/resource-monitor/linux-x64/"

  # A target build embeds the exact engines.node release instead of this host's Node.
  node apps/server/scripts/cli.ts build-exe --target linux-x64 >&2
  rm -rf "$out"
  mkdir -p "$out"
  node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$version" \
    --resource-monitor-dir "$work/resource-monitor" --output-dir "$out" >&2
  archive="$out/$name"
  [ -f "$archive" ] || { log "No $archive was produced."; exit 1; }
  node scripts/smoke-cli-archive.ts --archive "$archive" --expect-version "$version" >&2
  (cd "$out" && sha256sum "$name" >SHA256SUMS)
  echo "$commit" >"$out/commit"
  log "Built and smoke-tested $version in ${SECONDS}s."
}
main "$@"
