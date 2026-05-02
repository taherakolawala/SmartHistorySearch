export const BACKFILL_DEPTHS = [1, 3, 7, 14, 30];

export function normalizeBackfillDays(value) {
  const number = Number(value);
  return BACKFILL_DEPTHS.includes(number) ? number : 7;
}

export function getBackfillWindow(days, now = Date.now()) {
  const normalizedDays = normalizeBackfillDays(days);
  return {
    days: normalizedDays,
    startTime: now - normalizedDays * 86400000,
    endTime: now
  };
}

export function prepareBackfillQueue(historyItems, isIndexableUrl) {
  return historyItems
    .filter((item) => isIndexableUrl(item.url))
    .sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
}

export function takeBatch(queue, batchSize) {
  return queue.splice(0, batchSize);
}
