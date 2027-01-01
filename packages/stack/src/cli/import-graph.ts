import type { Identifier, Node, StringLiteral, TraversalAncestors } from "@babel/types";

import { parse } from "@babel/parser";
import { isReferenced, isTSType, traverse } from "@babel/types";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { importExpressions, property } from "./import-expressions";

const loaders = new Set(["require", "createRequire", "eval", "Function"]);
const moduleIds = new Set(["node:module", "module"]);

function erased(node: Node) {
  return (
    isTSType(node) ||
    ("declare" in node && node.declare) ||
    (node.type === "ClassProperty" && node.abstract) ||
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type") ||
    node.type === "TSDeclareFunction" ||
    node.type === "TSDeclareMethod" ||
    node.type === "TSTypeAliasDeclaration" ||
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeParameter" ||
    node.type === "TSIndexSignature"
  );
}

function name(node: Identifier | StringLiteral) {
  return node.type === "Identifier" ? node.name : node.value;
}

function visitRuntime(
  tree: Node,
  unreachable: (edge: TraversalAncestors[number]) => boolean,
  visit: (node: Node, ancestors: TraversalAncestors) => void,
) {
  let skipped: Node | undefined;
  traverse(tree, {
    enter(node, ancestors) {
      if (skipped) return;
      const edge = ancestors.at(-1);
      if (erased(node) || (edge && unreachable(edge))) skipped = node;
      else visit(node, ancestors);
    },
    exit(node) {
      if (skipped === node) skipped = undefined;
    },
  });
}

function location(file: string, position?: { line: number; column: number } | null) {
  return `${relative(process.cwd(), file)}:${position?.line ?? 1}:${(position?.column ?? 0) + 1}`;
}

export type ImportGraph = Array<
  | { location: string; id: string; compiler: boolean; probe?: boolean; computed?: boolean }
  | { location: string; reason: string; prefix?: string }
>;

function scan(file: string, production = true): ImportGraph {
  const edges: ImportGraph = [];
  if (/\.d\.[cm]?ts$/.test(file)) return edges;
  function add(id: string, node: Node, compiler = true) {
    edges.push({ location: location(file, node.loc?.start), id, compiler });
  }
  function fallback(node: Node, reason: string, prefix?: string) {
    edges.push({ location: location(file, node.loc?.start), reason, prefix });
  }
  const tree = parse(readFileSync(file, "utf8"), {
    sourceType: "unambiguous",
    plugins: [
      "typescript",
      "decorators-legacy",
      ...(/\.[cm]?ts$/.test(file) ? [] : ["jsx" as const]),
    ],
    allowReturnOutsideFunction: true,
  });
  const { specifier, unreachable } = importExpressions(tree, production);
  function load(node: Node, source: Node | undefined, kind: string, ancestors: TraversalAncestors) {
    const { prefix, complete } = source
      ? specifier(source, ancestors)
      : { prefix: "", complete: false };
    if (complete)
      edges.push({
        location: location(file, node.loc?.start),
        id: prefix,
        compiler: true,
        computed: source?.type !== "StringLiteral",
      });
    else fallback(node, `computed ${kind}`, prefix);
  }

  // Ordinary objects can have properties named like loaders. Preserve
  // references on the actual module/global objects, including renamed imports.
  const objects = new Set(["globalThis", "global", "module"]);
  for (const statement of tree.program.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      erased(statement) ||
      !moduleIds.has(statement.source.value)
    )
      continue;
    for (const binding of statement.specifiers)
      if (binding.type !== "ImportSpecifier" || name(binding.imported) === "Module")
        objects.add(binding.local.name);
  }
  function loaderObject(object: Node): boolean {
    if (object.type === "Identifier") return objects.has(object.name);
    if (object.type === "MetaProperty") return object.meta.name === "import";
    if (object.type === "AwaitExpression") return loaderObject(object.argument);
    if (object.type === "ImportExpression")
      return object.source.type === "StringLiteral" && moduleIds.has(object.source.value);
    return (
      object.type === "CallExpression" &&
      object.callee.type === "Identifier" &&
      object.callee.name === "require" &&
      object.arguments[0]?.type === "StringLiteral" &&
      moduleIds.has(object.arguments[0].value)
    );
  }

  visitRuntime(tree, unreachable, (node, ancestors) => {
    const parent = ancestors.at(-1)?.node;
    let loader: string | undefined;
    switch (node.type) {
      case "ImportDeclaration": {
        const runtime = node.specifiers.filter((specifier) => !erased(specifier));
        if (node.specifiers.length && !runtime.length) return;
        // Only OpenAPI's native fromTypes helper needs the compiler peer.
        add(
          node.source.value,
          node,
          runtime.some(
            (specifier) =>
              specifier.type === "ImportNamespaceSpecifier" ||
              (specifier.type === "ImportSpecifier" && name(specifier.imported) === "fromTypes"),
          ),
        );
        break;
      }
      case "TSExternalModuleReference":
        add(node.expression.value, node);
        break;
      case "ExportNamedDeclaration":
        if (node.specifiers.length && node.specifiers.every(erased)) return;
        if (node.source) add(node.source.value, node);
        break;
      case "ExportAllDeclaration":
        add(node.source.value, node);
        break;
      case "ImportExpression":
        load(node, node.source, "dynamic import", ancestors);
        break;
      case "MemberExpression":
      case "OptionalMemberExpression": {
        const key = property(node.property, node.computed);
        // Resolution probes can use a custom base or test optional packages.
        // Treat them as possible package uses without requiring an import.
        if (
          (key === "resolve" || key === "resolveSync") &&
          ((node.object.type === "MetaProperty" && node.object.meta.name === "import") ||
            (node.object.type === "Identifier" &&
              (node.object.name === "Bun" ||
                (key === "resolve" && node.object.name === "require"))))
        ) {
          const argument =
            (parent?.type === "CallExpression" || parent?.type === "OptionalCallExpression") &&
            parent.callee === node
              ? parent.arguments[0]
              : undefined;
          const request = argument && specifier(argument, ancestors);
          if (request?.complete)
            edges.push({
              location: location(file, node.loc?.start),
              id: request.prefix,
              compiler: true,
              probe: true,
            });
          else fallback(node, "runtime module resolution", request?.prefix ?? "");
        }
        if (loaderObject(node.object)) loader = key;
        break;
      }
      case "VariableDeclarator":
        if (!node.init) break;
        if (
          node.id.type === "ObjectPattern" &&
          ((node.init.type === "Identifier" && ["Bun", "require"].includes(node.init.name)) ||
            (node.init.type === "MetaProperty" && node.init.meta.name === "import"))
        ) {
          for (const item of node.id.properties) {
            if (item.type !== "ObjectProperty") continue;
            const key = property(item.key, item.computed);
            if (key === "resolve" || key === "resolveSync")
              fallback(item, "runtime module resolution can load arbitrary modules");
          }
        }
        if (!loaderObject(node.init)) break;
        if (node.id.type === "Identifier") objects.add(node.id.name);
        if (node.id.type === "ObjectPattern")
          for (const item of node.id.properties) {
            if (item.type !== "ObjectProperty") continue;
            const key = property(item.key, item.computed);
            if (key && loaders.has(key))
              fallback(item, `runtime reference to ${key} can load arbitrary modules`);
          }
        break;
      case "ImportSpecifier":
        if (
          parent?.type === "ImportDeclaration" &&
          moduleIds.has(parent.source.value) &&
          name(node.imported) === "createRequire"
        )
          fallback(node, "createRequire can load arbitrary modules");
        break;
      case "Identifier":
        if (
          !parent ||
          !loaders.has(node.name) ||
          !isReferenced(node, parent, ancestors.at(-2)?.node) ||
          ancestors.at(-1)?.key === "id" ||
          parent.type === "TSParameterProperty" ||
          (parent.type === "TSQualifiedName" && parent.right === node)
        )
          return;
        if (
          node.name === "require" &&
          (parent.type === "MemberExpression" || parent.type === "OptionalMemberExpression") &&
          parent.object === node &&
          property(parent.property, parent.computed) === "resolve"
        )
          return;
        loader = node.name;
    }
    if (!loader || !loaders.has(loader)) return;
    if (
      loader === "require" &&
      (parent?.type === "CallExpression" || parent?.type === "OptionalCallExpression") &&
      parent.callee === node
    )
      load(parent, parent.arguments[0], "require", ancestors);
    else fallback(node, `runtime reference to ${loader} can load arbitrary modules`);
  });
  return edges;
}

