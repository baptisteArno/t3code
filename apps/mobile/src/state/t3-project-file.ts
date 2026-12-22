import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";

import { useMessages } from "gt-react-native";
import { useEnvironmentConnection } from "./presentation";
import { projectEnvironment } from "./projects";
import { useEnvironmentQuery } from "./query";
import { environmentSession } from "./session";

/**
 * A checkout's t3.json contents, or null while unreadable, missing or truncated. Without `load`,
 * nothing is requested yet.
 */
export function useT3ProjectFileContents(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  load = true,
) {
  const m = useMessages();
  const hasWorkspace = environmentId !== null && cwd !== null && cwd !== "";
  const session = useEnvironmentQuery(
    hasWorkspace && load ? environmentSession.sessionStateAtom(environmentId) : null,
  );
  const environment = useEnvironmentConnection(environmentId);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: environment.isReady,
      connection: environment.connection,
      session: session.data,
      sessionError: session.error,
    },
    m,
  );
  const query = useEnvironmentQuery(
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId,
          input: { cwd, relativePath: T3_PROJECT_FILE_NAME, allowMissing: true },
        })
      : null,
  );
  const data = query.data as ProjectReadFileResult | null;
  return {
    contents: data === null || data.exists === false || data.truncated ? null : data.contents,
    isPending: hasWorkspace && (fileAccess.isPending || query.isPending),
    retryFailedProjectFile: () => {
      if (query.error !== null && !query.isPending) query.refresh();
    },
  };
}
