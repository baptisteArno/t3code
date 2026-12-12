import {
  TurnItemId,
  NodeId,
  MessageId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  WORKSPACE_MISSING_ERROR_CODE,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2RunStatus,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import {
  usageLimitBlockedRun,
  usageLimitNoticeResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  canResumeThread,
  deriveThreadResponses,
  deriveLatestThreadRun,
  deriveResumableRunId,
  deriveRunSpans,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  formatSelectedEffort,
  isBackgroundWorkStopPending,
  presentRunStop,
  responseWaitedMs,
  runIdsByResponse,
  threadRuntimeHasInterruptibleRun,
  deriveThreadPendingBackgroundTasks,
  workedForLabel,
} from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

function request(
  id: string,
  status: OrchestrationV2RuntimeRequest["status"],
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make(id),
    nodeId: NodeId.make(`node-${id}`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status,
    responseCapability: { type: "not_resumable", reason: "Session ended." },
    createdAt: now,
    resolvedAt: status === "pending" ? null : now,
  };
}

function run(id: string, ordinal: number, status: OrchestrationV2RunStatus) {
  return {
    id: RunId.make(id),
    threadId: v2Projection.thread.id,
    ordinal,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: status === "queued" ? null : now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

describe("thread execution presentation", () => {
  it("derives the current root failure without inheriting errors from children or previous runs", () => {
    const failed = { ...run("limited", 1, "failed"), rootNodeId: NodeId.make("root") };
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed], turnItems: [item] };
    expect(deriveThreadRuntime(projection)).toMatchObject({
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
      lastErrorSource: "limit-error@2026-07-28T10:00:00.000Z",
    });
    // A retried run fails again through the same item, so only its failure time tells it apart.
    const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
    const source = (input: Partial<Parameters<typeof deriveThreadRuntime>[0]>) =>
      deriveThreadRuntime({ ...projection, ...input })?.lastErrorSource;
    expect(source({ turnItems: [{ ...item, completedAt: later, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:05:00.000Z",
    );
    expect(source({ turnItems: [{ ...item, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    const session = (lastError: string) => ({
      id: ProviderSessionId.make("failed-session"),
      driver: ProviderDriverKind.make("pi"),
      providerInstanceId: v2Projection.thread.providerInstanceId,
      status: "error" as const,
      cwd: "/repo",
      model: null,
      capabilities: {} as never,
      createdAt: now,
      updatedAt: later,
      lastError,
    });
    // A session that repeats the failure keeps its source, whatever the session's own updates.
    expect(source({ providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    // Otherwise a session error belongs to the latest ended run, kept while a newer run starts.
    const ended = { ...failed, completedAt: now };
    const starting = [ended, run("next", 2, "starting")];
    expect(source({ runs: [ended], providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, nodeId: NodeId.make("child") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({
        ...projection,
        runs: [{ ...failed, rootNodeId: NodeId.make("new-root") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, run("new", 2, "running")] }),
    ).toMatchObject({ status: "running", lastError: null, lastErrorClass: null });
  });

  it.each([
    {
      name: "a provider without native resume",
      nativeResume: false,
      delivered: true,
      resumes: false,
    },
    { name: "an undelivered message", nativeResume: false, delivered: false, resumes: true },
    { name: "a provider with native resume", nativeResume: true, delivered: true, resumes: true },
    {
      name: "a session from an older server",
      nativeResume: undefined,
      delivered: true,
      resumes: true,
    },
  ])("offers to resume an interrupted run on $name", ({ nativeResume, delivered, resumes }) => {
    const providerThreadId = ProviderThreadId.make("stopped-thread");
    const sessionId = ProviderSessionId.make("stopped-session");
    const attemptId = RunAttemptId.make("stopped-attempt");
    const stopped = { ...run("stopped", 1, "interrupted"), providerThreadId };
    const projection = {
      ...v2Projection,
      runs: [stopped],
      attempts: [{ id: attemptId, runId: stopped.id, attemptOrdinal: 1, reason: "initial" }],
      providerTurns: delivered ? [{ runAttemptId: attemptId }] : [],
      providerThreads: [{ id: providerThreadId, providerSessionId: sessionId }],
      providerSessions: [
        { id: sessionId, capabilities: { turns: { supportsNativeResume: nativeResume } } },
      ],
    } as unknown as typeof v2Projection;
    expect(deriveResumableRunId(projection, null)).toBe(resumes ? stopped.id : null);
  });

  it("keeps a subscription limit visible while later messages stay queued", () => {
    const failed = {
      ...run("limited", 1, "failed"),
      rootNodeId: NodeId.make("root"),
      completedAt: now,
    };
    const queued = run("queued", 2, "queued");
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed, queued], turnItems: [item] };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "failed",
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    const cancelledQueued = {
      ...run("cancelled-queued", 3, "cancelled"),
      startedAt: null,
      completedAt: now,
    };
    expect(
      usageLimitBlockedRun([failed, queued, cancelledQueued], projection.turnItems, null)?.id,
    ).toBe(failed.id);
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, queued, cancelledQueued] }),
    ).toMatchObject({ status: "failed", lastErrorClass: "usage_limit" });
    const providerError = {
      ...projection,
      turnItems: [{ ...item, failure: { ...item.failure, class: "provider_error" as const } }],
    };
    expect(deriveThreadRuntime(providerError)).toMatchObject({
      status: "queued",
      lastErrorClass: null,
    });
    expect(deriveResumableRunId(providerError, deriveThreadRuntime(providerError))).toBeNull();
    const workspaceMissing = {
      ...projection,
      turnItems: [
        {
          ...item,
          failure: {
            ...item.failure,
            class: "provider_error" as const,
            code: WORKSPACE_MISSING_ERROR_CODE,
          },
        },
      ],
    };
    expect(deriveResumableRunId(workspaceMissing, deriveThreadRuntime(workspaceMissing))).toBe(
      failed.id,
    );
  });

  it("keeps live activity attached to an executing run when a newer run is queued", () => {
    const runningRun = run("run-running", 1, "running");
    const queuedRun = run("run-queued", 2, "queued");
    const projection = { ...v2Projection, runs: [queuedRun, runningRun], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(queuedRun.id);
    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: runningRun.id,
      status: "running",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "running",
      activeRunId: runningRun.id,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(true);
  });

  it("marks an open run whose provider turn already ended", () => {
    const attemptId = RunAttemptId.make("attempt-open");
    const openRun = { ...run("run-open", 1, "running"), activeAttemptId: attemptId };
    const providerTurn = (status: "running" | "failed") => ({
      id: ProviderTurnId.make("provider-turn-open"),
      providerThreadId: ProviderThreadId.make("provider-thread-open"),
      nodeId: NodeId.make("node-open"),
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    });
    const projection = (status: "running" | "failed") => ({
      ...v2Projection,
      runs: [openRun],
      providerTurns: [providerTurn(status)],
      updatedAt: now,
    });

    expect(deriveThreadActivityRun(projection("running"))?.turnEnded).toBeUndefined();
    expect(deriveThreadActivityRun(projection("failed"))).toMatchObject({
      status: "running",
      turnEnded: true,
    });
  });

  it("presents a held queue as the stopped run instead of queued work", () => {
    const interrupted = { ...run("run-interrupted", 1, "interrupted"), completedAt: now };
    const held = { ...run("run-held", 2, "queued"), queueHeld: true };
    const projection = { ...v2Projection, runs: [interrupted, held], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(interrupted.id);

    const resumed = { ...projection, runs: [interrupted, { ...held, queueHeld: false }] };
    expect(deriveThreadRuntime(resumed)).toMatchObject({ status: "queued" });

    const onlyHeld = {
      ...projection,
      runs: [held],
      thread: { ...projection.thread, activeProviderThreadId: null },
    };
    expect(deriveLatestThreadRun(onlyHeld)).toBeNull();
    expect(deriveThreadRuntime(onlyHeld)).toBeNull();
  });

  it.each([
    { name: "no requests", requests: [], runId: "run-stopped", held: false, expected: true },
    {
      name: "a pending request",
      requests: [request("approval", "pending")],
      runId: "run-stopped",
      held: false,
      expected: false,
    },
    {
      name: "only a resolved request",
      requests: [request("approval", "resolved")],
      runId: "run-stopped",
      held: false,
      expected: true,
    },
    {
      name: "a held queue with no run to continue",
      requests: [request("approval", "pending")],
      runId: null,
      held: true,
      expected: true,
    },
  ])("decides whether Resume can start with $name", ({ requests, runId, held, expected }) => {
    expect(
      canResumeThread(
        { runtimeRequests: requests },
        runId === null ? null : RunId.make(runId),
        held,
      ),
    ).toBe(expected);
  });

  it("does not expose a queued-only run as interruptible", () => {
    const queuedRun = run("run-queued", 1, "queued");
    const projection = { ...v2Projection, runs: [queuedRun], updatedAt: now };

    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: queuedRun.id,
      status: "queued",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "queued",
      activeRunId: null,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(false);
  });

  it("names a starting provider by its instance display name, falling back to the driver label", () => {
    const startingRun = run("run-starting", 1, "starting");
    const projection = { ...v2Projection, runs: [startingRun], updatedAt: now };
    const instanceId = startingRun.providerInstanceId;
    const driver = ProviderDriverKind.make("acpRegistry");

    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: "OMP" }])
        ?.providerStartingLabel,
    ).toBe("Starting OMP");
    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: undefined }])
        ?.providerStartingLabel,
    ).toBe("Starting ACP Registry");
  });
});

describe("formatSelectedEffort", () => {
  const selection = (id: string, value: string) => ({
    instanceId: ProviderInstanceId.make("pi"),
    model: "pi-model",
    options: [{ id, value }],
  });

  it("shows the picker's label for an explicit effort and keeps unknown values", () => {
    const descriptors = [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        options: [{ id: "xhigh", label: "Extra High" }],
      },
    ];
    expect(formatSelectedEffort(selection("effort", "xhigh"), descriptors)).toBe("Extra High");
    expect(formatSelectedEffort(selection("effort", "legacy"), descriptors)).toBe("legacy");
    expect(formatSelectedEffort(selection("thinking", "high"))).toBe("high");
  });
});

describe("deriveThreadResponses", () => {
  const prompt = (runId: string | null) =>
    ({ kind: "prompt", runId: runId === null ? null : RunId.make(runId) }) as const;
  const wake = (runId: string, source: OrchestrationV2NotificationSource, sourceRunId?: string) =>
    ({
      kind: "notification",
      runId: RunId.make(runId),
      source,
      ...(sourceRunId === undefined ? {} : { sourceRunId: RunId.make(sourceRunId) }),
    }) as const;
  const launch = (runId: string, subagentId: string) =>
    ({
      kind: "launch",
      runId: RunId.make(runId),
      subagentId: NodeId.make(subagentId),
      childThreadId: null,
    }) as const;
  const command = { kind: "command" } as const;
  const pullRequest = {
    kind: "monitor",
    pullRequest: { threadId: ThreadId.make("thread"), number: 1 } as never,
  } as const;
  const responsesOf = (boundaries: Parameters<typeof deriveThreadResponses>[0]) => {
    const responses = deriveThreadResponses(boundaries);
    const runs = [
      ...new Set([...boundaries].flatMap(({ runId }) => (runId === null ? [] : [runId]))),
    ];
    return {
      response: Object.fromEntries(runs.map((run) => [run, responses.responseRunId(run)])),
      latest: runs.filter(responses.isLatestRun),
    };
  };

  it.each([
    {
      name: "work the agent started carries its response on, chained to the first run",
      boundaries: [
        prompt("r1"),
        wake("r2", { kind: "delegated_task", taskIds: [] }),
        wake("r3", command),
        wake("r4", { kind: "monitor" }),
      ],
      response: { r1: "r1", r2: "r1", r3: "r1", r4: "r1" },
      latest: ["r4"],
    },
    {
      name: "a pull request watch or system notice starts its own response",
      boundaries: [
        prompt("r1"),
        wake("r2", pullRequest),
        wake("r3", command),
        wake("r4", { kind: "system" }),
      ],
      response: { r1: "r1", r2: "r2", r3: "r2", r4: "r4" },
      latest: ["r1", "r3", "r4"],
    },
    {
      name: "a prompt starts a new response, and a wake with nothing before it stands alone",
      boundaries: [
        wake("r1", command),
        prompt(null),
        wake("r2", command),
        prompt("r3"),
        wake("r4", command),
      ],
      response: { r1: "r1", r2: "r2", r3: "r3", r4: "r3" },
      latest: ["r1", "r2", "r4"],
    },
    {
      name: "a restart resumes the response it cut, so late wakes from before and after it join",
      boundaries: [
        prompt("r1"),
        launch("r1", "early"),
        wake("r2", { kind: "system" }, "r1"),
        launch("r2", "late"),
        wake("r3", { kind: "delegated_task", taskIds: [NodeId.make("early")] }),
        wake("r4", { kind: "delegated_task", taskIds: [NodeId.make("late")] }),
        prompt("r5"),
        wake("r6", { kind: "system" }, "r4"),
      ],
      response: { r1: "r1", r2: "r1", r3: "r1", r4: "r1", r5: "r5", r6: "r6" },
      latest: ["r4", "r5", "r6"],
    },
    {
      name: "a run keeps the response of its first input",
      boundaries: [
        prompt("r1"),
        wake("r2", command),
        wake("r2", pullRequest),
        wake("r3", command),
        prompt("r4"),
        wake("r1", command),
        wake("r5", command),
      ],
      response: { r1: "r1", r2: "r1", r3: "r1", r4: "r4", r5: "r4" },
      latest: ["r3", "r5"],
    },
  ])("$name", ({ boundaries, response, latest }) => {
    expect(responsesOf(boundaries)).toEqual({ response, latest });
  });
});

describe("response time", () => {
  const minute = 60_000;
  const at = (minutes: number) => DateTime.makeUnsafe(Date.UTC(2026, 6, 28, 10) + minutes * minute);
  const span = (id: string, from: number, to: number | null) => ({
    id: RunId.make(id),
    startedAt: at(from),
    completedAt: to === null ? null : at(to),
  });
  const spans = deriveRunSpans(
    [
      span("r1", 0, 5),
      span("r2", 6, 20),
      span("r3", 10, 12),
      span("r4", 38, 40),
      span("r5", 50, 52),
      span("live", 53, null),
    ],
    null,
  );
  // r1's wakes start r2 and r4; r5's wake is still going; r3 answers no boundary.
  const responses = deriveThreadResponses([
    { kind: "prompt", runId: RunId.make("r1") },
    { kind: "notification", runId: RunId.make("r2"), source: { kind: "command" } },
    { kind: "notification", runId: RunId.make("r4"), source: { kind: "command" } },
    { kind: "prompt", runId: RunId.make("r5") },
    { kind: "notification", runId: RunId.make("live"), source: { kind: "command" } },
  ]);

  const responseRuns = runIdsByResponse(spans, responses);
  const all = Number.POSITIVE_INFINITY;

  it.each([
    { name: "a single run waits for nothing", runIds: ["r3"], until: all, waited: 0 },
    {
      name: "gaps between runs add up",
      runIds: ["r1", "r2", "r4"],
      until: all,
      waited: 19 * minute,
    },
    {
      name: "a run inside another adds no gap",
      runIds: ["r1", "r2", "r3", "r4"],
      until: all,
      waited: 19 * minute,
    },
    {
      name: "a wake whose entries are all hidden still counts",
      runIds: ["r1", ...(responseRuns.get(RunId.make("r1")) ?? [])],
      until: all,
      waited: 19 * minute,
    },
    {
      name: "a run after the label's end adds no wait",
      runIds: ["r1", "r2", "r4"],
      until: 20 * minute,
      waited: minute,
    },
    {
      name: "a run still going leaves the wait unknown",
      runIds: ["r5", "live"],
      until: all,
      waited: null,
    },
    {
      name: "questions open together count once",
      runIds: ["r2"],
      until: all,
      answers: [
        [8, 12],
        [7, 10],
        [15, 16],
      ],
      waited: 6 * minute,
    },
    {
      name: "a question counts only inside the response's runs, and once across nested ones",
      runIds: ["r1", "r2", "r3"],
      until: 18 * minute,
      // From before r1's end to r2, where r3 is nested, then past the label's end.
      answers: [
        [4, 11],
        [17, 30],
      ],
      waited: 8 * minute,
    },
  ])("$name", ({ runIds, until, waited, answers = [] }) => {
    expect(
      responseWaitedMs(
        runIds.map((id) => RunId.make(id)),
        spans,
        until === all ? all : DateTime.toEpochMillis(at(until / minute)),
        answers.map(([from, to]) => ({
          startMs: DateTime.toEpochMillis(at(from!)),
          endMs: DateTime.toEpochMillis(at(to!)),
        })),
      ),
    ).toBe(waited);
  });

  it("keeps the same spans until a run starts or settles", () => {
    const runs = [span("r1", 0, 5), span("live", 6, null)];
    const first = deriveRunSpans(runs, null);
    expect(deriveRunSpans([...runs], first)).toBe(first);
    expect(deriveRunSpans([runs[0]!, span("live", 6, 9)], first)).not.toBe(first);
  });

  it.each([
    { elapsedMs: 40 * minute, waitedMs: null, subagentCount: 0, label: "Worked for 40m 0s" },
    {
      elapsedMs: 58 * minute + 50_000,
      waitedMs: 18 * minute + 10_000,
      subagentCount: 4,
      label: "Worked for 41m · waited 18m · 4 subagents",
    },
    { elapsedMs: 10_000, waitedMs: 400, subagentCount: 1, label: "Worked for 10s · 1 subagent" },
    {
      elapsedMs: 25 * 60 * minute,
      waitedMs: 24 * 60 * minute + 30 * minute,
      subagentCount: 0,
      label: "Worked for 30m · waited 24h 30m",
    },
    // A response still going keeps the plain time, subagents and all.
    { elapsedMs: 70_000, waitedMs: null, subagentCount: 2, label: "Worked for 1m 10s" },
    { elapsedMs: null, waitedMs: 5 * minute, subagentCount: 0, label: "Worked" },
  ])("labels $label", ({ label, ...time }) => {
    expect(workedForLabel(time)).toBe(label);
  });
});

describe("presentRunStop", () => {
  const signal = (type: "run_interrupt_request" | "run_interrupt_result", runId: RunId) => ({
    id: TurnItemId.make(`${type}:${runId}`),
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: type === "run_interrupt_result" ? ("interrupted" as const) : ("completed" as const),
    title: "Interrupt",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type,
    message: "Stopped by user",
  });
  const running = run("run-stopping", 1, "running");
  const request = signal("run_interrupt_request", running.id);

  it.each([
    {
      name: "a Stop the agent is winding down",
      runs: [running],
      turnItems: [request],
      state: "stopping",
    },
    {
      name: "a Stop the provider never confirmed",
      runs: [running],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a Stop that ended the run",
      runs: [running],
      turnItems: [request, signal("run_interrupt_result", running.id)],
      state: null,
    },
    {
      name: "a settled run's background work still stopping",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [request],
      state: null,
    },
    {
      name: "a settled run whose background work ignored Stop",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
  ])("presents $name", ({ runs, turnItems, state }) => {
    expect(presentRunStop({ runs, turnItems })?.state ?? null).toBe(state);
  });
});

describe("isBackgroundWorkStopPending", () => {
  const sent = { threadKey: "env:thread", taskIds: ["dev-server"], retryAt: null };
  const accepted = { ...sent, retryAt: 10_000 };

  it("ends once the stopped tasks leave, even if new work starts", () => {
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [], false)).toBe(false);
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [{ taskId: "next" }], false)).toBe(
      false,
    );
  });
});

