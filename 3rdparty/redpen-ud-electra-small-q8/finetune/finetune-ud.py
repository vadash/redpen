"""Fine-tune electra-small top-6 layers + biaffine/UPOS heads on UD EWT.

Heads init from frozen-baseline ud-heads.json; GELU tanh approximation (JS
parity). Length-bucketed batches. Exports encoder ONNX fp32+q8 (overwrites
the frozen export in the bundle dir) + ud-heads.json (4dp, incl. UPOS).
"""
import hashlib
import json
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent  # bundle dir; scripts live in finetune/ under it
ENCODER_ID = "google/electra-small-discriminator"
torch.manual_seed(11)
random.seed(11)
np.random.seed(11)


def directed_mst(scores):
    n = len(scores)
    p = [0] * n
    for d in range(1, n):
        best, arg = -np.inf, -1
        for h in range(n):
            if h != d and scores[d][h] > best:
                best, arg = scores[d][h], h
        p[d] = arg
    cycle = None
    for start in range(1, n):
        if cycle:
            break
        seen, v = {}, start
        while v != 0 and v not in seen:
            seen[v] = len(seen)
            v = p[v]
        if v != 0:
            cycle = list(seen.keys())[seen[v]:]
    if not cycle:
        return p
    cs = set(cycle)
    outside = [i for i in range(n) if i not in cs]
    k = len(outside)
    small = np.full((k + 1, k + 1), -np.inf)
    outgoing, incoming = {}, {}
    total = sum(scores[c][p[c]] for c in cycle)
    for i in range(k):
        for j in range(k):
            small[i][j] = scores[outside[i]][outside[j]]
    for i in range(k):
        d = outside[i]
        best, arg = -np.inf, None
        for c in cycle:
            if scores[d][c] > best:
                best, arg = scores[d][c], c
        outgoing[d] = arg
        small[i][k] = best
        best, arg = -np.inf, None
        for c in cycle:
            val = total - scores[c][p[c]] + scores[c][d]
            if val > best:
                best, arg = val, c
        incoming[d] = arg
        small[k][i] = best
    np_ = directed_mst(small)
    for i in range(1, k):
        p[outside[i]] = outgoing[outside[i]] if np_[i] == k else outside[np_[i]]
    outside_head = outside[np_[k]]
    p[incoming[outside_head]] = outside_head
    return p


class UDHeads(nn.Module):
    def __init__(self, n_labels, n_upos, hidden=256, arc_dim=128, rel_dim=64):
        super().__init__()
        g = lambda: nn.GELU(approximate="tanh")
        self.arc_dep = nn.Sequential(nn.Linear(hidden, arc_dim), g(), nn.Dropout(0.2))
        self.arc_head = nn.Sequential(nn.Linear(hidden, arc_dim), g(), nn.Dropout(0.2))
        self.arc_U = nn.Parameter(torch.empty(arc_dim, arc_dim))
        self.arc_wdep = nn.Parameter(torch.zeros(arc_dim))
        self.arc_whead = nn.Parameter(torch.zeros(arc_dim))
        self.arc_b = nn.Parameter(torch.zeros(()))
        self.arc_root = nn.Parameter(torch.randn(arc_dim) * 0.1)
        self.rel_dep = nn.Sequential(nn.Linear(hidden, rel_dim), g(), nn.Dropout(0.2))
        self.rel_head = nn.Sequential(nn.Linear(hidden, rel_dim), g(), nn.Dropout(0.2))
        self.rel_U = nn.Parameter(torch.empty(n_labels, rel_dim, rel_dim))
        self.rel_wdep = nn.Parameter(torch.zeros(n_labels, rel_dim))
        self.rel_whead = nn.Parameter(torch.zeros(n_labels, rel_dim))
        self.rel_b = nn.Parameter(torch.zeros(n_labels))
        self.rel_root = nn.Parameter(torch.randn(rel_dim) * 0.1)
        self.upos = nn.Linear(hidden, n_upos)
        nn.init.xavier_uniform_(self.arc_U)
        nn.init.xavier_uniform_(self.rel_U)

    def arc_scores(self, x, lens):
        dep, head = self.arc_dep(x), self.arc_head(x)
        tmp = torch.einsum("bid,de->bie", dep, self.arc_U)
        s = torch.einsum("bie,bje->bij", tmp, head)
        s = s + (dep @ self.arc_wdep)[:, :, None] + (head @ self.arc_whead)[:, None, :] + self.arc_b
        root_s = dep @ self.arc_root + dep @ self.arc_wdep + self.arc_b
        out = torch.cat([root_s[:, :, None], s], dim=2).clone()
        b, n, _ = out.shape
        idx = torch.arange(n)
        out[:, idx, idx + 1] = -1e9
        room = torch.arange(n + 1)[None, None, :]
        return out.masked_fill(room > lens[:, None, None], -1e9)

    def rel_pair_scores(self, x, heads_idx):
        dep, head = self.rel_dep(x), self.rel_head(x)
        b = x.shape[0]
        head_pad = torch.cat([self.rel_root.view(1, 1, -1).expand(b, 1, -1), head], dim=1)
        h = head_pad.gather(1, heads_idx[:, :, None].expand(-1, -1, head.shape[2])).squeeze(2)
        tmp = torch.einsum("bid,lde->bile", dep, self.rel_U)
        s = torch.einsum("bile,bie->bil", tmp, h)
        return s + dep @ self.rel_wdep.T + h @ self.rel_whead.T + self.rel_b


