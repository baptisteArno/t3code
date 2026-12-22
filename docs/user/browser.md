# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- In chat or the terminal, `Cmd`-click (`Ctrl`-click on Windows or Linux) a web link to open it in the built-in browser when **Settings → Browser → Open links in** is set to **Your default browser**. If you choose **T3 Code**, the same shortcut opens the link in your default browser.
- **Local vs. remote**: In the desktop app, tabs for your local environment run natively. Remote threads open tabs on the thread's host by default, so you and the agent can use the same page. Web and mobile also stream tabs from the host's Chromium (~120 MB one-time download, see [Browser host setup](./remote-access.md#browser-host-setup)). To use your desktop's sign-ins instead, choose [**⋮ → Open on this computer**](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

On a server configured with a shared Chrome desktop, choose **Browser → Shared Chrome**. Use the address bar inside the Chrome window. The Chrome session stays open on the server when you close the tab, and settling a thread closes its Shared Chrome tab. Open it in only one thread or remote viewer at a time.

Take control to complete sign-in yourself. Click the field in Chrome, then paste from your own device. After signing in, use **Release control** to let the agent resume with screenshots and clicks. The agent sees the desktop image and uses screen coordinates for controls inside Chrome.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips. What is typed in a password field, or in a field the page shows as dots, reaches the chip as dots.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
