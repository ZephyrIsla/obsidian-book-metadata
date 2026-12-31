#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Minimal Douban client for Book Metadata (M2b).

Endpoints used:
  * book.douban.com/j/subject_suggest?q=  联想搜索（快、基本不限流）
  * www.douban.com/search?cat=1001&q=     主站书籍搜索（候选更多；默认只在联想不给力时补一轮）
  * book.douban.com/subject/{id}/         条目详情（拿 ISBN 等字段）

No external dependencies; uses urllib. Rate limiting: callers pass an interval
to ``throttle()``; HTTP 403/418/429 or a captcha-like page raises ``Blocked``.
"""
from __future__ import annotations

import gzip
import html as html_lib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

import bm_clean as bc

_DB_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
          "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

DEFAULT_HEADERS = {
    "User-Agent": _DB_UA,
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Accept": "*/*",
    "Referer": "https://book.douban.com/",
}


class Blocked(Exception):
    """豆瓣拒绝/限流（403、418、429 或验证码页）。code 是 HTTP 状态码或 'captcha'。"""

    def __init__(self, code="403"):
        super().__init__(f"douban blocked ({code})")
        self.code = str(code)


class HttpError(Exception):
    def __init__(self, code: int, url: str = ""):
        super().__init__(f"HTTP {code}")
        self.code = int(code)
        self.url = url


_last_net = 0.0


def throttle(seconds: float) -> None:
    """两次网络请求之间至少隔 seconds 秒。"""
    global _last_net
    if seconds and seconds > 0:
        gap = time.monotonic() - _last_net
        if gap < seconds:
            time.sleep(seconds - gap)
    _last_net = time.monotonic()


_RATE_HINTS = re.compile(r"异常请求|验证码|安全验证|请稍候|请稍后|检测到.*异常|robot|forbidden", re.I)


def http_get(url: str, timeout: int = 15, headers: dict | None = None) -> bytes:
    """GET 一页，返回原始字节；403/418/429 → Blocked，其它 HTTP 错误 → HttpError。"""
    h = dict(DEFAULT_HEADERS)
    h.update(headers or {})
    req = urllib.request.Request(url, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            enc = (resp.headers.get("Content-Encoding") or "").lower()
            if enc == "gzip":
                try:
                    raw = gzip.decompress(raw)
                except Exception:  # noqa: BLE001
                    pass
            elif enc == "deflate":
                try:
                    raw = zlib.decompress(raw, -15)
                except Exception:  # noqa: BLE001
                    pass
            return raw
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 418, 429):
            raise Blocked(exc.code) from None
        raise HttpError(exc.code, url) from None


def _text_html(raw: bytes) -> str:
    return raw.decode("utf-8", "ignore")


def _looks_blocked(html: str) -> bool:
    head = (html or "")[:6000]
    if not head:
        return False
    if "sec.douban.com" in head or "accounts.douban.com" in head:
        return True
    return bool(_RATE_HINTS.search(head))


def http_text(url: str, timeout: int = 15) -> str:
    html = _text_html(http_get(url, timeout))
    if _looks_blocked(html):
        raise Blocked("captcha")
    return html


# ---------------------------------------------------------------------------
# 详情页解析
# ---------------------------------------------------------------------------
_DB_FIELD = re.compile(r'<span class="pl">\s*([^<]+?)\s*[:：]?\s*</span>(.*?)(?=<span class="pl">|</div>|$)', re.S)
_AUTHOR_PAGE = re.compile(
    r'<a[^>]+href="(?:https?://book\.douban\.com)?(/author/\d+/)"[^>]*>(.*?)</a>', re.S)


def _html_unescape(text: str) -> str:
    return html_lib.unescape(text or "")


def norm_for_cmp(text: str) -> str:
    return re.sub(r"[\s《》（）()【】\[\]:：·,，.。!！?？\-—_]+", "", (text or "")).lower()


def _db_links(fragment: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for href, txt in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', fragment or "", re.S):
        t = bc.clean_text(txt)
        if t:
            out.append((t, urllib.parse.urljoin("https://book.douban.com", href)))
    return out


def _db_info(html: str) -> dict[str, str]:
    m = re.search(r'<div id="info"[^>]*>(.*?)</div>', html, re.S)
    if not m:
        return {}
    parts = re.split(r'<span class="pl">\s*([^<]+?)\s*:?\s*</span>', m.group(1))
    out: dict[str, str] = {}
    for i in range(1, len(parts) - 1, 2):
        label = parts[i].strip().rstrip(":：")
        val = re.sub(r"^[\s:：/　]+", "", parts[i + 1])
        out.setdefault(label, val)
    return out


def _db_section(html: str, heading: str) -> str:
    m = re.search(r'<h2[^>]*>(?:(?!</h2>).)*?%s(?:(?!</h2>).)*?</h2>(.*?)(?=<h2|$)'
                  % re.escape(heading), html, re.S)
    if not m:
        return ""
    seg = m.group(1)
    full = re.search(r'<span class="all hidden">(.*?)</span>', seg, re.S)
    if full:
        seg = full.group(1)
    txt = bc.clean_text(seg).replace("展开全部", "")
    txt = re.sub(r"(·\s*){3,}", "", txt).replace("\xa0", " ")
    txt = re.sub(r"[ \t\u3000]+", " ", txt)
    txt = re.sub(r"\n{3,}", "\n\n", txt)
    return txt.strip()


def _db_author_pages(html: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in _AUTHOR_PAGE.finditer(html or ""):
        name = bc.clean_text(re.sub(r"<[^>]+>", "", m.group(2))).strip()
        if name and name not in out:
            out[name] = "https://book.douban.com" + m.group(1)
    return out


def parse_detail(html: str) -> dict:
    """解析条目详情页：书目信息 + 内容简介 + 作者简介 + 封面地址。"""
    out: dict = {}
    m = re.search(r'property="v:itemreviewed">([^<]+)</span>', html)
    if m:
        out["title"] = _html_unescape(m.group(1)).strip()
    info = _db_info(html)
    pages = _db_author_pages(html)

    def _with_page(pairs):
        fixed = []
        for t, u in pairs:
            key = norm_for_cmp(bc.clean_author(t))
            hit = next((pu for pt, pu in pages.items()
                        if norm_for_cmp(bc.clean_author(pt)) == key), "")
            fixed.append((t, hit or u))
        return fixed

    authors = _db_links(info.get("作者", ""))
    if authors:
        authors = _with_page(authors)
        out["authors"] = [t for t, _ in authors]
        out["link_author"] = authors
    elif info.get("作者"):
        out["authors"] = [x.strip() for x in bc.clean_text(info["作者"]).split("/") if x.strip()][:6]

    trans = _db_links(info.get("译者", ""))
    if trans:
        trans = _with_page(trans)
        out["translator"] = [t for t, _ in trans]
        out["link_translator"] = trans
    elif info.get("译者"):
        out["translator"] = [x.strip() for x in bc.clean_text(info["译者"]).split("/") if x.strip()][:6]

    if info.get("出版社"):
        links = _db_links(info["出版社"])
        out["publisher"] = links[0][0] if links else bc.clean_text(info["出版社"]).strip()
        if links:
            out["link_publisher"] = links[0]
    if info.get("原作名"):
        out["original_title"] = bc.clean_text(info["原作名"]).strip()
    if info.get("丛书"):
        links = _db_links(info["丛书"])
        out["series"] = links[0][0] if links else bc.clean_text(info["丛书"]).strip()
        if links:
            out["link_series"] = links[0]
    year_raw = info.get("出版时间") or info.get("出版年") or info.get("出版日期") or ""
    y = bc.guess_year(bc.clean_text(year_raw))
    if y:
        out["year"] = y
    if info.get("页数"):
        mm = re.search(r"\d+", bc.clean_text(info["页数"]))
        if mm:
            out["pages"] = int(mm.group())
    if info.get("ISBN"):
        out["isbn"] = bc.norm_isbn(bc.clean_text(info["ISBN"]))
    rm = (re.search(r'property="v:average"[^>]*>\s*([\d.]+)\s*<', html)
          or re.search(r'<strong[^>]+rating_num[^>]*>\s*([\d.]+)\s*</strong>', html))
    if rm and rm.group(1) not in ("0", "0.0"):
        out["rating"] = rm.group(1)
    vm = re.search(r'property="v:votes"[^>]*>\s*(\d+)\s*<', html)
    if vm:
        out["rating_votes"] = vm.group(1)

    desc = _db_section(html, "内容简介")
    if len(desc) > 20:
        out["description"] = desc
    bio = _db_section(html, "作者简介")
    if len(bio) > 10:
        out["author_bio"] = bio

    cover = re.search(r'<div id="mainpic".*?<img src="([^"]+)"', html, re.S)
    if cover:
        u = cover.group(1)
        if "/s/public/" in u:
            u = u.replace("/s/public/", "/l/public/")
        out["cover_url"] = u
    return out


def _canonical_subject_url(html: str, fallback: str = "") -> str:
    m = (re.search(r'property="og:url"\s+content="([^"]+)"', html)
         or re.search(r"book\.douban\.com/subject/(\d+)/", html))
    if m:
        u = m.group(1)
        if u.startswith("http"):
            u = u.split("?")[0]
            return u.rstrip("/") + "/"
        return f"https://book.douban.com/subject/{u}/"
    return fallback


def fetch_detail(subject_id_or_url, timeout: int = 15, cache=None) -> dict:
    """打开条目详情页并解析。返回的 dict 带 url（规范条目地址）。"""
    sid = ""
    m = re.search(r"(?:subject/|^)(\d+)", str(subject_id_or_url))
    if m:
        sid = m.group(1)
    url = (f"https://book.douban.com/subject/{sid}/"
           if sid else str(subject_id_or_url))
    if cache is not None and sid:
        hit = cache.get(f"subject:{sid}")
        if hit:
            return hit
    html = http_text(url, timeout)
    d = parse_detail(html)
    d["url"] = _canonical_subject_url(html, url)
    if cache is not None and sid:
        cache.put(f"subject:{sid}", d)
    return d


def lookup_isbn(isbn: str, timeout: int = 15, cache=None) -> dict:
    """按 ISBN 直达条目：/isbn/{isbn}/ 会 302 到条目页。查不到返回 {}。"""
    key = f"isbn:{isbn}"
    if cache is not None:
        hit = cache.get(key)
        if hit:
            return hit
    try:
        raw = http_get(f"https://book.douban.com/isbn/{isbn}/", timeout)
    except HttpError as exc:
        if exc.code == 404:
            return {}
        raise
    html = _text_html(raw)
    if _looks_blocked(html):
        raise Blocked("captcha")
    d = parse_detail(html)
    d["url"] = _canonical_subject_url(html, "")
    if cache is not None and d.get("isbn"):
        cache.put(key, d)
    return d


# ---------------------------------------------------------------------------
# 检索：联想接口 + 主站书籍搜索
# ---------------------------------------------------------------------------
def suggest(query: str, timeout: int = 15, cache=None) -> list[dict]:
    """联想接口原始结果（list of {title, id, url, author_name, year}）。"""
    key = f"suggest:{query}"
    if cache is not None:
        hit = cache.get(key)
        if hit is not None:
            return hit
    url = "https://book.douban.com/j/subject_suggest?q=" + urllib.parse.quote(query)
    try:
        raw = http_get(url, timeout)
    except HttpError:
        return []
    try:
        data = json.loads(_text_html(raw))
    except Exception:  # noqa: BLE001
        if _looks_blocked(_text_html(raw)):
            raise Blocked("captcha") from None
        return []
    if not isinstance(data, list):
        data = []
    if cache is not None:
        cache.put(key, data)
    return data


_LINK2 = re.compile(r'https?://www\.douban\.com/link2/\?[^"]*?[?&]url=([^&"]+)')


def _decode_link2(href: str) -> str:
    m = _LINK2.search(href or "")
    if not m:
        return href or ""
    u = urllib.parse.unquote(m.group(1))
    if "book.douban.com/subject/" in u:
        m2 = re.search(r"subject/(\d+)", u)
        if m2:
            return f"https://book.douban.com/subject/{m2.group(1)}/"
    return u


def main_search(query: str, timeout: int = 15, cache=None) -> list[dict]:
    """主站书籍搜索（www.douban.com/search?cat=1001）并解析结果。

    返回 [{id, title, url, cast, rating, votes, abstract}]。
    """
    key = f"mainsearch:{query}"
    if cache is not None:
        hit = cache.get(key)
        if hit is not None:
            return hit
    url = "https://www.douban.com/search?cat=1001&q=" + urllib.parse.quote(query)
    html = ""
    try:
        html = http_text(url, timeout)
    except HttpError:
        return []
    items = []
    for seg in re.split(r'<div class="result">', html)[1:]:
        title_m = re.search(r'<h3>\s*<span>\[书籍\]</span>\s*&nbsp;\s*<a[^>]*>\s*(.*?)\s*</a>', seg, re.S)
        if not title_m:
            continue
        title = bc.clean_text(re.sub(r"<[^>]+>", "", title_m.group(1)))
        href_m = re.search(r'<a class="nbg" href="([^"]+)"', seg) or re.search(r'<h3>.*?<a[^>]+href="([^"]+)"', seg, re.S)
        real_url = _decode_link2(href_m.group(1).replace("&amp;", "&")) if href_m else ""
        sid_m = re.search(r"subject/(\d+)", real_url)
        sid = sid_m.group(1) if sid_m else ""
        if not title or not sid:
            continue
        rating = ""
        votes = 0
        rm = re.search(r'<span class="rating_nums">([\d.]+)</span>', seg)
        if rm:
            rating = rm.group(1)
        vm = re.search(r"\((\d+)人评价\)", seg)
        if vm:
            votes = int(vm.group(1))
        cast = ""
        cm = re.search(r'<span class="subject-cast">(.*?)</span>', seg, re.S)
        if cm:
            cast = bc.clean_text(re.sub(r"<[^>]+>", "", cm.group(1)))
        abstract = ""
        am = re.search(r"</div>\s*<p>(.*?)</p>", seg, re.S)
        if am:
            abstract = bc.clean_text(re.sub(r"<[^>]+>", "", am.group(1)))
        items.append({
            "id": sid, "title": title, "url": f"https://book.douban.com/subject/{sid}/",
            "cast": cast, "rating": rating, "votes": votes, "abstract": abstract,
        })
    if cache is not None:
        cache.put(key, items)
    return items


# ---------------------------------------------------------------------------
# 简单文件缓存（默认 30 天）
# ---------------------------------------------------------------------------
class Cache:
    """{key: {"t": unix, "v": value}}，落盘到 workspace/cache/douban.json。"""

    def __init__(self, path: Path | str | None, ttl_days: int = 30):
        self.path = Path(path) if path else None
        self.ttl = ttl_days * 86400
        self.data: dict = {}
        self._dirty = False
        if self.path and self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    self.data = raw
            except Exception:  # noqa: BLE001
                self.data = {}

    def get(self, key: str):
        rec = self.data.get(key)
        if not isinstance(rec, dict):
            return None
        if time.time() - float(rec.get("t") or 0) > self.ttl:
            return None
        return rec.get("v")

    def put(self, key: str, value) -> None:
        self.data[key] = {"t": int(time.time()), "v": value}
        self._dirty = True

    def save(self) -> None:
        if not self.path or not self._dirty:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(self.path.name + ".tmp")
            tmp.write_text(json.dumps(self.data, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
            self._dirty = False
        except Exception:  # noqa: BLE001
            pass
