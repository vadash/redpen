"""Fetch UD English-EWT splits via HF datasets-server rows API (resumable).

Appends per batch to ud-data/{split}.jsonl.part with offset sidecar, so a
429/crash resumes instead of restarting. On completion renames to .jsonl.
"""
import json
import time
import urllib.request
from pathlib import Path

BASE = "https://datasets-server.huggingface.co/rows?dataset=universal-dependencies/universal_dependencies&config=en_ewt"
OUT = Path(__file__).resolve().parent / "ud-data"
OUT.mkdir(exist_ok=True)


def get_json(url):
    for attempt in range(8):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            wait = min(60, 5 * 2 ** attempt)
            print(f" retry in {wait}s ({e})", flush=True)
            time.sleep(wait)
    raise RuntimeError(f"failed {url}")


def fetch_split(split, limit=None):
    part = OUT / f"{split}.jsonl.part"
    off_file = OUT / f"{split}.offset"
    offset = int(off_file.read_text()) if off_file.exists() else 0
    saved = sum(1 for _ in part.open(encoding="utf-8")) if part.exists() else 0
    print(f"{split}: resume offset={offset} saved={saved}", flush=True)
    with part.open("a", encoding="utf-8") as fh:
        while True:
            if limit and saved >= limit:
                break
            url = f"{BASE}&split={split}&offset={offset}&length=100"
            batch = get_json(url).get("rows") or []
            if not batch:
                break
            for item in batch:
                row = item["row"]
                if row.get("tokens") and (not limit or saved < limit):
                    fh.write(json.dumps({
                        "tokens": row["tokens"], "heads": row["head"],
                        "deprels": row["deprel"], "upos": row["upos"],
                    }, ensure_ascii=False) + "\n")
                    saved += 1
            fh.flush()
            offset += len(batch)
            off_file.write_text(str(offset))
            if saved % 1000 < 100:
                print(f" {split}: saved={saved} offset={offset}", flush=True)
            time.sleep(0.35)
    final = OUT / f"{split}.jsonl"
    part.replace(final)
    off_file.unlink(missing_ok=True)
    print(f"{split}: {saved} -> {final}", flush=True)


for split, limit in [("train", None), ("dev", 500), ("test", 500)]:
    fetch_split(split, limit)
