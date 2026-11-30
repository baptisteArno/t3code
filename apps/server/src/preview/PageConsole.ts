import type { PreviewAutomationConsoleEntry } from "@t3tools/contracts/previewAutomation";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import * as Function from "effect/Function";
import type { CDPSession } from "playwright-core";

import { withoutDataPayload } from "./ServerBrowserPage.ts";

/**
 * Reading `console.*` calls takes `Runtime.enable`, and while it is on Chromium serializes each
 * logged value where the page can see it: anti-bot scripts log an error and watch its stack get
 * formatted. So only a page on a private network, such as a dev server, has its calls read.
 */
export const readsConsole = (url: string) => {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  if (protocol === "file:") return true;
  return (protocol === "http:" || protocol === "https:") && isPrivateNetworkHost(hostname);
};

interface RemoteObject {
  readonly type: string;
  readonly subtype?: string;
  readonly value?: unknown;
  readonly unserializableValue?: string;
  readonly description?: string;
  readonly preview?: {
    readonly properties: ReadonlyArray<{ readonly name: string; readonly value?: string }>;
  };
}

const arrayText = (
  properties: ReadonlyArray<{ readonly name: string; readonly value?: string }>,
) => {
  const tokens: Array<string> = [];
  let last = -1;
  const items = properties
    .map(({ name, value }) => ({ index: Number(name), value }))
    .filter(({ index }) => Number.isInteger(index) && index >= 0)
    .toSorted((a, b) => a.index - b.index);
  for (const { index, value } of items) {
    const holes = index - last - 1;
    if (holes === 1) tokens.push("empty");
    else if (holes > 1) tokens.push(`empty x ${holes}`);
    tokens.push(String(value));
    last = index;
  }
  return `[${tokens.join(", ")}]`;
};

/** Renders a logged value as Playwright's console text did. */
export const remoteObjectText = (object: RemoteObject): string => {
  if (object.type === "undefined") return "undefined";
  if ("value" in object) return String(object.value);
  if (object.unserializableValue) return object.unserializableValue;
  if (object.description === "Object" && object.preview) {
    return `{${object.preview.properties.map(({ name, value }) => `${name}: ${value}`).join(", ")}}`;
  }
  if (object.subtype === "array" && object.preview) return arrayText(object.preview.properties);
  return object.description ?? "";
};

/**
 * Chromium's own log entries quote `data:` URLs whole, as in a blocked navigation or a CSP
 * violation. Everything after the first one goes, since Chromium accepts any type and a payload
 * can hold any character. What a page logs itself is its own text, like anything else it shows.
 */
const DATA_URL = /(?<![a-z\d])data:[^,;]*[,;][\s\S]*/i;

/**
 * Collects a page's console on the server's own CDP session. Browser log entries, such as failed
 * loads, never need `Runtime.enable`; `console.*` calls are read only while `readsConsole` holds.
 */
export async function installPageConsole(
  cdp: CDPSession,
  url: string,
  push: (entry: Pick<PreviewAutomationConsoleEntry, "level" | "text">) => void,
) {
  let releasing = false;
  cdp.on("Runtime.consoleAPICalled", (event) => {
    // Chromium replays its stored messages on enable; those of a gone document have no context.
    if (event.executionContextId === 0) return;
    push({
      level: event.type,
      text: event.args.map(remoteObjectText).join(" ").slice(0, 2_000),
    });
    // Logged objects stay alive in the "console" group until released; only their text is kept.
    if (releasing) return;
    releasing = true;
    void cdp
      .send("Runtime.releaseObjectGroup", { objectGroup: "console" })
      .catch(Function.constVoid)
      .finally(() => {
        releasing = false;
      });
  });
  cdp.on("Log.entryAdded", ({ entry }) => {
    for (const { objectId } of entry.args ?? []) {
      if (objectId) void cdp.send("Runtime.releaseObject", { objectId }).catch(Function.constVoid);
    }
    if (entry.source === "worker") return;
    push({
      level: entry.level,
      text: entry.text.replace(DATA_URL, withoutDataPayload).slice(0, 2_000),
    });
  });
  await cdp.send("Log.enable");

  let reading: boolean | undefined;
  let settled = Promise.resolve();
  const read = (next: boolean) => {
    if (reading !== next) {
      reading = next;
      // Commands on one session run in order, so the latest settles after any earlier one.
      settled = cdp
        .send(next ? "Runtime.enable" : "Runtime.disable")
        .then(Function.constVoid, Function.constVoid);
    }
    return settled;
  };
  const follow = (next: string) => read(readsConsole(next));
  // A navigation to another site starts a renderer that takes the session's state as it stands,
  // so a change sent while it is under way can land after the new page's first scripts. The
  // server settles its own navigations first; one the page starts is caught as early as it shows.
  const { frameTree } = await cdp.send("Page.getFrameTree");
  cdp.on("Page.frameRequestedNavigation", (event) => {
    if (event.frameId === frameTree.frame.id) void follow(event.url);
  });
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (!frame.parentId) void follow(frame.url);
  });
  await cdp.send("Page.enable");
  // A desktop tab's debugger is shared and may still have Runtime on from an earlier connection.
  await follow(url);
  return { navigating: follow };
}

export type PageConsole = Awaited<ReturnType<typeof installPageConsole>>;
