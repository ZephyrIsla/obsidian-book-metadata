#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Cleaning, naming, YAML and template helpers (ported from book_card.py).

Pure stdlib: no Calibre imports here, so this module can also be unit-tested
with a normal Python interpreter.
"""
from __future__ import annotations

import datetime as dt
import html as html_lib
import os
import posixpath
import re
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class Book:
    path: Path
    fmt: str = ""
    title: str = ""
    authors: list[str] = field(default_factory=list)
    publisher: str = ""
    year: str = ""
    isbn: str = ""
    isbn_src: str = ""          # isbn_map.json / 元数据 / 卡片手填
    language: str = ""
    subjects: list[str] = field(default_factory=list)
    description: str = ""
    pages: int = 0
    translator: list[str] = field(default_factory=list)
    original_title: str = ""
    series: str = ""
    author_bio: str = ""
    links: dict = field(default_factory=dict)
    cover: bytes | None = None
    cover_ext: str = ""
    cover_from: str = ""
    enriched: str = ""
    rating: str = ""            # 豆瓣评分（M3，联网补全；默认模板不显示，占位符 {{y.rating}}）
    # Koodo Reader 提供的字段（没设置/没对上时保持空）
    bookshelves: list[str] = field(default_factory=list)
    koodo_status: str = ""
    koodo_url: str = ""
    reading_progress: str = ""
    notes: list[str] = field(default_factory=list)

    @property
    def author(self) -> str:
        return self.authors[0] if self.authors else ""


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------
def safe_name(text: str, limit: int = 90) -> str:
    text = (text or "").replace("\u3000", " ")
    text = re.sub(r'[\\/:*?"<>|#^\[\]]', " ", text)
    text = re.sub(r"[\x00-\x1f]", "", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if limit and len(text) > limit:
        cut = text[:limit]
        for sep in (" ", "·", "：", ":", "，", ",", "；", ";"):
            idx = cut.rfind(sep)
            if idx >= max(limit // 2, 10):
                cut = cut[:idx]
                break
        text = cut.rstrip(" .-_—–·：:，,；;") + "…"
    return text or "未命名"


def clean_text(text: str) -> str:
    if not text:
        return ""
    text = re.sub(r"<!\[CDATA\[|\]\]>", " ", str(text))
    text = re.sub(r"(?is)<(script|style).*?</\1>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</p\s*>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = html_lib.unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n\s*\n\s*\n+", "\n\n", text)
    return text.strip()


def norm_isbn(raw: str) -> str:
    if not raw:
        return ""
    digits = re.sub(r"[^0-9Xx]", "", str(raw))
    if len(digits) in (10, 13) and (digits.startswith(("978", "979")) or len(digits) == 10):
        return digits.upper()
    return ""


_JUNK_TITLE = re.compile(
    r"(?i)^(a|b|c|untitled|unknown|title|document\d*|microsoft word.*|无标题|未命名|新建.*|扫描.*)$")


def plausible_title(text: str) -> bool:
    t = (text or "").strip()
    if len(t) < 2:
        return False
    if _JUNK_TITLE.match(t):
        return False
    return bool(re.search(r"\w", t))


def detect_lang(book: "Book") -> str:
    """判断中文/英文书：先看元数据 language，再看书名里有没有汉字。"""
    lang = (book.language or "").strip().lower()
    if lang.startswith("zh") or lang in ("chi", "zho", "chinese"):
        return "zh"
    if lang.startswith("en") or lang in ("eng", "english"):
        return "en"
    text = book.title or book.path.stem
    return "zh" if re.search(r"[\u4e00-\u9fff]", text) else "en"


# Calibre / ISO-639-2 → 常用两字母代码（与旧卡里的 zh / en 保持一致）
_LANG3 = {
    "zho": "zh", "chi": "zh", "zh": "zh",
    "eng": "en", "en": "en",
    "jpn": "ja", "ja": "ja",
    "fre": "fr", "fra": "fr", "fr": "fr",
    "ger": "de", "deu": "de", "de": "de",
    "spa": "es", "es": "es",
    "rus": "ru", "ru": "ru",
    "ita": "it", "it": "it",
    "kor": "ko", "ko": "ko",
    "por": "pt", "pt": "pt",
    "ara": "ar", "ar": "ar",
    "lat": "la", "la": "la",
    "gre": "el", "ell": "el", "el": "el",
    "dut": "nl", "nld": "nl", "nl": "nl",
    "swe": "sv", "sv": "sv",
    "pol": "pl", "pl": "pl",
    "tur": "tr", "tr": "tr",
    "vie": "vi", "vi": "vi",
    "per": "fa", "fas": "fa",
    "heb": "he", "he": "he",
    "hin": "hi", "hi": "hi",
    "tha": "th", "th": "th",
    "ind": "id", "id": "id",
}


def language_for(book: "Book", cfg: dict) -> str:
    """frontmatter 里的 language：language_map 优先，其次 ISO-639-2 → 两字母，最后按书名猜。"""
    raw = (book.language or "").strip()
    if not raw:
        return detect_lang(book) if book.title else ""
    mapped = ((cfg.get("language_map") or {}).get(raw.lower()) or "").strip()
    if mapped:
        return mapped
    low = raw.lower()
    if low in _LANG3:
        return _LANG3[low]
    base = re.split(r"[-_]", low)[0]
    if base in _LANG3:
        return _LANG3[base]
    return base


def guess_year(raw: str) -> str:
    if not raw:
        return ""
    m = re.search(r"(1[5-9]\d{2}|20\d{2})", str(raw))
    return m.group(1) if m else ""


# --- YAML 输出 ---------------------------------------------------------------
_PLAIN_OK = re.compile(r"^[\w\u4e00-\u9fff][\w\u4e00-\u9fff .,'’()（）·&+/–—\-]*$")
_LOOKS_TYPED = re.compile(r"(?i)^(true|false|null|yes|no|on|off|~|-?\d+(\.\d+)?)$")


def y_scalar(value) -> str:
    """尽量裸写（和旧卡风格一致），遇到特殊字符再加引号。"""
    s = "" if value is None else str(value)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return '""'
    if _PLAIN_OK.match(s) and not _LOOKS_TYPED.match(s):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def y_list(items) -> str:
    vals = [y_scalar(v) for v in (items or []) if str(v).strip()]
    return "[" + ", ".join(vals) + "]"


def y_num(value) -> str:
    try:
        n = int(value)
        return str(n) if n > 0 else '""'
    except Exception:  # noqa: BLE001
        return '""'


def y_plain_number(value) -> str:
    """不强制加引号的数字：阅读进度这种 0 / 0.22 / 100 用；空值写 "". """
    if value is None or str(value).strip() == "":
        return '""'
    try:
        f = float(value)
    except Exception:  # noqa: BLE001
        return '""'
    if abs(f - round(f)) < 1e-9:
        return str(int(round(f)))
    return f"{f:.2f}".rstrip("0").rstrip(".")


_NAT_PREFIX = re.compile(
    r"^\[\s*(%s)\s*\]\s*(.+)$" % (r"美|英|法|德|日|俄|意|加|澳|韩|印|西|荷|中|台|港|"
                                        r"西班牙|葡萄牙|瑞典|奥地利|瑞士|以色列|希腊|新西兰|爱尔兰"))


def md_link(text: str, url: str = "", nationality_outside: bool = False) -> str:
    """生成 markdown 外链；作者这种 `[美] 名字` 把国籍留在链接外，否则方括号会破坏语法。"""
    t = (text or "").strip()
    if nationality_outside:
        m = _NAT_PREFIX.match(t)
        if m:
            return f"[{m.group(1)}] {md_link(m.group(2).strip(), url)}"
    if not url or not t:
        return t
    return f"[{t}]({url})"


def build_book_links(book: "Book") -> str:
    """正文里的「书籍信息」块：第一行是书自己的链接，其余几项挤一行。

    排序：豆瓣条目 / 作者 / 译者 / 丛书 / 出版社。
    没有条目地址但有 ISBN 时，用 douban 的 /isbn/ 跳转链接兜底——不用联网也能点开。
    """
    L = book.links or {}
    parts: list[str] = []
    if L.get("link_author"):
        parts.append("作者：" + "、".join(md_link(t, u, True) for t, u in L["link_author"]))
    if L.get("link_translator"):
        parts.append("译者：" + "、".join(md_link(t, u) for t, u in L["link_translator"]))
    if L.get("link_series"):
        t, u = L["link_series"]
        parts.append(f"丛书：{md_link(t, u)}")
    if L.get("link_publisher"):
        t, u = L["link_publisher"]
        parts.append(f"出版社：{md_link(t, u)}")

    url = L.get("subject_url") or ""
    if not url and book.isbn:
        url = f"https://book.douban.com/isbn/{book.isbn}/"

    rows: list[str] = []
    if url:
        rows.append(f"[豆瓣条目]({url})")
    if parts:
        rows.append(" ｜ ".join(parts))
    if not rows:
        return ""
    return "> [!info] 书籍信息\n" + "\n".join("> - " + r for r in rows)


def _jpeg_size(blob: bytes) -> tuple[int, int]:
    i = 2
    while i + 9 < len(blob):
        if blob[i] != 0xFF:
            i += 1
            continue
        marker = blob[i + 1]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB):
            return int.from_bytes(blob[i + 7:i + 9], "big"), int.from_bytes(blob[i + 5:i + 7], "big")
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        i += 2 + int.from_bytes(blob[i + 2:i + 4], "big")
    return 0, 0


def img_dims(path: Path) -> tuple[int, int]:
    """读封面像素尺寸（jpg / png / webp-VP8X），读不到返回 (0,0)。"""
    try:
        head = Path(path).read_bytes()[:65536]
    except Exception:  # noqa: BLE001
        return (0, 0)
    ext = Path(path).suffix.lower()
    if ext in (".jpg", ".jpeg") or head[:2] == b"\xff\xd8":
        return _jpeg_size(head)
    if ext == ".png" or head[:8] == b"\x89PNG\r\n\x1a\n":
        if len(head) >= 24:
            return (int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big"))
        return (0, 0)
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP" and head[12:16] == b"VP8X":
        if len(head) >= 30:
            w = int.from_bytes(head[24:27], "little") + 1
            h = int.from_bytes(head[27:30], "little") + 1
            return (w, h)
    return (0, 0)


def embed_size_for(cover_path: Path | None, spec: str) -> str:
    """把封面显示尺寸算成 "宽x高"，等比缩到「最长边 = spec」；spec 写 WxH 就按原样强制。"""
    spec = (spec or "").strip().lower()
    if not spec or spec in ("none", "0"):
        return ""
    if "x" in spec:
        a, b = [x.strip() for x in spec.split("x", 1)]
        if a.isdigit() and b.isdigit():
            return f"{a}x{b}"
        target = a or b
    else:
        target = spec
    if not target.isdigit():
        return ""
    side = int(target)
    w, h = img_dims(cover_path) if cover_path else (0, 0)
    if w and h:
        scale = side / max(w, h)
        return f"{max(1, round(w * scale))}x{max(1, round(h * scale))}"
    return str(side)


def embed_link(link: str, size: str = "") -> str:
    if not link:
        return ""
    return f"![[{link}|{size}]]" if size else f"![[{link}]]"


def y_block(text: str, indent: str = "  ", max_lines: int = 60) -> str:
    """多行文本用 YAML 块标量写，避免整段挤成一行。"""
    t = (text or "").strip()
    if not t:
        return '""'
    lines = [ln.strip() for ln in t.splitlines() if ln.strip()][:max_lines]
    return "|-\n" + "\n".join(indent + ln for ln in lines)


def y_link(target: str) -> str:
    return f'"[[{target}]]"' if target else '""'


def repair_yaml_block(block: str) -> str:
    """兜底：未加引号又含 ": " 的值补上引号，避免整段 YAML 失效。"""
    out = []
    for line in block.splitlines():
        m = re.match(r"^([A-Za-z_][\w\-]*):\s+(.+)$", line)
        if m:
            key, val = m.group(1), m.group(2)
            if not val.startswith(('"', "'", "[", "{", "|", ">")) and ": " in val:
                line = f'{key}: "' + val.replace('"', '\\"') + '"'
        out.append(line)
    return "\n".join(out)


# ---------------------------------------------------------------------------
# 清洗管道
# ---------------------------------------------------------------------------
def _clean_stem(stem: str) -> str:
    """只清明显的噪声后缀，不动机点/连字符，避免把 “Book v2.1” 弄成 “Book v2 1”。"""
    s = re.sub(r"[（(【\[]\s*(扫描版|影印版|清晰版|完整版|epub|pdf|mobi|azw3|azw|cbz|cbr)\s*[)）】\]]", " ", stem, flags=re.I)
    s = s.replace("_", " ")
    return re.sub(r"\s{2,}", " ", s).strip(" -") or stem


_CBZ_YEAR_TAIL = re.compile(
    r"\s*[（(\[【]\s*((?:19|20)\d{2})\s*[)）\]】](?:\s*[（(\[【][^（）()\[\]【】]*[)）\]】])*\s*$")


def comic_title_from_stem(stem: str) -> tuple[str, str]:
    """漫画（CBZ）文件名清洗：去掉末尾 “(年份) + 成串括号标签” 的发布/扫描尾巴，并取出年份。

    例：``Hilda 01 ... (2010) (Digital) (WuzzleScans)`` → ``("Hilda 01 ...", "2010")``。
    没有年份尾巴的（如 ``Paper Girls Compendium``）原样返回，年份为空。
    """
    s = (stem or "").strip()
    m = _CBZ_YEAR_TAIL.search(s)
    if not m:
        return s, ""
    head = s[:m.start()].strip(" -_—–·:：,，")
    if not head:
        return s, ""
    return head, m.group(1)


_SITE_ANY = re.compile(
    r"\s*[（(\[][^）)\]]*(?:z-library|z-lib|zlibrary|1lib|kindle|annas-archive)[^）)\]]*[）)\]]", re.I)
_TRAIL_SITE = re.compile(r"\s*[—–\-]\s*\((?:z-library|1lib|z-lib)[^)]*\)\s*$", re.I)
_EBOOK_TAG = re.compile(r"\s*\[eBook[^\]]*\]", re.I)
_TRAIL_OPEN = re.compile(r"\s*[（(]\s*(?:z-library|z-lib|zlibrary|1lib)[^）)]*$", re.I)
_KEEP_MARK = ("精排", "精校", "校对", "排版", "全本", "完结", "插图", "插画", "典藏", "套装", "合集", "扉页")
_OPEN_MAP = {"(": ")", "（": "）", "【": "】", "[": "]"}
_AUTHOR_MARK = re.compile(r"etc\.?|author|editor|illustrator", re.I)
_AUTHOR_TAIL = re.compile(r"(著|譯|译|编著|編著|主编|編|编)\s*$")
_NOISE_AUTHOR = re.compile(
    r"^[\[（(【]?\s*(美|英|法|德|日|俄|意|加|澳|韩|印|西|荷|瑞典|奥地利)\s*[\]）)】]?\s*")


def strip_site_suffix(text: str) -> str:
    """只去下载站尾巴：z-library / 1lib / z-lib / kindle / [eBook ...]。"""
    t = _SITE_ANY.sub("", text or "")
    t = _TRAIL_SITE.sub("", t)
    t = _EBOOK_TAG.sub("", t)
    t = _TRAIL_OPEN.sub("", t)
    return re.sub(r"\s{2,}", " ", t).strip(" -_—–·")


def strip_calibre_segments(text: str) -> str:
    """Calibre 的 `书名 -- 作者 -- 丛书, 册数, 年份 -- 出版社`，只留第一段。"""
    if (text or "").count(" -- ") >= 2:
        return text.split(" -- ")[0].strip()
    return text


def split_parens(text: str) -> list[tuple[str, str]]:
    """括号配对扫描，返回 [("t", 普通文本) / ("p", 含括号整段)]，支持嵌套与中英混用。"""
    parts: list[tuple[str, str]] = []
    buf: list[str] = []
    stack: list[str] = []
    for ch in text or "":
        if ch in _OPEN_MAP:
            if not stack and buf:
                parts.append(("t", "".join(buf)))
                buf = []
            buf.append(ch)
            stack.append(_OPEN_MAP[ch])
        elif stack and ch == stack[-1]:
            buf.append(ch)
            stack.pop()
            if not stack:
                parts.append(("p", "".join(buf)))
                buf = []
        else:
            buf.append(ch)
    if buf:
        parts.append(("p" if stack else "t", "".join(buf)))
    return parts


def _inner(seg: str) -> str:
    return seg[1:-1].strip() if len(seg) >= 2 else ""


def _is_author_group(inner: str, book: "Book") -> bool:
    t = inner.strip(" 　")
    if not t:
        return True
    if re.fullmatch(r"(etc\.?|等|著|译|編|编)", t, re.I):
        return True
    if _AUTHOR_MARK.search(t) and len(t) <= 40:
        return True
    if _AUTHOR_TAIL.search(t) and len(t) <= 40:
        return True
    nt = norm_key(t)
    for a in (book.authors or [])[:3]:
        na = norm_key(clean_author(a))
        if na and nt and (na == nt or (len(na) >= 2 and na in nt and len(nt) - len(na) <= 6)):
            return True
    if book.authors:
        flat = norm_key(re.sub(r"[\[\]（）()【】]", " ", t))
        if not re.search(r"丛书|文库|系列|第.版|册|全集|选集|文集|教材|年鉴|手册", t):
            chunks = [norm_key(x) for x in re.split(r"[、,，;；/]|\s+and\s+", t)]
            for a in book.authors[:3]:
                na = norm_key(clean_author(a))
                if len(na) < 2:
                    continue
                if na in flat or any(na == c or (len(c) >= 2 and c in na) for c in chunks):
                    return True
    return False


_COUNTRY = r"美|英|法|德|日|俄|意|加|澳|韩|印|西|荷|中|台|港|西班牙|葡萄牙|瑞典|奥地利|瑞士|以色列|希腊"


def clean_author(name: str) -> str:
    """去国籍、原文名、著/译、etc.，多个作者最多留两个。"""
    t = (name or "").strip()
    t = re.sub(r"[\[［【〔（(][^\]］】〕）)]*[\]］】〕）) ]", " ", t)
    t = re.sub(r"etc\.?", " ", t, flags=re.I)
    t = re.sub(r"^(?:%s)\s+(?=.)" % _COUNTRY, "", t)
    t = re.split(r"(?:著|譯|译|编著|編著|主编|編|编|等译|等)\s*", t)[0]
    t = re.sub(r"\s{2,}", " ", t).strip(" 　,，、;；-—.")
    if not t:
        return ""
    if not re.search(r"[\u4e00-\u9fff]", t):
        return t.strip(" 　,，、;；-—.")[:40]
    parts = [x.strip(" 　") for x in re.split(r"[、,，;；]|\s+", t) if x.strip(" 　")]
    if len(parts) > 1 and (len(parts[0]) <= 2 or re.search(r"[.．]$", parts[0])):
        parts = [parts[0] + " " + parts[1]] + parts[2:]
    parts = [x for x in parts if not re.fullmatch(r"(%s)" % _COUNTRY, x)]
    if not parts:
        return ""
    if len(parts) > 1 and re.search(r"[\u4e00-\u9fff]", parts[0]):
        parts = [p for p in parts if not (re.fullmatch(r"[A-Za-z][A-Za-z .'\-]*", p) and len(p) <= 8)]
    joined = "、".join(parts[:2])
    if len(joined) > 16:
        joined = parts[0]
    if len(norm_key(joined)) < 2:
        return ""
    return joined


def drop_marketing_parens(text: str, book: "Book", cfg: dict, foreign: bool | None = None,
                          drop_authors: bool = True) -> str:
    """按括号内容判断：营销/作者/空括号删掉，白名单与版次保留。

    规则：
    * 【】 超过 max_bracket_len 直接删（先于白名单，长营销语不能被“典藏/合集”等词救回来）；
      不超过阈值时按白名单保留。
    * [] 是结构信息（原书名 / 副标题 / 丛书前缀 / 国籍 / 译者等），不按长度删。
    * ()/（） 沿用 max_paren_len + 白名单。
    * drop_authors=False 时不按作者名删括号（元数据标题路线用：作者括号交给
      display_title 原有的“末尾 (作者)”逻辑，不扩大改动范围）。
    """
    c = cfg.get("clean") or {}
    maxp = int(c.get("max_paren_len", 30))
    maxb = int(c.get("max_bracket_len", 20))
    keep = tuple(c.get("bracket_keep") or _KEEP_MARK)
    drop_foreign = bool(c.get("drop_foreign_paren", False)) if foreign is None else foreign
    out: list[str] = []
    seen_cjk = False
    for kind, seg in split_parens(text):
        if kind == "t":
            out.append(seg)
            if re.search(r"[\u4e00-\u9fff]", seg):
                seen_cjk = True
            continue
        inner = _inner(seg)
        if not inner:
            continue
        opener = seg[0]
        if drop_authors and _is_author_group(inner, book):
            continue
        if opener == "【":
            if len(inner) > maxb:
                continue
            if any(k in inner for k in keep):
                out.append(seg)
                continue
        elif opener == "[":
            out.append(seg)
            continue
        else:
            if any(k in inner for k in keep):
                out.append(seg)
                continue
            if len(inner) > maxp:
                continue
        if drop_foreign and seen_cjk and opener in "(（" and not re.search(r"[\u4e00-\u9fff]", inner):
            continue
        out.append(seg)
    return "".join(out)


def _brackets_balanced(text: str) -> bool:
    """括号是否成对（截断的文件名常留下没闭合的括号，如 `…(（美）布里特·本`）。"""
    pairs = {"(": ")", "（": "）", "【": "】", "[": "]"}
    closers = {v: k for k, v in pairs.items()}
    stack: list[str] = []
    for ch in text or "":
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in closers:
            if not stack or stack[-1] != ch:
                return False
            stack.pop()
    return not stack


def tidy_name(name: str) -> str:
    """清掉空括号、相邻重复括号组、多余空格与首尾符号。"""
    t = name or ""
    t = re.sub(r"\(\s*\)|（\s*）|\[\s*\]|【\s*】", "", t)
    prev = None
    while prev != t:
        prev = t
        t = re.sub(r"\(\s*([^()（）]{1,40})\s*\)\s*\(\s*\1\s*\)", r"(\1)", t)
        t = re.sub(r"（\s*([^()（）]{1,40})\s*）\s*（\s*\1\s*）", r"（\1）", t)
    t = re.sub(r"\s{2,}", " ", t)
    t = re.sub(r"([-—_–·:：,，;；])(\s*\1)+", r"\1", t)
    t = re.sub(r"\s+(?=[（(【])", "", t)
    t = re.sub(r"(?<=[）)】])\s+(?=[（(【])", "", t)
    t = re.sub(r"(?<=[\u4e00-\u9fff])\s*\.\s*$", "", t)
    return t.strip(" -_—–·:：,，;；.")


def _drop_bilingual(text: str, cfg: dict) -> str:
    """keep_bilingual_title=False 时，去掉 `中文 = English` 里的外文那半。

    注意右侧外文书名后面常跟 `(作者 著 译者 译)` 这种中文括注，
    判断“哪半有中文”时只看括号外的部分。
    """
    if cfg.get("keep_bilingual_title", True):
        return text
    if not re.search(r"[=＝]", text or ""):
        return text
    parts = [p.strip() for p in re.split(r"\s*[=＝]\s*", text) if p.strip()]
    if len(parts) < 2:
        return text
    cjk_flags = []
    for p in parts:
        # 括号可能嵌套（`([英] 作者 著)`），用配对扫描只留括号外的文本
        core = "".join(seg for kind, seg in split_parens(p) if kind == "t")
        cjk_flags.append(bool(re.search(r"[\u4e00-\u9fff]", core)))
    if any(cjk_flags) and not all(cjk_flags):
        for p, flag in zip(parts, cjk_flags):
            if flag:
                return p
    return text


def clean_display_name(text: str, cfg: dict, book: "Book" | None = None) -> str:
    """通用清洗：站点后缀 → Calibre 段 → 营销/作者括号。"""
    c = cfg.get("clean") or {}
    t = text or ""
    if c.get("trim_site_suffix", True):
        t = strip_site_suffix(t)
    if c.get("calibre_segments", True):
        t = strip_calibre_segments(t)
    t = _drop_bilingual(t, cfg)
    if c.get("strip_marketing", True) and c.get("strip_long_paren", True):
        t = drop_marketing_parens(t, book, cfg) if book else t
    return tidy_name(t)


def note_title(book: "Book", cfg: dict, pats: list) -> str:
    """笔记文件名用的标题：取源文件名，去掉营销与作者括号。"""
    c = cfg.get("clean") or {}
    name = ""
    if c.get("title_from_filename", True) and (book.fmt or "").lower() not in ("cbz", "cbr"):
        name = clean_display_name(_clean_stem(book.path.stem), cfg, book)
    if not name or len(name) < 2:
        name = clean_display_name(display_title(book, cfg, pats), cfg, book)
    name = tidy_name(name)
    meta = tidy_name(strip_site_suffix(display_title(book, cfg, pats)))
    core = re.sub(r"(\s*[（(][^（）()]*[)）])+\s*$", "", name).strip()
    if meta and core and norm_key(meta) == norm_key(core) and len(meta) >= len(core):
        return meta
    return name or book.path.stem


def fm_title_for(book: "Book", cfg: dict, pats: list) -> str:
    """frontmatter 的 title：清洗后的文件名标题 与 元数据标题 取更长的那个。"""
    c = cfg.get("clean") or {}
    fn = note_title(book, cfg, pats) if c.get("title_from_filename", True) else ""
    meta = tidy_name(strip_site_suffix(display_title(book, cfg, pats)))
    if fn and meta and not _brackets_balanced(fn):
        fn = ""                     # 残缺/截断的文件名标题不参与“取更长”
    cands = [x for x in (fn, meta) if x]
    if not c.get("title_longest", True) and cands:
        return cands[0]
    best = max(cands, key=len) if cands else ""
    return best or book.path.stem


def filename_title(book: "Book", cfg: dict, pats: list) -> str:
    """最终文件名：再套一层长度保护（默认宽松）。"""
    c = cfg.get("clean") or {}
    t = note_title(book, cfg, pats)
    lim = int(c.get("max_filename_len", 150) or 0)
    if lim and len(t) > lim:
        cut = t[:lim]
        for sep in (" ", "·", "：", ":", "，", ",", "；", ";"):
            idx = cut.rfind(sep)
            if idx >= lim // 2:
                cut = cut[:idx]
                break
        t = cut.rstrip(" -_—–·：:，,；;") + "…"
    return t


_NOISE_GROUP = re.compile(
    r"(?i)^(\d|全\d*册?|套装|合集|共\d*册|第.{1,3}[版辑册]|扫描|影印|清晰|完整|epub|pdf|mobi|azw3|azw|cbz|cbr|"
    r"z-library|1lib|z-lib|kindle|unknown|untitled)")


def guess_author_from_name(stem: str) -> str:
    """文件名里的 (作者) 兜底：取最后一个不像噪声的括号内容。"""
    groups = [g.strip() for g in re.findall(r"[（(]([^（）()]+)[)）]", stem)]
    cands = [g for g in groups if g and not _NOISE_GROUP.match(g) and len(g) <= 24
             and not re.search(r"\.(sk|com|net|org)$", g, re.I)]
    return cands[-1] if cands else ""


def clean_patterns(cfg: dict) -> list[re.Pattern]:
    pats = list((cfg.get("clean") or {}).get("strip_patterns") or [])
    if (cfg.get("clean") or {}).get("trim_site_suffix", True):
        pats += [r"\s*\((?:z-library|1lib|z-lib)[^)]*\)", r"\s*\[(?:z-library|1lib|z-lib)[^\]]*\]"]
    return [re.compile(p, re.I) for p in pats]


def apply_clean(title: str, pats: list[re.Pattern]) -> str:
    for p in pats:
        title = p.sub(" ", title)
    return re.sub(r"\s{2,}", " ", title).strip(" -_")


_BLURB_WORDS = re.compile(r"推荐|出品|畅销|套装|豆瓣|全新|修订|插图|典藏|作品|系列|入选|排行榜|媒体|诚意|佳作|必读|珍藏|读本")


def strip_blurb(title: str, max_len: int = 30) -> str:
    """去掉标题里那种“（何必在意一时沉浮…）”的营销长括号。"""
    def repl(m):
        inner = m.group(1)
        if len(inner) > max_len or _BLURB_WORDS.search(inner):
            return ""
        return m.group(0)

    out = re.sub(r"[（(]([^（）()]{2,})[)）]", repl, title)
    out = re.sub(r"\s{2,}", " ", out).strip(" ：:、-—")
    return out or title


def display_title(book: "Book", cfg: dict, pats: list[re.Pattern]) -> str:
    c = cfg.get("clean") or {}
    title = apply_clean(book.title, pats) or book.path.stem
    if c.get("strip_marketing", True) and c.get("strip_long_paren", True):
        title = drop_marketing_parens(title, book, cfg, drop_authors=False)
    if c.get("strip_long_paren", True):
        title = strip_blurb(title, int(c.get("max_paren_len", 30)))
    title = _drop_bilingual(title, cfg)
    for author in book.authors[:2]:
        for fmt in (" ({})", "（{}）"):
            suffix = fmt.format(author)
            if author and title.endswith(suffix):
                title = title[: -len(suffix)].strip()
    return title


def note_target(cfg: dict, book: "Book", pats: list, subdir: str = "") -> Path:
    """卡片目标路径。

    subdir 是相对 out_dir 的子目录（可多级，来自目录映射：移植书库目录结构 / 跟随
    Koodo 书架）；为空时退回旧逻辑 folder_template（单级）。
    """
    vault = Path(cfg["vault"])
    title = filename_title(book, cfg, pats)
    author = clean_author(book.author)
    if author:
        tail = re.search(r"\s*[（(]([^（）()]{2,40})[)）]\s*$", title)
        if tail:
            inner = tail.group(1).strip()
            ni, na = norm_key(inner), norm_key(author)
            latin_inner = not re.search(r"[\u4e00-\u9fff]", inner)
            cjk_author = bool(re.search(r"[\u4e00-\u9fff]", author))
            if (ni and na and (ni in na or na in ni)) or (latin_inner and cjk_author):
                title = title[: tail.start()].rstrip()
        if norm_key(author) and norm_key(author) in norm_key(title):
            author = ""
    values = {
        "title": title,
        "author": author,
        "year": book.year,
        "format": book.fmt,
    }
    name = cfg.get("filename_template") or "{title}"
    for k, v in values.items():
        name = name.replace("{" + k + "}", v or "")
    name = safe_name(tidy_name(name), int((cfg.get("clean") or {}).get("max_filename_len", 150) or 150))
    out_dir = Path(cfg["out_dir"])
    if subdir:
        parts = [safe_name(p, 80) for p in str(subdir).replace("\\", "/").split("/") if p.strip()]
        base = out_dir.joinpath(*parts) if parts else out_dir
        return base / f"{name}.md"
    folder = cfg.get("folder_template") or ""
    for k, v in values.items():
        folder = folder.replace("{" + k + "}", v or "")
    folder = safe_name(folder) if folder.strip() else ""
    base = out_dir / folder if folder else out_dir
    return base / f"{name}.md"


# ---------------------------------------------------------------------------
# 模板渲染
# ---------------------------------------------------------------------------
_FM_RE = re.compile(r"\A\ufeff?---\r?\n(.*?)\r?\n---[ \t]*\r?\n?", re.S)


def read_note(path: Path) -> str:
    with open(path, "r", encoding="utf-8", errors="ignore", newline="") as fh:
        return fh.read()


def write_note(path: Path, text: str) -> None:
    """原子写入：先写临时文件再替换，中途被打断不会留下半截卡片。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp-{os.getpid()}")
    with open(tmp, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)
    os.replace(tmp, path)


