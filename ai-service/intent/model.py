"""A small neural intent classifier written from scratch in NumPy.

Text  ->  hashed sparse features (word 1-2 grams + character 2-4 grams)
      ->  hidden layer (ReLU, dropout)
      ->  softmax over intents

Forward and backward passes, the Adam optimiser and early stopping are implemented here —
no pre-trained weights and no ML framework.
"""
import json
import os
import re
import time
import zlib
import numpy as np

WAKE_RE = re.compile(r"^\s*(hey|hi|hello|ok|okay)?\s*(in\s?vento|inventor|inventory|invento)\b[\s,.!:-]*", re.I)
NUM_RE = re.compile(r"\d[\d,./-]*")
KEEP_RE = re.compile(r"[^\w\sऀ-ॿ]")  # keep Latin, digits and Devanagari


def normalize(text: str) -> str:
    t = WAKE_RE.sub("", str(text).lower())
    t = NUM_RE.sub(" 0 ", t)            # all numbers look alike: "7100", "2,00,000", "SGV/2026-27/0012"
    t = KEEP_RE.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


class Featurizer:
    def __init__(self, dim: int = 1 << 15):
        self.dim = dim

    def _h(self, token: str) -> int:
        return zlib.crc32(token.encode("utf-8")) % self.dim

    def features(self, text: str):
        t = normalize(text)
        words = t.split() or ["<empty>"]
        feats = {}

        def add(tok, w):
            i = self._h(tok)
            feats[i] = feats.get(i, 0.0) + w

        for w in words:
            add("w:" + w, 1.0)
            padded = f"<{w}>"
            for n in (2, 3, 4):
                for k in range(len(padded) - n + 1):
                    add(f"c{n}:" + padded[k:k + n], 0.35)
        for a, b in zip(words, words[1:]):
            add(f"b:{a}_{b}", 0.8)
        idx = np.fromiter(feats.keys(), dtype=np.int64)
        val = np.fromiter(feats.values(), dtype=np.float32)
        val /= np.linalg.norm(val) + 1e-8
        return idx, val


def _batch(feats):
    """Concatenate sparse rows: flat indices/values plus the row each entry belongs to."""
    idx = np.concatenate([f[0] for f in feats])
    val = np.concatenate([f[1] for f in feats])
    row = np.concatenate([np.full(len(f[0]), r, dtype=np.int64) for r, f in enumerate(feats)])
    return idx, val, row


