"""Stargazer server: deteksi balon & teks, OCR Jepang, hapus teks asli (inpainting), terjemahkan.

Alur per gambar:
  1. RT-DETR-v2 (ogkalu/comic-text-and-bubble-detector): balon, teks dalam balon, teks di luar balon.
  2. manga-ocr membaca tiap kotak teks.
  3. LaMa (versi manga) menghapus teks asli -> dikirim sebagai tambalan gambar kecil.
  4. Terjemahan satu halaman sekaligus dengan penerjemah pilihan user (DeepL, Gemini, SiliconFlow, DeepSeek),
     lalu penerjemah lain yang punya key, dan Google Translate sebagai cadangan terakhir (tanpa key).

Dijalankan oleh helper.ps1 lewat tombol di extension.
"""

import base64
import io
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from PIL import Image

HOST = "127.0.0.1"
PORT = 5566
MAX_BODY = 40 * 1024 * 1024
DETECT_CONF = 0.3
DET_REPO = "ogkalu/comic-text-and-bubble-detector"
LAMA_URL = "https://github.com/Sanster/models/releases/download/AnimeMangaInpainting/anime-manga-big-lama.pt"
MODELS_DIR = os.path.join(os.environ.get("STARGAZER_DATA") or os.path.dirname(os.path.abspath(__file__)), "models")
LAMA_PATH = os.path.join(MODELS_DIR, "anime-manga-big-lama.pt")
LAMA_MAX_SIDE = 384  # area teks diperkecil dulu untuk LaMa: ~2x lebih cepat di CPU, sedikit lebih lembut
OCR_BATCH = 16  # potongan teks per sekali jalan OCR
LANG_NAMES = {"id": "Indonesian (Bahasa Indonesia)", "en": "English"}

print("Memuat model (pertama kali akan mengunduh ~900 MB)...", flush=True)
import torch  # noqa: E402
from manga_ocr import MangaOcr  # noqa: E402
from manga_ocr.ocr import post_process as ocr_post  # noqa: E402
from transformers import AutoImageProcessor, AutoModelForObjectDetection  # noqa: E402

os.makedirs(MODELS_DIR, exist_ok=True)
if not os.path.exists(LAMA_PATH):
    print("Mengunduh model LaMa (~200 MB)...", flush=True)
    urllib.request.urlretrieve(LAMA_URL, LAMA_PATH + ".part")
    os.replace(LAMA_PATH + ".part", LAMA_PATH)

processor = AutoImageProcessor.from_pretrained(DET_REPO)
detector = AutoModelForObjectDetection.from_pretrained(DET_REPO).eval()
LABELS = detector.config.id2label  # 0 bubble, 1 text_bubble, 2 text_free
lama = torch.jit.load(LAMA_PATH, map_location="cpu").eval()
mocr = MangaOcr()
model_lock = threading.Lock()  # model tidak dijamin thread-safe
print("Model siap.", flush=True)

NO_WORDS = re.compile(r"^[\s\W．。、・…‥ー〜～！？!?「」『』（）()]*$")
DOTS = re.compile(r"[．.・…‥]{2,}")  # manga-ocr menulis elipsis sebagai "．．．"
SPACED_MARKS = re.compile(r"([!?！？])\s+(?=[!?！？])")
google_cache = {}


class TranslateError(Exception):
    pass


# ---------------------------------------------------------------- geometri

def area(b):
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def intersection(a, b):
    return area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))


def clamp_box(b, W, H):
    return (max(0.0, b[0]), max(0.0, b[1]), min(float(W), b[2]), min(float(H), b[3]))


def inset(b, f):
    mx, my = (b[2] - b[0]) * f, (b[3] - b[1]) * f
    return (b[0] + mx, b[1] + my, b[2] - mx, b[3] - my)


def plan_tiles(w, h):
    """Gambar sangat panjang (webtoon) dipotong jadi tile tumpang-tindih; deteksi dimiliki tile yang intinya memuat titik tengahnya."""
    if h <= w * 2:
        return [(0, h, 0, h)]
    tile_h, overlap = round(w * 1.5), round(w * 0.3)
    tiles, y = [], 0
    while True:
        th = min(tile_h, h - y)
        tiles.append((y, th))
        if y + th >= h:
            break
        y += tile_h - overlap
    return [
        (y, th, 0 if i == 0 else y + overlap / 2, h if i == len(tiles) - 1 else y + th - overlap / 2)
        for i, (y, th) in enumerate(tiles)
    ]


