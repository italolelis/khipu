import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   A code-owned prompt template, in two halves (ADR-0037).

     prefix   what is the same for every batch of one run: the role and rules,
              the pack's brief and lists, then the reader's facts. Ordered from
              most to least stable, and rendered from FACTS ONLY.
     tail     what changes per call: the batch.

   WHY TWO HALVES AND NOT ONE STRING. Prompt caching matches a prompt from its
   first byte; the first byte that differs ends the cache hit. A batch placed
   before the facts, or a timestamp inside the rules, would silently turn every
   call into a full-price call, and nothing on screen would say so. Making the
   prefix a function of the facts alone means a batch CANNOT reach it, by
   construction: a `{{batch}}` in the prefix is a missing fact and throws.

   WHY NAMED VARIABLES AND NOT A TEMPLATE LIBRARY. A template here is data the
   code owns, filled from facts the code holds. The reader never edits one, and
   no free text of theirs is placed among the instructions, so the rules (no
   arithmetic, closed answers) cannot be talked out of. `{{name}}` is the whole
   syntax, and a value is inserted as text in ONE pass: a value that happens to
   contain `{{other}}` is not expanded again, which is what keeps a merchant
   string from becoming an instruction.

   A variable nobody supplied THROWS, naming it. The alternative, printing an
   empty string, sends the model a prompt with a hole in its rules and produces
   plausible output from it.

   `startPromptRun` is one run's handle: the prefix rendered once, one session
   id (so OpenRouter routes every batch to the provider that holds the cache),
   and the cache marker. Its `batch()` spreads straight into `chatJson`.
--------------------------------------------------------------------------- */

/** Sections of the prefix are joined by a blank line. One place, so it is never two. */
const SECTION_JOIN = "\n\n";

const VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export type PromptValues = Record<string, string>;

export type PromptTemplateDef = {
  /** For the error messages; never sent to the model. */
  name: string;
  /** Most stable first. Every `{{variable}}` here is a fact. */
  prefix: string[];
  /** The part that changes per call. Every `{{variable}}` here is a batch value. */
  tail: string;
};

export type RenderedPrompt = { prefix: string; tail: string };

function fill(text: string, values: PromptValues, what: string, template: string): string {
  // One pass over the TEMPLATE text, so an inserted value is never re-scanned.
  return text.replace(VARIABLE, (_m, key: string) => {
    const v = values[key];
    if (v === undefined) {
      throw new Error(`Prompt template "${template}": no ${what} named "${key}" was supplied.`);
    }
    return v;
  });
}

export type PromptTemplate = {
  readonly name: string;
  renderPrefix(facts: PromptValues): string;
  renderTail(batch: PromptValues): string;
  render(facts: PromptValues, batch: PromptValues): RenderedPrompt;
};

export function definePromptTemplate(def: PromptTemplateDef): PromptTemplate {
  const renderPrefix = (facts: PromptValues) =>
    def.prefix.map((s) => fill(s, facts, "fact", def.name)).join(SECTION_JOIN);
  const renderTail = (batch: PromptValues) => fill(def.tail, batch, "batch value", def.name);
  return {
    name: def.name,
    renderPrefix,
    renderTail,
    render: (facts, batch) => ({ prefix: renderPrefix(facts), tail: renderTail(batch) }),
  };
}

/** What `chatJson` takes from a run, per call. */
export type RunCall = {
  system: string;
  user: string;
  sessionId: string;
  cachePrefix: true;
};

export function startPromptRun(
  template: PromptTemplate,
  facts: PromptValues,
  sessionId: string = randomUUID(),
): { sessionId: string; batch(values: PromptValues): RunCall } {
  // Rendered once: the prefix of every call in the run is the same string
  // object, not merely an equal one.
  const prefix = template.renderPrefix(facts);
  return {
    sessionId,
    batch(values) {
      return { system: prefix, user: template.renderTail(values), sessionId, cachePrefix: true };
    },
  };
}
