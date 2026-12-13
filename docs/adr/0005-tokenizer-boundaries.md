# Tokenizer boundaries

**Word units follow the consumer, not the text.** The slop scorer consumes BERT-basic pieces, the UD parser consumes CoNLL-U words, POS annotation consumes wink terms, tic density consumes Intl word segments, and ignore keys persist normalized words. A single canonical splitter was rejected because each frozen model was trained on its own unit, so unification means retraining or re-validating both models and migrating saved keys.

**Both encoders share one subword vocabulary.** The slop scorer and UD parser use the same BERT vocabulary; load one instance and pass it to both. Separate copies were rejected because they add a second load and can drift silently.
