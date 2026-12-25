// Penerjemah. Semua fungsi menerima teks satu halaman sekaligus dan mengembalikan daftar dengan urutan yang sama.
// ctx = { title, glossary: [{ ja, out }], cast: [{ ja, name, sex, voice }], prev: [{ ja, tr }], learn }
// -> konteks seri yang dibawa antarhalaman. learn = penerjemah AI boleh melaporkan karakter baru.
// Kunci "ja" berarti teks asli, apa pun bahasanya (sourceLang).

export const DEFAULTS = {
  sourceLang: "ja",
  engine: "deepl",
  deeplKey: "",
  geminiKey: "",
  geminiModel: "gemini-flash-latest",
  siliconflowKey: "",
  siliconflowModel: "Qwen/Qwen3-8B",
  siliconflowRegion: "com",
  deepseekKey: "",
  deepseekModel: "deepseek-flash",
  customUrl: "http://127.0.0.1:11434/v1",
  customKey: "",
  customModel: "",
  claudeModel: "haiku",
  localModel: "plamo-0.8b", // salah satu LOCAL_MODELS di service.js
  adultEngine: "deepl",
  vision: false,
};

export const NAMES = {
  deepl: "DeepL", gemini: "Gemini", siliconflow: "SiliconFlow", deepseek: "DeepSeek",
  custom: "Server AI", claude: "Claude", plamo: "PLaMo", google: "Google",
};
// Penyedia yang melarang atau menyaring konten seksual: manga dewasa tidak dikirim ke sini.
export const NO_ADULT = ["claude", "gemini"];
const PLAMO_URL = "http://127.0.0.1:5567"; // llama-server, dinyalakan helper.ps1
const CLAUDE_URL = "http://127.0.0.1:5568"; // claude_bridge.py, dinyalakan helper.ps1
const LANG_NAMES = { id: "Indonesian (Bahasa Indonesia)", en: "English" };
const SOURCES = {
  ja: { name: "Japanese", comic: "manga", deepl: "JA", google: "ja", terms: "Keep character names and Japanese honorifics (-san, -kun, -chan, senpai). " },
  ko: { name: "Korean", comic: "manhwa", deepl: "KO", google: "ko", terms: "Keep character names and familiar Korean forms of address (hyung, noona, oppa, unnie, sunbae). " },
  zh: { name: "Chinese", comic: "manhua", deepl: "ZH", google: "zh-CN", terms: "Keep character names (in pinyin) and familiar forms of address (shifu, gege, jiejie). " },
};
export const sourceOf = (lang) => (Object.hasOwn(SOURCES, lang) ? lang : "ja");

const STYLE = {
  id:
    "Write the way a good Indonesian scanlation team does: the way Indonesians really talk, never textbook or word-for-word. " +
    "Prefer nggak, udah, aja, gimana, kenapa, kayak, banget, cuma, soalnya over tidak, sudah, saja, bagaimana, mengapa, seperti, sangat, hanya, karena. " +
    "Drop pronouns a speaker would drop. Default to aku/kamu; use gue/lo or aku/kau for rough characters; " +
    "use saya/Anda only for truly formal speech (servants, business, royalty). Keep each speaker's pronouns consistent. " +
    "Particles (sih, kok, dong, deh, lho, kan, nih, tuh) only where a native speaker would say them, at most one per line. " +
    'Stiff -> natural: "Mengapa kamu mengatakan hal seperti itu?" -> "Kok ngomongnya gitu sih?"; ' +
    '"Saya tidak apa-apa." -> "Aku nggak apa-apa kok."; "Apa yang sedang kamu lakukan?" -> "Kamu ngapain?"; ' +
    '"Aku tidak akan memaafkanmu!" -> "Nggak bakal kumaafin!" ' +
    'But a servant to a king stays respectful: "Yang Mulia, hidangannya sudah siap." ',
  en: "Write the way a good English scanlation team does: natural, idiomatic spoken English with contractions. ",
};

