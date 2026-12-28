// Starts Chromium and talks to it over its DevTools protocol.
import { spawn } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { EventEmitter } from "node:events";

const START_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 20_000;

export class Browser {
  #ws;
  #nextId = 0;
  #calls = new Map();
  #tabs = new Map(); // sessionId -> Tab

  static async launch({ binary, profileDir, width, height, extraArgs, onExit }) {
    await mkdir(profileDir, { recursive: true });
    // A recreated container has a new hostname, and the old lock would stop Chromium starting.
    for (const file of readdirSync(profileDir)) {
      if (file.startsWith("Singleton")) rmSync(join(profileDir, file), { force: true });
    }
    const child = spawn(
      binary,
      [
        `--user-data-dir=${profileDir}`,
        `--window-size=${width},${height}`,
        "--window-position=0,0",
        "--remote-debugging-port=0", // random port, on localhost only
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        // Several sites are open at once, so tabs in the back must keep working.
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        ...extraArgs,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    child.on("exit", (code) => onExit(code));
    process.on("exit", () => child.kill());

    const endpoint = await new Promise((resolve, reject) => {
      let text = "";
      const timer = setTimeout(() => reject(new Error(`Chromium didn't start:\n${text.slice(-2000)}`)), START_TIMEOUT_MS);
      child.on("error", reject);
      child.stderr.on("data", (chunk) => {
        if (timer.done) return;
        text += chunk;
        const found = /DevTools listening on (ws:\S+)/.exec(text);
        if (!found) return;
        timer.done = true;
        clearTimeout(timer);
        resolve(found[1]);
      });
    });
    const browser = new Browser();
    await browser.#connect(endpoint);
    return browser;
  }

  #connect(endpoint) {
    this.#ws = new WebSocket(endpoint);
    this.#ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (!msg.id) return this.#tabs.get(msg.sessionId)?.emit(msg.method, msg.params);
      const call = this.#calls.get(msg.id);
      if (!call) return;
      this.#calls.delete(msg.id);
      clearTimeout(call.timer);
      if (msg.error) call.reject(new Error(msg.error.message));
      else call.resolve(msg.result);
    };
    return new Promise((resolve, reject) => {
      this.#ws.onopen = resolve;
      this.#ws.onerror = () => reject(new Error("Couldn't connect to Chromium"));
    });
  }

  call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new Error(`the browser didn't answer (${method})`));
      }, CALL_TIMEOUT_MS);
      this.#calls.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async openTab() {
    const { targetId } = await this.call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.call("Target.attachToTarget", { targetId, flatten: true });
    const tab = new Tab(this, targetId, sessionId);
    this.#tabs.set(sessionId, tab);
    await Promise.all([tab.call("Page.enable"), tab.call("Network.enable")]);
    return tab;
  }
}

class Tab extends EventEmitter {
  constructor(browser, targetId, sessionId) {
    super();
    this.browser = browser;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  call(method, params) {
    return this.browser.call(method, params, this.sessionId);
  }

  // Runs a function in the page, in a world of its own so page scripts can't interfere.
  async run(fn, ...args) {
    const { frameTree } = await this.call("Page.getFrameTree");
    const { executionContextId } = await this.call("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: "mbridge",
    });
    const { result, exceptionDetails } = await this.call("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      contextId: executionContextId,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
}
