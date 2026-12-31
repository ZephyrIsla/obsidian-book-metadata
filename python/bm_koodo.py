#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Koodo Reader data reader for Book Metadata (read-only).

Reads:
  * <koodo_dir>/config/books.db   (SQLite, table "books") — key/name/author/md5/path
  * Koodo config: legacy config/config.json overlaid with Electron localStorage
    (LevelDB .ldb + .log, pure standard library) — shelfList / sortedShelfList /
    recordLocation / deletedBooks ...

Used to fill the template placeholders:
  bookshelves      Koodo shelves the book belongs to
  status           unread / reading / finished (same rule as Koodo's status filter)
  reading_progress percentage 0–100 (two decimals), "0" for unread
  koodo            koodo-reader://open-book?bookKey=<key>

Nothing here writes to the Koodo folder.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

from bm_clean import clean_author, clean_patterns, norm_key, note_title

# ---------------------------------------------------------------------------
# LevelDB / Electron localStorage（从 koodo_bridge.py 移植）
# ---------------------------------------------------------------------------
_LDB_MAGIC = b"\x57\xfb\x80\x8b\x24\x75\x47\xdb"
_LS_CONFIG_KEYS = ("shelfList", "sortedShelfList", "recordLocation", "favoriteBooks",
                   "deletedBooks", "noteTags", "recentBooks")


def _varint(buf: bytes, i: int):
    result, shift = 0, 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, i
        shift += 7
        if shift > 70:
            raise ValueError("varint too long")


def _snappy_decompress(data: bytes) -> bytes:
    n, shift, i = 0, 0, 0
    while True:
        b = data[i]
        i += 1
        n |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    out = bytearray()
    while i < len(data):
        tag = data[i]
        i += 1
        typ = tag & 3
        if typ == 0:
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                extra = ln - 59
                ln = int.from_bytes(data[i:i + extra], "little") + 1
                i += extra
            out += data[i:i + ln]
            i += ln
        else:
            if typ == 1:
                ln = ((tag >> 2) & 7) + 4
                off = ((tag >> 5) << 8) | data[i]
                i += 1
            elif typ == 2:
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 2], "little")
                i += 2
            else:
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 4], "little")
                i += 4
            if off <= 0 or off > len(out):
                raise ValueError("bad snappy copy offset")
            start = len(out) - off
            for k in range(ln):
                out.append(out[start + k])
    if len(out) != n:
        raise ValueError("snappy length mismatch")
    return bytes(out)


def _ldb_block(data: bytes, off: int, size: int) -> bytes:
    raw = data[off:off + size]
    ctype = data[off + size]
    if ctype == 0:
        return raw
    if ctype == 1:
        return _snappy_decompress(raw)
    raise ValueError("unsupported block compression %s" % ctype)


def _ldb_block_entries(blk: bytes):
    if len(blk) < 4:
        return
    num_restarts = int.from_bytes(blk[-4:], "little")
    limit = len(blk) - 4 - num_restarts * 4
    if limit < 0:
        return
    i, prev = 0, b""
    while i < limit:
        shared, i = _varint(blk, i)
        non_shared, i = _varint(blk, i)
        vlen, i = _varint(blk, i)
        if i + non_shared + vlen > limit:
            break
        key = prev[:shared] + blk[i:i + non_shared]
        i += non_shared
        val = blk[i:i + vlen]
        i += vlen
        yield key, val
        prev = key


def _ldb_handle(buf: bytes, i: int):
    off, i = _varint(buf, i)
    size, i = _varint(buf, i)
    return (off, size), i


def _read_ldb_file(path: str):
    with open(path, "rb") as fh:
        data = fh.read()
    if len(data) < 48 or data[-8:] != _LDB_MAGIC:
        return []
    footer = data[-48:]
    _, j = _ldb_handle(footer, 0)
    idx_h, _ = _ldb_handle(footer, j)
    index_blk = _ldb_block(data, idx_h[0], idx_h[1])
    out = []
    for _ikey, ival in _ldb_block_entries(index_blk):
        data_h, _ = _ldb_handle(ival, 0)
        blk = _ldb_block(data, data_h[0], data_h[1])
        for k, v in _ldb_block_entries(blk):
            if len(k) >= 8:
                tag = int.from_bytes(k[-8:], "little")
                out.append((tag >> 8, k[:-8], tag & 0xFF, v))
    return out