// Batas permintaan per menit (429) dan server yang sedang penuh (503) hanya sementara: tunggu, lalu coba lagi.
// Halaman lain yang memakai penyedia yang sama ikut menunggu, supaya tidak saling menghabiskan jatah.
const MAX_WAIT = 65_000;
const pausedUntil = new Map(); // host -> waktu boleh mencoba lagi
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, ...rest) {
  const { host } = new URL(url);
  const giveUp = Date.now() + MAX_WAIT;
  for (let tries = 0; ; tries++) {
    const wait = (pausedUntil.get(host) || 0) - Date.now();
    if (wait > 0) await sleep(wait + Math.random() * 500); // jangan bangun serentak
    try {
      return await requestJson(url, ...rest);
    } catch (e) {
      const ms = e.retryAfter ?? 5000 * 3 ** tries;
      if (!e.retry || tries >= 3 || Date.now() + ms > giveUp) throw e;
      pausedUntil.set(host, Math.max(pausedUntil.get(host) || 0, Date.now() + ms));
    }
  }
}

// Penyedia memberi tahu lamanya lewat header Retry-After (detik) atau isi pesan (Gemini: "retryDelay": "23s").
function retryDelay(res, text) {
  const s = Number(res.headers.get("retry-after")) || Number(text.match(/"retryDelay":\s*"([\d.]+)s"/)?.[1]);
  return s ? s * 1000 + 500 : undefined;
}

async function requestJson(url, body, headers = {}, timeout = 120_000) {
  let res;
  try {
    res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json", ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "omit",
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const err = new Error(e.name === "TimeoutError" ? "tidak menjawab (waktu habis)" : "tidak bisa dihubungi");
    err.network = e.name !== "TimeoutError";
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    const daily = /per\s?day|daily/i.test(text); // jatah harian: menunggu sebentar tidak menolong
    const err = new Error(
      res.status === 429 ? (daily ? "jatah harian habis" : "terlalu banyak permintaan") : `HTTP ${res.status}: ${text.slice(0, 200)}`,
    );
    err.status = res.status;
    err.retry = (res.status === 429 && !daily) || res.status === 503;
    err.retryAfter = retryDelay(res, text);
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("jawaban bukan JSON");
  }
}

// ---------- Prompt LLM ----------
const MAX_CAST = 12; // yang dikirim per halaman, supaya hemat token
const castLine = (c) => [`${c.ja} = ${c.name}`, c.sex, c.voice].filter(Boolean).join(" | ");
// Yang namanya disebut di halaman ini didahulukan, lalu yang paling awal muncul (biasanya tokoh utama).
function castFor(texts, cast = []) {
  const here = (c) => (texts?.some((t) => t.includes(c.ja)) ? 1 : 0);
  return [...cast].sort((a, b) => here(b) - here(a)).slice(0, MAX_CAST);
}

const usedTerms = (texts, glossary = []) => glossary.filter((g) => texts.some((t) => t.includes(g.ja)));

function styleRules(lang, from) {
  return (
    "Translate the meaning and the feeling, not word by word: rephrase freely so each line sounds like something " +
    "a real person would say in that scene, matching each speaker's personality and mood. " +
    STYLE[lang] +
    SOURCES[from].terms +
    "Keep each line about as short as the original so it fits its balloon. " +
    "Sound effects become short sound words. No notes or explanations.\n"
  );
}

function contextBlock(texts, ctx) {
  let out = "";
  if (ctx.title) out += `Series: ${ctx.title}\n`;
  const terms = texts ? usedTerms(texts, ctx.glossary) : ctx.glossary || [];
  if (terms.length) out += `Glossary, always use these translations:\n${terms.map((g) => `${g.ja} = ${g.out}`).join("\n")}\n`;
  const cast = castFor(texts, ctx.cast);
  if (cast.length) {
    out += `Characters, to work out who is speaking, to whom, and how they talk:\n${cast.map(castLine).join("\n")}\n`;
  }
  if (ctx.prev?.length) {
    out += `Previous lines, for context only (do not translate them again):\n${ctx.prev.map((p) => `${p.ja} => ${p.tr}`).join("\n")}\n`;
  }
  return out;
}