_NESTED_PLACEHOLDER = re.compile(
    r"^([A-Za-z_][\w-]*):[ \t]*\r?\n[ \t]+[\"']?\{\{?\s*([A-Za-z_][\w.]*)\s*\}\}?[\"']?:[ \t]*$",
    re.M,
)


def normalize_template(tpl: str) -> str:
    """把模板里 `key:` + 缩进的 `"{ y.x }":` 这种嵌套写法摊平成 `key: {{y.x}}`。

    用户模板可能沿用旧式嵌套映射；摊平后 Obsidian 属性才是标量而不是对象。
    占位符本身允许 `{{y.x}}` / `{ y.x }` 等写法，由 render 的替换统一处理。
    """
    def repl(m):
        return m.group(1) + ": {{" + m.group(2) + "}}"

    return _NESTED_PLACEHOLDER.sub(repl, tpl)


def split_template(tpl: str) -> tuple[str, str]:
    t = tpl.lstrip("\ufeff")
    m = _FM_RE.match(t)
    if m:
        return m.group(1), t[m.end():]
    return "", t


def book_ref(path: Path | None, cfg: dict) -> str:
    """原书文件引用：库内的书给 Obsidian 双链（可直接点开），库外的书给绝对路径。"""
    if not path:
        return ""
    raw = str(path)
    try:
        p = Path(path).resolve()
        vault = str(cfg.get("vault") or "").strip()
        if vault:
            rel = p.relative_to(Path(vault).resolve())
            return f"[[{rel.as_posix()}]]"
    except Exception:  # noqa: BLE001
        pass
    return raw.replace("\\", "/")


