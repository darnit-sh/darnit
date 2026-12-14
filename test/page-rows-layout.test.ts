import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { listLines, pageItems, pageRowsJson, readPageRows, wholeRowRecords } from "../src/corpus/page-rows.js";
import { cellModels, pageProblems, readPage, replacementsFor, TABLE_ERRORS } from "../src/corpus/replacements.js";
import { modelIds, parseSpec } from "../src/corpus/spec.js";
import { loadRecords } from "../src/records/load.js";
import { parseChangeRecord, type ChangeRecord } from "../src/records/schema.js";

const PAGE = "https://developers.openai.com/api/docs/deprecations";
// The page's tables as it writes them now: a schedule of models, one of features and endpoints, and an archive.
const FIXTURE = readFile(new URL("./fixtures/deprecations-schedule.html", import.meta.url), "utf8");
const CORPUS = (name: string) => readFile(new URL(`../corpus/openai/${name}`, import.meta.url), "utf8");
const KNOWN = new Set(["x-1", "y-1", "d-1", "b-1"]);
const STATUS_ERROR = "a row has a status other than Deprecated or Restricted access";
const MARKUP_ERROR = "a cell holds markup darnit does not read in a deprecation table";

const HEAD = ["Shutdown date", "Affected model", "Status", "Recommended replacement", "Notice date"];
const DEPRECATED = '<span data-deprecation-status="deprecated">Deprecated</span>';
/** One row of the schedule: its model cell, then the status and replacement cells, the page's usual ones unless given. */
const row = (model: string, status = DEPRECATED, to = "<code>x-1</code>", date = "<strong>Jan 4, 2027</strong>") =>
  `<tr><td>${date}</td><td>${model}</td><td>${status}</td><td>${to}</td><td>Jul 6, 2026</td></tr>`;