const keyed = (texts) => Object.fromEntries(texts.map((t, i) => [i + 1, t]));

const task = (lang, from) =>
  `You are translating one page of a ${SOURCES[from].name} ${SOURCES[from].comic} into ${LANG_NAMES[lang]}. `;

const learnRule = (lang, ctx) =>
  ctx.learn
    ? 'The first key must be "cast": the people named on this page who are missing from the character list or whose entry needs correcting, ' +
      '[] if none. Each is {"ja": name as written, "name": name in Latin letters, "sex": "m", "f" or "", ' +
      `"voice": at most 10 words in ${LANG_NAMES[lang]} on their tone and relations}. ` +
      "Names only, no titles or pronouns. "
    : "";

// Aturan tetap (system) dan isi halaman (user) dipisah untuk Claude; penyedia lain menerima gabungannya.
function llmParts(texts, lang, ctx, from) {
  const system =
    task(lang, from) +
    "The JSON object holds the page's text in reading order, one numbered entry per speech balloon or caption. " +
    "It comes from OCR, so it may contain small reading errors; infer the intended meaning from context. " +
    styleRules(lang, from) +
    "Return only a JSON object with the same keys, each value being the translation. " +
    learnRule(lang, ctx);
  return { system, user: `${contextBlock(texts, ctx)}\n${JSON.stringify(keyed(texts))}` };
}
export function llmPrompt(texts, lang, ctx = {}, from = "ja") {
  const { system, user } = llmParts(texts, lang, ctx, from);
  return `${system}\n${user}`;
}

