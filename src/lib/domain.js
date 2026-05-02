export function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function isIndexableUrl(url) {
  return /^https?:\/\//i.test(url || "");
}

export function normalizeDomain(value) {
  const trimmed = String(value || "").trim().toLowerCase();
  if (!trimmed) return "";

  try {
    return new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`).hostname.replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^www\./, "").replace(/\/.*$/, "");
  }
}

export function domainMatches(domain, excludedDomain) {
  const normalizedDomain = normalizeDomain(domain);
  const normalizedExcluded = normalizeDomain(excludedDomain);
  return normalizedDomain === normalizedExcluded || normalizedDomain.endsWith(`.${normalizedExcluded}`);
}
