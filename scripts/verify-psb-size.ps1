[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Dir, [switch]$Stream,
    [ValidateSet('All','Save','Reopen')][string]$Stage = 'All', [string]$ResultDir = $Dir)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $Dir).FullName
$copy = Join-Path $root 'Panorama-resaved.psb'
if ($Stage -eq 'Reopen' -and !(Test-Path -LiteralPath $copy -PathType Leaf)) { throw 'Missing Photoshop copy' }
if ($Stage -ne 'Reopen' -and (Test-Path -LiteralPath $copy)) { throw 'Select fresh outputs' }
$dest = [IO.Directory]::CreateDirectory($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ResultDir)).FullName
$app = New-Object -ComObject Photoshop.Application
$steps = if ($Stage -eq 'All') { 'Save','Reopen' } else { $Stage }
$report = @{}
$common = Get-Content "$PSScriptRoot/psd-live-check.jsx" -Raw -Encoding UTF8
$script = @'
function verifyLarge(paths) {
    var dialogs = app.displayDialogs, units = app.preferences.rulerUnits;
    var prev = app.documents.length ? app.activeDocument : null;
    var report = { version: app.version, os: $.os }, sid = stringIDToTypeID;
    try {
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        function preview(doc, stage) {
            // Only the temporary opened document is downsampled. It is closed
            // without saving. Both PSB files remain at full resolution.
            doc.resizeImage(UnitValue(1024, 'px'), null, null, ResampleMethod.NEARESTNEIGHBOR);
            renderFlatPng(doc, paths.prefix + '-' + stage + '.png', false);
        }
        var start;
        if (paths.step === 'Save') {
            if (paths.stream) withOpenedPsd(paths.source, function(doc) { preview(doc, 'source'); });
            start = new Date().getTime();
            withOpenedPsd(paths.input, function(doc) {
                report.openMs = new Date().getTime() - start;
                report.open = inspectDoc(doc);
                var descriptor = new ActionDescriptor(), opts = new ActionDescriptor();
                opts.putBoolean(sid('maximizeCompatibility'), true);
                descriptor.putObject(sid('as'), sid('largeDocumentFormat'), opts);
                descriptor.putPath(sid('in'), new File(paths.output));
                descriptor.putBoolean(sid('copy'), true);
                var save = new Date().getTime();
                executeAction(sid('save'), descriptor, DialogModes.NO);
                report.saveMs = new Date().getTime() - save;
                if (paths.stream) preview(doc, 'edited');
            });
        } else {
            start = new Date().getTime();
            report.reopen = withOpenedPsd(paths.output, function(doc) {
                var state = inspectDoc(doc);
                report.reopenMs = new Date().getTime() - start;
                if (paths.stream) preview(doc, 'reopen');
                return state;
            });
        }
        return toJ(report);
    } finally {
        app.displayDialogs = dialogs;
        app.preferences.rulerUnits = units;
        if (prev) app.activeDocument = prev;
    }
}
'@
foreach ($step in $steps) {
    $paths = ConvertTo-Json -Compress -InputObject @{ input = (Join-Path $root 'Panorama.psb'); output = $copy
        stream = [bool]$Stream
        source = (Join-Path $root 'Original.psb')
        step = $step
        prefix = (Join-Path $dest 'Panorama')
    }
    $json = $app.DoJavaScript("(function(){`n$common`n$script`nreturn verifyLarge($paths);})()")
    $result = $json | ConvertFrom-Json
    foreach ($item in $result.PSObject.Properties) { $report[$item.Name] = $item.Value }
    $height = if ($Stream) { 11264 } else { 256 }
    $state = if ($step -eq 'Save') { $result.open } else { $result.reopen }
    if ($state.bits -ne 16 -or $state.w -ne 32768 -or $state.h -ne $height -or $state.layerCount -ne 1) { throw 'PSB mismatch' }
    # Persist the successful save even if a later COM call fails. -Stage Reopen
    # can be run in a fresh Photoshop session without overwriting the large copy.
    $name = if ($Stage -eq 'Reopen') { 'reopen.json' } else { 'photoshop.json' }
    $json = $report | ConvertTo-Json -Depth 20 -Compress
    [IO.File]::WriteAllText((Join-Path $dest $name), $json, [Text.UTF8Encoding]::new($false))
}
Write-Output $json
