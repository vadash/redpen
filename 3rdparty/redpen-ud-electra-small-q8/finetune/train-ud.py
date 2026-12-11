"""Train tiny UD biaffine heads on frozen google/electra-small-discriminator.

Embeddings cached from frozen encoder (mean-pooled per UD word). Heads:
arc biaffine (128d) + deprel biaffine (64d, gold/predicted pair). Decoder:
Chu-Liu/Edmonds port of UDPipe runtime directedMST (brute-force validated).
Exports: encoder ONNX fp32+q8 (transformers.js contract) + ud-heads.json.
"""
import hashlib
import itertools
import json
import pickle
import random
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer

ROOT = Path(__file__).resolve().parent
ENCODER_ID = "google/electra-small-discriminator"
OUT = ROOT.parent  # bundle dir; scripts live in finetune/ under it
torch.manual_seed(7)
random.seed(7)
np.random.seed(7)

# ---------- MST: faithful port of runtime.mjs directedMST ----------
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


def brute_best(scores):
    n = len(scores)
    best = -np.inf
    for heads in itertools.product(*[[h for h in range(n) if h != d] for d in range(1, n)]):
        ok = True
        for d in range(1, n):
            v, steps = d, 0
            while v != 0 and steps <= n:
                v = heads[v - 1]
                steps += 1
            if v != 0:
                ok = False
                break
        if ok:
            best = max(best, sum(scores[d][heads[d - 1]] for d in range(1, n)))
    return best


def mst_selftest():
    rng = np.random.default_rng(0)
    for trial in range(200):
        n = 4
        s = rng.normal(size=(n, n))
        s[0, :] = 0
        for d in range(n):
            s[d, d] = -np.inf
        p = directed_mst(s)
        got = sum(s[d][p[d]] for d in range(1, n))
        want = brute_best(s)
        assert abs(got - want) < 1e-9, (trial, got, want, p)
    print("MST self-test: 200/200 random 4-node trees match brute force")


# ---------- data + frozen embeddings ----------
def load_split(name):
    path = ROOT / "ud-data" / f"{name}.jsonl"
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def embed_split(tok, enc, rows, label):
    items = []
    order = sorted(range(len(rows)), key=lambda i: len(rows[i]["tokens"]))
    done = 0
    for s in range(0, len(order), 32):
        batch_idx = order[s:s + 32]
        seqs, spans = [], []
        for i in batch_idx:
            words = rows[i]["tokens"]
            per_word = tok(words, add_special_tokens=False)["input_ids"]
            ids, sp = [tok.cls_token_id], []
            for pieces in per_word:
                sp.append((len(ids), len(ids) + len(pieces)))
                ids.extend(pieces)
            ids.append(tok.sep_token_id)
            seqs.append(ids)
            spans.append(sp)
        maxlen = max(len(x) for x in seqs)
        input_ids = torch.full((len(seqs), maxlen), tok.pad_token_id, dtype=torch.long)
        attn = torch.zeros((len(seqs), maxlen), dtype=torch.long)
        for b, ids in enumerate(seqs):
            input_ids[b, :len(ids)] = torch.tensor(ids)
            attn[b, :len(ids)] = 1
        with torch.no_grad():
            hidden = enc(input_ids=input_ids, attention_mask=attn).last_hidden_state
        for b, i in enumerate(batch_idx):
            emb = np.stack([hidden[b][a:e].mean(0).numpy() for a, e in spans[b]]).astype(np.float16)
            items.append((i, {"emb": emb, "heads": rows[i]["heads"], "deprels": rows[i]["deprels"]}))
        done += len(batch_idx)
        if done % 2000 < 32:
            print(f" embed {label}: {done}", flush=True)
    items.sort(key=lambda x: x[0])
    return [x[1] for x in items]


