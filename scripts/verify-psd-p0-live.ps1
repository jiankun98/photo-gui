#requires -Version 5.1
<#
.SYNOPSIS
  Live Photoshop (Windows COM + ExtendScript) verification for P0 PSD exports.
.DESCRIPTION
  For each PSD path:
    1. Opens it without closing existing documents. Already-open inputs are rejected.
    2. Records bit depth, color mode, resolution, layer names and per-text-layer
       warnings (textWarningLevel != 0 or textKey.oldText), plus text contents.
    3. Renders a flattened RGB PNG via Photoshop for visual comparison.
    4. Saves a Photoshop-native layered copy (PSD), closes it, and reopens that copy
       to verify warnings, bit depth, color mode and text strings survive PS save.
  Writes one <stem>.ps-live.json report per input. Use a fresh output directory.
  Restores the active document, ruler units and dialog mode after each file.
.PARAMETER EditText
  Append " 7" to the first text layer before saving the copy. The input is never saved.
.EXAMPLE
  ./scripts/verify-psd-p0-live.ps1 -Paths ./out/a.psd,./out/b.psd -OutDir ./out/ps-reports
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Paths,
    [Parameter(Mandatory = $true)][string]$OutDir,
    [switch]$CompareSRGB,
    [switch]$EditText
)
$ErrorActionPreference = 'Stop'
if ($Paths.Count -eq 0) { throw 'Provide at least one PSD file via -Paths.' }
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$OutDir = (Get-Item -LiteralPath $OutDir).FullName
$check = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'psd-live-check.jsx') -Encoding UTF8 -Raw
$app = New-Object -ComObject Photoshop.Application
$failed = 0
foreach ($rawPath in $Paths) {
    $inputFile = Get-Item -LiteralPath $rawPath
    $stem = $inputFile.BaseName
    $outPng = Join-Path $OutDir "$stem.ps-render.png"
    $outResave = Join-Path $OutDir "$stem.ps-resaved.psd"
    $outJson = Join-Path $OutDir "$stem.ps-live.json"
    foreach ($outputFile in @($outPng, $outResave, $outJson)) {
        if (Test-Path -LiteralPath $outputFile) { throw "Output already exists: $outputFile" }
    }
    # Pass paths as JSON literals, including quotes and backslashes in file names.
    $pathsJson = ConvertTo-Json -Compress -InputObject @{
        input = $inputFile.FullName
        png = $outPng
        copy = $outResave
        editText = $EditText.IsPresent
        compareSRGB = $CompareSRGB.IsPresent
    }
    $jsonText = $app.DoJavaScript("(function(){`n$check`nreturn verifyPsd($pathsJson);`n})()")
    [IO.File]::WriteAllText($outJson, $jsonText, [Text.UTF8Encoding]::new($false))
    $parsed = $jsonText | ConvertFrom-Json
    if ($parsed.error) {
        $failed++
        Write-Output ("$stem : ERROR " + $parsed.error)
    } else {
        Write-Output ("$stem : open bits=$($parsed.open.bits) mode=$($parsed.open.mode) warn=$($parsed.open.warnings)/$($parsed.open.textCount) -> reopen bits=$($parsed.reopen.bits) mode=$($parsed.reopen.mode) warn=$($parsed.reopen.warnings)/$($parsed.reopen.textCount)")
    }
}
if ($failed) { throw "$failed Photoshop verification(s) failed. See the JSON reports in $OutDir." }
