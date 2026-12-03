import { canSnoozeUntilThread, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect } from "react";
import { create } from "zustand";

import { ThreadLinkPicker } from "./ThreadLinkPicker";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";

type Request = {
  readonly waiting: ScopedThreadRef;
  readonly resolve: (threadId: ThreadId | null) => void;
};
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/** Asks which thread `waiting` should stay snoozed until; null when the user backs out. */
export function requestSnoozeTargetThread(waiting: ScopedThreadRef): Promise<ThreadId | null> {
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) => useRequest.setState({ request: { waiting, resolve } }));
}

function finish(threadId: ThreadId | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  request?.resolve(threadId);
}

export function SnoozeUntilThreadDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending picker promise with null when the dialog host unmounts
  useEffect(() => () => finish(null), []);
  return request ? <SnoozeUntilThreadDialog waiting={request.waiting} /> : null;
}

function SnoozeUntilThreadDialog({ waiting }: { waiting: ScopedThreadRef }) {
  const gt = useGT();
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
        <ThreadLinkPicker
          environmentId={waiting.environmentId}
          pending={false}
          isLinked={() => false}
          include={(thread) => canSnoozeUntilThread({ id: waiting.threadId }, thread)}
          placeholder={gt`Snooze until which thread settles?`}
          emptyLabel={gt`No open threads to wait on.`}
          onSelect={finish}
        />
      </DialogPopup>
    </Dialog>
  );
}
