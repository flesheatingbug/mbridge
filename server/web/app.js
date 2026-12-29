const $ = (id) => document.getElementById(id);
const post = (path, body) =>
  fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

if ($("login")) {
  $("login").onsubmit = async (event) => {
    event.preventDefault();
    const res = await post("/login", { password: $("password").value });
    if (res.ok) location.reload();
    else $("result").textContent = (await res.json()).error;
  };
} else {
  let watching = "";
  let size = { width: 1280, height: 800 };
  const canvas = $("screen");
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ---- site list ----
  const refresh = async () => {
    const res = await fetch("/api/status").catch(() => null);
    if (res?.status === 401) return location.reload();
    if (!res?.ok) return;
    const { sites, hosts } = await res.json();
    if (!sites.length) {
      $("sites").textContent = `Nothing loaded yet. mbridge can open: ${hosts.join(", ")}`;
      return;
    }
    $("sites").replaceChildren(...sites.map(({ name, problem, lastLoad }) => {
      const row = document.createElement("div");
      row.className = "row";
      const text = document.createElement("span");
      text.className = problem ? "problem" : "";
      text.textContent = problem ? `${name} ${problem}` : `${name}: ready${lastLoad ? `, last used ${new Date(lastLoad).toLocaleTimeString()}` : ""}`;
      const button = document.createElement("button");
      button.textContent = problem ? "Fix it" : "View";
      if (problem) button.className = "main";
      button.onclick = () => watch(name);
      const save = document.createElement("a");
      save.href = `/api/saved/${name}`;
      save.textContent = "Save page";
      const actions = document.createElement("span");
      actions.className = "row";
      actions.append(save, button);
      row.append(text, actions);
      return row;
    }));
  };

  // ---- live view ----
  const watch = async (name) => {
    if (watching === name) return;
    watching = name;
    $("viewer").hidden = false;
    $("title").textContent = name;
    $("viewer").scrollIntoView({ behavior: "smooth" });
    let after = 0;
    while (watching === name) {
      try {
        const res = await fetch(`/api/view/${name}?after=${after}`);
        if (res.status === 200) {
          after = Number(res.headers.get("x-frame"));
          size = { width: Number(res.headers.get("x-width")), height: Number(res.headers.get("x-height")) };
          const image = await createImageBitmap(await res.blob());
          if (watching !== name) return;
          canvas.width = image.width;
          canvas.height = image.height;
          canvas.getContext("2d").drawImage(image, 0, 0);
        } else if (res.status !== 204) await pause(1000);
      } catch {
        await pause(1000);
      }
    }
  };
  // Sent one after another so a release never overtakes its press.
  let sending = Promise.resolve();
  const input = (event) => {
    const name = watching;
    if (name) sending = sending.then(() => post(`/api/view/${name}`, event)).catch(() => {});
  };
  const at = (event) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: Math.round(((event.clientX - box.left) / box.width) * size.width),
      y: Math.round(((event.clientY - box.top) / box.height) * size.height),
    };
  };
  let down = false;
  let lastMove = 0;
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
    down = true;
    input({ kind: "mouse", type: "mouseMoved", ...at(event) });
    input({ kind: "mouse", type: "mousePressed", ...at(event) });
  };
  canvas.onpointerup = (event) => {
    down = false;
    input({ kind: "mouse", type: "mouseReleased", ...at(event) });
  };
  canvas.onpointermove = (event) => {
    if (Date.now() - lastMove < 40) return;
    lastMove = Date.now();
    input({ kind: "mouse", type: "mouseMoved", down, ...at(event) });
  };
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    input({ kind: "wheel", dy: event.deltaY, ...at(event) });
  }, { passive: false });
  canvas.onkeydown = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.key === "Tab") return;
    if (event.key.length === 1) input({ kind: "text", text: event.key });
    else if (event.key === "Enter" || event.key === "Backspace") input({ kind: "key", key: event.key });
    else return;
    event.preventDefault();
  };
  $("typing").onsubmit = (event) => {
    event.preventDefault();
    input({ kind: "text", text: $("text").value });
    $("text").value = "";
  };
  for (const button of document.querySelectorAll("[data-key]")) button.onclick = () => input({ kind: "key", key: button.dataset.key });
  $("reload").onclick = () => input({ kind: "reload" });
  $("close").onclick = () => { watching = ""; $("viewer").hidden = true; };

  // ---- test box ----
  $("test").onsubmit = async (event) => {
    event.preventDefault();
    $("result").textContent = "Loading…";
    const res = await post("/api/page", { url: $("url").value, failPath: "/sorry/" });
    const reply = await res.json();
    $("result").textContent = res.ok
      ? `Loaded: HTTP ${reply.status}, ${Math.round(reply.body.length / 1024)} KB of page.`
      : `Failed: ${reply.error}`;
    refresh();
  };

  refresh();
  setInterval(refresh, 2000);
  // degoog's notice links straight to a site: /#google.com
  const wanted = decodeURIComponent(location.hash.slice(1));
  if (/^[\w.-]+$/.test(wanted)) watch(wanted);
}