# ---------------------------------------------------------------- deteksi

def detect(img):
    W, H = img.size
    bubbles, texts = [], []
    for y, th, core_top, core_bottom in plan_tiles(W, H):
        tile = img.crop((0, y, W, y + th))
        with model_lock, torch.inference_mode():
            out = detector(**processor(images=tile, return_tensors="pt"))
            res = processor.post_process_object_detection(out, target_sizes=[(th, W)], threshold=DETECT_CONF)[0]
        for label, box, score in zip(res["labels"].tolist(), res["boxes"].tolist(), res["scores"].tolist()):
            b = clamp_box((box[0], box[1] + y, box[2], box[3] + y), W, H)
            if area(b) < 64 or not core_top <= (b[1] + b[3]) / 2 < core_bottom:
                continue
            name = LABELS[label]
            if name == "bubble":
                bubbles.append((b, "", score))
            else:
                texts.append((b, "free" if name == "text_free" else "bubble", score))
    return dedupe(bubbles, texts)


def dedupe(bubbles, texts):
    """Detektor bisa memberi satu teks dua kali: sebagai teks balon dan teks bebas, atau beserta bingkainya.

    Tanpa disaring, kalimatnya diterjemahkan dua kali dan bertumpuk. Masukan: (kotak, jenis, skor)."""
    def cover(a, b):
        return intersection(a, b) / (min(area(a), area(b)) or 1)

    def iou(a, b):
        both = intersection(a, b)
        return both / (area(a) + area(b) - both or 1)

    def best(found, same):
        kept = []
        for box, kind, _ in sorted(found, key=lambda d: -d[2]):
            if not any(same(k[0], box) for k in kept):
                kept.append((box, kind))
        return kept

    frames = [k[0] for k in best(bubbles, lambda a, b: iou(a, b) > 0.6)]
    # "Teks" seluas bingkainya dibuang bila teks di dalamnya juga ditemukan, supaya garis bingkai tidak ikut terhapus.
    framed = [any(iou(f, t[0]) > 0.8 for f in frames) for t in texts]
    inner = [t for t, fr in zip(texts, framed) if not fr]
    real = [t for t, fr in zip(texts, framed) if not fr or not any(cover(o[0], t[0]) > 0.8 for o in inner)]

    # "Teks bebas" yang ternyata di dalam balon atau bingkai narasi diperlakukan sebagai isi balon itu.
    def in_frame(box):
        return any(intersection(f, box) > 0.9 * area(box) and area(f) < 4 * area(box) for f in frames)

    return frames, [(box, "bubble" if in_frame(box) else kind) for box, kind in best(real, lambda a, b: cover(a, b) > 0.5)]


def group_units(bubbles, texts, W, H):
    """Gabungkan kotak teks ke balonnya. Satu unit = satu terjemahan."""
    in_bubble, units = {}, []
    for box, kind in texts:
        best, best_ov = None, 0.5
        if kind == "bubble":
            for i, bb in enumerate(bubbles):
                ov = intersection(box, bb) / (area(box) or 1)
                if ov > best_ov:
                    best, best_ov = i, ov
        if best is not None:
            in_bubble.setdefault(best, []).append(box)
            continue
        x0, y0, x1, y1 = box
        if kind == "free" and (y1 - y0) > 2.5 * (x1 - x0):
            # Teks vertikal sempit: lebarkan supaya terjemahan horizontal muat.
            cx, half = (x0 + x1) / 2, (y1 - y0) / 5
            box = (cx - half, y0, cx + half, y1)
        elif kind == "bubble":
            mx, my = (x1 - x0) * 0.1, (y1 - y0) * 0.1
            box = (x0 - mx, y0 - my, x1 + mx, y1 + my)
        units.append({"texts": [(x0, y0, x1, y1)], "area": clamp_box(box, W, H), "kind": kind})
    for i, tbs in in_bubble.items():
        x0, y0, x1, y1 = bubbles[i]
        m = 0.06 * min(x1 - x0, y1 - y0)
        inner = (x0 + m, y0 + m, x1 - m, y1 - m)  # bagian dalam balon, tanpa garis tepinya
        # Dalam satu balon, kolom teks Jepang dibaca dari kanan ke kiri.
        units.append({
            "texts": sorted(tbs, key=lambda b: -b[2]),
            "area": inner,
            "bubble": inner,
            "kind": "bubble",
        })
    return units


