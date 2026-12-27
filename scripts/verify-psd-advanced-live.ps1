# Run after verify-psd-delivery-live.ps1, passing its plates directory.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Plates, [Parameter(Mandatory=$true)][string]$OutDir)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutDir) { throw 'Select a fresh output directory' }
$root = (New-Item -ItemType Directory -Path $OutDir).FullName
$controls = (New-Item -ItemType Directory -Path "$root/controls").FullName
$p = ConvertTo-Json -InputObject @{ plates=(Get-Item -LiteralPath $Plates).FullName; out=$controls } -Compress
$common = Get-Content "$PSScriptRoot/psd-live-check.jsx" -Raw -Encoding UTF8
$code = Get-Content "$PSScriptRoot/make-psd-advanced.jsx" -Raw -Encoding UTF8
$app = New-Object -ComObject Photoshop.Application
$status = $app.DoJavaScript("(function(){`n$common`n$code`nreturn advancedControls($p);})()")
if ($status -notlike 'OK *') { throw $status }
node "$PSScriptRoot/verify-psd-advanced.mjs" $controls
if ($LASTEXITCODE) { throw 'Native sample check failed' }
$files = (Get-ChildItem -LiteralPath $controls -Filter '*.psd').FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $files -OutDir "$root/live"
$copies = (Get-ChildItem -LiteralPath "$root/live" -Filter '*-edited.ps-resaved.psd').FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $copies -OutDir "$root/reopened"
node "$PSScriptRoot/check-psd-advanced.mjs" $root
if ($LASTEXITCODE) { throw 'Photoshop visual comparison failed' }
node "$PSScriptRoot/psd-precision-viewer.mjs" $root
if ($LASTEXITCODE) { throw 'Viewer generation failed' }
