import assert from "node:assert/strict";
import { test } from "node:test";
import { createDispatcher, type AnyHandler } from "@/api/dispatch";
import { loadSpec } from "@/api/spec";
import { MAX_UPLOAD_BODY_BYTES } from "@/lib/sources/upload-limit";
import { scopeFor } from "@/lib/scope";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   A REQUEST BODY IS LIMITED WHILE IT IS READ, NOT AFTER IT HAS BEEN BUFFERED.

   `request.formData()` and `request.text()` hold the whole body in memory before any
   check of ours runs, and the Service's 10 MB check on a Statement came after two
   copies of it. The dispatcher now reads the body through a counting reader, and refuses
   on the declared `Content-Length` before reading anything.

   The tests drive the real dispatcher with the real spec and a stub handler, so what is
   asserted is what a caller sees (a 413 Problem) and what the server did (how much of a
   stream it pulled before it stopped), not how the reader is written.
--------------------------------------------------------------------------- */

const scope = scopeFor("10b510b5-0000-4000-8000-0000000b0001");
let reached = 0;
const handlers: Record<string, AnyHandler> = {
  stageImport: async () => { reached++; return { status: 201, body: {} }; },
  createCategory: async () => { reached++; return { status: 201, body: {} }; },
};
const dispatch = createDispatcher({ spec: loadSpec(), handlers, authenticate: async () => sessionContext(scope) });

const MIB = 1024 * 1024;
const PROBLEM = "https://khipu.money/problems/payload-too-large";

/** A body that yields `chunks` chunks of `size` bytes, counting how many were pulled. */
function endlessBody(size: number, chunks: number) {
  const pulled = { n: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.n >= chunks) return controller.close();
      pulled.n++;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  }, { highWaterMark: 0 });                       // no read-ahead: every pull is a read the server made
  return { body, pulled };
}

const post = (path: string, init: RequestInit & { duplex?: "half" }) =>
  dispatch(new Request(`http://khipu.test/api${path}`, { method: "POST", ...init }));

test("A MULTIPART BODY IS REFUSED PART-WAY THROUGH, not after it has all been buffered", async () => {
  const { body, pulled } = endlessBody(MIB, 2_000);                    // 2 GB on offer
  const res = await post("/imports", {
    body, duplex: "half",
    headers: { "content-type": "multipart/form-data; boundary=x", authorization: "Bearer x" },
  });
  assert.equal(res.status, 413);
  assert.equal(((await res.json()) as { type: string }).type, PROBLEM);
  assert.ok(pulled.n <= Math.ceil(MAX_UPLOAD_BODY_BYTES / MIB) + 2, `read ${pulled.n} MiB before refusing`);
  assert.equal(reached, 0, "the handler ran");
});

test("A JSON BODY IS REFUSED PART-WAY THROUGH TOO", async () => {
  const { body, pulled } = endlessBody(MIB, 500);
  const res = await post("/categories", {
    body, duplex: "half",
    headers: { "content-type": "application/json", authorization: "Bearer x" },
  });
  assert.equal(res.status, 413);
  assert.ok(pulled.n <= 4, `read ${pulled.n} MiB of a JSON body before refusing`);
  assert.equal(reached, 0);
});

test("A DECLARED CONTENT-LENGTH OVER THE LIMIT IS REFUSED BEFORE ANYTHING IS READ", async () => {
  const { body, pulled } = endlessBody(1024, 10);
  const res = await post("/imports", {
    body, duplex: "half",
    headers: {
      "content-type": "multipart/form-data; boundary=x", authorization: "Bearer x",
      "content-length": String(MAX_UPLOAD_BODY_BYTES + 1),
    },
  });
  assert.equal(res.status, 413);
  assert.equal(pulled.n, 0, "the body was read although its declared size was over the limit");
});

test("A BODY INSIDE THE LIMIT STILL REACHES THE HANDLER", async () => {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(2 * MIB).fill(0x61)], "s.csv", { type: "text/csv" }));
  const before = reached;
  const res = await dispatch(new Request("http://khipu.test/api/imports", {
    method: "POST", body: form, headers: { authorization: "Bearer x" },
  }));
  assert.equal(res.status, 201);
  assert.equal(reached, before + 1);

  const json = await dispatch(new Request("http://khipu.test/api/categories", {
    method: "POST", body: JSON.stringify({ name: "Groceries", bucket: "needs" }),
    headers: { "content-type": "application/json", authorization: "Bearer x" },
  }));
  assert.notEqual(json.status, 413);
});
