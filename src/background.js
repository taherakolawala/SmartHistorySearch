import { getBackfillWindow, prepareBackfillQueue, takeBatch, normalizeBackfillDays as normalizeBackfillDaysValue } from "./lib/backfill.js";
import { domainMatches as matchesDomain, getDomain as domainFromUrl, isIndexableUrl as canIndexUrl, normalizeDomain as cleanDomain } from "./lib/domain.js";
import { buildTextEmbedding, textForEmbedding } from "./lib/embeddings.js";
import { buildSnippet as makeSnippet, hybridSearchRecords, keywordSearchRecords } from "./lib/searchEngine.js";

const DB_NAME = "smart-history-search";
const DB_VERSION = 1;
const STORE_NAME = "pages";
const MAX_RESULTS = 8;
const EXCLUDED_DOMAINS_KEY = "excludedDomains";
const ONBOARDING_COMPLETE_KEY = "onboardingComplete";
const BACKFILL_BATCH_SIZE = 100;
const BACKFILL_BATCH_DELAY_MS = 1000;
const EMBEDDING_REQUEST_TIMEOUT_MS = 5000;

let backfillState = {
  active: false,
  total: 0,
  processed: 0,
  indexed: 0,
  skipped: 0,
  startedAt: null,
  finishedAt: null,
  error: null
};

let dbPromise;
let backfillQueue = [];
let backfillTimer = null;
let embeddingWorker = null;
let embeddingRequestId = 0;
const embeddingRequests = new Map();
let embeddingRuntime = {
  engine: "lightweight local",
  ready: true,
  worker: "fallback",
  error: null
};

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== "install") return;

  await chrome.storage.local.set({ [ONBOARDING_COMPLETE_KEY]: false });
  await chrome.tabs.create({ url: chrome.runtime.getURL("onboarding/onboarding.html") });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-search") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_OVERLAY" }).catch(() => {
    // Some Chrome pages and extension pages cannot receive content scripts.
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((response) => sendResponse(response))
    .catch((error) => {
      console.error("SmartHistorySearch background error", error);
      sendResponse({ ok: false, error: error.message });
    });

  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "INDEX_PAGE":
      await upsertPage(normalizePage(message.page, sender));
      return { ok: true };
    case "SEARCH":
      return { ok: true, results: await keywordSearch(message.query || "") };
    case "SEARCH_KEYWORD":
      return { ok: true, results: await keywordSearch(message.query || ""), mode: "keyword" };
    case "SEARCH_SEMANTIC":
      return { ok: true, results: await semanticSearch(message.query || ""), mode: "semantic" };
    case "OPEN_RESULT":
      if (message.url) {
        await chrome.tabs.create({ url: message.url, active: true });
      }
      return { ok: true };
    case "GET_OPTIONS_STATE":
      return { ok: true, state: await getOptionsState() };
    case "ADD_EXCLUDED_DOMAIN":
      return { ok: true, state: await addExcludedDomain(message.domain || "") };
    case "REMOVE_EXCLUDED_DOMAIN":
      return { ok: true, state: await removeExcludedDomain(message.domain || "") };
    case "CLEAR_INDEX":
      await clearIndex();
      return { ok: true, state: await getOptionsState() };
    case "START_BACKFILL":
      return { ok: true, state: await startBackfill(message.days || 7) };
    case "GET_BACKFILL_STATE":
      return { ok: true, state: await getOptionsState() };
    case "GET_EMBEDDING_STATE":
      return { ok: true, state: await getEmbeddingState() };
    case "COMPLETE_ONBOARDING":
      await chrome.storage.local.set({ [ONBOARDING_COMPLETE_KEY]: true });
      return { ok: true };
    default:
      return { ok: false, error: "Unknown message type" };
  }
}

function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "url" });
        store.createIndex("lastVisited", "lastVisited");
        store.createIndex("domain", "domain");
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

