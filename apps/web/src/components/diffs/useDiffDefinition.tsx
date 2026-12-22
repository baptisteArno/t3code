import type { FileDiffMetadata, TokenEventBase } from "@pierre/diffs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { openDiffDefinition } from "./diffDefinitionNavigation";
import { definitionReader, lookupDefinition, type DefinitionMatch } from "./diffDefinition";
import { projectDefinitionFile } from "~/state/projects";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";

type TokenContext = { item: { type: "file" } | { type: "diff"; fileDiff: FileDiffMetadata } };

function identifier(token: TokenEventBase, context: TokenContext) {
  if (context.item.type !== "diff" || !("side" in token) || token.side !== "additions") return null;
  const path = resolveFileDiffPath(context.item.fileDiff);
  const query = token.tokenText.trim();
  if (!/\.[cm]?[jt]sx?$/i.test(path) || !/^[$_\p{ID_Start}][$\p{ID_Continue}]{0,255}$/u.test(query))
    return null;
  return { path, query };
}

function modified(event: MouseEvent | KeyboardEvent) {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
}

export function useDiffDefinition(
  thread: ScopedThreadRef | null,
  cwd: string | undefined,
  scope: string,
  workspacePath: (path: string) => string | null,
) {
  const gt = useGT();
  const view = useOwnerWindow();
  const readFile = useAtomQueryRunner(projectDefinitionFile, {
    refresh: true,
    reportFailure: false,
  });
  const pending = useRef<AbortController | null>(null);
  const hovered = useRef<HTMLElement | null>(null);
  const [choices, setChoices] = useState<readonly DefinitionMatch[]>([]);
  const activeScope = thread && cwd ? scope : null;
  const leave = useStableCallback(() => {
    hovered.current?.removeAttribute("data-definition-link");
    hovered.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track modifiers while the pointer stays still and cancel lookups when leaving this diff.
  useEffect(() => {
    if (activeScope === null) return;
    const update = (event: KeyboardEvent) =>
      hovered.current?.toggleAttribute("data-definition-link", modified(event));
    view.addEventListener("keydown", update);
    view.addEventListener("keyup", update);
    view.addEventListener("blur", leave);
    return () => {
      view.removeEventListener("keydown", update);
      view.removeEventListener("keyup", update);
      view.removeEventListener("blur", leave);
      leave();
      pending.current?.abort();
      setChoices([]);
    };
  }, [activeScope, view, leave]);

  const open = (match: DefinitionMatch) => {
    setChoices([]);
    if (thread) openDiffDefinition(thread, match);
  };

  const enter = useStableCallback(
    (token: TokenEventBase, event: PointerEvent, context: TokenContext) => {
      leave();
      if (!identifier(token, context)) return;
      hovered.current = token.tokenElement;
      token.tokenElement.toggleAttribute("data-definition-link", modified(event));
    },
  );

  const click = useStableCallback(
    async (token: TokenEventBase, event: MouseEvent, context: TokenContext) => {
      if (!thread || !cwd || event.button !== 0 || !modified(event)) return;
      const symbol = identifier(token, context);
      if (!symbol) return;
      const path = workspacePath(symbol.path);
      const lineText = token.tokenElement
        .closest("[data-line]")
        ?.textContent?.replace(/\r?\n$/, "");
      if (!path || !lineText || lineText.length > 8192) return;
      const column = token.lineCharStart + token.tokenText.indexOf(symbol.query);
      event.preventDefault();
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      let toast: string | undefined;
      const delay = view.setTimeout(() => {
        toast = toastManager.add({ type: "loading", title: gt`Finding definition…` });
      }, 250);
      const data = await lookupDefinition(
        { path, query: symbol.query, line: token.lineNumber, column, lineText },
        definitionReader(thread.environmentId, cwd, async (relativePath, ifRevision) => {
          const result = await readFile(
            {
              environmentId: thread.environmentId,
              input: { cwd, relativePath, allowMissing: true, ifRevision },
            },
            { signal: controller.signal },
          );
          return result._tag === "Success" ? result.value : undefined;
        }),
        controller.signal,
      ).finally(() => {
        view.clearTimeout(delay);
        if (toast) toastManager.close(toast);
      });
      if (controller.signal.aborted) return;
      if (data.matches[0]) {
        if (data.matches.length === 1) open(data.matches[0]);
        else setChoices(data.matches);
      } else {
        toastManager.add({
          type: "info",
          title: data.stale
            ? gt`This line has changed in the worktree.`
            : gt`No definition found in this workspace.`,
        });
      }
    },
  );

  return {
    options:
      activeScope !== null ? { onTokenEnter: enter, onTokenLeave: leave, onTokenClick: click } : {},
    picker: choices.length > 0 && (
      <Dialog open onOpenChange={() => setChoices([])}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Choose a definition`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {choices.map((match) => (
              <button
                type="button"
                className="block w-full truncate rounded-md p-2 text-start hover:bg-accent focus-visible:bg-accent"
                key={match.path + ":" + match.lineNumber}
                onClick={() => open(match)}
              >
                <span className="block truncate font-mono text-xs">{match.lineContent}</span>
                <span className="text-xs text-muted-foreground">
                  {match.path}:{match.lineNumber}
                </span>
              </button>
            ))}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    ),
  };
}