def y_book_ref(ref: str) -> str:
    """book 字段：双链按 `[[...]]` 带引号输出，路径按普通标量输出。"""
    if not ref:
        return '""'
    if ref.startswith("[[") and ref.endswith("]]"):
        return '"' + ref.replace('"', '\\"') + '"'
    return y_scalar(ref)


def render_note(cfg: dict, book: "Book", tpl: str, cover_link: str, file_name: str,
                embed: str = "") -> str:
    fm_tpl, body_tpl = split_template(normalize_template(tpl))
    ccfg = cfg.get("cover") or {}
    lang = language_for(book, cfg)
    pats_ = clean_patterns(cfg)
    file_title = note_title(book, cfg, pats_)
    if str(cfg.get("frontmatter_title_from", "filename")).lower() == "metadata":
        fm_title = tidy_name(strip_site_suffix(display_title(book, cfg, pats_)))
    else:
        fm_title = fm_title_for(book, cfg, pats_)

    # 命名规则：标量用单数、列表用复数；series 单复同形。旧占位符名保留为别名。
    bref = book_ref(book.path, cfg)
    y_list_authors = y_list(book.authors)
    y_list_translators = y_list(book.translator)
    y_list_shelves = y_list(book.bookshelves)
    y_list_tags = y_list(book.subjects)
    y = {
        "book": y_book_ref(bref),
        "title": y_scalar(fm_title),
        "authors": y_list_authors,
        "publisher": y_scalar(book.publisher),
        "year": y_num(book.year),
        "language": y_scalar(lang),
        "isbn": y_scalar(book.isbn),
        "book_tags": y_list_tags,
        "rating": y_scalar(book.rating),
        "series": y_list([book.series] if book.series else []),
        "original_title": y_scalar(book.original_title),
        "translators": y_list_translators,
        "bookshelves": y_list_shelves,
        "status": y_scalar(book.koodo_status),
        "reading_progress": y_plain_number(book.reading_progress),
        "koodo": y_scalar(book.koodo_url),
        "cover": y_link(cover_link),
        "file_name": file_name,
        "description": y_block(book.description),
        "format": y_scalar(book.fmt),
        "pages": y_num(book.pages),
        # 旧写法别名（模板沿用旧名也能渲染）
        "subjects": y_list_tags,
        "translator": y_list_translators,
        "bookshelfs": y_list_shelves,
        "author": y_list_authors,
    }
    plain = {
        "book": bref,
        "title": fm_title,
        "file_title": file_title,
        "author": clean_author(book.author) or "—",
        "authors": "、".join(clean_author(a) for a in book.authors) or "—",
        "publisher": book.publisher or "—",
        "year": book.year or "—",
        "isbn": book.isbn or "—",
        "language": lang or "—",
        "book_tags": "、".join(book.subjects) or "—",
        "rating": book.rating or "",
        "original_title": book.original_title or "",
        "translators": "、".join(book.translator) or "",
        "series": book.series or "",
        "bookshelves": "、".join(book.bookshelves) or "",
        "status": book.koodo_status or "",
        "reading_progress": book.reading_progress or "",
        "koodo": book.koodo_url or "",
        "author_bio": book.author_bio or "",
        "book_links": build_book_links(book),
        "pages": str(book.pages) if book.pages else "—",
        "format": book.fmt.upper(),
        "description": book.description or "",
        "cover": cover_link,
        "cover_embed": embed_link(cover_link, embed or str(ccfg.get("embed_size") or "")),
        "file_name": file_name,
        "added": dt.date.today().isoformat(),
        # 旧写法别名
        "subjects": "、".join(book.subjects) or "—",
        "translator": "、".join(book.translator) or "",
        "bookshelfs": "、".join(book.bookshelves) or "",
    }

    def sub(text: str, mapping: dict[str, str], prefix: str = "") -> str:
        """替换占位符：支持 {{y.x}}、{{ y.x }}、{ y.x }、{y.x} 四种写法。"""
        for k, v in mapping.items():
            key = prefix + k
            pat = re.compile(r"\{\{\s*" + re.escape(key) + r"\s*\}\}|\{\s*" + re.escape(key) + r"\s*\}")
            text = pat.sub(lambda _m, _v=str(v): _v, text)
        return re.sub(r"\{\{[a-zA-Z_.]+\}\}", "", text)

    fm_map = {("y." + k): v for k, v in y.items()}
    fm_map["file_name"] = file_name
    fm_map["title_plain"] = book.title
    fm_out = sub(fm_tpl, fm_map, "")
    fm_out = repair_yaml_block(fm_out)

    body_out = sub(body_tpl, plain)
    if not cover_link:
        body_out = re.sub(r"(?m)^[ \t]*!\[\[\]\][ \t]*$\n?", "", body_out)
    prev = None
    while prev != body_out:
        prev = body_out
        body_out = re.sub(r"(?m)^##[^\n]*\n\s*(?=##|\Z)", "", body_out)
    body_out = re.sub(r"\n{3,}", "\n\n", body_out.lstrip("\n"))
    return f"---\n{fm_out}\n---\n\n{body_out.rstrip()}\n"