# ---------- heads ----------
class UDHeads(nn.Module):
    def __init__(self, n_labels, hidden=256, arc_dim=128, rel_dim=64):
        super().__init__()
        self.arc_dep = nn.Sequential(nn.Linear(hidden, arc_dim), nn.GELU(), nn.Dropout(0.2))
        self.arc_head = nn.Sequential(nn.Linear(hidden, arc_dim), nn.GELU(), nn.Dropout(0.2))
        self.arc_U = nn.Parameter(torch.empty(arc_dim, arc_dim))
        self.arc_wdep = nn.Parameter(torch.zeros(arc_dim))
        self.arc_whead = nn.Parameter(torch.zeros(arc_dim))
        self.arc_b = nn.Parameter(torch.zeros(()))
        self.arc_root = nn.Parameter(torch.randn(arc_dim) * 0.1)
        self.rel_dep = nn.Sequential(nn.Linear(hidden, rel_dim), nn.GELU(), nn.Dropout(0.2))
        self.rel_head = nn.Sequential(nn.Linear(hidden, rel_dim), nn.GELU(), nn.Dropout(0.2))
        self.rel_U = nn.Parameter(torch.empty(n_labels, rel_dim, rel_dim))
        self.rel_wdep = nn.Parameter(torch.zeros(n_labels, rel_dim))
        self.rel_whead = nn.Parameter(torch.zeros(n_labels, rel_dim))
        self.rel_b = nn.Parameter(torch.zeros(n_labels))
        self.rel_root = nn.Parameter(torch.randn(rel_dim) * 0.1)
        nn.init.xavier_uniform_(self.arc_U)
        nn.init.xavier_uniform_(self.rel_U)

    def arc_scores(self, x, lens):
        dep, head = self.arc_dep(x), self.arc_head(x)
        tmp = torch.einsum("bid,de->bie", dep, self.arc_U)
        s = torch.einsum("bie,bje->bij", tmp, head)
        s = s + (dep @ self.arc_wdep)[:, :, None] + (head @ self.arc_whead)[:, None, :] + self.arc_b
        root_s = dep @ self.arc_root + dep @ self.arc_wdep + self.arc_b
        out = torch.cat([root_s[:, :, None], s], dim=2)
        b, n, _ = out.shape
        out = out.clone()
        idx = torch.arange(n)
        out[:, idx, idx + 1] = -1e9
        room = torch.arange(n + 1)[None, None, :]
        out = out.masked_fill(room > lens[:, None, None], -1e9)
        return out

    def rel_pair_scores(self, x, heads_idx):
        """x [B,n,H]; heads_idx [B,n] values 0=root, k>=1 token k. -> [B,n,L]"""
        dep, head = self.rel_dep(x), self.rel_head(x)
        b = x.shape[0]
        head_pad = torch.cat([self.rel_root.view(1, 1, -1).expand(b, 1, -1), head], dim=1)
        h = head_pad.gather(1, heads_idx[:, :, None].expand(-1, -1, head.shape[2])).squeeze(2)
        tmp = torch.einsum("bid,lde->bile", dep, self.rel_U)
        s = torch.einsum("bile,bie->bil", tmp, h)
        return s + dep @ self.rel_wdep.T + h @ self.rel_whead.T + self.rel_b


def batch_tensors(items, idxs, label2id):
    maxn = max(len(items[i]["emb"]) for i in idxs)
    b = len(idxs)
    x = torch.zeros(b, maxn, 256)
    heads = torch.full((b, maxn), -100)
    rels = torch.full((b, maxn), -100)
    lens = torch.zeros(b, dtype=torch.long)
    for bi, i in enumerate(idxs):
        it = items[i]
        n = len(it["emb"])
        x[bi, :n] = torch.from_numpy(it["emb"].astype(np.float32))
        heads[bi, :n] = torch.tensor(it["heads"])
        rels[bi, :n] = torch.tensor([label2id.get(d, -100) for d in it["deprels"]])
        lens[bi] = n
    return x, heads, rels, lens


def decode_eval(model, items, label2id, id2label, limit=500):
    model.eval()
    n_tok = uas = las = 0
    with torch.no_grad():
        for s in range(0, min(len(items), limit), 32):
            idxs = list(range(s, min(s + 32, len(items))))
            x, gold_heads, _, lens = batch_tensors(items, idxs, label2id)
            scores = model.arc_scores(x, lens).numpy()
            for bi, i in enumerate(idxs):
                n = int(lens[bi])
                mat = np.zeros((n + 1, n + 1))
                mat[1:, :] = scores[bi, :n, :n + 1]
                for d in range(1, n + 1):
                    mat[d, d] = -np.inf
                pred_heads = directed_mst(mat)[1:]
                rel = model.rel_pair_scores(x[bi:bi + 1, :n].contiguous(), torch.tensor([pred_heads])).argmax(-1).tolist()[0]
                for t in range(n):
                    gold_h = items[i]["heads"][t]
                    n_tok += 1
                    if pred_heads[t] == gold_h:
                        uas += 1
                        if id2label.get(rel[t]) == items[i]["deprels"][t]:
                            las += 1
    return 100 * uas / max(n_tok, 1), 100 * las / max(n_tok, 1)


