import argparse
import glob
import os
import sys
import time
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from vision.sudoku_board import extract_killer_sudoku_board
from ocr.features import (
    DEFAULT_MODEL_PATH,
    TrainedDigitClassifier,
    extract_cell_digit_crop,
    extract_digit_features,
)
from ocr.sudoku_ocr import KillerSudokuOCR
from training.prepare_dataset import (
    DEFAULT_CACHE_DIR,
    DOMAIN_LEXSKI_PHOTO,
    DOMAIN_LEXSKI_SCREEN,
    DOMAIN_NAMES,
    DOMAIN_NEWSPAPER,
    DOMAIN_SYNTHETIC,
    parse_newspaper_dat,
    prepare_dataset,
)


def _augment_binary_patch(patch: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Apply subtle shift, scale/tilt, and morphological variation matching blurry camera digits."""
    img = patch.copy()
    h, w = img.shape
    dx = float(rng.integers(-1, 2))
    dy = float(rng.integers(-1, 2))
    angle = float(rng.uniform(-4.0, 4.0))
    M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle, float(rng.uniform(0.94, 1.06)))
    M[0, 2] += dx
    M[1, 2] += dy
    img = cv2.warpAffine(img, M, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)

    op = rng.random()
    if op < 0.30:
        img = cv2.dilate(img, np.ones((2, 2), np.uint8), iterations=1)
    elif op < 0.55:
        img = cv2.erode(img, np.ones((2, 2), np.uint8), iterations=1)
    return (img > 127).astype(np.uint8) * 255


def _extract_feature_matrix(patches: np.ndarray) -> np.ndarray:
    if len(patches) == 0:
        return np.zeros((0, 1044), dtype=np.float32)
    feats = [extract_digit_features(p) for p in patches]
    return np.stack(feats).astype(np.float32)


def _softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits, axis=1, keepdims=True)
    exp_l = np.exp(shifted)
    return exp_l / np.sum(exp_l, axis=1, keepdims=True)


def _eval_mlp(
    weights: Dict[str, np.ndarray], X: np.ndarray, y: np.ndarray
) -> Tuple[float, float]:
    if len(y) == 0:
        return 0.0, 0.0
    x_norm = (X - weights["feat_mean"]) / np.maximum(weights["feat_std"], 1e-5)
    h1 = np.maximum(0.0, x_norm @ weights["W1"] + weights["b1"])
    h2 = np.maximum(0.0, h1 @ weights["W2"] + weights["b2"])
    logits = h2 @ weights["W3"] + weights["b3"]
    probs = _softmax(logits)
    preds = np.argmax(probs, axis=1)
    acc = float(np.mean(preds == y))
    loss = float(-np.mean(np.log(probs[np.arange(len(y)), y] + 1e-8)))
    return acc, loss


def train_mlp(
    X_train: np.ndarray,
    y_train: np.ndarray,
    d_train: np.ndarray,
    X_val: np.ndarray,
    y_val: np.ndarray,
    epochs: int = 45,
    batch_size: int = 128,
    lr: float = 1.5e-3,
    newspaper_weight: float = 4.0,
    photo_weight: float = 2.5,
    seed: int = 42,
) -> Dict[str, np.ndarray]:
    """Train a 3-layer ReLU MLP in pure NumPy using AdamW + cosine decay + domain/class weights."""
    rng = np.random.default_rng(seed)
    n_samples, feat_dim = X_train.shape
    num_classes = 10

    feat_mean = np.mean(X_train, axis=0, keepdims=True).astype(np.float32)
    feat_std = np.maximum(np.std(X_train, axis=0, keepdims=True), 1e-4).astype(np.float32)
    X_tr_norm = (X_train - feat_mean) / feat_std
    X_va_norm = (X_val - feat_mean) / feat_std if len(X_val) > 0 else X_val

    # Inverse class frequency + domain importance weights
    counts = np.bincount(y_train, minlength=num_classes).astype(np.float32)
    class_w = np.where(counts > 0, float(n_samples) / (num_classes * np.maximum(counts, 1.0)), 1.0)
    class_w = np.clip(class_w, 0.4, 3.0)

    dom_map = {
        DOMAIN_NEWSPAPER: newspaper_weight,
        DOMAIN_LEXSKI_PHOTO: photo_weight,
        DOMAIN_LEXSKI_SCREEN: 1.0,
        DOMAIN_SYNTHETIC: 1.0,
    }
    dom_w = np.array([dom_map.get(int(d), 1.0) for d in d_train], dtype=np.float32)
    sample_weights = class_w[y_train] * dom_w
    sample_weights /= float(np.mean(sample_weights))

    # He initialization for 1044 -> 256 -> 128 -> 10
    h1_dim, h2_dim = 256, 128
    params: Dict[str, np.ndarray] = {
        "W1": (rng.normal(0.0, np.sqrt(2.0 / feat_dim), (feat_dim, h1_dim))).astype(np.float32),
        "b1": np.zeros((1, h1_dim), dtype=np.float32),
        "W2": (rng.normal(0.0, np.sqrt(2.0 / h1_dim), (h1_dim, h2_dim))).astype(np.float32),
        "b2": np.zeros((1, h2_dim), dtype=np.float32),
        "W3": (rng.normal(0.0, np.sqrt(2.0 / h2_dim), (h2_dim, num_classes))).astype(np.float32),
        "b3": np.zeros((1, num_classes), dtype=np.float32),
    }

    m_state = {k: np.zeros_like(v) for k, v in params.items()}
    v_state = {k: np.zeros_like(v) for k, v in params.items()}
    beta1, beta2, eps, wd = 0.9, 0.999, 1e-8, 1e-4
    step_t = 0

    best_val_acc = -1.0
    best_val_loss = 1e9
    best_weights: Optional[Dict[str, np.ndarray]] = None

    keep1, keep2 = 0.80, 0.85

    for ep in range(1, epochs + 1):
        perm = rng.permutation(n_samples)
        # Cosine learning rate schedule with 3-epoch linear warmup
        if ep <= 3:
            cur_lr = lr * (ep / 3.0)
        else:
            progress = (ep - 3) / float(max(1, epochs - 3))
            cur_lr = lr * (0.05 + 0.95 * 0.5 * (1.0 + np.cos(np.pi * progress)))

        epoch_losses: List[float] = []
        for start in range(0, n_samples, batch_size):
            idx = perm[start : start + batch_size]
            xb = X_tr_norm[idx]
            # Subtle normalized feature jittering for regularization
            xb = xb + rng.normal(0.0, 0.04, xb.shape).astype(np.float32)
            yb = y_train[idx]
            wb = sample_weights[idx]
            bs = len(idx)

            # Forward
            z1 = xb @ params["W1"] + params["b1"]
            r1 = z1 > 0.0
            a1 = z1 * r1
            mask1 = (rng.random(a1.shape) < keep1).astype(np.float32) / keep1
            a1_drop = a1 * mask1

            z2 = a1_drop @ params["W2"] + params["b2"]
            r2 = z2 > 0.0
            a2 = z2 * r2
            mask2 = (rng.random(a2.shape) < keep2).astype(np.float32) / keep2
            a2_drop = a2 * mask2

            logits = a2_drop @ params["W3"] + params["b3"]
            probs = _softmax(logits)

            # Weighted cross-entropy
            nll = -np.log(probs[np.arange(bs), yb] + 1e-8)
            loss = float(np.mean(wb * nll))
            epoch_losses.append(loss)

            # Backward
            dlogits = probs.copy()
            dlogits[np.arange(bs), yb] -= 1.0
            dlogits *= (wb[:, None] / float(bs))

            grads: Dict[str, np.ndarray] = {}
            grads["W3"] = a2_drop.T @ dlogits
            grads["b3"] = np.sum(dlogits, axis=0, keepdims=True)

            da2 = (dlogits @ params["W3"].T) * mask2 * r2
            grads["W2"] = a1_drop.T @ da2
            grads["b2"] = np.sum(da2, axis=0, keepdims=True)

            da1 = (da2 @ params["W2"].T) * mask1 * r1
            grads["W1"] = xb.T @ da1
            grads["b1"] = np.sum(da1, axis=0, keepdims=True)

            step_t += 1
            for k, p in params.items():
                if k.startswith("W"):
                    p *= (1.0 - cur_lr * wd)
                m_state[k] = beta1 * m_state[k] + (1.0 - beta1) * grads[k]
                v_state[k] = beta2 * v_state[k] + (1.0 - beta2) * (grads[k] ** 2)
                m_hat = m_state[k] / (1.0 - beta1 ** step_t)
                v_hat = v_state[k] / (1.0 - beta2 ** step_t)
                p -= cur_lr * m_hat / (np.sqrt(v_hat) + eps)

        # Evaluate train & val
        snap = {**params, "feat_mean": np.zeros_like(feat_mean), "feat_std": np.ones_like(feat_std)}
        tr_acc, _ = _eval_mlp(snap, X_tr_norm, y_train)
        va_acc, va_loss = _eval_mlp(snap, X_va_norm, y_val) if len(y_val) > 0 else (tr_acc, float(np.mean(epoch_losses)))

        improved = va_acc > best_val_acc or (abs(va_acc - best_val_acc) < 1e-4 and va_loss < best_val_loss)
        if improved:
            best_val_acc = va_acc
            best_val_loss = va_loss
            best_weights = {
                **{k: v.copy() for k, v in params.items()},
                "feat_mean": feat_mean.copy(),
                "feat_std": feat_std.copy(),
            }

        if ep == 1 or ep % 5 == 0 or ep == epochs:
            print(
                f"Epoch {ep:02d}/{epochs:02d} | lr={cur_lr:.5f} | loss={np.mean(epoch_losses):.4f} "
                f"| train_acc={100*tr_acc:.2f}% | val_acc={100*va_acc:.2f}% | best_val={100*best_val_acc:.2f}%"
            )

    assert best_weights is not None
    return best_weights


def benchmark_newspaper_test_end_to_end(model_path: str) -> None:
    """Compare baseline template bank vs trained neural model on all 40 held-out newspaper test images."""
    test_dir = os.path.join(PACKAGE_DIR, "samples", "sudoku_newspaper_test")
    jpgs = sorted(glob.glob(os.path.join(test_dir, "*.jpg")))
    if not jpgs:
        print("No newspaper test images found.")
        return

    base_ocr = KillerSudokuOCR(use_neural_model=False)
    trained_clf = TrainedDigitClassifier(model_path)

    boards_ok = 0
    total_cells = 0
    total_gt_digits = 0
    base_cell_ok = 0
    base_digit_ok = 0
    mlp_cell_ok = 0
    mlp_digit_ok = 0

    for jpg in jpgs:
        gt = parse_newspaper_dat(os.path.splitext(jpg)[0] + ".dat")
        if gt is None:
            continue
        _, cells_9x9, _, _ = extract_killer_sudoku_board(jpg, board_size=900)
        if cells_9x9 is None:
            continue
        boards_ok += 1

        # 1. Baseline Template Bank
        base_pred = base_ocr.read_given_digits(cells_9x9)
        total_cells += 81
        mask = gt > 0
        total_gt_digits += int(np.sum(mask))
        base_cell_ok += int(np.sum(base_pred == gt))
        base_digit_ok += int(np.sum(base_pred[mask] == gt[mask]))

        # 2. Trained Neural Classifier (blended cleanly with template score)
        mlp_pred = np.zeros((9, 9), dtype=np.int32)
        for r in range(9):
            for c in range(9):
                crop = extract_cell_digit_crop(cells_9x9[r, c])
                if crop is None:
                    continue
                res = trained_clf.classify(crop, allow_zero=False)
                mlp_pred[r, c] = res[0] if res is not None else base_ocr.classify_digit(crop, allow_zero=False)

        mlp_cell_ok += int(np.sum(mlp_pred == gt))
        mlp_digit_ok += int(np.sum(mlp_pred[mask] == gt[mask]))

    print("\n=== END-TO-END NEWSPAPER TEST BENCHMARK (40 HELD-OUT IMAGES) ===")
    print(f"Boards extracted: {boards_ok}/{len(jpgs)} ({100*boards_ok/len(jpgs):.1f}%)")
    if total_gt_digits > 0:
        print(
            f"Baseline Template OCR : digits={base_digit_ok}/{total_gt_digits} ({100*base_digit_ok/total_gt_digits:.2f}%), "
            f"all_cells={base_cell_ok}/{total_cells} ({100*base_cell_ok/total_cells:.2f}%)"
        )
        print(
            f"Trained Neural OCR    : digits={mlp_digit_ok}/{total_gt_digits} ({100*mlp_digit_ok/total_gt_digits:.2f}%), "
            f"all_cells={mlp_cell_ok}/{total_cells} ({100*mlp_cell_ok/total_cells:.2f}%)"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Train combined Newspaper + Lexski + Synthetic Digit OCR model.")
    parser.add_argument("--dataset", default=os.path.join(DEFAULT_CACHE_DIR, "ocr_dataset.npz"), help="Path to prepared .npz dataset")
    parser.add_argument("--model-out", default=DEFAULT_MODEL_PATH, help="Output path for trained model weights (.npz)")
    parser.add_argument("--epochs", type=int, default=45, help="Training epochs")
    parser.add_argument("--batch-size", type=int, default=128, help="Mini-batch size")
    parser.add_argument("--lr", type=float, default=1.5e-3, help="Peak learning rate")
    parser.add_argument("--newspaper-weight", type=float, default=4.0, help="Loss weight multiplier for real newspaper samples")
    parser.add_argument("--photo-weight", type=float, default=2.5, help="Loss weight multiplier for tilted Lexski camera photos")
    parser.add_argument("--news-aug-copies", type=int, default=2, help="Extra augmented pixel-shifted copies per newspaper/photo sample")
    parser.add_argument("--max-hf-train", type=int, default=400, help="Max Lexski train images (if building dataset)")
    parser.add_argument("--max-hf-val", type=int, default=120, help="Max Lexski val images (if building dataset)")
    parser.add_argument("--max-hf-test", type=int, default=120, help="Max Lexski test images (if building dataset)")
    parser.add_argument("--skip-hf", action="store_true", help="Skip Hugging Face download when building dataset")
    parser.add_argument("--rebuild-data", action="store_true", help="Force re-building dataset cache before training")
    parser.add_argument("--no-benchmark", action="store_true", help="Skip final 40-image end-to-end newspaper benchmark")
    args = parser.parse_args()

    t_start = time.perf_counter()
    if args.rebuild_data or not os.path.exists(args.dataset):
        prepare_dataset(
            output_path=args.dataset,
            cache_dir=os.path.dirname(args.dataset),
            max_hf_train=args.max_hf_train,
            max_hf_val=args.max_hf_val,
            max_hf_test=args.max_hf_test,
            skip_hf=args.skip_hf,
        )

    print(f"\nLoading dataset from {args.dataset} ...")
    with np.load(args.dataset) as data:
        tr_patches = data["train_patches"]
        tr_labels = data["train_labels"]
        tr_domains = data["train_domains"]
        va_patches = data["val_patches"]
        va_labels = data["val_labels"]
        te_lex_patches = data["test_lexski_patches"]
        te_lex_labels = data["test_lexski_labels"]
        te_lex_domains = data["test_lexski_domains"]
        te_news_patches = data["test_news_patches"]
        te_news_labels = data["test_news_labels"]

    # Augment real camera/newspaper domain patches to improve invariance to blur & crop jitter
    aug_patches: List[np.ndarray] = []
    aug_labels: List[int] = []
    aug_domains: List[int] = []
    aug_rng = np.random.default_rng(777)
    if args.news_aug_copies > 0:
        for p, y, d in zip(tr_patches, tr_labels, tr_domains):
            if d in (DOMAIN_NEWSPAPER, DOMAIN_LEXSKI_PHOTO):
                for _ in range(args.news_aug_copies):
                    aug_patches.append(_augment_binary_patch(p, aug_rng))
                    aug_labels.append(int(y))
                    aug_domains.append(int(d))

    if aug_patches:
        all_tr_patches = np.concatenate([tr_patches, np.stack(aug_patches)], axis=0)
        all_tr_labels = np.concatenate([tr_labels, np.array(aug_labels, dtype=np.int32)], axis=0)
        all_tr_domains = np.concatenate([tr_domains, np.array(aug_domains, dtype=np.int32)], axis=0)
    else:
        all_tr_patches, all_tr_labels, all_tr_domains = tr_patches, tr_labels, tr_domains

    print("Domain counts in training set:")
    for dom_id, dom_name in DOMAIN_NAMES.items():
        cnt = int(np.sum(all_tr_domains == dom_id))
        if cnt > 0:
            print(f"  - {dom_name:14s}: {cnt} samples")

    print("Extracting 1044-dim HOG + structural feature vectors...")
    X_tr = _extract_feature_matrix(all_tr_patches)
    X_va = _extract_feature_matrix(va_patches)

    best_weights = train_mlp(
        X_tr,
        all_tr_labels,
        all_tr_domains,
        X_va,
        va_labels,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        newspaper_weight=args.newspaper_weight,
        photo_weight=args.photo_weight,
    )

    os.makedirs(os.path.dirname(args.model_out), exist_ok=True)
    np.savez_compressed(args.model_out, **best_weights)
    print(f"\nSaved trained OCR model -> {args.model_out}")

    # Standalone held-out patch evaluations
    if len(te_news_labels) > 0:
        X_te_news = _extract_feature_matrix(te_news_patches)
        acc_n, loss_n = _eval_mlp(best_weights, X_te_news, te_news_labels)
        print(f"Held-out Newspaper Test Patch Accuracy : {100*acc_n:.2f}% ({len(te_news_labels)} digits, loss={loss_n:.4f})")

    if len(te_lex_labels) > 0:
        X_te_lex = _extract_feature_matrix(te_lex_patches)
        acc_l, _ = _eval_mlp(best_weights, X_te_lex, te_lex_labels)
        photo_mask = te_lex_domains == DOMAIN_LEXSKI_PHOTO
        msg = f"Held-out Lexski Test Patch Accuracy    : {100*acc_l:.2f}% ({len(te_lex_labels)} digits)"
        if np.any(photo_mask):
            acc_lp, _ = _eval_mlp(best_weights, X_te_lex[photo_mask], te_lex_labels[photo_mask])
            msg += f" | tilted-photo subset: {100*acc_lp:.2f}% ({int(np.sum(photo_mask))} digits)"
        print(msg)

    if not args.no_benchmark:
        benchmark_newspaper_test_end_to_end(args.model_out)

    print(f"\nDone in {time.perf_counter() - t_start:.1f}s.")


if __name__ == "__main__":
    main()
