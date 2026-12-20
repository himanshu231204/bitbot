// The Gemini embedding client, against a fake fetch. No network, no real key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { GeminiEmbedder, DEFAULT_EMBEDDING_DIMS } = require(
  join(app, "dist/main/memory/memory-embedder.js"),
);

const KEY = "AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0";

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("sends the text and task type, with the key in a header and not in the URL", async () => {
  const seen = [];
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    fetch: async (url, init) => {
      seen.push({ url: String(url), init });
      return reply({ embedding: { values: Array.from({ length: 4 }, (_, i) => i + 1) } });
    },
    dims: 4,
  });
  const vector = await embedder.embed("open the diagram", "query");
  const { url, init } = seen[0];
  assert.match(
    url,
    /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/[\w.-]+:embedContent$/,
  );
  assert.equal(url.includes(KEY), false);
  assert.equal(init.headers["x-goog-api-key"], KEY);
  const body = JSON.parse(init.body);
  assert.equal(body.content.parts[0].text, "open the diagram");
  assert.equal(body.taskType, "RETRIEVAL_QUERY");
  assert.equal(body.outputDimensionality, 4);
  assert.ok(vector instanceof Float32Array);
  // Shorter-than-native vectors are unit length, as Google's documentation asks.
  assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-6);
});

test("uses the document task type for saved memories", async () => {
  let task;
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    fetch: async (_url, init) => {
      task = JSON.parse(init.body).taskType;
      return reply({ embedding: { values: [1, 0] } });
    },
    dims: 2,
  });
  await embedder.embed("x", "document");
  assert.equal(task, "RETRIEVAL_DOCUMENT");
  assert.equal(DEFAULT_EMBEDDING_DIMS, 768);
});

test("fails without a key and without calling the network", async () => {
  let called = false;
  const embedder = new GeminiEmbedder({
    getApiKey: () => undefined,
    fetch: async () => {
      called = true;
      return reply({});
    },
  });
  await assert.rejects(embedder.embed("x", "query"), /API key/);
  assert.equal(called, false);
});

test("an error response never carries the key or the memory text", async () => {
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    fetch: async () => reply({ error: { message: `bad key ${KEY} for text secret plan` } }, 400),
    dims: 2,
  });
  await assert.rejects(embedder.embed("secret plan", "document"), (err) => {
    assert.match(err.message, /400/);
    assert.equal(err.message.includes(KEY), false);
    assert.equal(err.message.includes("secret plan"), false);
    return true;
  });
});

test("rejects a reply with the wrong number of values", async () => {
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    fetch: async () => reply({ embedding: { values: [1, 2, 3] } }),
    dims: 2,
  });
  await assert.rejects(embedder.embed("x", "query"), /values/);
});

test("rejects a reply that is not numbers", async () => {
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    fetch: async () => reply({ embedding: { values: ["a", "b"] } }),
    dims: 2,
  });
  await assert.rejects(embedder.embed("x", "query"), /values/);
});

test("gives up when the request is too slow", async () => {
  const embedder = new GeminiEmbedder({
    getApiKey: () => KEY,
    timeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
    dims: 2,
  });
  await assert.rejects(embedder.embed("x", "query"), /timed out/);
});