def _read_ldb_log(path: str):
    with open(path, "rb") as fh:
        data = fh.read()
    recs = []
    pos = 0
    pending = b""
    while pos + 7 <= len(data):
        rem = 32768 - (pos % 32768)
        if rem < 7:
            pos += rem
            continue
        length = data[pos + 4] | (data[pos + 5] << 8)
        typ = data[pos + 6]
        if pos + 7 + length > len(data):
            break
        payload = data[pos + 7:pos + 7 + length]
        pos += 7 + length
        if typ == 0 or length == 0:
            continue
        if typ == 1:
            batch = payload
        elif typ == 2:
            pending = payload
            continue
        elif typ == 3:
            pending += payload
            continue
        elif typ == 4:
            batch = pending + payload
            pending = b""
        else:
            continue
        if len(batch) < 12:
            continue
        seq = int.from_bytes(batch[:8], "little")
        count = int.from_bytes(batch[8:12], "little")
        i = 12
        for c in range(count):
            if i >= len(batch):
                break
            tag = batch[i]
            i += 1
            klen, i = _varint(batch, i)
            key = batch[i:i + klen]
            i += klen
            if tag == 1:
                vlen, i = _varint(batch, i)
                val = batch[i:i + vlen]
                i += vlen
                recs.append((seq + c, key, 1, val))
            elif tag == 0:
                recs.append((seq + c, key, 0, b""))
            else:
                break
    return recs


def _read_leveldb_latest(dirpath: str) -> dict:
    allrecs = []
    try:
        names = os.listdir(dirpath)
    except Exception:
        return {}
    for name in names:
        p = os.path.join(dirpath, name)
        try:
            if name.endswith(".ldb"):
                allrecs.extend(_read_ldb_file(p))
            elif name.endswith(".log"):
                allrecs.extend(_read_ldb_log(p))
        except Exception:
            continue
    allrecs.sort(key=lambda x: x[0])
    latest = {}
    for seq, key, typ, val in allrecs:
        latest[key] = (seq, typ, val)
    return latest


def _decode_ls_value(v: bytes) -> str:
    if not v:
        return ""
    if v[0] == 0:
        return v[1:].decode("utf-16-le", "replace")
    return v[1:].decode("latin-1", "replace")


def _localstorage_dirs() -> list[str]:
    out = []
    env = os.environ.get("KOODO_LOCALSTORAGE_DIR")
    if env:
        out.append(env)
    home = os.path.expanduser("~")
    appdata = os.environ.get("APPDATA")
    names = ("koodo-reader", "Koodo Reader")
    if appdata:
        for n in names:
            out.append(os.path.join(appdata, n, "Local Storage", "leveldb"))
    if sys.platform == "darwin":
        for n in names:
            out.append(os.path.join(home, "Library", "Application Support", n,
                                    "Local Storage", "leveldb"))
    elif sys.platform != "win32":
        xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
        for n in names:
            out.append(os.path.join(xdg, n, "Local Storage", "leveldb"))
    return out


def read_localstorage_config():
    for d in _localstorage_dirs():
        if not os.path.isdir(d):
            continue
        latest = _read_leveldb_latest(d)
        if not latest:
            continue
        found = {}
        for rawkey, (_seq, typ, val) in latest.items():
            if typ != 1:
                continue
            try:
                ks = rawkey.decode("latin-1", "ignore")
            except Exception:
                continue
            name = ks.split("\x01")[-1]
            if name not in _LS_CONFIG_KEYS:
                continue
            try:
                raw = _decode_ls_value(val)
                found[name] = json.loads(raw)
            except Exception:
                try:
                    found[name] = json.loads(raw[1:] if raw[:1] in ("\x00", "\x01") else raw)
                except Exception:
                    pass
        if found:
            return found
    return None


