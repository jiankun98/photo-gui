#requires -Version 7.0
<#
Use Photoshop's Type > Update All Text Layers on a private copy of a trusted PSD.
Run on Windows with Photoshop installed. Keep Photoshop idle while this runs.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, ParameterSetName='File')][string]$InputPath,
    [Parameter(Mandatory, ParameterSetName='Active')][switch]$ActiveDocument,
    [Parameter(Mandatory)][string]$OutputPath
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This script requires Photoshop on Windows.' }
if (!$ActiveDocument) {
    $source = (Get-Item -LiteralPath $InputPath).FullName
    if ($source -notlike '*.psd') { throw 'Input must be a PSD file.' }
}
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ($target -notlike '*.psd') { throw 'Output must be a PSD file.' }
if (Test-Path -LiteralPath $target) { throw "Output already exists: $target" }
if (-not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($target))) { throw 'Output directory does not exist.' }

if (-not ('CanvasGui.PhotoshopMenu' -as [type])) {
    Add-Type -Namespace CanvasGui -Name PhotoshopMenu -MemberDefinition @'
    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr command, IntPtr data);
'@
}

$app = New-Object -ComObject Photoshop.Application
$id = [guid]::NewGuid().ToString('N')
$work = Join-Path ([IO.Path]::GetTempPath()) "cg-$id.psd"
$saved = Join-Path ([IO.Path]::GetTempPath()) "cg-$id-updated.psd"

function Invoke-PhotoshopScript([string]$Body) {
    $app.DoJavaScript("(function(){var sid=stringIDToTypeID; $Body`n})()")
}

