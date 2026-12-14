import type { DefaultTreeAdapterTypes as T } from "parse5";

// What a deprecation table on the vendor's page may hold around a row's date, models and replacement: its columns,
// the status of a row, the markup of a cell, and what follows the models in a model cell. Each is one fixed form, as
// the page writes it, and anything else is left unread, so the run fails on it.

const REPLACEMENT = new Set(["recommended replacement", "substitute model", "listed replacement"]);
// Columns darnit knows and does not use: a row's status is checked, its notice date and prices are only kept.
const KEPT = new Set([
  "status",
  "notice date",
  "deprecated model price",
  "legacy model price",
  "training price",
  "usage price",
]);

/**
 * Where a deprecation table has its replacement column: under a header with the shutdown date first, then the model
 * column under any name, then only columns darnit knows. -1 for any other header, whose rows are read as no model's.
 */
export function replacementColumn(head: readonly string[]): number {
  const names = head.map((h) => h.toLowerCase());
  const known = names[0] === "shutdown date" && names.slice(2).every((n) => REPLACEMENT.has(n) || KEPT.has(n));
  return known ? names.findIndex((n) => REPLACEMENT.has(n)) : -1;
}

const STATUS = new Set(["Deprecated", "Restricted access"]);

/** Whether every row has, in each status column of its header, a status the page is known to give. */
export const knownStatuses = (head: readonly string[], rows: readonly string[][]) =>
  head.every((h, at) => h.toLowerCase() !== "status" || rows.slice(1).every((row) => STATUS.has(row[at]!)));

// What a cell of a deprecation table may hold besides text, each with the attributes it may carry.
const INLINE: Record<string, readonly string[]> = { code: [], a: ["href"], strong: [], em: [], br: [], sup: [] };
// A span or a small is read only with the one attribute the page gives it: a row's anchor, its status, a past price
// or a note on its date. With none, another or one more, a class could hide it or show it as something else.
const MARKED: readonly (readonly [tag: string, attribute: string, values?: readonly string[]])[] = [
  ["span", "id"],
  ["span", "data-deprecation-status", ["deprecated", "restricted-access"]],
  ["small", "class", ["deprecation-archive-price", "deprecation-date-qualification"]],
];

const isElement = (n: T.ChildNode): n is T.Element => "tagName" in n;
const marked = ({ tagName, attrs: [only, ...more] }: T.Element) =>
  only !== undefined &&
  more.length === 0 &&
  MARKED.some(([tag, name, values]) => tag === tagName && name === only.name && values?.includes(only.value) !== false);

/** Whether a cell's elements are all ones a deprecation table may hold, with only the attributes each may carry. */
export const plain = (n: T.ChildNode): boolean =>
  !isElement(n) ||
  ((marked(n) || (Object.hasOwn(INLINE, n.tagName) && n.attrs.every((a) => INLINE[n.tagName]!.includes(a.name)))) &&
    n.childNodes.every(plain));

const AMOUNT = String.raw`\$\d+(?:\.\d\d)? / 1`;
const PRICE = new RegExp(` Historical price ${AMOUNT}M (?:input tokens \\+ ${AMOUNT}M output )?tokens$`);
const NOTE = /^(\S+) \((?:base GPT|Codex) models\)$/;
const ID = "([a-z0-9._:-]+)";
const FINE_TUNING = new RegExp(
  `^(?:New fine-tuning training on ${ID}|Fine-tuning on ${ID} Training price ${AMOUNT}M tokens\\. Usage price ${AMOUNT}[MK] tokens)$`,
);

/**
 * A model cell without what the page writes after its models: the price they had, in the one form the page gives a
 * price, or one of two fixed notes after a single model. Any other cell is given back as it is.
 */
export const modelText = (cell: string) => cell.replace(PRICE, "").replace(NOTE, "$1");

/** The model of a row retiring fine-tuning on it, not calls to it, in either of the two forms the page writes. */
export const fineTuned = (cell: string) => FINE_TUNING.exec(cell)?.slice(1).find(Boolean);
