// Independent Photoshop controls. Never edit an open document.
function advancedControls(p) {
    var prev = app.documents.length ? app.activeDocument : null;
    var dialogs = app.displayDialogs, units = app.preferences.rulerUnits;
    var stage = 'initializing';
    function save(doc, name) {
        var opts = new PhotoshopSaveOptions(), target = new File(p.out + '/' + name + '.psd');
        if (target.exists) throw Error('File already exists');
        opts.alphaChannels = true; opts.spotColors = true; opts.layers = true;
        doc.saveAs(target, opts, true);
    }
    function color(c,m,y,k) {
        var ink = new SolidColor();
        ink.cmyk.cyan=c; ink.cmyk.magenta=m; ink.cmyk.yellow=y; ink.cmyk.black=k;
        return ink;
    }
    function printControl(bits, edited) {
        stage = 'CMYK' + bits + (edited ? '-expected' : '-source');
        var doc = app.documents.add(480, 288, 72, stage, NewDocumentMode.CMYK, DocumentFill.TRANSPARENT,
            1, bits === 8 ? BitsPerChannelType.EIGHT : BitsPerChannelType.SIXTEEN);
        try {
            doc.activeLayer.name = 'Process';
            doc.selection.select([[24,24],[300,24],[300,264],[24,264]]);
            doc.selection.fill(color(edited ? 100 : 0,25,10,0));
            doc.selection.deselect();
            doc.activeLayer.opacity = 65;
            doc.artLayers.add().name = 'Ink';
            doc.selection.select([[212,58],[416,58],[448,226],[180,226]]);
            doc.selection.fill(color(70,20,0,0)); doc.selection.deselect();
            doc.activeLayer.opacity = 80;
            var spot = doc.channels.add();
            spot.kind = ChannelType.SPOTCOLOR; spot.name = 'Vermilion';
            spot.color = color(0,86,84,0); spot.opacity = 85;
            doc.activeChannels = [spot];
            doc.selection.selectAll();
            var solid = new SolidColor();
            solid.gray.gray = edited ? 100 : 0;
            doc.selection.fill(solid);
            doc.selection.select([[80,99],[380,99],[380,189],[80,189]]);
            solid.gray.gray = edited ? 0 : 100;
            doc.selection.fill(solid); doc.selection.deselect();
            doc.activeChannels = doc.componentChannels;
            spot.visible = true;
            save(doc, stage);
        } finally { doc.close(SaveOptions.DONOTSAVECHANGES); }
    }
    function stackControl(edited, inverse, name) {
        stage = name;
        withOpenedPsd(p.plates + '/Smart-' + (edited ? 'expected' : 'source') + '.psd', function(doc) {
            doc.activeLayer = doc.layers[0];
            if (doc.activeLayer.kind !== LayerKind.SMARTOBJECT) throw Error('Smart object required');
            doc.selection.select([[120,40],[872,16],[950,116],[255,184]]);
            doc.selection.feather(22);
            if (inverse) doc.selection.invert();
            doc.activeLayer.applyGaussianBlur(6);
            executeAction(charIDToTypeID('Invr'), undefined, DialogModes.NO);
            var box = new ActionDescriptor();
            box.putUnitDouble(charIDToTypeID('Rds '), charIDToTypeID('#Pxl'), 4);
            executeAction(stringIDToTypeID('boxblur'), box, DialogModes.NO);
            save(doc, name);
        });
    }
    try {
        app.displayDialogs = DialogModes.NO; app.preferences.rulerUnits = Units.PIXELS;
        for (var i=0; i<2; i++) {
            stackControl(!!i, false, 'Stack-' + (i ? 'expected' : 'source'));
            if (i) stackControl(false, true, 'Mask-expected');
            printControl(8, !!i);
            printControl(16, !!i);
            stage = 'Filter-' + (i ? 'expected' : 'source');
            withOpenedPsd(p.plates + '/Smart-' + (i ? 'expected' : 'source') + '.psd', function(doc) {
                doc.activeLayer = doc.layers[0];
                if (doc.activeLayer.kind !== LayerKind.SMARTOBJECT) throw Error('Smart object required');
                doc.activeLayer.applyGaussianBlur(6);
                save(doc, stage);
            });
        }
        return 'OK ' + app.version;
    } catch (e) { return 'ERROR ' + stage + ' ' + e.message + ' at ' + e.line; }
    finally {
        app.displayDialogs = dialogs; app.preferences.rulerUnits = units;
        if (prev) app.activeDocument = prev;
    }
}
