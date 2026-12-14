# redpen-slop-11m-q8 — NOTICE

q8 copy of the redpen slop scorer. Not retrained. The fp32 source is
upstream `dempfi/redpen-slop-11m` @ `6e272b5`

## Architecture

- Distilled BERT token classifier: 4 layers, hidden 256, 4 heads,
  11.1M parameters, base `google/bert_uncased_L-4_H-256_A-4`. Labels
  `clean` / `slop` per token. The loader feeds one sentence at a time
  in 128-token windows and scores by the highest token probability.
- The shared tokenizer config allows 512 tokens for the UD parser. This
  does not change the scorer's 128-token windows or the model weights.
- Trained on fiction and roleplay sentences labelled against an editing
  rubric. The held-out test set below was not in training.
- Limits: English only. Fiction and roleplay only, so essays and mail
  are out of scope. It misses "it's not X, it's Y" in quoted dialogue.
  It over-flags character bios.

## Hidden-state output

The local q8 graph originally had SHA-256
`e9bf5424749f62309ad321fb3034e9addf7379adcad03cf3b4e2f553f1bcc92d`.
The only change appends the existing final layer normalization tensor to
`graph.output` for local similarity comparisons. All nodes, weights and the
`logits` output stay unchanged. To reproduce with Python ONNX on that graph:

```python
import onnx

model = onnx.load("model_quantized.onnx")
model.graph.output.append(onnx.helper.make_tensor_value_info(
    "/bert/encoder/layer.3/output/LayerNorm/Add_1_output_0",
    onnx.TensorProto.FLOAT, ["batch", "sequence", 256],
))
onnx.save(model, "model_quantized.onnx")
```

## Measured quality

Upstream results for this checkpoint, held-out set labelled blind by a
human editor:

- Precision at 0.99: 0.970. Recall 0.49, clean sentences left alone 98%.
- Precision at 0.999: 1.00, recall 0.08. Top 100 confident flags:
  98 correct.
- ROC AUC 0.901, average precision 0.910, F1 at 0.5: 0.802.
- Speed: about 4,700 sentences a second on a laptop CPU (batch 64,
  4 threads, Apple Silicon).
