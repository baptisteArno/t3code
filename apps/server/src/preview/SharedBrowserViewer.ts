import type { CDPSession } from "playwright-core";

interface RemoteDesktop {
  readonly viewOnly: boolean;
  clipboardPasteFrom(text: string): void;
  sendKey(keysym: number, code: string, down?: boolean): void;
}

async function pasteInViewer(viewerUrl: string, text: string) {
  const { document } = globalThis as unknown as {
    document: {
      URL: string;
      documentElement: { classList: { contains(name: string): boolean } };
      querySelector(selector: string): { close(): void } | null;
    };
  };
  if (
    document.URL !== viewerUrl ||
    !document.documentElement.classList.contains("noVNC_connected")
  ) {
    return false;
  }
  const dialog = document.querySelector("#host-paste-dialog[open]");
  const { default: ui }: { default: { rfb?: RemoteDesktop } } = await import(
    new URL("./app/ui.js", viewerUrl).href
  );
  const { rfb } = ui;
  if (!rfb || rfb.viewOnly || document.URL !== viewerUrl) return false;

  const controlKey = 0xffe3; // X11 Control_L keysym
  rfb.clipboardPasteFrom(text);
  rfb.sendKey(controlKey, "ControlLeft", true);
  try {
    rfb.sendKey(0x76, "KeyV");
  } finally {
    rfb.sendKey(controlKey, "ControlLeft", false);
  }
  dialog?.close();
  return true;
}

export async function pasteIntoSharedBrowser(cdp: CDPSession, viewerUrl: string, text: string) {
  // noVNC owns the live connection in the main world; the automation world would import its own copy.
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: `(${pasteInViewer.toString()})(...${JSON.stringify([viewerUrl, text])})`,
    awaitPromise: true,
    returnByValue: true,
  });
  return result.value === true;
}
