#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Online ISBN search pipeline (M2b).

For each book in scope that has no entry in isbn_map.json (or, with redo,
only has a 低/未找到 entry):
  1. find Douban candidates via 联想接口 (default); fall back to the main-site
     book search (www.douban.com/search?cat=1001) when the suggest pool is
     empty or every candidate's author mismatches;
  2. open the best candidate's subject page and read its ISBN;
  3. judge confidence: title tier + author match + edition / set / publisher / year;
  4. merge into isbn_map.json (manual edits always win, disabled entries stay disabled);
  5. after the loop write 对照表-时间.md (this batch only) + a log file.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import time
import urllib.parse
from pathlib import Path

import bm_clean as bc
import bm_douban as db
from bm_douban import norm_for_cmp
from bm_isbn import (
    clean_query,
    douban_isbn_url,
    effective_map,
    is_set_edition,
    load_map_raw,
    record_is_manual,
    record_isbn,
    save_map_raw,
)
from bm_proto import log, progress

# ---------------------------------------------------------------------------
# 检索词变体（移植自脚本版）
# ---------------------------------------------------------------------------
_SERIES_WORDS = re.compile(r"教材|丛书|文库|系列|规划|全集|文集|读本|书系|套装|精选|合集|大系")
_TRAIL_GROUP = re.compile(r"\s*[（(\[【][^（）()\[\]【】]{0,40}[)）\]】]\s*$")


def _strip_seq(t: str) -> str:
    s = re.sub(r"\s*\d+\s*[+＋]\s*\d+\s*$", "", t)
    s = re.sub(r"\s*[（(]?\s*(?:套装|全)\s*\d+\s*册\s*[)）]?\s*$", "", s)
    s = re.sub(r"(?<=[\u4e00-\u9fff])[\d０-９]+\s*$", "", s)
    s = re.sub(r"\s+", " ", s).strip(" -_—–·:：,，")
    return s if len(s) >= 2 else t


def _title_candidates(core: str) -> list[str]:
    outs = [core]
    short = _strip_seq(core)
    if short != core:
        outs.append(short)
    if re.search(r"[：:]", core):
        left, right = [x.strip(" -_—–·") for x in re.split(r"[：:]", core, maxsplit=1)]
        if right and len(right) >= 2:
            if _SERIES_WORDS.search(left) or len(left) > 20:
                outs = [right, core] + outs
            elif len(left) >= 2:
                outs = [left, core, right] + outs
    if " " in short:
        head = short.split(" ")[0].strip()
        if len(head) >= 3:
            outs.append(head)
    vol = re.split(r"\s+\d+\s|第[一二三四五六七八九十\d]+[卷册辑部]|[·・]\s*\d+\s", short)[0].strip()
    if vol and vol != short and len(vol) >= 3:
        outs.append(vol)
    return [t for t in dict.fromkeys(outs) if t and len(t) >= 2]


def query_variants(book, stem: str) -> list[tuple[str, str]]:
    """[(检索词, 用于比对的书名)]：书名+作者 → 书名 → 副标题…"""
    core = clean_query(book.title or stem)
    au = bc.clean_author(book.authors[0]) if book.authors else ""
    cands: list[tuple[str, str]] = []
    for t in _title_candidates(core):
        if au and norm_for_cmp(au) not in norm_for_cmp(t):
            cands.append((f"{t} {au}", t))
        cands.append((t, t))
    out, seen = [], set()
    for q, probe in cands:
        if q not in seen:
            seen.add(q)
            out.append((q, probe))
    return out[:4]


# ---------------------------------------------------------------------------
# 作者比对（移植自脚本版）
# ---------------------------------------------------------------------------
_BAD_AU = re.compile(r"^(美|英|法|德|日|俄|意|加|澳|韩|中|台|港|译|著|编|等|作者|佚名)$")
_JUNK_AU = re.compile(
    r"(?i)scanner|scan|ocr|camera|z-?lib|1lib|library\)|\.(?:txt|pdf|epub|mobi|azw3)\b|"
    r"^(?:author|admin|unknown|none|n/?a)$")