describe("deriveThreadPendingBackgroundTasks", () => {
  const providerInstanceId = v2Projection.thread.providerInstanceId;
  const runOf = (ordinal: number, status: string) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
  });
  const itemOf = (ordinal: number, type: string, nativeId: string, input: string) => ({
    id: TurnItemId.make(`item-${nativeId}`),
    type,
    status: "running",
    title: null,
    runId: RunId.make(`run-${ordinal}`),
    nativeItemRef: { nativeId },
    input,
  });
  const projection = (overrides: object) =>
    ({ ...v2Projection, ...overrides }) as unknown as typeof v2Projection;

  it("uses the shell's full roster when older subagent rows are outside loaded history", () => {
    const pendingBackgroundTasks = [
      { taskId: "older-child-1", kind: "subagent" },
      { taskId: "older-child-2", kind: "subagent" },
      { taskId: "recent-child", kind: "subagent" },
      { taskId: "shell-1", kind: "command", awaited: true },
    ] as const;
    const detail = projection({
      runs: [runOf(3, "completed")],
      turnItems: [itemOf(3, "subagent", "recent-child", "")],
    });

    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks, runtime: null }),
    ).toEqual(pendingBackgroundTasks);
    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks: [], runtime: null }),
    ).toEqual([]);
  });

  it.each(["queued", "preparing", "running"] as const)(
    "keeps an earlier run's background shell while a %s follow-up run has a foreground command",
    (followUpStatus) => {
      expect(
        deriveThreadPendingBackgroundTasks(
          projection({
            runs: [runOf(1, "completed"), runOf(2, followUpStatus)],
            turnItems: [
              itemOf(1, "command_execution", "shell-1", "sleep 600"),
              itemOf(2, "command_execution", "shell-2", "sleep 15"),
            ],
          }),
          {
            pendingBackgroundTasks: [],
            runtime: {
              status: followUpStatus,
              activeRunId: followUpStatus === "queued" ? null : RunId.make("run-2"),
              providerInstanceId,
              providerName: null,
              lastError: null,
              updatedAt: DateTime.formatIso(now),
            },
          },
        ),
      ).toEqual([{ taskId: "shell-1", runId: "run-1", description: "sleep 600", kind: "command" }]);
    },
  );

  it("does not list a live run's child from the provider roster as background", () => {
    // The roster is not run-tied; Muse keys it by the child session id its rows carry.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [
                { taskId: "child-session-1", kind: "subagent" },
                { taskId: "child-session-2", kind: "subagent" },
              ],
            },
          ],
          turnItems: [
            { ...itemOf(1, "subagent", "child-session-1", ""), prompt: "child 1" },
            { ...itemOf(2, "subagent", "child-session-2", ""), prompt: "child 2" },
          ],
        }),
      ),
    ).toEqual([{ taskId: "child-session-1", kind: "subagent", providerInstanceId }]);
  });

  it("keeps an earlier run's roster-only monitor while a follow-up run executes", () => {
    // Claude completes the Monitor launch row on success; only the roster tracks the task.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "b1htjkjev", kind: "monitor" }],
            },
          ],
          turnItems: [
            { ...itemOf(1, "dynamic_tool", "toolu-monitor", ""), status: "completed" },
            itemOf(2, "command_execution", "shell-2", "sleep 15"),
          ],
        }),
      ),
    ).toEqual([{ taskId: "b1htjkjev", kind: "monitor" }]);
  });

  it("keeps the provider roster while a follow-up run only waits in the queue", () => {
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "waiting"), runOf(2, "queued")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "task-1", kind: "background_task" }],
            },
          ],
        }),
      ),
    ).toEqual([{ taskId: "task-1", kind: "background_task" }]);
  });
});

