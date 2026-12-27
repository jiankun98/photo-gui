// Use the ownership and rendering helpers defined in psd-live-check.jsx.
function verifyReflow(paths) {
    var previous = app.documents.length ? app.activeDocument : null;
    var dialogs = app.displayDialogs, units = app.preferences.rulerUnits;
    var report = { version: app.version, file: paths.input }, prefix = paths.prefix;
    function edit(group) {
        for (var i = 0; i < group.layers.length; i++) {
            var layer = group.layers[i];
            if (layer.typename === 'LayerSet') { edit(layer); continue; }
            if (layer.kind !== LayerKind.TEXT) continue;
            var t = layer.textItem;
            // TextItem.contents applies a single style to the whole string.
            // Preserve the original runs by extending only the final range.
            var sid = stringIDToTypeID;
            var ref = new ActionReference(); ref.putIdentifier(sid('textLayer'), layer.id);
            var text = executeActionGet(ref).getObjectValue(sid('textKey'));
            var shape = text.getList(sid('textShape')).getObjectValue(0);
            var onCurve = shape.getEnumerationValue(sid('char')) === sid('onACurve');
            if (!onCurve && t.kind === TextType.PARAGRAPHTEXT) {
                t.width = Number(t.width.as('px')) * 0.86;
                text = executeActionGet(ref).getObjectValue(sid('textKey'));
            }
            var suffix = !onCurve && t.direction === Direction.VERTICAL ? '字' : ' 7';
            var content = text.getString(sid('textKey'));
            text.putString(sid('textKey'), content + suffix);
            var keys = ['textStyleRange', 'paragraphStyleRange'];
            for (var k = 0; k < keys.length; k++) {
                var key = sid(keys[k]), ranges = text.getList(key), updated = new ActionList();
                for (var j = 0; j < ranges.count; j++) {
                    var r = ranges.getObjectValue(j);
                    if (j === ranges.count - 1) r.putInteger(sid('to'), content.length + suffix.length + 1);
                    updated.putObject(ranges.getObjectType(j), r);
                }
                text.putList(key, updated);
            }
            var set = new ActionDescriptor();
            set.putReference(sid('null'), ref);
            set.putObject(sid('to'), sid('textLayer'), text);
            executeAction(sid('set'), set, DialogModes.NO);
        }
    }
    try {
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        var copy = prefix + '.edited.psd';
        if (new File(copy).exists) throw Error('Output exists');
        withOpenedPsd(paths.input, function(doc) {
            report.open = inspectDoc(doc);
            if (!report.open.textCount) throw Error('No editable text');
            renderFlatPng(doc, prefix + '.before.png');
            edit(doc);
            report.edited = inspectDoc(doc);
            renderFlatPng(doc, prefix + '.edited.png');
            var opts = new PhotoshopSaveOptions();
            opts.layers = true;
            doc.saveAs(new File(copy), opts, true);
        });
        withOpenedPsd(copy, function(doc) {
            report.reopen = inspectDoc(doc);
            renderFlatPng(doc, prefix + '.reopen.png');
        });
        for (var i = 0; i < report.open.textCount; i++) {
            var before = report.open.texts[i], after = report.edited.texts[i], saved = report.reopen.texts[i];
            if (before.text === after.text || after.text !== saved.text || before.id !== saved.id)
                throw Error('Text edit failed at ' + before.name);
        }
        return toJ(report);
    } catch (e) { return toJ({ error: e.message + ' at line ' + e.line }); }
    finally {
        try { app.preferences.rulerUnits = units; }
        finally { app.displayDialogs = dialogs; if (previous) app.activeDocument = previous; }
    }
}