function jsonIn(text) {
  const clean = String(text).replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = clean.search(/[[{]/);
  const end = Math.max(clean.lastIndexOf("]"), clean.lastIndexOf("}"));
  try {
    return JSON.parse(clean.slice(start, end + 1));
  } catch {
    throw new Error("jawaban bukan JSON");
  }
}

// Ambil terjemahan bernomor dari jawaban LLM (boleh terbungkus blok kode, <think>, atau objek lain).
// Nomor yang tidak dijawab bernilai undefined.
export function parseNumbered(text, n) {
  let out = jsonIn(text);
  if (!Array.isArray(out)) delete out.cast; // catatan karakter, dibaca castIn
  if (!Array.isArray(out) && !("1" in out)) out = Object.values(out).find((v) => v && typeof v === "object") ?? out;
  if (Array.isArray(out)) {
    // Daftar tanpa nomor hanya bisa dipercaya kalau jumlahnya pas.
    if (out.length !== n) throw new Error("jumlah terjemahan tidak cocok");
    return out.map(valueOf);
  }
  return Array.from({ length: n }, (_, i) => valueOf(out[i + 1]));
}
const valueOf = (v) => (v && typeof v === "object" ? v : v == null ? undefined : String(v));

// Karakter baru yang dilaporkan AI. Hanya nama yang memang tertulis di halaman itu yang diterima.
const short = (v, max) => (typeof v === "string" ? v.replace(/[\s|=＝]+/g, " ").trim().slice(0, max) : "");
export function castIn(answer, texts) {
  let list;
  try {
    list = jsonIn(answer).cast;
  } catch {}
  if (!Array.isArray(list)) return [];
  const page = texts.join("\n");
  return list
    .map((c) => ({ ja: short(c?.ja, 30), name: short(c?.name, 40), sex: /^[mf]$/.test(c?.sex) ? c.sex : "", voice: short(c?.voice, 100) }))
    .filter((c) => c.ja && c.name && page.includes(c.ja));
}

// Model kecil kadang melewatkan nomor: yang hilang diminta sekali lagi, bukan mengulang satu halaman.
async function askNumbered(texts, ctx, ask) {
  const answer = await ask(texts, ctx);
  const out = parseNumbered(answer, texts.length);
  ctx.learn?.push(...castIn(answer, texts));
  const missing = texts.map((_, i) => i).filter((i) => !out[i]);
  if (missing.length === texts.length) throw new Error("jawaban kosong");
  if (missing.length) {
    const again = await ask(missing.map((i) => texts[i]), { ...ctx, learn: null }).then((a) => parseNumbered(a, missing.length)).catch((e) => {
      if (e.code === "ADULT") throw e;
      return [];
    });
    missing.forEach((i, k) => (out[i] = again[k] || ""));
  }
  return out;
}

// ---------- Penyedia ----------
// Mesin tanpa prompt: istilah glosarium ditanam langsung ke teks asli.
const applyGlossary = (text, glossary = []) =>
  [...glossary].sort((a, b) => b.ja.length - a.ja.length).reduce((t, g) => t.split(g.ja).join(g.out), text);

async function deepl(texts, lang, s, ctx) {
  const host = s.deeplKey.endsWith(":fx") ? "api-free.deepl.com" : "api.deepl.com";
  const before = (ctx.prev || []).map((p) => p.ja);
  try {
    const data = await httpJson(
      `https://${host}/v2/translate`,
      {
        text: texts.map((t) => applyGlossary(t, ctx.glossary)),
        source_lang: SOURCES[s.sourceLang].deepl,
        target_lang: lang === "id" ? "ID" : "EN-US",
        formality: "prefer_less", // gaya santai bila bahasa tujuannya mendukung
        context: `Dialog ${SOURCES[s.sourceLang].comic}:\n${[...before, ...texts].join("\n")}`, // tidak dihitung kuota
      },
      { Authorization: `DeepL-Auth-Key ${s.deeplKey}` },
    );
    return data.translations.map((t) => t.text);
  } catch (e) {
    if (e.status === 456) throw new Error("kuota bulanan habis");
    if (e.status === 403) throw new Error("API key tidak valid");
    throw e;
  }
}

const SILICONFLOW = { com: "https://api.siliconflow.com/v1", cn: "https://api.siliconflow.cn/v1" };

async function chat({ base, key, model }, content) {
  const body = { model, messages: [{ role: "user", content }], temperature: 0.4, stream: false };
  if (/deepseek\.com/.test(base)) {
    body.response_format = { type: "json_object" };
    body.thinking = { type: "disabled" }; // bawaannya berpikir dulu: lambat dan boros untuk terjemahan
    if (/^deepseek-(chat|reasoner)$/.test(model)) body.model = "deepseek-flash"; // nama lama, dihentikan 24 Juli 2026
  }
  if (/qwen3/i.test(model)) {
    // Mode berpikir Qwen3 lambat dan tidak perlu untuk terjemahan.
    if (/siliconflow/.test(base)) body.enable_thinking = false;
    else body.chat_template_kwargs = { enable_thinking: false };
  }
  let data;
  try {
    data = await httpJson(`${base}/chat/completions`, body, key ? { Authorization: `Bearer ${key}` } : {}, 240_000);
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw new Error("API key ditolak");
    if (e.status === 402) throw new Error("saldo habis");
    throw e;
  }
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error("tidak ada jawaban");
  return text;
}

const adultError = () => Object.assign(new Error("tidak menerjemahkan konten dewasa"), { code: "ADULT" });

const chatTexts = (conn) => (texts, lang, s, ctx) =>
  askNumbered(texts, ctx, (part, c) => chat(conn, llmPrompt(part, lang, c, s.sourceLang)));

// Penolakan: {"adult":true} di mana pun letaknya, atau kalimat biasa tanpa JSON sama sekali.
function refusal(text) {
  if (!text.includes("{")) return true;
  try {
    return jsonIn(text).adult === true;
  } catch {
    return false;
  }
}

// Claude lewat CLI Claude Code di komputer sendiri, memakai login dan batas paket pemiliknya.
const claude = (texts, lang, s, ctx) =>
  askNumbered(texts, { ...ctx, prev: ctx.prev?.slice(-4) }, async (part, c) => {
    const { system, user } = llmParts(part, lang, c, s.sourceLang);
    let data;
    try {
      data = await httpJson(`${CLAUDE_URL}/ask`, {
        model: s.claudeModel,
        system:
          // Kalimat terakhir mencegah model berpikir dulu, yang membuat jawabannya sampai 4x lebih boros.
          `${system}If the page contains sexually explicit text, do not translate it: answer only {"adult":true}. ` +
          "Answer immediately, without deliberating: a quick natural translation is enough.",
        prompt: user,
      }, {}, 150_000);
    } catch (e) {
      if (e.network) throw new Error("belum jalan, klik Jalankan di panel Stargazer");
      throw e;
    }
    if (data.error) throw new Error(data.error);
    if (data.refused || refusal(data.text)) throw adultError();
    return data.text;
  });

const SAFETY = ["HARASSMENT", "HATE_SPEECH", "SEXUALLY_EXPLICIT", "DANGEROUS_CONTENT"].map((c) => ({
  category: `HARM_CATEGORY_${c}`,
  threshold: "BLOCK_NONE",
}));

async function geminiAsk(s, parts) {
  const data = await httpJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`,
    { contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json" }, safetySettings: SAFETY },
    { "x-goog-api-key": s.geminiKey },
  );
  const cand = data.candidates?.[0];
  const blocked = data.promptFeedback?.blockReason || "";
  if (/SAFETY|PROHIBITED/.test(blocked || cand?.finishReason)) throw adultError();
  if (blocked) throw new Error("diblokir filter keamanan");
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  if (!text) throw new Error(`tidak ada jawaban (${cand?.finishReason || "tanpa alasan"})`);
  return text;
}
const gemini = (texts, lang, s, ctx) =>
  askNumbered(texts, ctx, (part, c) => geminiAsk(s, [{ text: llmPrompt(part, lang, c, s.sourceLang) }]));

const googleCache = new Map();
async function google(texts, lang, s, ctx) {
  const sl = SOURCES[s.sourceLang].google;
  const one = async (raw) => {
    const text = applyGlossary(raw, ctx.glossary);
    const key = `${sl}|${lang}|${text}`;
    if (!googleCache.has(key)) {
      const q = new URLSearchParams({ client: "gtx", sl, tl: lang, dt: "t", q: text });
      const data = await httpJson(`https://translate.googleapis.com/translate_a/single?${q}`, null, {}, 15_000);
      if (googleCache.size > 2000) googleCache.clear();
      googleCache.set(key, (data[0] || []).map((seg) => seg?.[0] || "").join("").trim());
    }
    return googleCache.get(key);
  };
  const out = [];
  for (let i = 0; i < texts.length; i += 6) out.push(...(await Promise.all(texts.slice(i, i + 6).map(one))));
  return out;
}

