@echo off
REM Start the VisionGuard web app on http://127.0.0.1:8000
cd /d "%~dp0"
python -m uvicorn webapp.server:app --host 127.0.0.1 --port 8000
