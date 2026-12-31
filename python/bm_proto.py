#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""JSON-line protocol shared by the Book Metadata Python kernel."""
from __future__ import annotations

import json
import sys


def utf8_stdio() -> None:
    """calibre-debug on Windows may hand us a cp936 stdout; force UTF-8."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def emit(obj: dict) -> None:
    try:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def log(message: str, level: str = "info", **extra) -> None:
    emit({"type": "log", "level": level, "message": str(message), **extra})


def progress(current: int, total: int, message: str = "") -> None:
    emit({"type": "progress", "current": int(current), "total": int(total), "message": message})