_PUB_JUNK = re.compile(
    r"(?i)www|https?://|\.(?:com|net|org|sk)\b|huibooks|z-?lib|1lib|epub|掌上|书苑|書苑|"
    r"大书库|资源分享|群\d{2,}|扫描|ocr|unknown|^\[?未知")
_NOISE_AU = re.compile(
    r"出版|書局|书局|书店|書店|大学|大學|学院|公司|集团|编委|编辑部|工作室|丛书|叢書|文集|全集|"
    r"z-library|1lib|z-lib|\.sk\b|\.com\b|\.net\b|\.org\b", re.I)


def sane_authors(names) -> list[str]:
    out = []
    for n in names or []:
        c = bc.clean_author(n)
        if len(c) < 2 or _BAD_AU.match(c) or _JUNK_AU.search(c):
            continue
        out.append(c)
    return out


_AU_SPLIT = re.compile(r"[、,，;；/／·]|\s+and\s+|\s+")


def _au_parts(text: str) -> list[str]:
    out = []
    for piece in _AU_SPLIT.split(text or ""):
        c = bc.clean_author(piece.strip())
        if not c:
            continue
        n = norm_for_cmp(c)
        if len(n) >= 2:
            out.append(n)
    return out


def _leaf_pieces(text: str, depth: int = 0) -> list[str]:
    out = []
    for kind, part in bc.split_parens(text or ""):
        if kind == "t":
            out.append(part)
            continue
        inner = bc._inner(part)
        if any(ch in inner for ch in "（）()【】[]［］〔〕"):
            if depth < 3:
                out += _leaf_pieces(inner, depth + 1)
        elif inner:
            out.append(inner)
    return out


def authors_from_name(stem: str, title: str = "") -> list[str]:
    """从文件名括号里捞作者（元数据作者是扫描仪名/单字国籍时的兜底）。"""
    out: list[str] = []
    n_title = norm_for_cmp(clean_query(title)) if title else ""
    stem = re.sub(r"\.(?:epub|pdf|mobi|azw3|txt|djvu)$", "", stem or "", flags=re.I)
    for piece in _leaf_pieces(stem):
        for tok in re.split(r"[、,，;；/／]|\s{2,}", piece):
            tok = re.sub(r"\s*[·・]\s*", "·", tok.strip())
            c = bc.clean_author(tok).strip(" 　（）()【】［］〔〕·,，、;；-—.")
            if not c or len(c) < 2 or len(c) > 16:
                continue
            if re.search(r"[=＝:：]", c):
                continue
            if re.search(r"(?:版|册|卷|辑|教材|规划|規劃|丛书|叢書)$", c):
                continue
            if _JUNK_AU.search(c) or _NOISE_AU.search(c) or _BAD_AU.match(c):
                continue
            nc = norm_for_cmp(c.replace("、", ""))
            if n_title and (nc in n_title or n_title in nc):
                continue
            if re.search(r"[\u4e00-\u9fff]", c):
                out.append(c)
            elif re.fullmatch(r"[A-Za-z][A-Za-z.\-' ]{2,30}", c) and len(c.split()) >= 2:
                out.append(c)
    return list(dict.fromkeys(out))[:6]


def _au_match(mine: list[str], theirs: str) -> str:
    if not mine or not (theirs or "").strip():
        return "unknown"
    t_parts = [x for x in _au_parts(theirs) if x]
    if not t_parts:
        return "unknown"
    mine_parts = []
    for m in mine[:6]:
        mine_parts += [x for x in _au_parts(m) if x]
    if not mine_parts:
        return "unknown"
    for k in mine_parts:
        if len(k) < 2:
            continue
        for tp in t_parts:
            if len(tp) < 2:
                continue
            if (k == tp and len(k) >= 3) or (len(k) >= 3 and (k in tp or tp in k)):
                return "strong"
    for k in mine_parts:
        if len(k) < 2:
            continue
        for tp in t_parts:
            if len(tp) < 2:
                continue
            common = len(set(k) & set(tp))
            if common >= max(2, int(min(len(k), len(tp)) * 0.7)):
                return "weak"
    return "no"


