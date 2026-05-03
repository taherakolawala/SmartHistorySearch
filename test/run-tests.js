import assert from "node:assert/strict";

import { getBackfillWindow, normalizeBackfillDays, prepareBackfillQueue, takeBatch } from "../src/lib/backfill.js";
import { buildTextEmbedding, textForEmbedding, tokenizeForEmbedding } from "../src/lib/embeddings.js";
import { extractTextFromHtml } from "../src/lib/extractor.js";
import { createIndexStore } from "../src/lib/indexStore.js";
import { buildSnippet, cosineSimilarity, hybridSearchRecords, keywordSearchRecords, semanticScore, semanticSearchRecords } from "../src/lib/searchEngine.js";
import { createFakeIndexedDB } from "./helpers/fakeIndexedDB.js";

const tests = [];

test("keyword search ranks title hits above body-only hits", () => {
  const now = Date.UTC(2026, 0, 1);
  const results = keywordSearchRecords(
    [
      {
        url: "https://example.com/body",
        title: "Other page",
        domain: "example.com",
        text: "deep learning notes",
        lastVisited: now
      },
      {
        url: "https://example.com/title",
        title: "Deep learning guide",
        domain: "example.com",
        text: "",
        lastVisited: now - 30 * 86400000
      }
    ],
    "deep",
    { now }
  );

  assert.equal(results[0].url, "https://example.com/title");
});

test("snippet centers a query match and adds ellipses when trimmed", () => {
  const snippet = buildSnippet(`${"before ".repeat(20)}needle ${"after ".repeat(20)}`, "needle");

  assert.match(snippet, /^\.\.\./);
  assert.match(snippet, /needle/);
  assert.match(snippet, /\.\.\.$/);
});

test("cosine similarity and semantic score favor strong relevance over mild recency", () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);

  const olderStrong = semanticScore(0.95, now - 180 * 86400000, now);
  const recentWeak = semanticScore(0.6, now - 1 * 86400000, now);
  assert.ok(olderStrong > recentWeak);
});

test("local embeddings are normalized and stable", () => {
  const first = buildTextEmbedding("vector search documentation");
  const second = buildTextEmbedding("vector search documentation");
  const magnitude = Math.sqrt(first.reduce((total, value) => total + value * value, 0));

  assert.equal(first.length, 384);
  assert.deepEqual(first, second);
  assert.ok(Math.abs(magnitude - 1) < 0.0001);
});

test("semantic search ranks embedded content by vector similarity", () => {
  const queryEmbedding = buildTextEmbedding("pasta sauce recipe");
  const results = semanticSearchRecords(
    [
      {
        url: "https://example.com/pasta",
        title: "Tomato pasta sauce",
        domain: "example.com",
        text: "recipe with pasta tomatoes garlic and sauce",
        embedding: buildTextEmbedding("recipe with pasta tomatoes garlic and sauce"),
        lastVisited: Date.UTC(2026, 0, 1)
      },
      {
        url: "https://example.com/vector",
        title: "Vector database notes",
        domain: "example.com",
        text: "embeddings and cosine similarity",
        embedding: buildTextEmbedding("embeddings and cosine similarity"),
        lastVisited: Date.UTC(2026, 0, 1)
      }
    ],
    "pasta sauce recipe",
    queryEmbedding,
    { now: Date.UTC(2026, 0, 2) }
  );

  assert.equal(results[0].url, "https://example.com/pasta");
  assert.equal(results[0].rankingMode, "semantic");
});

test("hybrid search keeps direct content matches ahead of weak semantic noise", () => {
  const query = "theory of relativity";
  const queryEmbedding = buildTextEmbedding(query);
  const results = hybridSearchRecords(
    [
      {
        url: "https://en.wikipedia.org/wiki/Albert_Einstein",
        title: "Albert Einstein - Wikipedia",
        domain: "en.wikipedia.org",
        text: "Albert Einstein developed the theory of relativity and changed modern physics.",
        embedding: buildTextEmbedding("Albert Einstein developed the theory of relativity and changed modern physics."),
        lastVisited: Date.UTC(2026, 0, 1)
      },
      {
        url: "https://foxnews.com/story",
        title: "Fox News",
        domain: "foxnews.com",
        text: "politics election television breaking media opinion",
        embedding: buildTextEmbedding("politics election television breaking media opinion"),
        lastVisited: Date.UTC(2026, 0, 2)
      },
      {
        url: "https://supabase.com/docs",
        title: "Supabase docs",
        domain: "supabase.com",
        text: "database postgres authentication realtime documentation",
        embedding: buildTextEmbedding("database postgres authentication realtime documentation"),
        lastVisited: Date.UTC(2026, 0, 2)
      }
    ],
    query,
    queryEmbedding,
    { now: Date.UTC(2026, 0, 3) }
  );

  assert.equal(results[0].url, "https://en.wikipedia.org/wiki/Albert_Einstein");
  assert.equal(results[0].rankingMode, "hybrid");
  assert.ok(!results.some((result) => result.url === "https://foxnews.com/story"));
});