def prepare(tok, rows):
    """Pre-tokenize: per sentence (ids, spans, heads, deprels, upos)."""
    out = []
    for r in rows:
        per_word = tok(r["tokens"], add_special_tokens=False)["input_ids"]
        ids, spans = [tok.cls_token_id], []
        for pieces in per_word:
            spans.append((len(ids), len(ids) + len(pieces)))
            ids.extend(pieces)
        ids.append(tok.sep_token_id)
        out.append({"ids": ids, "spans": spans, "heads": r["heads"],
                    "deprels": r["deprels"], "upos": r["upos"], "n": len(spans)})
    return out


def make_batch(tok, items, idxs):
    maxlen = max(len(items[i]["ids"]) for i in idxs)
    maxn = max(items[i]["n"] for i in idxs)
    b = len(idxs)
    ids = torch.full((b, maxlen), tok.pad_token_id, dtype=torch.long)
    attn = torch.zeros((b, maxlen), dtype=torch.long)
    for bi, i in enumerate(idxs):
        s = items[i]["ids"]
        ids[bi, :len(s)] = torch.tensor(s)
        attn[bi, :len(s)] = 1
    return ids, attn, maxn


def pool_words(hidden, items, idxs, maxn):
    b = len(idxs)
    x = torch.zeros(b, maxn, hidden.shape[2], dtype=hidden.dtype)
    for bi, i in enumerate(idxs):
        for wi, (a, e) in enumerate(items[i]["spans"]):
            x[bi, wi] = hidden[bi, a:e].mean(0)
    return x


def gold_tensors(items, idxs, maxn, label2id, upos2id):
    b = len(idxs)
    heads = torch.full((b, maxn), -100)
    rels = torch.full((b, maxn), -100)
    upos = torch.full((b, maxn), -100)
    lens = torch.zeros(b, dtype=torch.long)
    for bi, i in enumerate(idxs):
        it = items[i]
        n = it["n"]
        heads[bi, :n] = torch.tensor(it["heads"])
        rels[bi, :n] = torch.tensor([label2id.get(d, -100) for d in it["deprels"]])
        upos[bi, :n] = torch.tensor([upos2id.get(u, -100) for u in it["upos"]])
        lens[bi] = n
    return heads, rels, upos, lens


def eval_split(tok, enc, heads, items, label2id, id2label, upos_labels, limit=500):
    enc.eval()
    heads.eval()
    n_tok = uas = las = up = 0
    order = sorted(range(min(len(items), limit)), key=lambda i: len(items[i]["ids"]))
    with torch.no_grad():
        for s in range(0, len(order), 32):
            idxs = order[s:s + 32]
            ids, attn, maxn = make_batch(tok, items, idxs)
            hidden = enc(input_ids=ids, attention_mask=attn).last_hidden_state
            x = pool_words(hidden, items, idxs, maxn)
            _, _, _, lens = gold_tensors(items, idxs, maxn, label2id, {})
            scores = heads.arc_scores(x, lens).numpy()
            upred = heads.upos(x).argmax(-1).tolist()
            for bi, i in enumerate(idxs):
                n = int(lens[bi])
                mat = np.zeros((n + 1, n + 1))
                mat[1:, :] = scores[bi, :n, :n + 1]
                for d in range(1, n + 1):
                    mat[d, d] = -np.inf
                pred = directed_mst(mat)[1:]
                rel = heads.rel_pair_scores(x[bi:bi + 1, :n].contiguous(), torch.tensor([pred])).argmax(-1).tolist()[0]
                for t in range(n):
                    n_tok += 1
                    if pred[t] == items[i]["heads"][t]:
                        uas += 1
                        if id2label.get(rel[t]) == items[i]["deprels"][t]:
                            las += 1
                    if upos_labels[upred[bi][t]] == items[i]["upos"][t]:
                        up += 1
    return 100 * uas / n_tok, 100 * las / n_tok, 100 * up / n_tok


