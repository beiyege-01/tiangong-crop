"""裁剪策略与每个用户自己的本机设置。"""
import json
import os
import re
import tempfile
import threading
from fractions import Fraction
from pathlib import Path

APP_NAME = "天工裁图"
APP_ID = "tiangong-frame-crop"
PRESETS = ("1:1", "4:3", "3:4", "2:1", "1:2", "16:9", "9:16",
           "3:2", "2:3", "5:4", "4:5", "21:9", "9:21", "7:5", "5:7")
PRESET_BY_FRACTION = {Fraction(*map(int, p.split(":"))): p for p in PRESETS}
DEFAULTS = {"out_dir": "", "batch_folder": "", "batch_mode": "center", "batch_ratio": "auto"}
_settings_lock = threading.Lock()


def settings_path():
    override = os.environ.get("TIANGONG_CROP_CONFIG")
    if override:
        return Path(override).expanduser()
    base = (os.environ.get("LOCALAPPDATA") if os.name == "nt" else os.environ.get("XDG_CONFIG_HOME"))
    return (Path(base) if base else Path.home() / ".config") / "TiangongCrop" / "settings.json"


def settings():
    path = settings_path()
    try:
        with path.open(encoding="utf-8-sig") as stream:
            data = json.load(stream)
    except FileNotFoundError:
        return DEFAULTS.copy()
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"无法读取配置 {path}，请检查文件内容或权限") from exc
    if not isinstance(data, dict):
        raise ValueError(f"配置格式无效：{path}")
    return {key: data.get(key, default) for key, default in DEFAULTS.items()}


def output_root(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("请先填写保存根目录")
    path = Path(value.strip().strip('"')).expanduser()
    if not path.is_absolute():
        raise ValueError("保存根目录需要完整路径")
    return path.resolve()


def ratio_key(value):
    value = str(value).strip().replace("：", ":").replace("/", ":")
    if value in ("自由比例", "free"):
        return "自由比例"
    if value == "auto" or value in PRESETS:
        return value
    if not re.fullmatch(r"[0-9]{1,10}(?:\.[0-9]{1,4})?:[0-9]{1,10}(?:\.[0-9]{1,4})?", value):
        raise ValueError("比例应为 auto、free 或正数宽高比，例如 3:4")
    a, b = map(Fraction, value.split(":"))
    if not a or not b:
        raise ValueError("比例必须大于零")
    reduced = a / b
    if max(reduced.numerator, reduced.denominator) > 9999999999:
        raise ValueError("比例数值太大")
    return PRESET_BY_FRACTION.get(reduced, f"{reduced.numerator}:{reduced.denominator}")


def ratio_dirs(root=None):
    result = {p: p.replace(":", "比") for p in PRESETS}
    result["自由比例"] = "自由比例"
    if root and (root / "4比三").is_dir() and not (root / "4比3").is_dir():
        result["4:3"] = "4比三"
    return result


def ratio_folder(label, root):
    label = ratio_key(label)
    if label == "auto":
        raise ValueError("保存前需要确定实际比例")
    return root / ratio_dirs(root).get(label, label.replace(":", "比"))


def ensure_folder(path):
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise ValueError(f"无法创建或访问目录 {path}，请检查磁盘和权限") from exc


def configuration():
    values = settings()
    root = output_root(values["out_dir"]) if values["out_dir"] else None
    return {**values, "app_id": APP_ID, "ratio_dirs": ratio_dirs(root), "presets": PRESETS}


def update_settings(changes):
    if not isinstance(changes, dict) or not changes or changes.keys() - DEFAULTS.keys():
        raise ValueError("设置字段无效")
    with _settings_lock:
        values = {**settings(), **changes}
        if values["batch_mode"] not in ("center", "max"):
            raise ValueError("批量模式只能选择 center 或 max")
        values["batch_ratio"] = ratio_key(values["batch_ratio"])
        if "batch_folder" in changes and changes["batch_folder"]:
            folder = Path(str(changes["batch_folder"]).strip().strip('"')).expanduser()
            if not folder.is_absolute() or not folder.is_dir():
                raise ValueError("请填写已存在的批量输入文件夹的完整路径")
            values["batch_folder"] = str(folder.resolve())
        if "out_dir" in changes:
            root = output_root(values["out_dir"])
            ensure_folder(root)
            try:
                with tempfile.TemporaryFile(dir=root):
                    pass
            except OSError as exc:
                raise ValueError(f"目录不可写：{root}") from exc
            for name in ratio_dirs(root).values():
                ensure_folder(root / name)
            values["out_dir"] = str(root)
        path = settings_path()
        ensure_folder(path.parent)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                             delete=False) as stream:
                tmp = Path(stream.name)
                json.dump(values, stream, ensure_ascii=False, indent=2)
            tmp.replace(path)
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)
    return configuration()
