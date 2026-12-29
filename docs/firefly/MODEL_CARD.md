---
license: apache-2.0
library_name: peft
base_model: <base-model-id>
language:
  - en
  - bn
tags:
  - coding
  - bangla
  - lavocode
  - firefly
---

# Firefly Lavocode (LoRA adapter)

Official first-party Firefly model foundation for [Lavocode](https://github.com/rafidone/lavocode):
a coding assistant with bilingual Bangla/English general conversation.

> Replace `<base-model-id>` and `<your-org>/firefly-lavocode` before publishing.
> This is a template — no weights or datasets are included in the Lavocode repo.

## Intended use

- Code generation, explanation, review, and tool-assisted editing in Lavocode
  `Build` mode.
- Read-only analysis and planning in Lavocode `Plan` mode.
- Bilingual Bangla/English Q&A and general assistant tasks.

## Layout

| Path                                                                 | Contents                                   |
| -------------------------------------------------------------------- | ------------------------------------------ |
| `adapter_config.json`, `adapter_model.safetensors`                   | PEFT LoRA adapter produced in Colab/Kaggle |
| `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` | Tokenizer copied from the base model       |
| `README.md`                                                          | This model card                            |
| `quantization_notes.md` (optional)                                   | Merge and quantization recipe              |

For an inference endpoint that does not load PEFT adapters directly, merge the
adapter into the base model and optionally export 4-bit NF4 or 8-bit weights in
the cloud runtime before uploading.

## Training & quantization notes

- Compute: Google Colab / Kaggle GPU (T4 or better) using 4-bit NF4 QLoRA with
  `bf16` compute, `paged_adamw_8bit`, and double quantization.
- Checkpointing: periodic adapter checkpoints written to Google Drive so runtime
  disconnects do not lose progress.
- Data: structured task suites from `docs/firefly/task_suites.jsonl` built with
  `docs/firefly/build_curriculum.py` — Bangla/English Q&A, debugging, code
  explanation, diff/patch reasoning, and safe refusal/redaction — optionally
  mixed with a licensed Hugging Face instruction dataset. Document source,
  license, filtering, and decontamination here before publishing.
- Evaluation: `docs/firefly/smoke_endpoint.py` and `docs/firefly/eval_firefly.py`
  (see `docs/firefly/EVAL_TASKS.md`) check bilingual output, code fixes, diff
  risk, and refusal/redaction against the served endpoint.
- No local laptop training or inference is required or supported by Lavocode.

## Serving with Lavocode

Serve the merged checkpoint with an OpenAI-compatible runtime (vLLM, TGI, or a
Hugging Face Dedicated Inference Endpoint), then set:

```bash
export LAVOCODE_FIREFLY_URL="https://your-endpoint.example/v1"
export LAVOCODE_FIREFLY_MODEL="<your-org>/firefly-lavocode"
```

Select **Firefly Lavocode** with `/models` in the TUI.

## Limitations

- Inherits the base model's context window and licensing constraints.
- Bangla code-switching quality depends on the fine-tuning data mixture.
- Run safety review and human approval for generated changes; Lavocode's
  zero-trust preflight and permission rules still apply.
