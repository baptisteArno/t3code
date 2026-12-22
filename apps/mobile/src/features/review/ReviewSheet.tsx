import { useAtomValue } from "@effect/atom-react";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  CHANGES_SECTION_ID,
  getReviewSectionIdForCheckpoint,
  type ReviewSectionItem,
} from "./reviewModel";
import { useReviewHeaderPresentation } from "./useReviewHeaderPresentation";
import { T, useGT, Var, plural, part as gtPart } from "gt-react-native";
import {
  type Ref,
  type ReactElement,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Pressable,
  ScrollView,
  type NativeSyntheticEvent,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReduceMotionEnabled } from "../../lib/appState";
import { useContentTopInset, useSheetContentBottomInset } from "../../components/ui/useBarInset";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  ContentBand,
  ContentStatus,
  contentStatusContainerStyle,
} from "../../components/ui/ContentBand";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetPane } from "../../components/ui/SheetPane";
import { Toast } from "../../components/ui/Toast";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useThreadDraftForThread } from "../../state/use-thread-composer-state";
import { EnvironmentConnectionNotice } from "../connection/EnvironmentConnectionNotice";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  Inspector,
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { reviewSectionForRepository } from "@t3tools/client-runtime/state/thread-repositories";
import { useReviewCacheForThread } from "./reviewState";
import { ReviewFileTree } from "./ReviewFileTree";
import { reviewFileStatus, type ReviewTreeFile } from "./reviewFileTreeRows";
import {
  isNativeReviewDiffDrawEvent,
  type NativeReviewDiffViewHandle,
  resolveNativeReviewDiffView,
} from "../diffs/nativeReviewDiffSurface";
import { NATIVE_REVIEW_DIFF_CONTENT_WIDTH } from "./nativeReviewDiffAdapter";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import { useReviewDiffData } from "./useReviewDiffData";
import { useReviewDiffPrewarming } from "./useReviewDiffPrewarming";
import { diffFilesCollapsedAtom } from "../../state/diff-preferences";
import { useReviewFileVisibility } from "./reviewFileVisibility";
import { useReviewSections } from "./useReviewSections";
import { useNativeReviewDiffBridge } from "./useNativeReviewDiffBridge";
import {
  type ReviewSelectionActionState,
  useReviewCommentSelectionController,
} from "./useReviewCommentSelectionController";
import { resolveReviewAvailability } from "./reviewAvailability";
import { resolveSelectedReviewFileId } from "./reviewPaneSelection";
import { buildReviewSectionMenu } from "./review-section-menu";
import { reportShowcaseSceneRendered } from "../showcase/showcaseRenderSignal";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  diffSiblingFolders,
  resolveDiffPathForWorkspace,
} from "@t3tools/client-runtime/review-changed-file";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { isHiddenDiffFile, type DiffFileRules } from "@t3tools/shared/diffFileRules";
import type { useHideTestFilesPreference } from "../pull-requests/usePullRequestFileFilter";

