const ROOT_ID = "smart-history-search-root";
const MAX_WORDS = 500;
const SEARCH_DEBOUNCE_MS = 80;
const SEMANTIC_DEBOUNCE_MS = 400;

let overlay;
let searchTimer;
let semanticTimer;
let searchSequence = 0;
let currentResults = [];
let selectedIndex = 0;
let searchStatus = "idle";

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "TOGGLE_OVERLAY") {
    toggleOverlay();
  }
});

scheduleIndexCurrentPage();
installSpaNavigationHooks();

function toggleOverlay() {
  if (overlay?.open) {
    closeOverlay();
    return;
  }

  openOverlay();
}

function openOverlay() {
  ensureOverlay();
  overlay.host.style.display = "block";
  overlay.open = true;
  overlay.input.value = "";
  currentResults = [];
  selectedIndex = 0;
  searchStatus = "idle";
  renderResults();
  overlay.input.focus();
}

function closeOverlay() {
  if (!overlay) return;
  overlay.host.style.display = "none";
  overlay.open = false;
}

function ensureOverlay() {
  if (overlay) return overlay;

  const host = document.createElement("div");
  host.id = ROOT_ID;
  host.style.display = "none";
  document.documentElement.append(host);

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = getStyles();

  const shell = document.createElement("div");
  shell.className = "shs-backdrop";
  shell.innerHTML = `
    <section class="shs-panel" role="dialog" aria-modal="true" aria-label="Smart history search">
      <div class="shs-search-row">
        <span class="shs-search-icon" aria-hidden="true"></span>
        <input class="shs-input" type="search" autocomplete="off" spellcheck="false" placeholder="Search history" />
      </div>
      <div class="shs-results" role="listbox"></div>
      <div class="shs-status" aria-live="polite"></div>
    </section>
  `;

  shadow.append(style, shell);

  overlay = {
    host,
    shadow,
    shell,
    input: shadow.querySelector(".shs-input"),
    results: shadow.querySelector(".shs-results"),
    status: shadow.querySelector(".shs-status"),
    open: false
  };

  overlay.input.addEventListener("input", () => {
    clearTimeout(searchTimer);
    clearTimeout(semanticTimer);
    const query = overlay.input.value;
    searchTimer = setTimeout(() => runKeywordSearch(query), SEARCH_DEBOUNCE_MS);
    semanticTimer = setTimeout(() => runSemanticSearch(query), SEMANTIC_DEBOUNCE_MS);
  });

  overlay.input.addEventListener("keydown", handleKeydown);
  shell.addEventListener("mousedown", (event) => {
    if (event.target === shell) closeOverlay();
  });

  return overlay;
}

function handleKeydown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    closeOverlay();
    return;
  }

  if (event.key === "ArrowDown") {
    event.preventDefault();
    selectedIndex = Math.min(currentResults.length - 1, selectedIndex + 1);
    renderResults();
    return;
  }

  if (event.key === "ArrowUp") {
    event.preventDefault();
    selectedIndex = Math.max(0, selectedIndex - 1);
    renderResults();
    return;
  }

  if (event.key === "Enter" && currentResults[selectedIndex]) {
    event.preventDefault();
    const result = currentResults[selectedIndex];
    chrome.runtime.sendMessage({ type: "OPEN_RESULT", url: result.url });
    closeOverlay();
  }
}

async function runKeywordSearch(query) {
  const sequence = searchSequence += 1;
  searchStatus = query.trim() ? "keyword" : "idle";
  renderStatus();
  const response = await chrome.runtime.sendMessage({ type: "SEARCH_KEYWORD", query });
  if (sequence !== searchSequence || query !== overlay?.input?.value) return;

  currentResults = response?.results || [];
  selectedIndex = 0;
  renderResults(query);
}

async function runSemanticSearch(query) {
  const sequence = searchSequence;
  if (!query.trim()) return;

  searchStatus = "semantic-loading";
  renderStatus();

  try {
    const response = await chrome.runtime.sendMessage({ type: "SEARCH_SEMANTIC", query });
    if (sequence !== searchSequence || query !== overlay?.input?.value) return;

    const nextResults = response?.results || [];
    if (nextResults.length) {
      currentResults = nextResults;
      selectedIndex = Math.min(selectedIndex, Math.max(0, currentResults.length - 1));
    }
    searchStatus = nextResults.some((result) => result.rankingMode === "semantic") ? "semantic" : "keyword";
    renderResults(query);
  } catch (error) {
    console.warn("SmartHistorySearch semantic search failed", error);
    if (sequence !== searchSequence || query !== overlay?.input?.value) return;
    searchStatus = "semantic-error";
    renderStatus();
  }
}

