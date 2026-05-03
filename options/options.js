const pageCount = document.querySelector("#page-count");
const fullCount = document.querySelector("#full-count");
const titleOnlyCount = document.querySelector("#title-only-count");
const storageSize = document.querySelector("#storage-size");
const status = document.querySelector("#status");
const domainForm = document.querySelector("#domain-form");
const domainInput = document.querySelector("#domain-input");
const domainList = document.querySelector("#domain-list");
const clearIndexButton = document.querySelector("#clear-index");
const refreshButton = document.querySelector("#refresh");
const backfillForm = document.querySelector("#backfill-form");
const backfillDepth = document.querySelector("#backfill-depth");
const backfillProgress = document.querySelector("#backfill-progress");
const backfillSummary = document.querySelector("#backfill-summary");
const embeddingEngine = document.querySelector("#embedding-engine");
const embeddingWorker = document.querySelector("#embedding-worker");
const embeddingSummary = document.querySelector("#embedding-summary");
const shortcutValue = document.querySelector("#shortcut-value");
const shortcutHelp = document.querySelector("#shortcut-help");

let pollTimer;

domainForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const domain = domainInput.value.trim();
  if (!domain) return;

  setStatus("Adding domain...");
  const response = await sendMessage({ type: "ADD_EXCLUDED_DOMAIN", domain });
  domainInput.value = "";
  renderState(response.state);
  setStatus("Domain excluded.");
});

domainList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-remove-domain]");
  if (!button) return;

  setStatus("Removing domain...");
  const response = await sendMessage({
    type: "REMOVE_EXCLUDED_DOMAIN",
    domain: button.dataset.removeDomain
  });
  renderState(response.state);
  setStatus("Domain removed.");
});

clearIndexButton.addEventListener("click", async () => {
  const confirmed = confirm("Clear all indexed pages? This cannot be undone.");
  if (!confirmed) return;

  setStatus("Clearing index...");
  const response = await sendMessage({ type: "CLEAR_INDEX" });
  renderState(response.state);
  setStatus("Index cleared.");
});

refreshButton.addEventListener("click", loadState);
shortcutHelp.addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});

backfillForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  setStatus("Starting backfill...");
  const response = await sendMessage({
    type: "START_BACKFILL",
    days: Number(backfillDepth.value)
  });
  renderState(response.state);
  setStatus("Backfill started.");
  scheduleProgressPoll();
});

loadState().catch((error) => setStatus(error.message));

async function loadState() {
  setStatus("Loading...");
  const response = await sendMessage({ type: "GET_OPTIONS_STATE" });
  renderState(response.state);
  setStatus("");
}

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || "Request failed");
  }
  return response;
}

function renderState(state) {
  const stats = state?.stats || {};
  const excludedDomains = state?.excludedDomains || [];
  const backfill = state?.backfill || {};
  const embedding = state?.embedding || {};
  const shortcut = state?.shortcut || {};

  pageCount.textContent = formatNumber(stats.pageCount || 0);
  fullCount.textContent = formatNumber(stats.fullCount || 0);
  titleOnlyCount.textContent = formatNumber(stats.titleOnlyCount || 0);
  storageSize.textContent = `${(stats.estimatedMb || 0).toFixed(2)} MB`;
  renderEmbedding(embedding);
  shortcutValue.textContent = shortcut.shortcut || "not set";
  renderBackfill(backfill);
  if (backfill.active) scheduleProgressPoll();

  domainList.innerHTML = "";
  if (!excludedDomains.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No domains excluded.";
    domainList.append(empty);
    return;
  }

  excludedDomains.forEach((domain) => {
    const item = document.createElement("li");
    item.className = "domain-item";
    item.innerHTML = `
      <span class="domain-name"></span>
      <button class="remove-button" type="button" data-remove-domain="">Remove</button>
    `;
    item.querySelector(".domain-name").textContent = domain;
    item.querySelector("button").dataset.removeDomain = domain;
    domainList.append(item);
  });
}

function setStatus(message) {
  status.textContent = message;
}

function formatNumber(value) {
  return new Intl.NumberFormat().format(value);
}

function renderBackfill(backfill) {
  const total = backfill.total || 0;
  const processed = backfill.processed || 0;
  const percent = total ? Math.round((processed / total) * 100) : 0;
  backfillProgress.style.width = `${percent}%`;

  if (backfill.error) {
    backfillSummary.textContent = `Backfill failed: ${backfill.error}`;
    return;
  }

  if (backfill.active) {
    backfillSummary.textContent = `Backfilling ${formatNumber(processed)} of ${formatNumber(total)} pages. Indexed ${formatNumber(backfill.indexed || 0)}, skipped ${formatNumber(backfill.skipped || 0)}.`;
    return;
  }

  if (backfill.finishedAt) {
    backfillSummary.textContent = `Backfill complete. Indexed ${formatNumber(backfill.indexed || 0)} pages, skipped ${formatNumber(backfill.skipped || 0)}.`;
    return;
  }

  backfillSummary.textContent = "No backfill running.";
}

function renderEmbedding(embedding) {
  embeddingEngine.textContent = embedding.engine || "lightweight local";
  embeddingWorker.textContent = embedding.worker || "fallback";

  if (embedding.error) {
    embeddingSummary.textContent = `Worker fallback active: ${embedding.error}`;
    return;
  }

  embeddingSummary.textContent = embedding.ready
    ? "Semantic search is ready. Keyword results still appear first while semantic ranking runs after a short pause."
    : "Semantic search is loading. Keyword search remains available.";
}

function scheduleProgressPoll() {
  window.clearTimeout(pollTimer);
  pollTimer = window.setTimeout(async () => {
    await loadState();
  }, 1200);
}
