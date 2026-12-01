import type { DeviceHostSummary } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { agentDeviceQuickStart, resolveHostId } from "./handlers.ts";

const device = {
  hostId: "local",
  id: "ABCD-1234",
  platform: "ios" as const,
  name: "iPhone 17 Pro",
  version: "iOS 27.0",
  booted: true,
  physical: false,
};

const hosts = [
  { id: "local", label: "This machine" },
  { id: "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d", label: "oliverMac" },
  { id: "mini-1", label: "Mac mini" },
  { id: "mini-2", label: "Mac mini" },
].map((host): DeviceHostSummary => ({
  ...host,
  kind: host.id === "local" ? "local" : "ssh",
  platforms: [],
  hubInstalled: true,
  agentDeviceInstalled: true,
}));

describe("device tool helpers", () => {
  it.effect("resolves a host by exact id or case-insensitive label", () =>
    Effect.gen(function* () {
      const mac = "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d";
      expect(yield* resolveHostId(hosts, undefined)).toBeUndefined();
      expect(yield* resolveHostId([...hosts, { ...hosts[1]!, label: "local" }], "local")).toBe(
        "local",
      );
      expect(yield* resolveHostId(hosts, mac)).toBe(mac);
      expect(yield* resolveHostId(hosts, "olivermac")).toBe(mac);
    }),
  );
  it("tells a subagent to leave its parent's cloud device running", () => {
    const command = "/state/device/targets/t3-a/agent-device";
    const parent = "[Design review](t3-thread://parent)";
    for (const host of [{ kind: "eas" as const }, { kind: "simlock" as const }]) {
      expect(agentDeviceQuickStart(device, [], command, host, "darwin")).toContain(
        `call device_close with hostId ${device.hostId} and deviceId ${device.id} and shutdown: true when you are done.`,
      );
      const shared = agentDeviceQuickStart(device, [], command, host, "darwin", parent);
      expect(shared).toContain(
        `it stays open in ${parent}: when you are done, call device_close with hostId ${device.hostId} and deviceId ${device.id} and no shutdown`,
      );
      expect(shared).not.toContain("shutdown: true");
    }
  });
});
