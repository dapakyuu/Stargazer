// Dipakai popup.html, options.html, dan panduan.html: penyedia yang butuh API key, dan peringatan kalau belum ada.
const KEYS = {
  deepl: { name: "DeepL", key: "deeplKey" },
  gemini: { name: "Gemini", key: "geminiKey" },
  siliconflow: { name: "SiliconFlow", key: "siliconflowKey" },
  deepseek: { name: "DeepSeek", key: "deepseekKey" },
  openrouter: { name: "OpenRouter", key: "customKey" }, // dipakai lewat Server AI
};
const KEY_SETTINGS = [...Object.values(KEYS).map((k) => k.key), "customUrl", "customModel"];

// Penyedia yang key-nya belum ada untuk mesin ini, atau "" kalau sudah bisa dipakai.
function missingKey(engine, s) {
  const id = engine === "custom" && /\/\/([^/]+\.)?openrouter\.ai(\/|$)/.test(s.customUrl || "") ? "openrouter" : engine;
  return KEYS[id] && !s[KEYS[id].key] ? id : "";
}

// Urutan cadangan yang sama dengan translateTexts di engine/translate.js.
const standIn = (s) => KEYS[["deepl", "gemini", "siliconflow", "deepseek"].find((id) => s[KEYS[id].key])]?.name || "Google Translate";

// Mengisi elemen peringatan. Mengembalikan true kalau ada yang perlu diperingatkan.
function warnKey(el, engine, s) {
  const id = missingKey(engine, s);
  const noModel = engine === "custom" && !s.customModel;
  el.hidden = !id && !noModel;
  if (el.hidden) return false;
  const text = document.createElement("p");
  const links = document.createElement("div");
  const link = (label, href) => links.append(Object.assign(document.createElement("a"), { textContent: label, href }));
  if (id) {
    const until = engine === "custom" ? "Terjemahan akan gagal atau pindah ke penerjemah lain." : `Selama belum ada, yang dipakai ${standIn(s)}.`;
    text.textContent = `API key ${KEYS[id].name} belum dipasang. ${until}`;
    link("Cara mendapatkan key", `panduan.html#${id}`);
    link("Pasang key", `options.html#${id}`);
  } else {
    text.textContent = "Server AI belum punya nama model, jadi belum bisa dipakai.";
    link("Atur Server AI", "options.html#custom");
  }
  el.replaceChildren(text, links);
  return true;
}
