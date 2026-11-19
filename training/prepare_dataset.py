import argparse
import glob
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from vision.sudoku_board import extract_killer_sudoku_board, split_cells
from ocr.features import crop_to_active_digit, extract_cell_digit_crop

DOMAIN_NEWSPAPER = 0
DOMAIN_LEXSKI_PHOTO = 1
DOMAIN_LEXSKI_SCREEN = 2
DOMAIN_SYNTHETIC = 3

DOMAIN_NAMES = {
    DOMAIN_NEWSPAPER: "newspaper",
    DOMAIN_LEXSKI_PHOTO: "lexski_photo",
    DOMAIN_LEXSKI_SCREEN: "lexski_screen",
    DOMAIN_SYNTHETIC: "synthetic",
}

HF_BASE_URL = "https://huggingface.co/datasets/Lexski/sudoku-image-recognition/resolve/main/data"
DEFAULT_CACHE_DIR = os.path.join(PACKAGE_DIR, "dataset_cache")


def parse_newspaper_dat(dat_path: str) -> Optional[np.ndarray]:
    """Parse 9x9 Sudoku matrix from a local newspaper .dat annotation file."""
    if not os.path.exists(dat_path):
        return None
    with open(dat_path, "r", encoding="utf-8", errors="ignore") as f:
        lines = [ln.strip() for ln in f.readlines() if ln.strip()]
    if len(lines) < 11:
        return None
    rows: List[List[int]] = []
    for ln in lines[2:11]:
        parts = [int(x) for x in ln.split()]
        if len(parts) != 9:
            return None
        rows.append(parts)
    return np.array(rows, dtype=np.int32)


def _to_patch_28x20(crop_bin: np.ndarray) -> Optional[np.ndarray]:
    sub = crop_to_active_digit(crop_bin)
    if sub is None:
        return None
    resized = cv2.resize(sub, (20, 28), interpolation=cv2.INTER_AREA)
    return (resized > 96).astype(np.uint8) * 255


def collect_newspaper_samples(
    folder_path: str,
) -> Tuple[List[np.ndarray], List[int], List[int], Dict[str, Any]]:
    """Extract digit patches (1..9) from local newspaper photos using board_extractor + .dat labels."""
    patches: List[np.ndarray] = []
    labels: List[int] = []
    domains: List[int] = []

    jpg_paths = sorted(glob.glob(os.path.join(folder_path, "*.jpg")))
    boards_ok = 0
    total_gt_digits = 0
    segmented_digits = 0

    for jpg_path in jpg_paths:
        dat_path = os.path.splitext(jpg_path)[0] + ".dat"
        gt = parse_newspaper_dat(dat_path)
        if gt is None:
            continue

        board_color, cells_9x9, _, _ = extract_killer_sudoku_board(jpg_path, board_size=900)
        if board_color is None or cells_9x9 is None:
            continue
        boards_ok += 1

        for r in range(9):
            for c in range(9):
                val = int(gt[r, c])
                if val <= 0:
                    continue
                total_gt_digits += 1
                crop = extract_cell_digit_crop(cells_9x9[r, c])
                if crop is None:
                    continue
                patch = _to_patch_28x20(crop)
                if patch is None:
                    continue
                segmented_digits += 1
                patches.append(patch)
                labels.append(val)
                domains.append(DOMAIN_NEWSPAPER)

    stats = {
        "total_images": len(jpg_paths),
        "boards_extracted": boards_ok,
        "gt_digits_on_extracted_boards": total_gt_digits,
        "digits_segmented": segmented_digits,
    }
    return patches, labels, domains, stats


def _download_with_cache(url: str, dst_path: str, timeout: int = 20) -> bool:
    if os.path.exists(dst_path) and os.path.getsize(dst_path) > 0:
        return True
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
            with open(dst_path, "wb") as f:
                f.write(data)
            return True
        except (urllib.error.URLError, TimeoutError, OSError):
            if attempt == 1:
                return False
    return False


