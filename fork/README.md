# Personal fork of T3 Code

Branch `custom-nightly` of `baptisteArno/t3code` is the newest upstream nightly tag plus a short
series of commits. GitHub hosts the source. The Macbook and the home server each serve their own
updates from disk at `http://127.0.0.1:43771`. No release tags, binary uploads to GitHub or transfers
of installers between machines are needed. Apple still notarizes the desktop app and distributes the
iOS app through TestFlight.

## How updates reach the app and the home server

The Macbook writes a generic Nightly feed into the signed app's `app-update.yml`. Cadence polls
`nightly-mac.yml` on that machine. **Update** on desktop or mobile installs the offered version and
asks connected servers to move to it. The NUC reads its own `v<version>/SHA256SUMS` and Linux
archive via `T3CODE_RELEASE_BASE_URL`. Other hosts keep their usual source. Stay on Nightly as the
local mirrors do not publish Stable.

The version stays upstream's (except for `--next` below) so both kinds of server keep the official
version order, and the official iOS app and hosted web app keep talking to them.

## Install the mirrors

Run `fork/install-mirror.sh` once on each machine. Both servers listen on IPv4 loopback only. No
Tailscale route is needed. The Mac uses Homebrew Caddy under launchd and the NUC uses BusyBox httpd
under user systemd. The document roots contain only published files, separate from builds and logs.

- Macbook: the LaunchAgent `com.baptistearno.cadence-mirror` serves `release/feed` in the main
  checkout. Check with `curl -fsS http://127.0.0.1:43771/nightly-mac.yml`. A Mac app still pointing
  to GitHub needs one manual switch. Quit it, unpack the first locally published signed ZIP with
  Archive Utility, replace `/Applications/Cadence (Nightly).app` with that copy and reopen it.
  Editing the installed app's feed file would break its signature.
