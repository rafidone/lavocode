# Firefly Lavocode

`Firefly Lavocode` is Lavocode's first built-in official model. It targets coding
and a bilingual Bangla/English general assistant workflow, with **zero training,
weight storage, or heavy inference on your laptop**.

## Three-part split

| Part           | Where it runs         | Responsibility                                                                                                              |
| -------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **1. Compute** | Google Colab / Kaggle | CPU/GPU check, QLoRA/LoRA fine-tuning, checkpointing to Google Drive, serving through an OpenAI-compatible server or tunnel |
| **2. Storage** | Hugging Face Hub      | Base model, tokenizer, LoRA adapter / merged quantized checkpoints, model card                                              |
| **3. Client**  | Lavocode CLI/TUI      | Official `lavocode:firefly` catalog entry, endpoint resolution, streaming chat and tool calls                               |

Nothing in this repository downloads model weights, runs PyTorch, or trains on
your machine. Lavocode only talks to an HTTP endpoint you configure.

## Client configuration

Firefly is registered in the curated model catalog as `lavocode:firefly` with
`official: true`, `provider: "lavocode"`, and rendered in the TUI as
**`Firefly Lavocode`** (no `Free` badge). It does not require `/connect` or a
third-party API key.

Point the official client at your hosted endpoint using environment variables:

```bash
export LAVOCODE_FIREFLY_URL="https://your-firefly-endpoint.example/v1"
export LAVOCODE_FIREFLY_MODEL="firefly"                 # optional, default: firefly
export LAVOCODE_FIREFLY_TIMEOUT_MS="30000"              # optional request timeout in ms
export LAVOCODE_FIREFLY_API_KEY="..."                   # optional, for protected HF/Colab endpoints
lavocode
```

`LAVOCODE_FIREFLY_URL` accepts an OpenAI-compatible base such as
`https://router.huggingface.co/v1`, a Hugging Face Inference Endpoint `/v1`
URL, or a Colab/Kaggle tunnel root. A trailing `/chat/completions` is
normalized automatically. You can also set `providers.lavocode.baseURL` via
`/connect lavocode <url>` instead of the env var.

Select **Firefly Lavocode** with `/models` (or `ctrl+x m`). Model selection and
home-page state stay synchronized with `provider: "lavocode"` and persist across
sessions.

### When the endpoint is not live or configured

If `LAVOCODE_FIREFLY_URL` is unset or the endpoint cannot be reached, Lavocode
does not crash. The `/models` picker lists Firefly as an unconfigured official
model, and prompting it returns a friendly, actionable message explaining how to
point it to a hosted endpoint. Other built-in free models, `/connect` providers,
and strict `Plan` (read-only) / `Build` (execution) mode separation remain fully
usable.

## Cloud creation workflow

1. **Colab / Kaggle (compute):** Open
   [`docs/firefly/firefly_colab_kaggle.ipynb`](firefly/firefly_colab_kaggle.ipynb)
   in Google Colab or Kaggle Notebooks. Enable a GPU (T4 is enough for 4-bit
   QLoRA), authenticate Google Drive, and run the CPU/GPU check first. The
   notebook trains a LoRA adapter for coding + Bangla/English instruction data
   and writes periodic checkpoints to Google Drive so a runtime disconnect never
   loses progress.
2. **Hugging Face (storage):** Push the tokenizer, adapter, and merged/quantized
   checkpoint using [`docs/firefly/upload_to_hf.py`](firefly/upload_to_hf.py)
   with a token supplied by Colab/Kaggle secrets. Fill in
   [`docs/firefly/MODEL_CARD.md`](firefly/MODEL_CARD.md) as the repository
   `README.md`.
3. **Lavocode official endpoint (client):** Serve the model through a hosted
   OpenAI-compatible runtime - for example a Hugging Face Dedicated Inference
   Endpoint, HF Router (`https://router.huggingface.co/v1` with
   `LAVOCODE_FIREFLY_MODEL=<repo-id>`), or a Colab/Kaggle tunnel running
   vLLM/TGI. Set `LAVOCODE_FIREFLY_URL` and select `Firefly Lavocode`.

## Repository hygiene

- No weights, datasets, checkpoints, or generated notebooks are tracked in Git.
- No personal paths or credentials appear in templates: supply Drive mounting and
  Hugging Face tokens through Colab/Kaggle secrets at runtime.
- All safety guardrails (zero-trust preflight, secret/path redaction, Lavocode
  self-modification blocks, `Plan` vs `Build` separation) apply identically to
  Firefly.
