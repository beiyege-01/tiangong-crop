"""无损裁剪工具 —— 本地服务端。

设计原则：**只切像素，不重采样，不降位深。**

- 用 numpy 切片完成裁剪（`arr[y:y+h, x:x+w]`），全程没有 resize / interpolate。
- 写回时按原 dtype 保存：uint8 出 8bit，uint16 出 16bit。
- 因此输出文件在裁剪区域上与源文件逐像素相同。

与 ComfyUI 完全无关：不经过它的 8bit 管线，直接读原始文件。

启动：`python crop_server.py [--port 8790] [--no-browser]`
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import tempfile
import urllib.request
from math import floor, gcd
from crop_preferences import (APP_ID, APP_NAME, PRESETS, configuration, ensure_folder,
                              output_root, ratio_folder, ratio_key, settings, update_settings)
import subprocess
import sys
import threading
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

# ── 可选依赖：优先 cv2（对 16bit / 多通道最稳） ──────────────────────────
try:
    import cv2
except Exception:  # noqa: BLE001
    cv2 = None

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

try:
    import tifffile
except Exception:  # noqa: BLE001
    tifffile = None

ROOT = Path(__file__).parent
WEB = ROOT / "web"
# 拖进来的文件浏览器拿不到真实路径，只能上传；这里放上传的临时副本
UPLOAD_DIR = ROOT / "_uploads"
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp", ".gif"}
# 能无损保存的格式（JPEG 会再做一次有损压缩，单独提示）
LOSSLESS_EXT = {".png", ".tif", ".tiff", ".bmp", ".webp"}
MIME = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp",
    ".webp": "image/webp", ".gif": "image/gif",
}


# ── 图像读写 ─────────────────────────────────────────────────────────────
# 注意：**不能用 cv2.imread / cv2.imwrite**。它们在 Windows 上走 ANSI 路径 API，
# 遇到中文路径会静默失败：读返回 None（于是悄悄退回 Pillow，16bit 直接被降成
# 8bit），写直接报错。所以统一用「Python 读字节 + cv2.imdecode / imencode」，
# 完全绕开路径编码问题，dtype 也能原样保留。
def _imread_cv(path: Path) -> np.ndarray | None:
    if cv2 is None:
        return None
    try:
        buffer = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    except OSError:
        return None
    if buffer.size == 0:
        return None
    return cv2.imdecode(buffer, cv2.IMREAD_UNCHANGED)


def _imwrite_cv(array: np.ndarray, path: Path) -> bool:
    if cv2 is None:
        return False
    ext = path.suffix.lower()
    if ext not in (".png", ".tif", ".tiff", ".bmp", ".jpg", ".jpeg"):
        return False
    ok, buffer = cv2.imencode(ext, array)
    if not ok:
        return False
    path.write_bytes(buffer.tobytes())
    return True


def read_image(path: Path) -> np.ndarray:
    """按原始位深读取。返回 numpy 数组，dtype 与文件一致。"""
    suffix = path.suffix.lower()
    data = _imread_cv(path)
    if data is not None:
        return data
    if suffix in (".tif", ".tiff") and tifffile is not None:
        return tifffile.imread(str(path))
    if Image is not None:
        with Image.open(path) as img:
            if img.mode == "P":
                img = img.convert("RGBA" if "transparency" in img.info else "RGB")
            if cv2 is not None and img.mode in ("RGB", "RGBA"):
                order = cv2.COLOR_RGB2BGR if img.mode == "RGB" else cv2.COLOR_RGBA2BGRA
                return cv2.cvtColor(np.array(img), order)
            return np.array(img)
    raise RuntimeError("没有可用的图像解码库（需要 opencv-python、Pillow 或 tifffile）")


def describe(arr: np.ndarray) -> dict:
    if arr.ndim == 2:
        channels = 1
    else:
        channels = arr.shape[2]
    bit_depth = arr.dtype.itemsize * 8
    return {
        "width": int(arr.shape[1]),
        "height": int(arr.shape[0]),
        "channels": int(channels),
        "dtype": str(arr.dtype),
        "bit_depth": int(bit_depth),
    }


def preview_png(arr: np.ndarray, max_side: int = 2048) -> tuple[bytes, float]:
    """生成用于浏览器显示的 8bit PNG（只影响显示，不影响裁剪结果）。"""
    if cv2 is None:
        raise RuntimeError("预览需要 opencv-python")
    data = arr
    if data.dtype == np.uint16:
        data = (data / 257.0).round().clip(0, 255).astype(np.uint8)
    elif data.dtype != np.uint8:
        # float / int32 等：按最大值归一化到 0-255
        peak = float(data.max()) if data.size else 1.0
        scale = 255.0 / peak if peak > 0 else 1.0
        data = (np.asarray(data, dtype=np.float64) * scale).clip(0, 255).astype(np.uint8)
    height, width = data.shape[:2]
    factor = 1.0
    if max(height, width) > max_side:
        factor = max_side / max(height, width)
        data = cv2.resize(data, (max(1, int(width * factor)), max(1, int(height * factor))),
                          interpolation=cv2.INTER_AREA)
    if data.ndim == 2:
        data = cv2.cvtColor(data, cv2.COLOR_GRAY2BGR)
    elif data.shape[2] == 4:
        data = cv2.cvtColor(data, cv2.COLOR_BGRA2BGR)
    ok, buffer = cv2.imencode(".png", data)
    if not ok:
        raise RuntimeError("预览编码失败")
    return buffer.tobytes(), factor


def write_image(arr: np.ndarray, out_path: Path) -> None:
    """按数组 dtype 原样写盘（uint8 → 8bit，uint16 → 16bit）。"""
    suffix = out_path.suffix.lower()
    if suffix in (".png", ".tif", ".tiff", ".bmp", ".jpg", ".jpeg") and _imwrite_cv(arr, out_path):
        return
    if suffix in (".tif", ".tiff") and tifffile is not None:
        tifffile.imwrite(str(out_path), arr)
        return
    if Image is not None:
        mode = None
        if arr.dtype == np.uint8 and arr.ndim == 2:
            mode = "L"
        elif arr.dtype == np.uint8 and arr.ndim == 3 and arr.shape[2] == 3:
            mode = "RGB"
        elif arr.dtype == np.uint8 and arr.ndim == 3 and arr.shape[2] == 4:
            mode = "RGBA"
        elif arr.dtype == np.uint16 and arr.ndim == 2:
            mode = "I;16"
        if mode is None:
            raise RuntimeError(f"无法用 Pillow 保存该类型：{arr.dtype} {arr.shape}")
        image = Image.fromarray(arr, mode=mode)
        image.save(out_path)
        return
    raise RuntimeError("没有可用的图像编码库")


# ── 业务逻辑 ─────────────────────────────────────────────────────────────
def list_images(folder: str) -> dict:
    path = Path(folder).expanduser()
    if not path.is_dir():
        raise RuntimeError(f"不是文件夹：{folder}")
    files = []
    try:
        for entry in sorted(path.iterdir(), key=lambda p: p.name.lower()):
            if entry.is_file() and entry.suffix.lower() in IMAGE_EXT:
                files.append({
                    "name": entry.name,
                    "path": str(entry),
                    "bytes": entry.stat().st_size,
                })
    except PermissionError as exc:
        raise RuntimeError(f"没有权限读取：{folder}") from exc
    return {"folder": str(path), "files": files}


def image_meta(path_str: str) -> dict:
    path = Path(path_str)
    if not path.is_file():
        raise RuntimeError(f"文件不存在：{path_str}")
    arr = read_image(path)
    info = describe(arr)
    info.update({
        "path": str(path),
        "name": path.name,
        "format": path.suffix.lstrip(".").upper(),
        "bytes": path.stat().st_size,
        "lossless": path.suffix.lower() in LOSSLESS_EXT,
        "has_cv2": cv2 is not None,
    })
    return info


def clamp_rect(x, y, w, h, iw, ih) -> tuple[int, int, int, int]:
    w = max(1, min(int(round(w)), iw))
    h = max(1, min(int(round(h)), ih))
    x = max(0, min(int(round(x)), iw - w))
    y = max(0, min(int(round(y)), ih - h))
    return x, y, w, h


def crop(payload: dict, *, pixels=None, directory=None) -> dict:
    source = Path(payload["path"])
    if not source.is_file():
        raise RuntimeError(f"文件不存在：{source}")
    arr = read_image(source) if pixels is None else pixels
    height, width = arr.shape[:2]
    x, y, w, h = clamp_rect(
        payload.get("x", 0), payload.get("y", 0),
        payload.get("w", width), payload.get("h", height),
        width, height,
    )

    # ── 唯一的一次操作：切片。没有插值、没有缩放。 ─────────────────────
    cropped = np.ascontiguousarray(arr[y:y + h, x:x + w])

    if directory is not None:
        out_dir = directory
    elif "ratio" in payload:
        root = output_root(payload["out_dir"] if "out_dir" in payload else settings()["out_dir"])
        out_dir = ratio_folder(payload["ratio"], root)
    else:
        out_dir = Path(payload.get("out_dir") or source.parent)
    ensure_folder(out_dir)
    fmt = (payload.get("format") or "").lower().lstrip(".")
    if not fmt:
        fmt = source.suffix.lstrip(".").lower() or "png"
    if fmt == "jpeg":
        fmt = "jpg"
    name = (payload.get("name") or "").strip()
    if not name:
        name = f"{source.stem}_crop"
    if not name.lower().endswith(f".{fmt}"):
        name = f"{name}.{fmt}"
    if fmt not in {"png", "tif", "tiff", "bmp", "jpg", "webp", "gif"}:
        raise ValueError("不支持的输出格式")
    reserved = os.path.isreserved(name) if hasattr(os.path, "isreserved") else Path(name).is_reserved()
    if reserved or Path(name).name != name or re.search(r'[<>:"/\\|?*\x00-\x1f]', name):
        raise ValueError("文件名含有不能使用的字符，请重新命名")
    out_path = out_dir / name

    if out_path.resolve() == source.resolve():
        raise RuntimeError("输出会覆盖原文件，请换个名字")

    # 先完整编码，再以未占用的名字发布，重复保存和并发请求都保留各自的成品。
    with tempfile.NamedTemporaryFile(dir=out_dir, prefix=".crop-", suffix=f".{fmt}", delete=False) as temp:
        staged = Path(temp.name)
    try:
        write_image(cropped, staged)
        stem = out_path.stem
        number = 1
        while True:
            try:
                if os.name == "nt":
                    staged.rename(out_path)
                else:
                    os.link(staged, out_path)
                break
            except FileExistsError:
                number += 1
                out_path = out_dir / f"{stem} ({number}).{fmt}"
    finally:
        staged.unlink(missing_ok=True)

    info = describe(cropped)
    return {
        "ok": True,
        "output": str(out_path),
        "width": info["width"],
        "height": info["height"],
        "dtype": info["dtype"],
        "bit_depth": info["bit_depth"],
        "bytes": out_path.stat().st_size,
        "format": fmt.upper(),
        "lossless": fmt in ("png", "tif", "tiff", "bmp", "webp"),
        "crop": {"x": x, "y": y, "w": w, "h": h},
    }


def batch_rectangle(width, height, label, mode):
    """最大模式以左上角为起点；居中模式沿用手动编辑器的默认框大小。"""
    if label == "auto":
        def retained(preset):
            a, b = map(int, preset.split(":"))
            x, y = width * b, height * a
            return min(x, y) / max(x, y)
        label = max(PRESETS, key=retained)
    max_area = mode == "max"
    if label == "自由比例":
        w = width if max_area else max(1, floor(width * .8 + .5))
        h = height if max_area else max(1, floor(height * .8 + .5))
    else:
        a, b = map(int, label.split(":"))
        divisor = gcd(a, b)
        a, b = a // divisor, b // divisor
        units = min(width // a, height // b)
        desired = width if max_area else min(width * .8, height * .9 * a / b)
        if units:
            count = units if max_area else min(units, max(1, floor(floor(desired + .5) / a + .5)))
            w, h = count * a, count * b
        else:
            w = max(1, min(width, floor(desired + .5), floor(height * a / b + .5)))
            h = min(height, max(1, floor(w * b / a + .5)))
    x, y = (0, 0) if max_area else ((width - w) // 2, (height - h) // 2)
    return label, {"x": x, "y": y, "w": w, "h": h}


def batch_crop(inputs, *, mode=None, ratio=None, out_dir=None, dry_run=False):
    prefs = settings()
    root = output_root(prefs["out_dir"] if out_dir is None else out_dir)
    mode = prefs["batch_mode"] if mode is None else mode
    if mode not in ("center", "max") or not isinstance(dry_run, bool):
        raise ValueError("批量模式或预览参数无效")
    ratio = ratio_key(prefs["batch_ratio"] if ratio is None else ratio)
    if not inputs:
        inputs = [prefs["batch_folder"]]
    if any(not str(item).strip() for item in inputs):
        raise ValueError("请输入待处理图片的文件夹或文件路径")
    sources = []
    for item in inputs:
        path = Path(str(item).strip().strip('"')).expanduser().resolve()
        if path.is_dir():
            sources.extend(Path(row["path"]) for row in list_images(str(path))["files"])
        else:
            sources.append(path)
    rows = []
    for source in dict.fromkeys(sources):
        try:
            if not source.is_file() or source.suffix.lower() not in IMAGE_EXT:
                raise ValueError("文件不存在或不属于支持的图片格式")
            arr = read_image(source)
            if arr.dtype not in (np.uint8, np.uint16):
                raise ValueError(f"批量 PNG 不能保留 {arr.dtype} 类型，请使用支持该类型的输出格式")
            height, width = arr.shape[:2]
            label, rect = batch_rectangle(width, height, ratio, mode)
            directory = ratio_folder(label, root)
            row = {"source": str(source), "ratio": label, "crop": rect, "directory": str(directory)}
            if not dry_run:
                result = crop({"path": str(source), "format": "png", **rect}, pixels=arr, directory=directory)
                row["output"] = result["output"]
            rows.append(row)
        except Exception as exc:  # 单张解码或写入失败时继续其余图片
            rows.append({"source": str(source), "error": str(exc)})
    errors = sum("error" in row for row in rows)
    return {"mode": mode, "ratio": ratio, "out_dir": str(root), "dry_run": dry_run,
            "total": len(rows), "succeeded": len(rows) - errors, "failed": errors, "files": rows}



def save_upload(name: str, data: bytes) -> dict:
    """把拖进来/粘贴进来的图片字节存成临时文件，返回可直接使用的路径。"""
    if not data:
        raise RuntimeError("收到的文件是空的")
    suffix = Path(name).suffix.lower()
    if suffix not in IMAGE_EXT:
        # 没有扩展名（比如剪贴板图片）时按 PNG 处理
        suffix = ".png"
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    safe = "".join(c for c in Path(name).stem if c not in '\\/:*?"<>|')[:60] or "image"
    with tempfile.NamedTemporaryFile(dir=UPLOAD_DIR, prefix=f"{safe}_", suffix=suffix, delete=False) as upload:
        target = Path(upload.name)
        try:
            upload.write(data)
        except OSError:
            upload.close()
            target.unlink(missing_ok=True)
            raise
    try:
        meta = image_meta(str(target))
    except Exception:
        target.unlink(missing_ok=True)
        raise
    meta["upload"] = True
    meta["origin_name"] = Path(name).name
    return meta


def reveal(path_str: str) -> dict:
    """在资源管理器里选中该文件（Windows）。"""
    path = Path(path_str)
    if not path.exists():
        raise RuntimeError(f"路径不存在：{path_str}")
    if os.name != "nt":
        return {"ok": True, "revealed": False}
    if path.is_dir():
        subprocess.Popen(["explorer", str(path)])
    else:
        subprocess.Popen(["explorer", "/select,", str(path)])
    return {"ok": True, "revealed": True}


# ── HTTP 服务 ────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    server_version = "LosslessCrop/1.0"

    def log_message(self, fmt, *args):  # 静音访问日志
        pass

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, data: dict, status: int = 200) -> None:
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _error(self, message: str, status: int = 400) -> None:
        self._json({"ok": False, "error": message}, status)

    def do_GET(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        try:
            if route in ("/", "/index.html"):
                body = (WEB / "index.html").read_bytes()
                self._send(200, body, "text/html; charset=utf-8")
                return
            if route == "/api/list":
                self._json({"ok": True, **list_images(query.get("dir", [""])[0])})
                return
            if route == "/api/meta":
                self._json({"ok": True, **image_meta(query.get("path", [""])[0])})
                return
            if route == "/api/config":
                self._json({"ok": True, "has_cv2": cv2 is not None, **configuration()})
                return
            if route == "/api/preview":
                path = Path(query.get("path", [""])[0])
                if not path.is_file():
                    self._error("文件不存在", 404)
                    return
                arr = read_image(path)
                data, factor = preview_png(arr)
                self._send(200, data, "image/png")
                # 缩放系数不影响前端坐标（前端用原图尺寸），这里只是纹理大小
                del factor
                return
            if route.startswith("/static/"):
                target = (WEB / route[len("/static/"):]).resolve()
                if WEB.resolve() not in target.parents and target != WEB.resolve():
                    self._error("非法路径", 403)
                    return
                if not target.is_file():
                    self._error("找不到文件", 404)
                    return
                ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
                self._send(200, target.read_bytes(), ctype)
                return
            self._error("未知接口", 404)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            # 用户输入类问题（文件不存在、会覆盖原文件等）返回 400，其余返回 500
            status = 400 if isinstance(exc, (RuntimeError, ValueError, KeyError)) else 500
            self._error(str(exc), status)

    def do_POST(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(parsed.query)
        route = parsed.path
        try:
            origin = self.headers.get("Origin")
            if origin and origin != f"http://{self.headers.get('Host')}":
                self._error("仅允许本地工具页面提交请求", 403)
                return
            length = int(self.headers.get("Content-Length") or 0)

            if route == "/api/upload":
                name = query.get("name", ["image.png"])[0]
                data = self.rfile.read(length) if length else b""
                self._json({"ok": True, **save_upload(name, data)})
                return

            if route in ("/api/settings", "/api/batch"):
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("需要 JSON 请求")
                payload = json.loads(self.rfile.read(length) or b"{}")
                if route == "/api/settings":
                    self._json({"ok": True, **update_settings(payload)})
                else:
                    result = batch_crop([payload.get("folder", "")],
                                        mode=payload.get("mode"), ratio=payload.get("ratio"),
                                        out_dir=payload.get("out_dir"), dry_run=payload.get("dry_run", False))
                    self._json({"ok": True, **result})
                return

            if route == "/api/reveal":
                payload = json.loads(self.rfile.read(length) or b"{}")
                if "ratio" in payload:
                    root = output_root(payload["out_dir"] if "out_dir" in payload else settings()["out_dir"])
                    directory = ratio_folder(payload["ratio"], root)
                    ensure_folder(directory)
                    self._json(reveal(str(directory)))
                else:
                    self._json(reveal(payload.get("path", "")))
                return

            if route == "/api/crop":
                payload = json.loads(self.rfile.read(length) or b"{}")
                self._json(crop(payload))
                return

            self._error("未知接口", 404)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            # 用户输入类问题（文件不存在、会覆盖原文件等）返回 400，其余返回 500
            status = 400 if isinstance(exc, (RuntimeError, ValueError, KeyError)) else 500
            self._error(str(exc), status)


def main() -> None:
    parser = argparse.ArgumentParser(description=APP_NAME)
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--dir", default="", help="启动时自动打开的文件夹")
    parser.add_argument("--keep-uploads", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if cv2 is None:
        print("[警告] 没有 opencv-python，16bit 彩色图可能被降位深。", file=sys.stderr)

    url = f"http://127.0.0.1:{args.port}/"
    if args.dir:
        url += "?dir=" + urllib.parse.quote(args.dir)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        # 再次双击启动器时，复用已经运行的裁剪服务。
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{args.port}/api/config", timeout=2) as response:
                existing = json.load(response)
        except (OSError, ValueError):
            existing = {}
        if existing.get("app_id") == APP_ID:
            if not args.no_browser:
                webbrowser.open(url)
            return
        raise

    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    for old in (() if args.keep_uploads else UPLOAD_DIR.iterdir()):
        try:
            if old.is_file():
                old.unlink()
        except OSError:
            pass
    print(f"{APP_NAME}已启动：{url}")
    print("关闭这个窗口即可停止。")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
