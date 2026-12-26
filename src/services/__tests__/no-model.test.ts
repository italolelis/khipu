import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { importsOf } from "./import-graph";

/* ---------------------------------------------------------------------------
   KHIPU CALLS NO MODEL (#180, spec #170, ADR-0043). The model client, its
   settings, the stored key and the `Assist` slot are gone, and this is the guard
   that keeps them gone. A reader who wants a model's help points their own agent
   at the API with their own token; nothing inside Khipu sends their figures to
   one.

   THREE WAYS A MODEL COMES BACK, AND EACH IS A CHECK:

     1. A MODULE THAT REACHES A MODEL CLIENT. Every source file under `src/`,
        `packages/` and `scripts/` is parsed (the syntax tree `import-graph.ts`
        builds, so prose about an import is not an import) and no import may
        resolve to `lib/ai/*` or to an AI provider's SDK.
     2. A PROVIDER PACKAGE IN `package.json`. A dependency nobody imports yet is
        the first half of a call somebody is about to write; any of the four
        dependency maps counts.
     3. A CLIENT WRITTEN AGAINST `fetch`. The old client was exactly that — no SDK,
        a base URL and three `fetch` calls — so an import check alone would have
        passed it. A provider's API host in source is refused too.

   THE LISTS NAME PROVIDERS, NOT EVERY POSSIBLE ONE. A new provider is a line
   here; the test that matters most is that the check can fail at all, which the
   pretend files below prove before the real repository is read.
--------------------------------------------------------------------------- */

/** Package names, or prefixes ending in `/`, of AI provider SDKs and frameworks. */
const MODEL_PACKAGES = [
  "openai", "@openai/", "@anthropic-ai/", "ai", "@ai-sdk/", "@openrouter/", "langchain", "@langchain/",
  "@google/generative-ai", "@google/genai", "@mistralai/", "cohere-ai", "ollama", "groq-sdk",
  "@huggingface/inference", "replicate", "@aws-sdk/client-bedrock-runtime", "llamaindex",
] as const;

/** The module the model client lived in, once a specifier is resolved to a repo path. */
const MODEL_MODULE = /^src\/lib\/ai(\/|$)/;

/* RESOLVED BEFORE IT IS JUDGED, the same rule `src/domain`'s guard follows: `./ai/client`
   from `src/lib/x.ts` is the client, and a pattern over the raw specifier misses it. */
function resolve(file: string, specifier: string): string {
  if (specifier.startsWith("@/")) return `src/${specifier.slice(2)}`;
  if (specifier.startsWith(".")) return posix.join(posix.dirname(file), specifier);
  return specifier;
}

/** Model provider API hosts. A literal one in source is a client written by hand. */
const MODEL_HOSTS = /\b(openrouter\.ai\/api|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.mistral\.ai|api\.groq\.com)\b/;

function isModelPackage(specifier: string): boolean {
  return MODEL_PACKAGES.some((p) => (p.endsWith("/") ? specifier.startsWith(p) : specifier === p || specifier.startsWith(`${p}/`)));
}

/** What in one file reaches a model: the offending import or host, or nothing. */
export function modelReachIn(file: string, src: string): string[] {
  const found: string[] = [];
  for (const { specifier } of importsOf(src, file)) {
    if (specifier && (isModelPackage(specifier) || MODEL_MODULE.test(resolve(file, specifier)))) {
      found.push(`${file} imports ${specifier}`);
    }
  }
  const host = MODEL_HOSTS.exec(src);
  if (host) found.push(`${file} names ${host[1]}`);
  return found;
}

/** Every dependency, of any kind, that is an AI provider's package. */
export function modelDependencies(pkg: Record<string, unknown>): string[] {
  const maps = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
  return maps.flatMap((m) => Object.keys((pkg[m] as Record<string, string> | undefined) ?? {}))
    .filter(isModelPackage);
}

/* --------------------------- the check can fail ---------------------------- */

