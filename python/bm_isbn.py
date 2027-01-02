#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ISBN helpers, isbn_map.json rules and the offline metadata-ISBN audit (M2a).

No network access in this module.

Pieces:
  * ISBN checks / conversion / registration group (which language area)
  * isbn_map.json read & write rules (manual edit always wins)
  * audit: scan library metadata ISBNs; valid ones are written into isbn_map,
    suspicious ones go into the pending list (md for humans + txt for search)

Why the audit writes into isbn_map: from M2 on, card generation and online
search read ISBN from isbn_map only, so isbn_map is the single source of truth.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import urllib.parse
from pathlib import Path

import bm_clean as bc
from bm_proto import log, progress

# ---------------------------------------------------------------------------
# ISBN basics
# ---------------------------------------------------------------------------
# Chinese-language registration groups: 978-7 mainland, 957/986/626 Taiwan,
# 962/988 Hong Kong, 981/983/967/966/964/965 Macao & Singapore/Malaysia etc.
CN_GROUPS = ("7", "957", "986", "626", "962", "988", "981", "983", "967", "966", "964", "965")


def isbn10_to_13(d10: str) -> str:
    core = "978" + d10[:9]
    ssum = sum((1 if i % 2 == 0 else 3) * int(c) for i, c in enumerate(core))
    return core + str((10 - ssum % 10) % 10)


def isbn_checksum_ok(digits: str) -> bool:
    """校验位对不对（10 位按 10 位规则，13 位按 13 位规则）。"""
    d = (digits or "").upper()
    if len(d) == 10:
        body = d[:9]
        if not body.isdigit():
            return False
        ssum = sum((10 - i) * int(c) for i, c in enumerate(body))
        chk = d[9]
        calc = 11 - ssum % 11
        calc = 0 if calc == 11 else (10 if calc == 10 else calc)
        return ("X" if calc == 10 else str(calc)) == chk
    if len(d) == 13:
        if not d.isdigit():
            return False
        ssum = sum((1 if i % 2 == 0 else 3) * int(c) for i, c in enumerate(d[:12]))
        return (10 - ssum % 10) % 10 == int(d[12])
    return False


def isbn13_of(digits: str) -> str:
    d = (digits or "").upper()
    return isbn10_to_13(d) if len(d) == 10 else d


def isbn_group(digits: str) -> str:
    """注册组（判断语区）：978-7 中国、978-957/986 台湾、978-962 香港…"""
    d = isbn13_of(digits)
    if not d.startswith(("978", "979")):
        return ""
    body = d[3:]
    for g in CN_GROUPS:
        if body.startswith(g):
            return g
    return body[:1] if body else ""


