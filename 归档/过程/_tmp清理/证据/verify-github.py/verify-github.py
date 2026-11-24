# 回读校验：仓库可见性、默认分支、main/标签指向、文件数、topics。
# 用法：GH_TOKEN=... python verify-github.py <owner> <repo> <tag>
import json
import os
import sys
import urllib.error
import urllib.request

API = "https://api.github.com"
TOKEN = os.environ.get("GH_TOKEN", "")
ACCEPT = "application/vnd.github+json"


def get(path):
    req = urllib.request.Request(
        API + path,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": ACCEPT,
            "User-Agent": "workbench-publish",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=40) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")


def main():
    if TOKEN == "":
        raise SystemExit("GH_TOKEN 为空")
    owner, repo, tag = sys.argv[1:4]
    base = f"/repos/{owner}/{repo}"

    status, info = get(base)
    print(f"repo            {status} {info.get('html_url')} private={info.get('private')} default={info.get('default_branch')}")

    status, ref = get(f"{base}/git/ref/heads/main")
    print(f"main            {status} {(ref.get('object', {}).get('sha') if isinstance(ref, dict) else ref)}")

    status, ref = get(f"{base}/git/ref/tags/{tag}")
    print(f"tag {tag:<11} {status} {(ref.get('object', {}).get('sha') if isinstance(ref, dict) else ref)}")

    status, tree = get(f"{base}/git/trees/main?recursive=1")
    if status == 200:
        files = [row["path"] for row in tree["tree"] if row["type"] == "blob"]
        print(f"files           {len(files)}: {', '.join(sorted(files))}")
    else:
        print(f"files           {status} {tree}")

    status, topics = get(f"{base}/topics")
    print(f"topics          {status} {topics.get('names') if status == 200 else topics}")


main()