def _parse_json_fields(d: dict) -> dict:
    for k in ("recordLocation", "favoriteBooks", "shelfList", "sortedShelfList",
              "deletedBooks", "noteTags", "recentBooks"):
        if isinstance(d.get(k), str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                d[k] = [] if k in ("sortedShelfList", "deletedBooks", "noteTags", "recentBooks") else {}
    return d


def read_koodo_config(koodo_dir: str) -> dict:
    d: dict = {}
    p = os.path.join(koodo_dir, "config", "config.json")
    try:
        with open(p, encoding="utf-8") as f:
            legacy = json.load(f)
        if isinstance(legacy, dict):
            d = _parse_json_fields(legacy)
    except Exception:
        d = {}
    try:
        ls = read_localstorage_config()
    except Exception:
        ls = None
    if ls:
        for k, v in ls.items():
            if v is not None and not (isinstance(v, (dict, list)) and len(v) == 0 and d.get(k)):
                d[k] = v
    return d


# ---------------------------------------------------------------------------
# books.db（SQLite 只读）
# ---------------------------------------------------------------------------
def _connect_ro(path: Path) -> sqlite3.Connection:
    uri = "file:" + quote(str(path).replace("\\", "/"), safe="/:") + "?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True, timeout=10)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA query_only=1")
        con.execute("SELECT count(*) FROM sqlite_master").fetchone()
        return con
    except Exception:
        # 锁住/权限不济时：把 db + wal + shm 复制到临时目录再读副本
        tmp = Path(tempfile.mkdtemp(prefix="bm-koodo-"))
        for suffix in ("", "-wal", "-shm"):
            src = Path(str(path) + suffix)
            if src.exists():
                try:
                    shutil.copy2(src, tmp / src.name)
                except Exception:
                    pass
        con = sqlite3.connect(str(tmp / path.name), timeout=10)
        con.row_factory = sqlite3.Row
        return con


def load_books_meta(books_db: Path) -> list[dict]:
    con = _connect_ro(books_db)
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(books)").fetchall()}
        want = [c for c in ("key", "name", "author", "md5", "path", "format") if c in cols]
        if "key" not in want:
            return []
        sql = "SELECT " + ", ".join(want) + " FROM books"
        out = []
        for row in con.execute(sql):
            d = {k: (row[k] if row[k] is not None else "") for k in want}
            for k in ("name", "author", "format"):
                if str(d.get(k, "")).strip() == "None":
                    d[k] = ""
            out.append(d)
        return out
    finally:
        try:
            con.close()
        except Exception:
            pass


def _file_md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _fmt_progress(pct: float) -> str:
    """0–100 的百分数：整数不带小数，其余保留最多两位。"""
    v = round(float(pct), 2)
    if abs(v - round(v)) < 1e-9:
        return str(int(round(v)))
    return f"{v:.2f}".rstrip("0").rstrip(".")


