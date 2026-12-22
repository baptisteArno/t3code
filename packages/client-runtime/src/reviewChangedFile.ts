import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";
import {
  isAbsolutePath,
  isPosixAbsolutePath,
  isWindowsAbsolutePath,
  normalizeFileMetadataPath,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";

function comparablePath(path: string, caseInsensitive: boolean): string | null {
  const segments = path.split(/[\\/]+/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0 || segments.includes("..")) return null;
  const joined = segments.join("/");
  return caseInsensitive ? joined.toLowerCase() : joined;
}

/**
 * The branch comparison's own path for a workspace file it changes, or null. Diff paths are
 * relative to the repository root, which is above the workspace when a project is a subfolder.
 */
export function findBranchChangedFilePath(input: {
  readonly sources: ReadonlyArray<ReviewDiffPreviewSource>;
  readonly workspacePath: string;
  readonly workspaceRoot: string;
  readonly repositoryRoot?: string | undefined;
}): string | null {
  const files = input.sources.find((source) => source.kind === "branch-range")?.files;
  if (!files) return null;
  const repositoryRoot = input.repositoryRoot ?? input.workspaceRoot;
  const repositoryPath = workspaceRelativeFilePath(
    resolveWorkspaceFilePath(input.workspacePath, input.workspaceRoot),
    repositoryRoot,
  );
  const caseInsensitive = isWindowsAbsolutePath(repositoryRoot);
  const target = repositoryPath === null ? null : comparablePath(repositoryPath, caseInsensitive);
  if (target === null) return null;
  return files.find((file) => comparablePath(file.path, caseInsensitive) === target)?.path ?? null;
}

function normalizedRelativePathSegments(
  filePath: string,
  windowsRoot: boolean,
  allowDrivePrefix: boolean,
): ReadonlyArray<string> | null {
  if (
    filePath.startsWith("/") ||
    isWindowsAbsolutePath(filePath) ||
    (!allowDrivePrefix && /^[a-zA-Z]:/.test(filePath))
  ) {
    return null;
  }

  // On POSIX a backslash is part of a file name; Windows treats it as a separator
  // (tool-call patches can name files with either), so reject ".." either way.
  const parts = filePath.split(/[\\/]/);
  if (parts.includes("..")) return null;
  const segments = (windowsRoot ? parts : filePath.split("/")).filter(
    (segment) => segment.length > 0 && segment !== ".",
  );
  if (segments.length === 0) return null;
  return segments;
}

function repositoryRelativeWorkspaceSegments(
  workspaceRoot: string | undefined,
  repositoryRoot: string | undefined,
): ReadonlyArray<string> | null {
  if (!workspaceRoot || !repositoryRoot) return null;

  const normalizedWorkspaceRoot = normalizeFileMetadataPath(workspaceRoot);
  const normalizedRepositoryRoot = normalizeFileMetadataPath(repositoryRoot);
  if (normalizedWorkspaceRoot === normalizedRepositoryRoot) return [];

  const separator = isWindowsAbsolutePath(normalizedRepositoryRoot) ? "\\" : "/";
  const repositoryPrefix = normalizedRepositoryRoot.endsWith(separator)
    ? normalizedRepositoryRoot
    : `${normalizedRepositoryRoot}${separator}`;
  if (!normalizedWorkspaceRoot.startsWith(repositoryPrefix)) return null;

  return normalizedWorkspaceRoot.slice(repositoryPrefix.length).split(separator).filter(Boolean);
}

export function resolveDiffPathForWorkspace(input: {
  readonly filePath: string;
  readonly workspaceRoot: string | undefined;
  readonly repositoryRoot: string | undefined;
}): string | null {
  const windowsRoot = [input.workspaceRoot, input.repositoryRoot].some(
    (root) => root !== undefined && isWindowsAbsolutePath(root),
  );
  const allowDrivePrefix =
    !windowsRoot && input.workspaceRoot !== undefined && isPosixAbsolutePath(input.workspaceRoot);
  // Claude and ACP tool-call diffs name files by absolute path.
  if (isAbsolutePath(input.filePath)) {
    const relativePath = workspaceRelativeFilePath(input.filePath, input.workspaceRoot);
    const segments =
      relativePath === null
        ? null
        : normalizedRelativePathSegments(relativePath, windowsRoot, allowDrivePrefix);
    return segments ? segments.join("/") : null;
  }

  const fileSegments = normalizedRelativePathSegments(
    input.filePath,
    windowsRoot,
    allowDrivePrefix,
  );
  if (!fileSegments) return null;

  const workspaceSegments = repositoryRelativeWorkspaceSegments(
    input.workspaceRoot,
    input.repositoryRoot,
  );
  if (!workspaceSegments || workspaceSegments.length === 0) {
    return fileSegments.join("/");
  }

  const caseInsensitive = input.repositoryRoot
    ? isWindowsAbsolutePath(input.repositoryRoot)
    : false;
  const belongsToWorkspace = workspaceSegments.every((segment, index) => {
    const candidate = fileSegments[index];
    if (candidate === undefined) return false;
    return caseInsensitive ? candidate.toLowerCase() === segment : candidate === segment;
  });
  if (!belongsToWorkspace) return null;

  const relativeSegments = fileSegments.slice(workspaceSegments.length);
  return relativeSegments.length > 0 ? relativeSegments.join("/") : null;
}

/** Tree paths can include a repository prefix that the workspace file viewer does not use. */
export function diffSiblingFolders(
  files: ReadonlyArray<{ readonly path: string }>,
  workspacePath: (path: string) => string | null,
) {
  const prefixes = new Map<string, string>();
  const changed = new Set<string>();
  for (const { path } of files) {
    const relative = workspacePath(path);
    if (!relative) continue;
    changed.add(relative);
    const directory = relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
    prefixes.set(directory, path.slice(0, path.lastIndexOf("/") + 1));
  }
  return {
    directories: [...prefixes.keys()],
    siblings(paths: ReadonlyArray<string>, include: (path: string) => boolean) {
      const result = new Map<string, string>();
      for (const path of paths) {
        if (changed.has(path)) continue;
        const slash = path.lastIndexOf("/");
        const prefix = prefixes.get(path.slice(0, Math.max(0, slash)));
        if (prefix === undefined) continue;
        const treePath = prefix + path.slice(slash + 1);
        if (include(treePath)) result.set(treePath, path);
      }
      return result;
    },
  };
}