def collect_lexski_split(
    split: str,
    cache_root: str,
    max_images: int = 300,
    prefer_photos_first: bool = True,
) -> Tuple[List[np.ndarray], List[int], List[int], Dict[str, Any]]:
    """
    Download and extract unambiguous single-digit patches from Lexski/sudoku-image-recognition.
    Uses keypoint perspective warping so tilted book/paper photos are rectified cleanly.
    """
    assert split in ("train", "val", "test")
    split_dir = os.path.join(cache_root, "lexski", split)
    os.makedirs(split_dir, exist_ok=True)
    meta_path = os.path.join(split_dir, "metadata.jsonl")

    meta_url = f"{HF_BASE_URL}/{split}/metadata.jsonl"
    if not _download_with_cache(meta_url, meta_path, timeout=30):
        return [], [], [], {"split": split, "error": "Failed to download metadata.jsonl"}

    entries: List[Dict[str, Any]] = []
    with open(meta_path, "r", encoding="utf-8") as f:
        for ln in f:
            ln = ln.strip()
            if ln:
                entries.append(json.loads(ln))

    # Optionally prioritize skewed/camera photo samples when max_images < len(entries)
    def _is_skewed_photo(entry: Dict[str, Any]) -> bool:
        k = entry.get("keypoints", [])
        if len(k) != 8:
            return False
        # keypoints: tl_x, tl_y, bl_x, bl_y, br_x, br_y, tr_x, tr_y
        return (
            abs(float(k[0]) - float(k[2])) > 8.0
            or abs(float(k[1]) - float(k[7])) > 8.0
            or abs(float(k[4]) - float(k[6])) > 8.0
            or abs(float(k[3]) - float(k[5])) > 8.0
        )

    if prefer_photos_first and max_images > 0 and max_images < len(entries):
        photo_rows = [e for e in entries if _is_skewed_photo(e)]
        screen_rows = [e for e in entries if not _is_skewed_photo(e)]
        needed_screen = max(0, max_images - len(photo_rows))
        selected = (photo_rows + screen_rows[:needed_screen])[:max_images]
    elif max_images > 0:
        selected = entries[:max_images]
    else:
        selected = entries

    patches: List[np.ndarray] = []
    labels: List[int] = []
    domains: List[int] = []
    photos_count = 0
    screens_count = 0
    downloaded_ok = 0

    for idx, entry in enumerate(selected):
        rel = str(entry["file_name"]).replace("\\", "/")
        img_url = f"{HF_BASE_URL}/{split}/{rel}"
        local_img = os.path.join(split_dir, os.path.basename(rel))
        if not _download_with_cache(img_url, local_img):
            continue

        # PIL handles webp/jpeg/png reliably
        try:
            with Image.open(local_img) as pil_im:
                bgr = cv2.cvtColor(np.array(pil_im.convert("RGB")), cv2.COLOR_RGB2BGR)
        except Exception:
            continue

        k = entry.get("keypoints", [])
        cells_meta = entry.get("cells", [])
        if len(k) != 8 or len(cells_meta) != 9:
            continue

        downloaded_ok += 1
        is_photo = _is_skewed_photo(entry)
        dom = DOMAIN_LEXSKI_PHOTO if is_photo else DOMAIN_LEXSKI_SCREEN
        if is_photo:
            photos_count += 1
        else:
            screens_count += 1

        # Lexski keypoints order: TL, BL, BR, TR -> warp to [0,0], [899,0], [899,899], [0,899]
        src_pts = np.array(
            [
                [float(k[0]), float(k[1])],
                [float(k[6]), float(k[7])],
                [float(k[4]), float(k[5])],
                [float(k[2]), float(k[3])],
            ],
            dtype=np.float32,
        )
        dst_pts = np.array([[0, 0], [899, 0], [899, 899], [0, 899]], dtype=np.float32)
        M = cv2.getPerspectiveTransform(src_pts, dst_pts)
        warped = cv2.warpPerspective(bgr, M, (900, 900), flags=cv2.INTER_CUBIC)
        cells_9x9 = split_cells(warped, grid_size=9)

        for r in range(9):
            for c in range(9):
                vec = cells_meta[r][c]
                # Keep only clearly solved cells containing exactly one digit (skip empty/pencil-mark cells)
                if len(vec) != 10 or vec[0] != 1 or sum(vec[1:10]) != 1:
                    continue
                digit = int(np.argmax(vec[1:10])) + 1
                crop = extract_cell_digit_crop(cells_9x9[r, c])
                if crop is None:
                    continue
                patch = _to_patch_28x20(crop)
                if patch is None:
                    continue
                patches.append(patch)
                labels.append(digit)
                domains.append(dom)

        if (idx + 1) % 50 == 0 or idx + 1 == len(selected):
            print(f"  [Lexski {split}] {idx + 1}/{len(selected)} images processed ({len(patches)} digits)")

    stats = {
        "split": split,
        "images_requested": len(selected),
        "images_loaded": downloaded_ok,
        "photo_boards": photos_count,
        "screen_boards": screens_count,
        "digits_extracted": len(patches),
    }
    return patches, labels, domains, stats


