import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  type SidebarProjectGroupingMode,
  type SidebarProjectSortOrder,
} from "@t3tools/contracts/settings";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  buildProjectGroups,
  memberIconFallbacks,
  pickableProjectGroups,
  projectDisplayNamesByKey,
  resolveScratchProjectScopeKey,
} from "./projectGrouping.ts";
import { getThreadSortTimestamp, toSortableTimestamp } from "./threadSort.ts";

/** The project choices of a mobile thread list's filter: one per project group. */
export type HomeProjectSortOrder = Exclude<SidebarProjectSortOrder, "manual">;

export interface HomeProjectScope {
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly offline?: boolean;
}

const projectKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  `${environmentId}:${projectId}`;

function getProjectSortTimestamp(
  project: EnvironmentProject,
  sortOrder: HomeProjectSortOrder,
): number {
  return sortOrder === "created_at"
    ? (toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY)
    : (toSortableTimestamp(project.updatedAt) ??
        toSortableTimestamp(project.createdAt) ??
        Number.NEGATIVE_INFINITY);
}

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: M = mSource,
): ReadonlyArray<HomeProjectScope> {
  const projects = input.projects.filter(
    (project) => input.environmentId === null || project.environmentId === input.environmentId,
  );
  return buildProjectGroups(
    {
      projects,
      groupScratchProjects: true,
      settings: {
        sidebarProjectGroupingMode: input.projectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      },
    },
    resolve,
  ).map((group) => {
    return {
      key: group.key,
      title: group.label,
      representative: group.representative,
      projects: group.members.map((member) => member.project),
      projectRefs: group.memberProjectRefs,
      pinned: group.pinned,
      archived: group.archived,
      offline: group.offline,
    };
  });
}

/** For each checkout, the projects in its group whose icons its rows try when it has none. */
export function homeProjectIconFallbacksByKey(scopes: ReadonlyArray<HomeProjectScope>) {
  return new Map(
    scopes.flatMap((scope) =>
      scope.projects.flatMap((project) => {
        const fallbacks = memberIconFallbacks(scope.projects, scope.representative, project);
        return fallbacks.length > 0
          ? [[projectKey(project.environmentId, project.id), fallbacks] as const]
          : [];
      }),
    ),
  );
}

export function homeProjectDisplayNamesByKey(
  projects: ReadonlyArray<EnvironmentProject>,
  scopes: ReadonlyArray<HomeProjectScope>,
) {
  return projectDisplayNamesByKey(
    projects,
    scopes.map((scope) => ({
      key: scope.key,
      label: scope.title,
      memberProjectRefs: scope.projectRefs,
    })),
  );
}

