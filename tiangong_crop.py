"""天工裁图的桌面和 Agent 共用入口。"""
from pathlib import Path
import sys


def main():
    command = sys.argv[1:2]
    if command in (["agent-guide"], ["licenses"]):
        sys.stdout.reconfigure(encoding="utf-8")
        name = "AGENTS.md" if command == ["agent-guide"] else "THIRD-PARTY-NOTICES.txt"
        resource = Path(__file__).with_name(name)
        if not resource.exists():
            resource = Path(__file__).parent / "build" / name
        if not resource.is_file():
            sys.exit("请先构建发行版以生成依赖许可清单。")
        print(resource.read_text(encoding="utf-8-sig"))
        return 0
    if command == ["batch"]:
        from crop_batch import main as batch_main
        return batch_main(sys.argv[2:])
    from crop_server import main as open_editor
    open_editor()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