// Format PFML3 PLaMo 3 Translate. Konteks satu halaman sama di tiap balon, jadi di-cache llama-server.
async function plamo(texts, lang, s, ctx) {
  const TAG = "<|plamo:tag|>";
  const safe = (t) => t.replaceAll("<|plamo:", "");
  const context = safe([...(ctx.prev || []).map((p) => p.ja), ...texts].join("\n"));
  const out = [];
  for (const text of texts) {
    const prompt =
      `${TAG}dataset<|plamo:msg|>translation${TAG}context<|plamo:msg|>${context}` +
      `${TAG}input<|plamo:key|>lang<|plamo:val|>${s.sourceLang}<|plamo:msg|>${safe(applyGlossary(text, ctx.glossary))}` +
      `${TAG}output<|plamo:key|>lang<|plamo:val|>${lang}<|plamo:msg|>`;
    try {
      const data = await httpJson(`${PLAMO_URL}/v1/completions`, {
        prompt, temperature: 0, max_tokens: 256, stop: [TAG, "<|plamo:bos|>"],
      });
      // Nama yang dipasang helper.ps1. Server yang dijalankan sendiri memakai nama lain dan dibiarkan.
      if (data.model !== s.localModel && /^plamo-[\d.]+b$/.test(data.model)) {
        throw new Error("yang jalan bukan model pilihanmu, klik Ganti di panel Stargazer");
      }
      out.push((data.choices?.[0]?.text || "").trim());
    } catch (e) {
      if (e.network) throw new Error("belum jalan, klik Jalankan di panel Stargazer");
      throw e;
    }
  }
  if (!out.some(Boolean)) throw new Error("tidak ada jawaban");
  return out;
}

