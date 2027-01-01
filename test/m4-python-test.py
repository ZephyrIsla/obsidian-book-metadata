#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""M4 内部测试（Python 内核侧）：目录映射 + 信任元数据体检。

用 calibre 自带的 Python 跑（插件运行时就是它）：

    calibre-debug -e test/m4-python-test.py

不联网。会在系统临时目录建沙盒，跑完删掉。
"""
from __future__ import annotations

import json
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYDIR = ROOT / "python"
sys.path.insert(0, str(PYDIR))

import bm_clean as bc  # noqa: E402
import bm_engine as eng  # noqa: E402
import bm_isbn as bi  # noqa: E402
import bm_koodo as bk  # noqa: E402

TEMPLATE = ROOT / "templates" / "template.md"

passed = 0


def ok(cond, label):
    global passed
    if not cond:
        raise AssertionError("FAIL: " + label)
    passed += 1
    print("  PASS", label)


def make_cfg(sandbox: Path, lib: Path, **over) -> dict:
    ws = sandbox / "Book Metadata"
    for d in ("reports", "lists", "tables", "logs", "cache"):
        (ws / d).mkdir(parents=True, exist_ok=True)
    cfg = {
        "vault": str(sandbox),
        "workspace": str(ws),
        "library_dirs": [str(lib)],
        "out_dir": str(sandbox / "Book Details"),
        "covers_dir": str(ws / "book_covers"),
        "template": str(TEMPLATE),
        "isbn_map": str(ws / "isbn_map.json"),
        "state": str(ws / "state.json"),
        "reports_dir": str(ws / "reports"),
        "lists_dir": str(ws / "lists"),
        "tables_dir": str(ws / "tables"),
        "logs_dir": str(ws / "logs"),
        "cache_dir": str(ws / "cache" / "douban.json"),
        "koodo_dir": "",
        "strategy": "overwrite",
        "backup_before_overwrite": False,
        "enrich": {"enabled": False},
        "report": True,
        "exclude_dirs": [],          # 默认排除目录里有 "temp"，系统临时目录会命中，测试沙盒里关掉
    }
    cfg.update(over)
    return cfg


def test_subdir_for(sandbox: Path):
    print("== subdir_for（纯函数）")
    lib = sandbox / "lib"
    p1 = lib / "文学" / "小说" / "a.epub"
    p2 = lib / "社科" / "b.pdf"
    p3 = lib / "c.epub"
    for p in (p1, p2, p3):
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"")
    base = {"vault": str(sandbox), "library_dirs": [str(lib)]}
    ok(eng.subdir_for(p1, {**base, "dir_mapping": "flat"}) == "", "flat → 空子目录")
    ok(eng.subdir_for(p1, {**base, "dir_mapping": "mirror"}) == "文学/小说", "mirror → 移植书库目录结构 文学/小说")
    ok(eng.subdir_for(p2, {**base, "dir_mapping": "mirror"}) == "社科", "mirror → 社科")
    ok(eng.subdir_for(p3, {**base, "dir_mapping": "mirror"}) == "", "mirror → 书库根下的书平铺")
    nested = {"vault": str(sandbox), "library_dirs": [str(lib), str(lib / "文学")]}
    ok(eng.subdir_for(p1, {**nested, "dir_mapping": "mirror"}) == "小说", "mirror 多书库根取最长匹配")
    k = {**base, "dir_mapping": "koodo_shelf"}
    ok(eng.subdir_for(p1, k, ["我的书架", "其他"]) == "我的书架", "koodo_shelf → 取第一个书架")
    ok(eng.subdir_for(p1, k, []) == "", "koodo_shelf 没书架 → 平铺")
    ok(eng.subdir_for(p1, k, None) == "", "koodo_shelf 无 Koodo 信息 → 平铺")

    # note_target 接受带斜杠的 subdir，并对每段做非法字符清理
    tcfg = {**base, "out_dir": str(sandbox / "out"), "filename_template": "{title}"}
    book = bc.Book(path=p1, fmt="EPUB", title="测试书", authors=["作者甲"])
    nt = bc.note_target(tcfg, book, [], "文学/小说:集")
    ok(nt == sandbox / "out" / "文学" / "小说 集" / "测试书.md", "note_target 逐段清理子目录并拼出路径")


def _seed_audit_sandbox(sandbox: Path) -> tuple[Path, dict]:
    lib = sandbox / "lib"
    lib.mkdir(parents=True, exist_ok=True)
    for name in ("good.epub", "bad.epub", "noisbn.epub", "disabled.epub", "manual.epub"):
        (lib / name).write_bytes(b"")
    cfg = make_cfg(sandbox, lib)
    (cfg["out_dir"] and Path(cfg["out_dir"])).mkdir(parents=True, exist_ok=True)
    bi.save_map_raw(cfg["isbn_map"], {
        "generated": "test",
        "items": {
            "disabled.epub": {"isbn": "9787117071949", "fetched_isbn": "9787117071949",
                              "conf": "高", "use": False},
            "manual.epub": {"isbn": "9787506365437", "fetched_isbn": "9787117071949",
                            "conf": "高", "use": True, "manual": True},
        },
    })
    return lib, cfg


def test_trust_audit(sandbox: Path):
    print("== 体检：正常 vs 信任元数据")
    lib, cfg = _seed_audit_sandbox(sandbox)
    books = {
        "good.epub": bc.Book(path=lib / "good.epub", fmt="EPUB", title="好书", authors=["甲"], isbn="9787117071949"),
        "bad.epub": bc.Book(path=lib / "bad.epub", fmt="EPUB", title="坏号书", authors=["乙"], isbn="9787117071948"),
        "noisbn.epub": bc.Book(path=lib / "noisbn.epub", fmt="EPUB", title="无号书", authors=["丙"], isbn=""),
        "disabled.epub": bc.Book(path=lib / "disabled.epub", fmt="EPUB", title="停用书", authors=["丁"], isbn="9787117071949"),
        "manual.epub": bc.Book(path=lib / "manual.epub", fmt="EPUB", title="手改书", authors=["戊"], isbn="9787532190034"),
    }
    orig_parse = eng.parse_book
    eng.parse_book = lambda path, cfg, want_cover=True: books[Path(path).name]
    try:
        res = bi.run_audit({**cfg, "audit": {}})
        items = bi.load_map_raw(cfg["isbn_map"])["items"]
        ok(res["summary"]["written"] == 1 and res["summary"]["suspect"] == 1, "正常体检：good 写入、bad 可疑")
        ok(items["good.epub"]["conf"] == "元数据" and items["good.epub"]["isbn"] == "9787117071949", "正常体检：good 入 map")
        ok(not items["bad.epub"]["isbn"] and items["bad.epub"]["conf"] == "待补", "正常体检：bad 只留占位")
        ok(items["noisbn.epub"]["conf"] == "待补", "正常体检：无号书写占位")
        ok(items["disabled.epub"]["use"] is False and items["disabled.epub"]["isbn"] == "9787117071949"
           and res["summary"]["disabled"] == 1, "正常体检：停用条目不动")
        ok(items["manual.epub"]["isbn"] == "9787506365437" and items["manual.epub"]["manual"] is True,
           "正常体检：手改条目永远优先")

        # 重新播种，跑信任元数据模式
        shutil.rmtree(lib)
        lib, cfg = _seed_audit_sandbox(sandbox)
        res2 = bi.run_audit({**cfg, "audit": {"trust_meta": True}})
        items2 = bi.load_map_raw(cfg["isbn_map"])["items"]
        ok(res2["summary"]["trust_meta"] is True, "信任体检：summary 标注 trust_meta")
        ok(res2["summary"]["written"] == 2 and res2["summary"]["suspect"] == 0, "信任体检：good + bad 都写入、无疑似可疑")
        ok(items2["bad.epub"]["isbn"] == "9787117071948" and items2["bad.epub"]["conf"] == "元数据"
           and items2["bad.epub"]["use"] is True, "信任体检：校验位不对的号也直接入 map 且 use=true")
        ok("未校验" in items2["bad.epub"]["note"], "信任体检：note 标注未校验")
        ok(items2["noisbn.epub"]["conf"] == "待补" and not items2["noisbn.epub"]["isbn"], "信任体检：无号仍留占位")
        ok(items2["manual.epub"]["isbn"] == "9787506365437" and res2["summary"]["map_fix"] == 1,
           "信任体检：手改条目仍不被覆盖")
        ok(items2["disabled.epub"]["use"] is False and items2["disabled.epub"]["isbn"] == "9787117071949",
           "信任体检：停用条目不动")
    finally:
        eng.parse_book = orig_parse


def test_generate_dir_mapping(sandbox: Path):
    print("== 生成：目录映射（真实 epub 走 Calibre）")
    src_dir = Path("F:/MINE/Obsidian/try-book-metadata/测试书库")
    srcs = sorted(src_dir.glob("*.epub"))
    if not srcs:
        print("  SKIP 找不到测试用 epub（F:/MINE/Obsidian/try-book-metadata/测试书库）")
        return
    lib = sandbox / "lib"
    (lib / "文学" / "小说").mkdir(parents=True, exist_ok=True)
    (lib / "社科").mkdir(parents=True, exist_ok=True)
    a = lib / "文学" / "小说" / srcs[0].name
    b = lib / "社科" / srcs[1].name
    shutil.copyfile(srcs[0], a)
    shutil.copyfile(srcs[1], b)

    cfg = make_cfg(sandbox, lib, dir_mapping="mirror", strategy="overwrite")
    res = eng.run_generate(cfg)
    ok(res["ok"] and res["summary"]["new"] == 2, "mirror：新建 2 篇")
    out = Path(cfg["out_dir"])
    mds = sorted(p.relative_to(out).as_posix() for p in out.rglob("*.md"))
    ok(any(m.startswith("文学/小说/") for m in mds), "mirror：文学/小说 下的卡片进了对应子目录")
    ok(any(m.startswith("社科/") for m in mds), "mirror：社科 下的卡片进了对应子目录")
    print("   产物：", mds)

    # koodo_shelf：用假的 KoodoContext 提供书架（只测 wiring：lookup → subdir → 目标路径）
    out2 = sandbox / "out-shelf"
    cfg2 = make_cfg(sandbox, lib, dir_mapping="koodo_shelf", strategy="overwrite", out_dir=str(out2))
    orig_ctx = eng.KoodoContext

    class FakeKoodo:
        available = True
        book_count = 2

        def __init__(self, _dir):
            pass

        def lookup(self, book, path, cfg_, pats):
            shelf = "我的书架" if Path(path).name == a.name else "待读"
            return {"key": "k-" + Path(path).stem[:4], "shelves": [shelf], "status": "在读",
                    "progress": 0.5, "progress_text": "50.0%", "url": "koodo-reader://open-book?bookKey=x"}

    eng.KoodoContext = FakeKoodo
    try:
        res2 = eng.run_generate({**cfg2, "koodo_dir": "fake"})
    finally:
        eng.KoodoContext = orig_ctx
    ok(res2["ok"] and res2["summary"]["new"] == 2, "koodo_shelf：新建 2 篇")
    mds2 = sorted(p.relative_to(out2).as_posix() for p in out2.rglob("*.md"))
    ok(any(m.startswith("我的书架/") for m in mds2) and any(m.startswith("待读/") for m in mds2),
       "koodo_shelf：按 Koodo 书架建文件夹")
    print("   产物：", mds2)


def test_scope_filters(sandbox: Path):
    print("== 范围：filter_scope / 体检按范围 / 生成按范围")
    import os
    import time
    lib = sandbox / "lib"
    (lib / "甲").mkdir(parents=True, exist_ok=True)
    (lib / "乙").mkdir(parents=True, exist_ok=True)
    a = lib / "甲" / "范围测试一.epub"
    b = lib / "乙" / "范围测试二.epub"
    a.write_bytes(b"")
    b.write_bytes(b"")
    cfg0 = make_cfg(sandbox, lib)
    ok(eng.filter_scope([a, b], "all", "", cfg0) == [a, b], "filter_scope all → 全部")
    ok(eng.filter_scope([a, b], "folder", str(lib / "乙"), cfg0) == [b], "filter_scope folder → 指定文件夹")
    ok(eng.filter_scope([a, b], "files", "范围测试一", cfg0) == [a], "filter_scope files → 文件名关键字")
    lst = sandbox / "want.txt"
    lst.write_text(b.name + "\n", encoding="utf-8")
    ok(eng.filter_scope([a, b], "list", str(lst), cfg0) == [b], "filter_scope list → 按清单")
    old = time.time() - 10 * 86400
    os.utime(a, (old, old))
    ok(eng.filter_scope([a, b], "recent", "7", cfg0) == [b], "filter_scope recent → 最近 N 天")

    # 体检按范围：只扫范围里的书、只写范围里的条目
    for n in ("good.epub", "bad.epub", "noisbn.epub"):
        (lib / n).write_bytes(b"")
    books = {
        "good.epub": bc.Book(path=lib / "good.epub", fmt="EPUB", title="好书", authors=["甲"], isbn="9787117071949"),
        "bad.epub": bc.Book(path=lib / "bad.epub", fmt="EPUB", title="坏号书", authors=["乙"], isbn="9787117071948"),
        "noisbn.epub": bc.Book(path=lib / "noisbn.epub", fmt="EPUB", title="无号书", authors=["丙"], isbn=""),
    }
    orig_parse = eng.parse_book
    eng.parse_book = lambda path, cfg, want_cover=True: books[Path(path).name]
    try:
        cfg = make_cfg(sandbox, lib)
        res = bi.run_audit({**cfg, "scope": "files", "scope_value": "good"})
        items = bi.load_map_raw(cfg["isbn_map"])["items"]
        ok(res["summary"]["files"] == 1 and list(items.keys()) == ["good.epub"],
           "体检按范围：只扫范围里的书、只写范围里的条目")
    finally:
        eng.parse_book = orig_parse

    # 生成按范围：只处理范围内的书，且不做孤立卡片检查
    src_dir = Path("F:/MINE/Obsidian/try-book-metadata/测试书库")
    srcs = sorted(src_dir.glob("*.epub"))
    if not srcs:
        print("  SKIP 找不到测试用 epub")
        return
    glib = sandbox / "glib"
    glib.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(srcs[0], glib / srcs[0].name)
    shutil.copyfile(srcs[1], glib / srcs[1].name)
    out = sandbox / "out-scope"
    cfg = make_cfg(sandbox, glib, dir_mapping="flat", strategy="overwrite", out_dir=str(out),
                   scope="files", scope_value="中医")
    res = eng.run_generate(cfg)
    mds = sorted(p.relative_to(out).as_posix() for p in out.rglob("*.md"))
    ok(res["summary"]["total"] == 1 and len(mds) == 1 and "中医" in mds[0],
       "生成按范围：只处理范围内的书（中医）")
    ok(res["summary"]["orphans"] == 0, "生成按范围：不做孤立卡片检查")


def main():
    sandbox = Path(tempfile.mkdtemp(prefix="bm-m4-"))
    try:
        test_subdir_for(sandbox / "t1")
        test_trust_audit(sandbox / "t2")
        test_generate_dir_mapping(sandbox / "t3")
        test_scope_filters(sandbox / "t4")
        print("\nAll %d checks passed." % passed)
    finally:
        shutil.rmtree(sandbox, ignore_errors=True)


if __name__ == "__main__":
    main()
