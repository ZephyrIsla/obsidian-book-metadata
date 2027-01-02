#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Local-only book detail generation engine (M1).

Runs inside Calibre's bundled Python (calibre-debug -e). Uses Calibre's
``calibre.ebooks.metadata.meta.get_metadata`` to read ebook metadata and
covers, and ports the cleaning / naming / template pipeline from the
original ``book_card.py``.

No network access in this module.
"""
from __future__ import annotations

import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from bm_clean import (
    Book,
    _clean_stem,
    apply_clean,
    apply_preserved,
    append_old_body,
    clean_patterns,
    clean_text,
    comic_title_from_stem,
    core_title,
    embed_size_for,
    filename_title,
    fm_book_basename,
    fm_field,
    guess_author_from_name,
    guess_year,
    insert_cover_field,
    keep_old_when_empty,
    norm_isbn,
    norm_key,
    note_target,
    plausible_title,
    read_note,
    render_note,
    safe_name,
    write_note,
)
from bm_douban import Cache as DoubanCache
from bm_enrich import Enricher
from bm_isbn import effective_map, load_map_raw
from bm_koodo import KoodoContext
from bm_proto import log, progress

# ---------------------------------------------------------------------------
# 默认配置（TS 侧传绝对路径，其余都有默认值）
# ---------------------------------------------------------------------------
ENGINE_DEFAULTS: dict = {
    "vault": "",
    "workspace": "",
    "library_dirs": [],
    "out_dir": "",
    "covers_dir": "",
    "template": "",
    "isbn_map": "",
    "state": "",
    "reports_dir": "",
    "lists_dir": "",
    "tables_dir": "",
    "logs_dir": "",
    "cache_dir": "",
    "koodo_dir": "",
    "enrich": {
        "enabled": True,
        "fields": {
            "authors": True, "translators": True, "publisher": True, "year": True,
            "original_title": True, "series": True, "author_bio": True,
            "description": False, "rating": True, "cover": True,
        },
        "fill_only_empty": True,
        "overwrite_fields": ["authors", "translators", "publisher", "year",
                             "original_title", "series", "author_bio"],
        "interval": 1.5,
        "timeout": 15,
        "max_per_run": 1200,
        "cache_ttl_days": 90,
        "block_wait": 60,
        "fail_streak_limit": 3,
    },
    "strategy": "cover_only",            # cover_only / overwrite / skip
    "backup_before_overwrite": True,
    "recursive": True,
    "include_ext": [".epub", ".pdf", ".azw3", ".mobi", ".azw", ".cbz", ".cbr"],
    "exclude_dirs": ["@eaDir", ".obsidian", ".trash", "temp"],
    "filename_template": "{title}({author})",
    "folder_template": "",
    "dir_mapping": "flat",               # flat（平铺）/ mirror（移植书库目录结构）/ koodo_shelf（跟随 Koodo 书架）
    "keep_bilingual_title": True,
    "author_from_filename": True,
    "preserve_fields": ["book_begin", "book_end"],
    "overwrite_keep_old_when_empty": True,
    "overwrite_preserve_body": True,
    "frontmatter_title_from": "filename",
    "language_map": {},
    "cover": {"width": 1200, "quality": 82, "format": "jpeg", "embed_size": "480"},
    "pdf": {"isbn_scan_pages": 3},
    "clean": {
        "strip_patterns": [],
        "trim_site_suffix": True,
        "strip_marketing": True,
        "strip_long_paren": True,
        "max_paren_len": 30,
        "calibre_segments": True,
        "max_bracket_len": 20,
        "bracket_keep": ["精排", "精校", "校对", "排版", "全本", "完结", "插图", "插画",
                         "典藏", "套装", "合集", "扉页"],
        "title_from_filename": True,
        "title_longest": True,
        "drop_foreign_paren": False,
        "max_filename_len": 150,
    },
    "limit": 0,
    "lang": "all",
    "scope": "all",                      # 范围（M4）：all / folder / recent / files / list
    "scope_value": "",
    "report": True,
}


def deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_engine_config(path: Path) -> dict:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return deep_merge(ENGINE_DEFAULTS, raw or {})


# ---------------------------------------------------------------------------
# ISBN 映射（与 book_card.py 相同的采用规则）
# ---------------------------------------------------------------------------
def load_isbn_map_file(path: Path | str) -> dict[str, str]:
    """读 isbn_map.json 的可用 ISBN（采用规则见 bm_isbn：手改永远优先）。"""
    if not path:
        return {}
    return effective_map(load_map_raw(path))


def resolve_isbn(map_isbn: str) -> tuple[str, str]:
    """生成卡片时 ISBN 只认 isbn_map.json（M2 起统一来源）。

    体检通过的元数据号、豆瓣核对过的号、你手改过的号都在 isbn_map 里；
    元数据里没经过体检的号、旧卡片里的号都不再直接采用，避免把错号写进卡片。
    """
    mp = norm_isbn(map_isbn)
    if mp:
        return mp, "isbn_map.json"
    return "", ""


# ---------------------------------------------------------------------------
# 扫描
# ---------------------------------------------------------------------------
def collect(cfg: dict) -> list[Path]:
    exts = {e.lower() for e in (cfg.get("include_ext") or [])}
    skip_dirs = {d.lower() for d in (cfg.get("exclude_dirs") or []) if d}
    vault = Path(cfg.get("vault") or ".")
    out: list[Path] = []
    for raw in cfg.get("library_dirs") or []:
        base = Path(raw)
        if not base.is_absolute():
            base = vault / raw
        if not base.is_dir():
            log(f"[!] 书库目录不存在，跳过：{base}", level="warn")
            continue
        try:
            it = base.rglob("*") if cfg.get("recursive", True) else base.glob("*")
            for p in it:
                try:
                    if not p.is_file() or p.suffix.lower() not in exts:
                        continue
                    if any(part.lower() in skip_dirs or part.startswith(".") for part in p.parts):
                        continue
                    out.append(p)
                except OSError:
                    continue
        except OSError as exc:
            log(f"[!] 扫描书库目录失败：{base}（{exc}）", level="warn")
    return sorted(set(out), key=lambda p: str(p).lower())


def filter_scope(files: list[Path], scope: str, value: str, cfg: dict) -> list[Path]:
    """按范围筛书（体检 / 补搜 / 生成共用）。

    scope：all 全部 / folder 指定文件夹（绝对或库内相对）/ recent 最近 N 天修改 /
    files 指定书名或文件名（一行一个，可只写关键字）/ list 按清单文件（默认 lists/_latest.txt）。
    """
    scope = (scope or "all").lower()
    if scope == "all":
        return files
    if scope == "folder":
        v = (value or "").strip().strip('"')
        if not v:
            return files
        base = Path(v)
        if not base.is_absolute():
            base = Path(cfg.get("vault") or ".") / v
        try:
            root = base.resolve()
        except Exception:  # noqa: BLE001
            return []
        out = []
        for f in files:
            try:
                f.resolve().relative_to(root)
                out.append(f)
            except Exception:  # noqa: BLE001
                continue
        return out
    if scope == "recent":
        try:
            days = max(1, int(str(value or "7").strip()))
        except Exception:  # noqa: BLE001
            days = 7
        cutoff = time.time() - days * 86400
        out = []
        for f in files:
            try:
                if f.stat().st_mtime >= cutoff:
                    out.append(f)
            except OSError:
                continue
        return out
    if scope == "files":
        toks = [x.strip().lower() for x in re.split(r"[\n\r,，;；]+", value or "") if x.strip()]
        if not toks:
            return files
        return [f for f in files if any(t in f.name.lower() for t in toks)]
    if scope == "list":
        v = (value or "").strip().strip('"')
        p = Path(v) if v else (Path(cfg.get("workspace") or ".") / "lists" / "_latest.txt")
        if not p.is_absolute():
            p = Path(cfg.get("vault") or ".") / v
        if not p.exists():
            raise RuntimeError(f"清单文件不存在：{p}")
        wanted = {x.strip() for x in p.read_text(encoding="utf-8").splitlines() if x.strip()}
        return [f for f in files if f.name in wanted]
    return files


def subdir_for(path: Path, cfg: dict, shelves=None) -> str:
    """目录映射（M4）：返回卡片相对 out_dir 的子目录（空 = 平铺在 out_dir）。

    * flat       平铺（默认）
    * mirror     移植书库已有文件夹结构：取书相对所属书库根的父目录
    * koodo_shelf 跟随 Koodo 书架：取该书第一个书架名做一级文件夹
    """
    mode = str(cfg.get("dir_mapping") or "flat").lower()
    if mode == "mirror":
        vault = Path(cfg.get("vault") or ".")
        try:
            fpath = path.resolve()
        except OSError:
            return ""
        best = ""
        best_root = -1
        for raw in cfg.get("library_dirs") or []:
            base = Path(raw)
            if not base.is_absolute():
                base = vault / raw
            try:
                root = base.resolve()
                rel = fpath.relative_to(root)
            except Exception:  # noqa: BLE001
                continue
            # 多个书库根嵌套时，取最具体的那个（最深/最长的根）
            rlen = len(str(root))
            if rlen <= best_root:
                continue
            best_root = rlen
            parent = rel.parent
            best = "" if str(parent) in ("", ".") else parent.as_posix()
        return best
    if mode == "koodo_shelf":
        for s in (shelves or []):
            name = str(s or "").strip()
            if name:
                return safe_name(name, 60)
        return ""
    return ""


# ---------------------------------------------------------------------------
# Calibre 元数据解析
# ---------------------------------------------------------------------------
_PDFTOOL_CACHE: dict[str, str] = {}


def _pdftool(name: str) -> str:
    """找 Calibre 自带的 pdfinfo / pdftotext（app/bin 下）。"""
    if name in _PDFTOOL_CACHE:
        return _PDFTOOL_CACHE[name]
    exe_name = name + (".exe" if os.name == "nt" else "")
    candidates = []
    try:
        candidates.append(Path(sys.executable).resolve().parent / "app" / "bin" / exe_name)
    except Exception:  # noqa: BLE001
        pass
    try:
        candidates.append(Path(sys.executable).resolve().parent / "app" / "bin" / name)
    except Exception:  # noqa: BLE001
        pass
    import shutil as _shutil
    which = _shutil.which(name)
    if which:
        candidates.append(Path(which))
    for c in candidates:
        try:
            if c.exists():
                _PDFTOOL_CACHE[name] = str(c)
                return str(c)
        except OSError:
            continue
    _PDFTOOL_CACHE[name] = ""
    return ""


def _run_quiet(args: list[str], timeout: int) -> bytes:
    kw = {}
    if os.name == "nt":
        kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           timeout=timeout, **kw)
        return r.stdout or b""
    except Exception:  # noqa: BLE001
        return b""


def pdf_pages(path: Path) -> int:
    exe = _pdftool("pdfinfo")
    if not exe:
        return 0
    out = _run_quiet([exe, str(path)], 20).decode("utf-8", "ignore")
    m = re.search(r"^Pages:\s*(\d+)", out, re.M)
    return int(m.group(1)) if m else 0


_ISBN_RE = re.compile(r"(?:ISBN[-:：]?\s*)?((?:97[89][-\s]?)?\d[\d\-\s]{8,16}[\dxX])")


def _find_isbn_text(text: str) -> str:
    for m in _ISBN_RE.finditer(text or ""):
        cand = norm_isbn(m.group(1))
        if cand:
            return cand
    return ""


def pdf_scan_isbn(path: Path, max_pages: int) -> str:
    exe = _pdftool("pdftotext")
    if not exe:
        return ""
    n = max(1, int(max_pages or 3))
    raw = _run_quiet([exe, "-f", "1", "-l", str(n), "-layout", str(path), "-"], 45)
    if not raw:
        return ""
    text = raw.decode("utf-8", "ignore")
    return _find_isbn_text(text)


def _prepare_cover(blob: bytes, cfg: dict) -> tuple[bytes | None, str]:
    """用 Calibre 自带的 PIL 把封面缩到宽 ≤1200 并转 JPEG（质量 82）。"""
    if not blob:
        return None, ""
    try:
        from PIL import Image  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001
        return None, ""
    try:
        im = Image.open(io.BytesIO(blob))
        im.load()
    except Exception:  # noqa: BLE001
        return None, ""
    ccfg = cfg.get("cover") or {}
    width = int(ccfg.get("width", 1200) or 0)
    quality = int(ccfg.get("quality", 82) or 82)
    fmt = str(ccfg.get("format", "jpeg") or "jpeg").lower()
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    if width and im.width > width:
        h = max(1, round(im.height * width / im.width))
        try:
            resample = Image.LANCZOS
        except Exception:  # noqa: BLE001
            resample = Image.BICUBIC
        im = im.resize((width, h), resample)
    buf = io.BytesIO()
    try:
        if fmt == "png":
            im.save(buf, "PNG")
            ext = ".png"
        elif fmt == "webp":
            im.save(buf, "WEBP", quality=quality)
            ext = ".webp"
        else:
            im.save(buf, "JPEG", quality=quality)
            ext = ".jpeg"
    except Exception:  # noqa: BLE001
        return None, ""
    return buf.getvalue(), ext


def _epub_raw_fallback(path: Path) -> tuple[str, str]:
    """Calibre 有时漏读 dc:identifier 里的裸 ISBN 或日期；仅在这些字段缺失时用标准库补读 OPF。"""
    import zipfile

    try:
        with zipfile.ZipFile(path) as zf:
            opf = next((n for n in zf.namelist() if n.lower().endswith(".opf")), "")
            if not opf:
                return "", ""
            txt = zf.read(opf).decode("utf-8", "ignore")
    except Exception:  # noqa: BLE001
        return "", ""
    isbn = ""
    for m in re.finditer(r"<dc:identifier[^>]*>(.*?)</dc:identifier>", txt, re.S | re.I):
        cand = norm_isbn(clean_text(m.group(1)))
        if cand:
            isbn = cand
            break
    year = ""
    m = re.search(r"<dc:date[^>]*>(.*?)</dc:date>", txt, re.S | re.I)
    if m:
        year = guess_year(clean_text(m.group(1)))
    if not year:
        m = re.search(r"dcterms:modified[^>]*>(.*?)<", txt, re.S | re.I)
        if m:
            year = guess_year(clean_text(m.group(1)))
    return isbn, year


_JUNK_AUTHORS = re.compile(r"(?i)^(未知|unknown|未知作者|anonymous|n/?a|none)$")


def _is_junk_author(name: str) -> bool:
    return bool(_JUNK_AUTHORS.match((name or "").strip()))


# ---------------------------------------------------------------------------
# CBZ（漫画压缩包）：本质是图片压缩包；封面走 Calibre，页数 / ComicInfo.xml 自己读
# ---------------------------------------------------------------------------
_CBZ_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".avif", ".jxl"}
_CBZ_XML_MAX = 2 * 1024 * 1024
_COMIC_INFO_KEYS = ("title", "series", "number", "volume", "writer", "penciller", "artist",
                    "publisher", "year", "summary", "genre")


def _cbz_archive_kind(path: Path) -> str:
    """按文件头判断压缩格式：zip / rar（CBR 就是 RAR；不少 .cbz 其实是 RAR 改后缀，反之亦然）。"""
    try:
        with open(path, "rb") as fh:
            sig = fh.read(8)
    except OSError:
        return ""
    if sig.startswith(b"PK\x03\x04") or sig.startswith(b"PK\x05\x06") or sig.startswith(b"PK\x07\x08"):
        return "zip"
    if sig.startswith(b"Rar!\x1a\x07"):
        return "rar"
    return ""


def _parse_comic_info(raw: bytes) -> dict:
    """解析 ComicRack 的 ComicInfo.xml（节点名忽略命名空间），解析失败返回空字典。"""
    import xml.etree.ElementTree as ET

    if not raw:
        return {}
    try:
        root = ET.fromstring(raw)
    except Exception:  # noqa: BLE001
        try:
            txt = raw.decode("utf-8", "ignore")
            root = ET.fromstring(txt[txt.find("<ComicInfo"):] if "<ComicInfo" in txt else txt)
        except Exception:  # noqa: BLE001
            return {}
    out: dict[str, str] = {}
    for el in root.iter():
        tag = str(el.tag).rsplit("}", 1)[-1].lower()
        val = (el.text or "").strip()
        if val and tag in _COMIC_INFO_KEYS and tag not in out:
            out[tag] = val
    return out


def _scan_cbz(path: Path) -> tuple[int, dict, str]:
    """只读扫描 CBZ / CBR（按文件头识别 ZIP / RAR）：返回 (图片页数, ComicInfo 字段, 失败说明)。"""
    kind = _cbz_archive_kind(path)
    if not kind:
        return 0, {}, "无法识别的 CBZ 压缩格式"
    img_count = 0
    raw = None
    note = ""
    try:
        if kind == "zip":
            import zipfile

            with zipfile.ZipFile(path) as zf:
                for zi in zf.infolist():
                    if zi.is_dir():
                        continue
                    name = zi.filename
                    base = os.path.basename(name)
                    if name.startswith("__MACOSX/") or base.startswith("._"):
                        continue
                    if os.path.splitext(base)[1].lower() in _CBZ_IMAGE_EXTS:
                        img_count += 1
                    elif base.lower() == "comicinfo.xml" and raw is None and zi.file_size <= _CBZ_XML_MAX:
                        raw = zf.read(zi)
        else:  # rar
            try:
                from calibre.utils import unrar  # type: ignore[import-not-found]
            except Exception:  # noqa: BLE001
                unrar = None
            if unrar is None:
                note = "CBZ 实为 RAR，当前环境无法列目录"
            else:
                ci_name = ""
                for name in unrar.names(str(path)):
                    sname = str(name)
                    base = os.path.basename(sname)
                    if sname.startswith("__MACOSX/") or base.startswith("._"):
                        continue
                    if os.path.splitext(base)[1].lower() in _CBZ_IMAGE_EXTS:
                        img_count += 1
                    elif base.lower() == "comicinfo.xml" and not ci_name:
                        ci_name = sname
                if ci_name:
                    try:
                        got = unrar.extract_member(str(path), match=re.compile(re.escape(ci_name) + r"$"))
                        if got and got[1]:
                            raw = got[1] if isinstance(got[1], (bytes, bytearray)) else bytes(got[1])
                    except Exception:  # noqa: BLE001
                        pass
    except Exception as exc:  # noqa: BLE001
        note = f"CBZ 内容读取失败：{type(exc).__name__}: {exc}"
        img_count = 0
    return img_count, _parse_comic_info(raw) if raw else {}, note


def _parse_comic_book(path: Path, mi, cfg: dict, want_cover: bool = True, fmt: str = "cbz") -> Book:
    """CBZ / CBR 分支：标题/作者/简介等来自 ComicInfo.xml 或文件名，页数数图片，封面用 Calibre 抽的。"""
    book = Book(path=path, fmt=fmt)
    name_title, name_year = comic_title_from_stem(path.stem)
    pages, info, scan_note = _scan_cbz(path)
    book.pages = pages
    if scan_note:
        book.notes.append(scan_note)

    book.title = clean_text(info.get("title") or "") or _clean_stem(name_title) or _clean_stem(path.stem)
    writer = info.get("writer") or info.get("penciller") or info.get("artist") or ""
    if writer:
        parts = [clean_text(x) for x in re.split(r"\s*[,;，；、&]\s*", writer) if clean_text(x)]
        book.authors = [a for a in parts if not _is_junk_author(a)]
    book.publisher = clean_text(info.get("publisher") or "")
    year = clean_text(info.get("year") or "")
    book.year = year if re.fullmatch(r"(?:19|20)\d{2}", year) else name_year
    genre = info.get("genre") or ""
    if genre:
        book.subjects = [clean_text(x) for x in re.split(r"[,，;；、]\s*", genre) if clean_text(x)][:12]
    series = clean_text(info.get("series") or "")
    number = clean_text(info.get("number") or info.get("volume") or "")
    book.series = f"{series} #{number}" if (series and number) else series
    desc = clean_text(info.get("summary") or "")
    book.description = desc if len(desc) >= 10 else ""

    # 封面：Calibre 能从 ZIP / RAR 的 CBZ/CBR 里抽出 cover_data
    if want_cover:
        cd = getattr(mi, "cover_data", None)
        if cd and len(cd) > 1 and cd[1]:
            blob, src_ext = _prepare_cover(cd[1], cfg)
            if blob:
                book.cover = blob
                book.cover_ext = src_ext or ".jpeg"
                book.cover_from = "calibre"

    if not plausible_title(book.title):
        if book.title:
            book.notes.append(f"元数据标题不可信（{book.title!r}），改用文件名")
        book.title = _clean_stem(path.stem)
    return book


def parse_book(path: Path, cfg: dict, want_cover: bool = True) -> Book:
    """用 Calibre 读 EPUB / PDF / AZW3 / MOBI / AZW 的元数据与封面（want_cover=False 跳过封面，体检用）；
    CBZ / CBR 另走漫画分支：ComicInfo.xml / 文件名 + 图片数页数 + Calibre 封面。"""
    from calibre.ebooks.metadata.meta import get_metadata  # type: ignore[import-not-found]

    ext = path.suffix.lower().lstrip(".")
    book = Book(path=path, fmt=ext)
    with open(path, "rb") as fh:
        mi = get_metadata(fh, ext)

    if ext in ("cbz", "cbr"):
        return _parse_comic_book(path, mi, cfg, want_cover, fmt=ext)

    book.title = clean_text(getattr(mi, "title", "") or "")
    authors = [clean_text(a) for a in (getattr(mi, "authors", None) or []) if clean_text(a)]
    expanded: list[str] = []
    for a in authors:
        # PDF 的 /Author 常把多人塞进一个字符串（“甲；乙”），按旧脚本习惯拆开；
        # EPUB 的 dc:creator 保持原样（多作者本来就是多个条目，单条里的 “；” 不动）
        if ext == "pdf" and re.search(r"[；;、]", a):
            expanded.extend(x.strip() for x in re.split(r"[；;、]", a) if x.strip())
        else:
            expanded.append(a)
    book.authors = [a for a in expanded if not _is_junk_author(a)]
    book.publisher = clean_text(getattr(mi, "publisher", "") or "")
    book.year = guess_year(str(getattr(mi, "pubdate", "") or "")) if getattr(mi, "pubdate", None) else ""
    langs = list(getattr(mi, "languages", None) or [])
    book.language = str(langs[0]) if langs else ""
    book.subjects = [clean_text(t) for t in (getattr(mi, "tags", None) or []) if clean_text(t)][:12]
    book.series = str(getattr(mi, "series", "") or "").strip()
    desc = clean_text(getattr(mi, "comments", "") or "")
    book.description = desc if len(desc) >= 10 else ""
    if desc and len(desc) < 10:
        book.notes.append("简介太短，按空处理")

    # ISBN：Calibre 元数据 → identifiers → PDF 前几页文本
    book.isbn = norm_isbn(getattr(mi, "isbn", "") or "")
    if not book.isbn:
        try:
            ids = mi.get_identifiers() or {}
        except Exception:  # noqa: BLE001
            ids = {}
        val = ids.get("isbn")
        vals = val if isinstance(val, (list, tuple)) else ([val] if val else [])
        for v in vals:
            cand = norm_isbn(str(v))
            if cand:
                book.isbn = cand
                break
    if ext == "pdf":
        book.pages = pdf_pages(path)
        if not book.isbn:
            max_pages = int((cfg.get("pdf") or {}).get("isbn_scan_pages", 3) or 3)
            found = pdf_scan_isbn(path, max_pages)
            if found:
                book.isbn = found
                book.notes.append("ISBN 取自 PDF 前几页文本")
    elif ext == "epub" and (not book.isbn or not book.year):
        raw_isbn, raw_year = _epub_raw_fallback(path)
        if not book.isbn and raw_isbn:
            book.isbn = raw_isbn
        if not book.year and raw_year:
            book.year = raw_year

    # 封面：Calibre 的 cover_data → Pillow 缩放 JPEG
    if want_cover:
        cd = getattr(mi, "cover_data", None)
        if cd and len(cd) > 1 and cd[1]:
            blob, src_ext = _prepare_cover(cd[1], cfg)
            if blob:
                book.cover = blob
                book.cover_ext = src_ext or ".jpeg"
                book.cover_from = "calibre"

    # 标题不可信 → 文件名
    if not plausible_title(book.title):
        if book.title:
            book.notes.append(f"元数据标题不可信（{book.title!r}），改用文件名")
        book.title = _clean_stem(path.stem)

    # 作者缺失（空或“未知”）→ 从文件名括号取
    if not book.authors and cfg.get("author_from_filename", True):
        guess = guess_author_from_name(path.stem)
        if guess:
            book.authors = [guess]
            book.notes.append(f"作者取自文件名：{guess}")

    return book


# ---------------------------------------------------------------------------
# 现有卡片索引与匹配
# ---------------------------------------------------------------------------
def build_index(out_dir: Path) -> tuple[dict[str, Path], dict[str, Path], dict[str, Path]]:
    by_book: dict[str, Path] = {}
    by_title: dict[str, Path] = {}
    by_stem: dict[str, Path] = {}
    if not out_dir.is_dir():
        return by_book, by_title, by_stem
    for md in out_dir.rglob("*.md"):
        try:
            text = read_note(md)
        except Exception:  # noqa: BLE001
            continue
        b = fm_book_basename(text)
        if b:
            by_book.setdefault(b, md)
        t = fm_field(text, "title")
        if t:
            by_title.setdefault(norm_key(t), md)
        st = norm_key(md.stem)
        if st:
            by_stem.setdefault(st, md)
        for k in (norm_key(t), st):
            if len(k) >= 8:
                by_stem.setdefault("~" + k[:8], md)
        for raw in (t, md.stem):
            ck = core_title(raw)
            if len(ck) >= 4:
                by_title.setdefault("&" + ck, md)
    return by_book, by_title, by_stem


def match_note(path: Path, idx: tuple, pats, parsed_title: str = "") -> Path | None:
    """多重匹配：book 双链 → title 字段 → 文件名 → 主干 → 前 8 字兜底。"""
    by_book, by_title, by_stem = idx
    note = by_book.get(path.name.lower())
    if note is not None:
        return note
    cands = []
    if parsed_title:
        cands.append(parsed_title)
    cands.append(apply_clean(_clean_stem(path.stem), pats))
    cands.append(path.stem)
    for t in cands:
        k = norm_key(t)
        if not k:
            continue
        if k in by_title:
            return by_title[k]
        if k in by_stem:
            return by_stem[k]
    for t in cands:
        k = norm_key(t)
        if len(k) < 4:
            continue
        for stem_key, cand in by_stem.items():
            if stem_key.startswith("~"):
                continue
            if stem_key.startswith(k) and 0 <= len(stem_key) - len(k) <= 24:
                return cand
    for t in cands:
        ck = core_title(t)
        if len(ck) >= 4:
            hit = by_title.get("&" + ck)
            if hit:
                return hit
    for t in cands:
        k = norm_key(t)
        if len(k) >= 8:
            hit = by_stem.get("~" + k[:8])
            if hit:
                return hit
    return None


def pick_cover(covers_dir: Path, vault: Path, base: str, ext: str, key: str,
               owners: dict[str, str], used: dict[str, str]) -> tuple[Path, str]:
    n = 1
    while n <= 60:
        name = base + ext if n == 1 else f"{base} ({n}){ext}"
        path = covers_dir / name
        rel = path.relative_to(vault).as_posix()
        owner = owners.get(rel) or used.get(rel)
        if not path.exists() or owner in (None, key):
            used[rel] = key
            return path, rel
        n += 1
    path = covers_dir / f"{base} ({key[-6:]}){ext}"
    rel = path.relative_to(vault).as_posix()
    used[rel] = key
    return path, rel


def _inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------------------
# 报告
# ---------------------------------------------------------------------------
def write_report(rep_dir: Path, created, cover_added, skipped, failed,
                 renamed=None, no_isbn=None, isbn_src=None, isbn_conflicts=None,
                 orphans=None, started: dt.datetime | None = None, enrich=None) -> Path:
    rep_dir.mkdir(parents=True, exist_ok=True)
    renamed = renamed or []
    isbn_src = isbn_src or []
    isbn_conflicts = isbn_conflicts or []
    new_n = sum(1 for c in created if c[2] == "新建")
    rewrite_n = sum(1 for c in created if c[2] == "重写")
    lines = [
        "# 书卡运行报告" + ("（含联网补全）" if (enrich or {}).get("enabled") else "（未联网）"),
        "",
        f"时间：{dt.datetime.now():%Y-%m-%d %H:%M:%S}",
        "",
        "## 汇总",
        "",
        f"- 新建：{new_n} 篇",
        f"- 重写：{rewrite_n} 篇",
        f"- 改名：{len(renamed)} 篇",
        f"- 补封面：{len(cover_added)} 篇",
        f"- 跳过：{len(skipped)} 篇",
        f"- 失败：{len(failed)} 篇",
        f"- 无 ISBN：{len(no_isbn or [])} 本",
        "",
    ]

    if isbn_src or no_isbn:
        cnt: dict[str, int] = {}
        for _, _, s in isbn_src:
            cnt[s] = cnt.get(s, 0) + 1
        lines += [
            "## ISBN 从哪来的",
            "",
            "| 来源 | 本数 | 什么时候用 |",
            "| --- | --- | --- |",
            f"| isbn_map.json | {cnt.get('isbn_map.json', 0)} | 唯一来源：体检通过的元数据号、豆瓣核对过的号、你手改的号 |",
            f"| 没有 ISBN | {len(no_isbn or [])} | isbn_map 里没有有效条目（还没体检 / 待补搜 / 已停用） |",
            "",
        ]
        for src in ("isbn_map.json",):
            rows = [(t, i) for t, i, s in isbn_src if s == src]
            if not rows:
                continue
            lines += [f"<details><summary>{src}（{len(rows)} 本）</summary>", ""]
            lines += [f"- {t}：`{i}`" for t, i in rows]
            lines += ["", "</details>", ""]
        if isbn_conflicts:
            lines += [
                f"### ISBN 被换掉的（{len(isbn_conflicts)} 本）",
                "",
                "元数据或旧卡片里的 ISBN 和这次采用的不一致。现在 ISBN 只认 "
                "isbn_map.json，下面列出来给你对一眼：",
                "",
                "| 书名 | 元数据 ISBN | 卡片 ISBN | 这次采用 | 来源 |",
                "| --- | --- | --- | --- | --- |",
            ]
            lines += [f"| {t} | {f'`{meta}`' if meta else '—'} | {f'`{card}`' if card else '—'} "
                      f"| `{new}` | {src} |"
                      for t, meta, card, new, src in isbn_conflicts]
            lines.append("")

    if enrich is not None and enrich.get("enabled"):
        lines += ["## 联网补全（按 ISBN 查豆瓣）", "",
                  f"- 请求：{enrich.get('requests', 0)} 次（缓存命中 {enrich.get('cache_hits', 0)}）",
                  f"- 补到内容：{enrich.get('filled', 0)} 本"]
        if enrich.get("disabled"):
            lines.append(f"- **已熔断**：{enrich.get('disabled_reason') or '—'}")
        reasons = enrich.get("reasons") or {}
        if reasons:
            lines.append("- 没补到的原因：" + "、".join(f"{k} {v}" for k, v in
                                                sorted(reasons.items(), key=lambda x: -x[1])))
            items = enrich.get("reason_items") or {}
            for k, names in items.items():
                if not names:
                    continue
                lines += ["", f"<details><summary>{k}（{reasons.get(k, len(names))} 本）</summary>", ""]
                lines += [f"- {n}" for n in names[:60]] + ["", "</details>"]
        lines.append("")
    elif enrich is not None:
        lines += ["## 联网补全", "", "- 未开启（只用本地元数据）", ""]

    if renamed:
        lines += ["## 改名明细", "", "| 旧文件名 | 新文件名 |", "| --- | --- |"]
        lines += [f"| {o} | {n} |" for o, n in renamed]
        lines.append("")

    if no_isbn:
        lines += [f"## 没有 ISBN 的书（{len(no_isbn)} 本）", ""]
        lines += [f"- {t}" for t in no_isbn] + [""]

    if created:
        lines += ["## 新建 / 重写", "", "| 书名 | 操作 | 源文件 |", "| --- | --- | --- |"]
        lines += [f"| {t} | {a} | {p.name} |" for p, t, a in created]
        lines.append("")
    if cover_added:
        lines += ["## 补封面", ""] + [f"- {n}" for _, n in cover_added] + [""]
    if skipped:
        lines += ["## 跳过", "", "| 卡片 | 源文件 | 原因 |", "| --- | --- | --- |"]
        lines += [f"| {note} | {p.name} | {why} |" for p, note, why in skipped] + [""]
    if failed:
        lines += ["## 失败", ""] + [f"- `{p.name}`：{e}" for p, e in failed] + [""]
    if orphans:
        lines += [f"## 没对上源文件的卡片（{len(orphans)} 篇）", ""]
        lines += [f"- {m.name}" for m in orphans[:80]] + [""]
    name = f"书卡报告-{dt.datetime.now():%Y%m%d-%H%M%S}.md"
    out = rep_dir / name
    write_note(out, "\n".join(lines) + "\n")
    return out


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def run_generate(raw_cfg: dict) -> dict:
    cfg = deep_merge(ENGINE_DEFAULTS, raw_cfg or {})
    vault = Path(cfg.get("vault") or "")
    if not vault.is_dir():
        raise RuntimeError(f"库目录不存在：{vault}")
    out_dir = Path(cfg["out_dir"])
    covers_dir = Path(cfg["covers_dir"])
    if not _inside(out_dir, vault):
        raise RuntimeError(f"输出目录必须在库内：{out_dir}")
    if not _inside(covers_dir, vault):
        raise RuntimeError(f"封面目录必须在库内：{covers_dir}")

    tpl_path = Path(cfg.get("template") or "")
    if not tpl_path.exists():
        alt = Path(cfg.get("workspace") or "") / "template.md"
        if alt.exists():
            tpl_path = alt
        else:
            raise RuntimeError(f"找不到模板文件：{tpl_path}")
    tpl = tpl_path.read_text(encoding="utf-8", errors="replace")

    strategy = str(cfg.get("strategy") or "cover_only")
    if strategy not in ("cover_only", "overwrite", "skip"):
        raise RuntimeError(f"未知的写卡策略：{strategy}")

    pats = clean_patterns(cfg)
    all_files = collect(cfg)
    scope = str(cfg.get("scope") or "all").lower()
    scope_value = str(cfg.get("scope_value") or "")
    scoped = scope != "all"
    files = filter_scope(all_files, scope, scope_value, cfg) if scoped else all_files
    total_all = len(files)
    limit = int(cfg.get("limit") or 0)
    if limit > 0:
        files = files[:limit]
    total = len(files)

    log("=" * 60)
    log(f"书库：{', '.join(str(x) for x in (cfg.get('library_dirs') or []))}")
    log(f"输出：{out_dir}    封面：{covers_dir}")
    log(f"模板：{tpl_path}")
    log(f"策略：{strategy}    待处理：{total} 本" + (f"（源共 {total_all} 本，limit={limit}）" if limit else ""))
    if scoped:
        log(f"范围：{scope} {scope_value}".rstrip() + (f"（书库共 {len(all_files)} 本）" if all_files else ""))
    dir_mode = str(cfg.get("dir_mapping") or "flat").lower()
    dir_label = {"flat": "平铺", "mirror": "移植书库目录结构", "koodo_shelf": "跟随 Koodo 书架"}.get(
        dir_mode, dir_mode)
    log(f"目录映射：{dir_label}")
    log("=" * 60)

    if total == 0:
        log("[!] 没找到可处理的电子书（检查书库目录、递归开关和排除目录）", level="warn")
        return {
            "ok": True,
            "summary": {"total": 0, "new": 0, "rewrite": 0, "cover_added": 0,
                        "skipped": 0, "failed": 0, "renamed": 0, "no_isbn": 0,
                        "orphans": 0},
            "report": "",
        }

    idx = build_index(out_dir)
    isbn_map = load_isbn_map_file(cfg.get("isbn_map") or "")
    if isbn_map:
        log(f"ISBN 映射表：{len(isbn_map)} 条")

    # 联网补全（M3）：只按 ISBN 查豆瓣；map 里没有有效 ISBN 就不查
    enrich_cfg = cfg.get("enrich") or {}
    cache_path = cfg.get("cache_dir") or str(Path(cfg.get("workspace") or ".") / "cache" / "douban.json")
    dcache = DoubanCache(cache_path, int(enrich_cfg.get("cache_ttl_days") or 90))
    enricher = Enricher(cfg, dcache)
    if enricher.enabled:
        log("联网补全：开启（按 ISBN 查豆瓣；无 ISBN 的书不查）")
    else:
        log("联网补全：关闭（只用本地元数据）")

    # Koodo Reader：只读；没填目录 / 目录无效 / 没这本书时占位符输出为空
    koodo_dir = str(cfg.get("koodo_dir") or "").strip()
    kctx = KoodoContext(koodo_dir) if koodo_dir else None
    if kctx and kctx.available:
        log(f"Koodo：已读取 {kctx.book_count} 本书（只读）")
    elif koodo_dir:
        log(f"[!] Koodo 目录不可用（{kctx.reason if kctx else 'error'}），相关占位符留空",
            level="warn")
    else:
        log("Koodo：未设置数据目录，bookshelves / status / reading_progress / koodo 留空")

    state_path = Path(cfg.get("state") or "")
    state: dict = {"version": 1, "books": {}}
    if str(state_path) and state_path.exists():
        try:
            raw_state = json.loads(state_path.read_text(encoding="utf-8"))
            if isinstance(raw_state, dict):
                if isinstance(raw_state.get("books"), dict):
                    state = raw_state
                    state.setdefault("version", 1)
                elif all(isinstance(v, dict) for v in raw_state.values()):
                    # 兼容旧版平铺状态文件
                    state = {"version": 1, "books": raw_state}
        except Exception:  # noqa: BLE001
            state = {"version": 1, "books": {}}
    books_state: dict = state.setdefault("books", {})
    owners = {v.get("cover"): k for k, v in books_state.items()
              if isinstance(v, dict) and v.get("cover")}
    used_covers: dict[str, str] = {}

    created: list = []
    cover_added: list = []
    skipped: list = []
    failed: list = []
    renamed: list = []
    koodo_matched = 0
    no_isbn_titles: list[str] = []
    isbn_src_rows: list[tuple[str, str, str]] = []
    isbn_conflicts: list[tuple[str, str, str, str, str]] = []
    matched_notes: set = set()

    for i, path in enumerate(files, 1):
        progress(i, total, path.name)
        tag = f"[{i}/{total}] {path.name[:56]}"
        key = str(path.resolve())
        try:
            book = parse_book(path, cfg)
            note = match_note(path, idx, pats, book.title)
            old_text = read_note(note) if (note and note.exists()) else ""
            if note and note.exists():
                matched_notes.add(note)

            card_isbn = norm_isbn(fm_field(old_text, "isbn")) if old_text else ""
            meta_isbn_raw = norm_isbn(book.isbn)
            book.isbn, book.isbn_src = resolve_isbn(isbn_map.get(path.name, ""))
            if book.isbn_src == "isbn_map.json":
                book.notes.append("ISBN 取自 isbn_map")

            # Koodo Reader 数据：bookshelves / status / reading_progress / koodo
            shelves: list = []
            if kctx and kctx.available:
                kinfo = kctx.lookup(book, path, cfg, pats)
                if kinfo:
                    shelves = list(kinfo.get("shelves") or [])
                    book.bookshelves = shelves
                    book.koodo_status = kinfo.get("status") or ""
                    book.reading_progress = kinfo.get("progress_text") or ""
                    book.koodo_url = kinfo.get("url") or ""
                    koodo_matched += 1

            if note and note.exists() and strategy == "skip":
                skipped.append((path, note.name, "已有卡片"))
                log(f"{tag} → 跳过（已有卡片）")
                continue
            if old_text and fm_field(old_text, "cover") and strategy == "cover_only":
                skipped.append((path, note.name, "已有封面"))
                log(f"{tag} → 跳过（已有封面）")
                continue

            # M3 联网补全：有有效 ISBN（来自 isbn_map）才查；按字段开关合并
            if enricher.enabled and book.isbn:
                enricher.fetch(book)

            show = filename_title(book, cfg, pats)
            if book.isbn:
                isbn_src_rows.append((show, book.isbn, book.isbn_src or "来源不明"))
            else:
                no_isbn_titles.append(show)
            if book.isbn and ((meta_isbn_raw and meta_isbn_raw != book.isbn)
                              or (card_isbn and card_isbn != book.isbn)):
                isbn_conflicts.append((show, meta_isbn_raw, card_isbn, book.isbn,
                                       book.isbn_src or "来源不明"))

            old_cover = ""
            if old_text:
                m_cov = re.search(r"\[\[(.+?)\]\]", fm_field(old_text, "cover"))
                if m_cov:
                    old_cover = m_cov.group(1)

            cover_link = ""
            cover_path: Path | None = None
            if book.cover:
                base = safe_name(filename_title(book, cfg, pats), 70)
                ext = book.cover_ext or ".jpeg"
                reused = False
                if old_cover and strategy == "overwrite":
                    old_path = vault / old_cover
                    if old_path.exists():
                        new_path = covers_dir / (base + old_path.suffix)
                        if new_path.resolve() != old_path.resolve() and not new_path.exists():
                            covers_dir.mkdir(parents=True, exist_ok=True)
                            old_path.parent.mkdir(parents=True, exist_ok=True)
                            try:
                                old_path.rename(new_path)
                            except OSError:
                                pass
                        if new_path.exists():
                            cover_path = new_path
                            cover_link = new_path.relative_to(vault).as_posix()
                            used_covers[cover_link] = key
                            reused = True
                if not reused:
                    cover_path, cover_link = pick_cover(
                        covers_dir, vault, base, ext, key, owners, used_covers)
                    covers_dir.mkdir(parents=True, exist_ok=True)
                    cover_path.write_bytes(book.cover)

            emb = embed_size_for(cover_path, str((cfg.get("cover") or {}).get("embed_size") or ""))
            subdir = subdir_for(path, cfg, shelves)
            target = note if (note and note.exists()) else note_target(cfg, book, pats, subdir)
            if not (note and note.exists()):
                n = 2
                while target.exists() and norm_key(fm_field(read_note(target), "title")) != norm_key(book.title):
                    target = target.with_name(f"{target.stem} ({n}){target.suffix}")
                    n += 1

            if note and note.exists():
                if strategy == "overwrite":
                    if cfg.get("backup_before_overwrite", True):
                        bak = note.with_suffix(note.suffix + f".bak-{dt.datetime.now():%Y%m%d%H%M%S}")
                        try:
                            bak.write_bytes(note.read_bytes())
                        except OSError:
                            pass
                    text = render_note(cfg, book, tpl, cover_link, path.name, embed=emb)
                    text = apply_preserved(text, old_text, cfg.get("preserve_fields") or [])
                    if cfg.get("overwrite_keep_old_when_empty", True):
                        text = keep_old_when_empty(text, old_text)
                    if cfg.get("overwrite_preserve_body", True):
                        text = append_old_body(text, old_text)
                    desired = note_target(cfg, book, pats, subdir)
                    if desired.resolve() != note.resolve():
                        n = 2
                        final = desired
                        while final.exists() and final.resolve() != note.resolve():
                            final = desired.with_name(f"{desired.stem} ({n}){desired.suffix}")
                            n += 1
                        write_note(final, text)
                        try:
                            note.unlink()
                        except OSError:
                            pass
                        matched_notes.discard(note)
                        matched_notes.add(final)
                        renamed.append((note.name, final.name))
                        log(f"{tag} → 《{show}》 重写 + 改名：{note.name} → {final.name}")
                        note = final
                        target = final
                    else:
                        write_note(note, text)
                        log(f"{tag} → 《{show}》 重写")
                    created.append((path, show, "重写"))
                else:
                    if cover_link:
                        new_text = insert_cover_field(
                            old_text, cover_link, True, emb)
                        if new_text != old_text:
                            write_note(note, new_text)
                            cover_added.append((path, note.name))
                            log(f"{tag} → 补 cover：{note.name}")
                        else:
                            skipped.append((path, note.name, "无需改动"))
                    else:
                        skipped.append((path, note.name, "没取到封面"))
                        log(f"{tag} → 跳过（没取到封面）")
            else:
                write_note(target, render_note(cfg, book, tpl, cover_link, path.name, embed=emb))
                matched_notes.add(target)
                idx[0][path.name.lower()] = target
                _t = norm_key(fm_field(read_note(target), "title"))
                if _t:
                    idx[1][_t] = target
                    idx[2].setdefault(_t, target)
                    if len(_t) >= 8:
                        idx[2].setdefault("~" + _t[:8], target)
                created.append((path, show, "新建"))
                log(f"{tag} → 《{show}》 新建 封面:{book.cover_from or '无'}")

            try:
                st = path.stat()
                books_state[key] = {
                    "size": st.st_size,
                    "mtime": int(st.st_mtime),
                    "note": str(target),
                    "cover": cover_link,
                    "updated_at": dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                }
            except OSError:
                pass
        except Exception as exc:  # noqa: BLE001
            failed.append((path, f"{type(exc).__name__}: {exc}"))
            log(f"{tag} × 失败：{exc}", level="error")

    # 联网补全收尾：存缓存
    try:
        dcache.save()
    except Exception:  # noqa: BLE001
        pass
    enrich_stats = enricher.stats() if enricher.enabled else {"enabled": False}
    if enricher.enabled:
        log(f"联网补全：请求 {enricher.requests} 次（缓存命中 {enricher.cache_hits}）、补到 {enricher.filled} 本"
            + (f"；已熔断：{enricher.disabled_reason}" if enricher.disabled else "")
            + (f"；原因：{enricher.reasons}" if enricher.reasons else ""))

    # 状态落盘
    if str(state_path):
        try:
            write_note(state_path, json.dumps(state, ensure_ascii=False, indent=1) + "\n")
        except OSError as exc:
            log(f"[!] 状态文件写入失败：{exc}", level="warn")

    # 孤立卡片
    orphans: list[Path] = []
    if strategy == "overwrite" and not scoped:
        if out_dir.is_dir():
            for md in out_dir.rglob("*.md"):
                if md.name.startswith("_") or md in matched_notes:
                    continue
                orphans.append(md)
    elif scoped:
        log("范围限定运行：跳过孤立卡片检查")

    report_path = ""
    if cfg.get("report", True) and str(cfg.get("reports_dir") or ""):
        try:
            rp = write_report(
                Path(cfg["reports_dir"]), created, cover_added, skipped, failed,
                renamed=renamed, no_isbn=no_isbn_titles,
                isbn_src=isbn_src_rows, isbn_conflicts=isbn_conflicts, orphans=orphans,
                enrich=enrich_stats)
            report_path = str(rp)
        except Exception as exc:  # noqa: BLE001
            log(f"[!] 报告写入失败：{exc}", level="warn")

    new_n = sum(1 for c in created if c[2] == "新建")
    rewrite_n = sum(1 for c in created if c[2] == "重写")
    summary = {
        "total": total,
        "new": new_n,
        "rewrite": rewrite_n,
        "cover_added": len(cover_added),
        "skipped": len(skipped),
        "failed": len(failed),
        "renamed": len(renamed),
        "no_isbn": len(no_isbn_titles),
        "orphans": len(orphans),
        "koodo_available": bool(kctx and kctx.available),
        "koodo_matched": koodo_matched,
        "enrich_enabled": bool(enricher.enabled),
        "enrich_requests": enricher.requests if enricher.enabled else 0,
        "enrich_filled": enricher.filled if enricher.enabled else 0,
        "enrich_disabled": bool(enricher.disabled) if enricher.enabled else False,
        "enrich_reason": enricher.disabled_reason if enricher.enabled else "",
        "report": report_path,
        "failed_items": [f"{p.name}: {e}" for p, e in failed[:10]],
    }
    log("")
    log(f"完成：新建 {new_n} 篇，重写 {rewrite_n} 篇，补封面 {len(cover_added)} 篇，"
        f"跳过 {len(skipped)} 篇，失败 {len(failed)} 篇"
        + (f"，改名 {len(renamed)} 篇" if renamed else ""))
    if kctx and kctx.available:
        log(f"Koodo 匹配：{koodo_matched}/{total} 本")
    if orphans:
        log(f"[!] 有 {len(orphans)} 篇卡片没对上源文件（报告末尾列出）", level="warn")
    if report_path:
        log(f"报告：{report_path}")
    return {"ok": True, "summary": summary, "report": report_path}
