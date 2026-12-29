# Rewind

On web and desktop, choose **Edit from here** beneath a sent message to rewind
to before that message. If a turn is still running, the click stops it first,
then rewinds.

Press `Escape` to stop a running turn. Press `Escape` twice to open a list of
earlier messages: pick one with the arrow keys or the mouse, then press `Enter`
to rewind to before it.

## On the phone

In a Claude or OpenCode thread, tap the rewind arrow beneath a sent message, or
hold the message's text and tap **Rewind**. If a turn is still running, the tap
stops it first. The choices, and when each is available, are the same as below;
they open in a sheet. The message returns to the composer, below anything you
had already typed, with the keyboard open. A rewind is refused while a message
is still leaving the phone.

If a rewind fails, an alert says why and your draft stays as it was. If the phone
loses its connection or closes the app midway, the message stays in the composer,
so check the chat before you rewind again.

## Claude threads

In a Claude thread, **Edit from here** first asks Claude whether a rewind
would change any files. When Claude changed no files after that message, the
conversation rewinds straight away and the message returns to the composer.
Claude's snapshots only track files it changed with its own edit tools, not
files changed by shell commands. When it did change files, **Edit from here**
opens the same menu as Claude Code's `/rewind`, in any folder, git repository
or not, including threads imported from Claude:

- **Restore code and conversation** puts your files and the chat back to before
  the message.
- **Restore conversation** rewinds the chat and leaves your files as they are.
- **Restore code** puts your files back and keeps the chat.
- **Never mind** closes the menu with no change.

The two code choices use Claude's own file snapshots, not git. While T3 Code
asks Claude what a code restore would change, they stay disabled. They become
available only when Claude changed files after that message; the menu then
shows how many files and lines would change, or why there is nothing to
restore. Like Claude Code, a code restore does not undo changes made by Bash
commands or by subagents. When Claude leaves a file alone because a link made
it unsafe to write, a notice says how many files were skipped.

After **Restore code and conversation** or **Restore conversation**, the
selected prompt and its attachments return to the composer for editing and
resending. Any unsent draft stays above the restored prompt. Your next message
continues Claude's own session from that point, so Claude forgets the later
turns. If Claude cannot reopen the chat at that point, a notice says whether T3
Code reopened a copy that ends there or the whole chat. If the code is restored but the conversation rewind fails, a notice says
so; choose **Restore conversation** to try again.

A rewind is refused while a message waits in the queue; send or remove it
first. Claude Code's two summarize choices are not offered yet.

## OpenCode threads

OpenCode threads, Venice models included, get the same menu. OpenCode cannot
restore files itself, so the code comes from T3 Code's own git checkpoints,
taken after each turn:

- **Restore conversation** rewinds OpenCode's own session to before the
  message, from any sent message, and returns the prompt to the composer.
- **Restore code and conversation** puts your files back to T3 Code's
  checkpoint before the message, including your own edits, and rewinds the
  chat. It is available only in a thread with its own worktree that no other
  thread or session shares, and only when T3 Code recorded file changes after
  the message. In a task folder whose project folder has no checkpoint, it
  restores only the task folder's repositories.
- **Restore code** stays disabled: T3 Code's checkpoints restore code only
  together with the conversation.

When T3 Code knows no files changed after the message, the conversation
rewinds straight away. Otherwise, when code cannot be restored (no worktree of
its own, no checkpoint before the message, or changes it could not record),
the menu opens with the code choices disabled and says why.

## Other providers

Other providers revert to a checkpoint instead; see [Edit an earlier prompt](./composer.md#edit-an-earlier-prompt).
