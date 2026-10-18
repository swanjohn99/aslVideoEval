@echo off
cd /d "%~dp0"
if defined ASL_PYTHON goto custom_python
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
  if not errorlevel 1 goto venv_python
)
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 goto py_launcher
python3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 goto python3_command
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 goto python_command
echo Install Python 3.10 or newer, or set ASL_PYTHON to its executable, then run this launcher again.
pause
exit /b 1
:custom_python
"%ASL_PYTHON%" scripts\launch.py %*
goto finished
:venv_python
".venv\Scripts\python.exe" scripts\launch.py %*
goto finished
:py_launcher
py -3 scripts\launch.py %*
goto finished
:python3_command
python3 scripts\launch.py %*
goto finished
:python_command
python scripts\launch.py %*
:finished
set EXITCODE=%ERRORLEVEL%
if not "%EXITCODE%"=="0" if not "%EXITCODE%"=="130" pause
exit /b %EXITCODE%