def fm_field(text: str, key: str) -> str:
    m = _FM_RE.match(text)
    if not m:
        return ""
    pat = re.compile(rf"^{re.escape(key)}:[ \t]*(.*)$", re.M)
    mm = pat.search(m.group(1))
    if not mm:
        return ""
    return mm.group(1).strip().strip('"').strip("'")


def fm_book_basename(text: str) -> str:
    raw = fm_field(text, "book")
    raw = raw.strip()
    if raw.startswith("[[") and raw.endswith("]]"):
        raw = raw[2:-2]
    raw = raw.split("|")[0]
    return posixpath.basename(raw.replace("\\", "/")).lower()


def fm_block(text: str, key: str) -> str:
    """取出某个 frontmatter 字段的完整原文（含块状列表的多行）。"""
    m = _FM_RE.match(text)
    if not m:
        return ""
    pat = re.compile(rf"^{re.escape(key)}:(.*(?:\n[ \t]+\S.*)*)", re.M)
    mm = pat.search(m.group(1))
    return mm.group(0) if mm else ""


def _is_unfilled_placeholder(value: str) -> bool:
    """旧卡里没渲染出来的占位符（`{ y.x }` / `{{y.x}}`）当空值，不把脏文本搬回来。"""
    return bool(re.search(r"\{\{|\{\s*y\.[A-Za-z_]", value or ""))