def is_cn_book(book, lang: str = "") -> bool:
    l = (lang or getattr(book, "language", "") or "").strip().lower()
    if l.startswith("zh") or l in ("chi", "zho", "chinese"):
        return True
    t = getattr(book, "title", "") or ""
    cjk = len(re.findall(r"[\u4e00-\u9fff]", t))
    return cjk >= max(2, len(t) // 3)


# 套装 / 全集 / 分册：按书名基本搜不到单册 ISBN，体检时单独分组
_VOL_MARK = re.compile(
    r"套装|全集|文集|三部曲|上下卷|上中下册|共\s*[\d一二三四五六七八九十]+\s*册|"
    r"全\s*[\d一二三四五六七八九十]+\s*册|\d+\s*[-–]\s*\d+\s*[册卷]|"
    r"第\s*[\d一二三四五六七八九十]+\s*[册卷]")


def is_set_edition(title: str) -> bool:
    return bool(_VOL_MARK.search(title or ""))


def douban_isbn_url(isbn: str) -> str:
    return f"https://book.douban.com/isbn/{isbn}/"


# ---------------------------------------------------------------------------
# 检索词（从脚本版 clean_query 移植；M2b 的豆瓣搜索也会用）
# ---------------------------------------------------------------------------
_SERIES_WORDS = re.compile(r"教材|丛书|文库|系列|规划|全集|文集|读本|书系|套装|精选|合集|大系")
_EXT = re.compile(r"\.(epub|pdf|mobi|azw3|azw|cbz|cbr|txt|djvu)$", re.I)
_TRAIL_GROUP = re.compile(r"\s*[（(\[【][^（）()\[\]【】]{0,40}[)）\]】]\s*$")
_LEAD_GROUP = re.compile(r"^\s*[（(\[【][^（）()\[\]【】]{0,40}[)）\]】]\s*")


def clean_query(title: str) -> str:
    """把本地书名收拾成适合搜索的样子。"""
    t = re.sub(r"[《》「」『』“”\"]", " ", title or "")
    t = _EXT.sub("", t.strip())
    t = bc.strip_site_suffix(t)
    for _ in range(3):
        stripped = _LEAD_GROUP.sub("", t)
        if stripped == t:
            break
        t = stripped
    t = re.sub(r"【[^】]*】", " ", t)
    for _ in range(4):
        stripped = _TRAIL_GROUP.sub("", t)
        if stripped == t:
            break
        t = stripped
    t = re.sub(r"\s*[=＝]\s*.*$", "", t)
    if len(t) > 34:
        head = re.split(r"[（(\[【]", t)[0].strip(" -_—–·:：,，")
        if len(head) >= 6:
            t = head
    if len(t) > 34:
        sep = r"[：:]" if re.search(r"[：:]", t) else r"[，,；;]"
        parts = [p.strip(" -_—–·:：,，") for p in re.split(sep, t)]
        parts = [p for p in parts if len(p) >= 2]
        picked = next((p for p in parts if not _SERIES_WORDS.search(p)), "")
        if picked or parts:
            t = _TRAIL_GROUP.sub("", picked or parts[0])
    t = re.sub(r"\s{2,}", " ", t).strip(" -_—–·:：,，.。")
    if re.search(r"[（(]", t):
        head = re.split(r"[（(]", t)[0].strip(" -_—–·:：,，")
        if len(head) >= 4:
            t = head
    t = re.sub(r"[\[\]【】［］〔〕]", " ", t)
    t = re.sub(r"\s{2,}", " ", t).strip(" -_—–·:：,，.。")
    return t or (title or "")


# ---------------------------------------------------------------------------
# isbn_map.json 读写规则
# ---------------------------------------------------------------------------
def load_map_raw(path: Path | str) -> dict:
    """读 isbn_map.json 原文（不解析规则）。文件不存在或坏了返回空骨架。"""
    if not path:
        return {"generated": "", "items": {}}
    p = Path(path)
    if not p.exists():
        return {"generated": "", "items": {}}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {"generated": "", "items": {}}
    if not isinstance(raw, dict):
        return {"generated": "", "items": {}}
    if not isinstance(raw.get("items"), dict):
        raw["items"] = {}
    return raw


def save_map_raw(path: Path | str, raw: dict) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(raw, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    tmp.replace(p)


def record_isbn(rec) -> str:
    """记录里的 ISBN（原样规范化；兼容旧的裸字符串值）。空壳返回 ""。"""
    if isinstance(rec, str):
        return bc.norm_isbn(rec)
    if isinstance(rec, dict):
        return bc.norm_isbn(rec.get("isbn") or "")
    return ""


def record_is_manual(rec) -> bool:
    """手改判定：manual:true，或 isbn 与 fetched_isbn 不同。手改永远采用。"""
    if not isinstance(rec, dict):
        return False
    if rec.get("manual") is True:
        return True
    isbn = record_isbn(rec)
    if isbn and "fetched_isbn" in rec:
        fetched = bc.norm_isbn(rec.get("fetched_isbn") or "")
        if isbn != fetched:
            return True
    return False


def record_effective_isbn(rec) -> str:
    """按采用规则返回 ISBN：为空、或 use:false 且没手改 → 返回 ""。"""
    isbn = record_isbn(rec)
    if not isbn:
        return ""
    if isinstance(rec, dict) and rec.get("use") is False and not record_is_manual(rec):
        return ""
    return isbn


def effective_map(raw: dict) -> dict[str, str]:
    """isbn_map → {源文件名: ISBN}，只留会被采用的条目。"""
    items = raw.get("items") if isinstance(raw, dict) else None
    out: dict[str, str] = {}
    for name, rec in (items or {}).items():
        isbn = record_effective_isbn(rec)
        if isbn:
            out[name] = isbn
    return out


def make_metadata_entry(isbn: str, filled_shell: bool = False) -> dict:
    """体检校验通过、由元数据写入 isbn_map 的条目（与脚本版字段兼容）。"""
    note = "元数据 ISBN 校验通过（未联网核对）"
    if filled_shell:
        note += "；原为空壳条目"
    return {
        "isbn": isbn,
        "fetched_isbn": isbn,
        "conf": "元数据",
        "use": True,
        "db_title": "",
        "db_author": "",
        "db_year": "",
        "url": douban_isbn_url(isbn),
        "note": note,
        "source": "元数据",
    }


# ---------------------------------------------------------------------------
# 体检（离线）
# ---------------------------------------------------------------------------
def _cell(text: str, limit: int = 34) -> str:
    return (text or "").replace("|", "/").replace("\n", " ")[:limit]


def _search_link(title: str) -> str:
    q = urllib.parse.quote(clean_query(title)[:28])
    return f"[搜](https://book.douban.com/subject_search?search_text={q})"


def run_audit(raw_cfg: dict) -> dict:
    """离线体检：只看元数据里已经有 ISBN 的书。

    * 校验通过 → 写入 isbn_map（conf=元数据）
    * 校验位/长度不对、中文书用了外国书号 → 待查清单（.md 给人看 / .txt 给补搜）
    * 套装 → 单独分组，不进 .txt
    * isbn_map 里已有不同号 → 以 map 为准，列出来
    * map 里被停用（use:false 且没手改）的条目 → 不动，列出来
    """
    from bm_engine import ENGINE_DEFAULTS, collect, deep_merge, filename_title, filter_scope, parse_book

    cfg = deep_merge(ENGINE_DEFAULTS, raw_cfg or {})
    pats = bc.clean_patterns(cfg)
    workspace = Path(cfg.get("workspace") or ".")
    lists_dir = Path(cfg.get("lists_dir") or (workspace / "lists"))
    map_path = cfg.get("isbn_map") or str(workspace / "isbn_map.json")
    # M4 信任元数据模式：元数据里的 ISBN 不校验、直接写入 isbn_map（conf=元数据，use=true）
    trust_meta = bool((cfg.get("audit") or {}).get("trust_meta"))

    files = collect(cfg)
    files = filter_scope(files, str(cfg.get("scope") or "all"), str(cfg.get("scope_value") or ""), cfg)
    limit = int(cfg.get("limit") or 0)
    if limit > 0:
        files = files[:limit]
    total = len(files)

    raw = load_map_raw(map_path)
    items: dict = raw["items"]
    map_effective = effective_map(raw)

    written: list[tuple[str, str, str]] = []       # (title, isbn, 说明)
    already: int = 0                               # 已在 map 且一致
    map_fix: list[tuple[str, str, str, str]] = []  # (title, meta_isbn, map_isbn, conf/note)
    bad_fmt: list[tuple[str, str, str]] = []       # (name, title, isbn)
    bad_grp: list[tuple[str, str, str]] = []       # (name, title, isbn)
    sets: list[tuple[str, str, str]] = []          # (name, title, isbn)
    disabled: list[tuple[str, str, str, str]] = []  # (name, title, meta_isbn, map_isbn)
    failed: list[tuple[str, str]] = []
    parsed: list[dict] = []
    placeholders: list[tuple[str, str, str]] = []   # (title, name, note)
    with_isbn = 0
    no_isbn = 0

    log(f"体检 {total} 个文件（只看元数据里已有 ISBN 的）"
        + ("；信任元数据：有号就写入 map，不做校验" if trust_meta else "") + "…")
    for i, path in enumerate(files, 1):
        progress(i, total, path.name)
        try:
            book = parse_book(path, cfg, want_cover=False)   # 不处理封面，快
        except Exception as exc:  # noqa: BLE001
            failed.append((path.name, f"{type(exc).__name__}: {exc}"))
            continue
        title = filename_title(book, cfg, pats) or book.title or path.stem
        isbn = bc.norm_isbn(book.isbn)
        parsed.append({
            "name": path.name, "title": title, "title_raw": book.title or path.stem,
            "authors": "、".join(bc.clean_author(a) for a in (book.authors or [])[:3]),
            "meta_isbn": isbn, "reason": "", "set": False,
        })
        if not isbn:
            no_isbn += 1
            continue
        with_isbn += 1
        rec = items.get(path.name)

        if isinstance(rec, dict):
            eff = record_effective_isbn(rec)
            if eff:
                if eff == isbn:
                    already += 1
                else:
                    if record_is_manual(rec):
                        brief = "手改 / 手填的 ISBN（永远优先）"
                    else:
                        brief = "、".join(x for x in (str(rec.get("conf") or ""),
                                                      str(rec.get("note") or "")) if x)
                    map_fix.append((title, isbn, eff, brief))
                continue
            old_isbn = record_isbn(rec)
            if old_isbn:
                # map 里有号但被停用（use:false 且没手改）→ 不动它
                disabled.append((title, path.name, isbn, old_isbn))
                continue
            # 空壳条目（未找到/无 ISBN）→ 校验通过就补上
            filled_shell = True
        else:
            filled_shell = False

        reason = ""
        if not trust_meta:
            if len(isbn) not in (10, 13) or not isbn_checksum_ok(isbn):
                reason = "校验位/长度不对"
            elif is_cn_book(book) and isbn_group(isbn) not in CN_GROUPS:
                g13 = isbn13_of(isbn)
                reason = f"中文书却用 {g13[:3]}-{isbn_group(isbn)} 书号"

        if reason:
            parsed[-1]["reason"] = reason
            if is_set_edition(title) or is_set_edition(path.stem):
                parsed[-1]["set"] = True
                sets.append((path.name, title, isbn))
            elif reason.startswith("校验位"):
                bad_fmt.append((path.name, title, isbn))
            else:
                bad_grp.append((path.name, title, isbn))
            continue

        # 校验通过（或信任元数据）→ 写入 map
        entry = dict(rec) if isinstance(rec, dict) else {}
        entry.update(make_metadata_entry(isbn, filled_shell=filled_shell))
        if trust_meta:
            entry["source"] = "元数据"
            entry["note"] = "信任元数据 ISBN（未校验，直接采用）" + ("；原为空壳条目" if filled_shell else "")
        if isinstance(rec, dict) and rec.get("manual") is False:
            entry["manual"] = False
        items[path.name] = entry
        written.append((title, isbn, "补进原空壳条目" if filled_shell else "新写入"))

    # 所有还没有条目的书都写入 isbn_map 占位（conf=待补），后续补搜 / 手改都在 map 里进行
    for info in parsed:
        name = info["name"]
        if name in items:
            continue
        if info["set"]:
            tag = "套装，暂不按书名搜；可手填 ISBN"
        elif info["reason"]:
            tag = f"元数据 ISBN 可疑（{info['reason']}：{info['meta_isbn']}）；待补搜"
        elif info["meta_isbn"]:
            tag = "待补搜"
        else:
            tag = "元数据没有 ISBN，待补搜"
        raw_title = info["title_raw"] or info["title"]
        short = clean_query(raw_title)[:40]
        items[name] = {
            "title": short or info["title"][:40],
            "title_raw": info["title_raw"],
            "author": info["authors"],
            "isbn": "", "fetched_isbn": "", "url": "",
            "search_url": "https://www.douban.com/search?cat=1001&q=" + urllib.parse.quote(
                f"{clean_query(raw_title)[:24]} {(info['authors'] or '').split('、')[0]}".strip()),
            "conf": "待补", "use": False, "manual": None,
            "db_title": "", "db_author": "", "db_year": "",
            "note": "占位：" + tag,
        }
        placeholders.append((info["title"], name, tag))

    suspect = bad_fmt + bad_grp

    # ---- 落盘：清单（每次新文件，带时间戳）+ 指针 ----
    stamp = f"{dt.datetime.now():%Y-%m-%d-%H%M%S}"
    lists_dir.mkdir(parents=True, exist_ok=True)
    txt = lists_dir / f"待查ISBN-{stamp}.txt"
    md = lists_dir / f"待查ISBN-{stamp}.md"
    latest = lists_dir / "_latest.txt"
    suspect_names = [x[0] for x in suspect]
    txt.write_text("\n".join(suspect_names), encoding="utf-8")
    latest.write_text("\n".join(suspect_names), encoding="utf-8")

    L: list[str] = [f"# 元数据 ISBN 体检（{stamp}）", ""]
    if trust_meta:
        L.append("> 模式：信任元数据 ISBN（不校验校验位/书号区，元数据有号就写入 isbn_map）。")
        L.append("")
    L.append(f"扫了 {total} 个文件：{with_isbn} 本元数据带 ISBN，{no_isbn} 本没有"
             f"（不参与体检，留给补搜）" + (f"，解析失败 {len(failed)} 本" if failed else "") + "。")
    L.append("")
    L.append("| 结果 | 本数 |")
    L.append("| --- | --- |")
    L.append(f"| 校验通过，已写入 isbn_map | {len(written)} |")
    L.append(f"| 已在 isbn_map 且一致 | {already} |")
    L.append(f"| isbn_map 是另一个号，按 map 为准 | {len(map_fix)} |")
    L.append(f"| 可疑，待补搜（校验位/长度 {len(bad_fmt)}、国别 {len(bad_grp)}） | {len(suspect)} |")
    L.append(f"| 套装，暂不搜 | {len(sets)} |")
    L.append(f"| isbn_map 里有号但已停用，没动 | {len(disabled)} |")
    L.append(f"| 写入 isbn_map 占位（conf=待补，还没号的书） | {len(placeholders)} |")
    L.append("")

    if written:
        L += [f"## 已写入 isbn_map（校验通过）（{len(written)} 本）", "",
              "| 书名 | ISBN | 说明 |", "| --- | --- | --- |"]
        L += [f"| {_cell(t)} | `{i}` | {n} |" for t, i, n in written]
        L.append("")
    if map_fix:
        L += [f"## 已由 isbn_map 修正，不用搜（{len(map_fix)} 本）", "",
              "| 书名 | 元数据 ISBN | 改用 map 的 | 置信 / 备注 |",
              "| --- | --- | --- | --- |"]
        L += [f"| {_cell(t, 30)} | `{o}` | `{n}` | {_cell(c, 40)} |" for t, o, n, c in map_fix]
        L.append("")
    for label, data in (("校验位/长度不对", bad_fmt), ("中文书用了别国书号", bad_grp)):
        if not data:
            continue
        L += [f"## 待补搜：{label}（{len(data)} 本）", "",
              "| 书名 | 当前 ISBN | 豆瓣搜索 |", "| --- | --- | --- |"]
        L += [f"| {_cell(t, 30)} | `{i}` | {_search_link(t)} |" for _, t, i in data]
        L.append("")
    if sets:
        L += [f"## 套装书，暂不搜（{len(sets)} 本）", "",
              "> 套装按书名基本搜不到，先跳过；真想要的话把书名单独拿去豆瓣搜。", "",
              "| 书名 | 当前 ISBN |", "| --- | --- |"]
        L += [f"| {_cell(t, 30)} | `{i}` |" for _, t, i in sets]
        L.append("")
    if disabled:
        L += [f"## isbn_map 里有记录但被停用，未自动采用（{len(disabled)} 本）", "",
              "> 这些书 map 里的条目是 `use:false` 且你没手改过它；体检不会动它。"
              "要把元数据的号写进 map，把该条删掉或把 `use` 改回 `true` 后再体检。", "",
              "| 书名 | 元数据 ISBN | map 里的 ISBN |", "| --- | --- | --- |"]
        L += [f"| {_cell(t, 30)} | `{m}` | `{o}` |" for t, _, m, o in disabled]
        L.append("")
    if failed:
        L += [f"## 解析失败（{len(failed)} 本）", ""]
        L += [f"- `{n}`：{e}" for n, e in failed]
        L.append("")

    L += ["---", "",
          f"待补搜的 {len(suspect)} 本列在上面；机器读的清单是同目录的 `{txt.name}`，"
          f"`_latest.txt` 已指向它。", ""]
    md.write_text("\n".join(L), encoding="utf-8")

    # ---- 写回 isbn_map（写了条目才改写文件）----
    if written or placeholders:
        raw["generated"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
        save_map_raw(map_path, raw)
        if written:
            log(f"写入 isbn_map：{len(written)} 条（conf=元数据）")
        if placeholders:
            log(f"写入 isbn_map 占位：{len(placeholders)} 条（conf=待补）")

    log(f"体检完：{with_isbn} 本带 ISBN → 写入 map {len(written)}、已在 map {already}、"
        f"按 map 修正 {len(map_fix)}、待补搜 {len(suspect)}（校验位 {len(bad_fmt)} / 国别 {len(bad_grp)}）、"
        f"套装 {len(sets)}、停用未动 {len(disabled)}"
        + (f"、解析失败 {len(failed)}" if failed else ""))
    for _, t, i in suspect[:20]:
        log(f"  · {t[:34]:36} {i:14}")
    if len(suspect) > 20:
        log(f"  … 还有 {len(suspect) - 20} 本，看清单文件")
    log(f"清单：{md.name}（看的） / {txt.name}（补搜用）")

    return {
        "ok": True,
        "summary": {
            "files": total,
            "with_isbn": with_isbn,
            "no_isbn": no_isbn,
            "failed": len(failed),
            "written": len(written),
            "in_map": already,
            "map_fix": len(map_fix),
            "suspect": len(suspect),
            "bad_fmt": len(bad_fmt),
            "bad_group": len(bad_grp),
            "sets": len(sets),
            "disabled": len(disabled),
            "placeholders": len(placeholders),
            "trust_meta": trust_meta,
        },
        "list_md": str(md),
        "list_txt": str(txt),
        "latest": str(latest),
        "failed_items": [f"{n}: {e}" for n, e in failed[:10]],
    }
