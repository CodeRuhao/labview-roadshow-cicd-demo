"""LabVIEW 项目免费静态检查（无需 LabVIEW 许可，可在 GitHub hosted runner 上运行）。

目标路径：tools/static_check.py
检查内容：
1. .lvproj / .lvlib 是合法 XML，且引用的文件都存在；
2. 每个 .vi/.ctl 都是 LabVIEW 资源文件（RSRC 文件头 + LVIN/LVCC 类型）；
3. 没有未被项目或库引用的 VI（孤儿文件）。

注意：这不是编译、运行或语义 diff，那些需要已授权的 LabVIEW 执行环境。
"""
from __future__ import annotations

import os
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
VI_EXT = {".vi", ".ctl", ".vit", ".vim"}


def rel(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


def check_container(path: Path, errors: list[str], referenced: set[Path]) -> None:
    try:
        tree = ET.parse(path)
    except ET.ParseError as exc:
        errors.append(f"{rel(path)}: XML 解析失败 {exc}")
        return
    for item in tree.iter("Item"):
        url = item.get("URL")
        if not url:
            continue
        # LabVIEW 的 URL 相对于文件本身，所以 ../Main.vi 指与 .lvproj 同目录
        target = (path / url).resolve()
        referenced.add(target)
        if not target.exists():
            errors.append(f"{rel(path)}: 引用不存在 {url}")
        elif target.suffix.lower() == ".lvlib":
            check_container(target, errors, referenced)


def check_vi(path: Path, errors: list[str]) -> str:
    head = path.read_bytes()[:16]
    if head[:4] != b"RSRC":
        errors.append(f"{rel(path)}: 不是 LabVIEW 资源文件（缺少 RSRC 头）")
        return "INVALID"
    kind = head[8:12].decode("ascii", "replace")
    if kind not in {"LVIN", "LVCC", "LVAR", "TDCC"}:
        errors.append(f"{rel(path)}: 未知资源类型 {kind}")
    return kind


def main() -> int:
    errors: list[str] = []
    referenced: set[Path] = set()
    projects = sorted(ROOT.rglob("*.lvproj"))
    if not projects:
        errors.append("未找到 .lvproj")
    for proj in projects:
        check_container(proj, errors, referenced)

    rows = []
    for vi in sorted(p for p in ROOT.rglob("*") if p.suffix.lower() in VI_EXT):
        kind = check_vi(vi, errors)
        if vi.resolve() not in referenced:
            errors.append(f"{rel(vi)}: 未被任何 .lvproj/.lvlib 引用")
        rows.append(f"| `{rel(vi)}` | {kind} | {vi.stat().st_size} |")

    lines = ["## LabVIEW 静态检查（免费，无需 LabVIEW）", "", "| 文件 | 类型 | 字节 |", "|---|---|---|", *rows, ""]
    lines.append("**结果：通过**" if not errors else "**结果：失败**\n\n" + "\n".join(f"- {e}" for e in errors))
    text = "\n".join(lines)
    print(text)
    step = os.environ.get("GITHUB_STEP_SUMMARY")
    if step:
        with open(step, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
