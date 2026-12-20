// canvas-gui Figma bridge plugin (runs inside the official Figma client).
// Exports the current page as canvas-gui.figma-bridge JSON or imports bridge JSON into the page.
/* global figma, __html__ */

figma.showUI(__html__, { width: 420, height: 560 });

const BRIDGE_FORMAT = 'canvas-gui.figma-bridge';

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function sniffMime(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  return 'image/png';
}

// Figma stores the transform from node coordinates into gradient coordinates.
function gradientHandlesFromTransform(matrix) {
  const fallback = [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }];
  if (!Array.isArray(matrix) || !Array.isArray(matrix[0]) || !Array.isArray(matrix[1])) return fallback;
  const [a, c, tx] = matrix[0];
  const [b, d, ty] = matrix[1];
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return fallback;
  return [[0, 0.5], [1, 0.5], [0, 1]].map(([x, y]) => ({
    x: (d * (x - tx) - c * (y - ty)) / det,
    y: (-b * (x - tx) + a * (y - ty)) / det
  }));
}

function gradientTransformFromHandles(handles) {
  if (!Array.isArray(handles) || handles.length < 2) return [[1, 0, 0], [0, 1, 0]];
  const [p, q] = handles;
  const r = handles[2] || { x: p.x - (q.y - p.y) / 2, y: p.y + (q.x - p.x) / 2 };
  const ux = q.x - p.x, uy = q.y - p.y, vx = r.x - p.x, vy = r.y - p.y;
  const det = ux * vy - uy * vx;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return [[1, 0, 0], [0, 1, 0]];
  const a = vy / det, c = -vx / det, b = -uy / (2 * det), d = ux / (2 * det);
  return [[a, c, -a * p.x - c * p.y], [b, d, 0.5 - b * p.x - d * p.y]];
}

function serializePaint(paint) {
  const out = { type: paint.type, visible: paint.visible !== false, opacity: paint.opacity === undefined ? 1 : paint.opacity };
  if (paint.type === 'SOLID') out.color = paint.color;
  if (paint.type && paint.type.indexOf('GRADIENT_') === 0) {
    out.gradientStops = (paint.gradientStops || []).map((stop) => ({ position: stop.position, color: stop.color }));
    out.gradientHandlePositions = gradientHandlesFromTransform(paint.gradientTransform);
  }
  if (paint.type === 'IMAGE' && paint.imageHash) {
    out.imageHash = paint.imageHash;
    out.scaleMode = paint.scaleMode || 'FILL';
  }
  return out;
}

async function collectImage(hash, images) {
  if (!hash || images[hash]) return;
  try {
    const image = figma.getImageByHash(hash);
    if (!image) return;
    const bytes = await image.getBytesAsync();
    images[hash] = {
      mime: sniffMime(bytes),
      base64: bytesToBase64(bytes),
      width: image.width || Math.max(1, Math.round(image.width || 1)),
      height: image.height || Math.max(1, Math.round(image.height || 1))
    };
  } catch (error) {
    // Missing image remains unreferenced; plugin status reports aggregate counts.
  }
}