# ---------------------------------------------------------------------------
# 置信度：书名 tier + 作者 + 版次/册数/出版社/年份
# ---------------------------------------------------------------------------
def norm_db_title(title: str) -> str:
    t = title or ""
    for _ in range(3):
        stripped = _TRAIL_GROUP.sub("", t)
        if stripped == t:
            break
        t = stripped
    return norm_for_cmp(t)


_CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
           "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _cn2int(s: str) -> int | None:
    s = (s or "").strip()
    if s.isdigit():
        return int(s)
    if not s:
        return None
    if s == "十":
        return 10
    if s.startswith("十"):
        return 10 + _CN_NUM.get(s[1:], 0)
    if "十" in s:
        a, b = s.split("十", 1)
        return _CN_NUM.get(a, 1) * 10 + (_CN_NUM.get(b, 0) if b else 0)
    return _CN_NUM.get(s)


def edition_no(text: str) -> set[int]:
    out: set[int] = set()
    for m in re.finditer(r"第\s*([0-9]+|[一二三四五六七八九十]+)\s*版", text or ""):
        n = _cn2int(m.group(1))
        if n and 0 < n < 60:
            out.add(n)
    for m in re.finditer(r"(?<![第0-9])(\d{1,2})\s*版(?!次)", text or ""):
        n = int(m.group(1))
        if 0 < n < 60:
            out.add(n)
    return out


_AU_RANK = {"no": 0, "unknown": 1, "weak": 2, "strong": 3}


def _pub_key(name: str) -> str:
    t = re.sub(r"[（(].*?[)）]", "", name or "")
    t = re.sub(r"股份有限公司|有限责任公司|有限公司|出版集团|出版公司|出版社|出版|集团|公司|分社", "", t)
    return norm_for_cmp(t)


def judge(local_title: str, local_authors: list[str], cand: dict, detail: dict,
          name_authors: list[str] | None = None,
          stem: str = "", local_year: str = "", local_pub: str = "") -> tuple[str, str]:
    """置信度：书名匹配强度 + 作者 + 版次/册数/出版社/年份，任何一项对不上就降级。"""
    notes = []
    tier = cand["tier"]
    db_authors = "、".join(detail.get("authors") or []) or cand.get("author", "")
    mine = [bc.clean_author(x) for x in (local_authors or [])[:3] if x]
    from_name = [x for x in (name_authors or []) if x]

    au = _au_match(mine, db_authors) if mine else "unknown"
    src = "元数据"
    if au in ("no", "unknown") and from_name:
        au2 = _au_match(from_name, db_authors)
        if _AU_RANK.get(au2, 0) > _AU_RANK.get(au, 0):
            au, src = au2, "文件名"

    if tier == 3 and au == "strong":
        level = "高"
    elif tier == 3 and au == "unknown":
        level = "中"
        if not _au_parts(db_authors):
            notes.append("豆瓣无可用作者，无法核对")
        elif not (mine or from_name):
            notes.append("本地无作者，无法核对")
        else:
            notes.append("本地作者不可用，无法核对")
    elif tier == 3 and au == "weak":
        level = "中"
        notes.append("作者部分对得上")
    elif tier == 2 and au == "strong":
        level = "中"
        notes.append("书名是包含关系")
    else:
        level = "低"
    if src == "文件名" and au in ("strong", "weak"):
        notes.append("作者按文件名核对")
    if au == "no":
        notes.append(f"作者对不上（豆瓣：{db_authors[:16]}"
                     + (f"／文件名：{'、'.join(from_name)[:16]}" if src == "元数据" and from_name else "")
                     + "）")
    if tier == 1:
        notes.append("书名差异大")

    db_title = detail.get("title") or cand["title"]

    le = edition_no(f"{local_title} {stem}")
    de = edition_no(db_title)
    if le and de and not (le & de):
        level = "低"
        notes.append("版次不同（本地第%s版，豆瓣第%s版）"
                     % ("/".join(map(str, sorted(le))), "/".join(map(str, sorted(de)))))
    if is_set_edition(f"{local_title} {stem}") != is_set_edition(db_title):
        level = "低"
        notes.append("套装/单册对不上")
    pk_l = "" if _PUB_JUNK.search(local_pub or "") else _pub_key(local_pub)
    pk_d = _pub_key(detail.get("publisher") or "")
    if len(pk_l) >= 3 and len(pk_d) >= 3 and pk_l not in pk_d and pk_d not in pk_l:
        level = "低"
        notes.append(f"出版社不同（本地：{local_pub[:14]}／豆瓣：{(detail.get('publisher') or '')[:14]}）")
    ly = (local_year or "")[:4]
    dy = (detail.get("year") or "")[:4]
    if ly.isdigit() and dy.isdigit():
        gap = abs(int(ly) - int(dy))
        if gap >= 5:
            if level == "高":
                level = "中"
            notes.append(f"年份差 {gap} 年，可能不是同一版")
        elif gap >= 3:
            notes.append(f"年份差 {gap} 年")
    if not (detail.get("year") or ""):
        notes.append("无出版年")
    return level, "；".join(notes)