class IntentModel:
    def __init__(self, labels, dim=1 << 15, hidden=96, seed=0):
        self.labels = list(labels)
        self.fz = Featurizer(dim)
        rng = np.random.default_rng(seed)
        c = len(self.labels)
        self.W1 = (rng.standard_normal((dim, hidden)) * 0.05).astype(np.float32)
        self.b1 = np.zeros(hidden, np.float32)
        self.W2 = (rng.standard_normal((hidden, c)) * np.sqrt(2 / hidden)).astype(np.float32)
        self.b2 = np.zeros(c, np.float32)
        self.meta = {}

    # ── forward ──────────────────────────────────────────────────────────
    def _hidden(self, idx, val, row, n):
        z = np.zeros((n, self.W1.shape[1]), np.float32)
        np.add.at(z, row, self.W1[idx] * val[:, None])
        return z + self.b1

    def predict_proba(self, texts):
        feats = [self.fz.features(t) for t in texts]
        idx, val, row = _batch(feats)
        h = np.maximum(self._hidden(idx, val, row, len(texts)), 0)
        logits = h @ self.W2 + self.b2
        logits -= logits.max(axis=1, keepdims=True)
        p = np.exp(logits)
        return p / p.sum(axis=1, keepdims=True)

    def predict(self, text, top=3):
        p = self.predict_proba([text])[0]
        order = np.argsort(-p)[:top]
        return [(self.labels[i], float(p[i])) for i in order]

    # ── training ─────────────────────────────────────────────────────────
    def fit(self, texts, labels, val_texts=None, val_labels=None, epochs=40, batch=64, lr=0.004,
            l2=3e-5, dropout=0.4, patience=6, seed=0, log=print):
        rng = np.random.default_rng(seed)
        lab = {l: i for i, l in enumerate(self.labels)}
        y = np.array([lab[l] for l in labels])
        feats = [self.fz.features(t) for t in texts]
        params = [self.W1, self.b1, self.W2, self.b2]
        m = [np.zeros_like(p) for p in params]
        v = [np.zeros_like(p) for p in params]
        b1_, b2_, eps, step = 0.9, 0.999, 1e-8, 0
        best, best_state, wait = -1.0, None, 0
        t0 = time.time()

        for epoch in range(1, epochs + 1):
            order = rng.permutation(len(feats))
            total = 0.0
            for s in range(0, len(order), batch):
                ids = order[s:s + batch]
                n = len(ids)
                idx, val, row = _batch([feats[i] for i in ids])
                z1 = self._hidden(idx, val, row, n)
                h = np.maximum(z1, 0)
                mask = (rng.random(h.shape) > dropout).astype(np.float32) / (1 - dropout)
                hd = h * mask
                logits = hd @ self.W2 + self.b2
                logits -= logits.max(axis=1, keepdims=True)
                p = np.exp(logits); p /= p.sum(axis=1, keepdims=True)
                yt = y[ids]
                total += -np.log(p[np.arange(n), yt] + 1e-9).sum()

                # backward pass
                d = p; d[np.arange(n), yt] -= 1; d /= n
                gW2 = hd.T @ d + l2 * self.W2
                gb2 = d.sum(0)
                dh = (d @ self.W2.T) * mask * (z1 > 0)
                gb1 = dh.sum(0)
                # sparse gradient for W1: only rows of active features
                uniq, inv = np.unique(idx, return_inverse=True)
                gW1_rows = np.zeros((len(uniq), self.W1.shape[1]), np.float32)
                np.add.at(gW1_rows, inv, dh[row] * val[:, None])

                step += 1
                corr = np.sqrt(1 - b2_ ** step) / (1 - b1_ ** step)
                for k, (param, g) in enumerate(((self.b1, gb1), (self.W2, gW2), (self.b2, gb2)), start=1):
                    m[k] = b1_ * m[k] + (1 - b1_) * g
                    v[k] = b2_ * v[k] + (1 - b2_) * g * g
                    param -= lr * corr * m[k] / (np.sqrt(v[k]) + eps)
                # lazy Adam on the touched rows of the embedding-like first layer
                g = gW1_rows + l2 * self.W1[uniq]
                m[0][uniq] = b1_ * m[0][uniq] + (1 - b1_) * g
                v[0][uniq] = b2_ * v[0][uniq] + (1 - b2_) * g * g
                self.W1[uniq] -= lr * corr * m[0][uniq] / (np.sqrt(v[0][uniq]) + eps)

            msg = f"epoch {epoch:2d}  loss {total / len(feats):.4f}"
            if val_texts:
                acc = self.accuracy(val_texts, val_labels)
                msg += f"  val_acc {acc:.3f}"
                if acc > best + 1e-4:
                    best, wait = acc, 0
                    best_state = [x.copy() for x in (self.W1, self.b1, self.W2, self.b2)]
                else:
                    wait += 1
            log(msg)
            if val_texts and wait >= patience:
                log(f"early stop at epoch {epoch} (best val_acc {best:.3f})")
                break
        if best_state:
            self.W1, self.b1, self.W2, self.b2 = best_state
        # Rows for features never seen in training still hold random init: zero them so unseen
        # words contribute nothing at inference.
        seen = np.zeros(self.W1.shape[0], bool)
        for f in feats:
            seen[f[0]] = True
        self.W1[~seen] = 0
        self.meta["train_seconds"] = round(time.time() - t0, 1)
        return self

    def accuracy(self, texts, labels):
        p = self.predict_proba(texts)
        return float(np.mean([self.labels[i] == l for i, l in zip(p.argmax(1), labels)]))

    # ── persistence ──────────────────────────────────────────────────────
    def save(self, path):
        rows = np.flatnonzero(np.abs(self.W1).sum(1) > 0)  # only learned rows
        tmp = f"{path}.tmp"
        with open(tmp, "wb") as f:  # write then rename, so a running server never reads a half-written file
            np.savez_compressed(f, rows=rows, W1=self.W1[rows], b1=self.b1, W2=self.W2, b2=self.b2,
                            labels=np.array(self.labels), meta=np.array(json.dumps(self.meta)), dim=self.fz.dim)
        os.replace(tmp, path)

    @classmethod
    def load(cls, path):
        d = np.load(path, allow_pickle=False)
        obj = cls.__new__(cls)
        obj.labels = [str(x) for x in d["labels"]]
        obj.fz = Featurizer(int(d["dim"]))
        obj.W1 = np.zeros((int(d["dim"]), d["W1"].shape[1]), np.float32)
        obj.W1[d["rows"]] = d["W1"]
        obj.b1, obj.W2, obj.b2 = d["b1"], d["W2"], d["b2"]
        obj.meta = json.loads(str(d["meta"]))
        return obj
