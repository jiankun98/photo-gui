// ExtendScript for verify-psd-p0-live.ps1. Run inside the caller's Photoshop session.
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
    var sid = stringIDToTypeID, texts = [], nativeLayers = [], warnings = 0, allNames = [];
    function visit(g) {
        for (var i = 0; i < g.layers.length; i++) {
            var l = g.layers[i];
            allNames.push(l.name);
            if (l.typename === 'LayerSet') { visit(l); continue; }
            var r = new ActionReference(); r.putIdentifier(sid('layer'), l.id);
            var d = executeActionGet(r);
            var mask = d.hasKey(sid('hasUserMask')) && d.getBoolean(sid('hasUserMask'));
            var effects = d.hasKey(sid('layerEffects'));
            if (mask || l.grouped || effects) {
                nativeLayers.push({ name: l.name, mask: mask, clipping: !!l.grouped, effects: effects });
            }
            if (l.kind === LayerKind.TEXT) {
                var w = (d.hasKey(sid('textWarningLevel')) && d.getInteger(sid('textWarningLevel')) !== 0) ||
                        (d.hasKey(sid('textKey')) && d.getObjectValue(sid('textKey')).hasKey(sid('oldText')) && d.getObjectValue(sid('textKey')).getBoolean(sid('oldText')));
                if (w) warnings++;
                texts.push({ id: l.id, name: l.name, text: String(l.textItem.contents).replace(/\r/g, '\n'), font: String(l.textItem.font), warn: w ? 1 : 0 });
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
        nativeLayers: nativeLayers, layerCount: allNames.length, topNamesPS: top, textCount: texts.length, warnings: warnings, texts: texts
    };
}
function renderFlatPng(doc, path, compareSRGB) {
    var dup = doc.duplicate('render-png');
    try {
        if (compareSRGB) {
            // Compare rendered appearances, including blend modes, in one display space.
            dup.flatten();
            if (dup.colorProfileName !== 'sRGB IEC61966-2.1')
                dup.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false);
            if (dup.colorProfileName !== 'sRGB IEC61966-2.1') throw Error('Proofing profile mismatch');
        }
        if (dup.mode !== DocumentMode.RGB) dup.changeMode(ChangeMode.RGB);
        if (dup.bitsPerChannel !== BitsPerChannelType.EIGHT) dup.bitsPerChannel = BitsPerChannelType.EIGHT;
        dup.flatten();
        dup.saveAs(new File(path), new PNGSaveOptions(), true);
    } finally {
        dup.close(SaveOptions.DONOTSAVECHANGES);
    }
}

function withOpenedPsd(path, inspect) {
    var file = new File(path), count = app.documents.length, existing = {};
    for (var i = 0; i < count; i++) {
        var other = app.documents[i], fullName = null;
        existing[other.id] = true;
        // Never-saved documents have no fullName.
        try { fullName = other.fullName; } catch (ignored) {}
        if (fullName && fullName.fsName.toLowerCase() === file.fsName.toLowerCase()) {
            throw Error('Document already open: ' + path);
        }
    }
    var doc = app.open(file);
    // Photoshop can return an existing document, e.g. through a path alias.
    if (!doc || app.documents.length !== count + 1 || existing[doc.id]) {
        throw Error('Cannot confirm ownership of opened document: ' + path);
    }
    try {
        return inspect(doc);
    } finally {
        doc.close(SaveOptions.DONOTSAVECHANGES);
    }
}

function editFirstText(group) {
    for (var i = 0; i < group.layers.length; i++) {
        var layer = group.layers[i];
        if (layer.typename === 'LayerSet') {
            if (editFirstText(layer)) return true;
        } else if (layer.kind === LayerKind.TEXT) {
            layer.textItem.contents = String(layer.textItem.contents) + ' 7';
            return true;
        }
    }
    return false;
}

function verifyPsd(paths) {
    var active = app.documents.length ? app.activeDocument : null;
    var dialogs = app.displayDialogs, units = app.preferences.rulerUnits;
    try {
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        var report = { file: paths.input, version: String(app.version), os: String($.os) };
        report.open = withOpenedPsd(paths.input, function (doc) {
            var info = inspectDoc(doc);
            if (paths.compareSRGB) info.profile = doc.colorProfileName;
            renderFlatPng(doc, paths.png, paths.compareSRGB);
            if (paths.editText) {
                if (!editFirstText(doc)) throw Error('No text to edit');
                report.edited = inspectDoc(doc);
            }
            var opts = new PhotoshopSaveOptions();
            opts.layers = true;
            opts.alphaChannels = true;
            opts.spotColors = true;
            doc.saveAs(new File(paths.copy), opts, true);
            return info;
        });
        report.reopen = withOpenedPsd(paths.copy, inspectDoc);
        if (paths.editText) {
            if (report.reopen.textCount !== report.open.textCount) throw Error('Text count changed');
            for (var i = 0; i < report.open.textCount; i++) {
                var expected = report.open.texts[i].text + (i === 0 ? ' 7' : '');
                if (report.edited.texts[i].text !== expected || report.reopen.texts[i].text !== expected) {
                    throw Error('Text mismatch at ' + report.open.texts[i].name);
                }
            }
        }
        return toJ(report);
    } catch (e) {
        return toJ({ file: paths.input, error: e.message + ' (line ' + e.line + ')' });
    } finally {
        try {
            app.preferences.rulerUnits = units;
        } finally {
            app.displayDialogs = dialogs;
            if (active) app.activeDocument = active;
        }
    }
}
