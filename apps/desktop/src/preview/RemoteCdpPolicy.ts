// What another computer's server may ask of a tab it drives here. It runs its agents, not this
// user's own code, so it gets the page and nothing around it: no files on this disk, no other tab
// or app window, no clipboard, and no cookie or password it could reuse elsewhere.
// It can still visit any site as the user while the browser is shared.

const PAGE_DOMAINS: ReadonlySet<string> = new Set([
  "Accessibility",
  "CSS",
  "Console",
  "DOM",
  "DOMSnapshot",
  "Debugger",
  "Emulation",
  "Fetch",
  "IO",
  "Input",
  "Inspector",
  "Log",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "Runtime",
]);

const REFUSED_METHODS: ReadonlySet<string> = new Set([
  "DOM.getFileInfo",
  "DOM.setFileInputFiles",
  // These two reach every site of the profile, not only the tab's.
  "Network.clearBrowserCookies",
  "Network.deleteCookies",
  "Network.getAllCookies",
  "Network.getCookies",
  "Network.setCookie",
  "Network.setCookies",
  "Page.setDownloadBehavior",
]);

const PAGE_PROTOCOLS: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "about:",
  "blob:",
  "data:",
]);

const opensPageUrl = (url: unknown) =>
  typeof url === "string" && PAGE_PROTOCOLS.has(URL.parse(url)?.protocol ?? "");

const carriesFiles = (data: unknown) =>
  typeof data === "object" &&
  data !== null &&
  "files" in data &&
  Array.isArray(data.files) &&
  data.files.length > 0;

const CLIPBOARD_COMMAND = /paste|copy|cut/i;
const CONTROL_OR_META = 2 | 4;
const SHIFT = 8;

/** Chromium pastes on these keys itself outside macOS, and on the editing command anywhere. */
const usesClipboard = (params: Record<string, unknown>) => {
  const { commands, key, code } = params;
  if (Array.isArray(commands) && commands.some((name) => CLIPBOARD_COMMAND.test(String(name))))
    return true;
  // A release pastes nothing, and refusing it would leave the key held.
  if (params["type"] === "keyUp") return false;
  const modifiers = Number(params["modifiers"] ?? 0);
  const keyCode = params["windowsVirtualKeyCode"];
  return (
    ((modifiers & CONTROL_OR_META) !== 0 &&
      (keyCode === 86 || code === "KeyV" || String(key).toLowerCase() === "v")) ||
    ((modifiers & SHIFT) !== 0 && (keyCode === 45 || code === "Insert" || key === "Insert"))
  );
};

const SECRET_HEADER = /^(?:(?:set-)?cookie2?|(?:proxy-)?authorization)$/i;
/** Raw header text and cookie details that repeat what the headers hold. */
const COOKIE_DETAILS = /^(?:headersText|requestHeadersText)$|Cookies$/;

const isSecretHeader = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  SECRET_HEADER.test(value.name);

const stripSecrets = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.filter((item) => !isSecretHeader(item)).map(stripSecrets);
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, item]) => {
      if (SECRET_HEADER.test(name)) return [];
      if (COOKIE_DETAILS.test(name)) return Array.isArray(item) ? [[name, []]] : [];
      return [[name, stripSecrets(item)]];
    }),
  );
};

/** What a command answered or an event reported, without the sign-ins Chromium adds to requests. */
export const withoutSecrets = (method: string, value: unknown): unknown =>
  /^(?:Network|Fetch)\./.test(method) ? stripSecrets(value) : value;

export const allowsRemoteCommand = (method: string, params: Record<string, unknown>): boolean => {
  // Playwright follows the page's own frames and workers with the first, and reads its window's id.
  if (method === "Target.setAutoAttach" || method === "Browser.getWindowForTarget") return true;
  if (method === "Target.getTargetInfo") return params["targetId"] === undefined;
  if (!PAGE_DOMAINS.has(method.slice(0, method.indexOf(".")))) return false;
  if (REFUSED_METHODS.has(method)) return false;
  switch (method) {
    case "Page.navigate":
    case "Network.loadNetworkResource":
      return opensPageUrl(params["url"]);
    case "Input.dispatchKeyEvent":
      return !usesClipboard(params);
    case "Input.dispatchDragEvent":
      return !carriesFiles(params["data"]);
    default:
      return true;
  }
};