class KoodoContext:
    """一次生成过程中复用的 Koodo 索引；只读，不写任何东西。"""

    def __init__(self, koodo_dir: str):
        self.dir = Path(koodo_dir).expanduser() if koodo_dir else None
        self.available = False
        self.reason = ""
        self.book_count = 0
        self.by_md5: dict[str, dict] = {}
        self.by_path: dict[str, dict] = {}
        self.by_name: dict[str, list[dict]] = {}
        self.shelves_by_key: dict[str, list[str]] = {}
        self.record_loc: dict[str, dict] = {}
        self.deleted: set[str] = set()
        if not koodo_dir:
            self.reason = "not_configured"
            return
        if not self.dir or not self.dir.is_dir():
            self.reason = "missing_dir"
            return
        books_db = self.dir / "config" / "books.db"
        if not books_db.exists():
            self.reason = "missing_books_db"
            return
        try:
            rows = load_books_meta(books_db)
        except Exception as exc:  # noqa: BLE001
            self.reason = f"books_db_error: {exc}"
            return
        self.book_count = len(rows)
        for r in rows:
            key = str(r.get("key") or "")
            if not key:
                continue
            md5 = str(r.get("md5") or "").strip().lower()
            if md5 and md5 not in self.by_md5:
                self.by_md5[md5] = r
            p = str(r.get("path") or "").strip()
            if p:
                try:
                    np = os.path.normcase(os.path.normpath(p))
                    self.by_path.setdefault(np, r)
                except Exception:
                    pass
            nk = norm_key(r.get("name") or "")
            if nk:
                self.by_name.setdefault(nk, []).append(r)

        cfg = read_koodo_config(str(self.dir))
        self.cfg = cfg
        self.deleted = {str(x) for x in (cfg.get("deletedBooks") or [])}
        sl = cfg.get("shelfList") if isinstance(cfg.get("shelfList"), dict) else {}
        ordered = []
        for name in (cfg.get("sortedShelfList") or []):
            if name in sl and name not in ordered:
                ordered.append(name)
        for name in sl:
            if name not in ordered:
                ordered.append(name)
        for shelf in ordered:
            for bk in (sl.get(shelf) or []):
                self.shelves_by_key.setdefault(str(bk), []).append(str(shelf))
        rl = cfg.get("recordLocation")
        if isinstance(rl, dict):
            self.record_loc = rl
        self.available = True

    def _status_progress(self, key: str) -> tuple[str, float]:
        rec = self.record_loc.get(key)
        if isinstance(rec, str):
            try:
                rec = json.loads(rec)
            except Exception:
                rec = {}
        pct_raw = ""
        if isinstance(rec, dict):
            pct_raw = str(rec.get("percentage") or "").strip()
        if not pct_raw:
            return "unread", 0.0
        try:
            pct = float(pct_raw)
        except Exception:
            return "unread", 0.0
        pct = max(0.0, min(1.0, pct))
        percent = round(pct * 100.0, 2)
        if pct <= 0:
            return "unread", 0.0
        if pct >= 1.0:
            return "finished", 100.0
        return "reading", percent

    def lookup(self, book, path: Path, cfg: dict, pats: list) -> dict | None:
        """把本地书对到 Koodo 的书：md5 → 原路径 → 书名（+作者）兜底。"""
        if not self.available:
            return None
        key = ""
        # 1) md5（最可靠：同一份文件）
        try:
            md5 = _file_md5(path)
        except Exception:
            md5 = ""
        row = self.by_md5.get(md5) if md5 else None
        if row and str(row.get("key")) not in self.deleted:
            key = str(row["key"])
        # 2) 原书绝对路径一致
        if not key:
            try:
                np = os.path.normcase(os.path.normpath(str(path)))
                row = self.by_path.get(np)
                if row and str(row.get("key")) not in self.deleted:
                    key = str(row["key"])
            except Exception:
                pass
        # 3) 书名匹配（只接受唯一命中；多本同名时用作者过滤）
        if not key:
            rows: list[dict] = []
            for cand in (book.title, note_title(book, cfg, pats)):
                nk = norm_key(cand or "")
                if nk and nk in self.by_name:
                    rows = self.by_name[nk]
                    break
            if len(rows) > 1:
                local_authors = [clean_author(a).lower() for a in (book.authors or []) if clean_author(a)]
                filtered = []
                for r in rows:
                    ka = clean_author(r.get("author") or "").lower()
                    if ka and any(a in ka or ka in a for a in local_authors):
                        filtered.append(r)
                rows = filtered if len(filtered) == 1 else ([] if len(rows) > 1 else rows)
            rows = [r for r in rows if str(r.get("key")) not in self.deleted]
            if len(rows) == 1:
                key = str(rows[0]["key"])
        if not key:
            return None
        status, percent = self._status_progress(key)
        return {
            "key": key,
            "shelves": list(self.shelves_by_key.get(key, [])),
            "status": status,
            "progress": percent,
            "progress_text": _fmt_progress(percent),
            "url": f"koodo-reader://open-book?bookKey={key}",
        }
