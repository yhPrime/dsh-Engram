#!/usr/bin/env python3
# 2026-11-28 空间整理：归档小证据 -> 清空 _tmp -> 删根目录杂物与旧备份
import json, os, shutil, stat, time

WS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
TMP = os.path.join(WS, "_tmp")
ARCH = os.path.dirname(os.path.abspath(__file__))
REPRO = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT

def is_reparse(p):
    try:
        st = os.stat(p, follow_symlinks=False)
    except OSError:
        return False
    return bool(getattr(st, "st_file_attributes", 0) & REPRO)

def is_linkish(p):
    return os.path.islink(p) or is_reparse(p)

def contained(p, root):
    p = os.path.abspath(p); root = os.path.abspath(root)
    return p == root or p.startswith(root + os.sep)

def rm(p):
    """删除且绝不跟进 reparse point；返回删除的条目数。"""
    if not os.path.lexists(p):
        return 0
    if is_linkish(p):
        try:
            os.unlink(p)
        except OSError:
            os.rmdir(p)
        return 1
    if os.path.isdir(p):
        n = 0
        for e in os.scandir(p):
            n += rm(e.path)
        os.rmdir(p)
        return n + 1
    try:
        os.chmod(p, stat.S_IWRITE | stat.S_IREAD)
    except OSError:
        pass
    os.unlink(p)
    return 1

def size_of(p):
    if not os.path.lexists(p):
        return 0
    if is_linkish(p) or os.path.isfile(p):
        try:
            return os.lstat(p).st_size
        except OSError:
            return 0
    total = 0
    for dp, dns, fns in os.walk(p, followlinks=False):
        for f in fns:
            try:
                total += os.lstat(os.path.join(dp, f)).st_size
            except OSError:
                pass
    return total

def file_count(p):
    if not os.path.isdir(p) or is_linkish(p):
        return 1 if os.path.lexists(p) else 0
    n = 0
    for dp, dns, fns in os.walk(p, followlinks=False):
        n += len(fns)
    return n

report = {"ws": WS, "archived": [], "reparse": [], "inventory": [], "deleted": {"top_entries": 0, "files": 0, "bytes": 0}, "root": [], "failures": []}

# 1) 归档仍有复用价值的小件
MOVE = [
    ("fixtures", "fixtures"),
    ("tidy-exp-20261128.mjs", "scripts/tidy-exp-20261128.mjs"),
    ("tidy2-exp-content-20261128.mjs", "scripts/tidy2-exp-content-20261128.mjs"),
    ("audit-exp-content-20261128.mjs", "scripts/audit-exp-content-20261128.mjs"),
    ("audit2-exp-content-20261128.mjs", "scripts/audit2-exp-content-20261128.mjs"),
    ("audit2b-exp-content-20261128.mjs", "scripts/audit2b-exp-content-20261128.mjs"),
    ("audit3-exp-content-20261128.mjs", "scripts/audit3-exp-content-20261128.mjs"),
    ("family-clean-plan.mjs", "scripts/family-clean-plan.mjs"),
    ("family-clean-apply.mjs", "scripts/family-clean-apply.mjs"),
    ("exp-content-audit-20261128.json", "audit/exp-content-audit-20261128.json"),
    ("audit2-exp-content-20261128.json", "audit/audit2-exp-content-20261128.json"),
    ("clean-decisions.json", "audit/clean-decisions.json"),
]
for src_name, dst_rel in MOVE:
    src = os.path.join(TMP, src_name)
    if not os.path.lexists(src):
        continue
    dst = os.path.join(ARCH, dst_rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        shutil.move(src, dst)
        report["archived"].append({"from": "_tmp/" + src_name, "to": "归档/过程/2026-11-28-空间整理/" + dst_rel, "bytes": size_of(dst)})
    except Exception as e:
        report["failures"].append({"move": src_name, "error": str(e)})

# 2) 记录归档后 _tmp 的完整顶层清单
for name in sorted(os.listdir(TMP)):
    p = os.path.join(TMP, name)
    try:
        st = os.lstat(p)
        item = {"name": name, "kind": "link" if is_linkish(p) else ("dir" if os.path.isdir(p) else "file"),
                "bytes": size_of(p), "files": file_count(p),
                "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime))}
    except OSError as e:
        item = {"name": name, "error": str(e)}
    report["inventory"].append(item)
    if item.get("kind") == "link":
        report["reparse"].append("_tmp/" + name)

with open(os.path.join(ARCH, "inventory.json"), "w", encoding="utf-8") as f:
    json.dump(report, f, ensure_ascii=False, indent=1)

# 3) 逐项清空 _tmp 的子项（保留 _tmp 目录本身）
for name in sorted(os.listdir(TMP)):
    p = os.path.join(TMP, name)
    if not contained(p, TMP):
        report["failures"].append({"skip_outside": p}); continue
    b = size_of(p); n = file_count(p)
    try:
        rm(p)
        report["deleted"]["top_entries"] += 1
        report["deleted"]["files"] += n
        report["deleted"]["bytes"] += b
    except Exception as e:
        report["failures"].append({"delete": name, "error": str(e)})

# 4) 根目录杂物与旧备份
ROOT_DEL = ["_tmp_test.log", "dsh-engram-0.44.1.tgz", "（exp-ui 内置示例数据）", os.path.join("备份", "2026-11-21")]
for rel in ROOT_DEL:
    p = os.path.join(WS, rel)
    if not os.path.lexists(p):
        report["root"].append({"path": rel, "status": "absent"}); continue
    b = size_of(p); n = file_count(p)
    try:
        rm(p)
        report["root"].append({"path": rel, "status": "deleted", "bytes": b, "files": n})
    except Exception as e:
        report["root"].append({"path": rel, "status": "failed", "error": str(e)})

# 5) 收尾测量
report["after"] = {"tmp_files": file_count(TMP), "tmp_bytes": size_of(TMP)}
with open(os.path.join(ARCH, "result.json"), "w", encoding="utf-8") as f:
    json.dump(report, f, ensure_ascii=False, indent=1)
print(json.dumps({"archived": len(report["archived"]), "reparse": report["reparse"],
                  "top_entries": len(report["inventory"]), "deleted": report["deleted"],
                  "root": report["root"], "after": report["after"],
                  "failures": report["failures"]}, ensure_ascii=False, indent=1))
