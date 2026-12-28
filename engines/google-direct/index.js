// Google web and video search for mbridge.
// Google hides each result behind a google.com/goto link and makes anyone who opens many at
// once wait. So this engine never opens them: it hands over the link, and Google sends you
// on when you click a result.
import * as cheerio from "cheerio";

export const type = ["web", "videos"];
export const description =
  "Google web and video search through mbridge. Fast, because result links are only opened when you click them.";

const ORIGIN = "https://www.google.com";
const READY = "a h3, #botstuff, #captcha-form";
const AGES = { hour: "h", day: "d", week: "w", month: "m", year: "y" };
const MAX_CITE = 80;

const customRange = ({ dateFrom, dateTo } = {}) => {
  const part = (name, value) => {
    const d = new Date(value || NaN);
    return Number.isNaN(d.getTime()) ? [] : [`${name}:${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`];
  };
  const parts = [...part("cd_min", dateFrom), ...part("cd_max", dateTo)];
  return parts.length ? ["cdr:1", ...parts].join(",") : "";
};

const searchUrl = (query, page, timeFilter, safeSearch, context) => {
  const params = new URLSearchParams({ q: query, hl: context?.lang || "en" });
  if (context?.searchType === "videos") params.set("tbm", "vid");
  else params.set("udm", "14"); // plain web results, no AI answers
  if (page > 1) params.set("start", String((page - 1) * 10));
  const tbs = timeFilter === "custom" ? customRange(context) : AGES[timeFilter] ? `qdr:${AGES[timeFilter]}` : "";
  if (tbs) params.set("tbs", tbs);
  if (safeSearch) params.set("safe", "active");
  if (/^[A-Za-z]{2}$/.test(context?.region ?? "")) params.set("gl", context.region.toLowerCase());
  return `${ORIGIN}/search?${params}`;
};

// Returns the address to open for a result, or "" for links that aren't results.
const targetOf = (href) => {
  let url;
  try {
    url = new URL(href, ORIGIN);
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol)) return "";
  if (url.origin !== ORIGIN) return /(^|\.)google\.com$/.test(url.hostname) ? "" : url.href;
  if (url.pathname === "/goto") {
    const token = url.searchParams.get("url");
    return token ? `${ORIGIN}/goto?url=${encodeURIComponent(token)}` : "";
  }
  if (url.pathname === "/url") {
    const real = url.searchParams.get("q") || url.searchParams.get("url") || "";
    return /^https?:/.test(real) ? real : "";
  }
  return "";
};

const parse = (html, source) => {
  const $ = cheerio.load(html);
  const results = new Map();
  $("a:has(h3)").each((_, el) => {
    const link = $(el);
    const url = targetOf(link.attr("href") || "");
    const title = link.find("h3").first().text().trim();
    if (!url || !title || results.has(url)) return;
    const block = link.closest("[data-hveid]");
    const text = (block.find("[data-sncf]").first().text() || block.find(".VwiC3b").first().text()).trim();
    // The link says google.com, so show which site it really is.
    const site = url.startsWith(`${ORIGIN}/goto`)
      ? link.add(block).find("cite").first().text().replace(/^https?:\/\//, "").trim().slice(0, MAX_CITE)
      : "";
    results.set(url, { title, url, snippet: [site, text].filter(Boolean).join(" — "), source });
  });
  return [...results.values()];
};

export default class GoogleDirect {
  name = "Google (mbridge)";
  bangShortcut = "gm";
  safeSearch = false;
  settingsSchema = [
    {
      key: "outgoingTransport",
      label: "Outgoing HTTP client transport",
      type: "select",
      options: ["fetch"],
      default: "flesheatingbug-mbridge-mbridge-transport",
      advanced: true,
      description: "Leave this on mbridge.",
    },
    { key: "safeSearch", label: "Safe search", type: "toggle", default: "false" },
  ];

  configure(settings) {
    this.safeSearch = settings.safeSearch === true || settings.safeSearch === "true";
  }

  async executeSearch(query, page = 1, timeFilter, context) {
    const response = await (context?.fetch ?? fetch)(searchUrl(query, page, timeFilter, this.safeSearch, context), {
      headers: { Accept: "text/html" },
      match: { domMatch: READY, failUrlMatch: "/sorry/" },
    });
    context?.sentinel?.(response, this.name);
    return parse(await response.text(), this.name);
  }
}
