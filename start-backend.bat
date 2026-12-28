@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
echo Starting PriceTracker Backend on http://0.0.0.0:8765 ...
echo API docs: http://127.0.0.1:8765/docs
if not exist ".venv\Scripts\python.exe" (
    echo Virtualenv not found. Run: python -m venv .venv ^&^& .venv\Scripts\pip install -r requirements.txt
    pause
    exit /b 1
)
.venv\Scripts\python.exe run.py
pause