def reading_order(units, H):
    row = H / 12 if H < 4000 else 300  # webtoon: baris tetap supaya urutan tetap atas-ke-bawah
    units.sort(key=lambda u: (round(u["area"][1] / row), -u["area"][2]))


# ---------------------------------------------------------------- OCR

def ocr_batch(crops):
    """Sama dengan mocr(crop) per potongan, tapi beberapa potongan sekaligus (lebih cepat di CPU)."""
    out = []
    for i in range(0, len(crops), OCR_BATCH):
        chunk = [c.convert("L").convert("RGB") for c in crops[i:i + OCR_BATCH]]
        with model_lock, torch.inference_mode():
            x = mocr.processor(chunk, return_tensors="pt").pixel_values
            ids = mocr.model.generate(x.to(mocr.model.device), max_length=300).cpu()
        out += [ocr_post(mocr.tokenizer.decode(t, skip_special_tokens=True)) for t in ids]
    return out


def ocr_units(img, units):
    crops = [
        img.crop((int(max(0, x0 - 4)), int(max(0, y0 - 4)), int(x1 + 4), int(y1 + 4)))
        for u in units for x0, y0, x1, y1 in u["texts"]
    ]
    texts = iter(ocr_batch(crops))
    kept = []
    for u in units:
        parts = [DOTS.sub("…", next(texts)).strip() for _ in u["texts"]]
        text = "".join(parts)
        if not text or NO_WORDS.match(text) or (u["kind"] == "free" and len(text) < 2):
            continue
        u["original"] = text
        kept.append(u)
    return kept


# ---------------------------------------------------------------- inpainting

def run_lama(rgb, mask):
    """rgb: HxWx3 uint8, mask: HxW bool -> HxWx3 uint8."""
    h, w = mask.shape
    scale = min(1.0, LAMA_MAX_SIDE / max(h, w))
    img_t, mask_t = Image.fromarray(rgb), Image.fromarray(mask.astype(np.uint8) * 255)
    if scale < 1:
        size = (max(8, int(w * scale)), max(8, int(h * scale)))
        img_t, mask_t = img_t.resize(size, Image.BICUBIC), mask_t.resize(size, Image.NEAREST)
    a, m = np.asarray(img_t), np.asarray(mask_t) > 127
    sh, sw = m.shape
    ph, pw = (8 - sh % 8) % 8, (8 - sw % 8) % 8
    a = np.pad(a, ((0, ph), (0, pw), (0, 0)), mode="symmetric")
    m = np.pad(m, ((0, ph), (0, pw)), mode="symmetric")
    it = torch.from_numpy(a.copy()).permute(2, 0, 1)[None].float() / 255
    mt = torch.from_numpy(m.astype(np.float32))[None, None]
    with model_lock, torch.inference_mode():
        out = lama(it, mt)
    out = (out[0].permute(1, 2, 0).numpy() * 255).clip(0, 255).astype(np.uint8)[:sh, :sw]
    if scale < 1:
        out = np.asarray(Image.fromarray(out).resize((w, h), Image.BICUBIC))
    return out


def flat_fill(arr, box, clip=None, ring=6):
    """Warna latar bila cincin piksel di sekeliling kotak teks polos (balon biasa); None bila bertekstur.

    clip: bagian dalam balon; cincin dipotong ke area ini supaya garis tepi balon tidak ikut dihitung."""
    H, W = arr.shape[:2]
    x0, y0, x1, y1 = box
    ox0, oy0, ox1, oy1 = max(0, x0 - ring), max(0, y0 - ring), min(W, x1 + ring), min(H, y1 + ring)
    keep = np.ones((oy1 - oy0, ox1 - ox0), bool)
    keep[y0 - oy0:y1 - oy0, x0 - ox0:x1 - ox0] = False
    if clip is not None:
        ys, xs = np.mgrid[oy0:oy1, ox0:ox1]
        keep &= (xs >= clip[0]) & (xs < clip[2]) & (ys >= clip[1]) & (ys < clip[3])
    pixels = arr[oy0:oy1, ox0:ox1][keep].astype(np.float32)
    if len(pixels) < 20:
        return None
    bg = np.median(pixels, axis=0)
    # Toleransi noise JPEG: hampir semua piksel cincin harus dekat warna latar.
    if np.mean(np.abs(pixels - bg).max(axis=1) > 40) > 0.02:
        return None
    return bg.astype(np.uint8)


