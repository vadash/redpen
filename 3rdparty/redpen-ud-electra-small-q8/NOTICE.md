# redpen-ud-electra-small — NOTICE

Tiny English UD parser (arcs + deprels + UPOS) built in `C:\tmp\cola`
(2026-12-11) for redpen's strand guards. Supersedes the rejected
`redpen-udpipe2-albert` bundle (44 MB, ~260 ms/sentence browser, unstated
license, second ort runtime — see FINDINGS.md §UD parser).

## Architecture

- Encoder: `google/electra-small-discriminator` (ElectraModel, 12L×256),
  layers 6–11 fine-tuned on UD English-EWT; shipped as standard
  transformers.js ONNX (`dtype:'q8'` → `onnx/model_quantized.onnx`).
- Heads (pure JS in `ud-decode.mjs`): biaffine arc scorer (128d) +
  biaffine deprel classifier (64d, 51 labels) + linear UPOS (17 labels),
  over mean-pooled per-word embeddings. Chu-Liu/Edmonds MST included.
- `arcRule()` in `ud-decode.mjs` is the strand-guard rule (validated on
  Kennedi A/B): kept-head-deleted promotion with punct / modifier-pair /
  conj-advcl-acl reattach exemptions, deleted-root/subject clauses, and
  the deleted-copula clause.

## Files

| File | Bytes | SHA-256 |
|---|---|---|
| `onnx/model_quantized.onnx` (q8, ship this) | 14,071,862 | `65ab349d…80996b0d2a13` |
| `onnx/model.onnx` (fp32, debug/parity only) | 54,201,006 | `c202d0bb…5931ff6ca1c4e49ab9f23efe9bb` |
| `ud-heads.json` (4dp weights) | 2,838,308 | `5b6afe27…0f6f7f1403b72afe7dc8d004aa20f6` |
| `ud-decode.mjs` | ~7 KB | decoder + MST + arcRule |
| `config.json`, `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` | ~0.8 MB | from base encoder |

## Provenance / license

- Base encoder `google/electra-small-discriminator`: Apache-2.0.
- Fine-tune/head training data: UD English-EWT (`UniversalDependencies`),
  CC BY-SA 4.0 — trained weights are derivatives of that data; keep NOTICE.
- Training scripts: `train-ud.py` (frozen baseline) + `finetune-ud.py`
  (top-6 fine-tune) in `C:\tmp\cola`; data in `ud-data/*.jsonl` (fetched by
  `fetch-ud-data.py` from HF datasets-server `en_ewt`).

## Measured quality (details in FINDINGS.md §UD parser v2)

- EWT test500 (torch): UAS 91.56 / LAS 88.93 / UPOS 95.59.
- JS test100: UAS 91.14 / LAS 89.06 / UPOS 96.19 (q8 + JS heads parity).
- Kennedi arc-rule A/B: grammar-only 6/10 vs guards (3 disagreements are
  guard false-positives, 1 known miss C13), partials 8/9.
- Speed: browser 16.3 ms/sentence isolated (100 sentences, incl tokenizer);
  Node 24.7 ms. Load ~1.5 s first (WASM compile) in browser.
