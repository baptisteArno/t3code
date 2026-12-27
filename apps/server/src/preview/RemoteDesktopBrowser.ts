// A desktop app on another computer lends its browser to this environment's agents: it dials in
// here, and its socket carries the same NDJSON the app's own server exchanges over bootstrap fds.
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BrowserProfileName } from "@t3tools/contracts/browserProfile";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";

const ROUTE = "/api/preview/desktop-browser";
/** Blank lines, which NDJSON skips, tell each end that the other still answers. */
const HEARTBEAT_INTERVAL = "15 seconds";
const SILENCE_TIMEOUT = "45 seconds";

/** An upload's line takes minutes on a slow link, and only complete frames show we still answer. */
const FRAME_BYTES = 256 * 1024;
const encoder = new TextEncoder();

const decodeDesktop = Schema.decodeUnknownOption(
  Schema.Struct({ id: EnvironmentId.check(Schema.isMaxLength(56)), label: BrowserProfileName }),
);

const makeHandler = Effect.fnUntraced(function* (
  channel: DesktopBrowserChannel.DesktopBrowserChannel["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const query = Option.getOrUndefined(requestUrl(request))?.searchParams;
  const desktop = decodeDesktop({ id: query?.get("desktopId"), label: query?.get("label") });
  if (request.headers.upgrade?.toLowerCase() !== "websocket" || Option.isNone(desktop)) {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const session = yield* authenticateMediaRequest(AuthTerminalOperateScope);
  const sessions = yield* SessionStore.SessionStore;
  return yield* Effect.gen(function* () {
    const socket = yield* request.upgrade;
    const pull = yield* Socket.readerBytes(socket);
    const writer = yield* socket.writer;
    // Whole lines take turns, or a heartbeat could land inside one.
    const lines = yield* Semaphore.make(1);
    let unfinished = false;
    const writeLine = Effect.fnUntraced(function* (line: string) {
      // An interrupted write left half a line, which would swallow this one.
      const bytes = encoder.encode(unfinished ? `\n${line}` : line);
      unfinished = true;
      for (let start = 0; start < bytes.length; start += FRAME_BYTES)
        yield* writer.write(bytes.subarray(start, start + FRAME_BYTES));
      unfinished = false;
    }, lines.withPermits(1));
    const input = Stream.fromPull(Effect.succeed(pull.pipe(Effect.timeout(SILENCE_TIMEOUT))));
    yield* Effect.raceAllFirst([
      channel.connectRemote(desktop.value, input, writeLine),
      writeLine("\n").pipe(Effect.repeat(Schedule.spaced(HEARTBEAT_INTERVAL))),
      sessions.awaitInvalidation(session.sessionId, session.proofKeyThumbprint),
    ]).pipe(Effect.ignoreCause);
    return HttpServerResponse.empty();
  }).pipe(Effect.scoped);
});

// Requests only see the server's shared services, so the channel is taken while the layer builds.
export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
    yield* router.add("GET", ROUTE, makeHandler(channel));
  }),
);
