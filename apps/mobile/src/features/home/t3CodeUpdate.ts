import { canUpdateProvider, isProviderUpdateActive } from "@t3tools/client-runtime/provider-update";
import { supportsServerUpdate } from "@t3tools/client-runtime/update-servers";
import { providerUpdateTargets } from "@t3tools/client-runtime/provider-update-all";
import { refusedUpdateReason } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import { managedUpdatesDenial } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";

export interface T3CodeUpdateEnvironment {
  readonly environmentId: EnvironmentId;
  readonly config: Pick<
    ServerConfig,
    "managedPolicy" | "desktopAppUpdateVersion" | "refusedUpdates" | "providers"
  > & {
    readonly environment: Pick<ServerConfig["environment"], "label" | "serverVersion"> & {
      readonly capabilities: Pick<
        ExecutionEnvironmentCapabilities,
        "serverSelfUpdate" | "desktopAppUpdate"
      >;
    };
  };
  readonly canMaintain: boolean;
  readonly canManageProviders: boolean;
}

export interface T3CodeUpdateProvider {
  readonly driver: ServerProvider["driver"];
  readonly instanceId: ServerProvider["instanceId"];
  readonly name: string;
}

export interface T3CodeUpdateMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Null when only this machine's providers update. */
  readonly targetVersion: string | null;
  readonly desktopApp: boolean;
  readonly providers: ReadonlyArray<T3CodeUpdateProvider>;
}

export interface T3CodeUpdatePlan {
  readonly targetVersion: string;
  readonly machines: ReadonlyArray<T3CodeUpdateMachine>;
}

/**
 * One update per driver, as the desktop app runs them: instances of a driver share its install,
 * and a second concurrent update of it is refused. A driver with an outdated instance this cannot
 * update, or instances updating through different commands, is left to provider settings.
 */
export function providersToUpdate(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<T3CodeUpdateProvider> {
  const blocked = new Set(
    providers
      .filter(
        (provider) =>
          provider.enabled &&
          provider.versionAdvisory?.status === "behind_latest" &&
          (!provider.installed ||
            provider.availability === "unavailable" ||
            provider.versionAdvisory.latestVersion === null ||
            !canUpdateProvider(provider) ||
            isProviderUpdateActive(provider)),
      )
      .map((provider) => provider.driver),
  );
  return providerUpdateTargets(providers.filter((provider) => !blocked.has(provider.driver))).map(
    (provider) => ({
      driver: provider.driver,
      instanceId: provider.instanceId,
      name: provider.displayName ?? provider.driver,
    }),
  );
}

/**
 * The desktop app's update button, seen from a phone: the app installs what its own feed found,
 * every server behind that version moves to it, and outdated providers update first.
 */
export function planT3CodeUpdate(
  environments: ReadonlyArray<T3CodeUpdateEnvironment>,
): T3CodeUpdatePlan | null {
  let targetVersion: string | null = null;
  for (const { config } of environments) {
    const capabilities = config.environment.capabilities;
    if (
      capabilities.serverSelfUpdate !== "desktop-managed" ||
      capabilities.desktopAppUpdate !== true
    ) {
      continue;
    }
    const version = config.desktopAppUpdateVersion ?? config.environment.serverVersion;
    if (targetVersion === null || compareSemverVersions(version, targetVersion) > 0) {
      targetVersion = version;
    }
  }
  if (targetVersion === null) return null;
  const target = targetVersion;

  const machines = environments.flatMap(
    ({ environmentId, config, canMaintain, canManageProviders }): T3CodeUpdateMachine[] => {
      const capabilities = config.environment.capabilities;
      const version = config.environment.serverVersion;
      const updatable =
        canMaintain &&
        supportsServerUpdate(capabilities) &&
        managedUpdatesDenial(config.managedPolicy) === undefined;
      const machineTarget = !updatable
        ? null
        : capabilities.serverSelfUpdate === "desktop-managed"
          ? (config.desktopAppUpdateVersion ?? null)
          : cliReleaseChannelOf(version) === cliReleaseChannelOf(target) &&
              compareSemverVersions(version, target) < 0 &&
              refusedUpdateReason(config, target) === null
            ? target
            : null;
      const providers = canManageProviders ? providersToUpdate(config.providers) : [];
      return machineTarget === null && providers.length === 0
        ? []
        : [
            {
              environmentId,
              label: config.environment.label,
              targetVersion: machineTarget,
              desktopApp: capabilities.serverSelfUpdate === "desktop-managed",
              providers,
            },
          ];
    },
  );
  // Like the desktop button, only a T3 Code release offers the run; providers ride along.
  return machines.some((machine) => machine.targetVersion !== null)
    ? { targetVersion: target, machines }
    : null;
}

/** A newer release shows the notice again after an older one was dismissed. */
export function isT3CodeUpdateDismissed(plan: T3CodeUpdatePlan, dismissed: string | null) {
  return dismissed !== null && compareSemverVersions(plan.targetVersion, dismissed) <= 0;
}
