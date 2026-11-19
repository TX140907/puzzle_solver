"""Zero-argument launcher for full Hugging Face Lexski + Newspaper + Synthetic OCR training.

Can be run directly via IDE Run button, `python puzzle_solver/training/run_full_training.py`,
or via `train_ocr.bat`.
"""

import os
import sys

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from training import train_digit_ocr


def main() -> None:
    extra_args = sys.argv[1:]
    sys.argv = [
        train_digit_ocr.__file__,
        "--max-hf-train",
        "0",
        "--max-hf-val",
        "0",
        "--max-hf-test",
        "0",
        *extra_args,
    ]
    train_digit_ocr.main()


if __name__ == "__main__":
    main()
