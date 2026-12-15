import ts from "typescript";
import es5 from "typescript/lib/lib.es5.d.ts?raw";
import type { DefinitionReply, DefinitionRequest, DefinitionResult } from "./diffDefinition";

const lib = ts.ScriptSnapshot.fromString(es5);

type Read = (path: string) => Promise<string | undefined>;

function join(dir: string, name: string) {
  const parts = dir.split("/").filter(Boolean);
  for (const part of name.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

async function resolveImport(from: string, name: string, read: Read) {
  const dir = from.slice(0, from.lastIndexOf("/") + 1);
  const root = dir.split(/(?:^|\/)(?:src|node_modules)\//)[0]!;
  const prefix = root === dir ? "" : root ? root + "/" : "";
  let base: string | undefined;
  if (name.startsWith(".")) base = join(dir, name);
  else if (/^[@~]\//.test(name)) {
    const config = await read(prefix + "tsconfig.json");
    if (!config) return;
    const paths = ts.parseConfigFileTextToJson("tsconfig.json", config).config?.compilerOptions
      ?.paths;
    const target = paths?.[name[0] + "/*"]?.[0];
    if (typeof target === "string" && target.endsWith("*"))
      base = join(prefix, target.slice(0, -1) + name.slice(2));
  } else {
    const match = /^((?:@[\w.-]+\/)?([\w-]+))(?:\/([\w./-]+))?$/.exec(name);
    if (!match) return;
    const [, pkg, folder, subpath] = match;
    const declaration = prefix + "node_modules/" + pkg + "/" + (subpath ?? "index") + ".d.ts";
    const manifest = "packages/" + folder + "/package.json";
    const [json, types] = await Promise.all([
      pkg?.startsWith("@") ? read(manifest) : undefined,
      read(declaration),
    ]);
    const config = json && ts.parseConfigFileTextToJson(manifest, json).config;
    if (config?.name === pkg) {
      const entry =
        config.exports?.[subpath ? "./" + subpath : "."] ?? (!subpath && config.exports);
      const target =
        typeof entry === "string" ? entry : (entry?.types ?? entry?.import ?? entry?.default);
      if (typeof target === "string" && target.startsWith("./"))
        base = join("packages/" + folder, target);
    } else if (types) return declaration;
  }
  if (!base) return;
  const stem = base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
  const candidates = /\.[cm]?[jt]sx?$/.test(stem)
    ? [...new Set([stem, base])]
    : [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"].map(
        (ext) => stem + ext,
      );
  for (const path of candidates) if ((await read(path)) !== undefined) return path;
}

// Trace the receiver, not every import in the file. The checker still chooses
// the definition, even when several classes declare a method with the same name.
function importsFor(program: ts.Program, source: ts.SourceFile, offset: number) {
  const checker = program.getTypeChecker();
  const imports = new Set<ts.StringLiteralLike>();
  const seen = new Set<ts.Node>();
  function follow(node: ts.Node | undefined) {
    if (!node || seen.has(node) || seen.size > 80) return;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      for (const decl of symbol?.declarations ?? []) follow(decl);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
        for (const decl of checker.getAliasedSymbol(symbol).declarations ?? []) follow(decl);
      }
    } else if (
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportClause(node)
    ) {
      const specifier = ts.findAncestor(node, ts.isImportDeclaration)?.moduleSpecifier;
      if (specifier && ts.isStringLiteralLike(specifier)) imports.add(specifier);
    } else if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isPropertySignature(node)
    ) {
      follow(node.type);
      if (!ts.isPropertySignature(node)) follow(node.initializer);
    } else if (ts.isBindingElement(node)) {
      const owner = node.parent.parent;
      if (ts.isParameter(owner) && owner.type && ts.isTypeLiteralNode(owner.type)) {
        const key = (node.propertyName ?? node.name).getText();
        follow(owner.type.members.find((member) => member.name?.getText() === key));
      } else follow(owner);
    } else if (ts.isTypeReferenceNode(node)) follow(node.typeName);
    else if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isParenthesizedExpression(node)
    )
      follow(node.expression);
  }
  function visit(node: ts.Node) {
    if (offset < node.getStart(source) || offset >= node.end) return;
    if (ts.isIdentifier(node)) {
      follow(
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
          ? node.parent.expression
          : node,
      );
    } else ts.forEachChild(node, visit);
  }
  visit(source);
  for (const file of program.getSourceFiles()) {
    if (file === source || file.fileName === "/lib.es5.d.ts") continue;
    for (const stmt of file.statements) {
      if (
        (ts.isExportDeclaration(stmt) ||
          (file.isDeclarationFile && ts.isImportDeclaration(stmt))) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteralLike(stmt.moduleSpecifier)
      )
        imports.add(stmt.moduleSpecifier);
    }
  }
  return imports;
}

