import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  isT3CodeUpdateDismissed,
  planT3CodeUpdate,
  providersToUpdate,
  type T3CodeUpdateEnvironment,
} from "./t3CodeUpdate";

const mac = EnvironmentId.make("mac");
const server = EnvironmentId.make("home-server");

function outdated(
  instanceId: string,
  driver = "codex",
  updateCommand = "npm i -g codex",
  canUpdate = true,
) {
  return {
    instanceId,
    driver,
    enabled: true,
    checkedAt: "2026-01-01T00:00:00.000Z",
    installed: true,
    availability: "available",
    versionAdvisory: {
      status: "behind_latest",
      canUpdate,
      latestVersion: "2.0.0",
      updateCommand,
    },
  } as unknown as ServerProvider;
}

function environment(
  environmentId: EnvironmentId,
  fields: {
    readonly label: string;
    readonly serverVersion: string;
    readonly desktop?: boolean;
    readonly pending?: string;
    readonly canMaintain?: boolean;
    readonly providers?: ReadonlyArray<ServerProvider>;
  },
): T3CodeUpdateEnvironment {
  const capabilities = fields.desktop
    ? { serverSelfUpdate: "desktop-managed" as const, desktopAppUpdate: true }
    : { serverSelfUpdate: "boot-service" as const };
  return {
    environmentId,
    canMaintain: fields.canMaintain ?? true,
    canManageProviders: true,
    config: {
      environment: { label: fields.label, serverVersion: fields.serverVersion, capabilities },
      providers: fields.providers ?? [],
      ...(fields.pending === undefined ? {} : { desktopAppUpdateVersion: fields.pending }),
    },
  };
}

describe("planT3CodeUpdate", () => {
  it("installs the desktop app's update and moves servers behind it to that version", () => {
    expect(
      planT3CodeUpdate([
        environment(mac, {
          label: "Mac",
          serverVersion: "0.1.11-nightly.20261203.100",
          desktop: true,
          pending: "0.1.11-nightly.20261204.101",
        }),
        environment(server, { label: "Home server", serverVersion: "0.1.11-nightly.20261203.100" }),
      ]),
    ).toEqual({
      targetVersion: "0.1.11-nightly.20261204.101",
      machines: [
        {
          environmentId: mac,
          label: "Mac",
          targetVersion: "0.1.11-nightly.20261204.101",
          desktopApp: true,
          providers: [],
        },
        {
          environmentId: server,
          label: "Home server",
          targetVersion: "0.1.11-nightly.20261204.101",
          desktopApp: false,
          providers: [],
        },
      ],
    });
  });

  it("catches a server up with a desktop app that already updated", () => {
    expect(
      planT3CodeUpdate([
        environment(mac, { label: "Mac", serverVersion: "1.3.0", desktop: true }),
        environment(server, { label: "Home server", serverVersion: "1.2.0" }),
      ])?.machines.map((machine) => machine.label),
    ).toEqual(["Home server"]);
    const host = environment(server, { label: "Home server", serverVersion: "1.2.0" });
    expect(
      planT3CodeUpdate([
        environment(mac, { label: "Mac", serverVersion: "1.3.0", desktop: true }),
        {
          ...host,
          config: {
            ...host.config,
            refusedUpdates: [{ targetVersion: "1.3.0", reason: "old launcher" }],
          },
        },
      ]),
    ).toBeNull();
  });

  it("offers nothing without a T3 Code release, even with outdated providers", () => {
    expect(
      planT3CodeUpdate([environment(server, { label: "Home server", serverVersion: "1.2.0" })]),
    ).toBeNull();
    expect(
      planT3CodeUpdate([
        environment(mac, { label: "Mac", serverVersion: "1.3.0", desktop: true }),
        environment(server, {
          label: "Home server",
          serverVersion: "1.3.0",
          providers: [outdated("codex")],
        }),
      ]),
    ).toBeNull();
  });

  it("updates outdated providers on every machine along with a release", () => {
    expect(
      planT3CodeUpdate([
        environment(mac, { label: "Mac", serverVersion: "1.2.0", desktop: true, pending: "1.3.0" }),
        environment(server, {
          label: "Home server",
          serverVersion: "1.3.0",
          providers: [outdated("codex")],
        }),
      ])?.machines.find((machine) => machine.environmentId === server),
    ).toMatchObject({ targetVersion: null, providers: [{ instanceId: "codex" }] });
  });

  it("leaves out machines this device may not maintain and servers on another track", () => {
    expect(
      planT3CodeUpdate([
        environment(mac, {
          label: "Mac",
          serverVersion: "1.2.0",
          desktop: true,
          pending: "1.3.0",
          canMaintain: false,
        }),
        environment(server, { label: "Home server", serverVersion: "1.3.0-nightly.20261203.1" }),
      ]),
    ).toBeNull();
  });
});

describe("providersToUpdate", () => {
  it("updates a driver once, and leaves one with diverging install commands to settings", () => {
    expect(
      providersToUpdate([
        outdated("codex"),
        outdated("codex-work"),
        outdated("claude", "claudeAgent", "npm i -g claude"),
        outdated("claude-brew", "claudeAgent", "brew upgrade claude"),
      ]).map((provider) => provider.instanceId),
    ).toEqual(["codex"]);
  });

  it("leaves a driver to settings when one of its outdated instances updates by hand", () => {
    expect(
      providersToUpdate([
        outdated("codex"),
        outdated("codex-manual", "codex", "npm i -g codex", false),
      ]),
    ).toEqual([]);
  });
});

describe("isT3CodeUpdateDismissed", () => {
  const plan = (targetVersion: string) => ({ targetVersion, machines: [] });
  it("hides the dismissed release and older ones, and shows a newer one", () => {
    expect(isT3CodeUpdateDismissed(plan("1.3.0"), null)).toBe(false);
    expect(isT3CodeUpdateDismissed(plan("1.3.0"), "1.3.0")).toBe(true);
    expect(isT3CodeUpdateDismissed(plan("1.2.0"), "1.3.0")).toBe(true);
    expect(isT3CodeUpdateDismissed(plan("1.4.0"), "1.3.0")).toBe(false);
  });
});
