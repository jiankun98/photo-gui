# Run after pnpm build. Uses installed Windows Photoshop, local fonts and profiles.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$OutDir,
  [Parameter(Mandatory=$true)][string]$Cmyk,
  [Parameter(Mandatory=$true)][string]$Rgb16
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutDir) { throw 'Select a fresh output directory' }
$r = (New-Item -ItemType Directory -Path $OutDir).FullName
$Cmyk = (Get-Item -LiteralPath $Cmyk).FullName
$Rgb16 = (Get-Item -LiteralPath $Rgb16).FullName
function Invoke-PhotoshopExport {
  & node "$PSScriptRoot/../packages/agent/dist/cli/main.js" photoshop @args
  if ($LASTEXITCODE) { throw 'Photoshop export failed' }
}
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Create -OutDir "$r/master"
foreach ($name in 'Atlas','Path') {
  Invoke-PhotoshopExport --layout "$PSScriptRoot/fixtures/$($name.ToLowerInvariant()).layout.json" --output "$r/$name.psd"
}
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths @("$r/master/Atlas.psd","$r/master/Path.psd") -OutDir "$r/references"
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths @("$r/Atlas.psd","$r/Path.psd") -OutDir "$r/type-live"

$srgb = 'sRGB IEC61966-2.1'
$adobe = 'Adobe RGB (1998)'
$japan = 'Japan Color 2001 Coated'
Invoke-PhotoshopExport --input $Cmyk --profile $srgb --output "$r/sRGB.psd"
Invoke-PhotoshopExport --input "$r/Atlas.psd" --profile $adobe --output "$r/Adobe.psd"
Invoke-PhotoshopExport --input $Rgb16 --profile $adobe --output "$r/Adobe16.psd"
Invoke-PhotoshopExport --input "$r/Atlas.psd" --profile $japan --output "$r/Japan.psd"
Invoke-PhotoshopExport --input "$r/Japan.psd" --profile $srgb --output "$r/back.psd"
$inputs = @($Cmyk,$Rgb16,"$r/sRGB.psd","$r/Atlas.psd","$r/Adobe.psd","$r/Adobe16.psd","$r/Japan.psd","$r/back.psd")
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $inputs -OutDir "$r/icc-live" -CompareSRGB

Invoke-PhotoshopExport --input $Cmyk --profile $srgb --flatten-proof --output "$r/flatRGB.psd"
Invoke-PhotoshopExport --input "$r/Atlas.psd" --profile $japan --flatten-proof --output "$r/flatJapan.psd"
Invoke-PhotoshopExport --input "$r/Atlas.psd" --profile $adobe --flatten-proof --output "$r/flatAdobe.psd"
Invoke-PhotoshopExport --input $Rgb16 --profile $adobe --flatten-proof --output "$r/flat16.psd"
$files = (Get-ChildItem "$r" -Filter 'flat*.psd').FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $files -OutDir "$r/proof-live" -CompareSRGB

node "$PSScriptRoot/verify-psd-precision.mjs" "$r/ramps"
if ($LASTEXITCODE) { throw 'Native pixel tests failed' }
$files = (Get-ChildItem "$r/ramps" -Filter '*.psd').FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $files -OutDir "$r/ramps-live"
node "$PSScriptRoot/check-psd-precision.mjs" "$r" ([IO.Path]::GetFileNameWithoutExtension($Cmyk)) ([IO.Path]::GetFileNameWithoutExtension($Rgb16))
if ($LASTEXITCODE) { throw 'Visual checks failed' }