function ReviewHeader(
  props: Parameters<typeof useReviewHeaderPresentation>[0] & {
    readonly sectionMenu: ReturnType<typeof buildReviewSectionMenu>;
    readonly showSectionToolbar: boolean;
    readonly showChangedFilesToggle: boolean;
    readonly gitChoices: ReturnType<typeof useReviewSections>["gitChoices"];
    readonly onSelectGitRepository: (path: string | null) => void;
    readonly selectedRepositoryKey: string | null;
    readonly onSelectRepository: (key: string | null) => void;
    readonly fileFilter: ReturnType<typeof useHideTestFilesPreference> & {
      readonly rules: DiffFileRules;
    };
    readonly showSiblings: boolean;
    readonly toggleSiblings: (() => void) | null;
    readonly showWordWrapToggle: boolean;
    readonly backLabel: string;
    readonly onSelectSection: (sectionId: string) => void;
    readonly onReturnToThread: () => void;
  },
) {
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const { appearance, setCodeWordBreak } = useAppearancePreferences();
  const presentation = useReviewHeaderPresentation(props);
  const gt = useGT();
  const sectionAction = (section: ReviewSectionItem | null, title: string): AppBarMenuItem => ({
    id: section ? `section:${section.id}` : `unavailable:${title}`,
    title,
    disabled: section === null,
    selected: section !== null && section.id === props.selectedSection?.id,
    onPress: () => {
      if (section) props.onSelectSection(section.id);
    },
  });
  return (
    <AppBar
      title={presentation.title}
      subtitle={presentation.subtitle}
      onBack={props.onReturnToThread}
      hideBottomBorder
      backInSplitView={{ accessibilityLabel: props.backLabel, icon: "chevron.left" }}
      actions={[
        ...(props.showWordWrapToggle
          ? [
              {
                accessibilityLabel: appearance.codeWordBreak
                  ? gt`Disable word wrap`
                  : gt`Enable word wrap`,
                icon: "text.alignleft" as const,
                selected: appearance.codeWordBreak,
                onPress: () => setCodeWordBreak(!appearance.codeWordBreak),
              },
            ]
          : []),
        ...(props.showChangedFilesToggle
          ? [
              {
                accessibilityLabel: panes.auxiliaryPaneVisible
                  ? gt`Hide changed files`
                  : gt`Show changed files`,
                icon: "sidebar.right" as const,
                selected: panes.auxiliaryPaneVisible,
                onPress: toggleAuxiliaryPane,
              },
            ]
          : []),
      ]}
      menus={[
        ...(presentation.gitMenu && props.selectedThreadCwd !== null ? [presentation.gitMenu] : []),
        ...(props.showSectionToolbar
          ? [
              {
                title: gt`Select diff`,
                icon: presentation.menuIcon,
                items: [
                  {
                    id: "sections",
                    inline: true,
                    items: [
                      sectionAction(
                        props.sectionMenu.branchChanges,
                        gt({ context: "diff section: branch changes" })`Changes`,
                      ),
                      sectionAction(
                        props.sectionMenu.workingTree,
                        gt({ context: "diff section: working tree" })`Uncommitted`,
                      ),
                      sectionAction(props.sectionMenu.latestTurn, gt`Latest turn`),
                    ],
                  },
                  {
                    id: "files",
                    inline: true,
                    items: [
                      {
                        id: "hide-tests",
                        title:
                          props.fileFilter.rules.hidden.length > 0
                            ? gt`Hide test files and ${{ setting: "t3.json hiddenFiles" }}`
                            : gt`Hide test files`,
                        icon: "line.3.horizontal.decrease",
                        selected: props.fileFilter.hideTestFiles,
                        onPress: props.fileFilter.toggle,
                      },
                      ...(props.toggleSiblings
                        ? [
                            {
                              id: "show-siblings",
                              title: gt`Show other files in the same folders`,
                              icon: "folder" as const,
                              selected: props.showSiblings,
                              onPress: props.toggleSiblings,
                            },
                          ]
                        : []),
                    ],
                  },
                  ...(props.sectionMenu.turns.length > 0
                    ? [
                        {
                          id: "turns",
                          title: gt({ context: "agent turn, diff section menu" })`Turn`,
                          items: props.sectionMenu.turns.map((section) => ({
                            id: `section:${section.id}`,
                            title: section.title,
                            subtitle: section.subtitle ?? undefined,
                            selected: section.id === props.selectedSection?.id,
                            onPress: () => props.onSelectSection(section.id),
                          })),
                        },
                      ]
                    : []),
                  ...(props.gitChoices.length > 0 && !props.selectedSection?.repositoryGroups
                    ? [
                        {
                          id: "git-repositories",
                          title: gt`Repositories`,
                          items: props.gitChoices.map((choice) => ({
                            id: `git-repository:${choice.repositoryPath ?? ""}`,
                            title: choice.name,
                            selected: choice.selected && props.selectedSection?.kind !== "turn",
                            onPress: () => props.onSelectGitRepository(choice.repositoryPath),
                          })),
                        },
                      ]
                    : []),
                  ...(props.selectedSection?.repositoryGroups
                    ? [
                        {
                          id: "repositories",
                          title: gt`Repository`,
                          items: [
                            {
                              id: "repository:all",
                              title: gt`All repositories`,
                              selected: props.selectedRepositoryKey === null,
                              onPress: () => props.onSelectRepository(null),
                            },
                            ...props.selectedSection.repositoryGroups.map((group) => ({
                              id: `repository:${group.key}`,
                              title: group.name,
                              subtitle: group.relativePath || undefined,
                              selected: group.key === props.selectedRepositoryKey,
                              onPress: () => props.onSelectRepository(group.key),
                            })),
                          ],
                        },
                      ]
                    : []),
                  ...(presentation.refreshAction ? [presentation.refreshAction] : []),
                ],
              },
            ]
          : []),
      ]}
    />
  );
}

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

const ReviewNotice = function ReviewNotice(props: { readonly notice: string }) {
  const gt = useGT();
  return (
    <ContentBand tone="warning">
      <Text className="text-xs font-t3-bold text-warning-foreground">
        {gt`Partial diff`.toUpperCase()}
      </Text>
      <Text className="text-xs leading-normal text-warning-foreground">{props.notice}</Text>
    </ContentBand>
  );
};

