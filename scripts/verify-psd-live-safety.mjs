// Exercise the actual ExtendScript with a small Photoshop test double. No COM required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('./psd-live-check.jsx', import.meta.url), 'utf8');
const paths = { input: "C:/owner's sample.psd", png: 'C:/render.png', copy: 'C:/copy.psd' };
function File(path) { this.fsName = path; }

for (const scenario of ['normal', 'already open', 'alias', 'render failure', 'save failure', 'reopen failure']) {
  const closed = [];
  const user = { id: 1, get fullName() { throw Error('Unsaved'); }, close() { closed.push('user'); } };
  const other = { id: 2, fullName: new File(scenario === 'already open' ? paths.input : 'C:/other.psd') };
  const app = {
    documents: [user, other], activeDocument: user, displayDialogs: 'all',
    preferences: { rulerUnits: 'inches' },
    open(file) {
      if (scenario === 'alias') return (this.activeDocument = other);
      if (scenario === 'reopen failure' && file.fsName === paths.copy) throw Error(scenario);
      return createDoc(file.fsName);
    }
  };
  let nextId = 3;
  function createDoc(name) {
    const doc = {
      id: nextId++, layers: [], mode: 'RGB', bitsPerChannel: 8, resolution: 72, width: 5, height: 5,
      duplicate() { return createDoc('render'); },
      flatten() { if (scenario === 'render failure') throw Error(scenario); },
      saveAs(file) { if (scenario === 'save failure' && file.fsName === paths.copy) throw Error(scenario); },
      close() {
        closed.push(name);
        app.documents.splice(app.documents.indexOf(this), 1);
        app.activeDocument = app.documents.at(-1);
      }
    };
    app.documents.push(doc);
    return (app.activeDocument = doc);
  }
  const raw = runInNewContext(script + '\nverifyPsd(paths)', {
    app, paths, File, $: { os: 'test' }, DialogModes: { NO: 'no' }, Units: { PIXELS: 'px' },
    DocumentMode: { RGB: 'RGB' }, BitsPerChannelType: { EIGHT: 8 },
    SaveOptions: { DONOTSAVECHANGES: 0 }, PNGSaveOptions: function () {},
    PhotoshopSaveOptions: function () {}, stringIDToTypeID: s => s
  });
  const result = JSON.parse(raw);
  assert.equal(result.file, paths.input);
  assert.equal(app.activeDocument, user);
  assert.equal(app.documents.length, 2);
  assert.equal(app.documents[0], user);
  assert.equal(app.documents[1], other);
  assert.equal(app.displayDialogs, 'all');
  assert.equal(app.preferences.rulerUnits, 'inches');
  if (scenario === 'normal') {
    assert.ok(result.open && result.reopen);
    assert.deepEqual(closed, ['render', paths.input, paths.copy]);
  } else {
    assert.ok(result.error, scenario);
    const protectedInput = scenario === 'already open' || scenario === 'alias';
    assert.deepEqual(closed, protectedInput ? [] : ['render', paths.input], scenario);
    if (!protectedInput) assert.ok(result.error.includes(scenario));
  }
}
console.log('Photoshop session safety checks passed (ownership, exceptions, preferences)');
