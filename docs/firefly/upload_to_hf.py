"""Cloud-side helper: publish a Firefly LoRA adapter and model card to Hugging Face.

Run inside Google Colab or Kaggle, never on a user's laptop. Provide HF_TOKEN via
Colab/Kaggle secrets or the environment; nothing is hardcoded here.
"""

import os
from pathlib import Path

from huggingface_hub import HfApi

ADAPTER_DIR = os.environ.get("FIREFLY_ADAPTER_DIR", "")
REPO_ID = os.environ.get("FIREFLY_HF_REPO_ID", "")
MODEL_CARD = os.environ.get("FIREFLY_MODEL_CARD", "")
HF_TOKEN = os.environ.get("HF_TOKEN", "")


def main() -> None:
    missing = [
        name
        for name, value in (
            ("FIREFLY_ADAPTER_DIR", ADAPTER_DIR),
            ("FIREFLY_HF_REPO_ID", REPO_ID),
            ("FIREFLY_MODEL_CARD", MODEL_CARD),
            ("HF_TOKEN", HF_TOKEN),
        )
        if not value
    ]
    if missing:
        raise SystemExit(f"Missing required settings: {', '.join(missing)}")

    api = HfApi(token=HF_TOKEN)
    api.create_repo(repo_id=REPO_ID, repo_type="model", exist_ok=True)
    api.upload_folder(repo_id=REPO_ID, folder_path=Path(ADAPTER_DIR), repo_type="model")
    api.upload_file(
        repo_id=REPO_ID,
        path_or_fileobj=Path(MODEL_CARD),
        path_in_repo="README.md",
        repo_type="model",
    )
    print(f"Uploaded Firefly adapter and model card to {REPO_ID}")


if __name__ == "__main__":
    main()