export function ReviewSelectionActionBar(props: {
  readonly bottomInset: number;
  readonly action: ReviewSelectionActionState | null;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const action = props.action;
  if (!action) {
    return null;
  }

  if (!action.onOpenComment && !action.onQuote) {
    return (
      <View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          left: 18,
          right: 18,
          bottom: Math.max(props.bottomInset, 10) + 18,
          flexDirection: "row",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <View className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-full bg-primary px-5">
          <SymbolView
            name="line.3.horizontal.decrease.circle"
            size={16}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
          <Text className="text-base font-t3-bold text-primary-foreground">{action.title}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Clear line selection`}
          className="h-12 w-12 items-center justify-center rounded-full bg-primary"
          onPress={props.onClear}
        >
          <SymbolView
            name="xmark"
            size={16}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        </Pressable>
      </View>
    );
  }

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: Math.max(props.bottomInset, 10) + 14,
      }}
    >
      <View className="gap-2.5 rounded-[22px] border border-border bg-card p-3">
        <View className="flex-row items-center gap-2 pl-1">
          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            <Text className="font-mono text-xs font-t3-bold text-foreground" numberOfLines={1}>
              {action.title}
            </Text>
            {action.subtitle ? (
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                {action.subtitle}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Clear line selection`}
            hitSlop={8}
            className="h-7 w-7 items-center justify-center rounded-full bg-subtle-strong"
            onPress={props.onClear}
          >
            <SymbolView
              name="xmark"
              size={12}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>
        </View>

        <View className="flex-row gap-2">
          {action.onQuote ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Quote selection in composer`}
              className="h-11 flex-1 flex-row items-center justify-center gap-2 rounded-full bg-primary px-4"
              onPress={action.onQuote}
            >
              <SymbolView
                name="quote.bubble"
                size={15}
                tintColorClassName="accent-primary-foreground"
                type="monochrome"
              />
              <Text className="text-sm font-t3-bold text-primary-foreground">
                {gt({ context: "verb, quotes selected code into the prompt" })`Quote`}
              </Text>
            </Pressable>
          ) : null}
          {action.onOpenComment ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Comment on selection`}
              className="h-11 flex-1 flex-row items-center justify-center gap-2 rounded-full border border-border bg-sheet px-4"
              onPress={action.onOpenComment}
            >
              <SymbolView
                name="text.bubble"
                size={15}
                tintColorClassName="accent-foreground"
                type="monochrome"
              />
              <Text className="text-sm font-t3-bold text-foreground">
                {gt({ context: "verb, adds a comment on selected code" })`Comment`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

interface ReviewFileNavigatorHandle {
  readonly setVisibleFile: (fileId: string | null) => void;
}

interface ReviewFileNavigatorProps {
  readonly iconTheme: DiffFileRules["iconTheme"];
  readonly files: ReadonlyArray<ReviewTreeFile>;
  readonly siblings: ReadonlyMap<string, string>;
  readonly onOpenSibling: (path: string) => void;
  readonly sectionId: string | null;
  readonly onSelectFile: (fileId: string | null) => void;
  readonly ref?: Ref<ReviewFileNavigatorHandle>;
}

function ReviewFileNavigator({
  files,
  siblings,
  onOpenSibling,
  iconTheme,
  sectionId,
  onSelectFile,
  ref,
}: ReviewFileNavigatorProps) {
  const [fileSelection, setFileSelection] = useState<{
    readonly sectionId: string | null;
    readonly fileId: string | null;
  }>({ sectionId: null, fileId: null });
  const availableFileIds = files.map((file) => file.id);
  const selectedFileId = resolveSelectedReviewFileId({
    selection: fileSelection,
    sectionId,
    availableFileIds,
  });

  useImperativeHandle(
    ref,
    () => ({
      setVisibleFile: (fileId) => {
        if (fileId !== null && !availableFileIds.includes(fileId)) {
          return;
        }
        setFileSelection((current) => {
          if (current.sectionId === sectionId && current.fileId === fileId) {
            return current;
          }
          return { sectionId, fileId };
        });
      },
    }),
    [availableFileIds, sectionId],
  );

  const handleSelectFile = (fileId: string) => {
    const next = selectedFileId === fileId ? null : fileId;
    setFileSelection({ sectionId, fileId: next });
    onSelectFile(next);
  };
  const gt = useGT();

  return (
    <SheetPane>
      <AppBar
        title={gt`Changed files`}
        subtitle={gt`${plural(
          { count: files.length },
          {
            one: gtPart`${{ count: files.length }} file`,
            other: gtPart`${{ count: files.length }} files`,
          },
        )}`}
        hideBottomBorder
      />
      <ScreenContent>
        <ReviewFileTree
          iconTheme={iconTheme}
          key={sectionId}
          files={files}
          siblings={siblings}
          onOpenSibling={onOpenSibling}
          selectedFileId={selectedFileId}
          onSelectFile={handleSelectFile}
        />
      </ScreenContent>
    </SheetPane>
  );
}

type ReviewSheetProps = StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly repositoryPath?: string;
  /** A turn's changed file to open at, from a chat file link's Open diff. */
  readonly turnCount?: number;
  readonly sectionId?: string;
  readonly path?: string;
  /** Without room for the tree beside the diff: "diff" shows the diff, otherwise the tree. */
  readonly view?: "diff";
}>;

export function ReviewSheet(props: ReviewSheetProps) {
  const gt = useGT();
  const reduceMotion = useReduceMotionEnabled();
  const { nativeReviewDiffStyle } = useAppearanceCodeSurface();
  const { panes } = useWorkspacePaneState();
  const window = useWindowDimensions();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const { themeAppearance: selectedTheme } = useAppearancePreferences();
  const {
    environmentId,
    threadId,
    turnCount: initialTurnCount,
    path: initialPath,
  } = props.route.params;
  // UIKit floats the inspector over a portrait page, so there the tree takes the screen instead.
  const treeBesideDiff = panes.supportsAuxiliaryPane && window.width > window.height;
  const showsTreeScreen = !treeBesideDiff && props.route.params.view !== "diff";
  const environment = useEnvironmentPresentation(environmentId);
  const retryEnvironment = useRetryEnvironment();
  const isEnvironmentReady = environment.presentation?.connection.phase === "connected";
  const { draftMessage, draftContext } = useThreadDraftForThread({ environmentId, threadId });
  const reviewCache = useReviewCacheForThread({ environmentId, threadId });
  const [gitRepositoryPath, setGitRepositoryPath] = useState<string | null>(
    props.route.params.repositoryPath ?? null,
  );
  const topContentInset = useContentTopInset();
  const bottomContentInset = useSheetContentBottomInset();

  const {
    error,
    canReadFiles,
    fileCwd,
    repositoryRoot,
    reviewSections,
    gitChoices,
    gitRepository,
    gitCwd,
    selectedSection: activeSection,
    refreshSelectedSection,
    selectSection,
    isSelectedSectionPending,
  } = useReviewSections({
    enabled: isEnvironmentReady,
    environmentId,
    threadId,
    reviewCache,
    repositoryPath: gitRepositoryPath,
  });
  const selectedSection =
    activeSection === null ? null : reviewSectionForRepository(activeSection, gitRepository);
  const gitRepositoryName = activeSection?.kind === "turn" ? null : gitRepository?.name;
  useReviewDiffPrewarming({
    threadKey: reviewCache.threadKey,
    sections: reviewSections.map((section) => reviewSectionForRepository(section, gitRepository)),
    selectedSectionId: selectedSection?.id ?? null,
  });
  const [repositorySelection, setRepositorySelection] = useState<{
    readonly sectionId: string;
    readonly key: string;
  } | null>(null);
  const repositoryGroups = selectedSection?.repositoryGroups;
  const selectedRepository =
    repositorySelection !== null && repositorySelection.sectionId === selectedSection?.id
      ? (repositoryGroups?.find((group) => group.key === repositorySelection.key) ?? null)
      : null;
  const initialSectionId =
    initialTurnCount === undefined
      ? (props.route.params.sectionId ?? CHANGES_SECTION_ID)
      : getReviewSectionIdForCheckpoint({ checkpointTurnCount: initialTurnCount });
  const initialFilePath = selectedSection?.id === initialSectionId ? initialPath : undefined;
  const {
    headerDiffSummary,
    nativeReviewDiffData,
    parsedDiff,
    allFiles,
    fileFilter,
    pendingReviewCommentCount,
    sectionFiles,
    loadVisibleFile,
    isPending: areFilePatchesPending,
  } = useReviewDiffData({
    threadKey: reviewCache.threadKey,
    environmentId,
    cwd: gitCwd,
    selectedSection,
    draftMessage,
    draftContext,
    includePath: initialFilePath,
    repositoryFilter:
      selectedRepository === null || repositoryGroups === undefined
        ? null
        : {
            folder: selectedRepository.relativePath,
            folders: repositoryGroups.map((group) => group.relativePath).join("\0"),
          },
  });
  // Expo may return null before registration or in older binaries; use the fallback.
  const NativeReviewDiffView = resolveNativeReviewDiffView();
  const nativeReviewDiffViewRef = useRef<NativeReviewDiffViewHandle>(null);
  const showcasedReviewDrawRef = useRef<string | null>(null);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const handlePullToRefresh = async () => {
    setIsPullRefreshing(true);
    if (siblingFolders) siblingQuery.refresh();
    await refreshSelectedSection();
    setIsPullRefreshing(false);
  };
  const isRefreshing = isPullRefreshing || isSelectedSectionPending || areFilePatchesPending;
  const isFallbackLoadingStatus =
    selectedSection?.isLoading === true && selectedSection.diff === null && !error;
  // A refresh that starts programmatically adds its height to the native top inset and
  // subtracts it when it ends. If topContentInset changes in between, the inset ends up
  // short and the content sits under the header, so the fallback ScrollView and tree start over.
  const [fallbackInset, setFallbackInset] = useState(topContentInset);
  const [fallbackScrollViewKey, setFallbackScrollViewKey] = useState(0);
  if (fallbackInset !== topContentInset) {
    setFallbackInset(topContentInset);
    if (isRefreshing) setFallbackScrollViewKey((key) => key + 1);
  }
  const reviewFileNavigatorRef = useRef<ReviewFileNavigatorHandle>(null);
  const initialFileId =
    initialFilePath === undefined
      ? undefined
      : nativeReviewDiffData.files.find((file) => file.path === initialFilePath)?.id;
  const reviewFiles = parsedDiff.kind === "files" ? parsedDiff.files : [];
  // Hidden files keep their viewed and expanded state for when they are shown again.
  const fileVisibility = useReviewFileVisibility({
    threadKey: reviewCache.threadKey,
    sectionId: selectedSection?.id ?? null,
    files: allFiles,
    sectionFiles,
    cachedExpandedFileIds: selectedSection?.id
      ? reviewCache.expandedFileIdsBySection[selectedSection.id]
      : undefined,
    cachedViewedFileIds: selectedSection?.id
      ? reviewCache.viewedFileIdsBySection[selectedSection.id]
      : undefined,
    startsFolded: useAtomValue(diffFilesCollapsedAtom),
    openedPath: initialFilePath,
  });
  const { collapsedFileIds, toggleExpandedFile, toggleViewedFile, viewedFileIds } = fileVisibility;
  const [quotedToastCount, setQuotedToastCount] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the quote confirmation toast after a short delay
  useEffect(() => {
    if (quotedToastCount === 0) return;
    const timer = setTimeout(() => setQuotedToastCount(0), 2200);
    return () => clearTimeout(timer);
  }, [quotedToastCount]);
  const commentSelection = useReviewCommentSelectionController({
    environmentId,
    threadId,
    selectedSection,
    nativeReviewDiffData,
    onQuoted: () => setQuotedToastCount((count) => count + 1),
  });
  const selectionBottomInset =
    commentSelection.selectionAction === null
      ? 0
      : commentSelection.selectionAction.onQuote || commentSelection.selectionAction.onOpenComment
        ? 128
        : 80;
  const effectiveBottomContentInset = bottomContentInset + selectionBottomInset;
  const reviewContentKey = selectedSection
    ? `${selectedSection.id}:${selectedRepository?.key ?? ""}`
    : null;
  const nativeBridge = useNativeReviewDiffBridge({
    threadKey: reviewCache.threadKey,
    sectionId: reviewContentKey,
    diff: selectedSection?.diff,
    data: nativeReviewDiffData,
    collapsedFileIds,
    viewedFileIds,
    selectedRowIds: commentSelection.selectedRowIds,
    canHighlight: parsedDiff.kind === "files",
  });
  const showcaseReviewKey =
    SHOWCASE_ENABLED && parsedDiff.kind === "files" && selectedSection
      ? `${reviewCache.threadKey}:${selectedSection.id}:${nativeBridge.tokensResetKey}:${nativeBridge.themeId}`
      : null;
  const handleNativeDebug = (event: NativeSyntheticEvent<Record<string, unknown>>) => {
    nativeBridge.onDebug(event);
    if (
      showcaseReviewKey === null ||
      showcasedReviewDrawRef.current === showcaseReviewKey ||
      !isNativeReviewDiffDrawEvent(event.nativeEvent)
    ) {
      return;
    }
    showcasedReviewDrawRef.current = showcaseReviewKey;
    reportShowcaseSceneRendered({ scene: "review", themeId: nativeBridge.themeId });
  };

  const handleSelectRepository = (key: string | null) => {
    commentSelection.clearSelection();
    setRepositorySelection(
      key === null || !selectedSection ? null : { sectionId: selectedSection.id, key },
    );
  };
  const [revealDone, setRevealDone] = useState(false);
  const handleSelectFile = async (fileId: string | null) => {
    setRevealDone(true);
    loadVisibleFile(fileId, true);
    commentSelection.clearSelection();
    if (fileId !== null && collapsedFileIds.includes(fileId)) {
      toggleExpandedFile(fileId);
    }
    const nativeView = nativeReviewDiffViewRef.current;
    if (!nativeView) return;
    const result = await settlePromise(() =>
      fileId === null
        ? nativeView.scrollToTop(!reduceMotion)
        : nativeView.scrollToFile(fileId, !reduceMotion),
    );
    if (AsyncResult.isFailure(result)) {
      console.error("[review] Failed to navigate to diff file", squashAtomCommandFailure(result));
    }
  };
  const handleVisibleFileChange = (
    event: NativeSyntheticEvent<{ readonly fileId?: string | null }>,
  ) => {
    const fileId = event.nativeEvent.fileId;
    if (!revealDone && fileId && fileId === initialFileId) {
      setRevealDone(true);
      if (collapsedFileIds.includes(fileId)) toggleExpandedFile(fileId);
    }
    loadVisibleFile(fileId ?? null);
    reviewFileNavigatorRef.current?.setVisibleFile(event.nativeEvent.fileId ?? null);
  };
  const reviewTreeFiles: ReadonlyArray<ReviewTreeFile> = reviewFiles.map((file) => ({
    id: file.id,
    path: file.path,
    status: reviewFileStatus(file.changeType),
    additions: file.additions,
    deletions: file.deletions,
  }));
  const [showSiblings, setShowSiblings] = useState(true);
  const canShowSiblings = canReadFiles && fileCwd && (showsTreeScreen || treeBesideDiff);
  const siblingFolders =
    showSiblings && canShowSiblings
      ? diffSiblingFolders(reviewTreeFiles, (filePath) =>
          resolveDiffPathForWorkspace({
            filePath,
            workspaceRoot: fileCwd,
            repositoryRoot: repositoryGroups ? undefined : repositoryRoot,
          }),
        )
      : null;
  const siblingQuery = useEnvironmentQuery(
    fileCwd && siblingFolders?.directories.length
      ? projectEnvironment.diffSiblingFiles({
          environmentId,
          input: { cwd: fileCwd, directories: siblingFolders.directories },
        })
      : null,
  );
  const siblings =
    siblingFolders?.siblings(
      siblingQuery.data ?? [],
      (path) => !fileFilter.hideTestFiles || !isHiddenDiffFile(fileFilter.rules, path),
    ) ?? new Map<string, string>();
  const handleOpenSibling = (path: string) => {
    if (!fileCwd) return;
    navigation.dispatch(
      StackActions.push("ThreadFile", {
        environmentId,
        threadId,
        cwd: fileCwd,
        path: path.split("/"),
      }),
    );
  };
  const handleOpenFileDiff = (fileId: string) => {
    const file = reviewFiles.find((candidate) => candidate.id === fileId);
    if (!file || !selectedSection || !reviewCache.threadKey) return;
    // The diff expands a revealed file once it scrolls into view, which a first file never does.
    if (collapsedFileIds.includes(fileId)) toggleExpandedFile(fileId);
    navigation.dispatch(
      StackActions.push("ThreadReview", {
        environmentId,
        threadId,
        view: "diff",
        sectionId: selectedSection.id,
        ...(gitRepositoryPath ? { repositoryPath: gitRepositoryPath } : {}),
        path: file.path,
      }),
    );
  };
  const renderInspector = () => (
    <ReviewFileNavigator
      iconTheme={fileFilter.rules.iconTheme}
      ref={reviewFileNavigatorRef}
      files={reviewTreeFiles}
      siblings={siblings}
      onOpenSibling={handleOpenSibling}
      sectionId={selectedSection?.id ?? null}
      onSelectFile={(fileId) => void handleSelectFile(fileId)}
    />
  );

  const handleNativeToggleFile = (event: NativeSyntheticEvent<{ readonly fileId?: string }>) => {
    const { fileId } = event.nativeEvent;
    if (fileId) {
      setRevealDone(true);
      loadVisibleFile(fileId, true);
      toggleExpandedFile(fileId);
    }
  };

  const handleNativeToggleViewedFile = (
    event: NativeSyntheticEvent<{ readonly fileId?: string }>,
  ) => {
    const { fileId } = event.nativeEvent;
    if (fileId) {
      toggleViewedFile(fileId);
    }
  };

  const parsedDiffNotice =
    parsedDiff.kind === "files" || parsedDiff.kind === "raw" ? parsedDiff.notice : null;
  const hasCachedSelectedDiff = selectedSection?.diff != null;
  const hasAnyCachedDiff = reviewSections.some((section) => section.diff != null);
  const sectionMenu = buildReviewSectionMenu(reviewSections);
  const { showConnectionNotice, showSectionToolbar } = resolveReviewAvailability({
    hasEnvironmentPresentation: environment.isReady,
    isEnvironmentConnected: isEnvironmentReady,
    hasCachedSelectedDiff,
    hasAnyCachedDiff,
  });
  const handleRetryEnvironment = () => {
    void retryEnvironment(environmentId);
  };
  const handleReturnToThread = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };
  const androidHeaderSubtitle = [
    activeSection?.title,
    selectedRepository?.name ?? gitRepositoryName,
    headerDiffSummary.additions,
    headerDiffSummary.deletions,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  const showsNativeDiff =
    !showConnectionNotice &&
    selectedSection !== null &&
    parsedDiff.kind === "files" &&
    NativeReviewDiffView !== null;
  const showChangedFilesPane = showsNativeDiff && treeBesideDiff;
  const showTree = showsNativeDiff && showsTreeScreen;

  const allFilesHidden = reviewFiles.length === 0 && fileFilter.hiddenCount > 0;
  const hidesConfiguredFiles = fileFilter.rules.hidden.length > 0;
  const listHeader = (() => {
    const children: ReactElement[] = [];

    if (error) {
      children.push(
        <ContentBand key="review-error">
          <Text className="text-sm font-t3-bold text-foreground">
            <T>Review unavailable</T>
          </Text>
          <Text className="text-xs leading-normal text-foreground-muted">{error}</Text>
        </ContentBand>,
      );
    }

    if (parsedDiffNotice) {
      children.push(<ReviewNotice key="review-notice" notice={parsedDiffNotice} />);
    }

    if (selectedSection?.unlistedRepositories) {
      children.push(
        <ContentBand key="review-unlisted-repositories">
          <Text className="text-xs leading-normal text-foreground-muted">
            <T>
              This turn's changes in <Var>{selectedSection.unlistedRepositories.join(", ")}</Var>{" "}
              cannot be listed.
            </T>
          </Text>
        </ContentBand>,
      );
    }

    if (allFilesHidden) {
      children.push(
        <EmptyState
          key="review-tests-hidden"
          title={hidesConfiguredFiles ? gt`Only hidden files changed` : gt`Only test files changed`}
          detail={
            hidesConfiguredFiles
              ? gt`Test files and ${{ setting: "t3.json hiddenFiles" }} are hidden from this review.`
              : gt`Test files are hidden from this review.`
          }
          action={
            <Button
              label={hidesConfiguredFiles ? gt`Show hidden files` : gt`Show test files`}
              tone="contrast"
              onPress={fileFilter.showAll}
            />
          }
          variant="plain"
        />,
      );
    }

    if (children.length === 0) {
      return null;
    }

    return <>{children}</>;
  })();
  const headerSubtitle = [
    selectedRepository?.name ?? gitRepositoryName,
    headerDiffSummary.additions,
    headerDiffSummary.deletions,
    pendingReviewCommentCount > 0
      ? gt`${plural(
          { count: pendingReviewCommentCount },
          {
            one: gtPart`${{ count: pendingReviewCommentCount }} comment`,
            other: gtPart`${{ count: pendingReviewCommentCount }} comments`,
          },
        )}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const headerTitleText = activeSection?.title ?? gt`Review changes`;
  const navigationState = navigation.getState();
  const returnsToFiles =
    navigationState?.routes[navigationState.index - 1]?.name === "ThreadReview";

  return (
    <>
      {showChangedFilesPane ? (
        <Inspector
          revealKey={`${environmentId}:${threadId}`}
          content={{ active: "changes", panes: [{ key: "changes", render: renderInspector }] }}
        />
      ) : null}
      <ReviewHeader
        environmentId={environmentId}
        threadId={threadId}
        title={headerTitleText}
        subtitle={headerSubtitle}
        androidSubtitle={androidHeaderSubtitle}
        selectedThreadCwd={gitRepository === null ? gitCwd : null}
        gitChoices={gitChoices}
        onSelectGitRepository={(path) => {
          commentSelection.clearSelection();
          setGitRepositoryPath(path);
          if (!activeSection || activeSection.kind === "turn") selectSection("git:working-tree");
        }}
        sectionMenu={sectionMenu}
        selectedSection={activeSection}
        showSectionToolbar={showSectionToolbar}
        showChangedFilesToggle={showChangedFilesPane}
        selectedRepositoryKey={selectedRepository?.key ?? null}
        onSelectRepository={handleSelectRepository}
        fileFilter={fileFilter}
        showSiblings={showSiblings}
        toggleSiblings={canShowSiblings ? () => setShowSiblings((shown) => !shown) : null}
        showWordWrapToggle={showsNativeDiff && !showTree}
        backLabel={returnsToFiles ? gt`Back to files` : gt`Back to chat`}
        onRefresh={handlePullToRefresh}
        onSelectSection={selectSection}
        onReturnToThread={handleReturnToThread}
      />

      <ScreenContent>
        <View className="flex-1 bg-sheet">
          {showConnectionNotice ? (
            <View className="flex-1" style={{ paddingTop: topContentInset }}>
              <EnvironmentConnectionNotice
                environmentLabel={
                  environment.presentation?.entry.target.label ??
                  gt({ context: "fallback name for a server" })`Environment`
                }
                connection={
                  environment.presentation?.connection ?? {
                    phase: "available",
                    error: null,
                    traceId: null,
                  }
                }
                resource="review"
                onRetry={handleRetryEnvironment}
              />
            </View>
          ) : showTree ? (
            <View
              className="flex-1"
              style={listHeader ? { paddingTop: topContentInset } : undefined}
            >
              {listHeader}
              <ReviewFileTree
                iconTheme={fileFilter.rules.iconTheme}
                key={selectedSection?.id}
                listKey={fallbackScrollViewKey}
                files={reviewTreeFiles}
                siblings={siblings}
                onOpenSibling={handleOpenSibling}
                selectedFileId={null}
                onSelectFile={handleOpenFileDiff}
                refreshControl={
                  <RefreshControl
                    refreshing={isRefreshing}
                    onRefresh={() => void handlePullToRefresh()}
                  />
                }
                contentInset={{
                  top: listHeader ? 0 : topContentInset,
                  bottom: bottomContentInset,
                }}
              />
            </View>
          ) : selectedSection &&
            parsedDiff.kind === "files" &&
            NativeReviewDiffView &&
            !allFilesHidden ? (
            <View
              className="flex-1"
              style={{
                backgroundColor: nativeBridge.theme.background,
              }}
            >
              <View
                className="min-w-0 flex-1"
                style={listHeader ? { paddingTop: topContentInset } : undefined}
              >
                {listHeader}
                <View className="min-w-0 flex-1" collapsable={false}>
                  {/* oxlint-disable-next-line react/static-components -- The resolver returns a cached native component with stable identity. */}
                  <NativeReviewDiffView
                    collapsable={false}
                    testID="review-native-diff-view"
                    loadingFallback={
                      <View style={contentStatusContainerStyle}>
                        <ContentStatus loading detail={gt`Loading diff…`} />
                      </View>
                    }
                    refreshing={
                      isPullRefreshing || isSelectedSectionPending || areFilePatchesPending
                    }
                    onPullToRefresh={() => void handlePullToRefresh()}
                    style={StyleSheet.absoluteFill}
                    appearanceScheme={selectedTheme}
                    collapsedFileIdsJson={nativeBridge.collapsedFileIdsJson}
                    collapsedCommentIdsJson={nativeBridge.collapsedCommentIdsJson}
                    contentResetKey={`${reviewCache.threadKey}:${reviewContentKey}`}
                    initialFileId={revealDone ? "" : (initialFileId ?? "")}
                    contentWidth={NATIVE_REVIEW_DIFF_CONTENT_WIDTH}
                    contentInsetTop={listHeader ? 0 : topContentInset}
                    contentInsetBottom={effectiveBottomContentInset}
                    nativeViewRef={nativeReviewDiffViewRef}
                    rowHeight={nativeReviewDiffStyle.rowHeight}
                    rowsJson={nativeBridge.rowsJson}
                    selectedRowIdsJson={nativeBridge.selectedRowIdsJson}
                    styleJson={nativeBridge.styleJson}
                    themeJson={nativeBridge.themeJson}
                    tokensPatchJson={nativeBridge.tokensPatchJson}
                    tokensResetKey={nativeBridge.tokensResetKey}
                    viewedFileIdsJson={nativeBridge.viewedFileIdsJson}
                    onDebug={handleNativeDebug}
                    onPressLine={commentSelection.onPressLine}
                    onVisibleFileChange={handleVisibleFileChange}
                    onToggleComment={nativeBridge.onToggleComment}
                    onToggleFile={handleNativeToggleFile}
                    onToggleViewedFile={handleNativeToggleViewedFile}
                  />
                </View>
              </View>
            </View>
          ) : (
            <ScrollView
              key={fallbackScrollViewKey}
              contentContainerStyle={
                parsedDiff.kind === "empty" || !selectedSection
                  ? contentStatusContainerStyle
                  : undefined
              }
              contentInsetAdjustmentBehavior="never"
              contentInset={{ top: topContentInset, bottom: effectiveBottomContentInset }}
              contentOffset={{ x: 0, y: -topContentInset }}
              automaticallyAdjustsScrollIndicatorInsets={false}
              scrollIndicatorInsets={{ top: topContentInset, bottom: effectiveBottomContentInset }}
              showsVerticalScrollIndicator={false}
              className="flex-1"
              refreshControl={
                // Fallback and empty states need refresh controls; only Android has an explicit refresh menu.
                // While "Loading diff…" shows, a second spinner above it would push it down.
                <RefreshControl
                  refreshing={isPullRefreshing || (isRefreshing && !isFallbackLoadingStatus)}
                  onRefresh={() => void handlePullToRefresh()}
                />
              }
            >
              {listHeader}
              {!selectedSection ? (
                error ? null : (
                  <ContentStatus
                    title={gt`No review diffs`}
                    detail={gt`This thread has no ready turn diffs and the worktree diff is empty.`}
                  />
                )
              ) : error && selectedSection.diff === null ? null : isFallbackLoadingStatus ? (
                <ContentStatus loading detail={gt`Loading diff…`} />
              ) : parsedDiff.kind === "empty" ? (
                <ContentStatus
                  title={gt`No changes`}
                  detail={selectedSection.subtitle ?? gt`This diff is empty.`}
                />
              ) : parsedDiff.kind === "raw" ? (
                <ContentBand spacing="roomy">
                  <Text className="text-xs leading-normal text-foreground-muted">
                    {parsedDiff.reason}
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false}>
                    <Text selectable className="font-mono text-xs leading-relaxed text-foreground">
                      {parsedDiff.text}
                    </Text>
                  </ScrollView>
                </ContentBand>
              ) : parsedDiff.kind === "files" && !allFilesHidden ? (
                <ContentBand spacing="roomy">
                  <Text className="text-xs leading-normal text-foreground-muted">
                    <T>Native diff view unavailable. Showing the raw patch.</T>
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false}>
                    <Text selectable className="font-mono text-xs leading-relaxed text-foreground">
                      {selectedSection?.diff ?? ""}
                    </Text>
                  </ScrollView>
                </ContentBand>
              ) : null}
            </ScrollView>
          )}
          <ReviewSelectionActionBar
            bottomInset={insets.bottom}
            action={commentSelection.selectionAction}
            onClear={commentSelection.clearSelection}
          />
          {quotedToastCount > 0 ? (
            <View
              pointerEvents="none"
              className="absolute inset-x-6 z-50"
              style={{ bottom: insets.bottom + 12 }}
            >
              <Toast message={gt`Quoted in draft`} singleLine />
            </View>
          ) : null}
        </View>
      </ScreenContent>
    </>
  );
}
