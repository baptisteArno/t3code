import { LegendList } from "@legendapp/list/react-native";
import {
  useNavigation,
  type NavigationProp,
  type StaticScreenProps,
} from "@react-navigation/native";
import { canSnoozeUntilThread, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { EmptyState } from "../../components/ui/EmptyState";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { PullRequestSearchSheet } from "../pull-requests/PullRequestSearchSheet";

type WaitingThread = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

let pendingPick: ((threadId: ThreadId | null) => void) | null = null;

function settlePick(threadId: ThreadId | null) {
  const resolve = pendingPick;
  pendingPick = null;
  resolve?.(threadId);
}

/** Opens the picker and resolves with the chosen thread, or null when it is dismissed. */
export function pickSnoozeTargetThread(
  navigation: Pick<NavigationProp<ReactNavigation.RootParamList>, "navigate">,
  waiting: WaitingThread,
): Promise<ThreadId | null> {
  settlePick(null);
  const picked = new Promise<ThreadId | null>((resolve) => {
    pendingPick = resolve;
  });
  navigation.navigate("SnoozeUntilThread", waiting);
  return picked;
}

/** Picks the open thread, in the same environment, that a thread stays snoozed until it settles. */
export function SnoozeUntilThreadSheet({ route }: StaticScreenProps<WaitingThread>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const [query, setQuery] = useState("");
  const picked = useRef<ThreadId | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the caller's pending pick once the sheet is gone, so its snooze never races the dismissal
  useEffect(() => () => settlePick(picked.current), []);

  const needle = query.trim().toLocaleLowerCase();
  const projectTitles = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => [project.id, project.title]),
  );
  const candidates = shells
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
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
          keyExtractor={(thread) => thread.id}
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
            const project = projectTitles.get(item.projectId);
            return (
              <SelectionRow
                title={item.title.trim() || gt`Untitled thread`}
                {...(project ? { subtitle: project } : {})}
                selected={false}
                isFirst={index === 0}
                isLast={index === candidates.length - 1}
                onPress={() => {
                  void Haptics.selectionAsync();
                  picked.current = item.id;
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
                  : gt`Only threads that are still open on this machine can wake this one.`
              }
              variant="plain"
            />
          }
        />
      )}
    </PullRequestSearchSheet>
  );
}
