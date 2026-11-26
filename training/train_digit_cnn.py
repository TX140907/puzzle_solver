"""
PyTorch 28x28 Soft-Grayscale Digit CNN Trainer + Warm-Start + Real Fine-Tune + ONNX Export.

Trains a compact ConvNet (~150K params) on aspect-normalized 28x28 soft-grayscale
Nonogram digit crops (`crops_u8`), supports warm-starting from an existing
`nonogram_digit_cnn.pt` weight file, applies Stage 2 fine-tuning on real crops +
1:1 synthetic replay, and exports `nonogram_digit_cnn.onnx` for CPU inference.
"""

import os
import sys
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
PACKAGE_DIR = os.path.dirname(THIS_DIR)
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.digit_cnn import CNN_INPUT_SIZE, NONOGRAM_CNN_ONNX_PATH, prepare_cnn_digit_canvas

NONOGRAM_CNN_PT_PATH = os.path.join(os.path.dirname(NONOGRAM_CNN_ONNX_PATH), "nonogram_digit_cnn.pt")


def build_compact_digit_cnn():
    """Construct `CompactDigitCNN` (~150K params) inside a lazy torch import."""
    import torch.nn as nn

    class CompactDigitCNN(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.features = nn.Sequential(
                nn.Conv2d(1, 32, 3, padding=1, bias=False),
                nn.BatchNorm2d(32),
                nn.ReLU(inplace=True),
                nn.Conv2d(32, 48, 3, padding=1, bias=False),
                nn.BatchNorm2d(48),
                nn.ReLU(inplace=True),
                nn.MaxPool2d(2, 2),  # 14x14
                nn.Conv2d(48, 64, 3, padding=1, bias=False),
                nn.BatchNorm2d(64),
                nn.ReLU(inplace=True),
                nn.MaxPool2d(2, 2),  # 7x7
                nn.Conv2d(64, 128, 3, padding=1, bias=False),
                nn.BatchNorm2d(128),
                nn.ReLU(inplace=True),
                nn.AdaptiveAvgPool2d((1, 1)),
            )
            self.classifier = nn.Sequential(
                nn.Flatten(),
                nn.Dropout(0.20),
                nn.Linear(128, 10),
            )

        def forward(self, x):
            return self.classifier(self.features(x))

    return CompactDigitCNN()


def _augment_u8_for_cnn(crops_u8: List[np.ndarray], labels: List[int], copies: int, rng: np.random.Generator) -> Tuple[np.ndarray, np.ndarray]:
    """Augment real 28x28 digit crops (shift, scale, rotation, morph thickness, contrast jitter, optional border)."""
    out_x: List[np.ndarray] = []
    out_y: List[int] = []
    k2 = np.ones((2, 2), np.uint8)
    for c, lbl in zip(crops_u8, labels):
        c28 = prepare_cnn_digit_canvas(c, CNN_INPUT_SIZE)
        if c28 is None:
            continue
        out_x.append(c28)
        out_y.append(int(lbl))
        for _ in range(copies):
            work = c28.copy()
            r_op = rng.random()
            if r_op < 0.25:
                work = cv2.dilate(work, k2, iterations=1)
            elif r_op < 0.50:
                work = cv2.erode(work, k2, iterations=1)
            dx = int(rng.integers(-2, 3))
            dy = int(rng.integers(-2, 3))
            ang = float(rng.uniform(-6.0, 6.0))
            M = cv2.getRotationMatrix2D((14.0, 14.0), ang, float(rng.uniform(0.90, 1.10)))
            M[0, 2] += dx
            M[1, 2] += dy
            work = cv2.warpAffine(work, M, (CNN_INPUT_SIZE, CNN_INPUT_SIZE), borderValue=0)
            if rng.random() < 0.25:
                work = cv2.GaussianBlur(work, (3, 3), float(rng.uniform(0.35, 0.70)))
            if rng.random() < 0.40:
                work = np.clip(work.astype(np.float32) * float(rng.uniform(0.72, 1.18)), 0, 255).astype(np.uint8)
            out_x.append(work)
            out_y.append(int(lbl))
    if not out_x:
        return np.zeros((0, CNN_INPUT_SIZE, CNN_INPUT_SIZE), dtype=np.uint8), np.zeros((0,), dtype=np.int64)
    return np.stack(out_x, axis=0), np.array(out_y, dtype=np.int64)


def train_digit_cnn(
    synth_dir: str,
    real_crops_u8: Optional[List[np.ndarray]] = None,
    real_labels: Optional[List[int]] = None,
    init_weights_path: Optional[str] = None,
    pt_out: str = NONOGRAM_CNN_PT_PATH,
    onnx_out: str = NONOGRAM_CNN_ONNX_PATH,
    epochs: int = 35,
    batch_size: int = 256,
    lr: float = 1.5e-3,
    patience: int = 10,
    seed: int = 42,
    log_cb: Optional[Callable[[str], None]] = print,
) -> Dict[str, Any]:
    """
    2-Stage Pretrain -> Real Fine-Tune for `CompactDigitCNN`, supporting `.pt` warm-start
    and ONNX export.
    """
    import torch
    import torch.nn as nn
    from torch.utils.data import DataLoader, TensorDataset

    def _log(msg: str) -> None:
        if log_cb:
            log_cb(msg)

    tr_npz = os.path.join(synth_dir, "train", "synth_crops.npz")
    te_npz = os.path.join(synth_dir, "test", "synth_crops.npz")
    if not os.path.isfile(tr_npz):
        raise FileNotFoundError(f"Missing synth train dataset: {tr_npz}")

    with np.load(tr_npz) as sd:
        if "crops_u8" not in sd:
            raise KeyError(f"{tr_npz} missing `crops_u8` array (regenerate synth dataset).")
        syn_u8 = sd["crops_u8"]
        syn_y = sd["labels"].astype(np.int64)

    X_te_u8 = None
    y_te = None
    if os.path.isfile(te_npz):
        with np.load(te_npz) as td:
            if "crops_u8" in td:
                X_te_u8 = td["crops_u8"]
                y_te = td["labels"].astype(np.int64)

    rng = np.random.default_rng(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    perm = rng.permutation(len(syn_y))
    n_va = max(200, int(round(0.10 * len(syn_y))))
    va_idx, tr_idx = perm[:n_va], perm[n_va:]
    X_tr_u8, y_tr = syn_u8[tr_idx], syn_y[tr_idx]
    X_va_u8, y_va = syn_u8[va_idx], syn_y[va_idx]

    # Prepare augmented real crops if provided (Train split ONLY)
    aug_real_u8, aug_real_y = (
        _augment_u8_for_cnn(real_crops_u8 or [], real_labels or [], copies=10, rng=rng)
        if real_crops_u8 and len(real_crops_u8) > 0
        else (np.zeros((0, 28, 28), dtype=np.uint8), np.zeros((0,), dtype=np.int64))
    )

    # Stage 1 dataset: synthetic + real crops mixed together
    if len(aug_real_y) > 0:
        X_s1_u8 = np.concatenate([aug_real_u8, X_tr_u8], axis=0)
        y_s1 = np.concatenate([aug_real_y, y_tr], axis=0)
    else:
        X_s1_u8, y_s1 = X_tr_u8, y_tr

    def _to_tensor_x(arr_u8: np.ndarray):
        return torch.from_numpy((arr_u8.astype(np.float32) / 255.0)[:, None, :, :])

    model = build_compact_digit_cnn().to(device)
    eff_lr = float(lr)
    warm_loaded = False
    if init_weights_path and os.path.isfile(init_weights_path):
        try:
            sd_w = torch.load(init_weights_path, map_location=device)
            if isinstance(sd_w, dict) and "state_dict" in sd_w:
                sd_w = sd_w["state_dict"]
            model.load_state_dict(sd_w, strict=True)
            eff_lr = lr * 0.35
            warm_loaded = True
            _log(f"  [Warm-Start] Digit CNN loaded weights from {init_weights_path} (lr={eff_lr:.5f})")
        except Exception as exc:
            _log(f"  [Warm-Start] Digit CNN weights incompatible ({exc}) -> training from scratch.")
    else:
        _log("  [CNN] Training Digit CNN from scratch.")

    def _eval_loader(m, arr_u8: np.ndarray, arr_y: np.ndarray) -> float:
        m.eval()
        correct = 0
        with torch.no_grad():
            for s in range(0, len(arr_y), 512):
                xb = _to_tensor_x(arr_u8[s : s + 512]).to(device)
                preds = m(xb).argmax(dim=1).cpu().numpy()
                correct += int(np.sum(preds == arr_y[s : s + 512]))
        return correct / float(max(1, len(arr_y)))

    def _run_stage(stage_name: str, x_u8: np.ndarray, y_arr: np.ndarray, n_ep: int, s_lr: float, pat: int) -> Tuple[Dict[str, Any], float]:
        import torch.nn.functional as F

        crit = nn.CrossEntropyLoss(label_smoothing=0.04)
        opt = torch.optim.AdamW(model.parameters(), lr=s_lr, weight_decay=1e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, n_ep))
        use_amp = device.type == "cuda"
        scaler = torch.amp.GradScaler("cuda", enabled=use_amp) if hasattr(torch, "amp") else None
        loader = DataLoader(
            TensorDataset(_to_tensor_x(x_u8), torch.from_numpy(y_arr)),
            batch_size=min(batch_size, max(1, len(y_arr))),
            shuffle=True,
            pin_memory=use_amp,
        )

        def _gpu_augment_batch(xb_t):
            bsz, _, hh, ww = xb_t.shape
            # Fast GPU micro-affine jitter (±6 deg, 0.90..1.10 scale, ±2px shift)
            ang = torch.empty(bsz, device=xb_t.device).uniform_(-0.105, 0.105)
            sc = torch.empty(bsz, device=xb_t.device).uniform_(0.90, 1.10)
            tx = torch.empty(bsz, device=xb_t.device).uniform_(-2.0 / ww * 2.0, 2.0 / ww * 2.0)
            ty = torch.empty(bsz, device=xb_t.device).uniform_(-2.0 / hh * 2.0, 2.0 / hh * 2.0)
            cos_a = torch.cos(ang) / sc
            sin_a = torch.sin(ang) / sc
            theta = torch.zeros((bsz, 2, 3), device=xb_t.device, dtype=xb_t.dtype)
            theta[:, 0, 0] = cos_a
            theta[:, 0, 1] = -sin_a
            theta[:, 0, 2] = tx
            theta[:, 1, 0] = sin_a
            theta[:, 1, 1] = cos_a
            theta[:, 1, 2] = ty
            grid = F.affine_grid(theta, xb_t.size(), align_corners=False)
            out = F.grid_sample(xb_t, grid, mode="bilinear", padding_mode="zeros", align_corners=False)
            # Contrast / gamma / gentle noise jitter
            gain = torch.empty((bsz, 1, 1, 1), device=xb_t.device, dtype=xb_t.dtype).uniform_(0.78, 1.22)
            out = (out * gain).clamp(0.0, 1.0)
            if torch.rand((), device=xb_t.device) < 0.35:
                out = (out + torch.randn_like(out) * 0.025).clamp(0.0, 1.0)
            return out

        best_va = -1.0
        best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        no_imp = 0
        for ep in range(1, n_ep + 1):
            model.train()
            tot_loss = 0.0
            for xb, yb in loader:
                xb, yb = xb.to(device, non_blocking=True), yb.to(device, non_blocking=True)
                if torch.rand((), device=xb.device) < 0.70:
                    xb = _gpu_augment_batch(xb)
                opt.zero_grad(set_to_none=True)
                if scaler is not None and use_amp:
                    with torch.amp.autocast("cuda", enabled=True):
                        out = model(xb)
                        loss = crit(out.float(), yb)
                    scaler.scale(loss).backward()
                    scaler.step(opt)
                    scaler.update()
                else:
                    out = model(xb)
                    loss = crit(out, yb)
                    loss.backward()
                    opt.step()
                tot_loss += float(loss.item()) * len(yb)
            sched.step()
            va_acc = _eval_loader(model, X_va_u8, y_va)
            if va_acc > best_va + 1e-4:
                best_va = va_acc
                best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                no_imp = 0
            else:
                no_imp += 1
            if ep == 1 or ep % 5 == 0 or ep == n_ep:
                _log(
                    f"  [CNN {stage_name}] Epoch {ep:02d}/{n_ep:02d} | loss={tot_loss/max(1,len(y_arr)):.4f} "
                    f"| val_acc={100*va_acc:.2f}% | best={100*best_va:.2f}%"
                )
            if pat > 0 and no_imp >= pat:
                break
        model.load_state_dict(best_state)
        return best_state, best_va

    _log(f"  [CNN] Stage 1 Pretrain (train={len(y_s1)}, real+aug={len(aug_real_y)}, val={len(y_va)}, device={device})")
    best_sd, s1_va = _run_stage("S1", X_s1_u8, y_s1, epochs, eff_lr, patience)

    if len(aug_real_y) >= 20 and len(y_tr) > 0:
        n_rep = min(len(aug_real_y), len(y_tr))
        rep_i = rng.choice(len(y_tr), size=n_rep, replace=False)
        X_s2_u8 = np.concatenate([aug_real_u8, X_tr_u8[rep_i]], axis=0)
        y_s2 = np.concatenate([aug_real_y, y_tr[rep_i]], axis=0)
        s2_ep = min(14, max(6, epochs // 3))
        _log(f"  [CNN] Stage 2 Fine-Tune on Real + 1:1 Replay (n={len(y_s2)}, epochs={s2_ep}, lr={lr*0.25:.5f})")
        s2_sd, s2_va = _run_stage("S2", X_s2_u8, y_s2, s2_ep, lr * 0.25, max(4, patience // 2))
        if s2_va >= s1_va - 0.005:
            best_sd = s2_sd
            model.load_state_dict(best_sd)
            _log(f"  [CNN] Adopted Stage 2 weights (val_acc {100*s1_va:.2f}% -> {100*s2_va:.2f}%).")
        else:
            model.load_state_dict(best_sd)
            _log(f"  [CNN] Kept Stage 1 weights (Stage 2 dropped >0.5%: {100*s2_va:.2f}%).")

    os.makedirs(os.path.dirname(pt_out), exist_ok=True)
    torch.save(best_sd, pt_out)
    _log(f"  Saved Digit CNN PyTorch weights -> {pt_out}")

    test_acc = 0.0
    if X_te_u8 is not None and y_te is not None and len(y_te) > 0:
        test_acc = round(100.0 * _eval_loader(model, X_te_u8, y_te), 2)
        _log(f"  [CNN] Held-Out SynthTest Digit Acc (unseen fonts/boards): {test_acc:.2f}% (n={len(y_te)})")

    onnx_ok = False
    try:
        model_cpu = model.to("cpu").eval()
        dummy = torch.randn(1, 1, CNN_INPUT_SIZE, CNN_INPUT_SIZE, dtype=torch.float32)
        os.makedirs(os.path.dirname(onnx_out), exist_ok=True)
        sidecar = onnx_out + ".data"
        if os.path.isfile(sidecar):
            os.remove(sidecar)
        try:
            torch.onnx.export(
                model_cpu,
                dummy,
                onnx_out,
                opset_version=13,
                input_names=["digit"],
                output_names=["logits"],
                dynamic_axes={"digit": {0: "batch"}, "logits": {0: "batch"}},
                dynamo=False,
            )
        except TypeError:
            torch.onnx.export(
                model_cpu,
                dummy,
                onnx_out,
                opset_version=13,
                input_names=["digit"],
                output_names=["logits"],
                dynamic_axes={"digit": {0: "batch"}, "logits": {0: "batch"}},
            )
        if os.path.isfile(sidecar):
            import onnx
            m_proto = onnx.load(onnx_out, load_external_data=True)
            onnx.save_model(m_proto, onnx_out, save_as_external_data=False)
            os.remove(sidecar)
        onnx_ok = os.path.isfile(onnx_out) and os.path.getsize(onnx_out) > 100_000
        _log(f"  Exported single-file Digit CNN ONNX -> {onnx_out} ({os.path.getsize(onnx_out)/1024:.1f} KB)")
    except Exception as exc:
        _log(f"  [Warn] Digit CNN ONNX export failed ({exc}).")

    return {
        "cnn_val_acc": round(100.0 * s1_va, 2),
        "cnn_test_digit_acc": test_acc,
        "cnn_warm_started": warm_loaded,
        "cnn_onnx_exported": onnx_ok,
    }