// ---------- Pemilihan mesin ----------
const customConn = (s) => ({ base: s.customUrl.replace(/\/+$/, ""), key: s.customKey, model: s.customModel });

// Mesin pilihan user dulu, lalu mesin lain yang punya key, Google paling akhir (tanpa key).
// Claude dan mesin lokal (PLaMo, server AI) hanya dipakai kalau dipilih.
function available(s) {
  const fns = { google };
  if (s.deeplKey) fns.deepl = deepl;
  if (s.geminiKey) fns.gemini = gemini;
  if (s.siliconflowKey) {
    fns.siliconflow = chatTexts({ base: SILICONFLOW[s.siliconflowRegion] || SILICONFLOW.com, key: s.siliconflowKey, model: s.siliconflowModel });
  }
  if (s.deepseekKey) fns.deepseek = chatTexts({ base: "https://api.deepseek.com", key: s.deepseekKey, model: s.deepseekModel });
  const chosen = [s.engine, s.adultEngine];
  if (s.engine === "claude") fns.claude = claude;
  if (chosen.includes("plamo")) fns.plamo = plamo;
  if (s.engine === "custom" && !s.customModel) throw new Error("Server AI belum punya nama model. Isi di Pengaturan.");
  if (chosen.includes("custom") && s.customModel) fns.custom = chatTexts(customConn(s));
  return fns;
}

const tidy = (t) => String(t).replace(/([!?！？])\s+(?=[!?！？])/g, "$1").trim();

// Mesin tanpa prompt tidak bisa diminta bergaya santai, jadi kata baku yang paling terasa kaku diganti di sini.
// Dilewati kalau teks aslinya memang sangat formal (pelayan, bangsawan, urusan resmi).
const LITERAL = ["deepl", "google", "plamo"];
const FORMAL = {
  ja: /ござい|いたし|致し|申し上げ|おります|陛下|殿下|閣下|様/,
  ko: /습니다|습니까|십시오|폐하|전하|각하/,
  zh: /您|陛下|殿下|阁下|閣下/,
};
const CASUAL = [
  ["tidak", "nggak"], ["anda", "kamu"], ["saya", "aku"], ["mengapa", "kenapa"],
  ["bagaimana", "gimana"], ["tetapi", "tapi"], ["hanya", "cuma"], ["ingin", "mau"], ["sudah", "udah"], ["telah", "udah"],
  ["saja", "aja"], ["seperti ini", "kayak gini"], ["seperti itu", "kayak gitu"],
].map(([from, to]) => [new RegExp(`\\b${from}\\b(?!-)`, "gi"), to]);
const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

