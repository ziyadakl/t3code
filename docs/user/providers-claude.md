# Claude

T3 Code drives your Claude Code installation, login, skills, and plugins.

## Set up Claude Code

Click **Set up** next to Claude Code on the Welcome page, or open Claude Code in **Settings → Providers**. T3 Code installs Claude Code with Anthropic's installer if it is missing, then starts Claude Code's own sign-in.

- Sign-in happens at claude.ai in your browser. T3 Code never asks for your Claude password.
- **Another device**: claude.ai shows a code after you sign in. Paste it into T3 Code.
- **Sign-in method**: Choose **Claude subscription** or **Anthropic Console**.
- You can still run `claude auth login` yourself, or choose **Do it in a terminal instead**. See [provider setup](./install.md#providers).

## Multiple accounts and presets

Isolate separate Claude accounts or router presets with distinct `CLAUDE_CONFIG_DIR` directories:

```bash
mkdir -p ~/.claude_personal
CLAUDE_CONFIG_DIR=~/.claude_personal claude auth login
```

Add a second Claude instance in **Settings → Providers** (or **Add Claude account** on mobile) pointing **CLAUDE_CONFIG_DIR path** to `~/.claude_personal` (leave empty for the default directory). Always use `CLAUDE_CONFIG_DIR` rather than `HOME` so system keychain paths stay intact.

- Existing threads can only switch between Claude instances sharing the same config directory.
- Put API keys and endpoint overrides in **Environment variables** (not **Launch arguments**).
- Paths in `--settings` and `--append-system-prompt-file` expand `~` to the server's home directory; other relative paths resolve from the thread's workspace.

## Compact long conversations

- **Auto-compact threshold**: Set **Auto-compact after** (`100000`–`1000000` tokens) in the Claude instance settings to trigger summarization earlier without changing the model's context window.
- **Manual compaction**: Send `/compact` in chat.
- **Idle compaction (>200k tokens)**: Configure **Settings → Providers → Advanced → Compact idle threads** (overridable per instance):
  - **When you return** (default): Shows a **Compact** chip next to Send once Claude's prompt cache expires (~1 hour on subscriptions, 5 min on API/Bedrock/Vertex). Click it to switch to **Keep** if you want full history.
  - **Before the cache expires (beta)**: Automatically sends `/compact` shortly before the cache expires while history is still cached (falls back to **When you return** if missed).
  - **Never**: Disables idle compaction prompts.
  - **Scheduled tasks**: A task that continues the same thread sends `/compact` right after its run when its next run comes after the cache expires. **Never** turns this off.

## Steering, usage limits, and tasks

- **Steering**: Steered messages wait until Claude finishes its active tool calls, then enter the same turn (or queue for the next turn if Claude exits or drops them).
- **Usage limits**: Mid-turn limit hits display the window and reset time; Claude holds the turn until reset, or you can stop and resume later.
- **Task lists**: Add `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` in the instance's **Environment → Variables** to show Claude's task list progress in web and desktop threads.
- **Auto mode**: Uses Claude Code's native auto mode (disabled if `disableAutoMode` is set in Claude's managed, user, or project settings). See [Permission modes](./permission-modes.md).

## Skills and MCP sign-in

- **Skills**: Loaded from `<CLAUDE_CONFIG_DIR>/skills`, the project's `.claude/skills` (config dir wins on name collisions), and enabled Claude plugins (e.g. `plugin:review`). Custom commands are included too: the `.md` files directly inside the config directory's `commands` folder and the project's `.claude/commands` folder, plus each enabled plugin's commands (subfolders are not listed; a skill wins over a command of the same name). Skills disabled in Claude's settings, and plugins switched off there, do not appear. Invoke via `$`, or type `/name` anywhere in the message, including a plugin skill as `/plugin:skill`; a `/name` that matches none of these stays plain text, and text after the skill is passed to it as its arguments. Send `disable-model-invocation` skills one per message.
- **MCP OAuth**: When a Claude MCP server needs sign-in, click **Sign in** on the thread notice, approve in your browser, and paste the final redirect URL into T3 Code (**Finish sign-in**). Connectors added on `claude.ai` authenticate there instead.

## Claude desktop sessions in the sidebar

On macOS, T3 Code shows every open chat from the Claude desktop app's Code tab in the sidebar, grouped by project folder, with its past conversation. Sending a message continues the same Claude session. New desktop chats, renames and archives follow within a minute; archiving in the desktop app archives the thread in T3 Code and never deletes it. Chats whose folder is not on this machine are skipped.

Turn it off, or on for another operating system, in `settings.json` with `"desktopMirror": { "enabled": false }`. To mirror on a server, copy the desktop app's `~/Library/Application Support/Claude/claude-code-sessions` folder to it and set `"desktopMirror": { "enabled": true, "sessionsDir": "<copied folder>" }`.

## Claude in Chrome

To use the [Claude in Chrome extension](https://code.claude.com/docs/en/chrome) in T3 Code threads, add `--chrome` to **Launch arguments** in the Claude instance settings (applies to new sessions). Requires a direct Anthropic `/login` plan—not supported with API keys, `setup-token`, Bedrock/Vertex, or WSL.

## OpenRouter and local routers

Create a separate Claude instance with its own config directory (e.g. `~/.claude_openrouter`, after running `/logout` if it had a cached Anthropic login) and set **Environment variables**:

| Variable               | Value                                    |
| ---------------------- | ---------------------------------------- |
| `ANTHROPIC_BASE_URL`   | `https://openrouter.ai/api`              |
| `ANTHROPIC_AUTH_TOKEN` | Your OpenRouter API key (mark Sensitive) |
| `ANTHROPIC_API_KEY`    | Explicitly empty                         |

Add unlisted OpenRouter models via **Add custom model** in the instance settings. See the [OpenRouter Claude Code guide](https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration) or [Claude Code Router](https://github.com/musistudio/claude-code-router) for local router setup.
