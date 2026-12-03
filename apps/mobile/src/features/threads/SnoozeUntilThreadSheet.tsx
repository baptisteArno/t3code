import { RegistryContext } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  useNavigation,
  type NavigationProp,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { snoozeTargetEnvironmentIds } from "@t3tools/client-runtime/state/thread-settled";
import { canSnoozeUntilThread } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform } from "react-native";

import { EmptyState } from "../../components/ui/EmptyState";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { peerLinkEnvironment, useLinkedEnvironments } from "../../state/peerLinks";
import { PullRequestSearchSheet } from "../pull-requests/PullRequestSearchSheet";

let pendingPick: ((target: ScopedThreadRef | null) => void) | null = null;

function settlePick(target: ScopedThreadRef | null) {
  const resolve = pendingPick;
  pendingPick = null;
  resolve?.(target);
}

/** Opens the picker and resolves with the chosen thread, or null when it is dismissed. */
export function pickSnoozeTargetThread(
  navigation: Pick<NavigationProp<ReactNavigation.RootParamList>, "navigate">,
  waiting: ScopedThreadRef,
): Promise<ScopedThreadRef | null> {
  settlePick(null);
  const picked = new Promise<ScopedThreadRef | null>((resolve) => {
    pendingPick = resolve;
  });
  navigation.navigate("SnoozeUntilThread", waiting);
  return picked;
}

/**
 * Picks the open thread a thread stays snoozed until it settles: in its environment, or in one it
 * links to once its server can watch a thread there.
 */
export function SnoozeUntilThreadSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const serverConfig = environments.find(
    (environment) => environment.environmentId === environmentId,
  )?.serverConfig;
  const offersLinks = offersLinkedEnvironments(serverConfig);
  const linked = useLinkedEnvironments(environmentId);
  const registry = useContext(RegistryContext);
  const shownEnvironmentIds = [...new Set(shells.map((thread) => thread.environmentId))];
  const shownKey = [...shownEnvironmentIds].sort().join(" ");
  const refreshLacking = useEffectEvent(() => {
    if (offersLinks)
      peerLinkEnvironment.refreshNamesLacking(registry, environmentId, shownEnvironmentIds);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links made outside this app are not pushed, so a machine the names lack asks the server again
  useEffect(() => {
    if (shownKey !== "") refreshLacking();
  }, [shownKey]);
  const targetEnvironments = snoozeTargetEnvironmentIds(
    environmentId,
    serverConfig?.environment.capabilities,
    linked.keys(),
  );
  const [query, setQuery] = useState("");
  const picked = useRef<ScopedThreadRef | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the caller's pending pick once the sheet is gone, so its snooze never races the dismissal
  useEffect(() => () => settlePick(picked.current), []);

  const needle = query.trim().toLocaleLowerCase();
  const projectTitles = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const candidates = shells
    .filter(
      (thread) =>
        targetEnvironments.has(thread.environmentId) &&
        canSnoozeUntilThread({ id: threadId }, thread) &&
        thread.title.toLocaleLowerCase().includes(needle),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  return (
    <PullRequestSearchSheet
      title={gt`Snooze until a thread settles`}
      placeholder={gt`Search threads`}
      closeAccessibilityLabel={gt`Close`}
      clearAccessibilityLabel={gt`Clear thread search`}
      query={query}
      onQueryChange={setQuery}
    >
      {({ paddingBottom }) => (
        <LegendList
          renderScrollComponent={NativeScrollView}
          data={candidates}
          keyExtractor={(thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
          }
          estimatedItemSize={64}
          recycleItems
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom }}
          renderItem={({ item, index }) => {
            const subtitle = [
              projectTitles.get(
                scopedProjectKey(scopeProjectRef(item.environmentId, item.projectId)),
              ),
              linked.get(item.environmentId),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <SelectionRow
                title={item.title.trim() || gt`Untitled thread`}
                {...(subtitle ? { subtitle } : {})}
                selected={false}
                isFirst={index === 0}
                isLast={index === candidates.length - 1}
                onPress={() => {
                  void Haptics.selectionAsync();
                  picked.current = scopeThreadRef(item.environmentId, item.id);
                  navigation.goBack();
                }}
              />
            );
          }}
          ListEmptyComponent={
            <EmptyState
              title={needle ? gt`No matching threads` : gt`No open threads to wait on`}
              detail={
                needle
                  ? gt`Try another title.`
                  : gt`Only threads still open on this machine, or on one it links to, can wake this one.`
              }
              variant="plain"
            />
          }
        />
      )}
    </PullRequestSearchSheet>
  );
}
