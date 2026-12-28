// Live view of one tab for the web page: JPEG frames out, mouse and keyboard in.
const FRAME_WAIT_MS = 10_000;
const IDLE_MS = 30_000;

export class Viewer {
  #tab = null;
  #frame = { n: 0, data: null };
  #waiting = [];
  #idle = null;

  constructor(width, height) {
    this.width = width;
    this.height = height;
  }

  #onFrame = ({ data, sessionId, metadata }) => {
    this.#frame = {
      n: this.#frame.n + 1,
      data: Buffer.from(data, "base64"),
      width: Math.round(metadata.deviceWidth),
      height: Math.round(metadata.deviceHeight),
    };
    this.#tab?.call("Page.screencastFrameAck", { sessionId }).catch(() => {});
    for (const wake of this.#waiting.splice(0)) wake();
  };

  async watch(tab) {
    this.#touch();
    if (this.#tab === tab) return;
    await this.stop();
    this.#tab = tab;
    tab.on("Page.screencastFrame", this.#onFrame);
    await tab.call("Page.bringToFront");
    await tab.call("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: this.width, maxHeight: this.height });
  }

  async stop() {
    clearTimeout(this.#idle);
    const tab = this.#tab;
    if (!tab) return;
    this.#tab = null;
    this.#frame = { n: this.#frame.n, data: null };
    tab.off("Page.screencastFrame", this.#onFrame);
    await tab.call("Page.stopScreencast").catch(() => {});
  }

  #touch() {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  // Waits for a frame newer than the one the page already has.
  async frameAfter(n) {
    this.#touch();
    if (!this.#frame.data || this.#frame.n <= n) {
      await new Promise((resolve) => {
        this.#waiting.push(resolve);
        setTimeout(resolve, FRAME_WAIT_MS);
      });
    }
    return this.#frame.data && this.#frame.n > n ? this.#frame : null;
  }

  async input(tab, event) {
    const { kind } = event;
    if (kind === "mouse") {
      const { type, x, y } = event;
      const pressed = type === "mousePressed";
      if (!["mousePressed", "mouseReleased", "mouseMoved"].includes(type)) return;
      await tab.call("Input.dispatchMouseEvent", {
        type, x: Number(x), y: Number(y),
        button: type === "mouseMoved" && !event.down ? "none" : "left",
        buttons: pressed || event.down ? 1 : 0,
        clickCount: type === "mouseMoved" ? 0 : 1,
      });
    } else if (kind === "wheel") {
      await tab.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: Number(event.x), y: Number(event.y), deltaX: 0, deltaY: Number(event.dy) });
    } else if (kind === "text") {
      await tab.call("Input.insertText", { text: String(event.text).slice(0, 500) });
    } else if (kind === "key") {
      const code = { Enter: 13, Backspace: 8, Tab: 9 }[event.key];
      if (!code) return;
      const base = { key: event.key, code: event.key, windowsVirtualKeyCode: code };
      await tab.call("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(event.key === "Enter" ? { text: "\r" } : {}) });
      await tab.call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    } else if (kind === "reload") {
      await tab.call("Page.reload");
    }
  }
}
