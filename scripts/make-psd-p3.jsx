// Photoshop ExtendScript. Creates only new documents in a caller-supplied empty directory.
function makeTypography(directory) {
    var previous = app.documents.length ? app.activeDocument : null;
    var dialogs = app.displayDialogs, units = app.preferences.rulerUnits, typeUnits = app.preferences.typeUnits;
    var doc, sid = stringIDToTypeID;
    function color(hex) { var c = new SolidColor(); c.rgb.hexValue = hex; return c; }
    function block(name, x, y, w, h, hex) {
        var layer = doc.artLayers.add();
        layer.name = name;
        doc.selection.select([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
        doc.selection.fill(color(hex)); doc.selection.deselect();
    }
    function label(name, content, font, size, x, y, ink, mode) {
        var layer = doc.artLayers.add();
        layer.kind = LayerKind.TEXT;
        var t = layer.textItem;
        if (mode === 'box') { t.kind = TextType.PARAGRAPHTEXT; t.width = 532; t.height = 185; }
        if (mode === 'vertical') t.direction = Direction.VERTICAL;
        t.font = font;
        t.size = size; t.position = [x,y]; t.color = color(ink); t.contents = content;
        if (mode === 'arc') { t.warpStyle = WarpStyle.ARC; t.warpBend = 22; }
        layer.name = name;
        return layer;
    }
    function rich(layer) {
        var ref = new ActionReference(); ref.putIdentifier(sid('textLayer'), layer.id);
        var text = executeActionGet(ref).getObjectValue(sid('textKey'));
        var original = text.getList(sid('textStyleRange')).getObjectValue(0);
        var list = new ActionList(), ends = [0, 5, 10, layer.textItem.contents.length + 1];
        for (var i = 0; i < 3; ++i) {
            var run = new ActionDescriptor(), style = original.getObjectValue(sid('textStyle'));
            run.putInteger(sid('from'), ends[i]); run.putInteger(sid('to'), ends[i + 1]);
            if (i === 1) {
                style.putString(sid('fontPostScriptName'), 'Arial-BoldMT');
                style.putString(sid('fontName'), 'Arial');
                style.putString(sid('fontStyleName'), 'Bold');
                style.putUnitDouble(charIDToTypeID('Sz  '), charIDToTypeID('#Pnt'), 63);
                style.putUnitDouble(sid('impliedFontSize'), charIDToTypeID('#Pnt'), 63);
                style.putInteger(sid('tracking'), 65);
                var ink = new ActionDescriptor();
                ink.putDouble(sid('red'), 202); ink.putDouble(sid('grain'), 60); ink.putDouble(sid('blue'), 24);
                style.putObject(sid('color'), sid('RGBColor'), ink);
            }
            run.putObject(sid('textStyle'), sid('textStyle'), style);
            list.putObject(sid('textStyleRange'), run);
        }
        text.putList(sid('textStyleRange'), list);
        var set = new ActionDescriptor(); set.putReference(sid('null'), ref);
        set.putObject(sid('to'), sid('textLayer'), text); executeAction(sid('set'), set, DialogModes.NO);
    }
    function save(name) {
        var file = new File(directory + '/' + name + '.psd');
        if (file.exists) throw Error('Output exists ' + name);
        var options = new PhotoshopSaveOptions(); options.layers = true;
        doc.saveAs(file, options, true);
    }
    try {
        app.displayDialogs = DialogModes.NO; app.preferences.rulerUnits = Units.PIXELS;
        app.preferences.typeUnits = TypeUnits.POINTS;
        doc = app.documents.add(1000, 1180, 72, 'Type atlas', NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
        var navy = '172A40', red = 'CD411D', ivory = 'FAF6E9', grey = '50687A';
        block('Paper',0,0,1000,1180,ivory);
        block('Left rule',48,52,7,1076,red);
        block('Column',735,52,209,1076,navy);
        block('Divider',90,299,600,3,navy);
        block('Footer rule',90,1034,600,2,navy);
        label('Index','TYPE ATLAS     /     03', 'Arial-BoldMT', 19,90,81,red);
        label('Display','FORM', 'Arial-BoldMT', 162,80,225,navy);
        label('Subhead','字形与节奏     /     Typography', 'NotoSansSC-Regular', 26,90,272,grey);
        rich(label('Mixed','Type meets form', 'ArialMT', 42,90,391,navy));
        label('Paragraph','The rhythm of a line changes as the measure narrows. A paragraph holds its shape while the words flow from line to line.', 'ArialMT', 28,92,435,navy,'box');
        label('Vertical','文字排版研究', 'NotoSansSC-Regular', 66,840,115,ivory,'vertical');
        label('Arc','ORBITAL', 'Arial-BoldMT', 63,110,774,red,'arc');
        label('Arabic','اللغة العربية  ٢٠٢٦', 'ArialMT', 38,94,870,navy);
        label('Thai','ตัวอักษรไทย  2569', 'Tahoma', 33,94,940,navy);
        label('Variable','AXES   0123456789', 'Bahnschrift', 31,94,1002,grey);
        label('Edition','EDITION    03    /    2026', 'ArialMT', 19,92,1090,navy);
        save('Atlas');
        doc.close(SaveOptions.DONOTSAVECHANGES);
        doc = null;
        doc = app.documents.add(860, 360, 72, 'Path proof', NewDocumentMode.RGB, DocumentFill.WHITE);
        var layer = label('Bezier', 'Typography along a curve', 'ArialMT', 38, 0, 0, navy);
        var ref = new ActionReference();
        ref.putIdentifier(sid('textLayer'), layer.id);
        var text = executeActionGet(ref).getObjectValue(sid('textKey'));
        var shape = text.getList(sid('textShape')).getObjectValue(0);
        var pts=[];
        for(var i=0;i<3;i++){
        var p=new PathPointInfo();p.kind=PointKind.SMOOTHPOINT;
        var x=i*300+100,y=i===1?70:215;
        p.anchor=[x,y];p.leftDirection=[x+110,y];p.rightDirection=[x-110,y];pts.push(p)}
        var sub=new SubPathInfo();sub.closed=false;sub.operation=ShapeOperation.SHAPEADD;sub.entireSubPath=pts;
        var path=doc.pathItems.add("Arc", [sub]);
        var pr=new ActionReference();pr.putProperty(sid("property"),sid("pathContents"));pr.putName(sid("path"),"Arc");
        var pd=executeActionGet(pr).getObjectValue(sid("pathContents"));
        shape.putObject(sid('path'),sid('pathClass'),pd);
        shape.putEnumerated(sid('char'),sid('char'),sid('onACurve'));
        var range = new ActionDescriptor();
        range.putDouble(sid('saturation'), 0);
        range.putDouble(sid('end'), 2);
        shape.putObject(sid('tRange'), sid('range'), range);
        var list=new ActionList();list.putObject(sid('textShape'),shape);text.putList(sid('textShape'),list);
        var set=new ActionDescriptor(); set.putReference(sid('null'),ref);set.putObject(sid('to'),sid('textLayer'),text);
        executeAction(sid('set'),set,DialogModes.NO);
        path.remove();
        save('Path');
        return 'Photoshop ' + app.version + ' saved Atlas and Path';
    } catch (e) { return 'ERROR ' + e.message + ' at ' + e.line; }
    finally {
        if (doc) doc.close(SaveOptions.DONOTSAVECHANGES);
        app.preferences.typeUnits = typeUnits; app.preferences.rulerUnits = units;
        app.displayDialogs = dialogs;
        if (previous) app.activeDocument = previous;
    }
}
