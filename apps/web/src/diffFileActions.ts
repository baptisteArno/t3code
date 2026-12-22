import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { joinPath } from "@t3tools/shared/fileLinks";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import { resolveDiffPathForWorkspace } from "@t3tools/client-runtime/review-changed-file";

import { useDiffPanelStore } from "./diffPanelStore";
import { selectActiveRightPanel, useRightPanelStore } from "./rightPanelStore";

interface OpenDiffFilePrimaryActionInput {
  readonly threadRef: ScopedThreadRef | null;
  readonly filePath: string;
  readonly activeCwd: string | undefined;
  readonly repositoryRoot?: string | undefined;
  /** Opens a path as written: a diff names files, so `report.txt:12` is not a line link. */
  readonly openInEditor: (targetPath: string, options: { readonly exactPath: true }) => void;
}

export { resolveDiffPathForWorkspace };

export function joinDiffFilePath(cwd: string, relativePath: string): string {
  return joinPath(cwd, relativePath, isWindowsAbsolutePath(cwd) ? "\\" : "/");
}

export function openFileInDiff(
  threadRef: ScopedThreadRef,
  workspacePath: string,
  line?: number,
): void {
  const diffActive =
    selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) === "diff";
  useDiffPanelStore.getState().revealFile(threadRef, workspacePath, !diffActive, line);
  useRightPanelStore.getState().open(threadRef, "diff");
}

export function openDiffFilePrimaryAction({
  threadRef,
  filePath,
  activeCwd,
  repositoryRoot,
  openInEditor,
}: OpenDiffFilePrimaryActionInput): void {
  const workspaceFilePath = resolveDiffPathForWorkspace({
    filePath,
    workspaceRoot: activeCwd,
    repositoryRoot,
  });
  if (!workspaceFilePath) return;

  if (threadRef) {
    useRightPanelStore.getState().openFile(threadRef, projectPanelPath(workspaceFilePath));
    return;
  }

  openInEditor(activeCwd ? joinDiffFilePath(activeCwd, workspaceFilePath) : workspaceFilePath, {
    exactPath: true,
  });
}
