// Photoshop's ExtendScript runtime uses ES3. All positions and font sizes
// supplied by the layout API are in pixels at 72 ppi.
export const photoshopScript = String.raw`function (job) {
  var sid = stringIDToTypeID, doc, owned = false, old = {}, before = app.documents.length;
  var previous = before ? app.activeDocument : null;
  var dialogs = app.displayDialogs, units = app.preferences.rulerUnits, typeUnits = app.preferences.typeUnits;
  function color(hex) {
    var c = new SolidColor();
    c.rgb.hexValue = hex;
    return c;
  }
  function font(name) {
    var face;
    try { face = app.fonts.getByName(name); }
    catch (ignored) { throw Error('Missing PostScript font ' + name); }
    if (face.postScriptName !== name) throw Error('Missing PostScript font ' + name);
    return face;
  }
  function applyRuns(d, runs) {
    var base = d.getList(sid('textStyleRange')).getObjectValue(0);
    var list = new ActionList(), start = 0;
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i], item = new ActionDescriptor(), style = base.getObjectValue(sid('textStyle'));
      item.putInteger(sid('from'), start);
      item.putInteger(sid('to'), r.end + (i === runs.length - 1 ? 1 : 0));
      start = r.end;
      if (r.font) {
        var face = font(r.font);
        style.putString(sid('fontPostScriptName'), face.postScriptName);
        style.putString(sid('fontName'), face.family);
        style.putString(sid('fontStyleName'), face.style);
      }
      if (r.size) {
        style.putUnitDouble(charIDToTypeID('Sz  '), charIDToTypeID('#Pnt'), r.size);
        style.putUnitDouble(sid('impliedFontSize'), charIDToTypeID('#Pnt'), r.size);
      }
      if (r.tracking !== undefined) style.putInteger(sid('tracking'), r.tracking);
      if (r.color) {
        var ink = new ActionDescriptor();
        ink.putDouble(sid('red'), parseInt(r.color.substr(0, 2), 16));
        ink.putDouble(sid('grain'), parseInt(r.color.substr(2, 2), 16));
        ink.putDouble(sid('blue'), parseInt(r.color.substr(4, 2), 16));
        style.putObject(sid('color'), sid('RGBColor'), ink);
      }
      item.putObject(sid('textStyle'), sid('textStyle'), style);
      list.putObject(sid('textStyleRange'), item);
    }
    d.putList(sid('textStyleRange'), list);
  }
  function curve(d, knots) {
    var shape = d.getList(sid('textShape')).getObjectValue(0), points = [];
    for (var i = 0; i < knots.length; i++) {
      var p = new PathPointInfo(), knot = knots[i];
      p.kind = PointKind.SMOOTHPOINT;
      p.anchor = knot.anchor;
      p.leftDirection = knot.left;
      p.rightDirection = knot.right;
      points.push(p);
    }
    var sub = new SubPathInfo();
    sub.closed = false;
    sub.operation = ShapeOperation.SHAPEADD;
    sub.entireSubPath = points;
    var path = doc.pathItems.add('Type curve', [sub]);
    var ref = new ActionReference();
    ref.putProperty(sid('property'), sid('pathContents'));
    ref.putName(sid('path'), path.name);
    shape.putObject(sid('path'), sid('pathClass'), executeActionGet(ref).getObjectValue(sid('pathContents')));
    shape.putEnumerated(sid('char'), sid('char'), sid('onACurve'));
    var range = new ActionDescriptor();
    range.putDouble(sid('saturation'), 0);
    range.putDouble(sid('end'), knots.length - 1);
    shape.putObject(sid('tRange'), sid('range'), range);
    var list = new ActionList();
    list.putObject(sid('textShape'), shape);
    d.putList(sid('textShape'), list);
    return path;
  }
  function add(spec) {
    var layer = doc.artLayers.add();
    if (spec.kind === 'rect') {
      var x = spec.x, y = spec.y, w = spec.width, h = spec.height;
      doc.selection.select([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
      doc.selection.fill(color(spec.color));
      doc.selection.deselect();
    } else {
      layer.kind = LayerKind.TEXT;
      var t = layer.textItem, layout = spec.layout;
      if (layout.type === 'paragraph') {
        t.kind = TextType.PARAGRAPHTEXT;
        t.width = layout.width;
        t.height = layout.height;
      }
      if (layout.type === 'vertical') t.direction = Direction.VERTICAL;
      t.font = font(spec.font).postScriptName;
      t.size = spec.size;
      t.position = [spec.x, spec.y];
      t.color = color(spec.color);
      t.contents = spec.text;
      if (spec.alignment) t.justification = {left:Justification.LEFT, center:Justification.CENTER, right:Justification.RIGHT}[spec.alignment];
      if (spec.tracking !== undefined) t.tracking = spec.tracking;
      if (spec.leading) { t.useAutoLeading = false; t.leading = spec.leading; }
      if (layout.type === 'arc') { t.warpStyle = WarpStyle.ARC; t.warpBend = layout.bend; }
      if (spec.styles || layout.type === 'curve') {
        var ref = new ActionReference();
        ref.putIdentifier(sid('textLayer'), layer.id);
        var d = executeActionGet(ref).getObjectValue(sid('textKey'));
        if (spec.styles) applyRuns(d, spec.styles);
        var path = layout.type === 'curve' ? curve(d, layout.knots) : null;
        var set = new ActionDescriptor();
        set.putReference(sid('null'), ref);
        set.putObject(sid('to'), sid('textLayer'), d);
        executeAction(sid('set'), set, DialogModes.NO);
        if (path) path.remove();
      }
      if (t.contents !== spec.text) throw Error('Text changed on ' + spec.name);
    }
    layer.name = spec.name;
  }
  function count(group, all) {
    var n = 0;
    for (var i = 0; i < group.layers.length; i++) {
      var l = group.layers[i];
      if (l.typename === 'LayerSet') n += (all ? 1 : 0) + count(l, all);
      else if (all || l.kind === LayerKind.TEXT) n++;
    }
    return n;
  }
  try {
    app.displayDialogs = DialogModes.NO;
    app.preferences.rulerUnits = Units.PIXELS;
    app.preferences.typeUnits = TypeUnits.POINTS;
    var layout = job.layout;
    for (var i = 0; i < before; i++) old[app.documents[i].id] = true;
    doc = layout ? app.documents.add(layout.width, layout.height, 72, 'Typography', NewDocumentMode.RGB,
      layout.background === 'white' ? DocumentFill.WHITE : DocumentFill.TRANSPARENT) : app.open(new File(job.input));
    owned = doc && app.documents.length === before + 1 && !old[doc.id];
    if (!owned) throw Error('Cannot establish document ownership');
    if (layout) {
      for (var n = 0; n < layout.layers.length; n++) add(layout.layers[n]);
    }
    var from = doc.colorProfileName, textCount = count(doc);
    if (job.transform) {
      if (String(doc.colorProfileType).indexOf('NONE') >= 0) throw Error('An embedded source ICC profile is required');
      var tr = job.transform;
      if (tr.flatten) { doc.flatten(); textCount = 0; }
      var layerCount = count(doc, true);
      var intents = {relative:Intent.RELATIVECOLORIMETRIC, perceptual:Intent.PERCEPTUAL,
                     absolute:Intent.ABSOLUTECOLORIMETRIC, saturation:Intent.SATURATION};
      if (from !== tr.profile) doc.convertProfile(tr.profile, intents[tr.intent], tr.blackPoint, tr.dither);
      if (doc.colorProfileName !== tr.profile || count(doc) !== textCount || count(doc, true) !== layerCount)
        throw Error('Profile or layer count mismatch');
    }
    var options = new PhotoshopSaveOptions();
    options.layers = true;
    options.embedColorProfile = true;
    doc.saveAs(new File(job.target), options, true);
    return ['OK', app.version, from, doc.colorProfileName, doc.mode, doc.bitsPerChannel, textCount].join('\t');
  } catch (e) {
    return 'Photoshop: ' + e.message + ' (line ' + e.line + ')';
  } finally {
    try { if (owned) doc.close(SaveOptions.DONOTSAVECHANGES); }
    finally {
      app.preferences.typeUnits = typeUnits;
      app.preferences.rulerUnits = units;
      app.displayDialogs = dialogs;
      if (previous) app.activeDocument = previous;
    }
  }
}`;
