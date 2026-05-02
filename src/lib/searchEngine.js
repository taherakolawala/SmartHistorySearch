const DEFAULT_MAX_RESULTS = 8;
const RECENCY_DECAY_LAMBDA = 0.001;

export function keywordSearchRecords(records, rawQuery, options = {}) {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const now = options.now || Date.now();
  const maxResults = options.maxResults || DEFAULT_MAX_RESULTS;

  return records
    .map((record) => scoreKeywordRecord(record, rawQuery, query, now))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults);
}

export function scoreKeywordRecord(record, rawQuery, query, now) {
  const title = (record.title || "").toLowerCase();
  const url = (record.url || "").toLowerCase();
  const text = (record.text || "").toLowerCase();
  const titleHit = title.includes(query);
  const urlHit = url.includes(query);
  const textHit = text.includes(query);

  if (!titleHit && !urlHit && !textHit) return null;

  const daysSinceVisit = Math.max(0, (now - (record.lastVisited || now)) / 86400000);
  const recency = Math.exp(-RECENCY_DECAY_LAMBDA * daysSinceVisit);
  const matchScore = (titleHit ? 3 : 0) + (urlHit ? 2 : 0) + (textHit ? 1 : 0);

  return {
    url: record.url,
    title: record.title || record.url,
    domain: record.domain || "",
    lastVisited: record.lastVisited,
    contentType: record.contentType,
    snippet: buildSnippet(record.snippetSource || record.text || record.url, rawQuery),
    score: matchScore + recency
  };
}

export function buildSnippet(source, query) {
  const compact = String(source || "").replace(/\s+/g, " ").trim();
  if (!compact) return "";

  const lower = compact.toLowerCase();
  const needle = query.trim().toLowerCase();
  const index = needle ? lower.indexOf(needle) : -1;
  if (index === -1) return compact.slice(0, 180);

  const start = Math.max(0, index - 70);
  const end = Math.min(compact.length, index + needle.length + 90);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < compact.length ? "..." : "";

  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

export function cosineSimilarity(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }

  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function semanticScore(similarity, lastVisited, now = Date.now()) {
  const daysSinceVisit = Math.max(0, (now - (lastVisited || now)) / 86400000);
  return similarity * Math.exp(-RECENCY_DECAY_LAMBDA * daysSinceVisit);
}
