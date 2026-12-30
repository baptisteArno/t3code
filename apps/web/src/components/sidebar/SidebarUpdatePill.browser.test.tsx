import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { environmentThreadShells } from "../../state/threads";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { recordUpdateAttempts } from "./updateAttempts";
import type { UpdateEverythingRow } from "./updateEverything.logic";
import type { UnattendedUpdate } from "./useUpdateEverything";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    pendingUpdates: [] as ReadonlyArray<string>,
    run: vi.fn(async (_steps: { unattended?: UnattendedUpdate }) => {}),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
        uncheckedProvidersNote: null,
        pendingUpdates: mocks.pendingUpdates,
        run: mocks.run,
      };
    },
  };
});
vi.mock("../../state/shell", async (importOriginal) => {
  const { make } = await import("effect/reactivity/Atom");
  return {
    ...(await importOriginal<typeof import("../../state/shell")>()),
    allReachableShellsLiveAtom: make(true),
    liveShellEnvironmentIdsAtom: make(new Set(["remote"])),
  };
});
vi.mock("../../state/threads", async (importOriginal) => {
  const { keepAlive, make } = await import("effect/reactivity/Atom");
  const original = await importOriginal<typeof import("../../state/threads")>();
  return {
    ...original,
    environmentThreadShells: {
      ...original.environmentThreadShells,
      threadShellsAtom: keepAlive(make([])),
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install updates automatically", () => {
  it("waits for threads and input to go quiet, then runs once per release", async () => {
    const working = {
      environmentId: "remote",
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      remoteWorking: true,
    };
    const question = { ...working, remoteWorking: false, hasPendingUserInput: true };
    const threads = environmentThreadShells.threadShellsAtom as unknown as Atom.Writable<
      ReadonlyArray<typeof working>
    >;
    appAtomRegistry.set(threads, [working]);
    window.localStorage.removeItem("t3code:update-attempts:v1");
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, installUpdatesWhenIdle: true });
    const downloaded: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.3",
    };
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloaded,
    }));
    using _bridge = stubGlobal("desktopBridge", { downloadUpdate });
    setup({ ...nightlyUpdate([]), status: "downloaded", downloadedVersion: "0.0.50-nightly.2" });
    mocks.pendingUpdates = ["app:0.0.50-nightly.2", "remote:0.0.50-nightly.2"];
    mocks.run.mockClear();
    try {
      using _timers = fakeTimers();
      await using _screen = await render(
        <AppAtomRegistryProvider>
          <SidebarUpdatePill />
        </AppAtomRegistryProvider>,
      );
      const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

      await settle(120_000);
      appAtomRegistry.set(threads, [question]);
      await settle(120_000);
      expect(mocks.run).not.toHaveBeenCalled();

      appAtomRegistry.set(threads, []);
      await settle(30_000);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      await settle(45_000);
      expect(mocks.run).not.toHaveBeenCalled();

      // The server restarts and fails, then a thread starts before the app's own restart.
      const app = "app:0.0.50-nightly.2";
      const server = "remote:0.0.50-nightly.2";
      const remote = [EnvironmentId.make("remote")];
      mocks.run.mockImplementationOnce(async ({ unattended }) => {
        expect(unattended?.mayRestart(remote)).toBe(true);
        recordUpdateAttempts([server]);
        appAtomRegistry.set(threads, [working]);
        expect(unattended?.mayRestart([])).toBe(false);
        appAtomRegistry.set(threads, []);
      });
      await settle(20_000);
      expect(mocks.run).toHaveBeenCalledTimes(1);

      // The next quiet minute retries the app alone, then leaves the release be.
      await settle(61_000);
      expect(mocks.run).toHaveBeenCalledTimes(2);
      const { attempted } = mocks.run.mock.lastCall![0].unattended!;
      expect([attempted.has(server), attempted.has(app)]).toEqual([true, false]);
      await settle(300_000);
      expect(mocks.run).toHaveBeenCalledTimes(2);

      // A machine that comes back behind does not bring the app's attempted release along.
      mocks.pendingUpdates = [app, "laptop:0.0.50-nightly.2"];
      mocks.notify();
      await settle(0);
      await settle(61_000);
      expect(mocks.run).toHaveBeenCalledTimes(3);
      expect(mocks.run.mock.lastCall![0].unattended!.attempted.has(app)).toBe(true);

      // A release still to download is fetched first, and installed after another quiet minute.
      mocks.pendingUpdates = ["app:0.0.50-nightly.3"];
      mocks.update = { ...nightlyUpdate([]), availableVersion: "0.0.50-nightly.3" };
      mocks.notify();
      await settle(0);
      await settle(61_000);
      expect(downloadUpdate).toHaveBeenCalledOnce();
      expect(mocks.run).toHaveBeenCalledTimes(3);
      mocks.update = downloaded;
      mocks.notify();
      await settle(0);
      await settle(61_000);
      expect(mocks.run).toHaveBeenCalledTimes(4);
    } finally {
      mocks.pendingUpdates = [];
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    }
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 6],
    ["the manual update notice and Update everything", "manual", 7],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
