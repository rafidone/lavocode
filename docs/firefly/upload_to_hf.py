"""Cloud-side helper: publish a Firefly adapter/merged model and card to Hugging Face.

Run inside Google Colab or Kaggle, never on a user's laptop. Provide HF_TOKEN via
Colab/Kaggle secrets or the environment; nothing is hardcoded here.

Environment:
    FIREFLY_MODEL_DIR     Adapter or merged checkpoint directory (or FIREFLY_ADAPTER_DIR)
    FIREFLY_HF_REPO_ID    Target Hugging Face model repo, e.g. <org>/firefly-lavocode
    FIREFLY_MODEL_CARD    Optional custom README.md path; otherwise render MODEL_CARD.md
    FIREFLY_BASE_MODEL    Base model id used to fill the model card template
    FIREFLY_MODEL_CARD_TEMPLATE  Optional template path (default: docs/firefly/MODEL_CARD.md)
    HF_TOKEN              Hugging Face write token

    python3 docs/firefly/upload_to_hf.py --dry-run   # validate without network calls
"""

import argparse
import os
from pathlib import Path

SKIP_SUFFIXES = (".env", ".pem", ".key", ".p12", ".pfx")
SKIP_NAMES = {".env"}


def render_model_card(template_path, repo_id, base_model):
    text = Path(template_path).read_text(encoding="utf-8")
    return (text
            .replace("<base-model-id>", base_model or "<base-model-id>")
            .replace("<your-org>/firefly-lavocode", repo_id))


def validate_directory(path):
    if not path.is_dir():
        raise SystemExit(f"Model directory not found: {path}")
    files = [item for item in path.rglob("*") if item.is_file()]
    if not files:
        raise SystemExit(f"Model directory is empty: {path}")
    unsafe = [
        str(item.relative_to(path))
        for item in files
        if item.name in SKIP_NAMES or item.name.endswith(SKIP_SUFFIXES)
    ]
    if unsafe:
        raise SystemExit("Refusing to upload sensitive files: " + ", ".join(unsafe))
    return files


def main():
    parser = argparse.ArgumentParser(description="Publish Firefly Lavocode to Hugging Face")
    parser.add_argument("--dry-run", action="store_true", help="Validate inputs without uploading")
    args = parser.parse_args()

    model_dir = Path(os.environ.get("FIREFLY_MODEL_DIR") or os.environ.get("FIREFLY_ADAPTER_DIR") or "")
    repo_id = os.environ.get("FIREFLY_HF_REPO_ID", "").strip()
    card_path = os.environ.get("FIREFLY_MODEL_CARD", "").strip()
    base_model = os.environ.get("FIREFLY_BASE_MODEL", "").strip()
    template = Path(os.environ.get("FIREFLY_MODEL_CARD_TEMPLATE", "docs/firefly/MODEL_CARD.md"))
    token = os.environ.get("HF_TOKEN", "").strip()

    missing = [
        name for name, value in (
            ("FIREFLY_MODEL_DIR", str(model_dir)),
            ("FIREFLY_HF_REPO_ID", repo_id),
            ("HF_TOKEN", token),
        )
        if not value
    ]
    if not args.dry_run and missing:
        raise SystemExit(f"Missing required settings: {', '.join(missing)}")
    if not str(model_dir) or not repo_id:
        raise SystemExit("Missing required settings: FIREFLY_MODEL_DIR and FIREFLY_HF_REPO_ID")

    files = validate_directory(model_dir)
    card = Path(card_path).read_text(encoding="utf-8") if card_path else render_model_card(template, repo_id, base_model)
    print(f"Validated {len(files)} files in {model_dir} for {repo_id}")
    print("Serving with Lavocode:")
    print('  export LAVOCODE_FIREFLY_URL="https://your-firefly-endpoint.example/v1"')
    print(f'  export LAVOCODE_FIREFLY_MODEL="{repo_id}"')
    print("  # optional: export LAVOCODE_FIREFLY_API_KEY=... (auth: configured)" if token else
          "  # optional: export LAVOCODE_FIREFLY_API_KEY=... if the endpoint requires auth")
    print("  python3 docs/firefly/smoke_endpoint.py && python3 docs/firefly/eval_firefly.py")
    if args.dry_run:
        print("Dry run complete: nothing uploaded.")
        return

    from huggingface_hub import HfApi

    api = HfApi(token=token)
    api.create_repo(repo_id=repo_id, repo_type="model", exist_ok=True)
    api.upload_folder(repo_id=repo_id, folder_path=model_dir, repo_type="model")
    api.upload_file(
        repo_id=repo_id,
        path_or_fileobj=card.encode("utf-8"),
        path_in_repo="README.md",
        repo_type="model",
    )
    print(f"Uploaded Firefly model and card to {repo_id}")


if __name__ == "__main__":
    main()
