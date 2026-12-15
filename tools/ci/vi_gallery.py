"""为 GitHub Pages 上的 VI 浏览器生成数据。

快照按 VI 文件的 git blob SHA 做内容寻址：同一份 VI 内容只渲染一次，跨提交复用。

  prepare  选出要展示的提交（main 的 first-parent 历史 + 打开的 PR head），
           为缓存中没有的 blob 建立 git worktree 和渲染清单 jobs/<sha>.tsv。
  ingest   把 LabVIEW 生成的单文件 HTML（raw/<blob>.html）拆成 PNG + vi.json，存入缓存。
  publish  生成站点：查看器 + snapshots/commits.json + snapshots/<sha>/manifest.json + snapshots/by-blob/。

用法见 .github/workflows/labview-ci.yml 的 pages job。
"""
from __future__ import annotations

import argparse
import base64
import html
import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

VI_SUFFIXES = (".vi",)
CONTAINER_WT = "/wt"


def git(*args: str, cwd: Path | None = None, check: bool = True) -> str:
    res = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8")
    if check and res.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{res.stderr.strip()}")
    return res.stdout


def list_vis(repo: Path, sha: str) -> dict[str, str]:
    """返回 {VI 相对路径: blob SHA}。"""
    out = git("ls-tree", "-r", "-z", sha, cwd=repo)
    vis: dict[str, str] = {}
    for rec in out.split("\0"):
        if not rec:
            continue
        meta, path = rec.split("\t", 1)
        _mode, kind, blob = meta.split()
        if kind == "blob" and path.lower().endswith(VI_SUFFIXES):
            vis[path] = blob
    return vis


def commit_info(repo: Path, sha: str) -> dict:
    fmt = "%H%x00%h%x00%s%x00%an%x00%cI%x00%P"
    full, short, subject, author, date, parents = git("show", "-s", f"--format={fmt}", sha, cwd=repo).rstrip("\n").split("\0")
    return {
        "sha": full,
        "short": short,
        "message": subject[:200],
        "author": author,
        "date": date,
        "parent": parents.split()[0] if parents else None,
    }


def blob_dir(store: Path, blob: str) -> Path:
    return store / "by-blob" / blob[:2] / blob


def is_rendered(store: Path, blob: str) -> bool:
    return (blob_dir(store, blob) / "vi.json").is_file()


# ---------------------------------------------------------------- prepare

