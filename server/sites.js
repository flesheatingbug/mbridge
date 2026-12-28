// One tab per site. Pages load one at a time in it, and link lookups run inside it.
const POLL_MS = 100;
const PAGE_GAP_MS = 1_200; // minimum pause between two pages on the same site
const NO_MATCH_GRACE_MS = 4_000;
const PARSE_GRACE_MS = 3_000; // once results show, how long to let the rest of the page arrive
const HOP_TIMEOUT_MS = 6_000;
const MAX_BODY = 8 * 1024 * 1024;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class NeedsYou extends Error {}

const probe = (selector) => ({
  href: location.href,
  ready: document.readyState,
  hit: selector ? Boolean(document.querySelector(selector)) : false,
});
const grab = () => {
  const html = /html/.test(document.contentType);
  return {
    url: location.href,
    type: html ? "text/html; charset=utf-8" : document.contentType,
    body: html ? `<!doctype html>${document.documentElement.outerHTML}` : (document.body?.innerText ?? ""),
  };
};
const fetchHop = async (url) => {
  const res = await fetch(url, { redirect: "manual", credentials: "include", cache: "no-store" });
  if (res.type === "opaqueredirect") return { redirected: true };
  return { status: res.status, type: res.headers.get("content-type") ?? "", body: await res.text() };
};

export class Sites {
  #browser;
  #hosts;
  #sites = new Map(); // site name -> state

  constructor(browser, hosts) {
    this.#browser = browser;
    this.#hosts = new Set(hosts);
  }

  static nameOf(url) {
    return new URL(url).hostname.split(".").slice(-2).join(".");
  }

