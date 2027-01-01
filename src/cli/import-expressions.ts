import type { Node, TraversalAncestors } from "@babel/types";

import { isBinding, traverse } from "@babel/types";

function unwrap(node: Node): Node {
  while (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "TSNonNullExpression"
  )
    node = node.expression;
  return node;
}

export function property(node: Node, computed: boolean) {
  if (node.type === "StringLiteral") return node.value;
  if (!computed && node.type === "Identifier") return node.name;
}

// Match runtimeInputs' production define. Unknown conditions must keep both
// branches, regardless of the environment of the process doing the packaging.
function nodeEnv(node: Node) {
  return (
    node.type === "MemberExpression" &&
    property(node.property, node.computed) === "NODE_ENV" &&
    node.object.type === "MemberExpression" &&
    property(node.object.property, node.object.computed) === "env" &&
    node.object.object.type === "Identifier" &&
    node.object.object.name === "process"
  );
}

function productionCondition(test: Node): boolean | undefined {
  const node = unwrap(test);
  if (node.type === "BooleanLiteral") return node.value;
  if (node.type === "UnaryExpression" && node.operator === "!") {
    const value = productionCondition(node.argument);
    return value === undefined ? undefined : !value;
  }
  if (node.type === "LogicalExpression" && node.operator !== "??") {
    const left = productionCondition(node.left);
    const right = productionCondition(node.right);
    const stop = node.operator === "||";
    if (left === stop || right === stop) return stop;
    if (left !== undefined && right !== undefined) return !stop;
  }
  if (node.type !== "BinaryExpression" || !["===", "!==", "==", "!="].includes(node.operator))
    return;
  const literal = nodeEnv(node.left) ? node.right : nodeEnv(node.right) ? node.left : undefined;
  if (literal?.type === "StringLiteral")
    return (literal.value === "production") !== node.operator.startsWith("!");
}

function unreachable(
  { node, key }: TraversalAncestors[number],
  condition: typeof productionCondition,
) {
  if ((node.type === "IfStatement" || node.type === "ConditionalExpression") && key !== "test") {
    const result = condition(node.test);
    return result !== undefined && result !== (key === "consequent");
  }
  if (node.type === "LogicalExpression" && key === "right" && node.operator !== "??")
    return condition(node.left) === (node.operator === "||");
  return false;
}

// Only substitute a const when no other binding in the file could shadow it.
// Never guess a package from a parameter or a mutable variable.
function constants(tree: Node) {
  const values = new Map<string, { scope: Node; init: Node } | undefined>();
  traverse(tree, (node, ancestors) => {
    if (node.type !== "Identifier") return;
    const parent = ancestors.at(-1)!.node;
    const outer = ancestors.at(-2)?.node;
    if (parent.type === "UnaryExpression" || parent.type === "ExportSpecifier") return;
    if (
      !isBinding(node, parent, outer) &&
      parent.type !== "TSParameterProperty" &&
      parent.type !== "TSModuleDeclaration" &&
      parent.type !== "TSEnumDeclaration"
    )
      return;
    if (
      !values.has(node.name) &&
      parent.type === "VariableDeclarator" &&
      parent.init &&
      outer?.type === "VariableDeclaration" &&
      outer.kind === "const"
    ) {
      let scope = ancestors.at(-3)?.node;
      if (scope?.type === "ExportNamedDeclaration") scope = ancestors.at(-4)?.node;
      if (scope) {
        values.set(node.name, { scope, init: parent.init });
        return;
      }
    }
    values.set(node.name, undefined);
  });
  return values;
}

interface Specifier {
  prefix: string;
  complete: boolean;
}

function specifier(
  source: Node,
  condition: typeof productionCondition,
  lookup?: (key: string) => Specifier | undefined,
): Specifier {
  const node = unwrap(source);
  if (node.type === "StringLiteral") return { prefix: node.value, complete: true };
  if (node.type === "ConditionalExpression") {
    const result = condition(node.test);
    if (result !== undefined)
      return specifier(result ? node.consequent : node.alternate, condition, lookup);
  }
  if (node.type === "Identifier") {
    const value = lookup?.(node.name);
    if (value) return value;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = specifier(node.left, condition, lookup);
    if (!left.complete) return left;
    const right = specifier(node.right, condition, lookup);
    return { prefix: left.prefix + right.prefix, complete: right.complete };
  }
  if (node.type === "TemplateLiteral") {
    let prefix = node.quasis[0].value.cooked ?? "";
    for (const [index, expression] of node.expressions.entries()) {
      const part = specifier(expression, condition, lookup);
      prefix += part.prefix;
      if (!part.complete) return { prefix, complete: false };
      prefix += node.quasis[index + 1].value.cooked;
    }
    return { prefix, complete: true };
  }
  return { prefix: "", complete: false };
}

/** Examine bindings lazily and stop at one const to avoid cycles and ambiguous scopes. */
export function importExpressions(tree: Node, production: boolean) {
  let bindings: ReturnType<typeof constants> | undefined;
  const names = () => (bindings ??= constants(tree));
  function condition(test: Node) {
    if (!production) return;
    const result = productionCondition(test);
    // Bun does not replace NODE_ENV on a locally bound process object.
    if (result !== undefined && !names().has("process")) return result;
  }
  return {
    unreachable: (edge: TraversalAncestors[number]) => unreachable(edge, condition),
    specifier: (source: Node, ancestors: TraversalAncestors) =>
      specifier(source, condition, (key) => {
        const binding = names().get(key);
        if (binding && ancestors.some(({ node }) => node === binding.scope))
          return specifier(binding.init, condition);
      }),
  };
}
