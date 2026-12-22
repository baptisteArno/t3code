import {
  approvalTextParts,
  derivePendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { RelayAgentAwarenessPhase } from "@t3tools/contracts/relay";
import { chatMarkdownImageSources } from "@t3tools/shared/markdownPipeline";
import { markdownPlainText } from "@t3tools/shared/markdownPlainText";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import * as Schema from "effect/Schema";

import { truncateText } from "../../src/agentActivity/agentActivityPayloads.ts";
import type { NotificationSource } from "./threadAgentActivity.ts";

const MAX_BODY_LENGTH = 900;
// A choice is a button under the notification; iOS cuts a longer list.
const MAX_CHOICES = 6;
// Approving from a notification is only offered when all of what it runs is on screen.
const MAX_APPROVAL_LENGTH = 300;
const MAX_APPROVAL_LINES = 8;
const VERBATIM_COMMAND_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);
// The formats an iOS notification attachment accepts.
const IMAGE_PATH = /^\/(?!\/).*\.(?:png|jpe?g|gif)$/i;

/** What the user's action on a notification may touch, decided when it was sent. */
export const NotificationTarget = Schema.Union([
  Schema.Struct({ type: Schema.Literal("thread") }),
  Schema.Struct({
    type: Schema.Literal("question"),
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    questionId: Schema.String,
    /** The answer each choice button submits, in the order shown. */
    choices: Schema.Array(Schema.String),
    allowsReply: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("approval"),
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  }),
]);
export type NotificationTarget = typeof NotificationTarget.Type;

export interface NotificationContent {
  readonly body: string;
  readonly imagePath: string | null;
  /** Null when the notification can only open the thread. */
  readonly target: NotificationTarget | null;
  /** The choice buttons' titles, matching `target.choices`. */
  readonly choiceLabels: ReadonlyArray<string>;
}

export type NotificationThread = Pick<
  OrchestrationV2ThreadProjection,
  "runtimeRequests" | "turnItems"
>;

const openOnly = (body: string): NotificationContent => ({
  body,
  imagePath: null,
  target: null,
  choiceLabels: [],
});

const LONG_LABEL = 30;
const MAX_LABEL = 80;

const joinLines = (lines: ReadonlyArray<string | null | undefined>) =>
  lines.filter((line) => line?.trim()).join("\n");

function questionContent(threadId: ThreadId, input: ThreadPendingUserInput): NotificationContent {
  const [question, ...others] = input.questions;
  if (question === undefined) return openOnly("");
  if (others.length > 0) {
    return openOnly(
      input.questions.map((entry, index) => `${index + 1}. ${entry.question}`).join("\n"),
    );
  }
  // A button shows neither a description nor the end of a long label, so the text lists them.
  const listed = question.options.some(
    ({ label, description }) =>
      label.length > LONG_LABEL || (description !== undefined && description !== label),
  );
  const options = question.options.map(({ label, description }) =>
    description && description !== label ? `• ${label}: ${description}` : `• ${label}`,
  );
  // The source, not its plain text: `src/*.ts, lib/*.js` or a link's target must not disappear
  // from what a button answers.
  const text = question.question;
  const body = joinLines([text, ...(listed ? options : [])]);
  const choices = question.options.flatMap((option) => {
    const answers = buildPendingUserInputAnswers([question], {
      [question.id]: { selectedOptionValues: [option.value ?? option.label] },
    });
    const answer = answers?.[question.id];
    return typeof answer === "string" ? [{ label: option.label, answer }] : [];
  });
  const answerable =
    input.responseCapability !== "not_resumable" &&
    !question.multiSelect &&
    choices.length === question.options.length &&
    choices.length <= MAX_CHOICES &&
    body.length <= MAX_BODY_LENGTH &&
    question.options.every(
      (option) => option.label.length <= MAX_LABEL && option.preview === undefined,
    );
  const allowsReply = question.allowCustomAnswer !== false;
  if (!answerable || (choices.length === 0 && !allowsReply)) {
    return openOnly(joinLines([text, ...options]));
  }
  return {
    body,
    imagePath: null,
    target: {
      type: "question",
      threadId,
      requestId: input.requestId,
      questionId: question.id,
      choices: choices.map((choice) => choice.answer),
      allowsReply,
    },
    choiceLabels: choices.map((choice) => choice.label),
  };
}