async function upsertPage(page) {
  if (!page?.url || !isIndexableUrl(page.url)) return;
  if (await isExcludedUrl(page.url)) return;

  const db = await openDb();
  const existing = await idbGet(db, page.url);
  const now = Date.now();
  const shouldPreserveFullContent = existing?.contentType === "full" && page.contentType === "title-only";
  const text = shouldPreserveFullContent ? existing.text || "" : page.text || "";
  const contentType = shouldPreserveFullContent ? "full" : page.contentType || "full";
  const record = {
    url: page.url,
    title: page.title || page.url,
    domain: getDomain(page.url),
    text,
    snippetSource: text || page.title || page.url,
    embedding: shouldPreserveFullContent ? existing?.embedding || null : await embedTextForRecord({
      title: page.title || page.url,
      domain: getDomain(page.url),
      text,
      snippetSource: text || page.title || page.url,
      url: page.url
    }),
    lastVisited: page.lastVisited || now,
    firstIndexed: existing?.firstIndexed || now,
    contentType
  };

  await idbPut(db, { ...existing, ...record });
}

async function getOptionsState() {
  const [stats, excludedDomains, onboardingComplete, embedding, shortcut] = await Promise.all([
    getIndexStats(),
    getExcludedDomains(),
    getOnboardingComplete(),
    getEmbeddingState(),
    getShortcutInfo()
  ]);
  return { stats, excludedDomains, backfill: { ...backfillState }, onboardingComplete, embedding, shortcut };
}

async function getIndexStats() {
  const db = await openDb();
  const records = await idbGetAll(db);
  const bytes = records.reduce((total, record) => total + estimateRecordBytes(record), 0);
  const fullCount = records.filter((record) => record.contentType === "full").length;
  const titleOnlyCount = records.filter((record) => record.contentType === "title-only").length;

  return {
    pageCount: records.length,
    fullCount,
    titleOnlyCount,
    estimatedBytes: bytes,
    estimatedMb: bytes / 1024 / 1024
  };
}

async function clearIndex() {
  const db = await openDb();
  await idbClear(db);
}

async function startBackfill(rawDays) {
  const { days, startTime, endTime } = getBackfillWindow(rawDays);
  const now = Date.now();
  const historyItems = await chrome.history.search({
    text: "",
    startTime,
    endTime,
    maxResults: 0
  });

  backfillQueue = prepareBackfillQueue(historyItems, isIndexableUrl);

  backfillState = {
    active: true,
    total: backfillQueue.length,
    processed: 0,
    indexed: 0,
    skipped: 0,
    startedAt: now,
    finishedAt: null,
    error: null,
    days
  };

  if (backfillTimer) {
    clearTimeout(backfillTimer);
    backfillTimer = null;
  }

  processBackfillBatch();
  return getOptionsState();
}

async function processBackfillBatch() {
  if (!backfillState.active) return;

  const batch = takeBatch(backfillQueue, BACKFILL_BATCH_SIZE);
  try {
    for (const item of batch) {
      const excluded = await isExcludedUrl(item.url);
      if (excluded) {
        backfillState.skipped += 1;
      } else {
        await upsertPage({
          url: item.url,
          title: item.title || item.url,
          text: "",
          lastVisited: item.lastVisitTime || Date.now(),
          contentType: "title-only"
        });
        backfillState.indexed += 1;
      }
      backfillState.processed += 1;
    }

    if (!backfillQueue.length) {
      backfillState.active = false;
      backfillState.finishedAt = Date.now();
      return;
    }

    backfillTimer = setTimeout(processBackfillBatch, BACKFILL_BATCH_DELAY_MS);
  } catch (error) {
    backfillState.active = false;
    backfillState.error = error.message;
    backfillState.finishedAt = Date.now();
    console.error("SmartHistorySearch backfill error", error);
  }
}

async function getExcludedDomains() {
  const result = await chrome.storage.local.get(EXCLUDED_DOMAINS_KEY);
  return Array.isArray(result[EXCLUDED_DOMAINS_KEY]) ? result[EXCLUDED_DOMAINS_KEY] : [];
}