def cmd_prepare(a: argparse.Namespace) -> int:
    repo = Path(a.repo).resolve()
    work = Path(a.work).resolve()
    store = Path(a.store).resolve()
    if work.exists():
        shutil.rmtree(work)
    (work / "jobs").mkdir(parents=True)
    (work / "raw").mkdir()
    (work / "wt").mkdir()

    head = git("rev-parse", "HEAD", cwd=repo).strip()
    main_shas = git("rev-list", "--first-parent", f"--max-count={a.max_commits}", head, cwd=repo).split()

    commits: list[dict] = []
    for sha in main_shas:
        info = commit_info(repo, sha)
        info.update(ref="main", base=info["parent"])
        commits.append(info)

    prs = json.loads(Path(a.prs).read_text(encoding="utf-8")) if a.prs else []
    for pr in sorted(prs, key=lambda p: p["number"], reverse=True):
        num = pr["number"]
        res = subprocess.run(["git", "fetch", "-q", "origin", f"+refs/pull/{num}/head:refs/remotes/pr/{num}"], cwd=repo)
        if res.returncode != 0:
            print(f"::warning::无法获取 PR #{num}", file=sys.stderr)
            continue
        sha = git("rev-parse", f"refs/remotes/pr/{num}", cwd=repo).strip()
        if any(c["sha"] == sha for c in commits):
            continue
        info = commit_info(repo, sha)
        base = git("merge-base", sha, head, cwd=repo, check=False).strip() or info["parent"]
        info.update(ref="pr", base=base, pr={
            "number": num,
            "title": pr.get("title", ""),
            "url": pr.get("url", ""),
            "branch": pr.get("headRefName", ""),
        })
        commits.append(info)

    scheduled: set[str] = set()
    jobs = 0
    for c in commits:
        c["vis"] = list_vis(repo, c["sha"])
        c["base_vis"] = list_vis(repo, c["base"]) if c["base"] else {}
        todo = [(p, b) for p, b in sorted(c["vis"].items()) if b not in scheduled and not is_rendered(store, b)]
        if not todo:
            continue
        wt = work / "wt" / c["sha"]
        git("worktree", "add", "-f", "--detach", str(wt), c["sha"], cwd=repo)
        lines = [f"{b}\t{CONTAINER_WT}/{c['sha']}/{p}" for p, b in todo]
        (work / "jobs" / f"{c['sha']}.tsv").write_text("\n".join(lines) + "\n", encoding="utf-8")
        scheduled.update(b for _, b in todo)
        jobs += 1

    (work / "plan.json").write_text(json.dumps({"head": head, "commits": commits}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(commits)} 个提交，{len(scheduled)} 个新 VI 待渲染，分 {jobs} 批")
    return 0


# ---------------------------------------------------------------- ingest

IMG_RE = re.compile(r'<IMG\s+src="data:image/([a-z]+);base64,\s*([^"]*)"(?:\s+ALT="([^"]*)")?', re.I)
H3_RE = re.compile(r"<H3>(.*?)</H3>", re.I | re.S)
TAG_RE = re.compile(r"<[^>]+>")
WT_PREFIX_RE = re.compile(r"^(?:/wt/[0-9a-f]{40}|/workspace)/")


def text(fragment: str) -> str:
    return " ".join(html.unescape(TAG_RE.sub(" ", fragment)).split())


def png_size(data: bytes) -> tuple[int, int]:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    return (0, 0)


def images(fragment: str) -> list[tuple[str, bytes, str]]:
    out = []
    for m in IMG_RE.finditer(fragment):
        data = base64.b64decode(re.sub(r"\s+", "", m.group(2)))
        out.append((m.group(1).lower(), data, html.unescape(m.group(3) or "")))
    return out


def data_uri(kind: str, data: bytes) -> str:
    return f"data:image/{kind};base64,{base64.b64encode(data).decode()}"


def parse_terminals(fragment: str) -> list[dict]:
    """Controls and Indicators：<Table> 为一项，<UL> 表示上一项的子元素（簇、数组）。"""
    roots: list[dict] = []
    stack: list[list[dict]] = [roots]
    last: dict | None = None
    for m in re.finditer(r"<UL>|</UL>|<Table>(.*?)</Table>", fragment, re.I | re.S):
        tok = m.group(0)
        if tok.upper() == "<UL>":
            if last is not None:
                stack.append(last["children"])
        elif tok.upper() == "</UL>":
            if len(stack) > 1:
                stack.pop()
        else:
            body = m.group(1)
            imgs = images(body)
            name = re.search(r"<B>(.*?)</B>", body, re.I | re.S)
            code = imgs[0][2] if imgs else ""
            last = {
                "name": text(name.group(1)) if name else "",
                "kind": "indicator" if code.startswith("i") else "control",
                "type": code[1:] if code[:1] in ("c", "i") else code,
                "icon": data_uri(imgs[0][0], imgs[0][1]) if imgs else None,
                "children": [],
            }
            stack[-1].append(last)
    return roots


def parse_subvis(fragment: str) -> list[dict]:
    out = []
    for row in re.findall(r"<TR[^>]*>(.*?)</TR>", fragment, re.I | re.S):
        imgs = images(row)
        name = re.search(r"<B>(.*?)</B>", row, re.I | re.S)
        after = row[name.end():] if name else row
        path = re.search(r"<P>(.*?)</P>", after, re.I | re.S)
        rel = WT_PREFIX_RE.sub("", text(path.group(1))) if path else ""
        out.append({
            "name": text(name.group(1)) if name else "",
            "path": rel,
            "icon": data_uri(imgs[0][0], imgs[0][1]) if imgs else None,
        })
    return out


IMAGE_SECTIONS = {
    "Connector Pane": "cp",
    "Front Panel": "fp",
    "Block Diagram": "bd",
    "Position in Hierarchy": "hier",
}


def parse_snapshot(doc: str, dest: Path) -> dict:
    dest.mkdir(parents=True, exist_ok=True)
    parts = H3_RE.split(doc)
    head = parts[0]
    title = re.search(r"<H2>(.*?)</H2>", head, re.I | re.S)
    desc_area = head[title.end():] if title else head
    desc_area = re.split(r"<HR>", desc_area, flags=re.I)[0]
    info: dict = {
        "name": text(title.group(1)) if title else "",
        "description": "\n".join(t for t in (text(p) for p in re.findall(r"<P>(.*?)</P>", desc_area, re.I | re.S)) if t),
        "images": {},
        "terminals": [],
        "subvis": [],
        "revision": [],
    }
    for i in range(1, len(parts), 2):
        name, body = text(parts[i]), parts[i + 1]
        key = IMAGE_SECTIONS.get(name)
        if key:
            files = []
            for n, (kind, data, _alt) in enumerate(images(body)):
                fname = f"{key}{'' if n == 0 else f'-{n + 1}'}.{'png' if kind == 'png' else kind}"
                (dest / fname).write_bytes(data)
                w, h = png_size(data)
                files.append({"src": fname, "w": w, "h": h})
            if files:
                info["images"][key] = files
        elif name == "Controls and Indicators":
            info["terminals"] = parse_terminals(body)
        elif name.startswith("List of SubVIs"):
            info["subvis"] = parse_subvis(body)
        elif name == "VI Revision History":
            info["revision"] = [t for t in (text(p) for p in re.findall(r"<P>(.*?)</P>", body, re.I | re.S)) if t]
    # 原始快照中的 worktree 路径对读者没有意义，换成仓库相对路径
    doc = re.sub(r"/wt/[0-9a-f]{40}/", "", doc)
    (dest / "snapshot.html").write_text(doc, encoding="utf-8")
    (dest / "vi.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    return info


def cmd_ingest(a: argparse.Namespace) -> int:
    work, store = Path(a.work).resolve(), Path(a.store).resolve()
    count = 0
    for raw in sorted((work / "raw").glob("*.html")):
        blob = raw.stem
        if not re.fullmatch(r"[0-9a-f]{40}", blob):
            continue
        dest = blob_dir(store, blob)
        tmp = dest.with_name(blob + ".tmp")
        shutil.rmtree(tmp, ignore_errors=True)
        try:
            parse_snapshot(raw.read_text(encoding="utf-8", errors="replace"), tmp)
        except Exception as exc:  # 单个 VI 解析失败不影响其他 VI
            print(f"::warning::解析 {blob} 失败：{exc}", file=sys.stderr)
            shutil.rmtree(tmp, ignore_errors=True)
            continue
        shutil.rmtree(dest, ignore_errors=True)
        tmp.rename(dest)
        count += 1
    print(f"入库 {count} 个 VI 快照")
    return 0


# ---------------------------------------------------------------- publish

def cmd_publish(a: argparse.Namespace) -> int:
    work, store, out = Path(a.work).resolve(), Path(a.store).resolve(), Path(a.out).resolve()
    plan = json.loads((work / "plan.json").read_text(encoding="utf-8"))
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(Path(a.viewer), out)
    index = out / "index.html"
    ver = plan["head"][:12]
    index.write_text(
        index.read_text(encoding="utf-8").replace('href="app.css"', f'href="app.css?v={ver}"').replace('src="app.js"', f'src="app.js?v={ver}"'),
        encoding="utf-8",
    )
    snap = out / "snapshots"
    snap.mkdir()

    used: set[str] = set()
    commits_out = []
    missing_head: list[str] = []
    for c in plan["commits"]:
        vis, base_vis = c["vis"], c["base_vis"]
        entries = []
        for rel in sorted(set(vis) | set(base_vis), key=str.lower):
            blob, prev = vis.get(rel), base_vis.get(rel)
            if blob is None:
                status = "removed"
            elif prev is None:
                status = "added"
            elif prev != blob:
                status = "modified"
            else:
                status = "unchanged"
            entry = {
                "vi_name": Path(rel).stem,
                "group": str(Path(rel).parent.as_posix()),
                "vi_rel": rel,
                "blob": blob,
                "commit_sha": c["sha"],
                "status": status,
            }
            if blob:
                ok = is_rendered(store, blob)
                entry["ok"] = ok
                if ok:
                    used.add(blob)
                    entry["html"] = f"by-blob/{blob[:2]}/{blob}/snapshot.html"
                    entry["data"] = f"by-blob/{blob[:2]}/{blob}/vi.json"
                elif c["sha"] == plan["head"]:
                    missing_head.append(rel)
            if prev and prev != blob:
                entry["prev_blob"] = prev
                if is_rendered(store, prev):
                    used.add(prev)
                    entry["prev_data"] = f"by-blob/{prev[:2]}/{prev}/vi.json"
            entries.append(entry)
        (snap / c["sha"]).mkdir()
        (snap / c["sha"] / "manifest.json").write_text(json.dumps(entries, ensure_ascii=False, indent=1), encoding="utf-8")
        item = {k: c[k] for k in ("sha", "short", "message", "author", "date", "ref")}
        item["base"] = c["base"]
        item["vi_count"] = len(vis)
        item["changed_count"] = sum(1 for e in entries if e["status"] != "unchanged")
        if c.get("pr"):
            item["pr"] = c["pr"]
        commits_out.append(item)

    for blob in used:
        shutil.copytree(blob_dir(store, blob), snap / "by-blob" / blob[:2] / blob)
    meta = {"repo": a.repo_url, "head": plan["head"], "commits": commits_out}
    (snap / "commits.json").write_text(json.dumps(commits_out, ensure_ascii=False, indent=1), encoding="utf-8")
    (snap / "site.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"站点：{len(commits_out)} 个提交，{len(used)} 个 VI 快照 -> {out}")
    if missing_head:
        print("::error::最新提交中以下 VI 没有快照：" + ", ".join(missing_head), file=sys.stderr)
        return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("prepare")
    p.add_argument("--repo", default=".")
    p.add_argument("--work", required=True)
    p.add_argument("--store", required=True)
    p.add_argument("--prs", help="gh pr list --json number,title,headRefName,url 的输出")
    p.add_argument("--max-commits", type=int, default=30)
    p.set_defaults(fn=cmd_prepare)
    p = sub.add_parser("ingest")
    p.add_argument("--work", required=True)
    p.add_argument("--store", required=True)
    p.set_defaults(fn=cmd_ingest)
    p = sub.add_parser("publish")
    p.add_argument("--work", required=True)
    p.add_argument("--store", required=True)
    p.add_argument("--viewer", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--repo-url", default="")
    p.set_defaults(fn=cmd_publish)
    a = ap.parse_args()
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