def clean(img, units):
    """Hapus teks asli per kotak teks. Mengembalikan (array gambar bersih, daftar tambalan).

    Kotak diproses berurutan di atas array yang sama, jadi tambalan yang tumpang-tindih tetap konsisten
    (tambalan belakangan sudah memuat hasil tambalan sebelumnya)."""
    arr = np.asarray(img).copy()
    H, W = arr.shape[:2]
    patches = []
    for rid, u in enumerate(units, 1):
        for x0, y0, x1, y1 in u["texts"]:
            bx0, by0 = int(max(0, x0 - 4)), int(max(0, y0 - 4))
            bx1, by1 = int(min(W, x1 + 4)), int(min(H, y1 + 4))
            # Yang diisi hanya bagian dalam balon, supaya garis tepinya tetap utuh.
            fx0, fy0, fx1, fy1 = bx0, by0, bx1, by1
            if u.get("bubble"):
                c = u["bubble"]
                fx0, fy0 = max(fx0, int(c[0])), max(fy0, int(c[1]))
                fx1, fy1 = min(fx1, int(c[2])), min(fy1, int(c[3]))
            m = int(min(64, max(16, 0.25 * max(bx1 - bx0, by1 - by0))))  # konteks di sekitar teks untuk LaMa
            cx0, cy0, cx1, cy1 = max(0, bx0 - m), max(0, by0 - m), min(W, bx1 + m), min(H, by1 + m)
            sub = arr[cy0:cy1, cx0:cx1]
            mask = np.zeros(sub.shape[:2], bool)
            mask[fy0 - cy0:fy1 - cy0, fx0 - cx0:fx1 - cx0] = True
            fill = flat_fill(arr, (bx0, by0, bx1, by1), u.get("bubble"))
            if fill is not None:
                # Latar polos: cukup diisi warnanya (jauh lebih cepat dari LaMa).
                arr[fy0:fy1, fx0:fx1] = fill
            else:
                arr[cy0:cy1, cx0:cx1] = np.where(mask[..., None], run_lama(sub, mask), sub)
            buf = io.BytesIO()
            Image.fromarray(arr[by0:by1, bx0:bx1]).save(buf, "WEBP", quality=92)
            patches.append({
                "rid": rid,  # tambalan ini milik teks ke-berapa
                "x": bx0 / W, "y": by0 / H, "w": (bx1 - bx0) / W, "h": (by1 - by0) / H,
                "src": "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii"),
            })
    return arr, patches


def tone(arr, box):
    """Latar di belakang terjemahan. busy = raster atau gambar: teksnya butuh alas supaya terbaca."""
    x0, y0, x1, y1 = (int(v) for v in inset(box, 0.2))
    region = arr[y0:max(y1, y0 + 1), x0:max(x1, x0 + 1)]
    if region.size == 0:
        return {"dark": False, "busy": False}
    busy = float(region.mean(axis=2).std()) > 30
    return {"dark": float(region.mean()) < (80 if busy else 110), "busy": busy}  # raster abu-abu: huruf hitam di alas putih


# ---------------------------------------------------------------- terjemahan

def http_json(url, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "Mozilla/5.0", **(headers or {})})
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        raise TranslateError(f"HTTP {e.code}: {detail}") from None
    except (urllib.error.URLError, TimeoutError) as e:
        raise TranslateError(f"jaringan: {e}") from None