test("embedding text combines title domain and body text", () => {
  const text = textForEmbedding({
    title: "History search",
    domain: "example.com",
    text: "Find pages by topic"
  });

  assert.equal(text, "History search example.com Find pages by topic");
  assert.deepEqual(tokenizeForEmbedding("The quick, searching pages!"), ["quick", "searching", "pages"]);
});

test("normalizes supported backfill depths", () => {
  assert.equal(normalizeBackfillDays(1), 1);
  assert.equal(normalizeBackfillDays("14"), 14);
  assert.equal(normalizeBackfillDays(365), 7);
});

test("computes a backfill time window", () => {
  const now = Date.UTC(2026, 0, 8);
  const window = getBackfillWindow(7, now);

  assert.equal(window.days, 7);
  assert.equal(window.endTime, now);
  assert.equal(window.startTime, Date.UTC(2026, 0, 1));
});

test("prepares queue by filtering non-http URLs and sorting by most recent visit", () => {
  const queue = prepareBackfillQueue(
    [
      { url: "chrome://extensions", lastVisitTime: 300 },
      { url: "https://older.example", lastVisitTime: 100 },
      { url: "https://newer.example", lastVisitTime: 200 }
    ],
    (url) => /^https?:/.test(url)
  );

  assert.deepEqual(
    queue.map((item) => item.url),
    ["https://newer.example", "https://older.example"]
  );
});

test("takes fixed-size batches from a mutable queue", () => {
  const queue = [1, 2, 3, 4, 5];

  assert.deepEqual(takeBatch(queue, 2), [1, 2]);
  assert.deepEqual(queue, [3, 4, 5]);
});

test("extracts page text while stripping boilerplate containers", () => {
  const text = extractTextFromHtml(`
    <html>
      <body>
        <header>Top navigation</header>
        <nav>Docs Products Pricing</nav>
        <main>
          <h1>Vector search notes</h1>
          <p>Embeddings can retrieve pages by topic.</p>
        </main>
        <footer>Copyright</footer>
        <script>window.secret = true</script>
      </body>
    </html>
  `);

  assert.equal(text, "Vector search notes Embeddings can retrieve pages by topic.");
});

test("limits extracted text to the requested word count", () => {
  const text = extractTextFromHtml("<main>one two three four five</main>", 3);

  assert.equal(text, "one two three");
});

test("index store upserts by URL and returns all records", async () => {
  const store = createIndexStore({
    indexedDB: createFakeIndexedDB(),
    dbName: "test-db",
    dbVersion: 1,
    storeName: "pages"
  });

  await store.put({ url: "https://example.com", title: "First", contentType: "title-only" });
  await store.put({ url: "https://example.com", title: "Second", contentType: "full" });

  const record = await store.get("https://example.com");
  const all = await store.getAll();

  assert.equal(record.title, "Second");
  assert.equal(record.contentType, "full");
  assert.equal(all.length, 1);
});

test("index store clears and deletes records", async () => {
  const store = createIndexStore({
    indexedDB: createFakeIndexedDB(),
    dbName: "test-db",
    dbVersion: 1,
    storeName: "pages"
  });

  await store.put({ url: "https://one.example", title: "One" });
  await store.put({ url: "https://two.example", title: "Two" });
  await store.deleteMany(["https://one.example"]);
  assert.deepEqual(
    (await store.getAll()).map((record) => record.url),
    ["https://two.example"]
  );

  await store.clear();
  assert.equal((await store.getAll()).length, 0);
});

for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

function test(name, fn) {
  tests.push({ name, fn });
}
