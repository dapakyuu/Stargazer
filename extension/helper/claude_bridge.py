"""Jembatan Stargazer ke Claude, memakai CLI Claude Code dan login pemilik komputer ini.

Pemakaiannya memotong batas paket Claude pemiliknya. Hanya untuk pemakaian pribadi: jangan dibuka ke jaringan
dan jangan dibagikan ke orang lain. Jembatan ini tidak pernah membaca atau menyimpan token login; CLI yang mengurusnya.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
PORT = int(os.environ.get("CLAUDE_BRIDGE_PORT", 5568))
MODELS = ("haiku", "sonnet")
MAX_BODY = 200_000
TIMEOUT = 120
slots = threading.BoundedSemaphore(2)

# Folder kosong, supaya tidak ada CLAUDE.md atau proyek yang ikut terbaca.
WORKDIR = Path(tempfile.gettempdir()) / "stargazer-claude"


def find_claude():
    exe = shutil.which("claude.exe" if os.name == "nt" else "claude")
    home = Path.home() / ".local" / "bin" / ("claude.exe" if os.name == "nt" else "claude")
    return exe or (str(home) if home.exists() else None)


def clean_env():
    """Tanpa API key, supaya yang dipakai pasti login paket, bukan tagihan API."""
    drop = ("ANTHROPIC_", "CLAUDE")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(drop)}
    env["MAX_THINKING_TOKENS"] = "0"  # menerjemahkan tidak butuh berpikir panjang
    env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1"
    return env


def command(exe, model, system):
    # Tanpa opsi ini, satu permintaan kecil membawa puluhan ribu token konfigurasi Claude Code.
    return [
        exe, "-p", "--output-format", "json", "--model", model, "--effort", "low", "--max-turns", "1",
        "--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
        "--tools", "", "--system-prompt", system,
    ]


def ask(model, system, prompt):
    exe = find_claude()
    if not exe:
        return {"error": "Claude Code belum terpasang di komputer ini"}
    WORKDIR.mkdir(exist_ok=True)
    start = time.time()
    with slots:
        try:
            run = subprocess.run(
                command(exe, model, system), input=prompt.encode(), capture_output=True, timeout=TIMEOUT,
                cwd=WORKDIR, env=clean_env(), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            return {"error": "tidak menjawab (waktu habis)"}
    try:
        data = json.loads(run.stdout.decode("utf-8", "replace"))
        data = data[-1] if isinstance(data, list) else data
    except ValueError:
        detail = (run.stderr or run.stdout).decode("utf-8", "replace").strip()
        return {"error": f"CLI gagal: {detail[:200] or run.returncode}"}
    text = str(data.get("result") or "")
    usage = data.get("usage") or {}
    tokens_in = sum(usage.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
    print(f"{model}: {tokens_in} token masuk, {usage.get('output_tokens') or 0} keluar, {time.time() - start:.1f} dtk", flush=True)
    if data.get("stop_reason") == "refusal" or (data.get("is_error") and "usage policy" in text.lower()):
        return {"refused": True}
    if data.get("is_error") or not text:
        return {"error": text[:200] or "tidak ada jawaban"}  # mis. batas paket habis, atau belum login
    return {"text": text}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def _send(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # Halaman web biasa tidak boleh memakai paketmu; hanya extension (atau tanpa Origin, mis. curl).
        origin = self.headers.get("Origin")
        if origin is not None and not origin.startswith(("chrome-extension://", "moz-extension://")):
            return self._send(403, {"error": "origin ditolak"})
        if self.path != "/ask":
            return self._send(404, {"error": "tidak ada"})
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_BODY:
            return self._send(413, {"error": "ukuran permintaan tidak wajar"})
        try:
            body = json.loads(self.rfile.read(size))
            model, system, prompt = body["model"], body["system"], body["prompt"]
            assert model in MODELS and isinstance(system, str) and isinstance(prompt, str)
        except (ValueError, KeyError, TypeError, AssertionError):
            return self._send(400, {"error": "permintaan tidak dikenal"})
        self._send(200, ask(model, system, prompt))


def main():
    if not find_claude():
        sys.exit("Claude Code belum terpasang. Pasang dulu, lalu login.")
    try:
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        sys.exit(f"Port {PORT} sedang dipakai. Mungkin jembatan ini sudah jalan.")
    print(f"Jembatan Claude siap di http://{HOST}:{PORT}. Pilih \"Claude\" di panel Stargazer.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
