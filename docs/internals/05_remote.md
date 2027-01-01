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
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).

## Web previews frame a per-port listener

Web clients frame a previewed loopback port through a
[direct preview listener](../../apps/server/src/preview/previewDirectListener.ts): one origin per
previewed port, the page at its own root.

- **Never a path prefix on the environment origin.** It breaks absolute paths, client routers, and
  HMR sockets, and it would run the dev page's script beside the environment's session (SECURITY.md
  class 8).
- **Cookies span ports.** The listener strips T3's cookies before forwarding and drops app cookies
  that reuse their names; the cross-origin cookie guard in `EnvironmentAuth` must stay. A one-use
  enter ticket buys a cookie token of its own audience, and neither works as the other.
- **Tailscale routes it did not create are never touched.** It publishes only on a free HTTPS port of
  this machine's own MagicDNS name, records what it published in the state directory, and removes
  a route only while it still proxies to that listener (on close, or on the next start after a
  crash).
