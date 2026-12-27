# After pnpm build. Creates new controls and opens only these copies.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$OutDir,
    [Parameter(Mandatory=$true)][string]$Japan,
    [string]$Fonts = 'C:/Windows/Fonts'
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutDir) { throw 'Supply a fresh output directory' }
$root = (New-Item -ItemType Directory -Path $OutDir).FullName
function Invoke-DeliveryNode {
    & node @args
    if ($LASTEXITCODE) { throw "Failed check $($args[0])" }
}
Invoke-DeliveryNode "$PSScriptRoot/verify-psd-channels.mjs" "$root/plates" $Japan
Invoke-DeliveryNode "$PSScriptRoot/verify-psd-portability.mjs" "$root/portability" $Fonts
Invoke-DeliveryNode "$PSScriptRoot/check-sketch-return.mjs" "$root/portability/Simulated-Reserialized.sketch" "$root/portability/Simulated-Edited.sketch" "$root/recovered" "$Fonts/arial.ttf"
Invoke-DeliveryNode "$PSScriptRoot/check-psb-size.mjs" "$root/size"
& "$PSScriptRoot/verify-psb-size.ps1" -Dir "$root/size"
$files = (Get-ChildItem -LiteralPath "$root/plates" -File).FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $files -OutDir "$root/plates-live"
$fontFiles = (Get-ChildItem -LiteralPath "$root/portability" -Filter '*.psd').FullName
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths $fontFiles -OutDir "$root/font-live"
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths @("$root/portability/Original.psd","$root/portability/Reserialized.psd") -OutDir "$root/text-live"
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths @("$root/recovered/Edited.psd","$root/recovered/Saved.psd") -OutDir "$root/recovered-live"
Invoke-DeliveryNode "$PSScriptRoot/check-psd-delivery.mjs" $root
Invoke-DeliveryNode "$PSScriptRoot/psd-precision-viewer.mjs" $root
