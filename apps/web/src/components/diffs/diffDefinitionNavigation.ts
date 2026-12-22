import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  rightPanelHostRef,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "~/rightPanelStore";
import type { DefinitionMatch } from "./diffDefinition";

// The diff tab survives a file reveal. Any subsequent tab action hands Back to the router again.
const jumps = new WeakMap<RightPanelSurface, { revision: number; path: string }>();

export function openDiffDefinition(thread: ScopedThreadRef, match: DefinitionMatch) {
  const panel = useRightPanelStore.getState();
  const host = rightPanelHostRef(thread);
  const origin = selectActiveRightPanelSurface(panel.byThreadKey, host);
  if (origin?.kind !== "diff") return;
  panel.openFile(host, match.path, match.lineNumber, "preview");
  jumps.set(origin, { revision: panel.getUserActionRevision(host), path: match.path });
}

export function returnToDiff(thread: ScopedThreadRef) {
  const panel = useRightPanelStore.getState();
  const active = selectActiveRightPanelSurface(panel.byThreadKey, thread);
  if (active?.kind !== "file") return false;
  const diff = selectThreadRightPanelState(panel.byThreadKey, thread).surfaces.find(
    (s) => s.kind === "diff",
  );
  if (!diff) return false;
  const jump = jumps.get(diff);
  if (
    !jump ||
    jump.path !== active.relativePath ||
    jump.revision !== panel.getUserActionRevision(thread)
  )
    return false;
  jumps.delete(diff);
  panel.activateSurface(thread, diff.id);
  return true;
}