def generate_synthetic_digits(samples_per_digit: int = 250, seed: int = 42) -> Tuple[List[np.ndarray], List[int], List[int]]:
    """
    Generate realistic printed & newspaper-degraded binary digit patches (0..9)
    so digit '0' (needed for Killer Sudoku & Nonogram clues) and diverse serif/sans fonts are covered.
    """
    rng = np.random.default_rng(seed)
    fonts_dir = "C:/Windows/Fonts"
    font_candidates = [
        "arial.ttf", "arialbd.ttf", "segoeui.ttf", "segoeuib.ttf",
        "calibri.ttf", "calibrib.ttf", "tahoma.ttf", "tahomabd.ttf",
        "verdana.ttf", "verdanab.ttf", "times.ttf", "timesbd.ttf",
        "georgia.ttf", "georgiab.ttf", "cour.ttf", "trebuc.ttf",
    ]
    loaded_fonts: List[ImageFont.FreeTypeFont] = []
    for fn in font_candidates:
        fp = os.path.join(fonts_dir, fn)
        if not os.path.exists(fp):
            continue
        for sz in (18, 22, 26, 32, 42):
            try:
                loaded_fonts.append(ImageFont.truetype(fp, sz))
            except OSError:
                continue

    if not loaded_fonts:
        loaded_fonts.append(ImageFont.load_default())

    patches: List[np.ndarray] = []
    labels: List[int] = []
    domains: List[int] = []

    for d in range(10):
        for _ in range(samples_per_digit):
            font = loaded_fonts[int(rng.integers(0, len(loaded_fonts)))]
            canvas = Image.new("L", (72, 72), 255)
            draw = ImageDraw.Draw(canvas)
            draw.text((20, 14), str(d), fill=int(rng.integers(10, 85)), font=font)
            arr = np.array(canvas, dtype=np.float32)

            # Apply camera tilt / rotation (-6..+6 deg) & slight newspaper blur
            angle = float(rng.uniform(-6.5, 6.5))
            M = cv2.getRotationMatrix2D((36, 36), angle, float(rng.uniform(0.92, 1.08)))
            arr = cv2.warpAffine(arr, M, (72, 72), borderValue=255.0)
            if rng.random() < 0.70:
                sigma = float(rng.uniform(0.5, 1.35))
                arr = cv2.GaussianBlur(arr, (0, 0), sigmaX=sigma)
            if rng.random() < 0.50:
                arr = np.clip(arr + rng.normal(0.0, 8.0, arr.shape), 0, 255)

            arr_u8 = arr.astype(np.uint8)
            _, th = cv2.threshold(arr_u8, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
            if rng.random() < 0.30:
                th = cv2.dilate(th, np.ones((2, 2), np.uint8), iterations=1)
            elif rng.random() < 0.25:
                th = cv2.erode(th, np.ones((2, 2), np.uint8), iterations=1)

            patch = _to_patch_28x20(th)
            if patch is None:
                continue
            patches.append(patch)
            labels.append(d)
            domains.append(DOMAIN_SYNTHETIC)

    return patches, labels, domains


def prepare_dataset(
    output_path: Optional[str] = None,
    cache_dir: str = DEFAULT_CACHE_DIR,
    max_hf_train: int = 350,
    max_hf_val: int = 120,
    max_hf_test: int = 120,
    skip_hf: bool = False,
    synth_per_digit: int = 260,
) -> Dict[str, Any]:
    """
    Build combined OCR training/validation/test NPZ dataset from:
      1. Local newspaper Sudoku photos (train & test kept strictly separated)
      2. Hugging Face Lexski/sudoku-image-recognition (optional via --skip-hf)
      3. Synthetic degraded printed digits 0..9
    """
    os.makedirs(cache_dir, exist_ok=True)
    if output_path is None:
        output_path = os.path.join(cache_dir, "ocr_dataset.npz")

    train_dir = os.path.join(PACKAGE_DIR, "samples", "sudoku_newspaper_training")
    test_dir = os.path.join(PACKAGE_DIR, "samples", "sudoku_newspaper_test")

    print("[1/4] Extracting local newspaper training set...")
    news_tr_p, news_tr_y, news_tr_d, news_tr_stats = collect_newspaper_samples(train_dir)
    print(f"      Newspaper train: {news_tr_stats}")

    print("[2/4] Extracting local newspaper test set (strictly held out)...")
    news_te_p, news_te_y, _, news_te_stats = collect_newspaper_samples(test_dir)
    print(f"      Newspaper test:  {news_te_stats}")

    hf_tr_p: List[np.ndarray] = []
    hf_tr_y: List[int] = []
    hf_tr_d: List[int] = []
    hf_va_p: List[np.ndarray] = []
    hf_va_y: List[int] = []
    hf_va_d: List[int] = []
    hf_te_p: List[np.ndarray] = []
    hf_te_y: List[int] = []
    hf_te_d: List[int] = []

    if not skip_hf:
        print(f"[3/4] Downloading & extracting Lexski/sudoku-image-recognition (max train={max_hf_train})...")
        hf_tr_p, hf_tr_y, hf_tr_d, tr_st = collect_lexski_split("train", cache_dir, max_images=max_hf_train)
        hf_va_p, hf_va_y, hf_va_d, va_st = collect_lexski_split("val", cache_dir, max_images=max_hf_val)
        hf_te_p, hf_te_y, hf_te_d, te_st = collect_lexski_split("test", cache_dir, max_images=max_hf_test)
        print(f"      Lexski train: {tr_st}")
        print(f"      Lexski val:   {va_st}")
        print(f"      Lexski test:  {te_st}")
    else:
        print("[3/4] Skipping Hugging Face dataset (--skip-hf enabled).")

    print(f"[4/4] Generating synthetic blurred/tilted digits 0..9 ({synth_per_digit}/digit)...")
    syn_p, syn_y, syn_d = generate_synthetic_digits(samples_per_digit=synth_per_digit)

    # Split synthetic 85/15 into train/val so validation always includes digit '0' + blurred paper prints
    n_syn_val = max(100, int(0.15 * len(syn_p)))
    rng = np.random.default_rng(1234)
    syn_perm = rng.permutation(len(syn_p))
    val_idx = syn_perm[:n_syn_val]
    tr_idx = syn_perm[n_syn_val:]

    # If --skip-hf, hold out 15% of newspaper_training into val so early stopping validates on real paper too
    if skip_hf and len(news_tr_p) > 200:
        n_news_val = int(0.15 * len(news_tr_p))
        n_perm = rng.permutation(len(news_tr_p))
        nv_idx = n_perm[:n_news_val]
        nt_idx = n_perm[n_news_val:]
        final_news_tr_p = [news_tr_p[i] for i in nt_idx]
        final_news_tr_y = [news_tr_y[i] for i in nt_idx]
        final_news_tr_d = [news_tr_d[i] for i in nt_idx]
        news_val_p = [news_tr_p[i] for i in nv_idx]
        news_val_y = [news_tr_y[i] for i in nv_idx]
        news_val_d = [news_tr_d[i] for i in nv_idx]
    else:
        final_news_tr_p, final_news_tr_y, final_news_tr_d = news_tr_p, news_tr_y, news_tr_d
        news_val_p, news_val_y, news_val_d = [], [], []

    train_patches = final_news_tr_p + hf_tr_p + [syn_p[i] for i in tr_idx]
    train_labels = final_news_tr_y + hf_tr_y + [syn_y[i] for i in tr_idx]
    train_domains = final_news_tr_d + hf_tr_d + [syn_d[i] for i in tr_idx]

    val_patches = news_val_p + hf_va_p + [syn_p[i] for i in val_idx]
    val_labels = news_val_y + hf_va_y + [syn_y[i] for i in val_idx]
    val_domains = news_val_d + hf_va_d + [syn_d[i] for i in val_idx]

    def _to_arr(p_list: List[np.ndarray], y_list: List[int], d_list: List[int]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        if not p_list:
            return np.zeros((0, 28, 20), dtype=np.uint8), np.zeros((0,), dtype=np.int32), np.zeros((0,), dtype=np.int32)
        return np.stack(p_list).astype(np.uint8), np.array(y_list, dtype=np.int32), np.array(d_list, dtype=np.int32)

    tr_P, tr_Y, tr_D = _to_arr(train_patches, train_labels, train_domains)
    va_P, va_Y, va_D = _to_arr(val_patches, val_labels, val_domains)
    te_lex_P, te_lex_Y, te_lex_D = _to_arr(hf_te_p, hf_te_y, hf_te_d)
    te_news_P = np.stack(news_te_p).astype(np.uint8) if news_te_p else np.zeros((0, 28, 20), dtype=np.uint8)
    te_news_Y = np.array(news_te_y, dtype=np.int32) if news_te_y else np.zeros((0,), dtype=np.int32)

    np.savez_compressed(
        output_path,
        train_patches=tr_P,
        train_labels=tr_Y,
        train_domains=tr_D,
        val_patches=va_P,
        val_labels=va_Y,
        val_domains=va_D,
        test_lexski_patches=te_lex_P,
        test_lexski_labels=te_lex_Y,
        test_lexski_domains=te_lex_D,
        test_news_patches=te_news_P,
        test_news_labels=te_news_Y,
    )

    summary = {
        "output_path": output_path,
        "train_samples": int(len(tr_Y)),
        "val_samples": int(len(va_Y)),
        "test_lexski_samples": int(len(te_lex_Y)),
        "test_news_samples": int(len(te_news_Y)),
        "newspaper_train_stats": news_tr_stats,
        "newspaper_test_stats": news_te_stats,
    }
    print(f"\nSaved combined dataset -> {output_path}")
    print(
        f"Summary: train={summary['train_samples']}, val={summary['val_samples']}, "
        f"test_newspaper={summary['test_news_samples']}, test_lexski={summary['test_lexski_samples']}"
    )
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Prepare combined Newspaper + HuggingFace Lexski + Synthetic OCR dataset.")
    parser.add_argument("--cache-dir", default=DEFAULT_CACHE_DIR, help="Directory for cached downloads and NPZ dataset")
    parser.add_argument("--output", default=None, help="Output .npz path (default: <cache-dir>/ocr_dataset.npz)")
    parser.add_argument("--max-hf-train", type=int, default=400, help="Max Lexski train images to download (0 = all 1000)")
    parser.add_argument("--max-hf-val", type=int, default=120, help="Max Lexski val images to download (0 = all 200)")
    parser.add_argument("--max-hf-test", type=int, default=120, help="Max Lexski test images to download (0 = all 200)")
    parser.add_argument("--skip-hf", action="store_true", help="Skip Hugging Face download and build from local newspaper + synthetic only")
    parser.add_argument("--synth-per-digit", type=int, default=260, help="Synthetic degraded samples generated per digit 0..9")
    args = parser.parse_args()

    prepare_dataset(
        output_path=args.output,
        cache_dir=args.cache_dir,
        max_hf_train=args.max_hf_train,
        max_hf_val=args.max_hf_val,
        max_hf_test=args.max_hf_test,
        skip_hf=args.skip_hf,
        synth_per_digit=args.synth_per_digit,
    )
