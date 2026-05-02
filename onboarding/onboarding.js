const form = document.querySelector("#onboarding-form");
const depth = document.querySelector("#depth");
const progress = document.querySelector("#progress");
const summary = document.querySelector("#summary");
const finish = document.querySelector("#finish");

let pollTimer;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  form.querySelector("button").disabled = true;
  summary.textContent = "Starting backfill...";

  await sendMessage({
    type: "START_BACKFILL",
    days: Number(depth.value)
  });
  await sendMessage({ type: "COMPLETE_ONBOARDING" });
  schedulePoll();
});

finish.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

loadState().catch((error) => {
  summary.textContent = error.message;
});

async function loadState() {
  const response = await sendMessage({ type: "GET_BACKFILL_STATE" });
  render(response.state?.backfill || {});
}

function render(backfill) {
  const total = backfill.total || 0;
  const processed = backfill.processed || 0;
  const percent = total ? Math.round((processed / total) * 100) : 0;
  progress.style.width = `${percent}%`;

  if (backfill.error) {
    summary.textContent = `Backfill failed: ${backfill.error}`;
    form.querySelector("button").disabled = false;
    return;
  }

  if (backfill.active) {
    summary.textContent = `Indexed ${formatNumber(backfill.indexed || 0)} of ${formatNumber(total)} history items.`;
    schedulePoll();
    return;
  }

  if (backfill.finishedAt) {
    summary.textContent = `Backfill complete. Indexed ${formatNumber(backfill.indexed || 0)} pages, skipped ${formatNumber(backfill.skipped || 0)}.`;
    finish.hidden = false;
    return;
  }

  summary.textContent = "Choose a depth and start indexing.";
}

function schedulePoll() {
  window.clearTimeout(pollTimer);
  pollTimer = window.setTimeout(loadState, 1200);
}

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || "Request failed");
  }
  return response;
}

function formatNumber(value) {
  return new Intl.NumberFormat().format(value);
}
