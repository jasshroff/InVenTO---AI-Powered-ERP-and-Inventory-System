"""Train InVenTO's intent model from scratch.

    python -m intent.train                # generated data only
    python -m intent.train --feedback     # also staff corrections stored in MongoDB

1. Validation run: whole templates are held back, so the score reflects new sentence shapes.
2. Final model: trained on all generated data (+ feedback), then scored on HELD_OUT — natural
   phrases written by hand and never used for training.
"""
import argparse
import json
import os
import random
import sys
import time
from collections import Counter, defaultdict

from .dataset import FRESH_TEST, HELD_OUT, INTENTS, generate
from .model import IntentModel

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.environ.get("INTENT_MODEL_PATH", os.path.join(HERE, "intent_model.npz"))
REPORT_PATH = os.path.join(os.path.dirname(MODEL_PATH), "intent_report.json")


def load_feedback():
    """Corrections staff made in the assistant ("that's not what I meant")."""
    try:
        from pymongo import MongoClient
        client = MongoClient(os.getenv("MONGO_URI", "mongodb://localhost:27017/invento"), serverSelectionTimeoutMS=3000)
        db = client.get_default_database(default="invento")
        rows = list(db.assistant_feedback.find({"intent": {"$in": INTENTS}}, {"text": 1, "intent": 1}))
        return [(r["text"], r["intent"]) for r in rows]
    except Exception as e:  # database unavailable at build time is fine
        print(f"(no feedback loaded: {e})")
        return []


def train(use_feedback=False, log=print, seed=7):
    t0 = time.time()
    texts, labels, groups = generate(seed=seed)

    # ── 1. validation on unseen templates ────────────────────────────────
    rng = random.Random(seed)
    by_intent = defaultdict(set)
    for g in groups:
        by_intent[g.split(":")[0]].add(g)
    held_groups = set()
    for intent, gs in by_intent.items():
        gs = sorted(gs)
        rng.shuffle(gs)
        held_groups.update(gs[: max(1, len(gs) // 7)])
    tr = [i for i, g in enumerate(groups) if g not in held_groups]
    va = [i for i, g in enumerate(groups) if g in held_groups]
    log(f"validation run: {len(tr)} train / {len(va)} validation examples ({len(held_groups)} unseen templates)")
    probe = IntentModel(INTENTS, seed=seed)
    probe.fit([texts[i] for i in tr], [labels[i] for i in tr], [texts[i] for i in va], [labels[i] for i in va], log=log)
    val_acc = probe.accuracy([texts[i] for i in va], [labels[i] for i in va])

    # ── 2. final model on everything ─────────────────────────────────────
    feedback = load_feedback() if use_feedback else []
    if feedback:
        log(f"adding {len(feedback)} staff corrections (weighted x5)")
        for text, intent in feedback:
            texts.extend([text] * 5)
            labels.extend([intent] * 5)
    log(f"final model: {len(texts)} examples, {len(INTENTS)} intents")
    model = IntentModel(INTENTS, seed=seed)
    # train for the number of epochs the validation run found best (it early-stopped there)
    model.fit(texts, labels, epochs=18, log=log)

    ho_texts = [t for t, _ in HELD_OUT]
    ho_labels = [l for _, l in HELD_OUT]
    preds = [model.predict(t, top=1)[0][0] for t in ho_texts]
    held_acc = sum(p == l for p, l in zip(preds, ho_labels)) / len(HELD_OUT)
    misses = [{"text": t, "expected": l, "got": p} for t, l, p in zip(ho_texts, ho_labels, preds) if p != l]

    fresh_preds = [model.predict(t, top=1)[0][0] for t, _ in FRESH_TEST]
    fresh_acc = sum(p == l for p, (_, l) in zip(fresh_preds, FRESH_TEST)) / len(FRESH_TEST)
    fresh_misses = [{"text": t, "expected": l, "got": p} for (t, l), p in zip(FRESH_TEST, fresh_preds) if p != l]

    model.meta.update({
        "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "examples": len(texts),
        "intents": len(INTENTS),
        "feedback_examples": len(feedback),
        "validation_accuracy_unseen_templates": round(val_acc, 4),
        "held_out_accuracy_hand_written": round(held_acc, 4),
        "held_out_size": len(HELD_OUT),
        "fresh_test_accuracy": round(fresh_acc, 4),
        "fresh_test_size": len(FRESH_TEST),
        "total_seconds": round(time.time() - t0, 1),
    })
    model.save(MODEL_PATH)
    report = {**model.meta, "misses": misses, "fresh_misses": fresh_misses, "class_counts": dict(Counter(labels))}
    with open(REPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    log(f"validation (unseen templates): {val_acc:.1%}   hand-written held-out: {held_acc:.1%} ({len(HELD_OUT) - len(misses)}/{len(HELD_OUT)})")
    log(f"fresh test set (never used for tuning): {fresh_acc:.1%} ({len(FRESH_TEST) - len(fresh_misses)}/{len(FRESH_TEST)})")
    for m in misses + fresh_misses:
        log(f"  miss: {m['text']!r}  expected {m['expected']}, got {m['got']}")
    log(f"saved {MODEL_PATH}")
    return model, report


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--feedback", action="store_true")
    args = ap.parse_args()
    train(use_feedback=args.feedback)
    sys.exit(0)