def apply_preserved(new_text: str, old_text: str, keys: list[str]) -> str:
    """重写卡片时把用户手填的字段原样搬回去（collections / status 等）。"""
    for key in keys or []:
        block = fm_block(old_text, key)
        old_val = block.split(":", 1)[-1].strip() if block else ""
        if not block or not old_val or _is_unfilled_placeholder(old_val):
            continue
        pat = re.compile(rf"^{re.escape(key)}:(.*(?:\n[ \t]+\S.*)*)", re.M)
        if pat.search(new_text):
            new_text = pat.sub(lambda _m: block, new_text, count=1)
        else:
            new_text = re.sub(r"^---$", "---\n" + block, new_text, count=1, flags=re.M)
    return new_text


def fm_keys(text: str) -> list[str]:
    m = _FM_RE.match(text)
    return re.findall(r"^([A-Za-z_][\w-]*):", m.group(1), re.M) if m else []


def keep_old_when_empty(new_text: str, old_text: str) -> str:
    """重写后如果某个字段变空了，就把旧值补回来（避免手填的 ISBN/出版社被抹掉）。"""
    if not old_text:
        return new_text
    # 这些字段由模板 / Koodo 决定新值，为空时不要拿旧卡的值回填
    skip_keys = ("book", "cover", "title", "isbn",
                 "authors", "translators", "bookshelves", "book_tags", "status",
                 "reading_progress", "koodo",
                 # 旧字段名（旧模板遗留）
                 "author", "translator", "bookshelfs", "subjects")
    for key in fm_keys(old_text):
        if key in skip_keys:
            continue
        old_block = fm_block(old_text, key)
        if not old_block:
            continue
        old_val = old_block.split(":", 1)[-1].strip()
        if not old_val or old_val in ('""', "''", "[]") or _is_unfilled_placeholder(old_val):
            continue
        new_block = fm_block(new_text, key)
        if not new_block:
            # 模板里没有这个字段 → 遵循模板，不把旧字段塞回去（要保留请写进 preserve_fields）
            continue
        new_val = new_block.split(":", 1)[-1].strip()
        if new_val in ('""', "''", "[]", ""):
            new_text = re.sub(rf"^{re.escape(key)}:[^\n]*", lambda _m: old_block,
                              new_text, count=1, flags=re.M)
    return new_text