def translate_deepl(texts, lang, key):
    host = "api-free.deepl.com" if key.endswith(":fx") else "api.deepl.com"
    try:
        data = http_json(
            f"https://{host}/v2/translate",
            {
                "text": texts,
                "source_lang": "JA",
                "target_lang": "ID" if lang == "id" else "EN-US",
                "formality": "prefer_less",  # gaya santai bila bahasa tujuannya mendukung
                # Seluruh teks halaman sebagai konteks (tidak dihitung kuota).
                "context": "Dialog satu halaman manga:\n" + "\n".join(texts),
            },
            {"Authorization": f"DeepL-Auth-Key {key}"},
        )
    except TranslateError as e:
        msg = str(e)
        if msg.startswith("HTTP 456"):
            raise TranslateError("kuota bulanan DeepL habis") from None
        if msg.startswith("HTTP 403"):
            raise TranslateError("API key DeepL tidak valid") from None
        raise
    return [t["text"] for t in data["translations"]]


GEMINI_SAFETY = [
    {"category": c, "threshold": "BLOCK_NONE"}
    for c in ("HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH",
              "HARM_CATEGORY_SEXUALLY_EXPLICIT", "HARM_CATEGORY_DANGEROUS_CONTENT")
]


STYLE = {
    "id": (
        "Write the way a good Indonesian scanlation team does: everyday spoken Indonesian, not textbook Indonesian. "
        "Use aku/kamu (or kau, gue/lo for rough or slangy characters), \"nggak\" instead of \"tidak\" in casual speech, "
        "and particles like sih, kok, dong, deh, ya, lho, kan where a native speaker would use them. "
        "Use \"Anda\" and formal wording only for genuinely formal speech. "
    ),
    "en": "Write the way a good English scanlation team does: natural, idiomatic spoken English with contractions. ",
}


def llm_prompt(texts, lang):
    target = LANG_NAMES[lang]
    return (
        f"You are translating one page of a Japanese manga into {target}. "
        "The JSON array below holds the page's text in reading order, one entry per speech balloon or caption. "
        "It comes from OCR, so it may contain small reading errors; infer the intended meaning from context. "
        "Translate the meaning and the feeling, not word by word: rephrase freely so each line sounds like something "
        "a real person would say in that scene, matching each speaker's personality and mood. "
        + STYLE[lang]
        + "Keep character names and Japanese honorifics (-san, -kun, -chan, senpai). Keep each line about as short as "
        "the original so it fits its balloon. Sound effects become short sound words. No notes or explanations.\n"
        f"Return JSON: an array of exactly {len(texts)} strings, in the same order.\n\n"
        + json.dumps(texts, ensure_ascii=False)
    )


def parse_llm_list(text, n, name):
    """Ambil array terjemahan dari jawaban LLM (boleh terbungkus objek, blok kode, atau <think>)."""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
    start = min((i for i in (text.find("["), text.find("{")) if i >= 0), default=-1)
    end = max(text.rfind("]"), text.rfind("}"))
    try:
        out = json.loads(text[start:end + 1]) if start >= 0 else None
    except ValueError:
        out = None
    if isinstance(out, dict):
        out = next((v for v in out.values() if isinstance(v, list)), None)
    if not isinstance(out, list):
        raise TranslateError(f"jawaban {name} bukan JSON")
    if len(out) != n:
        raise TranslateError(f"jumlah terjemahan {name} tidak cocok")
    return [str(t) for t in out]


def translate_openai(texts, lang, name, url, key, model):
    """Penyedia yang kompatibel dengan OpenAI Chat Completions (SiliconFlow, DeepSeek)."""
    body = {
        "model": model,
        "messages": [{"role": "user", "content": llm_prompt(texts, lang)}],
        "temperature": 0.4,
        "stream": False,
    }
    if name == "DeepSeek":
        body["response_format"] = {"type": "json_object"}
        body["messages"][0]["content"] += '\n\nAnswer as {"translations": [...]}.'
    if "qwen3" in model.lower():
        body["enable_thinking"] = False  # mode berpikir Qwen3 lambat dan tidak perlu untuk terjemahan
    try:
        data = http_json(url, body, {"Authorization": f"Bearer {key}"}, timeout=120)
    except TranslateError as e:
        if str(e).startswith(("HTTP 401", "HTTP 403")):
            raise TranslateError(f"API key {name} tidak valid") from None
        if str(e).startswith("HTTP 402"):
            raise TranslateError(f"saldo {name} habis") from None
        raise
    msg = ((data.get("choices") or [{}])[0]).get("message") or {}
    if not msg.get("content"):
        raise TranslateError(f"{name} tidak menjawab")
    return parse_llm_list(msg["content"], len(texts), name)