/** Literal runtime edges for offline verification, without executing the program. */
export function runtimeImports(file: string, computed?: Set<string>): string[] {
  const imports: string[] = [];
  for (const edge of scan(file)) {
    if (!("id" in edge) || edge.probe) continue;
    imports.push(edge.id);
    if (edge.computed) computed?.add(edge.id);
  }
  return imports;
}

/** Config, upgrade and test inputs must include every environment branch. */
export function sourceImports(file: string) {
  try {
    return scan(file, false).flatMap((edge) => ("id" in edge && !edge.probe ? [edge.id] : []));
  } catch {
    // When Bun accepts additional syntax, retain its static import evidence.
    const scanner = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" });
    return scanner.scanImports(readFileSync(file, "utf8")).map(({ path }) => path);
  }
}

// Dynamic paths have different consequences for each package. A computed
// @vendor/pdf/<file> rules out moving @vendor/pdf but cannot select Stack.
export function matchesPackage(prefix: string | undefined, name: string) {
  const path = prefix?.split(/[?#]/, 1)[0];
  return !path || name.startsWith(path) || path.startsWith(name + "/");
}

/** Scan the files actually shipped, including post-build edits and linked workspaces. */
export function importGraph(directories: string[]): ImportGraph {
  const edges: ImportGraph = [];
  const programs = new Bun.Glob("**/*.{js,jsx,ts,tsx,cjs,mjs,cts,mts}");
  for (const cwd of directories) {
    for (const file of programs.scanSync({ cwd, dot: true, absolute: true })) {
      try {
        for (const edge of scan(file)) edges.push(edge);
      } catch (error) {
        const { loc, reasonCode } = error as {
          loc?: { line: number; column: number };
          reasonCode?: string;
        };
        edges.push({
          location: location(file, loc),
          reason: `unable to scan imports (${reasonCode ?? "read or parse error"})`,
        });
      }
    }
  }
  return edges;
}
