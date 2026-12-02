@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo 正在创建 Python 虚拟环境...
  py -3 -m venv .venv
)
".venv\Scripts\python.exe" -c "import aiohttp,yaml,PIL,requests" 2>nul
if errorlevel 1 (
  echo 正在安装 Python 依赖...
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  ".venv\Scripts\python.exe" -m pip install -r vendor\douyin-downloader\requirements.txt
)
cd /d "%~dp0desktop"
if not exist "node_modules\electron" (
  echo 正在安装 Electron，第一次会久一点...
  call npm install
)
call npm start
