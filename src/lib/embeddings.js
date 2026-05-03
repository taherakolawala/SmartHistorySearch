const EMBEDDING_DIMENSIONS = 384;
const MAX_TOKENS = 220;

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "with"
]);

export function buildTextEmbedding(input, dimensions = EMBEDDING_DIMENSIONS) {
  const vector = new Array(dimensions).fill(0);
  const tokens = tokenizeForEmbedding(input).slice(0, MAX_TOKENS);

  if (!tokens.length) return vector;

  for (const token of tokens) {
    addFeature(vector, token, 1);
    addFeature(vector, stemToken(token), 0.65);

    for (const gram of charTrigrams(token)) {
      addFeature(vector, gram, 0.18);
    }
  }

  normalizeVector(vector);
  return vector;
}

export function textForEmbedding(record) {
  return [record?.title, record?.domain, record?.text || record?.snippetSource || record?.url]
    .filter(Boolean)
    .join(" ");
}

export function tokenizeForEmbedding(input) {
  return String(input || "")
    .toLowerCase()
    .replace(/https?:\/\/|www\./g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function addFeature(vector, feature, weight) {
  if (!feature) return;

  const hash = hashString(feature);
  const index = Math.abs(hash) % vector.length;
  const sign = hash & 1 ? 1 : -1;
  vector[index] += sign * weight;
}

function normalizeVector(vector) {
  const magnitude = Math.sqrt(vector.reduce((total, value) => total + value * value, 0));
  if (!magnitude) return;

  for (let index = 0; index < vector.length; index += 1) {
    vector[index] = Number((vector[index] / magnitude).toFixed(6));
  }
}

function charTrigrams(token) {
  const padded = ` ${token} `;
  if (padded.length <= 3) return [padded];

  const grams = [];
  for (let index = 0; index <= padded.length - 3; index += 1) {
    grams.push(padded.slice(index, index + 3));
  }
  return grams;
}

function stemToken(token) {
  return token
    .replace(/(?:ing|edly|edly|ed|ly|es|s)$/u, "")
    .replace(/(?:tion|ions)$/u, "t");
}

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}