const schedule = (rows: string[], head = HEAD) =>
  `<table class="w-full"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;

/** A record detecting `models`. */
const shutdown = (slug: string, models: string[]): ChangeRecord =>
  parseChangeRecord(
    {
      id: `openai:2026-01-01:${slug}`,
      status: "parser-verified",
      vendor: "openai",
      announcedAt: "2026-01-01",
      kind: "deprecation",
      surface: { sdkSymbols: ["responses.create"], fields: ["model"] },
      classification: "semantic",
      sources: [{ url: PAGE }],
      notes: { migration: "OpenAI names no replacement. A newer model can answer differently." },
      detection: { astGrepPatterns: { js: models.map((m) => ({ context: `({ model: "${m}" })`, selector: "pair" })) } },
    },
    `${slug}.json`,
  );
const A1 = shutdown("one", ["a-1"]);
/** What the run reports on a page for a record detecting a-1, without the folded text. */
const reported = (html: string, records = [A1]) =>
  pageProblems(records, readPage(html), KNOWN, new Set()).problems.map((p) => p.replace(/ \(folded: [a-z0-9]*\)/, ""));
const UNREAD = "table 1 row 2 may name a-1, which darnit did not read from it";

describe("the saved page in its schedule and archive layout", () => {
  it("reads every row: each model row with its replacement, the rest as the features and endpoints they are", async () => {
    const { replacements, rows, tables } = readPage(await FIXTURE);
    expect(tables.map((t) => t.error)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    // 165 data rows under 5 header rows; 136 name models and 6 retire fine-tuning on one.
    expect(rows).toHaveLength(170);
    expect(rows.filter((r) => r.models)).toHaveLength(136);
    expect(rows.filter((r) => r.exempt).map((r) => r.exempt)).toEqual([
      "babbage-002",
      "davinci-002",
      "ada",
      "babbage",
      "curie",
      "davinci",
    ]);
    // In the two tables that hold models, every row is one of those but the header and these, none of them a model.
    const inModelTable = (label: string) => /^table [15] /.test(label);
    expect(rows.filter((r) => inModelTable(r.label) && !r.models && !r.exempt).map((r) => r.cells[1])).toEqual([
      "Affected model",
      "Affected model or feature",
      "/v1/prompts and reusable prompt objects",
      "Evals API and dashboard, Datasets, prompt optimizer, and graders for eval workflows",
      "Agent Builder",
      "Videos API",
      "Assistants API",
      "OpenAI-Beta: realtime=v1",
      "OpenAI-Beta: assistants=v1",
      "/v1/fine-tunes",
      "/v1/edits",
      "/v1/engines",
      "/v1/search",
      "/v1/classifications",
      "/v1/answers",
    ]);
    const at = (m: string) => replacements.get(m);
    expect(at("gpt-5-2025-08-07")).toEqual(["gpt-6.2-sol"]); // a status column, the model under an anchor
    expect(at("gpt-image-1.5")).toEqual(["gpt-image-2.6-sunburst or gpt-image-2.6-flare"]); // "Listed replacement"
    expect(at("gpt-4-32k")).toEqual(["gpt-4o"]); // a past price in the model cell
    expect(at("code-davinci-002")).toEqual(["gpt-3.5-turbo-instruct", "gpt-4o"]); // each of the two notes
    expect(at("gpt-4-0314")).toEqual([
      "gpt-5, or gpt-4.1 for latency-sensitive tasks that don’t require reasoning",
      "gpt-4o",
    ]);
    // Every model row has its shutdown date but the one whose date the page calls an estimate.
    expect(rows.filter((r) => r.models && !r.shutdown).map((r) => r.cells[0])).toEqual([
      "Jun 13, 2024 Earliest estimate",
    ]);
  });

  it("reports one row and no other: the feature row naming model families, which only a person can confirm", async () => {
    const page = readPage(await FIXTURE);
    const shipped = (await loadRecords()).map((l) => l.record);
    const known = modelIds(parseSpec(await CORPUS("openapi.yaml")));
    // As npm run corpus checks a page, but with nothing listed as confirmed.
    const { records } = wholeRowRecords(shipped, page, new Set(listLines(await CORPUS("whole-rows.txt"))));
    const { problems } = pageProblems(records, page, known, new Set());
    const one = page.rows.find((r) => r.label === "table 2 row 3")!;
    expect(one.cells).toEqual([
      "Jan 11, 2027",
      "GPT-5.2, GPT-5.4, and GPT-5.4 mini with EU data residency and service_tier: fast or priority",
      "Deprecated",
      "The same models with EU data residency and Standard processing (service_tier: default), or the GPT-6.2 model family.",
      "Nov 18, 2026",
    ]);
    expect(problems.length).toBeGreaterThan(0);
    expect([...new Set(problems.map((p) => p.slice(0, p.indexOf(") may name"))))]).toEqual([
      `table 2 row 3 (folded: ${one.folded}`,
    ]);
    // Listed by its folded text, as a person would after reading it, the page has nothing left to report.
    expect(pageProblems(records, page, known, new Set([one.folded])).problems).toEqual([]);
  });

  it("saves and reads back as the same page", async () => {
    const page = readPage(await FIXTURE);
    const json = pageRowsJson(page, { source: PAGE, fetchedAt: "2026-11-08" });
    expect(readPageRows(json, PAGE).page).toStrictEqual(page);
  });

  it("keeps the one row with restricted access as a row no record detects, and reads a model with that status", async () => {
    const page = readPage(await FIXTURE);
    expect(page.rows.filter((r) => r.cells[2] === "Restricted access")).toEqual([
      {
        label: "table 2 row 2",
        cells: [
          "Dec 15, 2026",
          "Self-serve fine-tuning API and dashboard",
          "Restricted access",
          "See the fine-tuning timeline.",
          "May 7, 2026",
        ],
        folded: "dec152026selfservefinetuningapianddashboardrestrictedaccessseethefinetuningtimelinemay72026",
        read: [],
      },
    ]);
    expect(pageItems(page, [], "openai")).toContainEqual({
      key: 'page 2026-12-15 row ["Self-serve fine-tuning API and dashboard","Restricted access","See the fine-tuning timeline.","May 7, 2026"]',
      ids: [],
    });
    // The status is checked and not used: a model row with it is a model row like any other.
    const restricted = '<span data-deprecation-status="restricted-access">Restricted access</span>';
    expect(readPage(schedule([row("a-1", restricted)])).rows[1]).toMatchObject({ models: ["a-1"] });
  });

  it("pins the four rows retiring fine-tuning on a base model: read as that, never as the model's own row", async () => {
    const { replacements, rows } = readPage(await FIXTURE);
    const fineTuning = rows.filter((r) => r.cells[1]!.startsWith("Fine-tuning on "));
    expect(fineTuning.map((r) => [r.exempt, r.cells[1], r.cells[2]])).toEqual([
      ["ada", "Fine-tuning on ada Training price $0.40 / 1M tokens. Usage price $1.60 / 1M tokens", "babbage-002"],
      [
        "babbage",
        "Fine-tuning on babbage Training price $0.60 / 1M tokens. Usage price $2.40 / 1M tokens",
        "babbage-002",
      ],
      ["curie", "Fine-tuning on curie Training price $3.00 / 1M tokens. Usage price $12.00 / 1M tokens", "davinci-002"],
      [
        "davinci",
        "Fine-tuning on davinci Training price $30.00 / 1M tokens. Usage price $120.00 / 1K tokens",
        "davinci-002, gpt-3.5-turbo, gpt-4o",
      ],
    ]);
    expect(fineTuning.map((r) => [r.models, r.cells[0], r.cells[3]])).toEqual(
      Array(4).fill([undefined, "Jan 4, 2024", "Jul 6, 2023"]),
    );
    // Each base model keeps the replacement of its own row alone.
    expect(["ada", "babbage", "curie", "davinci"].map((m) => replacements.get(m))).toEqual([
      ["babbage-002"],
      ["babbage-002"],
      ["davinci-002"],
      ["davinci-002"],
    ]);
  });
});

describe("a cell of the new layout", () => {
  it("reads a span or small only with the one attribute the page gives it", () => {
    const price = "Historical price $1.00 / 1M tokens";
    for (const html of [
      schedule([row('<span id="2026-06-11-models"><code>a-1</code></span>')]),
      schedule([row("a-1", '<span data-deprecation-status="restricted-access">Restricted access</span>')]),
      schedule([row(`<code>a-1</code> <small class="deprecation-archive-price">${price}</small>`)]),
      schedule([
        row(
          "a-1",
          DEPRECATED,
          "x-1",
          'Jan 4, 2027 <small class="deprecation-date-qualification">Earliest estimate</small>',
        ),
      ]),
    ]) {
      const page = readPage(html);
      expect([html, page.tables[0]!.error, page.replacements.get("a-1")]).toEqual([html, undefined, ["x-1"]]);
    }
    for (const cell of [
      "<span>a-1</span>",
      '<span class="x">a-1</span>',
      '<span id="a" class="x">a-1</span>',
      '<span id="a" hidden>a-1</span>',
      '<span data-deprecation-status="deprecated" style="display:none">b-9</span>a-1',
      '<span data-deprecation-status="retired">a-1</span>',
      '<span data-deprecation-status="">a-1</span>',
      `a-1 <small>${price}</small>`,
      `a-1 <small class="x">${price}</small>`,
      `a-1 <small class="deprecation-archive-price hidden">${price}</small>`,
      `a-1 <small id="x">${price}</small>`,
      `a-1 <small class="deprecation-archive-price" hidden>${price}</small>`,
      '<span id="a"><b>a-1</b></span>',
    ]) {
      const page = readPage(schedule([row(cell)]));
      expect([cell, page.tables[0]!.error, page.rows, page.replacements.size]).toEqual([cell, MARKUP_ERROR, [], 0]);
      expect(reported(schedule([row(cell)]))).toEqual([`table 1: ${MARKUP_ERROR}`]);
    }
  });

  it("reads the models before a past price in the one form the page writes, and keeps the price out of the row's key", () => {
    const long = "Historical price $60.00 / 1M input tokens + $120 / 1M output tokens";
    expect(cellModels(`gpt-4-32k ${long}`)).toEqual(["gpt-4-32k"]);
    expect(cellModels("ada Historical price $0.40 / 1M tokens")).toEqual(["ada"]);
    expect(cellModels("a-1, a-2 Historical price $2 / 1M tokens")).toEqual(["a-1", "a-2"]);
    const page = readPage(schedule([row(`<code>a-1</code> <small class="deprecation-archive-price">${long}</small>`)]));
    expect(page.rows[1]).toMatchObject({ cells: ["Jan 4, 2027", `a-1 ${long}`, "Deprecated", "x-1", "Jul 6, 2026"] });
    expect(pageItems(page, [A1], "openai")[1]).toEqual({ key: "page 2027-01-04 a-1", ids: [A1.id] });
    for (const price of [
      "Historical price free",
      "Historical price $1.00 / 1K tokens",
      "Historical price $1.5 / 1M tokens",
      "Historical price 1.00 / 1M tokens",
      "Historical price $1.00 / 1M input tokens",
      "Historical price $1.00 / 1M output tokens + $2.00 / 1M input tokens",
      "Historical price $1.00 / 1M output tokens + $2.00 / 1M output tokens",
      "Historical price $1.00 / 1M tokens and b-2",
      "Historical price $1.00 / 1M tokens.",
      "historical price $1.00 / 1M tokens",
      "Price $1.00 / 1M tokens",
      "Historical price $1.00 / 1M tokens Historical price $1.00 / 1M tokens",
    ]) {
      expect([price, cellModels(`a-1 ${price}`)]).toEqual([price, undefined]);
      expect([price, reported(schedule([row(`a-1 ${price}`)]))]).toEqual([price, [UNREAD]]);
    }
    // Run together with the model, as the page never writes it, the price is no price.
    expect(reported(schedule([row(`a-1<small class="deprecation-archive-price">${long}</small>`)]))).toEqual([UNREAD]);
  });

  it("reads a model with one of the page's two notes, and no other note in parentheses", () => {
    expect(cellModels("code-davinci-002 (base GPT models)")).toEqual(["code-davinci-002"]);
    expect(cellModels("code-davinci-002 (Codex models)")).toEqual(["code-davinci-002"]);
    for (const note of [
      "(all snapshots)",
      "(Codex model)",
      "(codex models)",
      "(base GPT models) (Codex models)",
      "(Codex models) and b-2",
      "(Codex models, b-2)",
      "(and fine-tuning)",
    ]) {
      expect([note, cellModels(`a-1 ${note}`)]).toEqual([note, undefined]);
      expect([note, reported(schedule([row(`a-1 ${note}`)]))]).toEqual([note, [UNREAD]]);
    }
    expect(cellModels("a-1, a-2 (Codex models)")).toBeUndefined();
    expect(cellModels("GPT-9 (Codex models)")).toBeUndefined();
  });

  it("takes a row retiring fine-tuning only in the two forms the page writes", () => {
    const prices = "Training price $0.40 / 1M tokens. Usage price $1.60 / 1M tokens";
    const exempt = (cell: string) => readPage(schedule([row(cell)])).rows[1]!.exempt;
    expect(exempt(`Fine-tuning on a-1 ${prices}`)).toBe("a-1");
    expect(exempt("New fine-tuning training on a-1")).toBe("a-1");
    expect(reported(schedule([row(`Fine-tuning on a-1 ${prices}`)]))).toEqual([]);
    for (const cell of [
      "Fine-tuning on a-1",
      `Fine-tuning on a-1 and b-2 ${prices}`,
      `Fine-tuning on a-1 ${prices} and more`,
      "Fine-tuning on a-1 Training price $0.40 / 1K tokens. Usage price $1.60 / 1M tokens",
      "Fine-tuning on a-1 Training price free. Usage price $1.60 / 1M tokens",
      `New fine-tuning training on a-1 ${prices}`,
      `fine-tuning on a-1 ${prices}`,
    ]) {
      expect([cell, exempt(cell)]).toEqual([cell, undefined]);
      expect([cell, reported(schedule([row(cell)]))]).toEqual([cell, [UNREAD]]);
    }
  });
});

describe("a table of the new layout", () => {
  it("refuses a table with a row whose status is not one the page gives, and says so in the rows file", () => {
    for (const status of [
      "Retired",
      "deprecated",
      "Deprecated.",
      "",
      "Shutdown postponed",
      "<code>Deprecated</code> again",
    ]) {
      const html = schedule([row("b-2"), row("a-1", status)]);
      const page = readPage(html);
      expect([status, page.tables[0]!.error, page.rows, page.replacements.size]).toEqual([status, STATUS_ERROR, [], 0]);
      expect(reported(html)).toEqual([`table 1: ${STATUS_ERROR}`]);
      const back = readPageRows(pageRowsJson(page, { source: PAGE, fetchedAt: "2026-11-08" }), PAGE).page;
      expect(back).toStrictEqual(page);
    }
    expect(TABLE_ERRORS).toContain(STATUS_ERROR);
    // Every status column is held to it, not only the first.
    const twice = [...HEAD.slice(0, 3), ...HEAD.slice(2)];
    const second = (status: string) =>
      `<tr><td>Jan 4, 2027</td><td>a-1</td><td>Deprecated</td><td>${status}</td><td>x-1</td><td>Jul 6, 2026</td></tr>`;
    expect(readPage(schedule([second("Retired")], twice)).tables[0]!.error).toBe(STATUS_ERROR);
    expect(readPage(schedule([second("Restricted access")], twice)).replacements.get("a-1")).toEqual(["x-1"]);
    // A status the markup names and the text does not, or the other way round, is refused either way.
    const other = readPage(schedule([row("a-1", '<span data-deprecation-status="retired">Deprecated</span>')]));
    expect(other.tables[0]!.error).toBe(MARKUP_ERROR);
    // A rows file whose cells hold an unknown status reads as the refused table, not as rows.
    const saved = pageRowsJson(readPage(schedule([row("a-1")])), { source: PAGE, fetchedAt: "2026-11-08" });
    const edited = readPageRows(saved.replace('"Deprecated"', '"Retired"'), PAGE).page;
    expect([edited.tables[0]!.error, edited.rows]).toEqual([STATUS_ERROR, []]);
    // Only a deprecation table has a status darnit checks.
    const endpoints = readPage(
      "<table><tr><th>Endpoint</th><th>Status</th></tr><tr><td>/v1/x</td><td>Gone</td></tr></table>",
    );
    expect([endpoints.tables[0]!.error, endpoints.rows.length]).toEqual([undefined, 2]);
  });

  it("reads no model under a header with a column darnit does not know, so the run reports the row", () => {
    const [date, model, status, to, notice] = HEAD as [string, string, string, string, string];
    const cells = (n: number) =>
      `<tr><td>Jan 4, 2027</td><td>a-1</td>${"<td>Deprecated</td>".repeat(n - 4)}<td>x-1</td><td>Jul 6, 2026</td></tr>`;
    for (const head of [
      [date, model, status, "Extended until", to, notice],
      [date, model, status, to, notice, "Notes"],
      [date, model, "State", to, notice],
      [date, model, status, "Suggested replacement", notice],
      [date, "Announced", model, status, to, notice],
      ["Shutdown", model, status, to, notice],
    ]) {
      const html = schedule([cells(head.length)], head);
      const page = readPage(html);
      expect([head, page.replacements.size, page.rows.filter((r) => r.models)]).toEqual([head, 0, []]);
      expect([head, reported(html)]).toEqual([head, [UNREAD]]);
    }
    // The same row under the page's own headers is read, in any letter case.
    for (const head of [
      HEAD,
      HEAD.map((h) => h.toUpperCase()),
      [date, "Affected model or feature", "Listed replacement", notice],
    ])
      expect([head, readPage(schedule([cells(head.length)], head)).replacements.get("a-1")]).toEqual([head, ["x-1"]]);
  });
});

describe("a replacement cell naming more than one model", () => {
  const D1 = shutdown("two", ["d-1"]);
  const WHY = "for latency-sensitive tasks that don’t require reasoning";
  const to = (cell: string) => schedule([row("a-1", DEPRECATED, cell)]);
  const fix = (cell: string) => replacementsFor([A1], readPage(to(cell)), KNOWN).models.get(A1.id);

  it("counts each model offered as read from the row, with what it is for, and never picks one of them", async () => {
    const saved = readPage(await FIXTURE).rows.filter((r) => r.cells[2]?.startsWith("gpt-5, or gpt-4.1 for "));
    expect(saved.map((r) => r.read)).toEqual([
      ["gpt-4-0314", "gpt-5", "gpt-4.1"],
      ["gpt-4-0125-preview", "gpt-4-turbo-preview", "gpt-4-turbo-preview-completions", "gpt-5", "gpt-4.1"],
    ]);
    for (const [cell, offered] of [
      [`<code>d-1</code>, or <code>y-1</code> ${WHY}`, "d-1 or y-1"],
      [`d-1 ${WHY}, or y-1`, "d-1 or y-1"],
      [`x-1, d-1 ${WHY}, or y-1`, "x-1, d-1, or y-1"],
    ] as const) {
      expect([cell, reported(to(cell), [A1, D1])]).toEqual([cell, []]);
      expect([cell, fix(cell)]).toEqual([
        cell,
        { "a-1": { human: `not a plain swap: OpenAI recommends ${offered}`, source: PAGE } },
      ]);
    }
  });

  it("still reports a detected model the cell names anywhere else, and reads one model with a note as no rename", () => {
    const named = ["table 1 row 2 may name d-1, which darnit did not read from it"];
    expect(reported(to("x-1, or y-1 for anyone leaving d-1"), [A1, D1])).toEqual(named);
    expect(reported(to(`d-1 ${WHY}`), [A1, D1])).toEqual(named);
    expect(reported(to("x-1 and d-1, or y-1"), [A1, D1])).toEqual(named);
    for (const cell of [`d-1 ${WHY}`, "x-1, or y-1 for some, or see the guide", "the x-1 family, or y-1 for the rest"])
      expect([cell, fix(cell)]).toEqual([
        cell,
        { "a-1": { human: "OpenAI names no single replacement model", source: PAGE } },
      ]);
  });
});
