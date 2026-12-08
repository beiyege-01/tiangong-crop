"""在干净的 Windows x64 Python 环境中生成单文件发行版。"""
from importlib import metadata
import os
from pathlib import Path
import platform
import subprocess
import sys


def build():
    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64") or sys.maxsize <= 2**32:
        raise SystemExit("请使用 64 位 Windows 和 x64 Python 构建。")
    root = Path(__file__).resolve().parent
    work = root / "build"
    work.mkdir(exist_ok=True)
    notices = work / "THIRD-PARTY-NOTICES.txt"
    with notices.open("w", encoding="utf-8") as stream:
        stream.write("Tiangong Crop — bundled runtime licenses\n\n")
        stream.write(f"Python {platform.python_version()}\n")
        stream.write((Path(sys.base_prefix) / "LICENSE.txt").read_text(encoding="utf-8"))
        for name in ("numpy", "opencv-python-headless", "Pillow", "pyinstaller"):
            dist = metadata.distribution(name)
            for file in sorted(dist.files or []):
                if not any("dist-info" in part for part in file.parts):
                    continue
                if "licenses" not in file.parts and not file.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")):
                    continue
                stream.write(f"\n\n{name} {dist.version} — {file}\n\n")
                stream.write(dist.locate_file(file).read_text(encoding="utf-8", errors="replace"))
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--console", "--noupx",
            "--name", "TiangongCrop", "--icon", str(root / "web" / "tiangong-crop.ico"),
            "--distpath", str(root / "dist"), "--workpath", str(work), "--specpath", str(work)]
    resources = [(root / p, ".") for p in ("AGENTS.md", "LICENSE")] + [(notices, ".")]
    resources += [(root / "web" / p, "web") for p in
                  ("index.html", "editor.css", "editor.js", "tiangong-crop.ico", "tiangong-crop.png")]
    for source, destination in resources:
        args.extend(["--add-data", f"{source}{os.pathsep}{destination}"])
    subprocess.run([*args, str(root / "tiangong_crop.py")], cwd=root, check=True)


if __name__ == "__main__":
    build()