def main():
    tok = AutoTokenizer.from_pretrained(ENCODER_ID)
    enc = AutoModel.from_pretrained(ENCODER_ID)
    frozen_json = json.loads((OUT / "ud-heads.json").read_text(encoding="utf-8"))
    labels = frozen_json["labels"]
    label2id = {l: i for i, l in enumerate(labels)}
    id2label = {i: l for l, i in label2id.items()}

    def load_rows(name):
        return [json.loads(l) for l in (ROOT / "ud-data" / f"{name}.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]

    train_rows, dev_rows, test_rows = load_rows("train"), load_rows("dev"), load_rows("test")
    upos_labels = sorted({u for r in train_rows for u in r["upos"]})
    upos2id = {u: i for i, u in enumerate(upos_labels)}
    print(f"upos labels ({len(upos_labels)}): {upos_labels}")
    train_pre = prepare(tok, train_rows)
    dev_pre = prepare(tok, dev_rows)
    test_pre = prepare(tok, test_rows)
    print("prepared tokenization")

    # freeze embeddings + layers 0-5, train 6-11
    for p in enc.embeddings.parameters():
        p.requires_grad = False
    for li, layer in enumerate(enc.encoder.layer):
        for p in layer.parameters():
            p.requires_grad = li >= 6
    heads = UDHeads(len(labels), len(upos_labels))

    def init_from_json(name, param):
        with torch.no_grad():
            param.copy_(torch.tensor(frozen_json[name], dtype=param.dtype) if not isinstance(frozen_json[name], (int, float)) else torch.tensor(frozen_json[name]))

    init_from_json("arc_dep_weight", heads.arc_dep[0].weight)
    init_from_json("arc_dep_bias", heads.arc_dep[0].bias)
    init_from_json("arc_head_weight", heads.arc_head[0].weight)
    init_from_json("arc_head_bias", heads.arc_head[0].bias)
    init_from_json("arc_U", heads.arc_U)
    init_from_json("arc_wdep", heads.arc_wdep)
    init_from_json("arc_whead", heads.arc_whead)
    with torch.no_grad():
        heads.arc_b.fill_(float(frozen_json["arc_b"]))
    init_from_json("arc_root", heads.arc_root)
    init_from_json("rel_dep_weight", heads.rel_dep[0].weight)
    init_from_json("rel_dep_bias", heads.rel_dep[0].bias)
    init_from_json("rel_head_weight", heads.rel_head[0].weight)
    init_from_json("rel_head_bias", heads.rel_head[0].bias)
    init_from_json("rel_U", heads.rel_U)
    init_from_json("rel_wdep", heads.rel_wdep)
    init_from_json("rel_whead", heads.rel_whead)
    init_from_json("rel_b", heads.rel_b)
    init_from_json("rel_root", heads.rel_root)
    print("heads init from frozen json")

    enc_params = [p for p in enc.parameters() if p.requires_grad]
    opt = torch.optim.AdamW([
        {"params": enc_params, "lr": 3e-5},
        {"params": heads.parameters(), "lr": 8e-4},
    ], weight_decay=0.01)
    print(f"trainable encoder params: {sum(p.numel() for p in enc_params):,}")

    buckets = []
    order_sorted = sorted(range(len(train_pre)), key=lambda i: len(train_pre[i]["ids"]))
    for s in range(0, len(order_sorted), 32):
        buckets.append(order_sorted[s:s + 32])
    best = (-1, None)
    for epoch in range(1, 5):
        t0 = time.time()
        enc.train()
        heads.train()
        random.shuffle(buckets)
        tot = 0.0
        for idxs in buckets:
            ids, attn, maxn = make_batch(tok, train_pre, idxs)
            gh, gr, gu, lens = gold_tensors(train_pre, idxs, maxn, label2id, upos2id)
            hidden = enc(input_ids=ids, attention_mask=attn).last_hidden_state
            x = pool_words(hidden, train_pre, idxs, maxn)
            arc = heads.arc_scores(x, lens)
            m = (gh >= 0).view(-1).float()
            la = (F.cross_entropy(arc.view(-1, arc.shape[2]), torch.where(gh < 0, torch.zeros_like(gh), gh).view(-1), reduction="none") * m).sum() / m.sum()
            rel = heads.rel_pair_scores(x, torch.where(gh < 0, torch.zeros_like(gh), gh))
            mr = (gr >= 0).view(-1).float()
            lr_ = (F.cross_entropy(rel.view(-1, rel.shape[2]), torch.where(gr < 0, torch.zeros_like(gr), gr).view(-1), reduction="none") * mr).sum() / mr.sum()
            lu = F.cross_entropy(heads.upos(x).view(-1, len(upos_labels)), torch.where(gu < 0, torch.zeros_like(gu), gu).view(-1), reduction="none")
            lu = (lu * (gu >= 0).view(-1).float()).sum() / max(1, (gu >= 0).sum())
            loss = la + lr_ + 0.5 * lu
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(list(enc_params) + list(heads.parameters()), 5.0)
            opt.step()
            tot += loss.item()
        uas, las, up = eval_split(tok, enc, heads, dev_pre, label2id, id2label, upos_labels)
        print(f"epoch {epoch} loss={tot:.0f} dev UAS={uas:.2f} LAS={las:.2f} UPOS={up:.2f} ({time.time() - t0:.0f}s)", flush=True)
        if las > best[0]:
            best = (las, {"enc": {k: v.detach().clone() for k, v in enc.state_dict().items()},
                          "heads": {k: v.detach().clone() for k, v in heads.state_dict().items()}})
    enc.load_state_dict(best[1]["enc"])
    heads.load_state_dict(best[1]["heads"])
    uas, las, up = eval_split(tok, enc, heads, test_pre, label2id, id2label, upos_labels)
    print(f"BEST dev LAS={best[0]:.2f} | test500 UAS={uas:.2f} LAS={las:.2f} UPOS={up:.2f}")

    class EncWrap(nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask):
            return self.m(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state

    wrap = EncWrap(enc).eval()
    torch.onnx.export(wrap, (torch.randint(0, 1000, (1, 8)), torch.ones(1, 8, dtype=torch.long)),
                      str(OUT / "onnx" / "model.onnx"), input_names=["input_ids", "attention_mask"],
                      output_names=["last_hidden_state"],
                      dynamic_axes={"input_ids": {0: "batch", 1: "seq"}, "attention_mask": {0: "batch", 1: "seq"},
                                    "last_hidden_state": {0: "batch", 1: "seq"}}, opset_version=14)
    from onnxruntime.quantization import QuantType, quantize_dynamic
    quantize_dynamic(str(OUT / "onnx" / "model.onnx"), str(OUT / "onnx" / "model_quantized.onnx"), weight_type=QuantType.QInt8)

    def rnd(t):
        a = t.detach().numpy()
        if a.ndim == 3:
            return [[[round(float(v), 4) for v in row] for row in plane] for plane in a.tolist()]
        if a.ndim == 2:
            return [[round(float(v), 4) for v in row] for row in a.tolist()]
        return [round(float(v), 4) for v in a.ravel().tolist()]

    sd = heads.state_dict()
    heads_json = {
        "labels": labels, "upos_labels": upos_labels,
        "arc_dep_weight": rnd(sd["arc_dep.0.weight"]), "arc_dep_bias": rnd(sd["arc_dep.0.bias"]),
        "arc_head_weight": rnd(sd["arc_head.0.weight"]), "arc_head_bias": rnd(sd["arc_head.0.bias"]),
        "arc_U": rnd(sd["arc_U"]), "arc_wdep": rnd(sd["arc_wdep"]), "arc_whead": rnd(sd["arc_whead"]),
        "arc_b": round(float(sd["arc_b"]), 4), "arc_root": rnd(sd["arc_root"]),
        "rel_dep_weight": rnd(sd["rel_dep.0.weight"]), "rel_dep_bias": rnd(sd["rel_dep.0.bias"]),
        "rel_head_weight": rnd(sd["rel_head.0.weight"]), "rel_head_bias": rnd(sd["rel_head.0.bias"]),
        "rel_U": rnd(sd["rel_U"]), "rel_wdep": rnd(sd["rel_wdep"]), "rel_whead": rnd(sd["rel_whead"]),
        "rel_b": rnd(sd["rel_b"]), "rel_root": rnd(sd["rel_root"]),
        "upos_weight": rnd(sd["upos.weight"]), "upos_bias": rnd(sd["upos.bias"]),
    }
    (OUT / "ud-heads.json").write_text(json.dumps(heads_json), encoding="utf-8")
    for p in sorted((OUT / "onnx").glob("*.onnx")) + [OUT / "ud-heads.json"]:
        print(f"{p.relative_to(ROOT.parent)}: {p.stat().st_size} B sha256={hashlib.sha256(p.read_bytes()).hexdigest()}")
    print("done:", OUT)


if __name__ == "__main__":
    main()
