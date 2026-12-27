# Built-in browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to pick an element, annotate a region for your prompt or record a flow. The element picker omits passwords even when the page shows them as text. Set viewport, recording options, default profile and link handling in **Settings → Browser**.

In chat or the terminal, `Cmd`-click (`Ctrl`-click on Windows or Linux) a web link to open it in the built-in browser when **Settings → Browser → Open links in** is set to **Your default browser**. If you choose **T3 Code**, the same shortcut opens the link in your default browser.

Remote threads open tabs on the thread’s host by default. Web and mobile also stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys. On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact. Choose **Take control** before interacting with an agent's tab, then release it to resume.

### Let remote agents use this computer's browser

Some sites show a CAPTCHA that fails in a browser running on a server, even when you solve it. Agents in a remote environment can use the desktop app's browser on your computer instead.

1. In the desktop app, open **Settings → Browser → Share this computer's browser** and turn on the environment. Update T3 Code on both machines if it is missing.
2. Ask the agent to open the page on your computer, or choose **⋮ → Open on this computer** on a tab of a remote thread.
3. Solve the CAPTCHA in the tab. The agent then continues in the same tab.

Share only with an environment you trust. These tabs use the sign-ins of your default browser profile on that computer, so its agents can act as you on those sites. `localhost` there means your computer, so they can also reach apps running on it and on your local network. The desktop app must be open and connected to the environment. Agents can upload files up to 50 MB from their own machine, but not read files on your computer. Downloads ask you where to save them and do not reach the agent. Turn the setting off to take the browser back; it closes these tabs on your computer.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen T3 Code if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS

Select T3 Code in **System Settings → Desktop & Dock → Default web browser**. Switch back there too. Links open in the active browser panel or a new no-project thread.
