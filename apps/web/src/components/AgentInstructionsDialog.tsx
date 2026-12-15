import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { create } from "zustand";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DialogWindow } from "./DialogWindow";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/textarea";

const useRequest = create<{ thread: EnvironmentThreadShell | null }>(() => ({ thread: null }));

export function openAgentInstructions(thread: EnvironmentThreadShell) {
  useRequest.setState({ thread });
}

export function AgentInstructionsDialogHost() {
  const thread = useRequest((s) => s.thread);
  if (!thread) return null;
  const close = () => {
    if (useRequest.getState().thread === thread) useRequest.setState({ thread: null });
  };
  return (
    <DialogWindow key={thread.id} onWindowClosed={close}>
      <AgentInstructionsDialog thread={thread} close={close} />
    </DialogWindow>
  );
}

function AgentInstructionsDialog({
  thread,
  close,
}: {
  thread: EnvironmentThreadShell;
  close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const previous = thread.source.agentInstructions ?? "";
  const [text, setText] = useState(previous);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const save = async () => {
    setBusy(true);
    const result = await update({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, agentInstructions: { previous, text } },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not save agent instructions`,
      );
      return;
    }
    close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Agent instructions</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The agent receives these instructions each turn and can edit them. Clear the field to
              remove them.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            rows={6}
            autoFocus
            dir="auto"
            aria-label={gt`Agent instructions`}
            value={text}
            maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate" dir="auto">
              {thread.title}
            </span>
            <span className="tabular-nums">
              {text.length}/{AGENT_INSTRUCTIONS_MAX_LENGTH}
            </span>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button disabled={busy || text.trim() === previous} onClick={() => void save()}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