async function serializeNode(node, images, depth) {
  if (!node || depth > 64) return undefined;
  const out = {
    id: node.id,
    name: node.name || node.type,
    type: node.type
  };
  if (typeof node.x === 'number') out.x = node.x;
  if (typeof node.y === 'number') out.y = node.y;
  if (typeof node.width === 'number') out.width = node.width;
  if (typeof node.height === 'number') out.height = node.height;
  if (typeof node.visible === 'boolean') out.visible = node.visible;
  if (typeof node.locked === 'boolean') out.locked = node.locked;
  if (typeof node.opacity === 'number') out.opacity = node.opacity;
  if (typeof node.blendMode === 'string') out.blendMode = node.blendMode;
  if (typeof node.rotation === 'number') out.rotation = node.rotation;
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) out.cornerRadius = node.cornerRadius;
  if (typeof node.isMask === 'boolean') out.isMask = node.isMask;
  if (typeof node.isMask === 'boolean' && node.isMask) out.hasClippingMask = true;
  if (Array.isArray(node.effects) && node.effects.length > 0) {
    out.effects = node.effects.map((effect) => ({
      type: effect.type,
      visible: effect.visible !== false,
      radius: effect.radius,
      spread: effect.spread,
      offset: effect.offset,
      color: effect.color,
      blendMode: effect.blendMode
    }));
  }
  if (Array.isArray(node.strokes) && node.strokes.length > 0) {
    out.strokes = node.strokes.map(serializePaint);
    out.strokeWeight = node.strokeWeight;
    out.strokeAlign = node.strokeAlign;
    if (Array.isArray(node.dashPattern)) out.strokeDashes = node.dashPattern;
  }
  if (Array.isArray(node.fills) && node.fills.length > 0) {
    out.fills = node.fills.map(serializePaint);
    for (const paint of node.fills) {
      if (paint && paint.type === 'IMAGE' && paint.imageHash) await collectImage(paint.imageHash, images);
    }
  }
  if (node.type === 'TEXT') {
    out.characters = node.characters || '';
    const style = {};
    if (node.fontName && typeof node.fontName === 'object') style.fontName = node.fontName;
    if (typeof node.fontSize === 'number') style.fontSize = node.fontSize;
    if (typeof node.textAlignHorizontal === 'string') style.textAlignHorizontal = node.textAlignHorizontal;
    if (node.lineHeight) style.lineHeight = node.lineHeight;
    if (node.letterSpacing) style.letterSpacing = node.letterSpacing;
    if (typeof node.textDecoration === 'string') style.textDecoration = node.textDecoration;
    out.style = style;
    if (typeof node.getStyledTextSegments === 'function') {
      try {
        const segments = node.getStyledTextSegments(['fontName', 'fontSize', 'textDecoration', 'letterSpacing', 'lineHeight', 'fills']);
        out.styledTextSegments = segments.map((segment) => ({
          characters: segment.characters,
          style: { fontName: segment.fontName, fontSize: segment.fontSize, textDecoration: segment.textDecoration,
            letterSpacing: segment.letterSpacing, lineHeight: segment.lineHeight },
          fills: (segment.fills || []).map(serializePaint)
        }));
      } catch (error) { /* retain the base text style */ }
    }
  }
  if (node.type === 'VECTOR' && Array.isArray(node.vectorPaths)) {
    out.vectorPaths = node.vectorPaths.map((path) => ({ windingRule: path.windingRule, data: path.data }));
  }
  if (node.type === 'INSTANCE') {
    const main = node.mainComponent;
    if (main && main.id) out.componentId = main.id;
    if (node.componentId) out.componentId = out.componentId || node.componentId;
  }
  if (node.children && Array.isArray(node.children) && node.type !== 'INSTANCE') {
    const children = [];
    for (let i = 0; i < node.children.length; i++) {
      const child = await serializeNode(node.children[i], images, depth + 1);
      if (child) children.push(child);
    }
    out.children = children;
  }
  return out;
}

async function handleExport() {
  const images = {};
  const page = figma.currentPage;
  const pageNode = await serializeNode(page, images, 0);
  const payload = {
    format: BRIDGE_FORMAT,
    version: 1,
    name: figma.root.name,
    plugin: 'canvas-gui-bridge-local',
    images,
    document: {
      id: 'document',
      name: figma.root.name,
      type: 'DOCUMENT',
      children: [pageNode]
    }
  };
  figma.ui.postMessage({ type: 'export-result', payload });
}

function toFigmaColor(color) {
  if (!color) return { r: 0, g: 0, b: 0, a: 1 };
  return { r: color.r || 0, g: color.g || 0, b: color.b || 0, a: color.a === undefined ? 1 : color.a };
}

