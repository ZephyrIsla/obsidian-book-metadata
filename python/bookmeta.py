#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Book Metadata Python kernel (M1 + M2).

Run through Calibre's bundled Python:

    calibre-debug -e bookmeta.py -- --version
    calibre-debug -e bookmeta.py -- --hello --lang zh-cn --out result.json
    calibre-debug -e bookmeta.py -- --generate --config run.json --out result.json
    calibre-debug -e bookmeta.py -- --audit-isbn --config run.json --out result.json

Wire protocol (stdout, one JSON object per line, UTF-8):

    {"type": "log", "level": "info", "message": "..."}
    {"type": "progress", "current": 1, "total": 4, "message": "..."}
    {"type": "result", "ok": true, ...}

If ``--out <path>`` is given, the final result object is also written there
(atomically) so the TypeScript side never has to depend on stdout noise.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import sys
import time
import traceback
from pathlib import Path

# calibre-debug -e 运行本脚本时，同目录模块不一定在 sys.path 里
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bm_proto import emit, log, progress, utf8_stdio  # noqa: E402

KERNEL_NAME = "book-meta"
KERNEL_VERSION = "0.7.0"


def write_result(out_path: str, result: dict) -> None:
    if not out_path:
        return
    out_path = os.path.abspath(out_path)
    parent = os.path.dirname(out_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, out_path)


def calibre_version() -> str:
    try:
        from calibre.constants import __version__ as ver  # type: ignore[import-not-found]
        return str(ver)
    except Exception:
        return ""


def kernel_info() -> dict:
    return {
        "ok": True,
        "kernel": KERNEL_NAME,
        "version": KERNEL_VERSION,
        "python": platform.python_version(),
        "calibre": calibre_version(),
        "platform": sys.platform,
    }


def cmd_version(args: argparse.Namespace) -> dict:
    return kernel_info()


def cmd_hello(args: argparse.Namespace) -> dict:
    zh = str(args.lang or "en").lower().startswith("zh")
    log("Book Metadata kernel starting" if not zh else "Book Metadata 内核启动")
    progress(1, 3, "import" if not zh else "加载模块")
    time.sleep(0.01)
    progress(2, 3, "calibre runtime" if not zh else "Calibre 运行时")
    info = kernel_info()
    progress(3, 3, "done" if not zh else "完成")
    message = (
        "你好，这里是 Book Metadata 内核"
        if zh
        else "Hello from the Book Metadata kernel"
    )
    return {
        "ok": True,
        "message": message,
        "version": KERNEL_VERSION,
        "python": info["python"],
        "calibre": info["calibre"],
        "platform": info["platform"],
        "echo": args.echo or "",
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
    }


def cmd_generate(args: argparse.Namespace) -> dict:
    """本地模式：扫描书库 → 读取 Calibre 元数据/封面 → 写明细页 + 报告（不联网）。"""
    if not args.config:
        raise RuntimeError("--generate 需要 --config <json>")
    from bm_engine import load_engine_config, run_generate  # noqa: E402

    cfg_path = Path(args.config)
    if not cfg_path.exists():
        raise RuntimeError(f"配置文件不存在：{cfg_path}")
    cfg = load_engine_config(cfg_path)
    return run_generate(cfg)


def cmd_audit_isbn(args: argparse.Namespace) -> dict:
    """离线体检：扫描元数据里的 ISBN，校验通过的写入 isbn_map，可疑的出清单（不联网）。"""
    if not args.config:
        raise RuntimeError("--audit-isbn 需要 --config <json>")
    from bm_isbn import run_audit  # noqa: E402

    cfg_path = Path(args.config)
    if not cfg_path.exists():
        raise RuntimeError(f"配置文件不存在：{cfg_path}")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    return run_audit(cfg)


def cmd_search(args: argparse.Namespace) -> dict:
    """联网补搜 ISBN：范围内且不在 isbn_map 里的书 → 搜豆瓣 → 写 map + 对照表。"""
    if not args.config:
        raise RuntimeError("--search 需要 --config <json>")
    from bm_search import run_search  # noqa: E402

    cfg_path = Path(args.config)
    if not cfg_path.exists():
        raise RuntimeError(f"配置文件不存在：{cfg_path}")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    return run_search(cfg)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="bookmeta.py", add_help=True)
    parser.add_argument("--version", action="store_true", help="print kernel version info")
    parser.add_argument("--hello", action="store_true", help="run the hello smoke command")
    parser.add_argument("--generate", action="store_true", help="generate detail notes (local only)")
    parser.add_argument("--audit-isbn", action="store_true", help="offline metadata ISBN audit (writes isbn_map + pending list)")
    parser.add_argument("--search", action="store_true", help="online ISBN search via Douban (writes isbn_map + comparison table)")
    parser.add_argument("--config", default="", help="path to the run config JSON (for --generate / --audit-isbn)")
    parser.add_argument("--lang", default="en", help="language for human-readable output")
    parser.add_argument("--echo", default="", help="echo this text back (hello test)")
    parser.add_argument("--out", default="", help="write the result JSON to this path")
    return parser


def main(argv: list[str]) -> int:
    utf8_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.version:
        result = cmd_version(args)
    elif args.hello:
        result = cmd_hello(args)
    elif args.generate:
        result = cmd_generate(args)
    elif args.audit_isbn:
        result = cmd_audit_isbn(args)
    elif args.search:
        result = cmd_search(args)
    else:
        result = {"ok": False, "error": "no command given (try --version, --hello, --generate, --audit-isbn or --search)"}

    if args.out:
        try:
            write_result(args.out, result)
        except Exception as exc:  # noqa: BLE001
            result = {"ok": False, "error": f"cannot write result file: {exc}"}
    emit({"type": "result", **result})
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        # Last-resort error report so the TypeScript side always gets a message.
        detail = f"{type(exc).__name__}: {exc}"
        log(traceback.format_exc(), level="error")
        try:
            out = ""
            if "--out" in sys.argv:
                idx = sys.argv.index("--out")
                if idx + 1 < len(sys.argv):
                    out = sys.argv[idx + 1]
            if out:
                write_result(out, {"ok": False, "error": detail})
        except Exception:
            pass
        emit({"type": "result", "ok": False, "error": detail})
        sys.exit(1)