test("A MODEL CLIENT IMPORTED BACK, BY ANY PATH, IS REFUSED", () => {
  assert.deepEqual(modelReachIn("src/services/x.ts", `import { chatJson } from "@/lib/ai/client";`),
    ["src/services/x.ts imports @/lib/ai/client"]);
  assert.equal(modelReachIn("src/lib/x.ts", `import { c } from "./ai/client";`).length, 1);
  assert.equal(modelReachIn("src/services/x.ts", `const m = await import("../lib/ai");`).length, 1);
  assert.equal(modelReachIn("scripts/x.ts", `import { c } from "../src/lib/ai/client";`).length, 1);
  assert.equal(modelReachIn("src/lib/x.ts", `import OpenAI from "openai";`).length, 1);
  assert.equal(modelReachIn("src/lib/x.ts", `import Anthropic from "@anthropic-ai/sdk";`).length, 1);
  assert.equal(modelReachIn("src/lib/x.ts", `import { generateText } from "ai";`).length, 1);
  assert.equal(modelReachIn("src/lib/x.ts", `import { openai } from "@ai-sdk/openai";`).length, 1);
});

test("A CLIENT WRITTEN AGAINST FETCH IS REFUSED BY ITS HOST", () => {
  assert.equal(modelReachIn("src/lib/x.ts", `const BASE = "https://openrouter.ai/api/v1";`).length, 1);
  assert.equal(modelReachIn("src/lib/x.ts", `fetch("https://api.anthropic.com/v1/messages")`).length, 1);
});

test("WHAT ONLY LOOKS LIKE ONE IS NOT (the control that gives the refusals their meaning)", () => {
  assert.deepEqual(modelReachIn("src/lib/x.ts", `
    // lib/ai/client.ts was removed by #180
    import { cn } from "@/lib/utils";
    import { aid } from "@/lib/aid";
    import { a } from "./lib/ai/x";
    import x from "aiohttp-like";
    import { z } from "zod";
  `), []);
});

test("A PROVIDER PACKAGE IN ANY DEPENDENCY MAP IS REFUSED", () => {
  assert.deepEqual(modelDependencies({ dependencies: { next: "1", openai: "4" } }), ["openai"]);
  assert.deepEqual(modelDependencies({ devDependencies: { "@anthropic-ai/sdk": "1" } }), ["@anthropic-ai/sdk"]);
  assert.deepEqual(modelDependencies({ optionalDependencies: { "@ai-sdk/openai": "1" } }), ["@ai-sdk/openai"]);
  assert.deepEqual(modelDependencies({ dependencies: { react: "19", zod: "4" } }), []);
});

/* ------------------------------ the real thing ---------------------------- */

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP = /(^|\/)(node_modules|dist|\.next|generated)(\/|$)/;

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => `${dir}/${f}`)
    .filter((f) => !SKIP.test(f) && SOURCE.test(f) && statSync(f).isFile());
}

/* This file names the hosts and packages it refuses, which is the point of it. */
const SELF = "src/services/__tests__/no-model.test.ts";

test("NO MODULE IN THE REPOSITORY REACHES A MODEL", () => {
  const files = ["src", "packages", "scripts"].flatMap(sourceFiles).filter((f) => f !== SELF);
  assert.ok(files.length > 500, `only ${files.length} source files found; the walk lost its place`);
  assert.ok(files.includes("src/services/operation.ts") && files.includes("packages/mcp/src/main.ts"),
    "the walk missed a directory it claims to read");
  assert.deepEqual(files.flatMap((f) => modelReachIn(f, readFileSync(f, "utf8"))), []);
});

test("NO AI PROVIDER PACKAGE IS A DEPENDENCY, OF THE APP OR OF THE MCP SERVER", () => {
  for (const manifest of ["package.json", "packages/mcp/package.json"]) {
    assert.deepEqual(modelDependencies(JSON.parse(readFileSync(manifest, "utf8"))), [], manifest);
  }
});

test("THE MODEL CLIENT'S DIRECTORY IS GONE", () => {
  assert.equal(existsSync("src/lib/ai"), false, "src/lib/ai still exists");
});
