#!/usr/bin/env python3
"""
PixelPad ローカル同期サーバー (PC ⇔ iPad / タブレット自動データ共有)
Python標準ライブラリのみで動作します。

使い方:
  python sync-server.py
  (ポートを変更する場合: python sync-server.py 8765)

データは ./sync_data/ フォルダにJSONとして自動保存されます。
同じWi-Fi内のiPadから表示されたURLへアクセスすると、PCと自動でデータが同期されます。
"""

import json
import os
import socket
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SYNC_DIR = os.path.join(BASE_DIR, "sync_data")
PROJECTS_DIR = os.path.join(SYNC_DIR, "projects")
PALETTES_FILE = os.path.join(SYNC_DIR, "palettes.json")

os.makedirs(PROJECTS_DIR, exist_ok=True)


def safe_id(raw_id: str) -> str:
    return "".join(c for c in str(raw_id) if c.isalnum() or c in "-_")


def load_all_projects():
    projects = []
    if not os.path.isdir(PROJECTS_DIR):
        return projects
    for fn in os.listdir(PROJECTS_DIR):
        if not fn.endswith(".json"):
            continue
        path = os.path.join(PROJECTS_DIR, fn)
        try:
            with open(path, "r", encoding="utf-8") as f:
                projects.append(json.load(f))
        except Exception:
            pass
    return projects


def save_single_project(proj: dict):
    pid = safe_id(proj.get("id", ""))
    if not pid:
        return
    path = os.path.join(PROJECTS_DIR, f"{pid}.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(proj, f, ensure_ascii=False)
    os.replace(tmp, path)


def load_palettes():
    if not os.path.isfile(PALETTES_FILE):
        return []
    try:
        with open(PALETTES_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return []


def save_palettes(palettes: list):
    tmp = PALETTES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(palettes, f, ensure_ascii=False, indent=2)
    os.replace(tmp, PALETTES_FILE)


class PixelPadHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/sync/status":
            self._send_json({"ok": True, "mode": "local-sync"})
            return
        if parsed.path == "/api/sync/data":
            self._send_json({
                "projects": load_all_projects(),
                "palettes": load_palettes()
            })
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/sync/data":
            payload = self._read_json()
            for proj in payload.get("projects", []):
                save_single_project(proj)
            if "palettes" in payload:
                save_palettes(payload["palettes"])
            self._send_json({"ok": True})
            return
        if parsed.path == "/api/sync/project":
            proj = self._read_json()
            save_single_project(proj)
            self._send_json({"ok": True})
            return
        self._send_json({"error": "Not found"}, status=404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/sync/project":
            qs = parse_qs(parsed.query)
            pid = safe_id(qs.get("id", [""])[0])
            if pid:
                path = os.path.join(PROJECTS_DIR, f"{pid}.json")
                if os.path.isfile(path):
                    os.remove(path)
            self._send_json({"ok": True})
            return
        self._send_json({"error": "Not found"}, status=404)


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


if __name__ == "__main__":
    local_ip = get_local_ip()
    print("=" * 56)
    print("  PixelPad ローカル同期サーバーを起動しました")
    print(f"  PCブラウザ用 : http://localhost:{PORT}/")
    print(f"  iPad/スマホ用: http://{local_ip}:{PORT}/")
    print(f"  データ保存先 : {SYNC_DIR}")
    print("  終了するには Ctrl+C を押してください")
    print("=" * 56)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), PixelPadHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nサーバーを終了しました。")
        server.server_close()