async function getOnboardingComplete() {
  const result = await chrome.storage.local.get(ONBOARDING_COMPLETE_KEY);
  return Boolean(result[ONBOARDING_COMPLETE_KEY]);
}

async function addExcludedDomain(rawDomain) {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return getOptionsState();

  const domains = await getExcludedDomains();
  const nextDomains = [...new Set([...domains, domain])].sort();
  await chrome.storage.local.set({ [EXCLUDED_DOMAINS_KEY]: nextDomains });
  await deletePagesForExcludedDomain(domain);

  return getOptionsState();
}

async function removeExcludedDomain(rawDomain) {
  const domain = normalizeDomain(rawDomain);
  const domains = await getExcludedDomains();
  const nextDomains = domains.filter((item) => item !== domain);
  await chrome.storage.local.set({ [EXCLUDED_DOMAINS_KEY]: nextDomains });

  return getOptionsState();
}

async function isExcludedUrl(url) {
  const domain = getDomain(url);
  const excludedDomains = await getExcludedDomains();
  return excludedDomains.some((excludedDomain) => domainMatches(domain, excludedDomain));
}

async function deletePagesForExcludedDomain(excludedDomain) {
  const db = await openDb();
  const records = await idbGetAll(db);
  const urlsToDelete = records
    .filter((record) => domainMatches(record.domain || getDomain(record.url), excludedDomain))
    .map((record) => record.url);

  if (urlsToDelete.length) {
    await idbDeleteMany(db, urlsToDelete);
  }
}

async function keywordSearch(rawQuery) {
  const db = await openDb();
  const records = await idbGetAll(db);
  return keywordSearchRecords(records, rawQuery, { maxResults: MAX_RESULTS });
}

async function semanticSearch(rawQuery) {
  const query = rawQuery.trim();
  if (!query) return [];

  const db = await openDb();
  const records = await idbGetAll(db);
  await backfillMissingEmbeddings(db, records);

  const refreshedRecords = records.some((record) => !record.embedding?.length) ? await idbGetAll(db) : records;
  const queryEmbedding = await embedText(query);
  return hybridSearchRecords(refreshedRecords, query, queryEmbedding, { maxResults: MAX_RESULTS });
}

async function backfillMissingEmbeddings(db, records) {
  const missing = records.filter((record) => !record.embedding?.length).slice(0, 50);
  for (const record of missing) {
    const embedding = await embedTextForRecord(record);
    if (embedding?.length) {
      await idbPut(db, { ...record, embedding });
    }
  }
}

async function embedTextForRecord(record) {
  try {
    return await embedText(textForEmbedding(record));
  } catch (error) {
    console.warn("SmartHistorySearch embedding failed; storing keyword-only record", error);
    return null;
  }
}

async function embedText(text) {
  try {
    return await embedTextWithWorker(text);
  } catch (error) {
    embeddingRuntime = {
      engine: "lightweight local",
      ready: true,
      worker: "fallback",
      error: error.message
    };
    return buildTextEmbedding(text);
  }
}

async function embedTextWithWorker(text) {
  const worker = getEmbeddingWorker();
  if (!worker) return buildTextEmbedding(text);

  const response = await sendEmbeddingWorkerMessage({ type: "EMBED_TEXT", text });
  if (!response?.ok || !response.embedding?.length) {
    throw new Error(response?.error || "Embedding worker failed");
  }

  embeddingRuntime = {
    engine: response.engine || "lightweight local",
    ready: true,
    worker: "active",
    error: null
  };
  return response.embedding;
}

async function getEmbeddingState() {
  const worker = getEmbeddingWorker();
  if (!worker) return { ...embeddingRuntime };

  try {
    const response = await sendEmbeddingWorkerMessage({ type: "PING" });
    embeddingRuntime = {
      engine: response.engine || "lightweight local",
      ready: Boolean(response.ready),
      worker: "active",
      error: null
    };
  } catch (error) {
    embeddingRuntime = {
      engine: "lightweight local",
      ready: true,
      worker: "fallback",
      error: error.message
    };
  }

  return { ...embeddingRuntime };
}

