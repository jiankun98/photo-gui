#requires -Version 5.1
# Build a native reference in a fresh directory or compare edited copies of PSD/PSB inputs.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$OutDir,
    [string[]]$Paths,
    [switch]$Create
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutDir) { throw 'Choose a new output directory.' }
if (!$Create -and !$Paths.Count) { throw 'Supply -Paths or -Create.' }
$target = (New-Item -ItemType Directory -Path $OutDir).FullName
$app = New-Object -ComObject Photoshop.Application
if ($Create) {
    $path = ConvertTo-Json -Compress -InputObject $target
    $code = Get-Content (Join-Path $PSScriptRoot 'make-psd-p3.jsx') -Raw -Encoding UTF8
    $message = $app.DoJavaScript("(function(){`n$code`nreturn makeTypography($path);})()")
    if ($message -like 'ERROR*') { throw $message }
    Write-Output $message
    return
}
$common = Get-Content (Join-Path $PSScriptRoot 'psd-live-check.jsx') -Encoding UTF8 -Raw
$edit = Get-Content (Join-Path $PSScriptRoot 'psd-reflow.jsx') -Encoding UTF8 -Raw
foreach ($file in $Paths) {
    $inputFile = Get-Item -LiteralPath $file
    $prefix = Join-Path $target $inputFile.Name
    $info = ConvertTo-Json -Compress -InputObject @{ input = $inputFile.FullName; prefix = $prefix }
    if (Test-Path -LiteralPath "$prefix.json") { throw "Duplicate output $prefix" }
    $json = $app.DoJavaScript("(function(){`n$common`n$edit`nreturn verifyReflow($info);})()")
    [IO.File]::WriteAllText("$prefix.json", $json, [Text.UTF8Encoding]::new($false))
    $data = $json | ConvertFrom-Json
    if ($data.error) { throw $data.error }
    foreach ($stage in @($data.open, $data.edited, $data.reopen)) {
        if ($stage.warnings -or $stage.textCount -ne $data.open.textCount) { throw "Text warning or count change in $file" }
    }
    Write-Output "$($inputFile.Name) $($data.open.textCount) text layers edited, saved and reopened"
}
