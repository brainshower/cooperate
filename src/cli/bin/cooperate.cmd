@echo off
rem Windows launcher for the `{{brand.pinned.cliCommand}}` CLI. Resolves the bundled Node and the
rem bundled CLI RELATIVE to this shim (%~dp0 = this file's dir, trailing slash),
rem so `{{brand.pinned.cliCommand}}` works without node on PATH. Layout mirrors the POSIX shim.
rem Brand tokens are filled when the runtime tarball is staged.
"%~dp0..\..\runtime\bin\node.exe" "%~dp0..\dist\cli.cjs" %*
