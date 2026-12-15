import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  shouldSkipAgentOnAdvance,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListRowItem as SharedThreadListRowItem,
  type ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import {
  effectiveSnoozed,
  resolveSnoozePresets,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { mSource, msg, part as gtPart, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type ThreadListRowItem = SharedThreadListRowItem<PendingNewTask>;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-thread" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-settled-shelf"
  );
}

export function resolveThreadListSnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  // By content: each machine decodes its own copy of settings that are mostly the same.
  const bySettings = new Map<string, ReadonlyArray<SnoozePreset>>();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      const key = JSON.stringify(settings ?? null);
      let presets = bySettings.get(key);
      if (!presets) {
        presets = resolveSnoozePresets(date, settings ? { presets: settings } : {}, resolve);
        bySettings.set(key, presets);
      }
      return [environmentId, presets];
    }),
  );
}

export function threadListShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListRowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: ThreadListVariant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * The first queued thread other than the one being left that is still queued; null when none is
 * left.
 */
export function resolveNextThreadAfterSend<
  Thread extends Pick<EnvironmentThreadShell, "environmentId" | "id">,
>(input: {
  readonly nextThreadQueue: ReadonlyArray<Thread>;
  readonly leavingThreadKey: string;
  readonly loadedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly isQueued: (thread: Thread) => boolean;
}): Thread | null {
  return (
    input.nextThreadQueue.find(
      (thread) =>
        `${thread.environmentId}:${thread.id}` !== input.leavingThreadKey &&
        // Without its server config, a thread's snooze and settle state is unknown.
        input.loadedEnvironmentIds.has(thread.environmentId) &&
        input.isQueued(thread),
    ) ?? null
  );
}

/**
 * Whether a thread still belongs in the next-thread queue by its current shell. A list covered by
 * a thread screen stops rendering, so its queue can hold threads parked or started since.
 */
export function isStillQueued(
  shell: EnvironmentThreadShell | null,
  input: { readonly now: string; readonly queuedThreadKeys: ReadonlySet<string> },
): boolean {
  if (shell === null || shell.archivedAt !== null) return false;
  if (effectiveSnoozed(shell, { now: input.now })) return false;
  // The list keeps a settled thread with a message waiting to send among active threads.
  if (
    shell.settledOverride === "settled" &&
    !input.queuedThreadKeys.has(`${shell.environmentId}:${shell.id}`)
  ) {
    return false;
  }
  return !isThreadWorking(shell) && !shouldSkipAgentOnAdvance(shell);
}
