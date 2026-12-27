// Lends this app's browser to agents of other environments. Each link is one WebSocket this app
// dials, so a computer behind NAT needs no open port, and closing it takes the browser back.
import type { DesktopSharedBrowserInput } from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";
import * as LoopbackTunnel from "./LoopbackTunnel.ts";

const TUNNEL_PATH = /\/api\/preview\/tunnel$/;
const LINK_PATH = "/api/preview/desktop-browser";
const RECONNECT_DELAY = "5 seconds";
/** Blank lines, which NDJSON skips, tell each end that the other still answers. */
const HEARTBEAT = new TextEncoder().encode("\n");
const HEARTBEAT_INTERVAL = "15 seconds";
const SILENCE_TIMEOUT = "45 seconds";
/** A screenshot's line can outgrow the server's frame limit, and NDJSON needs no line per frame. */
const FRAME_BYTES = 256 * 1024;

const inFrames = (line: Uint8Array) =>
  Array.from({ length: Math.ceil(line.length / FRAME_BYTES) }, (_, index) =>
    line.subarray(index * FRAME_BYTES, (index + 1) * FRAME_BYTES),
  );

export class RemoteBrowserLinks extends Context.Service<
  RemoteBrowserLinks,
  {
    /** Links exactly these environments and drops every other link. */
    readonly share: (input: DesktopSharedBrowserInput) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/preview/RemoteBrowserLinks") {}

const make = Effect.gen(function* () {
  const browserHost = yield* DesktopBrowserHost.DesktopBrowserHost;
  const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
  const scope = yield* Effect.scope;
  const sharing = yield* Semaphore.make(1);
  const links = new Map<string, { readonly label: string; readonly fiber: Fiber.Fiber<void> }>();

  const connect = Effect.fn("RemoteBrowserLinks.connect")(function* (
    environmentId: string,
    desktop: DesktopSharedBrowserInput["desktop"],
  ) {
    const tunnelUrl = yield* tunnel.requestAccess(environmentId);
    if (tunnelUrl === null) return;
    const url = new URL(tunnelUrl);
    url.pathname = url.pathname.replace(TUNNEL_PATH, LINK_PATH);
    url.searchParams.set("desktopId", desktop.id);
    url.searchParams.set("label", desktop.label);
    const { pull, writer } = yield* LoopbackTunnel.openWebSocket(url);
    const receive = Stream.fromPull(
      Effect.succeed(pull.pipe(Effect.timeout(SILENCE_TIMEOUT))),
    ).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => browserHost.handleRemoteCommandLine(environmentId, line)),
    );
    const send = browserHost.remoteEvents(environmentId).pipe(
      Stream.merge(
        Stream.fromSchedule(Schedule.spaced(HEARTBEAT_INTERVAL)).pipe(Stream.as(HEARTBEAT)),
      ),
      // Split after the merge, or a heartbeat could land inside a line.
      Stream.flatMap((line) => Stream.fromIterable(inFrames(line))),
      Stream.runForEach(writer.write),
    );
    yield* Effect.raceFirst(receive, send);
  }, Effect.scoped);

  const share: RemoteBrowserLinks["Service"]["share"] = Effect.fn("RemoteBrowserLinks.share")(
    function* ({ desktop, environmentIds }) {
      const wanted = new Set<string>(environmentIds);
      for (const [environmentId, link] of links) {
        if (wanted.has(environmentId) && link.label === desktop.label) continue;
        links.delete(environmentId);
        yield* Fiber.interrupt(link.fiber);
      }
      for (const environmentId of wanted) {
        if (links.has(environmentId)) continue;
        const fiber = yield* connect(environmentId, desktop).pipe(
          Effect.ignoreCause,
          Effect.andThen(Effect.sleep(RECONNECT_DELAY)),
          Effect.forever,
          Effect.forkIn(scope),
        );
        links.set(environmentId, { label: desktop.label, fiber });
      }
    },
    sharing.withPermits(1),
  );

  return RemoteBrowserLinks.of({ share });
});

export const layer = Layer.effect(RemoteBrowserLinks, make);
