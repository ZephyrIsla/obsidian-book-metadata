#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Online enrichment by ISBN for card generation (M3).

For each book that has a usable ISBN (from isbn_map.json only), fetch the
Douban subject page via /isbn/{isbn}/ and merge fields according to per-field
switches + overwrite policy. Never searches by title.

Switches (cfg["enrich"]["fields"]):
  authors, translators, publisher, year, original_title, series, author_bio,
  description, rating, cover

Policy:
  fill_only_empty=True  → keep existing local value unless the field is listed
                          in overwrite_fields (default: authors, translators,
                          publisher, year, original_title, series, author_bio)
  fill_only_empty=False → Douban values always replace local ones (if enabled)
"""
from __future__ import annotations

import time

import bm_clean as bc
import bm_douban as db
from bm_proto import log

DEFAULT_FIELDS: dict[str, bool] = {
    "authors": True,
    "translators": True,
    "publisher": True,
    "year": True,
    "original_title": True,
    "series": True,
    "author_bio": True,
    "description": False,     # 内容简介默认关：优先用书自带
    "rating": True,
    "cover": True,
}

DEFAULT_OVERWRITE: list[str] = [
    "authors", "translators", "publisher", "year", "original_title", "series", "author_bio",
]

ENRICH_DEFAULTS: dict = {
    "enabled": True,
    "fields": dict(DEFAULT_FIELDS),
    "fill_only_empty": True,
    "overwrite_fields": list(DEFAULT_OVERWRITE),
    "interval": 1.5,
    "timeout": 15,
    "max_per_run": 1200,
    "cache_ttl_days": 90,
    "block_wait": 60,
    "fail_streak_limit": 3,
}


class Enricher:
    """按 ISBN 补全；带磁盘缓存、限速、连续失败熔断与 403 明确提示。"""

    def __init__(self, cfg: dict, cache: db.Cache):
        raw = dict(ENRICH_DEFAULTS)
        raw.update(cfg.get("enrich") or {})
        self.cfg = cfg
        self.e = raw
        self.fields = dict(DEFAULT_FIELDS)
        for k, v in (raw.get("fields") or {}).items():
            if k in self.fields:
                self.fields[k] = bool(v)
        self.enabled = bool(raw.get("enabled", True))
        self.fill_only = bool(raw.get("fill_only_empty", True))
        self.overwrite = {str(x).strip().lower() for x in (raw.get("overwrite_fields") or [])}
        self.interval = float(raw.get("interval") or 1.5)
        self.timeout = int(raw.get("timeout") or 15)
        self.max_per_run = int(raw.get("max_per_run") or 1200)
        self.block_wait = float(raw.get("block_wait", 60))
        self.fail_limit = int(raw.get("fail_streak_limit") or 3)
        self.cache = cache

        self.requests = 0          # 真正发出的网络请求（不含缓存命中）
        self.cache_hits = 0
        self.filled = 0
        self.reasons: dict[str, int] = {}
        self.reason_items: dict[str, list[str]] = {}
        self.fail_streak = 0
        self.blocked = False
        self.disabled = False
        self.disabled_reason = ""

    # ------------------------------------------------------------------
    def _name(self, book) -> str:
        try:
            return bc.filename_title(book, self.cfg, bc.clean_patterns(self.cfg)) or book.title
        except Exception:  # noqa: BLE001
            return book.title or getattr(book, "path", "") and book.path.name or ""

    def _reason(self, book, reason: str) -> None:
        self.reasons[reason] = self.reasons.get(reason, 0) + 1
        self.reason_items.setdefault(reason, []).append(self._name(book))

    # ------------------------------------------------------------------
    def fetch(self, book) -> bool:
        """返回是否补到了内容（至少一个字段或链接被更新）。"""
        if not self.enabled or self.disabled:
            return False
        isbn = bc.norm_isbn(getattr(book, "isbn", "") or "")
        if not isbn:
            return False
        if self.requests >= self.max_per_run:
            self.disabled = True
            self.disabled_reason = f"达到单次上限 {self.max_per_run} 次请求"
            log(f"[!] 联网补全已停：{self.disabled_reason}", level="warn")
            return False

        data = self.cache.get(f"isbn:{isbn}") if self.cache else None
        if data is not None:
            self.cache_hits += 1
        else:
            data = self._request(isbn, book)
            if data is None:
                return False        # 失败/被拒（原因已记）
            if not data:
                self._reason(book, "豆瓣无此条目")
                return False

        changed = self._merge(book, data)
        if changed:
            self.filled += 1
            book.enriched = "douban"
            self._maybe_cover(book, data)
        elif not data.get("isbn"):
            self._reason(book, "条目无 ISBN")
        return changed

    def _request(self, isbn: str, book) -> dict | None:
        """请求 /isbn/{isbn}/；返回 dict（可能为空 {} 表示查不到），None 表示被拒/失败。"""
        for attempt in range(2):
            db.throttle(self.interval)
            self.requests += 1
            try:
                data = db.lookup_isbn(isbn, self.timeout, self.cache)
                self.fail_streak = 0
                return data or {}
            except db.Blocked as exc:
                self.blocked = True
                self.fail_streak += 1
                log(f"  ⚠ 豆瓣拒绝请求（{exc.code}），{self._name(book)[:24]}", level="warn")
                if attempt == 0 and self.block_wait > 0:
                    log(f"  等 {int(self.block_wait)}s 再试一次…", level="warn")
                    time.sleep(self.block_wait)
                    continue
                self._reason(book, f"被豆瓣拒绝({exc.code})")
                self.disabled = True
                self.disabled_reason = f"被豆瓣拒绝（{exc.code}）"
                log(f"[!] 联网补全已熔断：{self.disabled_reason}（后续不再请求；可稍后重跑）",
                    level="warn")
                return None
            except db.HttpError as exc:
                self.fail_streak += 1
                if exc.code == 404:
                    self._reason(book, "豆瓣无此条目")
                    return {}
                self._reason(book, f"HTTP {exc.code}")
                if self.fail_streak >= self.fail_limit:
                    self.disabled = True
                    self.disabled_reason = f"连续失败 {self.fail_streak} 次（HTTP {exc.code}）"
                    log(f"[!] 联网补全已熔断：{self.disabled_reason}", level="warn")
                return None
            except Exception as exc:  # noqa: BLE001
                self.fail_streak += 1
                self._reason(book, f"网络错误({type(exc).__name__})")
                if self.fail_streak >= self.fail_limit:
                    self.disabled = True
                    self.disabled_reason = f"连续失败 {self.fail_streak} 次"
                    log(f"[!] 联网补全已熔断：{self.disabled_reason}", level="warn")
                return None
        self._reason(book, "被豆瓣拒绝")
        return None

    # ------------------------------------------------------------------
    def _allow(self, field: str) -> bool:
        return bool(self.fields.get(field, False))

    def _take(self, field: str, cur: str, new: str) -> tuple[str, bool]:
        """标量字段：返回 (新值, 是否变化)。"""
        if not new or not self._allow(field):
            return cur, False
        if cur and self.fill_only and field not in self.overwrite:
            return cur, False
        if str(cur) != str(new):
            return new, True
        return cur, False

    def _take_list(self, field: str, cur: list, new: list) -> tuple[list, bool]:
        if not new or not self._allow(field):
            return cur, False
        if cur and self.fill_only and field not in self.overwrite:
            return cur, False
        if [str(x) for x in cur] != [str(x) for x in new]:
            return list(new), True
        return cur, False

    def _merge(self, book, data: dict) -> bool:
        changed = False

        book.authors, ch = self._take_list("authors", list(book.authors or []),
                                           list(data.get("authors") or []))
        changed = changed or ch
        book.translator, ch = self._take_list("translators", list(book.translator or []),
                                              list(data.get("translator") or []))
        changed = changed or ch
        book.publisher, ch = self._take("publisher", book.publisher or "", data.get("publisher") or "")
        changed = changed or ch
        book.year, ch = self._take("year", book.year or "", data.get("year") or "")
        changed = changed or ch
        book.original_title, ch = self._take("original_title", book.original_title or "",
                                             data.get("original_title") or "")
        changed = changed or ch
        book.series, ch = self._take("series", book.series or "", data.get("series") or "")
        changed = changed or ch
        book.author_bio, ch = self._take("author_bio", book.author_bio or "",
                                         data.get("author_bio") or "")
        changed = changed or ch
        # 内容简介：默认关；开启且 fill_only_empty 时只补空，想强制覆盖就加进 overwrite_fields
        book.description, ch = self._take("description", book.description or "",
                                          data.get("description") or "")
        changed = changed or ch
        # 评分（新字段）：仅当开启了 rating
        rating = str(data.get("rating") or "").strip()
        if rating and self._allow("rating") and book.rating != rating:
            book.rating = rating
            changed = True

        # 链接：豆瓣条目地址、作者/译者/出版社/丛书链接（正文「书籍信息」用）
        links = book.links if isinstance(book.links, dict) else {}
        for lk in ("link_author", "link_translator", "link_publisher", "link_series"):
            if data.get(lk) and not links.get(lk):
                links[lk] = data[lk]
                changed = True
        url = data.get("url") or ""
        if url and not links.get("subject_url"):
            links["subject_url"] = url
            changed = True
        book.links = links
        return changed

    def _maybe_cover(self, book, data: dict) -> None:
        if book.cover or not data.get("cover_url") or not self._allow("cover"):
            return
        url = data["cover_url"]
        if not str(url).startswith("http"):
            return
        try:
            db.throttle(min(self.interval, 1.0))
            self.requests += 1
            raw = db.http_get(url, self.timeout, headers={"Referer": "https://book.douban.com/"})
        except Exception:  # noqa: BLE001
            return
        if not raw or not (raw[:2] == b"\xff\xd8" or raw[:8] == b"\x89PNG\r\n\x1a\n"):
            return
        try:
            from bm_engine import _prepare_cover
            blob, ext = _prepare_cover(raw, self.cfg)
        except Exception:  # noqa: BLE001
            return
        if blob:
            book.cover = blob
            book.cover_ext = ext or ".jpeg"
            book.cover_from = "cover:douban"

    # ------------------------------------------------------------------
    def stats(self) -> dict:
        return {
            "enabled": self.enabled,
            "requests": self.requests,
            "cache_hits": self.cache_hits,
            "filled": self.filled,
            "blocked": self.blocked,
            "disabled": self.disabled,
            "disabled_reason": self.disabled_reason,
            "reasons": dict(self.reasons),
            "reason_items": {k: list(v[:40]) for k, v in self.reason_items.items()},
        }