# ---------------------------------------------------------------------------
# 候选（联想 → 主站搜索回退）
# ---------------------------------------------------------------------------
def _tier_of(t: str, q_core: str) -> tuple[bool, int]:
    if not t or not q_core:
        return False, 0
    if t == q_core:
        return True, 3
    if t.startswith(q_core) or q_core.startswith(t):
        return True, 2
    if q_core in t or t in q_core:
        return True, 1
    return False, 0


def cand_suggest(probe: str, book, timeout: int, cache) -> list[dict]:
    try:
        items = db.suggest(probe, timeout, cache)
    except db.Blocked:
        raise
    q_core = norm_for_cmp(re.sub(r"\s+", "", probe or ""))
    mine = [bc.clean_author(x) for x in (book.authors or [])[:2] if x]
    out = []
    for it in items or []:
        if not str(it.get("id") or "").isdigit():
            continue
        title = (it.get("title") or "").strip()
        ok, tier = _tier_of(norm_db_title(title), q_core)
        if not ok:
            continue
        au_line = (it.get("author_name") or "").strip()
        au = _au_match(mine, au_line)
        au_score = {"strong": 2, "weak": 1, "unknown": 0, "no": -2}[au]
        out.append({
            "id": str(it["id"]), "title": title, "author": au_line, "publisher": "",
            "abstract": au_line, "votes": 0,
            "score": tier * 10 + au_score * 4, "tier": tier, "au": au,
        })
    out.sort(key=lambda x: -x["score"])
    return out[:3]


def cand_main(probe: str, book, timeout: int, cache) -> list[dict]:
    try:
        items = db.main_search(probe, timeout, cache)
    except db.Blocked:
        raise
    q_core = norm_for_cmp(re.sub(r"\s+", "", probe or ""))
    mine = [bc.clean_author(x) for x in (book.authors or [])[:2] if x]
    out = []
    for it in items or []:
        title = (it.get("title") or "").strip()
        ok, tier = _tier_of(norm_db_title(title), q_core)
        if not ok:
            continue
        cast = it.get("cast") or ""
        parts = [p.strip() for p in cast.split("/") if p.strip()]
        au_line, pub = "", ""
        # cast: 作者 / 出版社 / 年份  (作者可能多人用逗号)
        for p in parts:
            if not pub and re.search(r"出版社|出版公司|书局|书店|Press|University|大学出版|集团", p):
                pub = p
            elif not au_line and not re.match(r"^(19|20)\d{2}", p):
                au_line = p
        au = _au_match(mine, au_line)
        au_score = {"strong": 2, "weak": 1, "unknown": 0, "no": -2}[au]
        votes = int(it.get("votes") or 0)
        out.append({
            "id": str(it["id"]), "title": title, "author": au_line, "publisher": pub,
            "abstract": it.get("abstract") or "", "votes": votes,
            "score": tier * 10 + au_score * 4 + min(votes, 3000) / 1500.0,
            "tier": tier, "au": au,
        })
    out.sort(key=lambda x: -x["score"])
    return out[:3]


# ---------------------------------------------------------------------------
# 对照表（只含本批）
# ---------------------------------------------------------------------------
_VERSION_HINT = re.compile(r"版次不同|出版社不同|套装/单册对不上|可能不是同一版")


