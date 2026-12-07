@echo off
rem Dev pal CLI: run the repo TypeScript entry, no global install needed.
set "ROOT=%~dp0..\.."
node --experimental-strip-types "%ROOT%\packages\launcher\src\bin.ts" %*
