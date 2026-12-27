# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- A captain's takeover of a linked thread never moves the thread. It is two records, one on each
  machine, joined by a `claimId`. [One attempt](../../apps/server/src/peer/CaptainClaims.ts): a
  failed takeover is undone once and reported, with no retries or recovery. The thread's user can
  always release it with the captain's machine off or unlinked.
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).

## A desktop lends its browser

A desktop app can let a remote environment's agents drive its native tabs. The remote server keeps
the tab and its automation; [the app dials out](../../apps/desktop/src/preview/RemoteBrowserLinks.ts)
and carries the same debugger stream its own server gets, so nothing listens on the computer.

- **The profile names the computer.** `desktop:<environment id of the app>` decides which app draws
  the tab, so several connected apps never attach the same page. Such a tab never falls back to the
  server's browser, which lacks the sign-ins it was opened for.
- **Tab ids are unique only within a server.** Desktop tabs are keyed by environment too, or one
  server could drive another's.
- **A remote server is not the local user.** A server on the same machine already has the user's
  files, a remote one does not. [`RemoteCdpPolicy`](../../apps/desktop/src/preview/RemoteCdpPolicy.ts)
  is an allowlist for that reason: a debugger can attach to other windows, read files by path, paste
  the clipboard and dump the profile's cookies. It bounds what a server can take away, not where it
  can browse: a lent tab visits any site, and this computer's network, as the user.
- **A link can end for good.** Chromium keeps what a debugger client enabled, so the app undoes it
  when the link drops; otherwise the next cross-site frame waits for a server that never returns.
