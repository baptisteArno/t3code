import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";

import type { ThreadListFilters } from "../../persistence/mobile-preferences";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildHomeProjectScopes,
  homeProjectFilterMenu,
  homeProjectFilterOptions,
  resolveHomeProjectFilter,
} from "./homeThreadList";

const DEFAULT_FILTERS: ThreadListFilters = { environmentId: null, projectKey: null };

interface HomeListOptionsContextValue {
  readonly filters: ThreadListFilters;
  readonly updateFilters: (update: (current: ThreadListFilters) => ThreadListFilters) => void;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

const HomeListOptionsContext = createContext<HomeListOptionsContextValue | null>(null);

export function HomeListOptionsProvider({
  children,
  projectGroupingMode,
  savedFilters,
}: PropsWithChildren<{
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly savedFilters?: ThreadListFilters | undefined;
}>) {
  const registry = useContext(RegistryContext);
  const [filtersAtom] = useState(() => Atom.make(savedFilters ?? DEFAULT_FILTERS));
  const filters = useAtomValue(filtersAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const updateFilters = (update: (current: ThreadListFilters) => ThreadListFilters) => {
    const next = update(registry.get(filtersAtom));
    registry.set(filtersAtom, next);
    void savePreferences({ threadListFilters: next });
  };
  const value = { filters, updateFilters, projectGroupingMode };
  return createElement(HomeListOptionsContext, { value }, children);
}

export function useHomeListOptions(
  availableEnvironmentIds: ReadonlySet<EnvironmentId>,
  projects: ReadonlyArray<EnvironmentProject>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const m = useMessages();
  const shared = useContext(HomeListOptionsContext);
  const [localFilters, setLocalFilters] = useState(DEFAULT_FILTERS);
  const filters = shared?.filters ?? localFilters;
  const updateFilters = shared?.updateFilters ?? setLocalFilters;
  const selectedEnvironmentId =
    filters.environmentId !== null && availableEnvironmentIds.has(filters.environmentId)
      ? filters.environmentId
      : null;
  const projectGroupingMode = shared?.projectGroupingMode ?? "repository";
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        { projects, environmentId: selectedEnvironmentId, projectGroupingMode },
        m,
      ),
    [projects, selectedEnvironmentId, projectGroupingMode, m],
  );
  const projectFilter = useMemo(
    () => resolveHomeProjectFilter(projectScopes, projects, filters, projectGroupingMode),
    [projectScopes, projects, filters, projectGroupingMode],
  );
  const projectOptions = useMemo(
    () => homeProjectFilterOptions(projectScopes, threads),
    [projectScopes, threads],
  );
  const projectMenu = useMemo(
    () => homeProjectFilterMenu(projectOptions, projectFilter, m),
    [projectOptions, projectFilter, m],
  );
  return {
    selectedEnvironmentId,
    projectScopes,
    projectFilter,
    projectMenu,
    setSelectedEnvironmentId: (environmentId: EnvironmentId | null) =>
      updateFilters((current) => ({ ...current, environmentId })),
    onProjectChange: (id: string) => updateFilters((current) => projectMenu.update(current, id)),
    resetFilters: () => updateFilters(() => DEFAULT_FILTERS),
  } as const;
}
