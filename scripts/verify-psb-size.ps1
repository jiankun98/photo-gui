[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Dir, [switch]$Stream)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $Dir).FullName
$copy = Join-Path $root 'Panorama-resaved.psb'
if (Test-Path -LiteralPath $copy) { throw 'Select fresh outputs' }
$paths = ConvertTo-Json -Compress -InputObject @{ input = (Join-Path $root 'Panorama.psb'); output = $copy
    stream = [bool]$Stream
    source = (Join-Path $root 'Original.psb')
    prefix = (Join-Path $root 'Panorama')
}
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
        if (paths.stream) withOpenedPsd(paths.source, function(doc) { preview(doc, 'source'); });
        var start = new Date().getTime();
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
        start = new Date().getTime();
        report.reopen = withOpenedPsd(paths.output, function(doc) {
            var state = inspectDoc(doc);
            report.reopenMs = new Date().getTime() - start;
            if (paths.stream) preview(doc, 'reopen');
            return state;
        });
        return toJ(report);
    } finally {
        app.displayDialogs = dialogs;
        app.preferences.rulerUnits = units;
        if (prev) app.activeDocument = prev;
    }
}
'@
$app = New-Object -ComObject Photoshop.Application
$json = $app.DoJavaScript("(function(){`n$common`n$script`nreturn verifyLarge($paths);})()")
[IO.File]::WriteAllText((Join-Path $root 'photoshop.json'), $json, [Text.UTF8Encoding]::new($false))
$result = $json | ConvertFrom-Json
$height = if ($Stream) { 11264 } else { 256 }
foreach ($stage in @($result.open, $result.reopen)) {
    if ($stage.bits -ne 16 -or $stage.w -ne 32768 -or $stage.h -ne $height -or $stage.layerCount -ne 1) { throw 'PSB mismatch' }
}
Write-Output $json
