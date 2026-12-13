# redpen-ud-electra-small-q8 — NOTICE

English UD parser (arcs, deprels, UPOS) for redpen's strand guards.

## Architecture

- Encoder: `google/electra-small-discriminator` (ElectraModel, 12 layers
  by 256), layers 6-11 fine-tuned on UD English-EWT. Shipped as a standard
  transformers.js ONNX file. The loader asks for it with `dtype: 'q8'`,
  which reads `onnx/model_quantized.onnx`.
- Heads: biaffine arc scorer (128d), biaffine deprel classifier (64d,
  51 labels), linear UPOS (17 labels), over mean-pooled per-word
  embeddings. A Chu-Liu/Edmonds MST decoder picks the arcs. These are
  pure JS in `src/scorch/ud-decode.js` in the redpen repo
- `arcRule()` in `src/scorch/ud-decode.js` is the strand-guard rule,
  validated on the RP A/B: kept-head-deleted promotion with punct,
  modifier-pair, and conj/advcl/acl reattach exemptions, plus the
  deleted-root, deleted-subject, and deleted-copula clauses.
- Runtime uses the shared BERT WordPiece tokenizer loaded from the slop
  scorer; this model directory ships no tokenizer files.

## Measured quality

From the training notes in the temp folder (`FINDINGS.md`, UD parser v2):

- EWT test500 (torch): UAS 91.56 / LAS 88.93 / UPOS 95.59.
- JS test100: UAS 91.14 / LAS 89.06 / UPOS 96.19 (q8 plus JS heads).
- Speed: browser 16.3 ms per sentence isolated (100 sentences, tokenizer
  included); Node 24.7 ms. Load about 1.5 s first time in the browser
  (WASM compile).
