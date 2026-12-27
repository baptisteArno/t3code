import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BROWSER_PROFILE_NAME_MAX_LENGTH } from "@t3tools/contracts/browserProfile";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { isElectron } from "~/env";
import {
  getClientSettings,
  getClientSettingsHydratedSnapshot,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  useClientSettings,
} from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentSession } from "~/state/session";

/** Other environments whose agents could drive this app's browser, and whose server lets us offer it. */
const shareableEnvironmentsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const primaryEnvironmentId = get(primaryEnvironmentIdAtom);
  return [...get(environmentPresentations.serverConfigsAtom)].flatMap(([environmentId, config]) =>
    environmentId !== primaryEnvironmentId &&
    config.environment.capabilities.remoteDesktopBrowser &&
    !sessionDeniesScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthTerminalOperateScope,
    )
      ? [environmentId]
      : [],
  );
}).pipe(Atom.withLabel("browser-shareable-environments"));

export function useShareableEnvironments(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(shareableEnvironmentsAtom);
}

export function useSharedBrowserEnvironments(): ReadonlyArray<EnvironmentId> {
  const shared = useClientSettings((settings) => settings.browserSharedEnvironmentIds);
  return useShareableEnvironments().filter((environmentId) => shared.includes(environmentId));
}

export function isBrowserSharedWith(environmentId: EnvironmentId): boolean {
  return (
    isElectron &&
    appAtomRegistry.get(shareableEnvironmentsAtom).includes(environmentId) &&
    getClientSettings().browserSharedEnvironmentIds.includes(environmentId)
  );
}

/** Keeps the desktop app linked to the environments the user lends this browser to. */
export function startBrowserSharing(): () => void {
  let sent = "";
  const share = () => {
    const shareBrowser = window.desktopBridge?.preview?.shareBrowser;
    const id = appAtomRegistry.get(primaryEnvironmentIdAtom);
    if (!shareBrowser || id === null || !getClientSettingsHydratedSnapshot()) return;
    const config = appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(id);
    if (!config) return;
    const label = config.environment.label.trim().slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH).trim();
    const environmentIds = appAtomRegistry
      .get(shareableEnvironmentsAtom)
      .filter((environmentId) => isBrowserSharedWith(environmentId));
    const input = { desktop: { id, label: label || id }, environmentIds };
    const next = JSON.stringify(input);
    if (next === sent) return;
    sent = next;
    void shareBrowser(input).catch(() => {
      sent = "";
    });
  };
  const unsubscribes = [
    appAtomRegistry.subscribe(shareableEnvironmentsAtom, share),
    appAtomRegistry.subscribe(environmentPresentations.serverConfigsAtom, share),
    subscribeClientSettings(share),
    subscribeClientSettingsHydration(share),
  ];
  share();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