function renderResults(query = overlay?.input?.value || "") {
  if (!overlay) return;

  if (!overlay.input.value.trim()) {
    overlay.results.innerHTML = `<div class="shs-empty">Start typing to search indexed pages.</div>`;
    renderStatus();
    return;
  }

  if (!currentResults.length) {
    overlay.results.innerHTML = `<div class="shs-empty">No indexed pages match.</div>`;
    renderStatus();
    return;
  }

  overlay.results.innerHTML = "";
  currentResults.forEach((result, index) => {
    const item = document.createElement("button");
    item.className = `shs-result${index === selectedIndex ? " is-selected" : ""}`;
    item.type = "button";
    item.role = "option";
    item.ariaSelected = String(index === selectedIndex);
    item.addEventListener("mouseenter", () => {
      selectedIndex = index;
      renderResults(query);
    });
    item.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "OPEN_RESULT", url: result.url });
      closeOverlay();
    });

    const faviconUrl = `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(result.url)}&sz=32`;
    item.innerHTML = `
      <img class="shs-favicon" src="${escapeAttribute(faviconUrl)}" alt="" />
      <span class="shs-result-main">
        <span class="shs-title">${highlight(result.title, query)}</span>
        <span class="shs-meta">${escapeHtml(result.domain)} &middot; ${formatDate(result.lastVisited)} &middot; ${formatRankingMode(result.rankingMode)}</span>
        <span class="shs-snippet">${highlight(result.snippet, query)}</span>
      </span>
    `;

    overlay.results.append(item);
  });
  renderStatus();
}

function renderStatus() {
  if (!overlay) return;

  const messages = {
    idle: "",
    keyword: "keyword results shown",
    "semantic-loading": "checking semantic matches...",
    semantic: "semantic results shown",
    "semantic-error": "keyword results shown, semantic search failed"
  };

  overlay.status.textContent = messages[searchStatus] || "";
}

function scheduleIndexCurrentPage() {
  window.setTimeout(() => {
    const page = {
      url: location.href,
      title: document.title,
      text: extractVisibleText(document),
      contentType: "full"
    };

    chrome.runtime.sendMessage({ type: "INDEX_PAGE", page }).catch(() => {});
  }, 600);
}

function extractVisibleText(doc) {
  const clone = doc.body?.cloneNode(true);
  if (!clone) return "";

  clone
    .querySelectorAll("script, style, noscript, svg, canvas, nav, footer, header, aside, form, iframe")
    .forEach((node) => node.remove());

  const walker = doc.createTreeWalker(clone, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const value = node.nodeValue.replace(/\s+/g, " ").trim();
      if (value.length < 2) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const words = [];
  while (walker.nextNode() && words.length < MAX_WORDS) {
    const chunk = walker.currentNode.nodeValue.trim().split(/\s+/);
    words.push(...chunk);
  }

  return words.slice(0, MAX_WORDS).join(" ");
}

function installSpaNavigationHooks() {
  const notify = () => window.setTimeout(scheduleIndexCurrentPage, 250);
  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  history.pushState = function pushState(...args) {
    const result = originalPushState.apply(this, args);
    notify();
    return result;
  };

  history.replaceState = function replaceState(...args) {
    const result = originalReplaceState.apply(this, args);
    notify();
    return result;
  };

  window.addEventListener("popstate", notify);
}

function highlight(value, query) {
  const text = String(value || "");
  const needle = query.trim();
  if (!needle) return escapeHtml(text);

  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index === -1) return escapeHtml(text);

  return [
    escapeHtml(text.slice(0, index)),
    "<mark>",
    escapeHtml(text.slice(index, index + needle.length)),
    "</mark>",
    escapeHtml(text.slice(index + needle.length))
  ].join("");
}