function Open-TemporaryPsd([string]$Path) {
    $literal = ConvertTo-Json -InputObject ($Path.Replace('\', '/')) -Compress -EscapeHandling EscapeNonAscii
    $null = Invoke-PhotoshopScript @"
var previous = app.displayDialogs;
try {
    app.displayDialogs = DialogModes.NO;
    app.open(new File($literal));
} finally { app.displayDialogs = previous; }
"@
}

function Close-TemporaryPsd {
    $null = Invoke-PhotoshopScript @"
for (var i = app.documents.length - 1; i >= 0; i--) {
    var doc = app.documents[i];
    if (doc.name === 'cg-$id.psd' || doc.name === 'cg-$id-updated.psd')
        doc.close(SaveOptions.DONOTSAVECHANGES);
}
"@
}

function Get-TextState([string]$Path) {
    $name = [IO.Path]::GetFileName($Path)
    $state = Invoke-PhotoshopScript @"
var doc = app.activeDocument, rows = [], warnings = 0;
if (doc.name !== '$name') throw Error('Active document changed');
function visit(group) {
    for (var i = 0; i < group.layers.length; i++) {
        var layer = group.layers[i];
        if (layer.typename === 'LayerSet') { visit(layer); continue; }
        if (layer.kind !== LayerKind.TEXT) continue;
        var ref = new ActionReference();
        ref.putIdentifier(sid('layer'), layer.id);
        var desc = executeActionGet(ref), text = desc.getObjectValue(sid('textKey'));
        if ((desc.hasKey(sid('textWarningLevel')) && desc.getInteger(sid('textWarningLevel')) !== 0) ||
            (text.hasKey(sid('oldText')) && text.getBoolean(sid('oldText')))) warnings++;
        rows.push([encodeURIComponent(layer.name), encodeURIComponent(layer.textItem.contents),
                   encodeURIComponent(layer.textItem.font)].join('|'));
    }
}
visit(doc);
return warnings + ':' + rows.length + ':' + rows.join(';');
"@
    $warnings, $count, $signature = $state -split ':', 3
    return @{ Warnings = [int]$warnings; Count = [int]$count; Signature = $signature }
}

function Update-PhotoshopText {
    # Query Photoshop's menu instead of hard-coding the command number for one build.
    $command = Invoke-PhotoshopScript @'
var ref = new ActionReference();
ref.putProperty(sid('property'), sid('menuBarInfo'));
ref.putEnumerated(sid('application'), sid('ordinal'), sid('targetEnum'));
function find(d) {
    if (d.hasKey(sid('name')) && d.getString(sid('name')) === 'Update All Text Layers' &&
        d.getBoolean(sid('enabled'))) return d.getInteger(sid('command'));
    for (var i = 0; i < d.count; i++) {
        var key = d.getKey(i), type = d.getType(key), result;
        if (type === DescValueType.OBJECTTYPE) {
            result = find(d.getObjectValue(key));
            if (result) return result;
        } else if (type === DescValueType.LISTTYPE) {
            var list = d.getList(key);
            for (var j = 0; j < list.count; j++) {
                if (list.getType(j) !== DescValueType.OBJECTTYPE) continue;
                result = find(list.getObjectValue(j));
                if (result) return result;
            }
        }
    }
    return 0;
}
return find(executeActionGet(ref));
'@
    if ([int]$command -le 0) { throw 'Update All Text Layers is unavailable.' }
    $windows = @(Get-Process Photoshop | Where-Object { $_.MainWindowTitle.StartsWith("cg-$id.psd @") })
    if ($windows.Count -ne 1) { throw 'Cannot confirm the temporary PSD is active.' }
    # WM_COMMAND goes to the active document. Do not switch tabs during this step.
    if (-not [CanvasGui.PhotoshopMenu]::PostMessage($windows[0].MainWindowHandle, 0x111, [int]$command, 0)) {
        throw 'Failed to invoke the Photoshop menu.'
    }
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 300
        if ((Get-TextState $work).Warnings -eq 0) { return }
    }
    throw 'Text warnings remain after updating. Check installed fonts.'
}

try {
    if ($ActiveDocument) {
        $null = Invoke-PhotoshopScript @"
if (!app.documents.length || !/\.psd$/i.test(app.activeDocument.name)) throw Error('Select a PSD first');
app.activeDocument.duplicate('cg-$id.psd');
"@
    } else {
        [IO.File]::Copy($source, $work)
        Open-TemporaryPsd $work
    }
    $before = Get-TextState $work
    if (!$before.Count) { throw 'No editable text layers found.' }
    if ($before.Warnings) { Update-PhotoshopText }
    if ($before.Warnings -or $ActiveDocument) {
        $literal = ConvertTo-Json -InputObject ($saved.Replace('\', '/')) -Compress -EscapeHandling EscapeNonAscii
        $null = Invoke-PhotoshopScript @"
var doc = app.activeDocument, previous = app.displayDialogs;
if (doc.name !== 'cg-$id.psd') throw Error('Active document changed');
try {
    app.displayDialogs = DialogModes.NO;
    var opts = new PhotoshopSaveOptions();
    opts.layers = true;
    doc.saveAs(new File($literal), opts, true);
} finally { app.displayDialogs = previous; }
"@
        if ($ActiveDocument) {
            $after = Get-TextState $work
        } else {
            Close-TemporaryPsd
            Open-TemporaryPsd $saved
            $after = Get-TextState $saved
        }
        if ($after.Warnings -or $after.Count -ne $before.Count -or $after.Signature -cne $before.Signature) {
            throw 'PSD failed text verification. No output written.'
        }
        Close-TemporaryPsd
        [IO.File]::Copy($saved, $target)
    } else {
        Close-TemporaryPsd
        [IO.File]::Copy($work, $target)
    }
    Write-Output "Verified $($before.Count) text layers, warnings $($before.Warnings) -> 0. Output: $target"
    if ($ActiveDocument) { Write-Output 'Reopen the output in Photoshop to confirm the saved layout.' }
} finally {
    Close-TemporaryPsd
    Remove-Item -LiteralPath $work, $saved -Force -ErrorAction SilentlyContinue
}
