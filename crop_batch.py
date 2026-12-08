"""Agent 使用的批量裁剪命令行入口。"""
import argparse
import json
import sys

from crop_server import batch_crop


def main(argv=None):
    parser = argparse.ArgumentParser(description="按比例分目录批量裁剪，输出 PNG")
    parser.add_argument("inputs", nargs="*", help="输入目录或图片；省略时使用界面保存的批量输入文件夹")
    parser.add_argument("--output", help="本次运行的绝对输出根目录，默认使用界面中保存的目录")
    parser.add_argument("--mode", choices=("center", "max"), help="默认使用界面勾选的批量模式")
    parser.add_argument("--ratio", help="auto、free 或固定宽高比，例如 3:4")
    parser.add_argument("--dry-run", action="store_true", help="输出每张图片的计划")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = batch_crop(args.inputs, mode=args.mode, ratio=args.ratio, out_dir=args.output,
                            dry_run=args.dry_run)
    except (OSError, ValueError, RuntimeError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 1 if result["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
