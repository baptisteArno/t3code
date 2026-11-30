// oxlint-disable effecttsgo/node-builtin-import -- Serves the probed pages from a real local server.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { chromium, type Browser, type CDPSession, type Page } from "patchright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { installPageConsole, readsConsole, remoteObjectText } from "./PageConsole.ts";

describe("readsConsole", () => {
  it.each([
    "http://localhost:5173/",
    "http://127.0.0.1:3000/app",
    "http://[::1]:8080/",
    "http://192.168.1.20/",
    "https://studio.local/",
    "https://nuc.tail1234.ts.net/",
    "file:///tmp/index.html",
  ])("reads a page on this machine or its network: %s", (url) => {
    expect(readsConsole(url)).toBe(true);
  });

  it.each([
    "https://www.leboncoin.fr/",
    "http://8.8.8.8/",
    "about:blank",
    "data:text/html,<p>",
    "not a url",
  ])("leaves anything else alone: %s", (url) => {
    expect(readsConsole(url)).toBe(false);
  });
});

describe("remoteObjectText", () => {
  it("renders logged values as Playwright did", () => {
    expect(remoteObjectText({ type: "string", value: "hi" })).toBe("hi");
    expect(remoteObjectText({ type: "number", value: 1 })).toBe("1");
    expect(remoteObjectText({ type: "undefined" })).toBe("undefined");
    expect(remoteObjectText({ type: "object", subtype: "null", value: null })).toBe("null");
    expect(remoteObjectText({ type: "number", unserializableValue: "-0" })).toBe("-0");
    expect(
      remoteObjectText({
        type: "object",
        description: "Object",
        preview: { properties: [{ name: "a", value: "1" }] },
      }),
    ).toBe("{a: 1}");
    expect(
      remoteObjectText({
        type: "object",
        subtype: "array",
        description: "Array(5)",
        preview: {
          properties: [
            { name: "0", value: "1" },
            { name: "2", value: "3" },
            { name: "4", value: "5" },
            { name: "length", value: "5" },
          ],
        },
      }),
    ).toBe("[1, empty, 3, empty, 5]");
    expect(remoteObjectText({ type: "function", description: "() => 1" })).toBe("() => 1");
  });
});

// The check deviceandbrowserinfo.com runs: serializing a logged error reads its stack, which
// calls `Error.prepareStackTrace` only while a debugger has `Runtime.enable` on.
const PROBE_PAGE = `<img src="/missing.png"><script>
  window.hits = 0;
  const original = Error.prepareStackTrace;
  Error.prepareStackTrace = function () { hits++; return original; };
  console.log(new Error(""));
  Error.prepareStackTrace = original;
  console.log("hello", 1, { a: 1 }, [1, , 3]);
</script>`;

type ConsoleEntry = { readonly level: string; readonly text: string };

describe("installPageConsole", () => {
  let server: NodeHttp.Server;
  let origin: (host: string) => string;
  let browser: Browser;
  let page: Page;
  let cdp: CDPSession;
  let entries: Array<ConsoleEntry>;
  let arrived: (entry: ConsoleEntry) => boolean;
  let entryArrived: PromiseWithResolvers<ConsoleEntry>;
  let pageConsole: Awaited<ReturnType<typeof installPageConsole>>;

  const awaitEntry = (match: (entry: ConsoleEntry) => boolean) => {
    entryArrived = Promise.withResolvers();
    arrived = match;
    const existing = entries.find(match);
    if (existing) entryArrived.resolve(existing);
    return entryArrived.promise;
  };

  const visit = async (url: string) => {
    entries.length = 0;
    await pageConsole.navigating(url);
    await page.goto(url);
  };

  const hits = async () => {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "hits",
      returnByValue: true,
    });
    return result.value as number;
  };

  beforeAll(async () => {
    server = NodeHttp.createServer((request, response) => {
      if (request.url !== "/") {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(PROBE_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    origin = (host) => `http://${host}:${port}/`;
    browser = await chromium.launch({
      headless: true,
      args: ["--host-resolver-rules=MAP public.example 127.0.0.1"],
    });
    page = await browser.newPage();
    cdp = await page.context().newCDPSession(page);
    entries = [];
    arrived = () => false;
    entryArrived = Promise.withResolvers();
    pageConsole = await installPageConsole(cdp, page.url(), (entry) => {
      entries.push(entry);
      if (arrived(entry)) entryArrived.resolve(entry);
    });
  });

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it("reads a local page's console calls, previews included", async () => {
    const hello = awaitEntry((entry) => entry.text.startsWith("hello"));
    await visit(origin("127.0.0.1"));
    expect((await hello).text).toBe("hello 1 {a: 1} [1, empty, 3]");
    // The probe sees the debugger here, which is what keeps it off public pages.
    expect(await hits()).toBe(1);
  });

  it("keeps Runtime off a public page left for from a local one, so its probe finds no debugger", async () => {
    await visit(origin("127.0.0.1"));
    const failedLoad = awaitEntry((entry) => entry.text.includes("404"));
    await visit(origin("public.example"));
    expect(await hits()).toBe(0);
    // Browser log entries still arrive; they need no Runtime.
    expect((await failedLoad).level).toBe("error");
    expect(entries.map((entry) => entry.text)).not.toContainEqual(expect.stringMatching(/^hello/));
    await page.reload();
    expect(await hits()).toBe(0);
  });

  it("reads the console again once the tab is back on a local page", async () => {
    await visit(origin("public.example"));
    const hello = awaitEntry((entry) => entry.text.startsWith("hello"));
    await visit(origin("localhost"));
    // The new site's renderer may run its first script before Runtime is on again; Chromium
    // then replays the message, without object previews.
    expect((await hello).text).toMatch(/^hello 1 (\{a: 1\} \[1, empty, 3\]|Object Array\(3\))$/);
  });
});
