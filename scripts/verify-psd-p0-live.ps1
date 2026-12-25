#requires -Version 5.1
<#
.SYNOPSIS
  Live Photoshop (Windows COM + ExtendScript) verification for P0 PSD exports.
.DESCRIPTION
  For each PSD path:
    1. Opens it in a dedicated Photoshop session with displayDialogs = NO.
    2. Records bit depth, color mode, resolution, layer names and per-text-layer
       warnings (textWarningLevel != 0 or textKey.oldText), plus text contents.
    3. Renders a flattened RGB PNG via Photoshop for visual comparison.
    4. Saves a Photoshop-native layered copy (PSD), closes it, and reopens that copy
       to verify warnings, bit depth, color mode and text strings survive PS save.
  Writes one <stem>.ps-live.json report per input into -OutDir and prints summaries.
.EXAMPLE
  pwsh -File scripts/verify-psd-p0-live.ps1 -Paths ./out/a.psd,./out/b.psd -OutDir ./out/ps-reports
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Paths,
    [Parameter(Mandatory = $true)][string]$OutDir
)
$ErrorActionPreference = 'Stop'
if ($Paths.Count -eq 0) { throw 'Provide at least one PSD file via -Paths.' }
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$app = New-Object -ComObject Photoshop.Application
$null = $app.DoJavaScript('(function(){ app.displayDialogs = DialogModes.NO; return "ok"; })()')

$commonJs = @'
function toJ(v) {
    if (v === null || v === undefined) return 'null';
    var t = typeof v;
    if (t === 'number' || t === 'boolean') return String(v);
    if (t === 'string') return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '') + '"';
    if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(toJ(v[i])); return '[' + a.join(',') + ']'; }
    var ks = []; for (var k in v) { if (v.hasOwnProperty(k)) ks.push(toJ(k) + ':' + toJ(v[k])); }
    return '{' + ks.join(',') + '}';
}
function inspectDoc(doc) {
    var sid = stringIDToTypeID, texts = [], warnings = 0, allNames = [];
    function visit(g) {
        for (var i = 0; i < g.layers.length; i++) {
            var l = g.layers[i];
            allNames.push(l.name);
            if (l.typename === 'LayerSet') { visit(l); continue; }
            if (l.kind === LayerKind.TEXT) {
                var r = new ActionReference(); r.putIdentifier(sid('layer'), l.id);
                var d = executeActionGet(r);
                var w = (d.hasKey(sid('textWarningLevel')) && d.getInteger(sid('textWarningLevel')) !== 0) ||
                        (d.hasKey(sid('textKey')) && d.getObjectValue(sid('textKey')).hasKey(sid('oldText')) && d.getObjectValue(sid('textKey')).getBoolean(sid('oldText')));
                if (w) warnings++;
                texts.push({ name: l.name, text: String(l.textItem.contents), font: String(l.textItem.font), warn: w ? 1 : 0 });
            }
        }
    }
    visit(doc);
    var top = [];
    for (var j = 0; j < doc.layers.length; j++) top.push(doc.layers[j].name);
    var bits = doc.bitsPerChannel.toString();
    var modeStr = doc.mode.toString();
    return {
        bits: bits.indexOf('SIXTEEN') >= 0 ? 16 : (bits.indexOf('THIRTYTWO') >= 0 ? 32 : 8),
        mode: modeStr.indexOf('CMYK') >= 0 ? 'CMYK' : (modeStr.indexOf('RGB') >= 0 ? 'RGB' : modeStr),
        dpi: Number(doc.resolution), w: Number(doc.width), h: Number(doc.height),
        layerCount: allNames.length, topNamesPS: top, textCount: texts.length, warnings: warnings, texts: texts
    };
}
function renderFlatPng(doc, path) {
    var dup = doc.duplicate('render-png');
    if (dup.mode !== DocumentMode.RGB) dup.changeMode(ChangeMode.RGB);
    if (dup.bitsPerChannel !== BitsPerChannelType.EIGHT) dup.bitsPerChannel = BitsPerChannelType.EIGHT;
    dup.flatten();
    dup.saveAs(new File(path), new PNGSaveOptions(), true);
    dup.close(SaveOptions.DONOTSAVECHANGES);
}
'@

foreach ($rawPath in $Paths) {
    $fullPath = (Get-Item -LiteralPath $rawPath).FullName.Replace('\', '/')
    $stem = [IO.Path]::GetFileNameWithoutExtension($rawPath)
    $outPng = Join-Path $OutDir "$stem.ps-render.png"
    $outResave = Join-Path $OutDir "$stem.ps-resaved.psd"
    $outJson = Join-Path $OutDir "$stem.ps-live.json"
    $template = @'
(function(){
try {
    app.displayDialogs = DialogModes.NO;
    app.preferences.rulerUnits = Units.PIXELS;
    for (var i = app.documents.length - 1; i >= 0; i--) { app.documents[i].close(SaveOptions.DONOTSAVECHANGES); }
    var doc = app.open(new File('__PATH__'));
    var report = { file: '__RAWNAME__', open: inspectDoc(doc) };
    renderFlatPng(doc, '__PNG__');
    var opts = new PhotoshopSaveOptions();
    opts.layers = true;
    doc.saveAs(new File('__RESAVE__'), opts, true);
    doc.close(SaveOptions.DONOTSAVECHANGES);
    var d2 = app.open(new File('__RESAVE__'));
    report.reopen = inspectDoc(d2);
    d2.close(SaveOptions.DONOTSAVECHANGES);
    return toJ(report);
} catch (e) {
    for (var j = app.documents.length - 1; j >= 0; j--) { try { app.documents[j].close(SaveOptions.DONOTSAVECHANGES); } catch(e2) {} }
    return toJ({ error: e.message + ' (line ' + e.line + ')' });
}
})()
'@
    $js = $template.Replace('__PATH__', $fullPath).Replace('__PNG__', ($outPng -replace '\\', '/')).Replace('__RESAVE__', ($outResave -replace '\\', '/'))
    $js = $commonJs + "`n" + $js
    $jsonText = $app.DoJavaScript($js)
    [IO.File]::WriteAllText($outJson, $jsonText, [Text.UTF8Encoding]::new($false))
    $parsed = $jsonText | ConvertFrom-Json
    if ($parsed.error) {
        Write-Output ("$stem : ERROR " + $parsed.error)
    } else {
        Write-Output ("$stem : open bits=$($parsed.open.bits) mode=$($parsed.open.mode) warn=$($parsed.open.warnings)/$($parsed.open.textCount) -> reopen bits=$($parsed.reopen.bits) mode=$($parsed.reopen.mode) warn=$($parsed.reopen.warnings)/$($parsed.reopen.textCount)")
    }
}
