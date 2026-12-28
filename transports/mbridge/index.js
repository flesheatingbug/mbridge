// mbridge transport: asks an mbridge server to load pages for degoog's engines.
const DEFAULT_TIMEOUT_MS = 25_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_BODY = new Set([204, 205, 304]);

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
      key: "timeout",
      label: "Page load timeout (ms)",
      type: "number",
      placeholder: String(DEFAULT_TIMEOUT_MS),
      description: "5000 to 120000.",
    },
  ];

  _address = "";
  _password = "";

  configure(settings) {
    this._address = String(settings.address ?? "").trim().replace(/\/+$/, "");
    this._password = String(settings.password ?? "");
    this.timeoutMs = clampTimeout(settings.timeout);
  }

  available() {
    return Boolean(this._address && this._password);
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
