# Run after pnpm build. Use an existing verify-psd-precision-live output for
# fixed ICC inputs, independent of the new layout controls.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$OutDir,
    [Parameter(Mandatory=$true)][string]$Profiles,
    [Parameter(Mandatory=$true)][string]$Controls,
    [string]$Fonts = 'C:/Windows/Fonts'
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutDir) { throw 'Supply a new output directory.' }
$root = (New-Item -ItemType Directory -Path $OutDir).FullName
function Invoke-NodeCheck {
    & node @args
    if ($LASTEXITCODE) { throw "Check failed in $($args[0])" }
}
Invoke-NodeCheck "$PSScriptRoot/make-independent-type.mjs" "$root/type" $Fonts
Invoke-NodeCheck "$PSScriptRoot/make-independent-icc.mjs" $Profiles $Controls "$root/icc"
Invoke-NodeCheck "$PSScriptRoot/make-icc-blend.mjs" $Profiles "$root/blend"
Invoke-NodeCheck "$PSScriptRoot/check-independent-browser.mjs" "$root/type" $Profiles "$root/icc" $Fonts "$root/blend"

& "$PSScriptRoot/verify-psd-p3-live.ps1" -Create -OutDir "$root/master"
Invoke-NodeCheck "$PSScriptRoot/../packages/agent/dist/cli/main.js" photoshop --layout "$PSScriptRoot/fixtures/bilingual.layout.json" --output "$root/master/Bilingual.psd"
Invoke-NodeCheck "$PSScriptRoot/../packages/agent/dist/cli/main.js" photoshop --layout "$PSScriptRoot/fixtures/harbour.layout.json" --output "$root/master/Harbour.psd"
foreach ($dir in 'master', 'type') {
    $files = (Get-ChildItem -LiteralPath "$root/$dir" -Filter '*.psd').FullName
    & "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths $files -OutDir "$root/$dir-live"
}
foreach ($dir in 'icc', 'blend') {
    $files = (Get-ChildItem -LiteralPath "$root/$dir" -Filter '*.psd').FullName
    & "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $files -OutDir "$root/$dir-live" -CompareSRGB
}
Invoke-NodeCheck "$PSScriptRoot/check-independent.mjs" $root $Profiles type master icc blend
Invoke-NodeCheck "$PSScriptRoot/psd-precision-viewer.mjs" $root