function convertPaint(paint, imageMap) {
  if (!paint) return undefined;
  const out = { type: paint.type, visible: paint.visible !== false, opacity: paint.opacity === undefined ? 1 : paint.opacity };
  if (paint.type === 'SOLID') {
    const color = toFigmaColor(paint.color);
    out.color = { r: color.r, g: color.g, b: color.b };
    out.opacity *= color.a;
  } else if (paint.type && paint.type.indexOf('GRADIENT_') === 0) {
    out.gradientStops = (paint.gradientStops || []).map((stop) => ({ position: stop.position, color: toFigmaColor(stop.color) }));
    out.gradientTransform = gradientTransformFromHandles(paint.gradientHandlePositions);
  } else if (paint.type === 'IMAGE') {
    const hash = imageMap[paint.imageHash];
    if (!hash) return undefined;
    out.imageHash = hash;
    out.scaleMode = paint.scaleMode || 'FILL';
  }
  return out;
}

function applyCommon(node, data) {
  if (data.name) node.name = data.name;
  if (typeof data.opacity === 'number') node.opacity = Math.max(0, Math.min(1, data.opacity));
  if (typeof data.visible === 'boolean') node.visible = data.visible;
  if (typeof data.locked === 'boolean') node.locked = data.locked;
  if (typeof data.blendMode === 'string') {
    const mapped = data.blendMode.toUpperCase().replace(/ /g, '_');
    try { node.blendMode = mapped; } catch (error) { /* keep default */ }
  }
  if (typeof data.rotation === 'number' && data.rotation !== 0) {
    try { node.rotation = data.rotation; } catch (error) { /* keep default */ }
  }
  if (typeof data.cornerRadius === 'number') {
    try { node.cornerRadius = data.cornerRadius; } catch (error) { /* not supported */ }
  }
  if (typeof data.x === 'number' && typeof data.y === 'number') {
    node.x = data.x;
    node.y = data.y;
  }
}

function applyPaints(node, data, imageMap) {
  if (Array.isArray(data.fills)) {
    const fills = data.fills.map((paint) => convertPaint(paint, imageMap)).filter(Boolean);
    try { node.fills = fills; } catch (error) { /* some node types do not accept fills */ }
  }
  if (Array.isArray(data.strokes)) {
    const strokes = data.strokes.map((paint) => convertPaint(paint, imageMap)).filter(Boolean);
    try {
      node.strokes = strokes;
      if (typeof data.strokeWeight === 'number') node.strokeWeight = data.strokeWeight;
      if (data.strokeAlign) node.strokeAlign = data.strokeAlign;
      if (Array.isArray(data.strokeDashes)) node.dashPattern = data.strokeDashes;
    } catch (error) { /* ignore */ }
  }
  if (Array.isArray(data.effects)) {
    try {
      node.effects = data.effects.map((effect) => {
        const base = {
          type: effect.type,
          visible: effect.visible !== false,
          radius: effect.radius || 0
        };
        if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
          base.color = toFigmaColor(effect.color);
          base.offset = effect.offset || { x: 0, y: 0 };
          base.spread = effect.spread || 0;
          base.blendMode = effect.blendMode || 'NORMAL';
        }
        return base;
      });
    } catch (error) { /* ignore */ }
  }
}

async function applyTextRanges(node, data, imageMap, warnings) {
  let start = 0;
  for (const segment of data.styledTextSegments || []) {
    const end = start + (segment.characters || '').length;
    if (end > start && end <= node.characters.length) {
      const range = segment.style || {};
      try {
        if (range.fontName) {
          await figma.loadFontAsync(range.fontName);
          node.setRangeFontName(start, end, range.fontName);
        }
        if (typeof range.fontSize === 'number') node.setRangeFontSize(start, end, range.fontSize);
        if (range.textDecoration) node.setRangeTextDecoration(start, end, range.textDecoration);
        if (range.letterSpacing) node.setRangeLetterSpacing(start, end, range.letterSpacing);
        if (range.lineHeight) node.setRangeLineHeight(start, end, range.lineHeight);
        if (Array.isArray(segment.fills)) node.setRangeFills(start, end, segment.fills.map((paint) => convertPaint(paint, imageMap)).filter(Boolean));
      } catch (error) {
        warnings.push('Text range could not be fully applied in "' + (data.name || data.id) + '".');
      }
    }
    start = end;
  }
}

