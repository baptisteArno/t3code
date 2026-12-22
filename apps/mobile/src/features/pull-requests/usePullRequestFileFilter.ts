import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { diffFileRulesFromT3ProjectFile } from "@t3tools/shared/diffFileRules";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";
import type { ReviewParsedDiff } from "../review/reviewModel";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useT3ProjectFileContents } from "../../state/t3-project-file";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  filterPullRequestFiles,
  filterPullRequestViewedFiles,
  viewedFilePaths,
} from "./pullRequestFileFilters";
import type { usePullRequestFilesViewed } from "./usePullRequestFilesViewed";

const PATH_SEPARATOR = "\0";

export function useHideTestFilesPreference() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const hideTestFiles =
    AsyncResult.isSuccess(preferences) && preferences.value.pullRequestHideTestFiles === true;
  return {
    hideTestFiles,
    toggle: () => {
      void savePreferences({ pullRequestHideTestFiles: !hideTestFiles });
    },
    showAll: () => {
      void savePreferences({ pullRequestHideTestFiles: false });
    },
  };
}

/** Hides and orders files by the built-in test detection, the checkout's t3.json and viewed marks. */
export function usePullRequestFileFilter(
  parsed: ReviewParsedDiff,
  checkout: { readonly environmentId: string; readonly workspaceRoot: string | null },
  viewed: ReturnType<typeof usePullRequestFilesViewed>,
  includePath?: string,
  keptPaths: readonly string[] = [],
) {
  const rules = diffFileRulesFromT3ProjectFile(
    useT3ProjectFileContents(EnvironmentId.make(checkout.environmentId), checkout.workspaceRoot)
      .contents,
  );
  const preference = useHideTestFilesPreference();
  const { hideTestFiles } = preference;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const hideViewedFiles =
    viewed.supported &&
    AsyncResult.isSuccess(preferences) &&
    preferences.value.pullRequestHideViewedFiles === true;
  const withoutTests = useMemo(
    () => filterPullRequestFiles(parsed, rules, hideTestFiles, includePath),
    [parsed, rules, hideTestFiles, includePath],
  );
  const { viewed: viewedPaths, hidden } = viewedFilePaths(
    withoutTests,
    (path) => viewed.supported && viewed.isViewed(path),
    // Files marked here stay until the screen closes, so marking one never pulls it out from under you.
    (path) => path === includePath || keptPaths.includes(path) || viewed.toggledHere(path),
  );
  const hiddenViewedPaths = hideViewedFiles ? hidden : [];
  // A string key keeps the same diff object while the hidden set holds, so native rows aren't rebuilt.
  const hiddenViewedKey = hiddenViewedPaths.join(PATH_SEPARATOR);
  const visible = useMemo(
    () =>
      hiddenViewedKey
        ? filterPullRequestViewedFiles(withoutTests, new Set(hiddenViewedKey.split(PATH_SEPARATOR)))
        : withoutTests,
    [withoutTests, hiddenViewedKey],
  );
  const hiddenCount =
    parsed.kind === "files" && withoutTests.kind === "files"
      ? parsed.fileCount - withoutTests.fileCount
      : 0;
  return {
    ...preference,
    parsed: visible,
    hiddenCount,
    rules,
    hideViewedFiles,
    viewedCount: viewedPaths.length,
    hiddenViewedCount: hiddenViewedPaths.length,
    canHideViewedFiles: viewed.supported && (viewedPaths.length > 0 || hideViewedFiles),
    toggleViewedFiles: () => {
      void savePreferences({ pullRequestHideViewedFiles: !hideViewedFiles });
    },
    showViewedFiles: () => {
      void savePreferences({ pullRequestHideViewedFiles: false });
    },
  };
}
