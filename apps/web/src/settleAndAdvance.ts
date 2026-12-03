import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import type { SnoozeChoice } from "./components/Sidebar.snooze";

type SettleAndAdvance = (threadRef: ScopedThreadRef) => void;

let registeredSettleAndAdvance: SettleAndAdvance | null = null;

export function registerSettleAndAdvance(handler: SettleAndAdvance): () => void {
  registeredSettleAndAdvance = handler;
  return () => {
    if (registeredSettleAndAdvance === handler) registeredSettleAndAdvance = null;
  };
}

/** False means no sidebar is mounted; settle in place. */
export function settleAndAdvance(threadRef: ScopedThreadRef): boolean {
  if (!registeredSettleAndAdvance) return false;
  registeredSettleAndAdvance(threadRef);
  return true;
}

type SnoozeAndAdvance = (threadRef: ScopedThreadRef, choice: SnoozeChoice) => void;

let registeredSnoozeAndAdvance: SnoozeAndAdvance | null = null;

export function registerSnoozeAndAdvance(handler: SnoozeAndAdvance): () => void {
  registeredSnoozeAndAdvance = handler;
  return () => {
    if (registeredSnoozeAndAdvance === handler) registeredSnoozeAndAdvance = null;
  };
}

/** False means no sidebar is mounted; snooze in place. */
export function snoozeAndAdvance(threadRef: ScopedThreadRef, choice: SnoozeChoice): boolean {
  if (!registeredSnoozeAndAdvance) return false;
  registeredSnoozeAndAdvance(threadRef, choice);
  return true;
}

type NextThreadAfterSend = (sentRef: ScopedThreadRef) => ScopedThreadRef | null | undefined;

let registeredNextThreadAfterSend: NextThreadAfterSend | null = null;

export function registerNextThreadAfterSend(handler: NextThreadAfterSend): () => void {
  registeredNextThreadAfterSend = handler;
  return () => {
    if (registeredNextThreadAfterSend === handler) registeredNextThreadAfterSend = null;
  };
}

/** Null opens a new thread; undefined keeps the user where they are. */
export function nextThreadAfterSend(sentRef: ScopedThreadRef): ScopedThreadRef | null | undefined {
  return registeredNextThreadAfterSend?.(sentRef);
}

export function nextThreadAfterSendEnabled(): boolean {
  return registeredNextThreadAfterSend !== null;
}

export interface InboxWait {
  readonly draftRef: ScopedThreadRef;
  /** Cleared once the sent thread leaves the inbox, so its return counts. */
  readonly sentRef: ScopedThreadRef | null;
}

let inboxWait: InboxWait | null = null;

/** The draft opened for an empty inbox gives way, while still empty, to a thread returning to it. */
export function waitForInboxReturn(wait: InboxWait | null): void {
  inboxWait = wait;
}

export function readInboxWait(): InboxWait | null {
  return inboxWait;
}

const draftOrigins = new Map<string, ScopedThreadRef>();

/** Sending a draft opened over a thread returns to that thread. */
export function rememberDraftOrigin(draftRef: ScopedThreadRef, originRef: ScopedThreadRef): void {
  if (registeredNextThreadAfterSend) draftOrigins.set(scopedThreadKey(draftRef), originRef);
}

export function takeDraftOrigin(draftRef: ScopedThreadRef): ScopedThreadRef | null {
  const key = scopedThreadKey(draftRef);
  const origin = draftOrigins.get(key) ?? null;
  draftOrigins.delete(key);
  return origin;
}
