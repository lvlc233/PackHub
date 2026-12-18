@echo off
rem Launch PAL desktop. PAL_BIN is the built pal bundle (pnpm build:local) so the
rem desktop and the global `pal` command run the same artifact; pack first (pnpm release:local).
set "ROOT=%~dp0..\.."
set "PAL_BIN=%ROOT%\scripts\launchers\pal-cli.cmd"
set "ELECTRON_RUN_AS_NODE="
set "PAL_EXE=%ROOT%\apps\pal-desktop\dist\PAL-win32-x64\PAL.exe"
if not exist "%PAL_EXE%" (
  echo PAL.exe not found: %PAL_EXE%
  echo Build it first: pnpm --dir apps/pal-desktop pack
  pause
  exit /b 1
)
start "" "%PAL_EXE%"