async function createFigmaNode(data, parent, imageMap, warnings, context) {
  if (!data || !data.type) return undefined;
  let node;
  const type = String(data.type).toUpperCase();
  if (type === 'FRAME' || type === 'SECTION') {
    node = figma.createFrame();
    parent.appendChild(node);
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
    if (type === 'FRAME') node.clipsContent = data.clipsContent !== false;
  } else if (type === 'GROUP') {
    node = figma.createFrame();
    parent.appendChild(node);
    node.fills = [];
    node.clipsContent = false;
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
  } else if (type === 'COMPONENT' || type === 'COMPONENT_SET') {
    node = figma.createComponent();
    parent.appendChild(node);
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
  } else if (type === 'RECTANGLE') {
    node = figma.createRectangle();
    parent.appendChild(node);
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
  } else if (type === 'ELLIPSE') {
    node = figma.createEllipse();
    parent.appendChild(node);
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
  } else if (type === 'VECTOR') {
    node = figma.createVector();
    parent.appendChild(node);
    if (Array.isArray(data.vectorPaths)) {
      try {
        node.vectorPaths = data.vectorPaths.map((path) => ({
          windingRule: path.windingRule || 'NONZERO',
          data: path.data || ''
        }));
      } catch (error) { /* keep empty vector */ }
    }
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
  } else if (type === 'TEXT') {
    node = figma.createText();
    parent.appendChild(node);
    const style = data.style || data;
    let fontName = style.fontName || { family: 'Inter', style: 'Regular' };
    try {
      await figma.loadFontAsync(fontName);
    } catch (error) {
      warnings.push('Font "' + fontName.family + ' ' + fontName.style + '" unavailable; using Inter Regular.');
      fontName = { family: 'Inter', style: 'Regular' };
      await figma.loadFontAsync(fontName);
    }
    node.fontName = fontName;
    if (typeof style.fontSize === 'number') node.fontSize = style.fontSize;
    if (style.textAlignHorizontal) node.textAlignHorizontal = style.textAlignHorizontal;
    if (typeof style.letterSpacing === 'object' && style.letterSpacing) node.letterSpacing = style.letterSpacing;
    if (typeof style.lineHeight === 'object' && style.lineHeight) node.lineHeight = style.lineHeight;
    if (typeof style.textDecoration === 'string') node.textDecoration = style.textDecoration;
    node.characters = data.characters || '';
  } else if (type === 'INSTANCE') {
    node = figma.createFrame();
    parent.appendChild(node);
    node.fills = [];
    node.resize(Math.max(1, data.width || 1), Math.max(1, data.height || 1));
    context.instances.push({ data, placeholder: node, parent });
  } else {
    warnings.push('Unsupported node type "' + type + '" skipped.');
    return undefined;
  }
  if (typeof data.width === 'number' && typeof data.height === 'number' && typeof node.resize === 'function' && type !== 'TEXT' && type !== 'VECTOR') {
    node.resize(Math.max(1, data.width), Math.max(1, data.height));
  }
  applyCommon(node, data);
  applyPaints(node, data, imageMap);
  if (type === 'COMPONENT' || type === 'COMPONENT_SET') {
    if (data.id) context.components[data.id] = node;
    if (data.componentKey) context.components[data.componentKey] = node;
  }
  if (type === 'TEXT') await applyTextRanges(node, data, imageMap, warnings);
  if (data.isMask === true) {
    try { node.isMask = true; } catch (error) { /* ignore */ }
  }
  if (Array.isArray(data.children)) {
    for (const child of data.children) {
      await createFigmaNode(child, node, imageMap, warnings, context);
    }
  }
  return node;
}