  #check(input) {
    const url = new URL(input);
    if (url.protocol !== "https:" || !this.#hosts.has(url.hostname)) {
      throw new Error(`${url.hostname} isn't on the MBRIDGE_SITES list`);
    }
    return url.href;
  }

  #site(name) {
    if (!this.#sites.has(name)) {
      this.#sites.set(name, { name, tab: null, queue: Promise.resolve(), hops: new Set(), failPath: "", problem: "", lastLoad: 0 });
    }
    return this.#sites.get(name);
  }

  // The last page loaded, kept in memory only, for the Save page button.
  saved(name) {
    return this.#sites.get(name)?.saved ?? "";
  }

  tab(name) {
    return this.#sites.get(name)?.tab ?? null;
  }

  // Re-checks waiting sites, so solving a CAPTCHA in the viewer clears them by itself.
  async list() {
    const out = [];
    for (const site of this.#sites.values()) {
      if (site.problem) await this.#recheck(site);
      out.push({ name: site.name, problem: site.problem, lastLoad: site.lastLoad });
    }
    return out;
  }

  async #recheck(site) {
    const now = await site.tab.run(probe, "").catch(() => null);
    if (now?.ready === "complete") site.problem = this.#problemAt(now.href, site.failPath);
  }

  #problemAt(href, failPath) {
    const url = new URL(href);
    if (url.hostname.startsWith("consent.")) return "is asking for cookie consent";
    if (failPath && url.pathname.includes(failPath)) return "wants a CAPTCHA solved";
    return "";
  }

  #stop(site) {
    return new NeedsYou(`${site.name} ${site.problem}. Open mbridge's web page to do it`);
  }

  loadPage({ url: input, selector = "", failPath = "", timeoutMs }, signal) {
    const url = this.#check(input);
    const site = this.#site(Sites.nameOf(url));
    const run = site.queue.then(() => this.#load(site, { url, selector, failPath, timeoutMs }, signal));
    site.queue = run.catch(() => {});
    return run;
  }

  async #load(site, { url, selector, failPath, timeoutMs }, signal) {
    if (signal.aborted) throw new Error("cancelled");
    const deadline = Date.now() + timeoutMs;
    if (site.problem) await this.#recheck(site);
    if (site.problem) throw this.#stop(site);
    // Let the previous page's link lookups finish before leaving it.
    await Promise.allSettled([...site.hops]);
    await sleep(Math.max(0, site.lastLoad + PAGE_GAP_MS - Date.now()));

    if (!site.tab) {
      const tab = await this.#browser.openTab();
      tab.on("Network.responseReceived", ({ type, response, frameId }) => {
        if (type === "Document" && frameId === tab.targetId) site.status = response.status;
      });
      site.tab = tab;
    }
    const { tab } = site;
    site.failPath = failPath;
    site.status = 200;
    const { errorText, loaderId } = await tab.call("Page.navigate", { url });
    if (errorText) throw new Error(`${site.name} didn't load (${errorText})`);
    if (!loaderId) throw new Error(`${site.name} didn't open the page`);

    let completeSince = 0;
    let hitSince = 0;
    try {
      while (Date.now() < deadline) {
        if (signal.aborted) throw new Error("cancelled");
        const now = await tab.run(probe, selector).catch(() => null); // null while it's changing page
        if (now) {
          site.problem = this.#problemAt(now.href, failPath);
          if (site.problem) throw this.#stop(site);
          if (now.ready === "complete") completeSince ||= Date.now();
          else completeSince = 0;
          const settled = completeSince && Date.now() - completeSince >= (selector ? NO_MATCH_GRACE_MS : 0);
          if (now.hit) hitSince ||= Date.now();
          const whole = now.hit && (now.ready !== "loading" || Date.now() - hitSince >= PARSE_GRACE_MS);
          if (whole || settled) {
            const page = await tab.run(grab);
            if (!this.#hosts.has(new URL(page.url).hostname)) throw new Error(`${site.name} sent the page to another site`);
            if (page.body.length > MAX_BODY) throw new Error("the page was too big");
            site.saved = page.body;
            return { status: site.status, ...page };
          }
        }
        await sleep(POLL_MS);
      }
      throw new Error(`${site.name} took too long to load`);
    } finally {
      site.lastLoad = Date.now();
    }
  }

  // Asks for one address from inside the site's open page and reports where it redirects,
  // without going there.
  async hop({ url: input }) {
    const url = this.#check(input);
    const site = this.#sites.get(Sites.nameOf(url));
    if (!site?.tab) throw new Error(`no ${Sites.nameOf(url)} page is open yet`);
    if (site.problem) throw this.#stop(site);
    const work = this.#hop(site.tab, url);
    site.hops.add(work);
    try {
      return await work;
    } finally {
      site.hops.delete(work);
    }
  }

  async #hop(tab, url) {
    // fetch() hides a redirect's target from the page, but the browser's network log has it.
    let requestId;
    const heads = new Map();
    let gotHead;
    const head = new Promise((resolve) => (gotHead = resolve));
    const settle = () => { if (requestId && heads.has(requestId)) gotHead(heads.get(requestId)); };
    const onSent = (e) => { if (!requestId && e.request.url === url) { requestId = e.requestId; settle(); } };
    const onHead = (e) => { if (!heads.has(e.requestId)) heads.set(e.requestId, e); settle(); };
    tab.on("Network.requestWillBeSent", onSent);
    tab.on("Network.responseReceivedExtraInfo", onHead);
    try {
      const late = sleep(HOP_TIMEOUT_MS).then(() => { throw new Error("a link took too long to look up"); });
      const res = await Promise.race([tab.run(fetchHop, url), late]);
      if (!res.redirected) return { url, ...res };
      const { statusCode, headers } = await Promise.race([head, late]);
      const location = Object.entries(headers).find(([k]) => k.toLowerCase() === "location")?.[1];
      if (!location) throw new Error("a link's redirect had no target");
      return { url, status: statusCode, location: new URL(location, url).href, body: "" };
    } finally {
      tab.off("Network.requestWillBeSent", onSent);
      tab.off("Network.responseReceivedExtraInfo", onHead);
    }
  }
}
