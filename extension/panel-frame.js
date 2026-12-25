// Dipakai popup.html dan options.html: menyesuaikan tampilan saat berada di popup atau di panel melayang (panel.js).
(async () => {
  const html = document.documentElement;
  const framed = window.top !== window;
  html.classList.toggle("framed", framed);
  const tab = await chrome.tabs.getCurrent(); // kosong kalau dibuka sebagai popup
  html.classList.toggle("compact", framed || !tab);
  if (!framed) return;

  const tell = (msg) => chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
  window.addEventListener("keydown", (e) => e.key === "Escape" && tell({ type: "closePanel" }));
  if (document.readyState === "loading") await new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }));
  // Isinya baru terlihat setelah panel.js mengakui panelnya terbuka, supaya situs tidak bisa menyisipkan halaman ini sendiri.
  new ResizeObserver(async () => {
    const open = await tell({ type: "panelSize", height: Math.ceil(document.body.getBoundingClientRect().height) });
    const first = open && !html.classList.contains("ready");
    html.classList.toggle("ready", !!open);
    if (first) window.dispatchEvent(new Event("panelready")); // kolom baru bisa difokuskan setelah terlihat
  }).observe(document.body);
})();
