# redpen-slop-11m-q8 — NOTICE

q8 dynamic-quantized copy of redpen's vendored slop scorer. Not retrained.

- Source (read-only): `C:\projects\_rp\redpen\3rdparty\redpen-slop-11m\`
  (`dempfi/redpen-slop-11m`, `BertForTokenClassification`, fp32 `onnx/model.onnx`
  44,516,835 B, sha256 `378849e1…06c26b`). Source license CC BY-NC 4.0 — see `README.md`
  in the source folder / redpen repo.
- Conversion: ONNX Runtime `quantize_dynamic(..., weight_type=QuantType.QInt8)`
  (same settings as the CoLA export in `../../export-cola.py`).
  Output `onnx/model_quantized.onnx` 11,313,858 B, sha256 `e9bf5424…bcc92d`.
  Reproduce: `../../quantize-slop.py`.
- Parity vs fp32: see `../../FINDINGS.md` §"Slop model q8" and `../../test-slop-parity.mjs`
  (400 Kennedi-chat sentences + `test/reference.json`): 0 threshold flips at 0.7/0.99.
- To ship in redpen: vendor only `onnx/model_quantized.onnx` (+ existing
  config/tokenizer), set `dtype: 'q8'` in `src/cut/model.js`, relax
  `test/cut/model.test.js` tolerance (q8 max deviation vs PyTorch reference: 0.049).