- NUC: see [Home server](#home-server) for the service and shell settings. Both need the local URL
  before using **Update** with the first local build.
- The initial transition can reuse the previous signed ZIPs, blockmaps and installers by hard-linking
  them into the Mac feed and copying the newest matching manifest last. Seed each corresponding
  Linux directory under `feed/v<version>` with its local archive and verified `SHA256SUMS`.
  Never publish an older manifest over a newer one.

## Rules for fork changes

A client running the official build (the iOS app, app.t3.codes) and a server running the official
build (any host but the home server) must keep working with the fork. So a fork change:

- stores new preferences in client settings (`ClientSettingsSchema`), never in server settings;
- adds to what crosses the wire only optional fields that older peers may omit or ignore; it never
  renames, removes or makes a field required, and adds no RPC method a client depends on;
- adds no database migration, persisted event or projection column: a database that has one refuses
  every official build, so the home server could never go back to upstream;
- leaves the service launcher protocol and the release download code alone.

## Fork commits

`git log --oneline <upstream tag>..custom-nightly` lists them: one commit per divergence from
upstream, each covering every surface it touches. A commit's message says why the fork carries it
and, when it comes from an upstream PR, which one, so a rebase knows when to drop it.

## Adding a change

The T3 project `t3code-fork` exists on the Macbook and the home server, both at
`~/Dev/forks/t3code-fork` with `origin` = `baptisteArno/t3code` and `upstream` = `pingdotgg/t3code`.
`custom-nightly` is the fork's default branch and the source of truth, so a change can start on
either machine. Work in a worktree from `origin/custom-nightly`, never in a project's main checkout:
on the Macbook it is the nightly job's builder and must stay clean on `custom-nightly`. Follow
[Rules for fork changes](#rules-for-fork-changes) and run `vp run check:changed <upstream tag>`.

The history of `custom-nightly` is meant to be rewritten: it exists to show what the fork changes,
one commit per divergence, and nothing else builds on it.

- A new divergence is one new commit.
- A change to an existing one (bringing a web feature to mobile, fixing it, dropping part of it) is
  folded into that commit (`git commit --fixup=<commit>`, then `git rebase -i --autosquash`), and
  the commit message is updated to describe the result.
- `fork/` belongs to the `chore(fork): nightly release` commit only, never to a feature commit.
- Keep `fixup!` commits as they are until you land, and squash them only then. Squashing rewrites
  every commit above the target, so the branch would no longer contain `origin/custom-nightly`,
  and the Changes panel would count the whole series above the target as the branch's own work.

A change is done only once it is on `origin/custom-nightly`; [AGENTS.md](AGENTS.md) holds what that
means for agents. To land a change, fetch, rebase onto `origin/custom-nightly`, then push with a
lease on the commit you rebased onto, so a change landed meanwhile is refused instead of erased:
`git push --force-with-lease=custom-nightly:<that commit> origin HEAD:custom-nightly`. The nightly job
follows a rewritten `origin/custom-nightly` when its own checkout holds nothing unpushed, and stops
otherwise.

A version is released only once, so a landed change ships with the next upstream nightly at the
06:00 run, or at once with `fork/nightly.sh --next`. That run releases the newest upstream nightly's
next build number, `0.1.11-nightly.20261117.4826` on `…4825`: the same form, so clients still read
it as Nightly, and ordered after its base and before upstream's next nightly, which servers then
accept as newer. Only fork builds know that version, so update to it only hosts that run the fork.
If upstream later tags that exact number, the scheduled run finds it released and waits for the
next nightly.

Start a run by hand from a T3 Code thread on the Macbook, not over SSH: its iOS step signs with the
login keychain, which only the GUI session reaches (`errSecInternalComponent` otherwise).

## Nightly release

`fork/nightly.sh` on the Macbook works on the main checkout `~/Dev/forks/t3code-fork`, even when
started from one of its worktrees:

1. Takes an exclusive lock, syncs the source, then skips a version already covered by the Mac
   manifest. A conflict rebasing onto the latest upstream tag exits with code 2.
2. Runs `vp run check:changed <tag> --timeout 3000` in the main checkout while two disposable
   detached worktrees next to it (`t3code-fork-desktop` and `t3code-fork-ios`) build the same
   commit. If checks fail, the script stops unfinished Apple builds before releasing the lock.
   Packaging rewrites package versions and Expo regenerates the native project. Never put
   personal edits in these builders. Each gets the main checkout's private `.env.local`.
3. Builds the arm64 ZIP and blockmap, signs with `T3CODE_MACOS_SIGN_WITHOUT_PASSKEYS=1` and the
   values in `~/.config/t3code-fork/signing.env` (`CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_PATH`,
   `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, never commit it). It reports the time spent submitting
   and waiting for notarization and checks the signature, staple, ZIP digest and embedded feed.
4. Once checks pass, pushes the checked commit with an explicit lease. The NUC fetches it, builds
   and smoke-tests the archive and computes SHA-256 locally while the Apple builds finish.
5. After macOS and Linux pass, the NUC renames its staged directory into place. Only after the
   NUC serves it does the Mac hard-link the versioned assets and atomically replace the manifest.
   Both machines keep three releases. Rerunning after an interruption can reuse a Linux version
   only for the same commit.
6. Exports the iOS archive to TestFlight. An iOS failure exits 4 with the other updates already
   available. After a failed export, check App Store Connect first. If the build is absent, run
   `T3CODE_IOS_BUILD_NUMBER=<logged number> fork/ios-testflight.sh --upload-only` from the iOS
   builder in the Mac GUI session. A successful export removes the archive.

The 06:00 task in T3 Code handles rebase conflicts. If the provider never starts the script, the
Mac's `com.baptistearno.cadence-retry` LaunchAgent runs `--retry` at 06:20 local time in the GUI
session. It checks `release/started` under the same lock, so it skips a job already started today,
including one waiting for conflict resolution. A run counts as started once it has fetched: it
retries a dropped connection for a few minutes, and keeps the Mac awake until it ends. The task also
summarizes the new features, and `release/summarized` holds the last released commit it covered.
Check `~/Library/Logs/com.baptistearno.cadence-retry.log`. A build failure after launch still needs
the normal diagnosis and rerun.

`fork/nightly.sh --no-publish` checks the source and verifies a signed macOS ZIP in
`release/staging-<version>` without pushing, building Linux or iOS, or changing either feed.

## iOS app

`fork/ios-testflight.sh` builds the production variant as `com.baptistearno.t3code`, signed by team
`YJ5SMWX927`, and uploads it to the App Store Connect app **T3 Code (fork)**; TestFlight installs it
on the iPhone. `T3CODE_IOS_TEAM_ID` and `T3CODE_IOS_BUNDLE_ID` (`apps/mobile/app.config.ts`) switch
the app to that team. Xcode's automatic signing, with the API key of the signing env, registers the
App IDs, the App Group and the profiles itself. That key needs the Admin role: Apple's cloud signing
refuses App Manager and Developer keys. The script never relies on the Apple account signed in to
Xcode, whose session Apple expires every few days. `--no-upload` only writes a signed `.ipa` to
`release/ios`.

Lost against the official app, because T3's services only trust apps of T3's team: `app.t3.codes`
links opening the app, in-app passkeys and Sign in with Apple, and OTA updates (the Expo project is
T3's; each change ships as a new TestFlight build). Notifications and Live Activities go through the
[push service](#push-service) instead of the relay, which signs APNs with T3's key.

## Home server

The home server (`nuc`, Linux x64) both builds the Linux archive and runs it.

The Linux builder uses the detached worktree `~/Dev/forks/t3code-fork-linux` and needs the root
`package.json` Node version, `vp`, `cargo`, `patchelf` and `flock`. The Macbook reaches it with `ssh nuc` over Tailscale
(or `T3CODE_FORK_LINUX_BUILDER`). The user unit `t3code-fork-mirror.service` serves
`~/Dev/forks/t3code-fork-linux-releases/feed`.

Set `T3CODE_RELEASE_BASE_URL=http://127.0.0.1:43771` in `~/.t3/service.env` and export it from
`~/.config/nuc-dev/env.sh`. A service restart picks it up and interrupts active turns, so arrange
that restart from outside the service. Use **Update** or `t3 update`. With this loopback URL,
the background check and CLI discover the available version from the local `nightly-linux.yml`.
The NUC replaces it only after verifying that the archive and checksums are available.

The updater does not reinstall the same version. For a manual rollback, use an earlier retained
signed ZIP and `t3 update <exact version> --allow-downgrade` on the NUC. Preflight can refuse an
older server if the database has moved on. To follow upstream again, remove the variable from both
files, restart the service and switch back to an upstream desktop build.

### Push service

T3's relay signs APNs with T3's key, which Apple refuses for this app's bundle. A build that sets
`T3CODE_PUSH_SERVICE_URL` and `T3CODE_PUSH_SERVICE_TOKEN` (in the Macbook checkout's `.env.local`,
copied to both builders alongside the production `.env`) sends
its device and Live Activity registrations to `infra/relay/scripts/push-service.ts` on the home
server instead. That service connects to each listed environment, works out each thread's activity
as the server would publish it to the relay, merges every environment into one Live Activity, and
calls APNs with the fork team's own key. No T3 server is changed; the app
still signs in to T3 Connect, which gates the notification settings.

- Files, all `0600` in `~/.config/t3code-push/`: `config.json` (shape in `push-service.ts`), the
  APNs key `AuthKey_<key id>.p8` (team `YJ5SMWX927`, Sandbox & Production), `app-token` (the same
  value as `T3CODE_PUSH_SERVICE_TOKEN`), and one token per environment from
  `t3 auth session issue --scope orchestration:read --scope orchestration:operate --scope filesystem:read --ttl 365d --label "Push service" --token-only`
  run on that host. Device state lives at the config's `stateFile`, with the last 300 alerts that
  can still be answered.
- Alerts carry the question, command, error or reply in clear text through APNs. The iOS build adds a
  notification service extension, which fetches the image and project icon from the service, and
  buttons, which post the answer back to it. `filesystem:read` is for those images. The service
  answers, approves and snoozes only for an environment with `"allowActions": true` and a token with
  `orchestration:operate`; without it, alerts have no buttons. Whoever holds the app token and an
  alert's action id, which only that alert carries, can act on that alert's thread.
- The Macbook's desktop server must be reachable from the NUC over Tailscale (its network access
  setting); its `wsUrl` is its tailnet address plus `/ws`.
- It runs from a detached worktree `~/Dev/forks/t3code-fork-push` at the released commit, as the user
  unit `t3code-push.service` (`node infra/relay/scripts/push-service.ts --config …`), listening on
  loopback `4460`. `tailscale serve --https=8460` publishes it to the tailnet as
  `T3CODE_PUSH_SERVICE_URL` (`https://nuc.taild38c89.ts.net:8460`).
- The desktop app built with the same two variables reports to the service every 30 s while one of
  its windows has focus and the Mac is unlocked with input in the last 5 minutes. While a desktop
  reported in the last 90 s, Live Activities update without ringing and no notification is sent,
  since the user already sees the change there. A `send_notification` alert marked `timeSensitive`
  still rings: it asks for something to be done on the phone within minutes.
- Logs: `journalctl --user -u t3code-push`. Each delivery logs its APNs status; `BadDeviceToken`
  with a real key means the key is right and the token is stale, `InvalidProviderToken` means the
  key, its id or the team is wrong.
- An environment token expires after its TTL; the service then logs a reconnect every 5 s. Issue a
  new one and restart the unit.

### Rebasing onto upstream

Whoever rebases `custom-nightly` onto a newer upstream nightly, by hand or after `fork/nightly.sh`
stopped on a conflict, reviews every fork commit against what upstream changed since the previous
base, not only the commits that conflict:

- **Drop it** when upstream fixed the bug or shipped the feature, even in another shape that covers
  the same need, or merged the PR its message names: `git rebase --skip`, or drop it from the
  todo list.
- **Adapt it** when upstream added something the commit can reuse (a setting, a helper, a
  component, a rule) or reworked the code it builds on, so the commit now duplicates or works around
  upstream. Rewrite it on upstream's way, smaller where it can be, and update its message.
- Otherwise keep it as is.

`git log --oneline <previous tag>..<new tag> -- $(git show --name-only --format= <fork commit>)`
lists the upstream commits that touched the same files, the first place to look. Name the commits
dropped or adapted, and why, in the reply or PR that reports the rebase.

On a conflict, keep upstream's code and reapply the fork commit's intent on top of it. Then
`git rebase --continue` and rerun `fork/nightly.sh`; its `check:changed` must pass before anything
is published. A nightly rebase that applies cleanly runs unattended and skips this review, so do it
at the next hand rebase or fork change.

## Trade-offs

- In-app passkeys are off: they need this app ID's Apple team in T3's Clerk configuration. Other
  sign-in methods work.
- Switching from the official app needs one manual install, since an app signed by another team
  cannot update into this one.
