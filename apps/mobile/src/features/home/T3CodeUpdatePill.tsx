import { useAtom, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import {
  isAtomCommandOutcomeUnknown,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { Toast } from "../../components/ui/Toast";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { canMaintainEnvironment } from "../settings/environment-maintenance";
import {
  isT3CodeUpdateDismissed,
  planT3CodeUpdate,
  type T3CodeUpdateMachine,
  type T3CodeUpdatePlan,
} from "./t3CodeUpdate";

const t3CodeUpdatePlanAtom = Atom.make((get) => {
  const configs = get(environmentServerConfigsAtom);
  const next = planT3CodeUpdate(
    get(connectedEnvironmentIdsAtom).flatMap((environmentId) => {
      const config = configs.get(environmentId);
      if (config === undefined) return [];
      const session = get(environmentSession.sessionStateAtom(environmentId));
      const canMaintain =
        !AsyncResult.isFailure(session) &&
        canMaintainEnvironment(get(environmentSession.sessionStateValueAtom(environmentId)), true);
      const canManageProviders = sessionHasScope(session, AuthProvidersManageScope);
      return [{ environmentId, config, canMaintain, canManageProviders }];
    }),
  );
  // Configs change with every provider status push; the plan rarely does.
  const previous = Option.getOrNull(get.self<T3CodeUpdatePlan | null>());
  return previous !== null && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}).pipe(Atom.withLabel("mobile:t3code-update-plan"));

// Android renders Home twice, and the layout can move the list to a sidebar mid-run.
const t3CodeUpdateRunningAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:t3code-update-running"),
);

const t3CodeUpdateOfferAtom = Atom.make((get) => {
  const plan = get(t3CodeUpdatePlanAtom);
  const preferences = get(mobilePreferencesAtom);
  // Until preferences load it is unknown what was dismissed, so nothing shows rather than flashing.
  if (plan === null || !AsyncResult.isSuccess(preferences)) return null;
  const dismissed = preferences.value.dismissedT3CodeUpdateVersion ?? null;
  return isT3CodeUpdateDismissed(plan, dismissed) ? null : plan;
}).pipe(Atom.withLabel("mobile:t3code-update-offer"));

export const t3CodeUpdateShownAtom = Atom.make(
  (get) => get(t3CodeUpdateOfferAtom) !== null || get(t3CodeUpdateRunningAtom),
).pipe(Atom.withLabel("mobile:t3code-update-shown"));

/** The desktop app's update button, offered in the bottom notice slot while a release waits. */
export function T3CodeUpdatePill(props: {
  readonly onCollapsedHeightChange: (height: number) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const offered = useAtomValue(t3CodeUpdateOfferAtom);
  const [running, setRunning] = useAtom(t3CodeUpdateRunningAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const updateServer = useAtomCommand(serverEnvironment.updateServer);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider);

  if (offered === null && !running) return null;
  const list = (items: ReadonlyArray<string>) => formatConjunctionList(items, locale, messages);
  const joinLabels = (machines: ReadonlyArray<T3CodeUpdateMachine>) =>
    list(machines.map((machine) => machine.label));

  async function updateMachine(machine: T3CodeUpdateMachine): Promise<ReadonlyArray<string>> {
    const failures: string[] = [];
    const fail = (subject: string, reason: string | null) =>
      failures.push(reason ? `${subject}: ${reason}` : subject);
    let unconfirmed = false;
    const failCommand = (subject: string, result: AsyncResult.Failure<unknown, unknown>) => {
      if (isAtomCommandOutcomeUnknown(result)) {
        if (unconfirmed) return;
        unconfirmed = true;
        fail(machine.label, messages(ENVIRONMENT_REQUEST_INTERRUPTED));
        return;
      }
      const cause = squashAtomCommandFailure(result);
      fail(
        subject,
        cause instanceof Error ? (errorDisplayMessage(cause, messages) ?? cause.message) : null,
      );
    };
    // Providers first: the server update restarts the process that runs them.
    await Promise.all(
      machine.providers.map(async (provider) => {
        const subject = `${machine.label} · ${provider.name}`;
        const result = await updateProvider({
          environmentId: machine.environmentId,
          input: { provider: provider.driver, instanceId: provider.instanceId },
        });
        if (AsyncResult.isFailure(result)) return failCommand(subject, result);
        // The call answers once the install ends, whatever its outcome.
        const state = result.value.providers.find(
          (entry) => entry.instanceId === provider.instanceId,
        )?.updateState;
        if (state?.status !== "succeeded") {
          fail(subject, state?.message ?? gt`Provider update did not finish.`);
        }
      }),
    );
    if (machine.targetVersion === null || unconfirmed) return failures;
    // Restarting would cut short an install started elsewhere, such as from Settings.
    const busy = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(machine.environmentId)
      ?.providers.some(
        (provider) =>
          provider.updateState?.status === "queued" || provider.updateState?.status === "running",
      );
    if (busy) {
      fail(machine.label, gt`A provider is still updating. Try again once it finishes.`);
      return failures;
    }
    const result = await updateServer({
      environmentId: machine.environmentId,
      input: { targetVersion: machine.targetVersion },
    });
    if (AsyncResult.isFailure(result)) failCommand(machine.label, result);
    return failures;
  }

  async function runUpdate(confirmed: T3CodeUpdatePlan) {
    if (appAtomRegistry.get(t3CodeUpdateRunningAtom)) return;
    setRunning(true);
    const result = await settlePromise(async () =>
      (await Promise.all(confirmed.machines.map(updateMachine))).flat(),
    );
    setRunning(false);
    const failures = AsyncResult.isSuccess(result)
      ? result.value
      : [gt`The update could not be completed. Try again.`];
    if (failures.length > 0) {
      Dialog.alert(gt`Some updates failed`, failures.join("\n\n"));
    }
  }

  function confirmUpdate(confirmed: T3CodeUpdatePlan) {
    const restarting = confirmed.machines.filter((machine) => machine.targetVersion !== null);
    const desktop = joinLabels(restarting.filter((machine) => machine.desktopApp));
    const servers = joinLabels(restarting.filter((machine) => !machine.desktopApp));
    const restarts =
      desktop && servers
        ? gt`The desktop app on ${{ desktop }} closes and relaunches, and ${{ product: "T3 Code" }} restarts on ${{ servers }}. Running threads may be interrupted.`
        : desktop
          ? gt`The desktop app on ${{ desktop }} closes and relaunches. Running threads may be interrupted.`
          : gt`${{ product: "T3 Code" }} restarts on ${{ servers }}. Running threads may be interrupted.`;
    const providers = list(
      confirmed.machines.flatMap((machine) =>
        machine.providers.map((provider) => `${provider.name} (${machine.label})`),
      ),
    );
    Dialog.confirm({
      title: gt`Update ${{ product: "T3 Code" }} to ${{ version: confirmed.targetVersion }}?`,
      message: providers ? `${restarts}\n\n${gt`Also updates ${{ providers }}.`}` : restarts,
      confirmText: gt({ context: "verb, install an update" })`Update`,
      onConfirm: () => void runUpdate(confirmed),
    });
  }

  return running || offered === null ? (
    <Toast
      message={gt`Updating ${{ product: "T3 Code" }}…`}
      singleLine
      busy
      onCollapsedHeightChange={props.onCollapsedHeightChange}
    />
  ) : (
    <Toast
      key={offered.targetVersion}
      message={gt`${{ product: "T3 Code" }} update available`}
      icon="arrow.up.circle"
      description={`${offered.targetVersion} · ${joinLabels(
        offered.machines.filter((machine) => machine.targetVersion !== null),
      )}`}
      action={{
        label: gt({ context: "verb, install an update" })`Update`,
        onPress: () => confirmUpdate(offered),
      }}
      dismissMode="swipe"
      onCollapsedHeightChange={props.onCollapsedHeightChange}
      onDismiss={() =>
        void savePreferences({
          transform: () => ({ dismissedT3CodeUpdateVersion: offered.targetVersion }),
        })
      }
    />
  );
}
