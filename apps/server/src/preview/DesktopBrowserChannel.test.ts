import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";

it.effect("protects unknown desktop visibility until an explicit hidden report arrives", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = { threadId: "thread-1", tabId: "tab-1" };
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));

      expect(channel.isShown(key)).toBe(true);
      yield* send({ type: "attached", ...key });
      yield* channel.awaitAttached(key, "5 seconds");
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "recording", ...key, recording: true });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-1" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-1" }, "5 seconds");
      expect(channel.isShown(key)).toBe(false);
      expect(channel.isRecording(key)).toBe(true);

      const shown = yield* channel.awaitShown(key, "5 seconds").pipe(Effect.forkChild);
      yield* send({ type: "shown", ...key, shown: true });
      expect(yield* Fiber.join(shown)).toBe(true);
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "detached", ...key });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-3" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-3" }, "5 seconds");
      expect(channel.isShown(key)).toBe(true);
      expect(channel.isRecording(key)).toBe(false);
    }).pipe(
      Effect.provideServiceEffect(
        DesktopBrowserChannel.DesktopBrowserChannel,
        DesktopBrowserChannel.makeFromInput(Stream.fromQueue(input), () => Effect.void),
      ),
    );
  }),
);

it.effect("a remote desktop that reconnects replaces its old link and gives its tabs back", () =>
  Effect.gen(function* () {
    const desktop = { id: "mac", label: "Macbook" };
    const key = { threadId: "thread-1", tabId: "tab-1", desktopId: desktop.id };
    const attached = new TextEncoder().encode(
      `${JSON.stringify({ type: "attached", threadId: key.threadId, tabId: key.tabId })}\n`,
    );
    const channel = yield* DesktopBrowserChannel.makeFromInput(Stream.never, () => Effect.void);
    const changes = yield* Queue.unbounded<string>();
    yield* channel.attached.pipe(
      Stream.runForEach((change) => Queue.offer(changes, `attached ${change.desktopId}`)),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* channel.detached.pipe(
      Stream.runForEach((change) => Queue.offer(changes, `detached ${change.desktopId}`)),
      Effect.forkScoped({ startImmediately: true }),
    );
    const connect = Effect.gen(function* () {
      const input = yield* Queue.unbounded<Uint8Array>();
      const link = yield* channel
        .connectRemote(desktop, Stream.fromQueue(input), () => Effect.void)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Queue.offer(input, attached);
      return { input, link };
    });

    const first = yield* connect;
    expect(yield* Queue.take(changes)).toBe("attached mac");
    // The same ids on this server's own desktop are another tab.
    expect(yield* channel.isAttached({ threadId: key.threadId, tabId: key.tabId })).toBe(false);

    const second = yield* connect;
    yield* Fiber.join(first.link);
    expect(yield* Queue.take(changes)).toBe("detached mac");
    expect(yield* Queue.take(changes)).toBe("attached mac");
    expect(yield* channel.isAttached(key)).toBe(true);
    expect(channel.remoteDesktops()).toEqual([desktop]);

    yield* Queue.shutdown(second.input);
    yield* Fiber.await(second.link);
    expect(yield* Queue.take(changes)).toBe("detached mac");
    expect(channel.remoteDesktops()).toEqual([]);
  }),
);
