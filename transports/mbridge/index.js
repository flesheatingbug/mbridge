import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";

// mbridge transport: asks an mbridge server to load pages for degoog's engines.
const DEFAULT_TIMEOUT_MS = 25_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_BODY = new Set([204, 205, 304]);

const STATUS_TIMEOUT_MS = 4_000;
const VIEW_TIMEOUT_MS = 15_000;
// The mbridge plugin runs in the same process and finds the transport through this.
const SHARED = Symbol.for("flesheatingbug.mbridge");

const digest = (text) => createHash("sha256").update(text).digest();

const clampTimeout = (value) => {
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? Math.min(Math.max(ms, 5000), 120_000) : DEFAULT_TIMEOUT_MS;
};

// degoog reads name + status off this to show "CAPTCHA" instead of a generic failure.
const captchaError = (message) =>
  Object.assign(new Error(message), { name: "SentinelBreach", status: "captcha" });

export default class MBridgeTransport {
  name = "mbridge";
  displayName = "mbridge";
  description = "Loads pages in your own mbridge container. Enter its address and password.";
  handlesChallenges = true;
  timeoutMs = DEFAULT_TIMEOUT_MS;
  settingsSchema = [
    {
      key: "address",
      label: "mbridge address",
      type: "url",
      required: true,
      placeholder: "http://mbridge:4488",
    },
    { key: "password", label: "Password", type: "password", required: true, description: "The MBRIDGE_PASSWORD you set." },
    {
      key: "webAddress",
      label: "Address to open in your browser",
      type: "url",
      placeholder: "http://192.168.1.50:4488",
      description: "Where you open mbridge's web page. The CAPTCHA notice on the search page links here.",
    },
    {
      key: "timeout",
      label: "Page load timeout (ms)",
      type: "number",
      placeholder: String(DEFAULT_TIMEOUT_MS),
      description: "5000 to 120000.",
    },
  ];

  _address = "";
  _password = "";
  _webAddress = "";

  configure(settings) {
    this._address = String(settings.address ?? "").trim().replace(/\/+$/, "");
    this._password = String(settings.password ?? "");
    this._webAddress = String(settings.webAddress ?? "").trim().replace(/\/+$/, "");
    this.timeoutMs = clampTimeout(settings.timeout);
    // Tickets are signed with a key made from the password, so they survive a restart and
    // stop working when the password changes.
    const key = this._password ? scryptSync(this._password, "mbridge view ticket", 32) : null;
    const sign = (expires) => createHmac("sha256", key).update(String(expires)).digest("hex");
    globalThis[SHARED] = Object.assign(() => this.problems(), {
      passwordOk: (given) => this.available() && timingSafeEqual(digest(String(given ?? "")), digest(this._password)),
      newTicket: (seconds) => {
        const expires = Math.floor(Date.now() / 1000) + seconds;
        return `${expires}.${sign(expires)}`;
      },
      ticketOk: (ticket) => {
        const [expires, signature] = String(ticket ?? "").split(".");
        if (!key || !signature || !(Number(expires) > Date.now() / 1000)) return false;
        return timingSafeEqual(digest(signature), digest(sign(expires)));
      },
      view: (site, options) => this.view(site, options),
    });
  }

  // What needs the person's attention right now: [{ site, problem, link }].
  async problems() {
    if (!this.available()) return [];
    let sites;
    try {
      const answer = await fetch(`${this._address}/api/status`, {
        headers: { authorization: `Bearer ${this._password}` },
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (answer.status === 401) return [{ site: "mbridge", problem: "refused degoog's password", link: "" }];
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      ({ sites } = await answer.json());
    } catch {
      return [{ site: "mbridge", problem: "isn't answering. Check its container is running", link: "" }];
    }
    const web = /^https?:\/\//i.test(this._webAddress) ? this._webAddress : "";
    return sites
      .filter(({ problem }) => problem)
      .map(({ name, problem }) => ({ site: name, problem, link: web && `${web}/#${encodeURIComponent(name)}` }));
  }

  available() {
    return Boolean(this._address && this._password);
  }

  // Passes one picture out, or one tap in, for a page that is waiting for the person.
  // Any other page is off limits here, so this can't be used to steer the browser around.
  async view(site, { after = 0, event } = {}) {
    const waiting = async () => (await this.problems()).some((p) => p.site === site && p.site !== "mbridge");
    if (!(await waiting())) return null;
    const answer = await fetch(`${this._address}/api/view/${encodeURIComponent(site)}?after=${Number(after) || 0}`, {
      method: event ? "POST" : "GET",
      headers: { authorization: `Bearer ${this._password}`, ...(event ? { "content-type": "application/json" } : {}) },
      body: event ? JSON.stringify(event) : undefined,
      signal: AbortSignal.timeout(VIEW_TIMEOUT_MS),
    });
    // The picture may have been taken after it was solved, and show the results page.
    return event || (await waiting()) ? answer : null;
  }

  async fetch(url, options = {}) {
    if (!this.available()) throw new Error("mbridge: set its address and password in degoog's Transports settings");
    const method = (options.method ?? "GET").toUpperCase();
    if (method !== "GET") throw new Error(`mbridge: only GET is supported, not ${method}`);

    // redirect:"manual" means the engine wants one hop's answer (Google's result links).
    // degoog also forces it on whole pages when its host allowlist is on (allowlistHop).
    const hop = options.redirect === "manual" && !options.allowlistHop;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    // Plain fetch on purpose: mbridge is on your own network, so it must skip degoog's proxy.
    const answer = await fetch(`${this._address}/api/${hop ? "hop" : "page"}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this._password}` },
      body: JSON.stringify({
        url,
        selector: options.match?.domMatch,
        failPath: options.match?.failUrlMatch,
        timeoutMs: this.timeoutMs - 1000,
      }),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    const reply = await answer.json().catch(() => ({ error: `HTTP ${answer.status}` }));
    if (!answer.ok) {
      const message = `mbridge: ${reply.error}`;
      throw reply.needsYou ? captchaError(message) : new Error(message);
    }

    const status = reply.status >= 200 && reply.status <= 599 ? reply.status : 200;
    const headers = { "content-type": reply.type || "text/html; charset=utf-8", "x-mbridge": "1" };
    if (REDIRECTS.has(status) && reply.location) headers.location = reply.location;
    const res = new Response(NO_BODY.has(status) ? null : (reply.body ?? ""), { status, headers });
    Object.defineProperty(res, "url", { value: reply.url || url });
    return res;
  }
}