function resolveLocalInstances(context, warnings) {
  for (const entry of context.instances) {
    const { data, placeholder, parent } = entry;
    const component = context.components[data.componentId];
    if (!component) {
      warnings.push('Instance "' + (data.name || data.id) + '" has no local component; a frame placeholder was kept.');
      continue;
    }
    try {
      const index = parent.children.indexOf(placeholder);
      const instance = component.createInstance();
      if (index >= 0) parent.insertChild(index, instance); else parent.appendChild(instance);
      if (data.width && data.height) instance.resize(Math.max(1, data.width), Math.max(1, data.height));
      applyCommon(instance, data);
      placeholder.remove();
      if (data.overrides && Object.keys(data.overrides).length) {
        warnings.push('Overrides for instance "' + (data.name || data.id) + '" were not applied.');
      }
    } catch (error) {
      warnings.push('Instance "' + (data.name || data.id) + '" could not be resolved.');
    }
  }
}

async function handleImport(payload) {
  if (!payload || (payload.format !== BRIDGE_FORMAT && !payload.document)) {
    figma.ui.postMessage({ type: 'error', message: 'Not a canvas-gui Figma bridge payload.' });
    return;
  }
  const warnings = [];
  const imageMap = {};
  const images = payload.images || {};
  let imageFailures = 0;
  for (const key of Object.keys(images)) {
    const record = images[key];
    if (!record || !record.base64) {
      warnings.push('Image "' + key + '" has no base64 payload; its layer will render empty.');
      imageFailures += 1;
      continue;
    }
    try {
      const bytes = base64ToBytes(record.base64);
      const image = figma.createImage(bytes);
      imageMap[key] = image.hash;
    } catch (error) {
      warnings.push('Image "' + key + '" failed: ' + error.message);
      imageFailures += 1;
    }
  }
  const document = payload.document || {};
  const canvases = document.type === 'CANVAS' ? [document] : (document.children || []).filter((child) => child && String(child.type).toUpperCase() === 'CANVAS');
  if (!canvases.length) {
    figma.ui.postMessage({ type: 'error', message: 'Bridge JSON contains no CANVAS page.' });
    return;
  }
  const context = { components: Object.create(null), instances: [] };
  let created = 0;
  for (let index = 0; index < canvases.length; index++) {
    const canvas = canvases[index];
    const parent = index === 0 ? figma.currentPage : figma.createPage();
    if (index > 0 && canvas.name) parent.name = canvas.name;
    for (const child of canvas.children || []) {
      const node = await createFigmaNode(child, parent, imageMap, warnings, context);
      if (node) created++;
    }
  }
  resolveLocalInstances(context, warnings);
  if (figma.currentPage.children.length) figma.viewport.scrollAndZoomIntoView(figma.currentPage.children);
  const imageKeys = Object.keys(images).length;
  const summary =
    'Imported ' + created + ' top-level node(s) across ' + canvases.length + ' page(s).\n' +
    'Images registered: ' + Object.keys(imageMap).length + '/' + imageKeys +
    (imageFailures > 0 ? ' (' + imageFailures + ' failed)' : '') + '.';
  figma.ui.postMessage({
    type: 'status',
    message: summary + (warnings.length ? '\nWarnings:\n' + warnings.join('\n') : '')
  });
}

figma.ui.onmessage = async (message) => {
  try {
    if (!message) return;
    if (message.type === 'export') await handleExport();
    else if (message.type === 'import') await handleImport(message.payload);
    else if (message.type === 'close') figma.closePlugin();
  } catch (error) {
    figma.ui.postMessage({ type: 'error', message: error && error.message ? error.message : String(error) });
  }
};
