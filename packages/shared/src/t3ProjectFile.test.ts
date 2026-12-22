import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { parseT3ProjectFile, T3ProjectFileFromJson } from "./t3ProjectFile.ts";

const decodeJson = Schema.decodeUnknownSync(T3ProjectFileFromJson);

describe("T3ProjectFileFromJson", () => {
  it("decodes lenient JSONC with comments and trailing commas", () => {
    const decoded = decodeJson(`{
      // team scripts
      "iconPath": "assets/logo.svg",
      "scripts": [
        { "name": "Dev", "command": "pnpm dev", "stopOnSettle": true, },
      ],
    }`);

    expect(decoded.iconPath).toBe("assets/logo.svg");
    expect(decoded.scripts?.[0]).toEqual({ name: "Dev", command: "pnpm dev", stopOnSettle: true });
  });
});
it("keeps the rest of the file when its diff section is malformed", () => {
  const scripts = [{ name: "Dev", command: "vp run dev" }];
  expect(
    parseT3ProjectFile(JSON.stringify({ scripts, diff: { hiddenFiles: [42], sort: "x" } })),
  ).toEqual({ scripts, diff: { hiddenFiles: [], sort: {} } });
  expect(parseT3ProjectFile(JSON.stringify({ scripts, diff: "x" }))).toEqual({
    scripts,
    diff: {},
  });
});
