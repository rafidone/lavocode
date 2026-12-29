# Firefly Lavocode

`Firefly Lavocode` is Lavocode's first built-in official model. It targets coding
and a bilingual Bangla/English general assistant workflow, with **zero training,
weight storage, or heavy inference on your laptop**.

## Three-part split

| Part           | Where it runs         | Responsibility                                                                                                                |
| -------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **1. Compute** | Google Colab / Kaggle | Compact base selection, QLoRA/LoRA fine-tuning, Drive checkpointing, OpenAI-compatible `/v1/chat/completions` server + tunnel |
| **2. Storage** | Hugging Face Hub      | Base model, tokenizer, LoRA adapter / merged quantized checkpoints, model card                                                |
| **3. Client**  | Lavocode CLI/TUI      | Official `lavocode:firefly` catalog entry, endpoint validation, auth headers, streaming chat and tool calls                   |

Nothing in this repository downloads model weights, runs PyTorch, or trains on
your machine. Lavocode only talks to an HTTP endpoint you configure.

## Connect a hosted endpoint

Firefly is registered as `lavocode:firefly` with `official: true`,
`provider: "lavocode"`, and rendered in the TUI as **`Firefly Lavocode`** (no
`Free` badge). It requires no third-party API key to register.

Two equivalent ways to wire the endpoint:

```bash
# 1. Environment variables (per shell or .env)
export LAVOCODE_FIREFLY_URL="https://your-firefly-endpoint.example/v1"
export LAVOCODE_FIREFLY_MODEL="firefly"                 # optional, default: firefly
export LAVOCODE_FIREFLY_TIMEOUT_MS="30000"              # optional request timeout in ms
export LAVOCODE_FIREFLY_API_KEY="..."                   # optional, for protected HF/Colab endpoints
lavocode
```

```text
# 2. From inside Lavocode (persisted in ~/.lavocode/config.json)
/connect lavocode https://your-firefly-endpoint.example/v1
# then select Firefly Lavocode with /models
```

`LAVOCODE_FIREFLY_URL` accepts an OpenAI-compatible `/v1` base such as
`https://router.huggingface.co/v1`, a Hugging Face Dedicated Inference Endpoint
`/v1` URL, or a protected Colab/Kaggle tunnel root. A trailing
`/chat/completions` and missing `/v1` are normalized automatically, and URL
query/fragment tokens are stripped. Credentials belong in
`LAVOCODE_FIREFLY_API_KEY` (sent as `Authorization: Bearer ...`), not embedded
in the URL.

### Check readiness from the CLI

```bash
lavocode firefly   # Firefly readiness + exact setup commands; never prints tokens
lavocode models    # ready models plus a Firefly Lavocode [official] [not configured] line
lavocode connect lavocode <url> [api-key]   # validates + persists the endpoint
```

`Vireonix Auto (Free)`, `FLM Auto (Free)`, `Apiaifree (Free)`, and `Plan` mode
(`/mode`) work immediately with no Firefly URL. Firefly appears first in `/models`
as **`Firefly Lavocode`** with `official cloud · not configured` guidance until a
hosted endpoint is linked.

### When the endpoint is missing, invalid, or unreachable

Lavocode never crashes. The `/models` picker shows **Firefly Lavocode** as an
unconfigured official entry with setup guidance, and prompting it returns an
actionable message pointing to `LAVOCODE_FIREFLY_URL`, `/connect lavocode <url>`,
and `docs/firefly.md`. An invalid URL (for example embedded credentials or a
non-http scheme) is reported separately from "not configured", and 401/403
responses suggest `LAVOCODE_FIREFLY_API_KEY`. Error messages never echo URLs or
tokens. Other built-in free models, `/connect` providers, and strict `Plan`
(read-only) / `Build` (approval-gated) separation remain fully usable.

## Exact handoff: Colab/Kaggle -> Lavocode (copy-paste)

**What OpenCode cannot automate:** logging into Google Colab / Kaggle / Hugging
Face in your browser, accepting a base model license, activating a GPU runtime,
or creating a protected public tunnel for the notebook server. An AI CLI cannot
bypass those browser/cloud login steps. Everything below the browser steps is
handled by the notebook and HTTP scripts with zero local GPU/PyTorch load.

1. **Open the notebook in your browser** (sign in, then enable GPU):
   - **Colab:** open
     `https://colab.research.google.com/github/rafidone/lavocode/blob/main/docs/firefly/firefly_colab_kaggle.ipynb`
     (or `File → Upload notebook` and pick `docs/firefly/firefly_colab_kaggle.ipynb`),
     then `Runtime → Change runtime type → T4 GPU → Save`.
   - **Kaggle:** open `https://www.kaggle.com/code/new` → `File → Import Notebook`
     and pick `docs/firefly/firefly_colab_kaggle.ipynb`, then
     `Settings → Accelerator → GPU T4 (x1)`.
   - In Colab/Kaggle **Secrets**, add `HF_TOKEN` only if you want to publish to
     Hugging Face (optional), and `FIREFLY_TUNNEL_TOKEN` if you protect the
     tunnel. Never paste tokens into notebook cells or commit them.
