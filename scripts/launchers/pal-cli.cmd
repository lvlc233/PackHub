@echo off
rem PAL CLI used by the desktop launcher: run the built bundle (dist\local\pal.mjs).
rem One artifact for CLI and desktop: no TypeScript runtime warning, no source/build drift.
setlocal
set "ROOT=%~dp0..\.."
if not exist "%ROOT%\dist\local\pal.mjs" (
  echo pal is not built: run "pnpm build:local" in %ROOT% 1>&2
  exit /b 1
)
node "%ROOT%\dist\local\pal.mjs" %*
