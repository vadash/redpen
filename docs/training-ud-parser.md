# Training the UD parser

This document records how the shipped UD parser was trained. A later
maintainer must be able to repeat the training and get the same bundle
shape. Numbers come from the training notes (`FINDINGS.md`, UD parser v2
section) and the bundle `NOTICE.md`. Scripts live outside this repo in
`C:\tmp\cola\`. The shipped bundle is
`3rdparty/redpen-ud-electra-small-q8/`; the loader is
`src/scorch/ud.js` and the pure-JS heads are in `src/scorch/ud-decode.js`.

## Why the parser exists

Strand guards used hand-written lexical rules. The parser replaces them
with dependency structure: for each proposed cut, the arc rule checks
whether a kept token loses its head, its subject, or its predicate
because the deleted span contained that head. On the Kennedi validation
set (see below), the fine-tuned parser agreed with the human judgments
on 8 of 9 partial-span cases, and its grammar-only disagreements with
the old guards were guard false positives. One fragment case (C13) is a
known miss where the guard is right and the parser is wrong.

## Data

- Source: UD English-EWT (`universal-dependencies/universal_dependencies`,
  config `en_ewt`) fetched from the Hugging Face datasets-server rows API.
- Script: `fetch-ud-data.py` writes `ud-data/{train,dev,test}.jsonl` with
  tokens, heads, deprels, and UPOS per sentence. Fetch is resumable: it
  appends to a `.part` file with an offset sidecar, so an HTTP 429 or a
  crash resumes instead of restarting. Fetch took about 7 minutes with
  429 backoff.
- Splits: full train split for training; first 500 sentences of dev and
  test (`dev500`, `test500`) for scoring. Gold UD tokens are supplied at
  eval time for the EWT scores below.

## Stage 1: frozen encoder, heads only (`train-ud.py`)

- Encoder: `google/electra-small-discriminator`, frozen. Per-word
  embeddings are mean-pooled over the encoder pieces of each UD word and
  cached once (`ud-emb.pkl`, deleted after the run).
- Heads (shared by both stages):
  - arc scorer: biaffine, 128 dimensions, with a learned root vector;
  - deprel classifier: biaffine, 64 dimensions, 51 labels;
  - each head input is `Linear(hidden, dim)` plus GELU plus dropout 0.2.
- Decoder: Chu-Liu/Edmonds maximum spanning tree over the arc scores
  (a port validated against brute force on random small trees).
- Training: 30 epochs, AdamW lr 1e-3, weight decay 0.01, best dev LAS
  checkpoint kept. Loss = arc cross-entropy + deprel cross-entropy.
- Result (frozen encoder): dev500 LAS 82.44; test500 UAS 86.09, LAS 82.27.

## Stage 2: fine-tune top layers (`finetune-ud.py`)

- Unfreeze encoder layers 6-11 plus embeddings stay frozen; layer groups
  0-5 stay frozen. Heads start from the stage 1 `ud-heads.json`.
- Add the UPOS head: one linear layer from the hidden state to 17 UPOS
  labels. UPOS loss weight is 0.5 (`loss = arc + rel + 0.5 * upos`).
- GELU uses the tanh approximation in this stage. The JavaScript heads
  use the same tanh form, so JS and Python match by construction.
- Training: 4 epochs at 171 s per epoch (about 12 minutes), length-bucketed
  batches of 32 sentences, AdamW lr 3e-5 for the encoder and 8e-4 for the
  heads, weight decay 0.01, gradient clip 5.0. Best dev LAS checkpoint kept.
  Dev LAS rose 86.6, 88.0, 88.6, 89.1 across the four epochs and was still
  rising; more epochs were stopped because the Kennedi A/B was identical
  frozen vs fine-tuned.
- Result: dev500 LAS 89.12; test500 UAS 91.56, LAS 88.93, UPOS 95.59.

## Export

- Encoder exported to ONNX, opset 14, dynamic batch and sequence axes,
  inputs `input_ids` and `attention_mask`, output `last_hidden_state`.
- The fp32 model is quantized with ONNX Runtime dynamic quantization,
  `weight_type=QInt8`, producing `model_quantized.onnx`. Ship the q8 file
  only; keep fp32 for debug and parity checks.
- Heads exported to `ud-heads.json` rounded to 4 decimal places (stage 1
  exported 6 places; stage 2 is the shipped format).
- Shipped files (from the bundle NOTICE):

  | File | Bytes | SHA-256 prefix |
  |---|---|---|
  | `onnx/model_quantized.onnx` (q8, ship) | 14,071,862 | `65ab349d…80996b0d` |
  | `onnx/model.onnx` (fp32, debug only) | 54,201,006 | `c202d0bb…5931ff6c` |
  | `ud-heads.json` | 2,838,308 | `5b6afe27…0f6f7f14` |

  Payload is about 17 MB with fp32, about 14.9 MB without it.

## Parity and speed checks

- JS vs Python: fine-tune trains the heads with tanh-GELU to match the
  JavaScript implementation. The q8 encoder noise is inside the reported
  JS-vs-torch deltas.
- `test-ud-electra.mjs` runs the JS q8 path on the first 100 test500
  sentences (gold tokens): UAS 91.14, LAS 89.06, UPOS 96.19, against the
  torch test500 numbers above.
- Speed (tokenizer + encoder + JS heads, per sentence): Node 25.8 ms
  fine-tuned (24.7 ms frozen), load 422 ms. Browser WASM, isolated:
  16.3 ms per sentence over 100/100 sentences, load 1457 ms including
  WASM compile. The rejected UDPipe2-ALBERT bundle cost about 260 ms per
  sentence in the browser, which is why it was not shipped.

## Kennedi validation

Method: harvest real scorch proposals from redpen itself, judge the arc
rule against the human labels, then dissect disagreements.

1. Run `node scripts/lab.js` on the Kennedi preset JSONL with
   `--debug-out` (read-only). This gave 127 cuts, 43 of them scorch.
2. Reconstruct each proposed (pre-guard) span from the debug export:
   the marked span for partials, word/lemma/pattern match for wholes.
   Parse the original sentence with UD-split tokens (contractions split,
   because a merged contraction measurably breaks arcs).
3. Apply arc rule v4: promote if the kept token's head is deleted
   (exempting punct, modifier pairs, and conj/advcl/acl whose deleted
   head's governor survives), or a deleted root leaves a kept nsubj, or
   a deleted nsubj/csubj belongs to a kept head, or a deleted copula
   belongs to a predicate with a surviving nsubj.
4. Compare parser rulings with the guard rulings and the judgments.

Results: 40 of 43 scorch cases have a single-sentence span (3 pattern
cases span two sentences and are excluded). Grammar-only cases (n=10):
the fine-tuned parser matched the judgments on 6; the disagreements are
guard false positives, plus the C13 fragment miss below. Partials kept
(n=9): matched on 8. The frozen and fine-tuned parsers gave identical
Kennedi rulings.

Known miss: C13 (`"Drop noted, whatever…"`). ELECTRA attaches `noted` so
no arc rule fires; the guard promotes. One case in 40.

## Reproduce

Machine gotcha: the global `uv.toml` excludes newer wheels and disables
builds, which makes `uv pip install torch` fail on pytorch.org wheels.
Use `pip` inside a Python 3.12 venv instead; pip ignores the uv config.

```powershell
cd C:\tmp\cola
py -3.12 -m venv .venv-train
.venv-train\Scripts\python -m pip install "torch==2.5.1+cpu" --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple
.venv-train\Scripts\python -m pip install "transformers==4.48.3" onnx onnxruntime
.venv-export\Scripts\python fetch-ud-data.py    # EWT jsonl; about 7 min with 429 backoff
.venv-train\Scripts\python train-ud.py          # frozen baseline; embeds cache ud-emb.pkl
.venv-train\Scripts\python finetune-ud.py       # top-6 fine-tune + UPOS export; about 12 min
node test-ud-electra.mjs                        # JS verify + electra A/B on kennedi-cases.json
```

Notes:

- `fetch-ud-data.py` needs the export venv (standard library only, so
  `.venv-export` with `onnx onnxruntime tokenizers` also works).
- `ab-ud.mjs` needs the deleted UDPipe2-ALBERT bundle to rerun; the
  harvested `kennedi-cases.json` is kept so the electra A/B reruns
  without it.
- `.venv-train` and `ud-emb.pkl` were deleted after verification;
  recreate them from the commands above.
- To ship: copy `onnx/model_quantized.onnx`, `ud-heads.json`, config and
  tokenizer files into `3rdparty/redpen-ud-electra-small-q8/` in this
  repo, keep the NOTICE in sync, and load with `dtype: 'q8'`.

## Related: slop scorer q8

The slop scorer was not retrained. `quantize-slop.py` copies the vendored
fp32 model (44,516,835 B) and applies the same ONNX Runtime dynamic QInt8
quantization, producing `model_quantized.onnx` (11,313,858 B), which is
what ships (loader pins `dtype: 'q8'`). Parity on 400 Kennedi sentences:
0 threshold flips at the 0.7 and 0.99 operating points in both dtypes.

## Licenses

- Base encoder `google/electra-small-discriminator`: Apache-2.0.
- Training data UD English-EWT: CC BY-SA 4.0. The trained weights are
  derivatives of that data; keep the bundle NOTICE with the weights.
- Slop scorer source: CC BY-NC 4.0.