2. **Run all cells** (`Runtime → Run all` in Colab, `Run All` in Kaggle). The
   GPU check, curriculum build, QLoRA training with Drive checkpointing, HF
   upload, and vLLM OpenAI-compatible `/v1` server all run in the cloud. Copy the
   `/v1` endpoint URL printed by the serving/tunnel cell (or your Hugging Face
   Dedicated Inference Endpoint `/v1` URL).
3. **Link it to Lavocode and smoke-test** (on your laptop, HTTP only):

```bash
export LAVOCODE_FIREFLY_URL="<your-endpoint-url>/v1"
export LAVOCODE_FIREFLY_MODEL="firefly"
export LAVOCODE_FIREFLY_API_KEY="<tunnel-token>"   # omit for a public endpoint
lavocode firefly                                    # readiness + setup hint
python3 docs/firefly/smoke_endpoint.py              # GET /models + streamed chat
python3 docs/firefly/eval_firefly.py                # 10 scored tasks
```

Inside an open Lavocode TUI, the equivalent persisted command is
`/connect lavocode <your-endpoint-url>/v1`, then `/models` → **Firefly Lavocode**.
If you have not done step 2 yet, skip step 3: `Firefly Lavocode` stays visible
and ready-to-link, while the three free models and `Plan` mode work now.

## Cloud creation workflow

1. **Colab / Kaggle (compute):** Open
   [`docs/firefly/firefly_colab_kaggle.ipynb`](firefly/firefly_colab_kaggle.ipynb)
   in Google Colab or Kaggle Notebooks with a GPU (T4 is enough for 3B 4-bit
   QLoRA). The notebook:
   - lets you pick a compact bilingual+coding HF base (default
     `Qwen/Qwen2.5-Coder-3B-Instruct`, plus 1.5B/3B and gated Gemma 2B options);
   - checks GPU/VRAM and mounts Google Drive (Colab) or `/kaggle/working`
     (Kaggle) for checkpoints with automatic resume;
   - builds a structured curriculum via
     [`docs/firefly/build_curriculum.py`](firefly/build_curriculum.py) from
     [`docs/firefly/task_suites.jsonl`](firefly/task_suites.jsonl) —
     Bangla/English Q&A, debugging, code explanation, diff/patch reasoning, and
     safe refusal/redaction — optionally mixed with a licensed HF dataset;
   - runs QLoRA with periodic checkpointing, exports the adapter and an optional
     merged 4-bit checkpoint, publishes via
     [`docs/firefly/upload_to_hf.py`](firefly/upload_to_hf.py) with the rendered
     [`docs/firefly/MODEL_CARD.md`](firefly/MODEL_CARD.md), and launches a
     vLLM OpenAI-compatible `/v1` server.
2. **Hugging Face (storage):** Tokens come from Colab/Kaggle secrets. Run
   `python3 docs/firefly/upload_to_hf.py --dry-run` before publishing to verify
   files and model card locally in the cloud runtime; sensitive files
   (`.env`, `*.key`, `*.pem`, `*.p12`, `*.pfx`) are refused.
3. **Lavocode (client):** Expose the server with a protected tunnel or use a
   Hugging Face Dedicated Inference Endpoint / HF Router, set
   `LAVOCODE_FIREFLY_URL` (and `LAVOCODE_FIREFLY_API_KEY` for protected
   tunnels), and select **Firefly Lavocode** with `/models`.

## Health and evaluation

Both scripts are HTTP-only (stdlib, no laptop inference):

```bash
python3 docs/firefly/smoke_endpoint.py   # GET /models + one streamed chat completion
python3 docs/firefly/eval_firefly.py     # 10 scored coding + Bangla/English + safety tasks
```

See [`docs/firefly/EVAL_TASKS.md`](firefly/EVAL_TASKS.md) for prompts, rubric,
and a manual Lavocode end-to-end checklist.

## Repository hygiene

- No weights, datasets, checkpoints, or generated notebooks are tracked in Git.
- No personal paths or credentials appear in templates: supply Drive mounting and
  Hugging Face tokens through Colab/Kaggle secrets at runtime.
- All safety guardrails (zero-trust preflight, secret/path redaction, Lavocode
  self-modification blocks, `Plan` vs `Build` separation) apply identically to
  Firefly.