SILICONFLOW_URLS = {
    "com": "https://api.siliconflow.com/v1/chat/completions",
    "cn": "https://api.siliconflow.cn/v1/chat/completions",
}


def translate_gemini(texts, lang, key, model):
    prompt = llm_prompt(texts, lang)
    data = http_json(
        f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model)}:generateContent",
        {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": {"type": "ARRAY", "items": {"type": "STRING"}},
            },
            "safetySettings": GEMINI_SAFETY,
        },
        {"x-goog-api-key": key},
        timeout=120,
    )
    if data.get("promptFeedback", {}).get("blockReason"):
        raise TranslateError("diblokir filter keamanan Gemini")
    cand = (data.get("candidates") or [{}])[0]
    text = "".join(p.get("text", "") for p in cand.get("content", {}).get("parts", []) if not p.get("thought"))
    if not text:
        raise TranslateError(f"Gemini tidak menjawab ({cand.get('finishReason', 'tanpa alasan')})")
    try:
        out = json.loads(text)
    except ValueError:
        raise TranslateError("jawaban Gemini bukan JSON") from None
    if not isinstance(out, list) or len(out) != len(texts):
        raise TranslateError("jumlah terjemahan Gemini tidak cocok")
    return [str(t) for t in out]


def translate_google(texts, lang):
    def one(text):
        key = (lang, text)
        if key not in google_cache:
            q = urllib.parse.urlencode({"client": "gtx", "sl": "ja", "tl": lang, "dt": "t", "q": text})
            data = http_json(f"https://translate.googleapis.com/translate_a/single?{q}", timeout=15)
            google_cache[key] = "".join(seg[0] for seg in data[0] if seg and seg[0]).strip()
        return google_cache[key]

    with ThreadPoolExecutor(max_workers=6) as pool:
        return list(pool.map(one, texts))


PLAMO_URL = "http://127.0.0.1:5567"  # llama-server, dinyalakan helper.ps1
PLAMO_TAG = "<|plamo:tag|>"


def plamo_prompt(text, lang, context):
    """Format PFML3 PLaMo 3 Translate. Konteks satu halaman sama di tiap balon, jadi di-cache llama-server."""
    return (
        f"{PLAMO_TAG}dataset<|plamo:msg|>translation"
        f"{PLAMO_TAG}context<|plamo:msg|>{context}"
        f"{PLAMO_TAG}input<|plamo:key|>lang<|plamo:val|>ja<|plamo:msg|>{text}"
        f"{PLAMO_TAG}output<|plamo:key|>lang<|plamo:val|>{lang}<|plamo:msg|>"
    )


def translate_plamo(texts, lang):
    context = "\n".join(t.replace("<|plamo:", "") for t in texts)
    out = []
    for text in texts:
        body = {
            "prompt": plamo_prompt(text.replace("<|plamo:", ""), lang, context),
            "temperature": 0,
            "max_tokens": 256,
            "stop": [PLAMO_TAG, "<|plamo:bos|>"],
        }
        try:
            data = http_json(f"{PLAMO_URL}/v1/completions", body, timeout=120)
        except TranslateError as e:
            if str(e).startswith("jaringan"):
                raise TranslateError("PLaMo lokal belum jalan, klik Jalankan di panel Stargazer") from None
            raise
        out.append(((data.get("choices") or [{}])[0]).get("text", "").strip())
    if not any(out):
        raise TranslateError("PLaMo tidak menjawab")
    return out


ENGINES = ("deepl", "gemini", "siliconflow", "deepseek", "plamo", "google")