function formatDate(value) {
  if (!value) return "unknown";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: new Date(value).getFullYear() === new Date().getFullYear() ? undefined : "numeric"
  }).format(new Date(value));
}

function formatRankingMode(mode) {
  if (mode === "hybrid") return "hybrid";
  return mode === "semantic" ? "semantic" : "keyword";
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll("`", "&#096;");
}

function getStyles() {
  return `
    :host {
      color-scheme: light dark;
      all: initial;
      position: fixed;
      z-index: 2147483647;
      inset: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .shs-backdrop {
      position: fixed;
      inset: 0;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding-top: 25vh;
      background: rgba(0, 0, 0, 0.16);
      animation: shs-fade 140ms ease-out;
    }

    .shs-panel {
      width: min(680px, calc(100vw - 28px));
      overflow: hidden;
      border: 1px solid rgba(120, 120, 130, 0.28);
      border-radius: 8px;
      background: color-mix(in srgb, Canvas 86%, transparent);
      box-shadow: 0 24px 70px rgba(0, 0, 0, 0.32);
      backdrop-filter: blur(22px) saturate(160%);
      animation: shs-scale 140ms ease-out;
    }

    .shs-search-row {
      display: grid;
      grid-template-columns: 22px 1fr;
      align-items: center;
      gap: 12px;
      min-height: 62px;
      padding: 0 18px;
      border-bottom: 1px solid color-mix(in srgb, CanvasText 14%, transparent);
    }

    .shs-search-icon {
      width: 17px;
      height: 17px;
      border: 2px solid color-mix(in srgb, CanvasText 55%, transparent);
      border-radius: 50%;
      position: relative;
    }

    .shs-search-icon::after {
      content: "";
      position: absolute;
      width: 8px;
      height: 2px;
      right: -7px;
      bottom: -4px;
      background: color-mix(in srgb, CanvasText 55%, transparent);
      transform: rotate(45deg);
      border-radius: 2px;
    }

    .shs-input {
      all: unset;
      width: 100%;
      min-width: 0;
      color: CanvasText;
      font: 500 22px/1.25 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: 0;
    }

    .shs-input::placeholder {
      color: color-mix(in srgb, CanvasText 42%, transparent);
    }

    .shs-results {
      max-height: 520px;
      padding: 6px;
    }

    .shs-status {
      min-height: 28px;
      padding: 0 18px 10px;
      color: color-mix(in srgb, CanvasText 58%, transparent);
      font: 500 12px/1.4 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: 0;
    }

    .shs-result {
      all: unset;
      width: 100%;
      min-height: 72px;
      display: grid;
      grid-template-columns: 34px minmax(0, 1fr);
      gap: 12px;
      align-items: center;
      padding: 10px 12px;
      border-radius: 6px;
      color: CanvasText;
      cursor: default;
    }

    .shs-result.is-selected {
      background: color-mix(in srgb, Highlight 78%, transparent);
      color: HighlightText;
    }

    .shs-favicon {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      background: color-mix(in srgb, CanvasText 8%, transparent);
    }

    .shs-result-main {
      min-width: 0;
      display: grid;
      gap: 3px;
    }

    .shs-title,
    .shs-meta,
    .shs-snippet {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      letter-spacing: 0;
    }

    .shs-title {
      font: 600 15px/1.25 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    .shs-meta {
      color: color-mix(in srgb, currentColor 68%, transparent);
      font: 500 12px/1.25 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    .shs-snippet {
      color: color-mix(in srgb, currentColor 74%, transparent);
      font: 400 13px/1.3 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    mark {
      border-radius: 3px;
      padding: 0 1px;
      background: color-mix(in srgb, yellow 55%, transparent);
      color: inherit;
    }

    .shs-empty {
      padding: 22px 18px 24px;
      color: color-mix(in srgb, CanvasText 56%, transparent);
      font: 500 14px/1.4 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: 0;
    }

    @media (prefers-color-scheme: dark) {
      .shs-backdrop {
        background: rgba(0, 0, 0, 0.34);
      }
    }

    @keyframes shs-fade {
      from { opacity: 0; }
      to { opacity: 1; }
    }

    @keyframes shs-scale {
      from { transform: scale(0.985); opacity: 0.7; }
      to { transform: scale(1); opacity: 1; }
    }
  `;
}
