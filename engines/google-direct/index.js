// Google web, video and image search for mbridge.
// Google hides each result behind a google.com/goto link and makes anyone who opens many at
// once wait. So this engine never opens them: it hands over the link, and Google sends you
// on when you click a result.
import * as cheerio from "cheerio";

export const type = ["web", "videos", "images"];
export const description =
  "Google web, video and image search through mbridge. Fast, because result links are only opened when you click them.";

const ORIGIN = "https://www.google.com";
const READY = {
  web: "#search h3, #rso h3",
  videos: "a h3, #botstuff, #captcha-form",
  images: "[data-lpage][data-docid], #botstuff, #captcha-form",
};
const PER_PAGE = { web: 10, videos: 10, images: 20 };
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

const searchUrl = (query, page, timeFilter, safeSearch, context, kind) => {
  const lang = context?.lang || "en";
  const params = new URLSearchParams({
    q: query, hl: lang, lr: `lang_${lang}`, ie: "utf8", oe: "utf8", start: String((page - 1) * PER_PAGE[kind]),
  });
  if (kind === "images") params.set("tbm", "isch");
  else params.set("filter", "0");
  if (kind === "videos") params.set("tbm", "vid");
  if (kind === "web") params.set("udm", "14"); // plain web results, no AI answers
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

// Google shows some sites by name with a follower count, not an address.
const NAMED = {
  Instagram: "www.instagram.com", Facebook: "www.facebook.com", TikTok: "www.tiktok.com", YouTube: "www.youtube.com",
  X: "x.com", Reddit: "www.reddit.com", LinkedIn: "www.linkedin.com", Pinterest: "www.pinterest.com", Threads: "www.threads.com",
};
const siteOf = ($, link, block) => {
  const cites = link.add(block).find("cite").toArray().map((el) => $(el).text().replace(/^https?:\/\//, "").trim());
  const address = cites.find((text) => /^([a-z0-9-]+\.)+[a-z][a-z0-9-]+(\s*›|\/|$)/i.test(text));
  if (address) return address.replace(/\s*›\s*/g, " › ").slice(0, MAX_CITE);
  const spans = link.find("span, div").toArray().map((el) => $(el).text().trim());
  const name = Object.keys(NAMED).find((n) => spans.some((text) => text === n || text.startsWith(`${n} ·`)));
  return name ? NAMED[name] : "";
};

const parseLinks = ($, source) => {
  const results = new Map();
  $("a:has(h3)").each((_, el) => {
    const link = $(el);
    const url = targetOf(link.attr("href") || "");
    const title = link.find("h3").first().text().trim();
    if (!url || !title || results.has(url)) return;
    const block = link.closest("[data-hveid]");
    const text = (block.find("[data-sncf]").first().text() || block.find(".VwiC3b").first().text()).trim();
    // The link says google.com, so show which site it really is.
    const site = url.startsWith(`${ORIGIN}/goto`) ? siteOf($, link, block) : "";
    results.set(url, { title, url, snippet: [site, text].filter(Boolean).join(" — "), source });
  });
  return [...results.values()];
};

const unescapeJs = (text) =>
  text.replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_, u, x) => String.fromCharCode(parseInt(u ?? x, 16))).replace(/\\\//g, "/");

const parseImages = ($, html, source) => {
  // The page's scripts list every image as "id",["thumbnail",h,w],["full size",h,w].
  // Google sometimes hides the full-size address, so the thumbnail has to do then.
  const files = new Map();
  const entry = /"([\w-]+)",\["(https?:[^"]+)",\d+,\d+\](?:,\["([^"]+)",\d+,\d+\])?/g;
  for (const [, id, thumb, full] of html.matchAll(entry)) {
    const thumbnail = unescapeJs(thumb);
    const imageUrl = full?.startsWith("http") ? unescapeJs(full) : thumbnail;
    if (!files.has(id) || imageUrl !== thumbnail) files.set(id, { thumbnail, imageUrl });
  }
  const results = [];
  $("[data-lpage][data-docid]").each((_, el) => {
    const tile = $(el);
    const url = targetOf(tile.attr("data-lpage"));
    const image = tile.find("img[alt]").first();
    const title = image.attr("alt")?.trim() || tile.find("h3").first().text().trim();
    const shown = [image.attr("src"), image.attr("data-src")].find((src) => /^https?:/.test(src ?? ""));
    const file = files.get(tile.attr("data-docid")) ?? (shown && { thumbnail: shown, imageUrl: shown });
    if (url && title && file) results.push({ title, url, snippet: "", source, ...file });
  });
  return results;
};

// Says why a page had no results, instead of showing an empty list.
const explain = ($, html, throughMbridge) => {
  const size = `${Math.round(html.length / 1024)} KB`;
  if (!throughMbridge) {
    return ["interstitial", "this page didn't come through mbridge. Update the mbridge transport, and choose mbridge as this engine's outgoing HTTP client"];
  }
  if ($("#captcha-form").length) return ["captcha", "Google wants a CAPTCHA solved. Open mbridge's web page to do it"];
  if (html.includes("/httpservice/retry/enablejs")) return ["interstitial", "Google sent its JavaScript check page. Try again in a minute"];
  if ($("title").first().text() === "Google" && /var eid ?=/.test(html)) return ["captcha", "Google sent its waiting page. Try again in a minute"];
  const seen = `${$("h3").length} headings, ${$('a[href^="/goto?"]').length} hidden links, ${$("[data-lpage]").length} image tiles, ${$("[data-docid]").length} image ids, ${html.split("encrypted-tbn").length - 1} thumbnails`;
  return ["parse_error", `no results found in Google's page (${size}, ${seen}). Use Save page on mbridge's web page to keep a copy`];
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
    const kind = READY[context?.searchType] ? context.searchType : "web";
    const response = await (context?.fetch ?? fetch)(searchUrl(query, page, timeFilter, this.safeSearch, context, kind), {
      headers: { Accept: "text/html" },
      match: { domMatch: READY[kind], failUrlMatch: "/sorry/" },
    });
    context?.sentinel?.(response, this.name);
    const html = await response.text();
    const $ = cheerio.load(html);
    const results = kind === "images" ? parseImages($, html, this.name) : parseLinks($, this.name);
    // Google fills #topstuff with its own "did not match any documents" note.
    if (results.length || page > 1 || $("#topstuff").text().trim()) return results;
    const [status, message] = explain($, html, response.headers.has("x-mbridge"));
    throw context?.engineError?.(status, message, { engine: this.name }) ?? new Error(message);
  }
}
