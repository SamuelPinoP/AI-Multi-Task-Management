import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

// Client components, and every file they import, are bundled for the browser, which has none of
// Node's built-in modules. Turbopack (`npm run build`, Vercel) built the consent card anyway, but
// webpack, which Playwright's servers and a worktree with a linked node_modules use, failed the
// whole build: the card took OAUTH_PATHS from oauth.ts, which imports node:crypto (#594).

const isCode = (file: string) => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);

/** The directive a file starts with, if it's "use client" or "use server". */
function directive(source: ts.SourceFile) {
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return null;
    const text = statement.expression.text;
    if (text === "use client" || text === "use server") return text;
  }
  return null;
}

/** Whether an import or re-export brings in only types, which are erased before bundling. */
function typesOnly(node: ts.ImportDeclaration | ts.ExportDeclaration) {
  if (ts.isExportDeclaration(node)) {
    const names = node.exportClause;
    return node.isTypeOnly || (names !== undefined && ts.isNamedExports(names) && names.elements.length > 0 && names.elements.every((name) => name.isTypeOnly));
  }
  const clause = node.importClause;
  if (!clause) return false; // import "x" runs x
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  const names = clause.namedBindings;
  return !clause.name && names !== undefined && ts.isNamedImports(names) && names.elements.length > 0 && names.elements.every((name) => name.isTypeOnly);
}

/** The modules a file loads when it runs: imports, re-exports, import() and require(). */
function loads(source: ts.SourceFile) {
  const specifiers: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!typesOnly(node)) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

/**
 * Follows every "use client" file under `root/src` through its imports, resolved with the
 * project's tsconfig.json. Returns the files that reach the browser that way, and each chain that
 * ends in a Node built-in, as "a.tsx → b.ts → node:crypto".
 */
function clientImports(root: string) {
  const { config } = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const sources = new Map<string, ts.SourceFile>();
  const parse = (file: string, text = readFileSync(file, "utf8")) => {
    if (!sources.has(file)) sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
    return sources.get(file)!;
  };
  const shown = (file: string) => path.relative(root, file).replaceAll("\\", "/");

  // Each file that reaches the browser, with the file that imported it (null for a "use client" file).
  const importedBy = new Map<string, string | null>();
  const sourceDir = path.join(root, "src");
  for (const name of readdirSync(sourceDir, { recursive: true, encoding: "utf8" })) {
    const file = path.join(sourceDir, name).replaceAll("\\", "/");
    if (!isCode(file)) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes("use client") && directive(parse(file, text)) === "use client") importedBy.set(file, null);
  }
  const chain = (file: string): string[] => {
    const parent = importedBy.get(file);
    return parent ? [...chain(parent), shown(file)] : [shown(file)];
  };

  const nodeImports: string[] = [];
  const queue = [...importedBy.keys()];
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    const source = parse(file);
    // A server action's code stays on the server: the client calls it through a reference.
    if (directive(source) === "use server") continue;
    for (const specifier of loads(source)) {
      if (isBuiltin(specifier)) {
        nodeImports.push([...chain(file), specifier].join(" → "));
        continue;
      }
      const target = ts.resolveModuleName(specifier, file, options, ts.sys, cache).resolvedModule;
      // Packages bring their own browser builds; styles, images and type declarations hold no code to follow.
      if (!target || target.isExternalLibraryImport || !isCode(target.resolvedFileName) || importedBy.has(target.resolvedFileName)) continue;
      importedBy.set(target.resolvedFileName, file);
      queue.push(target.resolvedFileName);
    }
  }
  return { clientCode: [...importedBy.keys()].map(shown).sort(), nodeImports: nodeImports.sort() };
}

test("finds each way a client file reaches a Node built-in, and skips types, server actions and server code", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "client-imports-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "esnext", moduleResolution: "bundler", jsx: "react-jsx", paths: { "@/*": ["./src/*"] } } }),
    // #594's shape, through an alias and a re-export: a constant from a module that also uses node:crypto.
    "src/card.tsx": `"use client";\nimport { PATHS } from "@/lib";\nexport const action = PATHS.decide;\n`,
    "src/lib/index.ts": `export { PATHS } from "./rules";\n`,
    "src/lib/rules.ts": `import { createHash } from "node:crypto";\nexport const PATHS = { decide: "/decide" };\nexport type Rules = typeof PATHS;\nexport const hash = (text: string) => createHash("sha256").update(text).digest("hex");\n`,
    "src/lazy.tsx": `// Loads a built-in without the node: prefix, when asked.\n"use client";\nexport const load = () => import("fs");\n`,
    "src/typed.tsx": `"use client";\nimport type { Rules } from "./lib/rules";\nimport { type Rules as Same } from "@/lib/rules";\nexport type Both = Rules | Same;\n`,
    "src/save-button.tsx": `"use client";\nimport { save } from "./lib/actions";\nexport const onClick = () => save();\n`,
    "src/lib/actions.ts": `"use server";\nimport { writeFile } from "node:fs/promises";\nexport async function save() {\n  await writeFile("saved.txt", "");\n}\n`,
    "src/page.tsx": `import { hash } from "./lib/rules";\nexport default function Page() {\n  return hash("page");\n}\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }

  const { clientCode, nodeImports } = clientImports(root);
  assert.deepEqual(nodeImports, ["src/card.tsx → src/lib/index.ts → src/lib/rules.ts → node:crypto", "src/lazy.tsx → fs"]);
  assert.ok(!clientCode.includes("src/page.tsx"), "a file no client file imports is server code");
});

test("no client component reaches a Node built-in, so the webpack build works (#594)", () => {
  const { clientCode, nodeImports } = clientImports(process.cwd());
  assert.deepEqual(
    nodeImports,
    [],
    "The browser has no Node built-ins. Move what the client file needs into a module with no Node imports, as src/lib/mcp/oauth-paths.ts does for the consent card.",
  );
  // The walk resolves the "@/" paths: the consent card reaches the module with its forms' address.
  assert.ok(clientCode.includes("src/lib/mcp/oauth-paths.ts"));
});