def render_table(rows: list[dict]) -> list[str]:
    order = {"高": 0, "中": 1, "低": 2}
    rows = sorted(rows, key=lambda r: (order.get(r["conf"], 9), (r.get("title") or "").lower()))
    def cnt(c):
        return sum(1 for r in rows if r["conf"] == c)
    lines = ["# 本次补搜对照表", "",
             f"生成时间：{dt.datetime.now():%Y-%m-%d %H:%M}", "",
             f"共 {len(rows)} 本：高 {cnt('高')}、中 {cnt('中')}、低 {cnt('低')}、未找到 {cnt('无')}", "",
             "**怎么用**：`高` 直接信；`中` 建议瞄一眼作者/年份；`低` 默认不采用（`use:false`）。",
             "要剔除某本，把 `isbn_map.json` 里那条 `\"use\": true` 改成 `false`，或整条删掉。", ""]
    for level, title in (("高", "高置信（可直接用）"), ("中", "待确认（建议核对）"),
                         ("低", "低置信（默认不采用）"), ("无", "未找到（需手工）")):
        group = [r for r in rows if r["conf"] == level]
        if not group:
            continue
        lines += [f"## {title}（{len(group)} 本）", ""]
        if level == "无":
            lines += ["| 书名 | 作者 | 豆瓣搜索 | 填 ISBN |", "| --- | --- | --- | --- |"]
            for r in group:
                short = clean_query(r.get("title") or "")
                t = (short or r.get("title") or "").replace("|", "/")[:40]
                au = (r.get("author") or "").replace("|", "/").split("、")[0][:14]
                q = urllib.parse.quote(f"{short[:24]} {au}".strip())
                lines.append(f"| {t} | {au} | "
                             f"[搜](https://www.douban.com/search?cat=1001&q={q}) |  |")
            lines.append("")
            lines += ["这些已经在 `isbn_map.json` 里建好空条目（`isbn`/`url` 为空、`use: false`）。",
                      "填完 ISBN 后把该条 `use` 改成 `true` 即可；链接会按 ISBN 自动生成。", ""]
            continue
        lines += ["| 本地书名 | 豆瓣条目 | 豆瓣作者 | 年份 | ISBN | 备注 |",
                  "| --- | --- | --- | --- | --- | --- |"]
        for r in group:
            t = (r.get("title") or "").replace("|", "/")[:32]
            d = (r.get("db_title") or "").replace("|", "/")[:22]
            link = f"[{d}]({r['url']})" if r.get("url") else d
            lines.append(f"| {t} | {link} | {(r.get('db_author') or '')[:16]} | "
                         f"{r.get('db_year') or ''} | {r.get('isbn') or ''} | {r.get('note') or ''} |")
        lines.append("")
    suspect = [r for r in rows if _VERSION_HINT.search(r.get("note") or "")]
    if suspect:
        lines += [f"## 版本存疑（{len(suspect)} 本）", "",
                  "> 上面分组里也有它们，这里只是把「版次 / 出版社 / 册数 / 年份」对不上的单拎出来，方便一次性核。", "",
                  "| 本地书名 | 豆瓣条目 | 年 | ISBN | 疑点 |", "| --- | --- | --- | --- | --- |"]
        for r in suspect:
            t = (r.get("title") or "").replace("|", "/")[:26]
            d = (r.get("db_title") or "").replace("|", "/")[:20]
            link = f"[{d}]({r['url']})" if r.get("url") else d
            lines.append(f"| {t} | {link} | {r.get('db_year') or ''} | {r.get('isbn') or ''} | "
                         f"{r.get('note') or ''} |")
        lines.append("")
    return lines


# ---------------------------------------------------------------------------
# 用书范围筛选
# ---------------------------------------------------------------------------
def _filter_scope(files: list[Path], scope: str, value: str, cfg: dict) -> list[Path]:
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


def _shell_entry(res: dict) -> dict:
    short = clean_query(res.get("title") or "")[:40]
    au = (res.get("author") or "").split("、")[0]
    return {
        "title": short or (res.get("title") or "")[:40],
        "title_raw": res.get("title") or "",
        "author": res.get("author") or "",
        "isbn": "", "fetched_isbn": "",
        "url": "",
        "search_url": "https://www.douban.com/search?cat=1001&q="
                      + urllib.parse.quote(f"{clean_query(res.get('title') or '')[:24]} {au}".strip()),
        "conf": "未找到", "use": False, "manual": None,
        "db_title": "", "db_author": "", "db_year": "",
        "note": "待手工填 ISBN；填完把 use 改成 true 即可",
    }


