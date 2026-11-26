"""
PyTorch 3-Region Nonogram Layout UNet Trainer + Warm-Start + ONNX Export.

Trains a compact 4-stage UNet (~320K params) on 256x256 letterboxed Nonogram boards
to predict 3 pixel heatmaps: `[play_grid, row_clues, col_clues]`.
Supports:
  - Synthetic full-board layouts (`layout_manifest.json` + optional on-the-fly rendering)
  - Real puzzle layouts auto-harvested with `expected_dims` (strictly Train split only)
  - Warm-start from an existing `nonogram_layout.pt` dropped into Colab or Drive
  - Exporting `nonogram_layout.onnx` (opset 13) for CPU inference via onnxruntime
"""

import json
import os
import sys
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
PACKAGE_DIR = os.path.dirname(THIS_DIR)
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.layout_detector import (
    LAYOUT_INPUT_SIZE,
    NONOGRAM_LAYOUT_ONNX_PATH,
    decode_inverted_l_boxes,
    letterbox_rgb,
)
from training.generate_nonogram_dataset import discover_digit_fonts, render_synthetic_puzzle

NONOGRAM_LAYOUT_PT_PATH = os.path.join(os.path.dirname(NONOGRAM_LAYOUT_ONNX_PATH), "nonogram_layout.pt")


def _encode_layout_sample(
    bgr: np.ndarray,
    grid_box: Tuple[int, int, int, int],
    row_box: Tuple[int, int, int, int],
    col_box: Tuple[int, int, int, int],
    size: int = LAYOUT_INPUT_SIZE,
) -> Tuple[np.ndarray, np.ndarray]:
    """Letterbox `bgr` to `(3, size, size)` float32 + `(3, size, size)` float32 binary masks."""
    canvas, scale, pad_x, pad_y = letterbox_rgb(bgr, size=size)
    masks = np.zeros((3, size, size), dtype=np.float32)

    def _draw_rect(ch: int, box: Tuple[int, int, int, int]) -> None:
        x0 = max(0, min(size - 1, int(round(box[0] * scale + pad_x))))
        y0 = max(0, min(size - 1, int(round(box[1] * scale + pad_y))))
        x1 = max(x0 + 1, min(size, int(round(box[2] * scale + pad_x))))
        y1 = max(y0 + 1, min(size, int(round(box[3] * scale + pad_y))))
        masks[ch, y0:y1, x0:x1] = 1.0

    _draw_rect(0, grid_box)
    _draw_rect(1, row_box)
    _draw_rect(2, col_box)
    img_chw = (canvas.astype(np.float32) / 255.0).transpose(2, 0, 1)
    return img_chw, masks


