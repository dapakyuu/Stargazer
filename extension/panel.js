// Panel melayang di atas halaman manga: isinya popup.html dan options.html di dalam iframe,
// jadi API key tetap berada di halaman milik extension dan tidak terbaca oleh situs.
(() => {
  const sg = window.__stargazer;
  if (!sg || sg.panelLoaded || window.top !== window) return;
  sg.panelLoaded = true;

  const CSS = `
    .float {
      position: fixed; z-index: 1; top: 12px; right: 12px; width: min(360px, calc(100vw - 24px)); max-height: calc(100vh - 24px);
      box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden;
      border: 1px solid #2c376a; border-radius: 12px; background: #0f1428; box-shadow: 0 2px 10px rgba(0,0,0,.4);
    }
    .float header {
      flex: none; display: flex; align-items: center; justify-content: space-between; padding: 4px 4px 4px 14px;
      background: #182042; color: #ece6d6; font: 700 14px/1.45 "Segoe UI", system-ui, sans-serif;
      cursor: move; touch-action: none; user-select: none;
    }
    /* Ditempel ke sisi layar */
    .float.left, .float.right { top: 0; bottom: 0; max-height: none; border-width: 0 1px; border-radius: 0; }
    .float.left { left: 0; right: auto; }
    .float.right { right: 0; left: auto; }
    .float:is(.left, .right) iframe { flex: 1 1 0; }
    .float header div { display: flex; }
    .float header button {
      display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 32px; height: 32px; margin: 0; padding: 0;
      border: 0; border-radius: 8px; background: none; color: inherit; cursor: pointer;
    }
    .float header button[hidden] { display: none; }
    .float header button:hover { background: #2c376a; }
    .float header button:focus-visible { outline: 2px solid #f0b443; outline-offset: -2px; }
    .float iframe { flex: 0 1 auto; min-height: 0; height: 480px; width: 100%; border: 0; display: block; color-scheme: dark; }
  `;

  // Digambar sebagai SVG: huruf seperti "×" tidak berada di tengah kotaknya.
  const ICONS = {
    close: "M4 4 12 12M12 4 4 12",
    left: "M2.5 3h11v10h-11zM6.5 3v10",
    right: "M2.5 3h11v10h-11zM9.5 3v10",
    free: "M2.5 5.5h8v8h-8zM5.5 5.5v-3h8v8h-3",
    home: "M7 3H3v10h10V9M13.5 2.5 8 8M8 4v4h4",
  };
  function iconButton(name, label, onclick) {
    const b = document.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": 1.6 })) svg.setAttribute(k, v);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    b.append(svg);
    b.addEventListener("click", onclick);
    return b;
  }

  const EDGE = 14; // px dari sisi layar: di sini panel yang digeser langsung menempel
  let panel = null; // { el, frame, ui, dock }  dock = "left", "right", atau "" (melayang)

  // Panel selalu di dalam layar: di dekat tepi bawah ia memendek (isinya bisa digulir), bukan terdorong naik.
  const MIN_HEIGHT = 200;
  function moveTo(x, y) {
    const { el } = panel;
    const top = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - MIN_HEIGHT));
    el.style.right = "auto";
    el.style.left = `${Math.min(Math.max(0, x), Math.max(0, document.documentElement.clientWidth - el.offsetWidth))}px`;
    el.style.top = `${top}px`;
    el.style.maxHeight = `${window.innerHeight - top}px`;
  }
  const keepInside = () => !panel?.dock && panel?.el.style.left && moveTo(panel.el.offsetLeft, panel.el.offsetTop);

  function setDock(side) {
    const { el, ui } = panel;
    panel.dock = side;
    el.classList.toggle("left", side === "left");
    el.classList.toggle("right", side === "right");
    if (side) el.style.left = el.style.right = el.style.top = el.style.maxHeight = "";
    ui.left.hidden = side === "left";
    ui.right.hidden = side === "right";
    ui.free.hidden = !side;
  }
  const save = () =>
    chrome.storage.local.set({
      panelDock: panel.dock,
      ...(!panel.dock && panel.el.style.left && { panelPos: { x: panel.el.offsetLeft, y: panel.el.offsetTop } }),
    });
  async function place() {
    const { panelPos } = await chrome.storage.local.get("panelPos");
    if (panelPos && panel && !panel.dock) moveTo(panelPos.x, panelPos.y);
  }
  async function dockTo(side) {
    setDock(side);
    if (!side) await place();
    if (panel) save();
  }

  function startDrag(e) {
    if (e.button || e.target.closest("button")) return;
    e.preventDefault();
    const bar = e.currentTarget;
    const dx = e.clientX - panel.el.offsetLeft;
    const dy = e.clientY - panel.el.offsetTop;
    let free = !panel.dock; // panel yang menempel baru lepas setelah benar-benar ditarik
    const onMove = (m) => {
      if (!panel) return;
      free ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 8;
      if (!free) return;
      const side = m.clientX < EDGE ? "left" : m.clientX > document.documentElement.clientWidth - EDGE ? "right" : "";
      if (side !== panel.dock) {
        setDock(side);
        if (side) save(); // jangan menunggu dilepas: panelnya bisa langsung ditutup
      }
      if (!side) moveTo(m.clientX - dx, m.clientY - dy);
    };
    const onEnd = () => {
      bar.removeEventListener("pointermove", onMove);
      if (panel && free) save();
    };
    bar.setPointerCapture(e.pointerId);
    bar.addEventListener("pointermove", onMove);
    bar.addEventListener("lostpointercapture", onEnd, { once: true });
  }

  async function open(page = "popup.html") {
    if (panel) return (panel.frame.src = chrome.runtime.getURL(page));
    const el = document.createElement("div");
    el.className = "float";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Stargazer");
    const style = document.createElement("style");
    style.textContent = CSS;
    const bar = document.createElement("header");
    const ui = {
      left: iconButton("left", "Tempel di kiri", () => dockTo("left")),
      right: iconButton("right", "Tempel di kanan", () => dockTo("right")),
      free: iconButton("free", "Lepas panel", () => dockTo("")),
    };
    const tools = document.createElement("div");
    tools.append(ui.left, ui.right, ui.free, iconButton("home", "Kembalikan ke tombol extension", goHome), iconButton("close", "Tutup panel", close));
    bar.append("Stargazer", tools);
    bar.addEventListener("pointerdown", startDrag);
    const frame = document.createElement("iframe");
    frame.title = "Stargazer";
    frame.src = chrome.runtime.getURL(page);
    frame.addEventListener("load", () => frame.focus());
    el.append(style, bar, frame);
    panel = { el, frame, ui };
    setDock("");
    sg.getRoot().shadow.appendChild(el);
    const { panelDock } = await chrome.storage.local.get("panelDock");
    if (!panel) return;
    if (panelDock) setDock(panelDock);
    else place();
  }

  // Kembali menjadi popup di tombol extension. Chrome sebelum versi 127 tidak bisa membukanya sendiri,
  // jadi di sana panelnya hanya ditutup dan popup terbuka saat tombol extension diklik.
  async function goHome() {
    await chrome.runtime.sendMessage({ type: "openPopup" }).catch(() => null);
    close();
  }

  function close() {
    panel?.el.remove();
    panel = null;
  }

  window.addEventListener("resize", keepInside);
  sg.setPanel({ close });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "openPanel") {
      if (panel && !msg.page) close(); // tombol yang sama membuka dan menutup
      else open(msg.page);
      sendResponse(true);
    } else if (msg.type === "closePanel") {
      close();
      sendResponse(true);
    } else if (msg.type === "panelSize") {
      if (panel) {
        panel.frame.style.height = `${msg.height}px`;
        keepInside();
      }
      sendResponse(!!panel);
    }
    return false;
  });
})();
