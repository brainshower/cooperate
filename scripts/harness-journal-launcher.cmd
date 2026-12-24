@echo off
rem tools\journal.cmd: runs the journal tool beside this file (Research 6.8 item 1).
rem Uses Node 18 or later when it is on PATH; otherwise CoOperate's own copy of Node, which is
rem CoOperate's executable run with ELECTRON_RUN_AS_NODE=1. CoOperate has to be installed, not
rem running. Usage: tools\journal help
setlocal
set "SCRIPT=%~dp0journal.mjs"
if not defined JOURNAL_LAUNCHER set "JOURNAL_LAUNCHER=%~0"

where node >nul 2>nul
if errorlevel 1 goto :app
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)" >nul 2>nul
if errorlevel 1 goto :app
node "%SCRIPT%" %*
exit /b %errorlevel%

:app
rem CoOperate writes its own executable's path here when it writes this file.
set "EMBEDDED_APP="
set "APP="
if defined COOPERATE_APP (
  if exist "%COOPERATE_APP%" set "APP=%COOPERATE_APP%"
  goto :run
)
for %%P in ("%EMBEDDED_APP%" "%LOCALAPPDATA%\Programs\cate\CoOperate.exe" "%ProgramFiles%\CoOperate\CoOperate.exe") do (
  if not defined APP if not "%%~P"=="" if exist "%%~P" set "APP=%%~P"
)

:run
if not defined APP (
  echo journal: needs Node 18 or later, or CoOperate installed; found neither ^(set COOPERATE_APP to CoOperate's executable^). 1>&2
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
"%APP%" "%SCRIPT%" %*
exit /b %errorlevel%
