import type { ProjectReadFileResult } from "@t3tools/contracts/project";

export interface DefinitionRequest {
  path: string;
  query: string;
  line: number;
  column: number;
  lineText: string;
}

export interface DefinitionMatch {
  path: string;
  lineNumber: number;
  lineContent: string;
}

export type DefinitionResult = { matches: DefinitionMatch[]; stale?: boolean };
export type DefinitionReply = { read: string } | { result: DefinitionResult };

function isSourcePath(path: string) {
  return (
    !/^[~/]|[:\\\0]/.test(path) &&
    !path.split("/").some((part) => !part || part === "." || part === "..") &&
    /(?:\.[cm]?[jt]sx?|(?:^|\/)(?:tsconfig|package)\.json)$/i.test(path)
  );
}

const files = new Map<string, { revision: string; contents: string }>();
let bytes = 0;

export function definitionReader(
  environmentId: string,
  cwd: string,
  load: (
    relativePath: string,
    ifRevision: string | null,
  ) => Promise<ProjectReadFileResult | undefined>,
) {
  return async (path: string) => {
    const key = JSON.stringify([environmentId, cwd, path]);
    const cached = files.get(key);
    const file = await load(path, cached?.revision ?? null);
    if (!file || file.exists === false || file.truncated || file.readOnly) return;
    if (file.notModified) return file.revision === cached?.revision ? cached?.contents : undefined;
    if (file.revision) {
      // Only a small working set survives between clicks. Revalidate it even on the same diff.
      if (files.size >= 32 || bytes + file.byteLength > 2 * 1024 * 1024) {
        files.clear();
        bytes = 0;
      }
      files.set(key, { revision: file.revision, contents: file.contents });
      bytes += file.byteLength;
    }
    return file.contents;
  };
}

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let users = 0;
function dispose() {
  files.clear();
  bytes = 0;
  worker?.terminate();
  worker = undefined;
}

export async function lookupDefinition(
  request: DefinitionRequest,
  read: (path: string) => Promise<string | undefined>,
  signal: AbortSignal,
): Promise<DefinitionResult> {
  const empty = { matches: [] };
  if (signal.aborted || !isSourcePath(request.path)) return empty;
  clearTimeout(idle);
  users++;
  try {
    const current = (worker ??= new Worker(new URL("./diffDefinition.worker.ts", import.meta.url), {
      type: "module",
    }));
    const { port1, port2 } = new MessageChannel();
    return await new Promise<DefinitionResult>((resolve) => {
      const cancel = () => finish(empty);
      const fail = () => {
        if (worker === current) dispose();
        cancel();
      };
      const finish = (result: DefinitionResult) => {
        clearTimeout(deadline);
        signal.removeEventListener("abort", cancel);
        current.removeEventListener("error", fail);
        port1.close();
        resolve(result);
      };
      const deadline = setTimeout(fail, 15_000);
      signal.addEventListener("abort", cancel, { once: true });
      current.addEventListener("error", fail);
      port1.onmessage = ({ data }: MessageEvent<DefinitionReply>) => {
        if ("result" in data) return finish(data.result);
        const path = data.read;
        if (!isSourcePath(path)) return port1.postMessage({ path });
        void read(path).then((text) => port1.postMessage({ path, text }), cancel);
      };
      current.postMessage(request, [port2]);
    });
  } catch {
    return empty;
  } finally {
    if (--users === 0) idle = setTimeout(dispose, 120_000);
  }
}
