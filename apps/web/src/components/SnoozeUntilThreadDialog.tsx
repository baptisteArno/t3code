import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { canSnoozeUntilThread } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { useContext, useEffect, useEffectEvent, useState } from "react";
import { create } from "zustand";

import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "~/state/peerLinks";
import { snoozeTargetEnvironmentsAtom } from "~/state/snoozeTargets";

import { threadLinkMatcher } from "@t3tools/client-runtime/thread-link-picker";
import { Command, CommandInput, CommandItem, CommandList } from "./ui/command";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";
import { PickerRowContent } from "./ui/picker-row-content";

type Request = {
  readonly waiting: ScopedThreadRef;
  readonly resolve: (target: ScopedThreadRef | null) => void;
};
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/** Asks which thread `waiting` should stay snoozed until; null when the user backs out. */
export function requestSnoozeTargetThread(
  waiting: ScopedThreadRef,
): Promise<ScopedThreadRef | null> {
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) => useRequest.setState({ request: { waiting, resolve } }));
}

function finish(target: ScopedThreadRef | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  request?.resolve(target);
}

export function SnoozeUntilThreadDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending picker promise with null when the dialog host unmounts
  useEffect(() => () => finish(null), []);
  return request ? <SnoozeUntilThreadDialog waiting={request.waiting} /> : null;
}

function SnoozeUntilThreadDialog({ waiting }: { waiting: ScopedThreadRef }) {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const targetEnvironments = useAtomValue(snoozeTargetEnvironmentsAtom(waiting.environmentId));
  const offersLinks = useAtomValue(offersLinkedEnvironmentsAtom(waiting.environmentId));
  const registry = useContext(RegistryContext);
  const [query, setQuery] = useState("");
  const shownEnvironmentIds = [...new Set(threads.map((thread) => thread.environmentId))];
  const shownKey = shownEnvironmentIds.toSorted().join(" ");
  const refreshLacking = useEffectEvent(() => {
    if (offersLinks)
      peerLinkEnvironment.refreshNamesLacking(registry, waiting.environmentId, shownEnvironmentIds);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links made outside this client are not pushed, so a machine the names lack asks the server again
  useEffect(() => {
    if (shownKey !== "") refreshLacking();
  }, [shownKey]);
  const projectNames = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const matches = threadLinkMatcher(query);
  const candidates = threads
    .filter((thread) => {
      if (!targetEnvironments.has(thread.environmentId)) return false;
      if (!canSnoozeUntilThread({ id: waiting.threadId }, thread)) return false;
      const project = projectNames.get(
        scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
      );
      return matches(
        `${thread.title} ${project ?? ""} ${environmentLabels.get(thread.environmentId) ?? ""}`,
      );
    })
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={false}>
        <DialogTitle className="sr-only">
          <T>Snooze until a thread settles</T>
        </DialogTitle>
        <Command
          mode="none"
          value={query}
          onValueChange={setQuery}
          aria-label={gt`Choose a thread`}
        >
          <CommandInput placeholder={gt`Snooze until which thread settles?`} />
          <CommandList className="max-h-80 overflow-y-auto">
            {candidates.length === 0 ? (
              <div role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
                {gt`No open threads to wait on.`}
              </div>
            ) : (
              candidates.map((thread) => {
                const project = projectNames.get(
                  scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
                );
                const machine =
                  thread.environmentId === waiting.environmentId
                    ? undefined
                    : environmentLabels.get(thread.environmentId);
                const description = [project, machine].filter(Boolean).join(" · ");
                return (
                  <CommandItem
                    key={`${thread.environmentId}:${thread.id}`}
                    value={`${thread.environmentId}:${thread.id}`}
                    onClick={() =>
                      finish({ environmentId: thread.environmentId, threadId: thread.id })
                    }
                  >
                    <PickerRowContent
                      icon={<MessageSquareIcon aria-hidden className="size-4 shrink-0" />}
                      title={
                        <span className="truncate">{thread.title || gt`Untitled thread`}</span>
                      }
                      description={
                        description ? (
                          <span className="truncate text-xs text-muted-foreground">
                            {description}
                          </span>
                        ) : null
                      }
                    />
                  </CommandItem>
                );
              })
            )}
          </CommandList>
        </Command>
      </DialogPopup>
    </Dialog>
  );
}