def _merge_entry(items: dict, name: str, res: dict, old) -> None:
    """把一条搜索结果并入 isbn_map.items（守手改优先 / 停用不翻回 / 空壳保留）。"""
    old_d = old if isinstance(old, dict) else None
    if old_d and record_is_manual(old_d):
        return
    if not res.get("isbn"):
        if old_d:
            if not old_d.get("isbn"):
                sh = _shell_entry(res)
                old_d.update({k: sh[k] for k in ("title", "title_raw", "author", "search_url")})
            items[name] = old_d
        else:
            items[name] = _shell_entry(res)
        return
    isbn = bc.norm_isbn(res["isbn"])
    entry = {
        "isbn": isbn,
        "fetched_isbn": isbn,
        "conf": res.get("conf") or "低",
        "use": (res.get("conf") in ("高", "中")),
        "db_title": res.get("db_title") or "",
        "db_author": res.get("db_author") or "",
        "db_year": res.get("db_year") or "",
        "db_publisher": res.get("db_publisher") or "",
        "url": res.get("url") or douban_isbn_url(isbn),
        "note": res.get("note") or "",
    }
    if (old_d and old_d.get("use") is False
            and record_isbn(old_d) == isbn):
        entry["use"] = False          # 你手动停用的，重搜到同一个号不翻回
    items[name] = entry


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def _search_book(book, stem: str, title: str, authors: list[str], name_au: list[str],
                 timeout: int, cache, iv_suggest: float, iv_main: float,
                 fallback: bool) -> dict:
    """返回 {conf, isbn, db_title, db_author, db_year, db_publisher, url, note, tier}。"""
    variants = query_variants(book, stem)
    pool: list[dict] = []
    used_main = False
    for _q, probe in variants[:3]:
        db.throttle(iv_suggest)
        cands = cand_suggest(probe, book, timeout, cache)
        if cands:
            pool = cands
            if cands[0]["au"] in ("strong", "weak", "unknown"):
                break
    need_fallback = (not pool) or all(c["au"] == "no" for c in pool)
    if need_fallback and fallback:
        for _q, probe in variants[:2]:
            db.throttle(iv_main)
            cands = cand_main(probe, book, timeout, cache)
            if cands:
                used_main = True
                pool = cands
                break
    if not pool:
        return {"conf": "无", "note": "豆瓣搜不到"}
    pool.sort(key=lambda x: (-(x["au"] == "strong"), -(x["au"] == "weak"), -x["score"]))
    best = pool[0]
    detail: dict = {}
    for cand in pool[:2]:                 # 条目没 ISBN 就换下一个候选
        db.throttle(iv_suggest)
        try:
            d = db.fetch_detail(cand["id"], timeout, cache)
        except db.Blocked:
            raise
        except Exception:  # noqa: BLE001
            d = {}
        if d.get("isbn"):
            best = cand
            detail = d
            break
        if not detail:
            detail = d or {}
    if not detail.get("isbn"):
        return {"conf": "无", "note": "条目无 ISBN" + ("（主站搜索）" if used_main else "")}
    level, note = judge(title, authors, best, detail, name_authors=name_au, stem=stem,
                        local_year=getattr(book, "year", ""), local_pub=getattr(book, "publisher", ""))
    if used_main:
        note = (note + "；" if note else "") + "候选来自主站搜索"
    return {
        "conf": level, "isbn": detail["isbn"],
        "db_title": detail.get("title") or best.get("title") or "",
        "db_author": "、".join(detail.get("authors") or []) or best.get("author") or "",
        "db_year": detail.get("year") or "",
        "db_publisher": detail.get("publisher") or best.get("publisher") or "",
        "url": detail.get("url") or f"https://book.douban.com/subject/{best['id']}/",
        "note": note,
    }