function approvalContent(
  threadId: ThreadId,
  approval: ThreadPendingApproval,
  turnItems: NotificationThread["turnItems"],
): NotificationContent {
  const body = joinLines([approval.appName, approval.detail, approval.reason]);
  const accept = approval.options?.find((option) => option.decision === "accept");
  const offered =
    approval.options === undefined ||
    (accept !== undefined &&
      accept.warning === undefined &&
      approval.options.some((option) => option.decision === "decline"));
  const detail = approval.detail?.trim() ?? "";
  const asked = turnItems.find(
    (item) => item.type === "approval_request" && item.requestId === approval.requestId,
  )?.nativeItemRef;
  // For anything but a shell command, a provider may only send a summary of what it will do, and
  // ACP agents may name a command by a part of it. Codex adds lines about the folder and the
  // network below the command.
  const showsCommand = turnItems.some(
    (item) =>
      item.type === "command_execution" &&
      asked != null &&
      VERBATIM_COMMAND_DRIVERS.has(asked.driver) &&
      item.nativeItemRef?.nativeId === asked.nativeId &&
      item.input.trim() !== "" &&
      `${detail}\n`.startsWith(`${item.input.trim()}\n`),
  );
  const wholeOnScreen =
    showsCommand &&
    body.length <= MAX_APPROVAL_LENGTH &&
    body.split("\n").length <= MAX_APPROVAL_LINES &&
    approvalTextParts(body).parts.every((part) => part.named !== true);
  return {
    ...openOnly(`Approval: ${body}`),
    target:
      approval.responseCapability === "live" &&
      approval.pushHooks === undefined &&
      offered &&
      wholeOnScreen
        ? { type: "approval", threadId, requestId: approval.requestId }
        : null,
  };
}

function waitContent(
  request: NotificationSource["request"],
  thread: NotificationThread,
): NotificationContent {
  if (request !== null) {
    const { approvals, userInputs } = derivePendingThreadRequests(thread);
    const approval = approvals.find((entry) => entry.requestId === request.requestId);
    if (approval) return approvalContent(request.threadId, approval, thread.turnItems);
    const input = userInputs.find((entry) => entry.requestId === request.requestId);
    if (input) return questionContent(request.threadId, input);
  }
  const card = thread.turnItems.findLast(
    (item) =>
      (item.type === "secret_request" && item.secretStatus === "pending") ||
      (item.type === "link_request" && item.linkStatus === "pending"),
  );
  if (card?.type === "secret_request") return openOnly(joinLines([card.label, card.reason]));
  return openOnly(card?.type === "link_request" ? card.reason : "");
}

function hostImagePath(destination: string): Array<string> {
  const source = classifyMarkdownImageSource(destination);
  return source._tag === "WorkspaceFile" && IMAGE_PATH.test(source.path) ? [source.path] : [];
}

function runContent(source: NotificationSource, thread: NotificationThread): NotificationContent {
  const reply = thread.turnItems.findLast(
    (item) =>
      item.type === "assistant_message" &&
      item.runId === source.latestRunId &&
      item.text.trim().length > 0,
  );
  const text = reply?.type === "assistant_message" ? reply.text : "";
  return {
    body: markdownPlainText(text),
    imagePath: chatMarkdownImageSources(text).flatMap(hostImagePath)[0] ?? null,
    target: { type: "thread" },
    choiceLabels: [],
  };
}

/**
 * What a notification about a phase change says, or null when the thread holds nothing to say.
 * The body is empty for a reply that is only an image.
 */
export function notificationContent(input: {
  readonly phase: RelayAgentAwarenessPhase | undefined;
  readonly source: NotificationSource;
  readonly thread: NotificationThread;
}): NotificationContent | null {
  const { source, thread } = input;
  const content = (() => {
    switch (input.phase) {
      case "waiting_for_approval":
      case "waiting_for_input":
        return waitContent(source.request, thread);
      case "failed":
        return {
          ...openOnly(source.lastError ? `Failed: ${source.lastError}` : ""),
          target: { type: "thread" } as const,
        };
      case "completed":
        return runContent(source, thread);
      default:
        return null;
    }
  })();
  if (content === null || (content.body.trim() === "" && content.imagePath === null)) return null;
  return { ...content, body: truncateText(content.body, MAX_BODY_LENGTH) };
}

export const agentAlertContent = (alert: {
  readonly body: string;
  readonly imagePath?: string | undefined;
}): NotificationContent => ({
  body: alert.body,
  imagePath: alert.imagePath && IMAGE_PATH.test(alert.imagePath) ? alert.imagePath : null,
  target: { type: "thread" },
  choiceLabels: [],
});
