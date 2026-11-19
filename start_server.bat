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
"%PY_EXE%" -u app.py
if errorlevel 1 pause
