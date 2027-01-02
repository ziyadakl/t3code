# Built-in browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to pick an element, annotate a region for your prompt or record a flow. Set viewport, recording options, default profile and link handling in **Settings → Browser**.

Web and mobile stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys. On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

- **Fast view (web app)**: A streamed tab on a `localhost` port shows the real page, drawn by your own browser, so it scrolls and animates like a normal tab. The button just left of the address field switches the tab between the fast view and the video stream; agents always use the streamed tab, which follows the page you open. The tab falls back to video, with a short notice, when your browser cannot reach the page directly: over T3 Connect, from an `https` page to a plain-`http` environment, or when **Preview tunnel** is off on the host. The page keeps running while you look at another thread.
- **Desktop view and separate window (web app)**: On a streamed tab, **Desktop view** lays the page out 1,280 pixels wide and scales it to fit the panel. **Open in separate window** moves the tab to its own browser window and closes the panel; Annotate there still sends to the same thread.
- **Comment on a streamed tab**: When a tab streams from the host, as in the web app, **Annotate** picks one element at a time (Arrow Up or Down for its parent or child, Enter or a click to pick the highlighted one, Esc to stop) and opens a comment box over the page that names the page. Enter or **Add** puts the element in the chat box as an annotation chip with a crop of it and the page's address, with or without a comment, and picking stays on for the next one; write about all of them in the chat box and send once. ⌘Enter (Ctrl+Enter) sends right away, along with what the chat box holds, and ends picking. Full screen and in a separate window, where no chat box shows, added comments wait in a bar over the page with a note field of its own. The agent gets a selector only that element matches, the page theme and size, and, in a React development build, the components around the element and the file and line that render it.
- **Reply to and resolve comments**: Click a sent comment chip to see its replies. Your reply goes to the agent at once, and the agent replies there and marks the comment **Resolved** when it has done what you asked. **Reopen** or a new reply brings it back. The comments button in the preview bar lists the thread's open comments.

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact. Choose **Take control** before interacting with an agent's tab, then release it to resume.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. You can also start from the preview: open its **⋮** menu and choose **Import cookies from browser**. From there, cookies go into the profile the tab is using, and the page reloads once they arrive. Either way, you then choose which sites to import. Up to five sites you are signed in to start ticked. Banking, email, and sign-in sites always start unticked, so tick one only if you want that session in T3 Code too. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen T3 Code if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS

Select T3 Code in **System Settings → Desktop & Dock → Default web browser**. Switch back there too. Links open in the active browser panel or a new no-project thread.
