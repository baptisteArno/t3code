# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

If a project is on several machines, open **Settings → Projects** on web or desktop, select the project, and choose a **Default machine**. The choice applies to this client. You can switch machines before sending without changing the default. Choose **Automatic** to follow the current machine when possible or let Auto balance choose if enabled.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation, its side chats and [subagents](./subagents.md), and its link follow you. Files stay behind. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering.
- Enable **Settings → Labs → Thread groups** on each machine. From the thread menu choose **Add to group**, **Move to group** or **Remove from group** (long-press → **More** on mobile). Use the group menu to start a thread, edit or ungroup. Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.

On web and desktop, open **Projects** beside Search. When every project is checked, click **All projects** to clear the selection, then check the projects you want to see. Click **All projects** again to show everything. To see just one project, `Shift`-click it.
If you have multiple environments, expand **All environments** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All environments** to show them again.

On mobile, open the project filter above the thread list or in the sidebar filter menu. Tap **Deselect all**, then check the projects you want. The list and search stay empty until you select a project. Tap **Select all** to show every project in the current environment filter.

The app remembers hidden projects and environments on this device. New projects and environments appear by default.

Busy pinned threads appear first in **Working**. When they finish or need input, they return to their place in **Pinned**. Agents stay above **Pinned**.

With **Working section** on, Active works as a queue: the thread that has waited longest stays at the top, and threads that come back later join at the bottom. On web and desktop, drag a thread to another place in the queue; it keeps that place until it works again. A thread dragged into Active from another section joins the end of the queue.

Two kinds of thread skip the queue and go to the top: one waiting on your answer, approval, or
plan review, and one that answered within the **Quick reply window** of your message, 5 minutes
by default. The second keeps a quick question on top while you still have its context. Both stay
on top until you reply, settle, or snooze them, the most recent first. Set the window under
**Working section**; 0 lifts only threads waiting on you.

On web and desktop, **Settings → General → Only when a thread needs you** keeps notifications,
sounds and toasts for those same two kinds of thread, even with the Working section off. A long run that
finishes, a failure, or a guest request stays silent and waits in the list. The Quick reply window
also shows while this is on. Each device keeps its own choice; mobile push alerts are unchanged.

Turn on **Settings → General → Next thread after sending** to move through that queue as you
reply. Send with `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and Linux, adding `Shift` when
your send shortcut already uses it, to open the first pinned thread that is not working, since
pinned threads come first, then the thread at the top of the active list. `Enter` keeps you on the
thread, and so does `Cmd+Enter` while the thread runs, since it queues or steers there. On mobile,
drag the send button down and let go instead of tapping it; with a hardware keyboard, `Cmd+Enter`
works there too.

Answering or dismissing a question keeps you on the thread. On web and desktop, you can use the
same send-and-next shortcut as for a message when typing an answer to the last question or
giving feedback on an approval. Responding to an approval, secret or link request opens the next
thread automatically, even if you decline. Another pending request keeps you on the thread.

Settling or snoozing the open thread also takes you to the next one. When the inbox is empty,
a new thread opens. On web and desktop, while that new thread is still empty,
the first pinned thread to stop working or thread to come back to the active list opens in its
place. Each device keeps its own choice. On web and desktop, a new thread you start from another
thread is the exception: `Cmd+Enter` there starts it in the background and takes you back to the
thread you left instead of opening a fresh draft, while `Enter` opens the thread it starts.

### Keep agents above pinned threads

For a conversation you return to regularly, choose **Mark as agent** in the thread menu. On mobile, long press the thread and open **More**. Look under **Organize** if the menu groups actions. A smiling cloud icon marks the thread.

Agents have their own section above **Pinned**. Drag an agent above or below another agent to set their order. On mobile, use **Arrange threads** or **Move up** and **Move down**. The order syncs across devices and stays the same when an agent runs, finishes, or asks for input. Pinning, snoozing, or settling an agent also leaves it in place. Archiving it hides it from the list.

When T3 opens the next thread automatically, it skips agents you've caught up on, even if they're pinned. An unread result or a new request for your input puts an agent back in the queue.

Use **Agent instructions** in the same menu to describe how the agent should work. For example, “Start each review with the decisions I need to make.” The agent can update its own instructions, so you can also ask it to remember a preference. T3 includes the current instructions with each new prompt, even after compaction. Clear the field and save to reset them.

The role never starts a run or keeps terminals alive after you settle the thread. **Remove agent role** restores normal placement and pauses the instructions until you mark the thread as an agent again. A settled thread then moves to Settled.

## Settle, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **From the composer**: With nothing to send in an idle thread, `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) settles it. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`. A thread with a queued message or an open request stays where it is. On mobile, use the same keys on a hardware keyboard.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

To snooze a thread until another one is done, pick **Snooze → Until a thread settles…** and search for that thread. On web/desktop you can also drag a row's snooze icon onto the other thread. The snoozed thread wakes when the other one is settled, archived, or deleted. You can wait on an open thread on the same machine, or on a machine it is [linked](remote-access.md#link-another-environment) to. A thread on a linked machine is checked about once a minute, so the wake can lag by that much, and it waits while that machine is unreachable. If the link is removed, the snoozed thread wakes.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work and pending input block automatic settlement.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. A thread set to resume continues early once its usage readings show the used-up limit clearing. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.