def run_search(raw_cfg: dict) -> dict:
    from bm_engine import ENGINE_DEFAULTS, collect, deep_merge, filename_title, parse_book

    cfg = deep_merge(ENGINE_DEFAULTS, raw_cfg or {})
    sc = dict(cfg.get("search") or {})
    workspace = Path(cfg.get("workspace") or ".")
    tables_dir = Path(cfg.get("tables_dir") or (workspace / "tables"))
    logs_dir = Path(cfg.get("logs_dir") or (workspace / "logs"))
    map_path = cfg.get("isbn_map") or str(workspace / "isbn_map.json")
    pats = bc.clean_patterns(cfg)
    cache = db.Cache(cfg.get("cache_dir") or (workspace / "cache" / "douban.json"))

    scope = str(sc.get("scope") or "all")
    scope_value = str(sc.get("scope_value") or "")
    lang = str(sc.get("lang") or "zh")
    limit = int(sc.get("limit") or 0)
    redo = bool(sc.get("redo"))
    trust_meta = bool(sc.get("trust_meta_isbn"))
    fallback = bool(sc.get("fallback_main_search", True))
    iv_suggest = float(sc.get("interval_suggest") or 2.0)
    iv_main = float(sc.get("interval_main_search") or 5.0)
    block_wait = float(sc.get("block_wait", 60.0))
    timeout = int(sc.get("timeout") or 20)

    logs_dir.mkdir(parents=True, exist_ok=True)
    stamp = f"{dt.datetime.now():%Y%m%d-%H%M%S}"
    log_lines: list[str] = []

    def emit(msg: str, level: str = "info") -> None:
        log(msg, level=level)
        log_lines.append(msg)

    files = collect(cfg)
    files = _filter_scope(files, scope, scope_value, cfg)
    raw = load_map_raw(map_path)
    items: dict = raw["items"]
    eff = effective_map(raw)

    todo: list[tuple[Path, object]] = []
    cnt = {"map": 0, "lang": 0, "done": 0, "err": 0, "redo_keep": 0}
    err_files: list[str] = []
    for f in files:
        rec = items.get(f.name)
        rec_d = rec if isinstance(rec, dict) else None
        conf = (rec_d or {}).get("conf") or ""
        if isinstance(rec, str):
            cnt["map"] += 1
            continue                      # 旧格式（裸字符串）不当待补
        if rec_d and record_is_manual(rec_d):
            cnt["map"] += 1
            continue                      # 手改 / 手填：永不动
        if eff.get(f.name) and conf in ("高", "中", "元数据"):
            cnt["map"] += 1
            continue                      # 已有有效 ISBN
        if rec_d and rec_d.get("use") is False and conf not in ("低", "未找到", "待补"):
            cnt["map"] += 1
            continue                      # 你停用的高/中条目：不重查
        if not redo and rec is not None and conf != "待补":
            cnt["map"] += 1
            continue                      # 未找到 / 低：默认不重查（redo 才重查）
        try:
            book = parse_book(f, cfg, want_cover=False)
        except Exception as exc:  # noqa: BLE001
            cnt["err"] += 1
            err_files.append(f"{f.name[:42]}（{type(exc).__name__}）")
            continue
        if lang != "all" and bc.detect_lang(book) != lang:
            cnt["lang"] += 1
            continue
        todo.append((f, book))
    total_need = len(todo)
    if limit > 0:
        todo = todo[:limit]

    emit(f"补搜 {len(files)} 本（范围={scope}）→ 待搜 {total_need} 本"
         + (f"，本次先跑 {len(todo)} 本" if limit and len(todo) < total_need else "")
         + f"（跳过：已在 map {cnt['map']}、语言不符 {cnt['lang']}、"
           f"已判过 {cnt['done'] + cnt['redo_keep']}、打不开 {cnt['err']}）")

    results: list[dict] = []
    blocked_msg = ""
    stopped = False
    log_file = logs_dir / f"补搜日志-{stamp}.log"

    def flush_log() -> None:
        try:
            log_file.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        except OSError:
            pass

    for i, (f, book) in enumerate(todo, 1):
        progress(i, len(todo), f.name)
        shown = filename_title(book, cfg, pats) or book.title or f.stem
        authors = sane_authors(book.authors)
        name_au = authors_from_name(f.stem, book.title or f.stem)
        res = {"file": f.name, "title": shown, "author": "、".join(authors or name_au[:2]),
               "isbn": "", "conf": "无", "db_title": "", "db_author": "", "db_year": "",
               "db_publisher": "", "url": "", "note": ""}
        try:
            if trust_meta and bc.norm_isbn(book.isbn):
                meta_isbn = bc.norm_isbn(book.isbn)
                d = {}
                for attempt in range(2):
                    try:
                        d = db.lookup_isbn(meta_isbn, timeout, cache)
                        break
                    except db.Blocked:
                        if attempt == 0 and block_wait > 0:
                            emit(f"  豆瓣限流，等 {int(block_wait)}s 再试…", level="warn")
                            time.sleep(block_wait)
                            continue
                        raise
                if d.get("isbn"):
                    res.update({
                        "isbn": d["isbn"], "conf": "高",
                        "db_title": d.get("title") or "", "db_author": "、".join(d.get("authors") or []),
                        "db_year": d.get("year") or "", "db_publisher": d.get("publisher") or "",
                        "url": d.get("url") or douban_isbn_url(d["isbn"]),
                        "note": "信任元数据 ISBN（直接按号查）",
                    })
                else:
                    res["note"] = "信任元数据 ISBN 但豆瓣查不到这个号"
            else:
                got = {}
                for attempt in range(2):
                    try:
                        got = _search_book(book, f.stem, res["title"], authors, name_au,
                                           timeout, cache, iv_suggest, iv_main, fallback)
                        break
                    except db.Blocked:
                        if attempt == 0 and block_wait > 0:
                            emit(f"  豆瓣限流，等 {int(block_wait)}s 再试…", level="warn")
                            time.sleep(block_wait)
                            continue
                        raise
                res.update(got)
        except db.Blocked:
            blocked_msg = "豆瓣拒绝请求（403 / 验证码），本轮已停止；已完成的结果已保存"
            stopped = True
            emit(f"[{i}/{len(todo)}] ⚠ {f.name[:36]} 被豆瓣拒绝，停止本轮", level="warn")
            break
        except Exception as exc:  # noqa: BLE001
            res["note"] = f"出错：{type(exc).__name__}: {exc}"
            emit(f"[{i}/{len(todo)}] × {f.name[:36]} {res['note']}", level="error")

        _merge_entry(items, f.name, res, items.get(f.name))
        results.append(res)
        emit(f"[{i}/{len(todo)}] {res['conf']} {res['title'][:26]:28} "
             f"{res['isbn'] or res['note'] or '未找到'}"
             + (f"（{res['note']}）" if res['isbn'] and res.get('note') else ""))
        if i % 10 == 0:
            raw["generated"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
            save_map_raw(map_path, raw)
            cache.save()
            flush_log()

    # ---- 收尾：写 map / 缓存 / 对照表 / 日志 ----
    if results:
        raw["generated"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
        save_map_raw(map_path, raw)
    cache.save()

    tables_dir.mkdir(parents=True, exist_ok=True)
    table_path = ""
    if results:
        tp = tables_dir / f"对照表-{stamp}.md"
        tp.write_text("\n".join(render_table(results)) + "\n", encoding="utf-8")
        table_path = str(tp)

    def c(k: str) -> int:
        return sum(1 for r in results if r["conf"] == k)
    summary = {
        "total": len(files),
        "todo": total_need,
        "done": len(results),
        "high": c("高"), "mid": c("中"), "low": c("低"), "none": c("无"),
        "skipped_map": cnt["map"], "skipped_lang": cnt["lang"],
        "skipped_rejudged": cnt["redo_keep"], "failed_parse": cnt["err"],
        "blocked": bool(blocked_msg), "message": blocked_msg,
    }
    emit(f"本批 {len(results)} 本：高 {summary['high']}、中 {summary['mid']}、"
         f"低 {summary['low']}、未找到 {summary['none']}"
         + (f"；{blocked_msg}" if blocked_msg else ""))
    if table_path:
        emit(f"对照表：{table_path}")
    flush_log()

    return {
        "ok": True,
        "summary": summary,
        "table": table_path,
        "log": str(log_file),
        "items": [
            {k: r.get(k, "") for k in ("title", "conf", "isbn", "note", "file")}
            for r in results[:300]
        ],
    }
