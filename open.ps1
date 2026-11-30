# Opens Nightglass (the herdr plugin's "Open Nightglass" action runs this). If it is already open, that window comes
# to the front instead of a second one starting.
$ErrorActionPreference = 'Stop'
$electron = Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron)) { Write-Error "Electron is missing. Run 'npm install' and 'npx install-electron' in $PSScriptRoot."; exit 1 }
# This runs inside herdr, and Nightglass starts herdr in its own terminal. Left in place, herdr's variables would make
# that one refuse to start ("nested herdr is disabled").
Get-ChildItem Env:HERDR* | ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
Start-Process -FilePath $electron -ArgumentList "`"$PSScriptRoot`"" -WorkingDirectory $PSScriptRoot