def translate(texts, lang, opts):
    """Penerjemah pilihan user dulu, lalu penerjemah lain yang punya key, Google paling akhir.

    Mengembalikan (terjemahan, nama mesin)."""
    if not texts:
        return [], ""
    available = {"google": ("Google", lambda: translate_google(texts, lang))}
    if opts["deepl_key"]:
        available["deepl"] = ("DeepL", lambda: translate_deepl(texts, lang, opts["deepl_key"]))
    if opts["gemini_key"]:
        available["gemini"] = ("Gemini", lambda: translate_gemini(texts, lang, opts["gemini_key"], opts["gemini_model"]))
    if opts["siliconflow_key"]:
        available["siliconflow"] = ("SiliconFlow", lambda: translate_openai(
            texts, lang, "SiliconFlow", SILICONFLOW_URLS[opts["siliconflow_region"]],
            opts["siliconflow_key"], opts["siliconflow_model"]))
    if opts["deepseek_key"]:
        available["deepseek"] = ("DeepSeek", lambda: translate_openai(
            texts, lang, "DeepSeek", "https://api.deepseek.com/chat/completions",
            opts["deepseek_key"], opts["deepseek_model"]))
    if opts["engine"] == "plamo":  # model lokal hanya dipakai kalau dipilih
        available["plamo"] = ("PLaMo", lambda: translate_plamo(texts, lang))
    order = [opts["engine"]] + [e for e in ENGINES if e not in (opts["engine"], "google")] + ["google"]
    engines = [available[e] for e in dict.fromkeys(order) if e in available]
    errors = []
    for name, fn in engines:
        try:
            return [SPACED_MARKS.sub(r"\1", t).strip() for t in fn()], name
        except Exception as e:  # noqa: BLE001 - jawaban aneh/putus koneksi pun harus jatuh ke mesin berikutnya
            if not isinstance(e, TranslateError):
                e = f"{type(e).__name__}: {e}"
            errors.append(f"{name}: {e}")
            print(f"[stargazer] {name} gagal: {e}", file=sys.stderr, flush=True)
    raise TranslateError("; ".join(errors))


# ---------------------------------------------------------------- pipeline

def process(data, lang, opts):
    img = Image.open(io.BytesIO(data)).convert("RGB")
    W, H = img.size
    t0 = time.perf_counter()
    bubbles, texts = detect(img)
    t1 = time.perf_counter()
    units = ocr_units(img, group_units(bubbles, texts, W, H))
    reading_order(units, H)
    t2 = time.perf_counter()
    # Hapus teks tidak butuh hasil terjemahan: jalankan bersamaan.
    with ThreadPoolExecutor(max_workers=1) as pool:
        fut = pool.submit(translate, [u["original"] for u in units], lang, opts)
        arr, patches = clean(img, units)
        t3 = time.perf_counter()
        translations, engine = fut.result()
    t4 = time.perf_counter()
    print(f"[stargazer] {W}x{H}: deteksi {t1 - t0:.1f}s, OCR {t2 - t1:.1f}s, hapus teks {t3 - t2:.1f}s, "
          f"{engine} selesai +{t4 - t3:.1f}s, total {t4 - t0:.1f}s, {len(units)} teks", file=sys.stderr, flush=True)

    regions = []
    for u, tr in zip(units, translations):
        if not tr:
            continue
        x0, y0, x1, y1 = u["area"]
        regions.append({
            "x": x0 / W, "y": y0 / H, "w": (x1 - x0) / W, "h": (y1 - y0) / H,
            "original": u["original"],
            "translation": tr,
            "kind": u["kind"],
            **tone(arr, u["area"]),
        })
    return {"regions": regions, "patches": patches, "engine": engine}


def rel(box, W, H):
    x0, y0, x1, y1 = box
    return {"x": x0 / W, "y": y0 / H, "w": (x1 - x0) / W, "h": (y1 - y0) / H}


def analyze(data):
    """Tanpa terjemahan (dikerjakan extension). Teks dikirim dulu supaya bisa diterjemahkan selagi teks asli dihapus."""
    img = Image.open(io.BytesIO(data)).convert("RGB")
    W, H = img.size
    bubbles, texts = detect(img)
    units = ocr_units(img, group_units(bubbles, texts, W, H))
    reading_order(units, H)
    yield {"regions": [
        {"id": i, **rel(u["area"], W, H), "original": u["original"], "kind": u["kind"]} for i, u in enumerate(units, 1)
    ]}
    arr, patches = clean(img, units)
    yield {"patches": patches, "tones": {i: tone(arr, u["area"]) for i, u in enumerate(units, 1)}}