export function relax(text, original, from) {
  if (FORMAL[from].test(original)) return text;
  let out = text.replace(/(^|[.!?]\s+)apakah (\S+)/gi, (_, before, word) => before + capital(word));
  for (const [re, to] of CASUAL) {
    out = out.replace(re, (word, at, all) => {
      if (word.length > 1 && word === word.toUpperCase()) return to.toUpperCase();
      // "Anda" selalu ditulis dengan huruf besar, jadi besar kecilnya dilihat dari letaknya.
      const first = /^anda$/i.test(word) ? /(^|[.!?]\s+)["'“(]*$/.test(all.slice(0, at)) : word[0] !== word[0].toLowerCase();
      return first ? capital(to) : to;
    });
  }
  return out;
}

// Mengembalikan { out, engine, errors, cast, adult }: engine = id mesin yang akhirnya dipakai, cast = karakter baru
// (null kalau mesinnya tidak bisa mencatat), adult = penyedia menolak karena isinya dewasa.
export async function translateTexts(texts, lang, settings, ctx = {}) {
  if (!texts.length) return { out: [], engine: settings.engine };
  const s = { ...DEFAULTS, ...settings };
  const fns = available(s);
  const order = [s.engine, "deepl", "gemini", "siliconflow", "deepseek", "google"];
  // Mesin pilihan yang belum punya key dilewati; sebabnya ikut ditampilkan di halaman.
  const errors = fns[s.engine] ? [] : [`${NAMES[s.engine]}: API key belum dipasang`];
  const tried = new Set();
  let adult = !!s.adult;
  let refused = false;
  while (order.length) {
    const id = order.shift();
    if (!fns[id] || tried.has(id) || (adult && NO_ADULT.includes(id))) continue;
    tried.add(id);
    const cast = [];
    try {
      let out = await fns[id](texts, lang, s, { ...ctx, learn: ctx.learn ? cast : null });
      if (out.length !== texts.length) throw new Error("jumlah terjemahan tidak cocok");
      out = out.map(tidy);
      if (lang === "id" && LITERAL.includes(id)) out = out.map((t, i) => relax(t, texts[i], s.sourceLang));
      return { out, engine: id, errors, cast: LITERAL.includes(id) ? null : cast, adult: refused };
    } catch (e) {
      errors.push(`${NAMES[id]}: ${e.message}`);
      if (e.code === "ADULT") {
        adult = refused = true; // penyedia lain dengan aturan serupa dilewati
        order.unshift(s.adultEngine);
      }
    }
  }
  throw Object.assign(new Error(`Semua penerjemah gagal. ${errors.join("; ")}`), { adult: refused });
}

// ---------- Mode gambar: AI membaca teks langsung dari gambar, tanpa OCR ----------
export const visionReady = (s) =>
  !!s.vision && ((s.engine === "gemini" && !!s.geminiKey) || (s.engine === "custom" && !!s.customModel));

const visionAsk = (name) =>
  `For each number return {"ja": the ${name} text exactly as written, "tr": the translation}. ` +
  `If a box holds no readable ${name} text, use {"ja": "", "tr": ""}. Return only a JSON object keyed by number.`;

// page = { b64, boxes: [[x0, y0, x1, y1] 0..1] }, crops = [b64] (satu JPEG per balon)
export async function translateVision({ page, crops }, lang, settings, ctx = {}) {
  const s = { ...DEFAULTS, ...settings };
  const intro = task(lang, s.sourceLang) + styleRules(lang, s.sourceLang) + contextBlock(null, ctx);
  const ask = visionAsk(SOURCES[s.sourceLang].name);
  const n = page.boxes.length;
  const rows = [];
  let cast = [];
  if (s.engine === "gemini") {
    const boxes = page.boxes.map(([x0, y0, x1, y1], i) => `${i + 1}: [${[y0, x0, y1, x1].map((v) => Math.round(v * 1000)).join(", ")}]`);
    const answer = await geminiAsk(s, [
      { inlineData: { mimeType: "image/jpeg", data: page.b64 } },
      { text: `${intro}Text boxes in reading order as [ymin, xmin, ymax, xmax] on a 0-1000 scale:\n${boxes.join("\n")}\n${ask} ${learnRule(lang, ctx)}` },
    ]);
    rows.push(...parseNumbered(answer, n));
    if (ctx.learn) cast = castIn(answer, rows.map((r) => String(r?.ja || "")));
  } else {
    // Model lokal kecil lebih akurat dengan potongan per balon daripada satu halaman penuh.
    for (let i = 0; i < n; i += 6) {
      const part = crops.slice(i, i + 6);
      const text = await chat(customConn(s), [
        { type: "text", text: `${intro}The ${part.length} images are speech balloons in reading order, numbered from 1. ${ask}` },
        ...part.map((b64) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } })),
      ]);
      rows.push(...parseNumbered(text, part.length));
    }
  }
  if (!rows.some((r) => r?.ja)) throw new Error(`${NAMES[s.engine]}: tidak ada teks yang terbaca dari gambar`);
  return { originals: rows.map((r) => String(r?.ja || "")), out: rows.map((r) => tidy(r?.tr || "")), engine: s.engine, cast };
}

export async function listModels({ customUrl, customKey }) {
  const { base, key } = customConn({ customUrl, customKey, customModel: "" });
  const data = await httpJson(`${base}/models`, null, key ? { Authorization: `Bearer ${key}` } : {}, 8000);
  return (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
}
