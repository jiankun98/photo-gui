# Use the downloads from check-psd-web.mjs. Both static and variable fonts
# must be present as input files. Photoshop may expose just one of them.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Dir)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $Dir).FullName
& "$PSScriptRoot/verify-psd-p3-live.ps1" -Paths @("$root/Variable.psd") -OutDir "$root/type-live"
# Deliberate font collision control. Do not relax the zero-warning checks
# for generated documents in verify-psd-p3-live.
$app = New-Object -ComObject Photoshop.Application
$common = Get-Content "$PSScriptRoot/psd-live-check.jsx" -Raw -Encoding UTF8
$edit = Get-Content "$PSScriptRoot/psd-reflow.jsx" -Raw -Encoding UTF8
$prefix = "$root/type-live/Static.psd"
$info = ConvertTo-Json -Compress -InputObject @{ input = "$root/Static.psd"; prefix = $prefix }
$json = $app.DoJavaScript("(function(){`n$common`n$edit`nreturn verifyReflow($info);})()")
[IO.File]::WriteAllText("$prefix.json", $json, [Text.UTF8Encoding]::new($false))
$data = $json | ConvertFrom-Json
if ($data.error) { throw $data.error }
if ($data.open.textCount -ne 1 -or $data.reopen.textCount -ne 1 -or $data.reopen.warnings -or $data.edited.warnings) {
    throw 'Unexpected edited text or font warning after reflow'
}
Write-Output "Static font control opened with $($data.open.warnings) warnings and font $($data.open.texts[0].font)"
# Both RGB16 controls are untagged. Only the color conversion has a profile.
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths @("$root/Channel.psd","$root/Channel-reference.psd") -OutDir "$root/color-live"
& "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths @("$root/Blend-web.psd") -OutDir "$root/color-live" -CompareSRGB
if (Test-Path -LiteralPath "$root/Spot.psd") {
    & "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths @("$root/Spot.psd") -OutDir "$root/color-live"
}
if (Test-Path -LiteralPath "$root/Filter-mask.psd") {
    & "$PSScriptRoot/verify-psd-p0-live.ps1" -Paths @("$root/Filter-mask.psd","$root/Filter-reference.psd") -OutDir "$root/color-live"
}
node "$PSScriptRoot/check-psd-web-live.mjs" $root
if ($LASTEXITCODE) { throw 'Web download comparison failed' }