def append_old_body(new_text: str, old_text: str) -> str:
    """重写时保留旧正文里手写的内容。

    生成出来的样板行（图片嵌入、书籍信息 callout、三节标题、以及新正文里已有的行）不算手写，
    不再重复追加；这样反复重写不会越堆越多。
    """
    m = _FM_RE.match(old_text)
    if not m:
        return new_text
    body = old_text[m.end():]
    new_lines = {ln.strip() for ln in new_text.splitlines() if ln.strip()}
    boiler_heads = {"## Links", "## Author Bio", "## Content Introduction", "## Introduction"}
    kept = []
    for line in body.splitlines():
        s_ = line.strip()
        if not s_ or s_.startswith("![["):
            continue
        if s_ in new_lines or s_ in boiler_heads:
            continue
        if s_.startswith("> [!info]") or s_.startswith("> - "):
            continue
        kept.append(line)
    if not kept:
        return new_text
    old_part = "\n".join(kept).strip()
    if old_part and old_part not in new_text:
        return new_text.rstrip() + "\n\n" + old_part + "\n"
    return new_text


def insert_cover_field(text: str, cover_link: str, body_embed: bool, size: str = "") -> str:
    eol = "\r\n" if "\r\n" in text[:2000] else "\n"
    m = _FM_RE.match(text)
    line = f'cover: "[[{cover_link}]]"'
    if not m:
        new = f"---{eol}{line}{eol}---{eol}{eol}"
        return new + text
    fm = m.group(1)
    if re.search(r"^cover:", fm, re.M):
        return text
    fm_new = fm.rstrip() + eol + line
    body = text[m.end():]
    if body_embed and not body.strip():
        body = eol + embed_link(cover_link, size) + eol
    return f"---{eol}{fm_new}{eol}---{eol}{body}"


def norm_key(text: str) -> str:
    """比较用的宽松归一：去空白、标点、全角括号。"""
    t = (text or "").lower()
    t = t.replace("（", "(").replace("）", ")").replace("：", ":")
    t = re.sub(r"[\s\u3000]+", "", t)
    t = re.sub(r"[《》「」“”\"'’‘:：,，.。!！?？·、—\-–=＝+＋]", "", t)
    return t


_SITE_RE = re.compile(r"[（(\[][^）)\]]*(?:z-library|1lib|z-lib|zlibrary|kindle)[^）)\]]*[）)\]]", re.I)
_EDITION_RE = re.compile(r"(?i)(扫描版|影印版|清晰版|完整版|epub|pdf|mobi|azw3|第\s?\d+\s?版)")


def core_title(text: str) -> str:
    """把标题压成「主干」：去站点后缀、去所有括号内容、去版本字样。"""
    t = _SITE_RE.sub(" ", text or "")
    t = re.sub(r"[（(【\[][^）)】\]]*[）)】\]]", " ", t)
    t = _EDITION_RE.sub(" ", t)
    return norm_key(t)
