/**
 * Browser-side runtime injected into every compiled document.
 * It builds the stage Shadow DOM, isolates SVG, preloads fonts and images,
 * runs each Canvas 2D renderer exactly once and exposes the ready protocol.
 *
 * Kept as a plain classic script string on purpose: it must run without bundling.
 */

export const CANVAS_RUNTIME_SOURCE = String.raw`(function () {
  'use strict';

  var registry = new Map();
  var state = {
    ready: false,
    fonts: [],
    images: [],
    svgs: [],
    canvases: [],
    errors: [],
    warnings: []
  };
  var resolvers = [];

  window.__CG_STATE__ = state;
  window.__CG_READY__ = new Promise(function (resolve) {
    resolvers.push(resolve);
  });

  function fail(nodeId, message) {
    state.errors.push({ nodeId: nodeId, message: String(message) });
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function finish() {
    state.ready = state.errors.length === 0;
    for (var i = 0; i < resolvers.length; i += 1) resolvers[i](state);
  }

  function readConfig() {
    var element = document.getElementById('cg-config');
    if (!element) throw new Error('missing cg-config');
    return JSON.parse(element.textContent || '{}');
  }

  function buildStage() {
    var host = document.getElementById('cg-host');
    var template = document.getElementById('cg-template');
    if (!host || !template) throw new Error('missing stage host or template');
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.appendChild(template.content.cloneNode(true));
    return shadow;
  }

  function isolateSvg(shadow, tokens) {
    var wrappers = shadow.querySelectorAll('[data-cg-svg]');
    var declarations = Object.keys(tokens || {})
      .map(function (name) {
        return name + ':' + tokens[name];
      })
      .join(';');
    for (var i = 0; i < wrappers.length; i += 1) {
      var wrapper = wrappers[i];
      var tpl = wrapper.querySelector('template');
      if (!tpl) continue;
      var root = wrapper.attachShadow({ mode: 'open' });
      var style = document.createElement('style');
      var fit = wrapper.getAttribute('data-cg-fit') || 'contain';
      style.textContent =
        ':host{display:block;width:100%;height:100%' +
        (declarations ? ';' + declarations : '') +
        '}' +
        'svg{display:block;width:100%;height:100%}' +
        (fit === 'none'
          ? ':host{display:flex;align-items:center;justify-content:center}svg{width:auto;height:auto;max-width:100%;max-height:100%}'
          : '');
      root.appendChild(style);
      root.appendChild(tpl.content.cloneNode(true));
      wrapper.removeChild(tpl);
      state.svgs.push({ id: wrapper.getAttribute('data-cg-id') || undefined, status: 'isolated', fit: fit });
    }
  }

  async function loadFonts(config) {
    for (var i = 0; i < config.fonts.length; i += 1) {
      var font = config.fonts[i];
      try {
        var faces = await document.fonts.load('16px "' + font.family + '"');
        if (faces.length === 0) {
          state.fonts.push({ id: font.id, family: font.family, status: 'missing' });
          fail(font.id, 'font did not load: ' + font.family);
        } else {
          state.fonts.push({ id: font.id, family: font.family, status: 'loaded' });
        }
      } catch (error) {
        state.fonts.push({ id: font.id, family: font.family, status: 'error' });
        fail(font.id, 'font failed: ' + (error && error.message ? error.message : error));
      }
    }
    try {
      await document.fonts.ready;
    } catch (error) {
      fail(undefined, 'document.fonts.ready failed');
    }
  }

  async function loadImages(config, shadow) {
    var decoded = {};
    for (var i = 0; i < config.images.length; i += 1) {
      var asset = config.images[i];
      try {
        var image = new Image();
        image.src = asset.src;
        await image.decode();
        decoded[asset.id] = image;
        state.images.push({
          id: asset.id,
          status: 'decoded',
          width: image.naturalWidth,
          height: image.naturalHeight
        });
      } catch (error) {
        state.images.push({ id: asset.id, status: 'error' });
        fail(asset.id, 'image decode failed: ' + (error && error.message ? error.message : error));
      }
    }
    var stageImages = shadow.querySelectorAll('img');
    for (var j = 0; j < stageImages.length; j += 1) {
      var element = stageImages[j];
      try {
        await element.decode();
      } catch (error) {
        fail(element.getAttribute('data-cg-asset') || undefined, 'stage image decode failed');
      }
    }
    return decoded;
  }

  async function runCanvases(config, shadow, decodedImages) {
    for (var i = 0; i < config.canvases.length; i += 1) {
      var node = config.canvases[i];
      var element = shadow.querySelector('[data-cg-canvas-id="' + node.id + '"]');
      if (!element) {
        fail(node.id, 'canvas element is missing');
        continue;
      }
      var renderer = registry.get(node.id);
      if (!renderer) {
        fail(node.id, 'no renderer registered for canvas node');
        continue;
      }
      element.width = Math.round(node.width * node.deviceScaleFactor);
      element.height = Math.round(node.height * node.deviceScaleFactor);
      var ctx = element.getContext('2d');
      if (!ctx) {
        fail(node.id, '2d context unavailable');
        continue;
      }
      var env = {
        id: node.id,
        canvas: element,
        ctx: ctx,
        width: element.width,
        height: element.height,
        deviceScaleFactor: node.deviceScaleFactor,
        seed: node.seed,
        rng: mulberry32(node.seed),
        params: node.params || {},
        time: 0,
        assets: {
          hasImage: function (id) {
            return Object.prototype.hasOwnProperty.call(decodedImages, id);
          },
          getImage: async function (id) {
            if (!Object.prototype.hasOwnProperty.call(decodedImages, id)) {
              throw new Error('unknown image asset: ' + id);
            }
            return decodedImages[id];
          }
        },
        report: {
          warn: function (message, details) {
            state.warnings.push({ nodeId: node.id, message: String(message), details: details });
          }
        }
      };
      try {
        await renderer(env);
        state.canvases.push({ id: node.id, status: 'rendered' });
      } catch (error) {
        state.canvases.push({ id: node.id, status: 'error' });
        fail(node.id, 'renderer failed: ' + (error && error.message ? error.message : error));
      }
    }
  }

  async function start() {
    var config = readConfig();
    var shadow = buildStage();
    isolateSvg(shadow, config.tokens);
    await loadFonts(config);
    var decoded = await loadImages(config, shadow);
    await runCanvases(config, shadow, decoded);
    finish();
  }

  window.CG = {
    registerCanvas: function (id, renderer) {
      if (typeof id !== 'string' || typeof renderer !== 'function') {
        fail(id, 'CG.registerCanvas requires (string, function)');
        return;
      }
      if (registry.has(id)) {
        fail(id, 'duplicate canvas registration');
        return;
      }
      registry.set(id, renderer);
    },
    __start: function () {
      start().catch(function (error) {
        fail(undefined, error && error.message ? error.message : error);
        finish();
      });
    }
  };
})();
`;