def read_box(data, q):
    """Satu kotak dari editor: baca teksnya (bila diminta) dan hapus dari gambar."""
    img = Image.open(io.BytesIO(data)).convert("RGB")
    W, H = img.size
    x, y, w, h = (float(q[k][0]) for k in "xywh")
    box = clamp_box((x * W, y * H, (x + w) * W, (y + h) * H), W, H)
    if area(box) < 16:
        raise ValueError("kotak terlalu kecil")
    unit = group_units([], [(box, "free" if q["kind"][0] == "free" else "bubble")], W, H)[0]
    original = ""
    if q["read"][0] == "1":
        x0, y0, x1, y1 = box
        crop = img.crop((int(max(0, x0 - 4)), int(max(0, y0 - 4)), int(x1 + 4), int(y1 + 4)))
        original = DOTS.sub("…", ocr_batch([crop])[0]).strip()
    arr, patches = clean(img, [unit])
    return {"original": original, "patches": patches, **tone(arr, unit["area"]), "place": rel(unit["area"], W, H)}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _stream(self, parts):
        """Satu baris JSON per bagian. Kegagalan di tengah jalan dikirim sebagai baris {"error": ...}."""
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.end_headers()
        try:
            for part in parts:
                self.wfile.write(json.dumps(part, ensure_ascii=False).encode("utf-8") + b"\n")
        except ConnectionError:
            pass  # extension menutup koneksi (tab ditutup)
        except Exception as e:  # noqa: BLE001
            self.wfile.write(json.dumps({"error": f"Server error: {e}"}).encode("utf-8") + b"\n")

    def _origin_ok(self):
        # Tolak request dari halaman web biasa; hanya extension (atau tanpa Origin, mis. curl).
        origin = self.headers.get("Origin")
        return origin is None or origin.startswith(("chrome-extension://", "moz-extension://"))

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        if url.path not in ("/translate", "/analyze", "/box"):
            return self._send(404, {"error": "not found"})
        if not self._origin_ok():
            return self._send(403, {"error": "origin ditolak"})
        lang = urllib.parse.parse_qs(url.query).get("lang", ["id"])[0]
        if lang not in LANG_NAMES:
            return self._send(400, {"error": "bahasa tidak didukung"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if not 0 < length <= MAX_BODY:
            return self._send(413, {"error": "ukuran gambar tidak valid"})
        data = self.rfile.read(length)
        if url.path == "/analyze":
            return self._stream(analyze(data))
        if url.path == "/box":
            try:
                return self._send(200, read_box(data, urllib.parse.parse_qs(url.query)))
            except (KeyError, ValueError, Image.UnidentifiedImageError) as e:
                return self._send(400, {"error": f"permintaan tidak valid: {e}"})
            except Exception as e:  # noqa: BLE001
                return self._send(500, {"code": "SERVER", "error": f"Server error: {e}"})
        h = lambda name, default="": (self.headers.get(name) or "").strip() or default  # noqa: E731
        opts = {
            "engine": h("X-Engine", "deepl"),
            "deepl_key": h("X-DeepL-Key"),
            "gemini_key": h("X-Gemini-Key"),
            "gemini_model": h("X-Gemini-Model", "gemini-flash-latest"),
            "siliconflow_key": h("X-SiliconFlow-Key"),
            "siliconflow_model": h("X-SiliconFlow-Model", "Qwen/Qwen3-8B"),
            "siliconflow_region": h("X-SiliconFlow-Region", "com"),
            "deepseek_key": h("X-DeepSeek-Key"),
            "deepseek_model": h("X-DeepSeek-Model", "deepseek-flash"),
        }
        if opts["engine"] not in ENGINES or opts["siliconflow_region"] not in SILICONFLOW_URLS:
            return self._send(400, {"error": "pengaturan penerjemah tidak valid"})
        try:
            result = process(data, lang, opts)
        except Image.UnidentifiedImageError:
            return self._send(400, {"code": "DECODE", "error": "Format gambar tidak didukung."})
        except TranslateError as e:
            return self._send(502, {"code": "TRANSLATE", "error": f"Semua penerjemah gagal. {e}"})
        except Exception as e:
            return self._send(500, {"code": "SERVER", "error": f"Server error: {e}"})
        self._send(200, result)

    def log_message(self, fmt, *args):
        sys.stderr.write("[stargazer] " + fmt % args + "\n")


if __name__ == "__main__":
    print(f"Stargazer server jalan di http://{HOST}:{PORT}  (Ctrl+C untuk berhenti)", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