describe("usageLimitNoticeResetAt", () => {
  const runId = RunId.make("limited-run");
  const stoppedAt = "2026-07-28T10:00:00.000Z";
  const retryAt = "2026-07-28T10:02:00.000Z";
  const expired = "2026-07-28T09:00:00.000Z";
  const later = "2026-07-28T11:00:00.000Z";
  const recovery = { runId, resetAt: retryAt, autoResume: true, snooze: false };
  const cancelled = { ...recovery, autoResume: false };
  const snoozed = { ...cancelled, snooze: true };
  const otherRun = { ...recovery, runId: RunId.make("earlier-run") };
  it.each([
    ["the provider's later reset", later, recovery, null, stoppedAt, later],
    [
      "a retry armed for the run when the provider gave no reset",
      null,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    [
      "a retry armed for the run over an expired reset",
      expired,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    ["a retry the recovery's pending snooze holds", null, snoozed, retryAt, stoppedAt, retryAt],
    [
      "the expired reset when the recovery is for another run",
      expired,
      otherRun,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing when the recovery's own reset has expired",
      null,
      { ...recovery, resetAt: expired },
      null,
      stoppedAt,
      null,
    ],
    [
      "the expired reset after auto-resume is cancelled",
      expired,
      cancelled,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing after Stop holds the retry without auto-resume",
      null,
      cancelled,
      null,
      stoppedAt,
      null,
    ],
    ["nothing once the recovery's snooze has passed", null, snoozed, retryAt, retryAt, null],
  ] as const)("offers %s", (_label, resetAt, limitRecovery, snoozedUntil, now, expected) => {
    expect(
      usageLimitNoticeResetAt({
        runId,
        resetAt,
        stoppedAtMs: Date.parse(stoppedAt),
        recovery: limitRecovery,
        snoozedUntilMs: snoozedUntil === null ? null : Date.parse(snoozedUntil),
        nowMs: Date.parse(now),
      }),
    ).toBe(expected);
  });
});