export const ThreadListFilters = Schema.Struct({
  environmentId: Schema.NullOr(EnvironmentId),
  // A single project saved before the checklist stays selected until the first edit.
  projectKey: Schema.NullOr(Schema.String),
  excludedProjectKeys: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ThreadListFilters = typeof ThreadListFilters.Type;

export function resolveHomeProjectFilter(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  filters: ThreadListFilters | undefined,
  projectGroupingMode: SidebarProjectGroupingMode,
) {
  const legacyKey = resolveScratchProjectScopeKey(filters?.projectKey ?? null, projects, {
    sidebarProjectGroupingMode: projectGroupingMode,
    sidebarProjectGroupingOverrides: {},
  });
  const available = scopes.filter((scope) => !scope.archived);
  const legacy =
    legacyKey === null ? undefined : available.find((scope) => scope.key === legacyKey);
  const excluded = new Set(
    legacy
      ? available.filter((scope) => scope !== legacy).map((scope) => scope.key)
      : filters?.excludedProjectKeys,
  );
  const selected = available.filter((scope) => !excluded.has(scope.key));
  // null includes everything, including archived folders. An empty array matches nothing.
  const filtered = legacy !== undefined || selected.length < available.length ? selected : null;
  return {
    excluded,
    scopes: filtered,
    singleProject: filtered?.length === 1 ? filtered[0] : undefined,
    projectRefs: filtered?.flatMap((scope) => scope.projectRefs) ?? null,
    key: filtered === null ? null : JSON.stringify(filtered.map((scope) => scope.key).sort()),
  };
}

export type HomeProjectFilter = ReturnType<typeof resolveHomeProjectFilter>;

export function homeProjectFilterOptions(
  scopes: ReadonlyArray<HomeProjectScope>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  return pickableProjectGroups(
    sortHomeProjectScopes({
      scopes,
      threads,
      pendingTasks: [],
      projectSortOrder:
        DEFAULT_SIDEBAR_PROJECT_SORT_ORDER === "manual"
          ? "updated_at"
          : DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
    }),
  ).map(({ key, title, offline }) => ({
    id: `project:${JSON.stringify(key)}`,
    key,
    title,
    offline,
  }));
}

export function homeProjectFilterMenu(
  options: ReturnType<typeof homeProjectFilterOptions>,
  filter: HomeProjectFilter,
  resolve: M,
) {
  const label =
    filter.scopes === null
      ? resolve(msg("All projects"))
      : filter.scopes.length === 0
        ? resolve(msg("No projects selected"))
        : (filter.singleProject?.title ??
          resolve(msg`Projects (${{ count: filter.scopes.length }})`));
  const items: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly subtitle?: string;
    readonly selected?: boolean;
  }> =
    options.length === 0
      ? []
      : [
          { id: "project:all", title: resolve(msg("Select all")) },
          { id: "project:none", title: resolve(msg("Deselect all")) },
          ...options.map(({ id, title, key, offline }) => ({
            id,
            title,
            ...(offline
              ? { subtitle: resolve(msg({ context: "connection status" })`Offline`) }
              : {}),
            selected: !filter.excluded.has(key),
          })),
        ];
  return {
    label,
    active: filter.scopes !== null,
    items,
    // Native menus can deliver several taps before the next render. Apply each to the latest save.
    update(current: ThreadListFilters, id: string): ThreadListFilters {
      const excluded = new Set(
        current.projectKey === null ? current.excludedProjectKeys : filter.excluded,
      );
      if (id === "project:all" || id === "project:none") {
        for (const scope of options) {
          if (id === "project:all") excluded.delete(scope.key);
          else excluded.add(scope.key);
        }
      } else {
        const scope = options.find((option) => option.id === id);
        if (!scope) return current;
        if (!excluded.delete(scope.key)) excluded.add(scope.key);
      }
      return {
        environmentId: current.environmentId,
        projectKey: null,
        excludedProjectKeys: [...excluded],
      };
    },
  };
}

export type HomeProjectFilterMenu = ReturnType<typeof homeProjectFilterMenu>;

export function sortHomeProjectScopes(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly createdAt: string;
  }>;
  readonly projectSortOrder: HomeProjectSortOrder;
}): ReadonlyArray<HomeProjectScope> {
  const scopeKeyByProjectRef = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [projectKey(projectRef.environmentId, projectRef.projectId), scope.key] as const,
      ),
    ),
  );
  const latestActivityByScope = new Map<string, number>();
  const recordActivity = (scopeKey: string | undefined, timestamp: number) => {
    if (!scopeKey || !Number.isFinite(timestamp)) return;
    latestActivityByScope.set(
      scopeKey,
      Math.max(latestActivityByScope.get(scopeKey) ?? Number.NEGATIVE_INFINITY, timestamp),
    );
  };

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    recordActivity(
      scopeKeyByProjectRef.get(projectKey(thread.environmentId, thread.projectId)),
      getThreadSortTimestamp(thread, input.projectSortOrder),
    );
  }
  for (const pendingTask of input.pendingTasks) {
    recordActivity(
      scopeKeyByProjectRef.get(projectKey(pendingTask.environmentId, pendingTask.projectId)),
      Date.parse(pendingTask.createdAt),
    );
  }

  return Arr.sort(
    input.scopes,
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (scope: HomeProjectScope) => ({
        timestamp:
          latestActivityByScope.get(scope.key) ??
          Math.max(
            ...scope.projects.map((project) =>
              getProjectSortTimestamp(project, input.projectSortOrder),
            ),
          ),
        title: scope.title,
        key: scope.key,
      }),
    ),
  );
}

/** Home's project order across every environment, in the shape `sortProjectsByGroupOrder` takes. */
export function homeProjectGroupOrder(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: M = mSource,
) {
  return sortHomeProjectScopes({
    scopes: buildHomeProjectScopes(
      {
        projects: input.projects,
        environmentId: null,
        projectGroupingMode: input.projectGroupingMode,
      },
      resolve,
    ),
    threads: input.threads,
    pendingTasks: [],
    projectSortOrder: "updated_at",
  }).map((scope) => ({
    memberProjectRefs: scope.projectRefs,
    pinned: scope.pinned,
    archived: scope.archived,
  }));
}

/** Boring-mode folder scopes in activity order with archived projects last. */
export function buildBoringProjectFolderScopes(input: {
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly filterScopes: ReadonlyArray<HomeProjectScope> | null;
}): ReadonlyArray<HomeProjectScope> {
  const sorted = sortHomeProjectScopes({
    scopes: input.filterScopes ?? input.projectScopes,
    threads: input.threads,
    pendingTasks: [],
    projectSortOrder: "updated_at",
  });
  return [...pickableProjectGroups(sorted), ...sorted.filter((scope) => scope.archived)];
}

/** Convert boring-mode folder scopes into `buildThreadListItems` folder groups. */
export function toProjectFolderGroups(
  scopes: ReadonlyArray<HomeProjectScope>,
  filterActive: boolean,
) {
  return scopes.map((scope) => ({
    key: scope.key,
    memberProjectRefs: scope.projectRefs,
    keepEmpty: filterActive || (scope.pinned && !scope.archived),
  }));
}

/** Target project for a folder's `+` button, preferring the open thread's checkout when eligible. */
export function resolveProjectFolderNewThreadProject(input: {
  readonly scope: HomeProjectScope;
  readonly preferredProjectRef?: ScopedProjectRef | null | undefined;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
}): EnvironmentProject | undefined {
  if (input.scope.archived) return undefined;
  const eligible = (project: EnvironmentProject) =>
    !project.isScratch && project.archivedAt == null && input.canOperate(project.environmentId);
  const preferred = input.preferredProjectRef;
  return (
    (preferred
      ? input.scope.projects.find(
          (project) =>
            project.environmentId === preferred.environmentId &&
            project.id === preferred.projectId &&
            eligible(project),
        )
      : undefined) ?? [input.scope.representative, ...input.scope.projects].find(eligible)
  );
}