function getEmbeddingWorker() {
  if (embeddingWorker) return embeddingWorker;
  if (typeof Worker === "undefined") return null;

  try {
    embeddingWorker = new Worker(chrome.runtime.getURL("src/embeddingWorker.js"), { type: "module" });
    embeddingWorker.addEventListener("message", (event) => {
      const response = event.data || {};
      const pending = embeddingRequests.get(response.id);
      if (!pending) return;

      windowClearTimeout(pending.timeout);
      embeddingRequests.delete(response.id);
      pending.resolve(response);
    });
    embeddingWorker.addEventListener("error", (event) => {
      rejectAllEmbeddingRequests(new Error(event.message || "Embedding worker error"));
      embeddingWorker?.terminate?.();
      embeddingWorker = null;
    });
    return embeddingWorker;
  } catch (error) {
    embeddingRuntime = {
      engine: "lightweight local",
      ready: true,
      worker: "fallback",
      error: error.message
    };
    return null;
  }
}

function sendEmbeddingWorkerMessage(message) {
  const worker = getEmbeddingWorker();
  if (!worker) {
    return Promise.reject(new Error("Embedding worker unavailable"));
  }

  const id = embeddingRequestId += 1;
  const timeout = setTimeout(() => {
    const pending = embeddingRequests.get(id);
    if (!pending) return;

    embeddingRequests.delete(id);
    pending.reject(new Error("Embedding worker timed out"));
  }, EMBEDDING_REQUEST_TIMEOUT_MS);

  return new Promise((resolve, reject) => {
    embeddingRequests.set(id, { resolve, reject, timeout });
    try {
      worker.postMessage({ ...message, id });
    } catch (error) {
      clearTimeout(timeout);
      embeddingRequests.delete(id);
      reject(error);
    }
  });
}

function rejectAllEmbeddingRequests(error) {
  for (const [id, pending] of embeddingRequests) {
    windowClearTimeout(pending.timeout);
    pending.reject(error);
    embeddingRequests.delete(id);
  }
}

function windowClearTimeout(timer) {
  clearTimeout(timer);
}

function getShortcutInfo() {
  if (!chrome.commands?.getAll) {
    return Promise.resolve({ command: "toggle-search", shortcut: "Ctrl+Shift+H" });
  }

  return new Promise((resolve) => {
    chrome.commands.getAll((commands) => {
      if (chrome.runtime.lastError || !Array.isArray(commands)) {
        resolve({ command: "toggle-search", shortcut: "Ctrl+Shift+H" });
        return;
      }

      const command = commands.find((item) => item.name === "toggle-search");
      resolve({
        command: "toggle-search",
        shortcut: command?.shortcut || "not set"
      });
    });
  });
}

function idbGet(db, url) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).get(url);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbPut(db, record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbGetAll(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function idbClear(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbDeleteMany(db, urls) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    urls.forEach((url) => store.delete(url));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function normalizePage(page, sender) {
  const tab = sender?.tab;
  const url = page?.url || tab?.url || "";

  return {
    url,
    title: page?.title || tab?.title || "",
    text: page?.text || "",
    lastVisited: Date.now(),
    contentType: page?.contentType || "full"
  };
}

function buildSnippet(source, query) {
  return makeSnippet(source, query);
}

function getDomain(url) {
  return domainFromUrl(url);
}

function isIndexableUrl(url) {
  return canIndexUrl(url);
}

function normalizeDomain(value) {
  return cleanDomain(value);
}

function domainMatches(domain, excludedDomain) {
  return matchesDomain(domain, excludedDomain);
}

function estimateRecordBytes(record) {
  return new Blob([JSON.stringify(record)]).size;
}

function normalizeBackfillDays(value) {
  return normalizeBackfillDaysValue(value);
}