def main():
    mst_selftest()
    tok = AutoTokenizer.from_pretrained(ENCODER_ID)
    enc = AutoModel.from_pretrained(ENCODER_ID)
    enc.eval()
    splits = {}
    cache = ROOT / "ud-emb.pkl"
    if cache.exists():
        splits = pickle.loads(cache.read_bytes())
        print("loaded embedding cache")
    else:
        for name in ["train", "dev", "test"]:
            rows = load_split(name)
            print(f"{name}: {len(rows)} sentences")
            splits[name] = embed_split(tok, enc, rows, name)
        cache.write_bytes(pickle.dumps(splits))
    labels = sorted({d for it in splits["train"] for d in it["deprels"]})
    label2id = {l: i for i, l in enumerate(labels)}
    id2label = {i: l for l, i in label2id.items()}
    print(f"labels: {len(labels)}")
    model = UDHeads(len(labels))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=0.01)
    train_items, dev_items = splits["train"], splits["dev"]
    best = (-1, None)
    for epoch in range(1, 31):
        model.train()
        order = list(range(len(train_items)))
        random.shuffle(order)
        tot = 0.0
        for s in range(0, len(order), 32):
            x, gh, gr, lens = batch_tensors(train_items, order[s:s + 32], label2id)
            arc = model.arc_scores(x, lens)
            loss_arc = F.cross_entropy(arc.view(-1, arc.shape[2]), gh.clamp(min=0).view(-1), ignore_index=-100) \
                if False else F.cross_entropy(arc.view(-1, arc.shape[2]), torch.where(gh < 0, torch.zeros_like(gh), gh).view(-1), reduction="none")
            m = (gh >= 0).view(-1).float()
            loss_arc = (loss_arc * m).sum() / m.sum()
            rel = model.rel_pair_scores(x, torch.where(gh < 0, torch.zeros_like(gh), gh))
            loss_rel = F.cross_entropy(rel.view(-1, rel.shape[2]), torch.where(gr < 0, torch.zeros_like(gr), gr).view(-1), reduction="none")
            mr = (gr >= 0).view(-1).float()
            loss_rel = (loss_rel * mr).sum() / mr.sum()
            loss = loss_arc + loss_rel
            opt.zero_grad()
            loss.backward()
            opt.step()
            tot += loss.item()
        if epoch % 3 == 0 or epoch == 30:
            uas, las = decode_eval(model, dev_items, label2id, id2label)
            print(f"epoch {epoch} loss={tot:.1f} dev UAS={uas:.2f} LAS={las:.2f}", flush=True)
            if las > best[0]:
                best = (las, {k: v.detach().clone() for k, v in model.state_dict().items()})
    model.load_state_dict(best[1])
    uas, las = decode_eval(model, splits["test"], label2id, id2label)
    print(f"BEST dev LAS={best[0]:.2f} | test500 UAS={uas:.2f} LAS={las:.2f}")

    # ---- export encoder ONNX fp32 + q8 ----
    (OUT / "onnx").mkdir(parents=True, exist_ok=True)

    class EncWrap(nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask):
            return self.m(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state

    wrap = EncWrap(enc).eval()
    dummy_ids = torch.randint(0, 1000, (1, 8))
    dummy_mask = torch.ones(1, 8, dtype=torch.long)
    torch.onnx.export(wrap, (dummy_ids, dummy_mask), str(OUT / "onnx" / "model.onnx"),
                      input_names=["input_ids", "attention_mask"], output_names=["last_hidden_state"],
                      dynamic_axes={"input_ids": {0: "batch", 1: "seq"}, "attention_mask": {0: "batch", 1: "seq"},
                                    "last_hidden_state": {0: "batch", 1: "seq"}}, opset_version=14)
    enc.config.save_pretrained(str(OUT))
    tok.save_pretrained(str(OUT))
    import onnx
    from onnxruntime.quantization import QuantType, quantize_dynamic
    quantize_dynamic(str(OUT / "onnx" / "model.onnx"), str(OUT / "onnx" / "model_quantized.onnx"), weight_type=QuantType.QInt8)

    def rnd(t):
        return [[round(float(v), 6) for v in row] for row in t.detach().numpy().tolist()] if t.dim() == 2 else \
            [round(float(v), 6) for v in t.detach().numpy().ravel().tolist()] if t.dim() == 1 else \
            [[[round(float(v), 6) for v in row] for row in plane] for plane in t.detach().numpy().tolist()]

    sd = model.state_dict()
    heads_json = {
        "labels": labels,
        "arc_dep_weight": rnd(sd["arc_dep.0.weight"]), "arc_dep_bias": rnd(sd["arc_dep.0.bias"]),
        "arc_head_weight": rnd(sd["arc_head.0.weight"]), "arc_head_bias": rnd(sd["arc_head.0.bias"]),
        "arc_U": rnd(sd["arc_U"]), "arc_wdep": rnd(sd["arc_wdep"]), "arc_whead": rnd(sd["arc_whead"]),
        "arc_b": float(sd["arc_b"]), "arc_root": rnd(sd["arc_root"]),
        "rel_dep_weight": rnd(sd["rel_dep.0.weight"]), "rel_dep_bias": rnd(sd["rel_dep.0.bias"]),
        "rel_head_weight": rnd(sd["rel_head.0.weight"]), "rel_head_bias": rnd(sd["rel_head.0.bias"]),
        "rel_U": rnd(sd["rel_U"]), "rel_wdep": rnd(sd["rel_wdep"]), "rel_whead": rnd(sd["rel_whead"]),
        "rel_b": rnd(sd["rel_b"]), "rel_root": rnd(sd["rel_root"]),
    }
    (OUT / "ud-heads.json").write_text(json.dumps(heads_json), encoding="utf-8")
    for p in sorted((OUT / "onnx").glob("*.onnx")) + [OUT / "ud-heads.json"]:
        h = hashlib.sha256(p.read_bytes()).hexdigest()
        print(f"{p.relative_to(ROOT.parent)}: {p.stat().st_size} B sha256={h}")
    print("done:", OUT)


if __name__ == "__main__":
    main()