async function lookup(at: DefinitionRequest, read: Read): Promise<DefinitionResult> {
  const text = await read(at.path);
  if (!text) return { matches: [] };
  const lines = text.split(/(?<=\n)/);
  if (
    lines[at.line - 1]?.replace(/\r?\n$/, "") !== at.lineText ||
    !at.lineText.startsWith(at.query, at.column)
  )
    return { matches: [], stale: true };
  const offset = lines.slice(0, at.line - 1).join("").length + at.column;
  const files = new Map([
    ["/lib.es5.d.ts", es5],
    ["/" + at.path, text],
  ]);
  const resolutions = new Map<string, string | undefined>();
  const key = (from: string, name: string) => from + "\0" + name;
  const options = {
    allowJs: true,
    noLib: true,
    types: [],
    module: ts.ModuleKind.Preserve,
    jsx: ts.JsxEmit.Preserve,
  };
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "/lib.es5.d.ts",
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: (file) => (file === "/lib.es5.d.ts" ? "0" : String(resolutions.size)),
    getScriptSnapshot: (file) => {
      if (file === "/lib.es5.d.ts") return lib;
      const code = files.get(file);
      return code === undefined ? undefined : ts.ScriptSnapshot.fromString(code);
    },
    readFile: (file) => files.get(file),
    fileExists: (file) => files.has(file),
    resolveModuleNameLiterals: (literals, from) =>
      literals.map(({ text }) => {
        const path = resolutions.get(key(from, text));
        return {
          resolvedModule: path
            ? { resolvedFileName: path, extension: path.slice(path.lastIndexOf(".")) }
            : undefined,
        };
      }),
  });
  try {
    for (let depth = 0; depth < 6; depth++) {
      const program = service.getProgram()!;
      const source = program.getSourceFile("/" + at.path)!;
      const defs = service.getDefinitionAtPosition("/" + at.path, offset) ?? [];
      const matches: DefinitionResult["matches"] = [];
      for (const def of defs) {
        const target = program.getSourceFile(def.fileName);
        if (
          !target ||
          target.isDeclarationFile ||
          target.fileName.split("/").includes("node_modules")
        )
          continue;
        const start = def.textSpan.start;
        if (
          target === source &&
          source.statements.some(
            (s) => ts.isImportDeclaration(s) && start >= s.getStart() && start < s.end,
          )
        )
          continue;
        const lineNumber = target.getLineAndCharacterOfPosition(start).line + 1;
        if (matches.some((m) => m.path === def.fileName.slice(1) && m.lineNumber === lineNumber))
          continue;
        matches.push({
          path: def.fileName.slice(1),
          lineNumber,
          lineContent: target.text.split("\n")[lineNumber - 1]?.trim().slice(0, 256) ?? "",
        });
      }
      if (matches.length) return { matches: matches.slice(0, 12) };
      const previous = resolutions.size;
      await Promise.all(
        [...importsFor(program, source, offset)].slice(0, 24).map(async (specifier) => {
          const from = specifier.getSourceFile().fileName;
          const id = key(from, specifier.text);
          if (resolutions.has(id)) return;
          resolutions.set(id, undefined);
          const path = await resolveImport(from.slice(1), specifier.text, read);
          if (!path) return;
          const content = await read(path);
          if (content !== undefined) {
            files.set("/" + path, content);
            resolutions.set(id, "/" + path);
          }
        }),
      );
      if (resolutions.size === previous) break;
    }
    return { matches: [] };
  } finally {
    service.dispose();
  }
}

self.onmessage = async ({ data, ports }: MessageEvent<DefinitionRequest>) => {
  const port = ports[0]!;
  const reply = (value: DefinitionReply) => port.postMessage(value);
  const pending = new Map<string, (text: string | undefined) => void>();
  const cache = new Map<string, Promise<string | undefined>>();
  let size = 0;
  port.onmessage = ({ data: { path, text } }: MessageEvent<{ path: string; text?: string }>) => {
    size += text?.length ?? 0;
    pending.get(path)?.(size <= 2_000_000 ? text : undefined);
    pending.delete(path);
  };
  const read: Read = async (path) => {
    const known = cache.get(path);
    if (known) return known;
    if (cache.size >= 24 || size > 2_000_000) return;
    const result = new Promise<string | undefined>((resolve) => pending.set(path, resolve));
    cache.set(path, result);
    reply({ read: path });
    return result;
  };
  try {
    reply({ result: await lookup(data, read) });
  } catch {
    reply({ result: { matches: [] } });
  } finally {
    port.close();
  }
};
