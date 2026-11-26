"""Studio 全量取值探针矩阵。

不需要登录态：用假 notebook_id 探测，靠 CLI 自己的三层信号判定：
  "Could not retrieve notebook sources." -> 选项与取值都被接受
  "No such option: X"                    -> 选项名不合法
  "Invalid <dim>: 'v'. Must be one of:"  -> 取值不合法（CLI 会回列真实枚举）
"""
import json
import subprocess
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_ROOT))
sys.path.insert(0, str(_ROOT / "local-backend"))

from app.core.nlm_studio import CONTENT_TYPE_SPECS  # noqa: E402

FAKE = "fake_probe_notebook_id"
OUT = str(_ROOT / "logs" / "studio_cli_probe.json")


def probe(argv):
    try:
        p = subprocess.run(["nlm", *argv], capture_output=True, text=True, timeout=20)
        out = (p.stdout or "") + (p.stderr or "")
    except subprocess.TimeoutExpired:
        return "TIMEOUT", ""
    if "Could not retrieve notebook sources" in out:
        return "OK", ""
    if "No such option" in out:
        for line in out.splitlines():
            if "No such option" in line:
                return "NO_OPTION", line.strip()[:100]
        return "NO_OPTION", ""
    if "Invalid " in out:
        for line in out.splitlines():
            if "Invalid " in line:
                return "BAD_VALUE", line.strip()[:120]
    low = out.lower()
    if "not logged in" in low or "login" in low:
        for line in out.splitlines():
            if "login" in line.lower():
                return "LOGIN", line.strip()[:100]
    return "OTHER", out.strip().replace("\n", " ")[:120]


def main():
    rows = []
    for ctype, spec in CONTENT_TYPE_SPECS.items():
        create = list(spec["create"])
        for dim, flag in (
            ("formats", "--format"),
            ("lengths", "--length"),
            ("styles", "--style"),
            ("orientations", "--orientation"),
            ("difficulties", "--difficulty"),
        ):
            for val in sorted(spec.get(dim, set()) or set()):
                st, msg = probe(create + [FAKE, flag, val, "--confirm", "--json"])
                rows.append({"type": ctype, "item": f"{flag}={val}", "status": st, "msg": msg})
        fm = spec.get("focus")
        if fm == "flag":
            st, msg = probe(create + [FAKE, "--focus", "probe focus", "--confirm", "--json"])
            rows.append({"type": ctype, "item": "--focus", "status": st, "msg": msg})
        elif fm == "title":
            st, msg = probe(create + [FAKE, "--title", "probe title", "--confirm", "--json"])
            rows.append({"type": ctype, "item": "--title", "status": st, "msg": msg})
        elif fm == "prompt":
            st, msg = probe(
                create + [FAKE, "--format", "Create Your Own", "--prompt", "probe", "--confirm", "--json"]
            )
            rows.append(
                {"type": ctype, "item": "--format 'Create Your Own'+--prompt", "status": st, "msg": msg}
            )
        # language：声明支持与不支持都要探，验证「声明不支持」与 CLI 实际一致
        label = "--language zh-CN" if spec.get("language") else "--language zh-CN (spec 说不支持)"
        st, msg = probe(create + [FAKE, "--language", "zh-CN", "--confirm", "--json"])
        rows.append({"type": ctype, "item": label, "status": st, "msg": msg})

        # 能力缺口探针：CLI 有但 spec 未声明的选项
        for gap_flag, gap_val in (
            ("--style", "sketch_note"),
            ("--detail", "detailed"),
            ("--style-prompt", "probe prompt"),
            ("--template", "probe template"),
        ):
            st, msg = probe(create + [FAKE, gap_flag, gap_val, "--confirm", "--json"])
            if st in ("OK", "BAD_VALUE"):
                rows.append(
                    {"type": ctype, "item": f"[缺口] {gap_flag}={gap_val}", "status": st, "msg": msg}
                )

    # download 子命令是否存在（不需要登录）
    for ctype, spec in CONTENT_TYPE_SPECS.items():
        dl = list(spec["download"])
        try:
            p = subprocess.run(["nlm", *dl, "--help"], capture_output=True, text=True, timeout=20)
            out = (p.stdout or "") + (p.stderr or "")
            st = "OK" if "Usage:" in out and "No such command" not in out else "NO_CMD"
        except subprocess.TimeoutExpired:
            st, out = "TIMEOUT", ""
        rows.append({"type": ctype, "item": f"[download] nlm {' '.join(dl)}", "status": st, "msg": ""})

    json.dump(rows, open(OUT, "w"), ensure_ascii=False, indent=2)
    bad = [r for r in rows if r["status"] != "OK"]
    print(f"总探针 {len(rows)} 条，非 OK {len(bad)} 条")
    print(f"{'类型':<12}{'探测项':<44}{'结果':<12}说明")
    print("-" * 118)
    for r in rows:
        mark = "OK  " if r["status"] == "OK" else "!!!!"
        print(f"{r['type']:<12}{r['item']:<44}{mark} {r['status']:<10}{r['msg']}")


if __name__ == "__main__":
    main()
