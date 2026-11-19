@echo off
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
cd /d "%~dp0"

set "PY_EXE="
if exist "..\.venv\Scripts\python.exe" (
    set "PY_EXE=..\.venv\Scripts\python.exe"
) else if exist ".venv\Scripts\python.exe" (
    set "PY_EXE=.venv\Scripts\python.exe"
) else (
    where python >nul 2>&1
    if not errorlevel 1 (
        set "PY_EXE=python"
    ) else if exist "%LocalAppData%\Programs\Python\Python314\python.exe" (
        set "PY_EXE=%LocalAppData%\Programs\Python\Python314\python.exe"
    )
)

if "%PY_EXE%"=="" (
    echo [ERROR] Khong tim thay Python. Hay kiem tra lai moi truong Python hoac .venv!
    pause
    exit /b 1
)

echo Using Python: %PY_EXE%
echo Starting OCR dataset preparation (full Lexski + Newspaper + Synthetic) and training...
echo.
"%PY_EXE%" training\run_full_training.py
if errorlevel 1 (
    echo.
    echo [ERROR] Qua trinh chay bi loi. Vui long chup lai dong bao loi phia tren.
    pause
    exit /b 1
)

echo.
echo [DONE] Hoan tat! Model da duoc luu tai models\digit_ocr_model.npz
pause
