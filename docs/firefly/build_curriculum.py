"""Cloud-side curriculum builder for Firefly Lavocode.

Combines structured task suites (Bangla/English Q&A, debugging, code explanation,
diff/patch reasoning, safe refusal/redaction) with an optional Hugging Face
instruction dataset and writes a deduplicated chat-format JSONL file for SFT.

Run inside Google Colab or Kaggle, never on a user's laptop. No weights or
datasets are downloaded by this script unless --dataset-id is supplied.
"""

import argparse
import json
import random
from collections import Counter
from pathlib import Path


def normalize_messages(value):
    """Return chat messages in [{'role', 'content'}] form, or None if unusable."""
    if not isinstance(value, list):
        return None
    messages = []
    for item in value:
        if not isinstance(item, dict):
            return None
        role = item.get("role")
        content = item.get("content")
        if role not in ("system", "user", "assistant") or not isinstance(content, str):
            return None
        content = content.strip()
        if not content:
            return None
        messages.append({"role": role, "content": content})
    if len(messages) < 2 or messages[0]["role"] != "user" or messages[-1]["role"] != "assistant":
        return None
    return messages


def load_seed_suites(path):
    examples = []
    with Path(path).open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            record = json.loads(line)
            messages = normalize_messages(record.get("messages"))
            if messages is None:
                raise ValueError(f"Invalid seed example at line {line_number}")
            examples.append({
                "category": record.get("category", "seed"),
                "language": record.get("language", "mixed"),
                "messages": messages,
            })
    return examples


def load_hf_dataset(dataset_id, config, split, token, limit):
    from datasets import load_dataset

    raw = load_dataset(dataset_id, name=config, split=split, token=token)
    examples = []
    for row in raw:
        if isinstance(row.get("messages"), list):
            messages = normalize_messages(row["messages"])
        else:
            prompt = row.get("prompt") or row.get("instruction") or ""
            completion = row.get("completion") or row.get("output") or ""
            if isinstance(prompt, str) and isinstance(completion, str):
                messages = normalize_messages([
                    {"role": "user", "content": prompt},
                    {"role": "assistant", "content": completion},
                ])
            else:
                messages = None
        if messages:
            examples.append({
                "category": dataset_id,
                "language": "mixed",
                "messages": messages,
            })
        if limit and len(examples) >= limit:
            break
    return examples


def main():
    parser = argparse.ArgumentParser(description="Build Firefly Lavocode SFT curriculum JSONL")
    parser.add_argument("--suites", default="task_suites.jsonl", help="Path to structured task suites JSONL")
    parser.add_argument("--output", default="firefly_curriculum.jsonl", help="Output JSONL path")
    parser.add_argument("--seed-repeats", type=int, default=2, help="Upsample structured task suites")
    parser.add_argument("--dataset-id", default="", help="Optional Hugging Face instruction dataset id")
    parser.add_argument("--dataset-config", default=None, help="Optional dataset config name")
    parser.add_argument("--dataset-split", default="train", help="Dataset split")
    parser.add_argument("--dataset-limit", type=int, default=2000, help="Maximum external examples")
    parser.add_argument("--shuffle-seed", type=int, default=42)
    args = parser.parse_args()

    examples = load_seed_suites(args.suites) * max(1, args.seed_repeats)
    if args.dataset_id:
        examples.extend(load_hf_dataset(
            args.dataset_id,
            args.dataset_config,
            args.dataset_split,
            None,
            args.dataset_limit,
        ))

    seen = set()
    deduped = []
    for example in examples:
        key = json.dumps(example["messages"], ensure_ascii=False, sort_keys=True)
        if key not in seen:
            seen.add(key)
            deduped.append(example)

    random.Random(args.shuffle_seed).shuffle(deduped)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8") as handle:
        for example in deduped:
            handle.write(json.dumps(example, ensure_ascii=False) + "\n")

    counts = Counter(example["category"] for example in deduped)
    print(f"Wrote {len(deduped)} examples to {output}")
    for category, count in sorted(counts.items()):
        print(f"  {category}: {count}")


if __name__ == "__main__":
    main()
