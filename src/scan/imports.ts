import { kind as kindId, type SgNode } from "@ast-grep/napi";

type Grammar = Parameters<typeof kindId>[0];

/** "openai/resources" → "openai", "@scope/pkg/x" → "@scope/pkg"; a dot is part of an npm name ("lodash.debounce"). */
const jsPackage = (pkg: string) =>
  pkg
    .split("/")
    .slice(0, pkg.startsWith("@") ? 2 : 1)
    .join("/");

/** "openai" for the module openai.resources; empty for a relative one such as .mod. */
const pyPackage = (module: SgNode) => (module.is("dotted_name") ? (module.child(0)?.text() ?? "") : "");

/** What a string literal holds, without its quotes. */
const unquoted = (node: SgNode | null | undefined) => (node?.is("string") ? node.text().slice(1, -1) : undefined);

const kindIds = new Map<string, number>();

/** The grammar's number for a node kind, 0 when it has none. Nodes are found faster by number than by rule. */
function kindOf(grammar: Grammar, kind: string): number {
  const key = `${grammar}\0${kind}`;
  let id = kindIds.get(key);
  if (id === undefined) kindIds.set(key, (id = kindId(grammar, kind)));
  return id;
}

/**
 * Local name → the root of every package it is imported from, read from the syntax tree of import statements and
 * assignments of a `require`, so comments in them never count. Only the nodes that hold a name are asked for, so a
 * statement padded with comments costs no more than its length.
 */
export function importsOf(nodes: readonly SgNode[], grammar: Grammar): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  for (const node of nodes) {
    for (const [name, pkg] of bindings(node, grammar)) names.set(name, (names.get(name) ?? new Set()).add(pkg));
  }
  return names;
}

function bindings(node: SgNode, grammar: Grammar): [string, string][] {
  if (node.is("import_from_statement")) return python(node);
  if (!node.is("import_statement")) return required(node, grammar);
  return node.field("name") ? python(node) : esm(node, grammar);
}

/** `import a.b as c`, `from a import (b as c, d)`. */
function python(node: SgNode): [string, string][] {
  const from = node.field("module_name");
  return node.fieldChildren("name").map((n) => {
    const module = n.field("name") ?? n;
    const pkg = pyPackage(from ?? module);
    return [n.field("alias")?.text() ?? (from ? module.text() : pkg), pkg];
  });
}

/** `import a, * as b, { c as d, type e } from "x"` and TypeScript's `import a = require("x")`. */
function esm(node: SgNode, grammar: Grammar): [string, string][] {
  const requireClause = kindOf(grammar, "import_require_clause");
  const clause = (requireClause && node.find(requireClause)) || node.find(kindOf(grammar, "import_clause"));
  const pkg = unquoted(node.field("source") ?? clause?.field("source"));
  return clause && pkg !== undefined ? clauseNames(clause, grammar).map((name) => [name, jsPackage(pkg)]) : [];
}

/** The names a clause binds: `a`, `* as b` and `{ c as d }`, or `a` in `a = require("x")`. */
function clauseNames(clause: SgNode, grammar: Grammar): string[] {
  const first = clause.child(0);
  const names = [
    first?.is("identifier") ? first.text() : undefined,
    clause.find(kindOf(grammar, "namespace_import"))?.find(kindOf(grammar, "identifier"))?.text(),
    ...clause.findAll(kindOf(grammar, "import_specifier")).map((s) => (s.field("alias") ?? s.field("name"))?.text()),
  ];
  return names.filter((name): name is string => Boolean(name));
}

/** `x = require("y")`, `const { a, b: c } = require("y").default` and the like. */
function required(node: SgNode, grammar: Grammar): [string, string][] {
  const target = node.field("name") ?? node.field("left") ?? node.field("property");
  const pkg = requiredPackage(node.field("value") ?? node.field("right"), grammar);
  if (!target || pkg === undefined) return [];
  const names = target.is("object_pattern") ? patternNames(target, grammar) : [target.text()];
  return names.map((name) => [name, jsPackage(pkg)]);
}

/** "y" in `require("y")`: the first string in the brackets, when it is an argument of its own. */
function requiredPackage(value: SgNode | null, grammar: Grammar): string | undefined {
  const args = requireCall(value)?.field("arguments");
  const source = args?.find(kindOf(grammar, "string"));
  return source && source.parent()?.id() === args?.id() ? unquoted(source) : undefined;
}

/** The names `{ a, b: c }` binds: a and c. */
function patternNames(pattern: SgNode, grammar: Grammar): string[] {
  const shorthand = pattern.findAll(kindOf(grammar, "shorthand_property_identifier_pattern"));
  const renamed = pattern.findAll(kindOf(grammar, "pair_pattern")).map((p) => p.field("value"));
  return [...shorthand, ...renamed.filter((n) => n?.is("identifier"))].map((n) => n!.text());
}

/** The `require(…)` call a value starts with, as in `require("x")` and `require("x").default`. */
export function requireCall(value: SgNode | null): SgNode | undefined {
  if (!value || !(value.is("call_expression") || value.is("member_expression"))) return undefined;
  let [parent, first]: [SgNode | undefined, SgNode] = [undefined, value];
  for (let next = value.child(0); next; next = next.child(0)) [parent, first] = [first, next];
  return first.is("identifier") && first.text() === "require" && parent?.is("call_expression") ? parent : undefined;
}