def _random_safe_crop(
    bgr: np.ndarray,
    grid_box: Tuple[int, int, int, int],
    row_box: Tuple[int, int, int, int],
    col_box: Tuple[int, int, int, int],
    rng: np.random.Generator,
) -> Tuple[np.ndarray, Tuple[int, int, int, int], Tuple[int, int, int, int], Tuple[int, int, int, int]]:
    """Crop randomly in the margin around the union of the 3 puzzle boxes without cutting clues."""
    h, w = bgr.shape[:2]
    ux0 = min(grid_box[0], row_box[0], col_box[0])
    uy0 = min(grid_box[1], row_box[1], col_box[1])
    ux1 = max(grid_box[2], row_box[2], col_box[2])
    uy1 = max(grid_box[3], row_box[3], col_box[3])
    nx0 = int(rng.integers(0, max(1, ux0 + 1))) if ux0 > 4 else 0
    ny0 = int(rng.integers(0, max(1, uy0 + 1))) if uy0 > 4 else 0
    nx1 = int(rng.integers(ux1, w + 1)) if w - ux1 > 4 else w
    ny1 = int(rng.integers(uy1, h + 1)) if h - uy1 > 4 else h
    cropped = bgr[ny0:ny1, nx0:nx1].copy()

    def _shift(b: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
        return (b[0] - nx0, b[1] - ny0, b[2] - nx0, b[3] - ny0)

    return cropped, _shift(grid_box), _shift(row_box), _shift(col_box)


def build_compact_layout_unet():
    """Construct `CompactLayoutUNet` inside a lazy torch import."""
    import torch
    import torch.nn as nn

    class _ConvBlock(nn.Module):
        def __init__(self, c_in: int, c_out: int) -> None:
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv2d(c_in, c_out, 3, padding=1, bias=False),
                nn.BatchNorm2d(c_out),
                nn.ReLU(inplace=True),
                nn.Conv2d(c_out, c_out, 3, padding=1, bias=False),
                nn.BatchNorm2d(c_out),
                nn.ReLU(inplace=True),
            )

        def forward(self, x):
            return self.net(x)

    class CompactLayoutUNet(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.enc1 = _ConvBlock(3, 24)
            self.enc2 = _ConvBlock(24, 48)
            self.enc3 = _ConvBlock(48, 96)
            self.bottleneck = _ConvBlock(96, 128)
            self.pool = nn.MaxPool2d(2, 2)
            self.up = nn.Upsample(scale_factor=2, mode="bilinear", align_corners=False)
            self.dec3 = _ConvBlock(128 + 96, 64)
            self.dec2 = _ConvBlock(64 + 48, 32)
            self.dec1 = _ConvBlock(32 + 24, 24)
            self.head = nn.Conv2d(24, 3, kernel_size=1)

        def forward(self, x):
            e1 = self.enc1(x)
            e2 = self.enc2(self.pool(e1))
            e3 = self.enc3(self.pool(e2))
            b = self.bottleneck(self.pool(e3))
            d3 = self.dec3(torch.cat([self.up(b), e3], dim=1))
            d2 = self.dec2(torch.cat([self.up(d3), e2], dim=1))
            d1 = self.dec1(torch.cat([self.up(d2), e1], dim=1))
            return self.head(d1)

    return CompactLayoutUNet()


def train_layout_detector(
    synth_dir: Optional[str] = None,
    real_layout_samples: Optional[List[Tuple[np.ndarray, Dict[str, Tuple[int, int, int, int]]]]] = None,
    init_weights_path: Optional[str] = None,
    pt_out: str = NONOGRAM_LAYOUT_PT_PATH,
    onnx_out: str = NONOGRAM_LAYOUT_ONNX_PATH,
    epochs: int = 35,
    batch_size: int = 24,
    lr: float = 1.5e-3,
    min_synth_boards: int = 1600,
    max_dim: int = 45,
    seed: int = 42,
    log_cb: Optional[Callable[[str], None]] = print,
) -> Dict[str, Any]:
    """
    Train or warm-start the 3-region Nonogram Layout UNet and export `.pt` + `.onnx`.
    Returns summary metrics dictionary (including val IoU & L-geometry valid rate).
    """
    import torch
    import torch.nn as nn
    from torch.utils.data import DataLoader, TensorDataset

    def _log(msg: str) -> None:
        if log_cb:
            log_cb(msg)

    rng = np.random.default_rng(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    imgs_list: List[np.ndarray] = []
    masks_list: List[np.ndarray] = []

    # 1. Load saved PNGs + layout_manifest.json from synth/train (and synth/test kept separate)
    val_imgs: List[np.ndarray] = []
    val_masks: List[np.ndarray] = []
    val_meta: List[Tuple[int, int, int, int, Tuple[int, int, int, int]]] = []

    if synth_dir:
        for split_name, target_img_list, target_msk_list in (
            ("train", imgs_list, masks_list),
            ("test", val_imgs, val_masks),
        ):
            split_dir = os.path.join(synth_dir, split_name)
            manifest_path = os.path.join(split_dir, "layout_manifest.json")
            if os.path.isfile(manifest_path):
                with open(manifest_path, "r", encoding="utf-8") as lf:
                    entries = json.load(lf)
                if split_name == "test":
                    entries = entries[: min(len(entries), 160)]
                for rec in entries:
                    fp = os.path.join(split_dir, str(rec["file"]))
                    bgr = cv2.imread(fp)
                    if bgr is None:
                        continue
                    gb = tuple(int(v) for v in rec["grid_box"])
                    rb = tuple(int(v) for v in rec["row_box"])
                    cb = tuple(int(v) for v in rec["col_box"])
                    if split_name == "train" and rng.random() < 0.50:
                        bgr, gb, rb, cb = _random_safe_crop(bgr, gb, rb, cb, rng)
                    im_t, m_t = _encode_layout_sample(bgr, gb, rb, cb, LAYOUT_INPUT_SIZE)
                    target_img_list.append(im_t)
                    target_msk_list.append(m_t)
                    if split_name == "test":
                        _, sc, px, py = letterbox_rgb(bgr, LAYOUT_INPUT_SIZE)
                        val_meta.append((bgr.shape[1], bgr.shape[0], px, py, gb))

    # 2. Top-up synthetic cluttered layouts in RAM up to `min_synth_boards`
    n_needed = max(0, min_synth_boards - len(imgs_list))
    if n_needed > 0:
        fonts = discover_digit_fonts()
        if fonts and len(fonts) >= 5:
            rng_f = np.random.default_rng(2026)
            perm_f = rng_f.permutation(len(fonts))
            fonts = [fonts[int(i)] for i in perm_f]
            n_test_fonts = max(1, int(round(0.20 * len(fonts))))
            fonts = fonts[n_test_fonts:]
        _log(f"  [Layout] Rendering {n_needed} extra multi-game cluttered boards for UNet training...")
        for _ in range(n_needed):
            item = render_synthetic_puzzle(rng, fonts, max_dim=max_dim)
            lay = item["layout"]
            im_t, m_t = _encode_layout_sample(
                item["image"],
                tuple(lay["grid_box"]),
                tuple(lay["row_box"]),
                tuple(lay["col_box"]),
                LAYOUT_INPUT_SIZE,
            )
            imgs_list.append(im_t)
            masks_list.append(m_t)

    # 3. Oversample real Train layouts (from Drive + samples/nonogram, zero HeldOut leakage)
    n_real_added = 0
    if real_layout_samples:
        for bgr, linfo in real_layout_samples:
            gb = tuple(linfo["grid_box"])
            rb = tuple(linfo["row_box"])
            cb = tuple(linfo["col_box"])
            # Include original framing + 3 safe margin/brightness augmentations
            im_t, m_t = _encode_layout_sample(bgr, gb, rb, cb, LAYOUT_INPUT_SIZE)
            imgs_list.append(im_t)
            masks_list.append(m_t)
            n_real_added += 1
            for _ in range(3):
                aug_bgr, agb, arb, acb = _random_safe_crop(bgr, gb, rb, cb, rng)
                alpha = float(rng.uniform(0.88, 1.12))
                beta = float(rng.uniform(-12.0, 12.0))
                aug_bgr = np.clip(aug_bgr.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)
                im_a, m_a = _encode_layout_sample(aug_bgr, agb, arb, acb, LAYOUT_INPUT_SIZE)
                imgs_list.append(im_a)
                masks_list.append(m_a)
                n_real_added += 1

    # Carve validation split if synth/test manifest wasn't populated
    X_all = np.stack(imgs_list, axis=0)
    Y_all = np.stack(masks_list, axis=0)
    if val_imgs:
        X_tr, Y_tr = X_all, Y_all
        X_va = np.stack(val_imgs, axis=0)
        Y_va = np.stack(val_masks, axis=0)
    else:
        perm = rng.permutation(len(X_all))
        n_va = max(16, int(round(0.10 * len(X_all))))
        X_va, Y_va = X_all[perm[:n_va]], Y_all[perm[:n_va]]
        X_tr, Y_tr = X_all[perm[n_va:]], Y_all[perm[n_va:]]

    _log(f"  [Layout] Train={len(X_tr)} boards (real+aug={n_real_added}), Val={len(X_va)} boards | device={device}")

    model = build_compact_layout_unet().to(device)
    eff_lr = float(lr)
    warm_loaded = False
    if init_weights_path and os.path.isfile(init_weights_path):
        try:
            sd = torch.load(init_weights_path, map_location=device)
            if isinstance(sd, dict) and "state_dict" in sd:
                sd = sd["state_dict"]
            model.load_state_dict(sd, strict=True)
            eff_lr = lr * 0.35
            warm_loaded = True
            _log(f"  [Warm-Start] Layout UNet loaded weights from {init_weights_path} (lr={eff_lr:.5f})")
        except Exception as exc:
            _log(f"  [Warm-Start] Layout weights incompatible ({exc}) -> training from scratch.")
    else:
        _log("  [Layout] Training Layout UNet from scratch.")

    bce = nn.BCEWithLogitsLoss(reduction="none")
    chan_weights = torch.tensor([1.0, 1.35, 1.35], dtype=torch.float32, device=device).view(1, 3, 1, 1)

    def _loss_fn(logits, targets):
        p = torch.sigmoid(logits)
        inter = (p * targets).sum(dim=(0, 2, 3))
        union = p.sum(dim=(0, 2, 3)) + targets.sum(dim=(0, 2, 3)) + 1e-5
        cw = chan_weights.view(3)
        dice_per_c = 1.0 - (2.0 * inter + 1e-5) / union
        dice_loss = (dice_per_c * cw).sum() / cw.sum()
        bce_loss = (bce(logits, targets) * chan_weights).mean()
        return 0.50 * bce_loss + 0.50 * dice_loss

    use_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp) if hasattr(torch, "amp") else None

    def _augment_layout_batch(xb_t):
        bsz = xb_t.shape[0]
        # Moderate brightness/contrast/gamma jitter (preserves faint col_clues top edges)
        gain = torch.empty((bsz, 3, 1, 1), device=xb_t.device, dtype=xb_t.dtype).uniform_(0.85, 1.18)
        bias = torch.empty((bsz, 1, 1, 1), device=xb_t.device, dtype=xb_t.dtype).uniform_(-0.08, 0.08)
        gamma = torch.empty((bsz, 1, 1, 1), device=xb_t.device, dtype=xb_t.dtype).uniform_(0.86, 1.16)
        out = xb_t.clamp(1e-4, 1.0).pow(gamma) * gain + bias
        if torch.rand((), device=xb_t.device) < 0.35:
            out = out + torch.randn_like(out) * float(rng.uniform(0.006, 0.020))
        return out.clamp(0.0, 1.0)

    opt = torch.optim.AdamW(model.parameters(), lr=eff_lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs))
    tr_loader = DataLoader(
        TensorDataset(torch.from_numpy(X_tr), torch.from_numpy(Y_tr)),
        batch_size=min(batch_size, max(1, len(X_tr))),
        shuffle=True,
        pin_memory=use_amp,
    )

    best_iou = -1.0
    best_sd = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    for ep in range(1, epochs + 1):
        model.train()
        tot_loss = 0.0
        for xb, yb in tr_loader:
            xb, yb = xb.to(device, non_blocking=True), yb.to(device, non_blocking=True)
            xb = _augment_layout_batch(xb)
            opt.zero_grad(set_to_none=True)
            if scaler is not None and use_amp:
                with torch.amp.autocast("cuda", enabled=True):
                    logits = model(xb)
                    loss = _loss_fn(logits.float(), yb)
                scaler.scale(loss).backward()
                scaler.step(opt)
                scaler.update()
            else:
                logits = model(xb)
                loss = _loss_fn(logits, yb)
                loss.backward()
                opt.step()
            tot_loss += float(loss.item()) * len(xb)
        sched.step()

        model.eval()
        with torch.no_grad():
            va_preds = []
            for s in range(0, len(X_va), 32):
                xb = torch.from_numpy(X_va[s : s + 32]).to(device)
                va_preds.append(torch.sigmoid(model(xb)).cpu().numpy())
            va_p = np.concatenate(va_preds, axis=0)
            pred_bin = va_p >= 0.45
            tgt_bin = Y_va >= 0.5
            inter = np.logical_and(pred_bin, tgt_bin).sum(axis=(0, 2, 3))
            uni = np.logical_or(pred_bin, tgt_bin).sum(axis=(0, 2, 3))
            mean_iou = float(np.mean(inter / np.maximum(1, uni)))

        if mean_iou > best_iou:
            best_iou = mean_iou
            best_sd = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        if ep == 1 or ep % 5 == 0 or ep == epochs:
            _log(
                f"  [Layout] Epoch {ep:02d}/{epochs:02d} | loss={tot_loss/max(1,len(X_tr)):.4f} "
                f"| val_mIoU={100*mean_iou:.2f}% | best={100*best_iou:.2f}%"
            )

    model.load_state_dict(best_sd)
    os.makedirs(os.path.dirname(pt_out), exist_ok=True)
    torch.save(best_sd, pt_out)
    _log(f"  Saved Layout UNet PyTorch weights -> {pt_out}")

    # Evaluate valid Inverted-L box decoding on validation set
    model.eval()
    l_valid = 0
    if val_meta:
        with torch.no_grad():
            for s in range(0, len(X_va), 32):
                xb = torch.from_numpy(X_va[s : s + 32]).to(device)
                probs_b = torch.sigmoid(model(xb)).cpu().numpy()
                for idx_b, p_map in enumerate(probs_b):
                    iw, ih, px, py, _ = val_meta[s + idx_b]
                    sc_v = min(LAYOUT_INPUT_SIZE / float(iw), LAYOUT_INPUT_SIZE / float(ih))
                    if decode_inverted_l_boxes(p_map, sc_v, px, py, iw, ih, thr=0.45) is not None:
                        l_valid += 1

    # Export single self-contained ONNX file (no external `.onnx.data` sidecar)
    onnx_ok = False
    try:
        model_cpu = model.to("cpu").eval()
        dummy = torch.randn(1, 3, LAYOUT_INPUT_SIZE, LAYOUT_INPUT_SIZE, dtype=torch.float32)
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
                input_names=["image"],
                output_names=["logits"],
                dynamic_axes={"image": {0: "batch"}, "logits": {0: "batch"}},
                dynamo=False,
            )
        except TypeError:
            torch.onnx.export(
                model_cpu,
                dummy,
                onnx_out,
                opset_version=13,
                input_names=["image"],
                output_names=["logits"],
                dynamic_axes={"image": {0: "batch"}, "logits": {0: "batch"}},
            )
        if os.path.isfile(sidecar):
            import onnx
            m_proto = onnx.load(onnx_out, load_external_data=True)
            onnx.save_model(m_proto, onnx_out, save_as_external_data=False)
            os.remove(sidecar)
        onnx_ok = os.path.isfile(onnx_out) and os.path.getsize(onnx_out) > 100_000
        _log(f"  Exported single-file Layout ONNX -> {onnx_out} ({os.path.getsize(onnx_out)/1024:.1f} KB)")
    except Exception as exc:
        _log(f"  [Warn] Layout ONNX export failed ({exc}).")

    return {
        "layout_val_miou": round(100.0 * best_iou, 2),
        "layout_l_valid": f"{l_valid}/{len(val_meta)}" if val_meta else "N/A",
        "layout_warm_started": warm_loaded,
        "layout_onnx_exported": onnx_ok,
    }
