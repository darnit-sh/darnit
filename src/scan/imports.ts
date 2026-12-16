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

// `<!--` and `-->` start a comment to the end of the line in a script, as `//` does.
const COMMENT = { any: [{ kind: "comment" }, { kind: "html_comment" }] };
const isComment = (node: SgNode) => node.is("comment") || node.is("html_comment");
// Matches the node it is asked from, any but a comment, with its first child that is code as $A. Only that node's own
// children are read, in the parser, so no comment is handed over and no nested code is searched.
const FIRST = { rule: { any: [{ has: { pattern: "$A", not: COMMENT } }, { not: COMMENT }] } };
// An object pattern, or a property of one: `a`, `x: a`, `a = 1` and `...a`.
const PATTERNS = {
  rule: {
    any: [
      "object_pattern",
      "shorthand_property_identifier_pattern",
      "pair_pattern",
      "object_assignment_pattern",
      "rest_pattern",
    ].map((kind) => ({ kind })),
  },
};

/** The first child after the opening `(`, `import` or `...` that is not a keyword, punctuation or a comment. */
function firstCode(node: SgNode | null | undefined): SgNode | undefined {
  // Most often the second child; asking the parser for it is the slower way.
  const second = node?.child(1);
  return second?.isNamed() && !isComment(second) ? second : (node?.find(FIRST)?.getMatch("A") ?? undefined);
}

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
 * assignments of a `require`, so comments in them never count. A statement's names come from its own parts, never from
 * code nested in it such as a default value, an argument or an import attribute, and no part is read twice however
 * such code nests.
 */
export function importsOf(nodes: readonly SgNode[], grammar: Grammar): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  let patterns: Map<number, string[]> | undefined;
  const destructured: Destructured = (pattern) =>
    (patterns ??= patternNames(pattern.getRoot().root())).get(pattern.id()) ?? [];
  for (const node of nodes) {
    for (const [name, pkg] of bindings(node, grammar, destructured)) {
      names.set(name, (names.get(name) ?? new Set()).add(pkg));
    }
  }
  return names;
}

/** The names an object pattern binds. */
type Destructured = (pattern: SgNode) => string[];

function bindings(node: SgNode, grammar: Grammar, destructured: Destructured): [string, string][] {
  if (node.is("import_from_statement")) return python(node);
  if (!node.is("import_statement")) return required(node, destructured);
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
  const first = firstCode(node);
  const clause = first?.is("import_clause") || first?.is("import_require_clause") ? first : undefined;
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
function required(node: SgNode, destructured: Destructured): [string, string][] {
  const target = node.field("name") ?? node.field("left") ?? node.field("property");
  const pkg = unquoted(firstCode(requireCall(node.field("value") ?? node.field("right"))?.field("arguments")));
  if (!target || pkg === undefined) return [];
  const names = target.is("object_pattern") ? destructured(target) : [target.text()];
  return names.map((name) => [name, jsPackage(pkg)]);
}

/**
 * The names each object pattern in a file binds, by the pattern's id, read in one pass in document order. A property
 * is a pattern's own when no other pattern or property lies between them, so one in a default value is not.
 */
function patternNames(root: SgNode): Map<number, string[]> {
  const names = new Map<number, string[]>();
  const open: { end: number; node: SgNode }[] = [];
  for (const node of root.findAll(PATTERNS)) {
    const { start, end } = node.range();
    while (open.length > 0 && open.at(-1)!.end <= start.index) open.pop();
    const around = open.at(-1)?.node;
    open.push({ end: end.index, node });
    const name = around?.is("object_pattern") ? boundName(node) : undefined;
    if (!around || !name) continue;
    if (!names.has(around.id())) names.set(around.id(), []);
    names.get(around.id())!.push(name);
  }
  return names;
}

/** The name a property binds: a in `a`, `x: a`, `a = 1`, `x: a = 1` and `...a`, but none in `x: { a }`. */
function boundName(property: SgNode): string | undefined {
  const value = property.is("pair_pattern") ? property.field("value") : property;
  const name = value?.field("left") ?? (value?.is("rest_pattern") ? firstCode(value) : value);
  return name?.is("identifier") || name?.is("shorthand_property_identifier_pattern") ? name.text() : undefined;
}

/** The `require(…)` call a value starts with, as in `require("x")` and `require("x").default`. */
export function requireCall(value: SgNode | null): SgNode | undefined {
  if (!value || !(value.is("call_expression") || value.is("member_expression"))) return undefined;
  let [parent, first]: [SgNode | undefined, SgNode] = [undefined, value];
  for (let next = value.child(0); next; next = next.child(0)) [parent, first] = [first, next];
  return first.is("identifier") && first.text() === "require" && parent?.is("call_expression") ? parent : undefined;
}
