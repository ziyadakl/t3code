# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Fast view (web app)**: A streamed tab on a `localhost` port shows the real page, drawn by your own browser, so it scrolls and animates like a normal tab. The button just left of the address field switches the tab between the fast view and the video stream; agents always use the streamed tab, which follows the page you open. The tab falls back to video, with a short notice, when your browser cannot reach the page directly: over T3 Connect, from an `https` page to a plain-`http` environment, or when **Preview tunnel** is off on the host.
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Comment on a streamed tab**: When a tab streams from the host, as in the web app, **Annotate** picks one element at a time (Arrow Up or Down for its parent or child, Enter or a click to pick the highlighted one, Esc to stop) and opens a comment box over the page that names the page. Enter sends your comment to the thread as an annotation chip with a crop of the element and the page's address, even with the browser full screen, and ends picking; press **Annotate** again for the next one. **Add** keeps a comment waiting, and picking on, so the next send takes several at once. The agent gets a selector only that element matches, the page theme and size, and, in a React development build, the components around the element and the file and line that render it.
- **Reply to and resolve comments**: Click a sent comment chip to see its replies. Your reply goes to the agent at once, and the agent replies there and marks the comment **Resolved** when it has done what you asked. **Reopen** or a new reply brings it back. The comments button in the preview bar lists the thread's open comments.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
