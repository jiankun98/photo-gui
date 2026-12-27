import { encodeEngineData } from 'ag-psd/dist/text.js';

// V13 condensed EngineData. Numeric keys are scoped to their containing dictionaries.
// ag-psd's TySh serializer treats all numeric arrays except RunLengthArray as floats.
// Txt2 requires integer glyph IDs and run counts, and real coordinates (even 0.0).
class Real {
  constructor(readonly value: number) {}
}
export const real = (value: number) => new Real(value);
export const coordinates = (...values: number[]) => values.map(real);
export interface Dictionary { [key: number]: Value | undefined }
class EngineFlags {
  constructor(readonly bits: string) {}
}
type Value = Dictionary | Value[] | number | Real | EngineFlags | boolean | string | null;

function unicode(value: string) {
  let bytes = '(\xfe\xff';
  function byte(n: number) {
    if (n === 40 || n === 41 || n === 92) bytes += '\\';
    bytes += String.fromCharCode(n);
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    byte(code >>> 8);
    byte(code & 255);
  }
  return bytes + ')';
}

function serialize(value: Value): string {
  if (value === null) return '/nil';
  // Engine capability masks are single-byte strings, unlike names and text.
  if (value instanceof EngineFlags) return '(' + value.bits + ')';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return unicode(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('Invalid Txt2 integer');
    return String(value);
  }
  if (value instanceof Real) {
    const n = value.value;
    if (!Number.isFinite(n) || Math.abs(n) > 1e8) throw new Error('Invalid Txt2 coordinate');
    return n.toFixed(5).replace(/0+$/, '').replace(/\.$/, '.0');
  }
  if (Array.isArray(value)) return '[ ' + value.map(serialize).join(' ') + (value.length ? ' ]' : ']');
  let fields = '';
  for (const key of Object.keys(value)) {
    const item = value[Number(key)];
    if (item === undefined) continue;
    if (key === '99') {
      if (typeof item !== 'string' || !/^\/[A-Za-z]+$/.test(item)) throw new Error('Invalid Txt2 class');
      fields = ' /99 ' + item + fields;
    } else {
      fields += ' /' + key + ' ' + serialize(item);
    }
  }
  return '<<' + fields + ' >>';
}

export function paint(r: number, g: number, b: number): Dictionary {
  return { 99: '/SimplePaint', 0: { 0: 1, 1: coordinates(1, r / 255, g / 255, b / 255) } };
}

// Explicit v13 Normal RGB defaults. Styles and paragraph runs reference the named
// resources below. No source PSD, cached editor records or sample fonts are used.
function normalStyle(font: number): Dictionary {
  return {
    0: font, 1: real(12), 2: false, 3: false, 4: true, 5: real(0), 6: real(1), 7: real(1),
    8: 0, 9: real(0), 10: real(0), 11: 1, 12: 0, 13: 0, 14: 0, 15: 0, 16: 0, 17: real(0),
    18: true, 19: false, 20: false, 21: false, 22: false, 23: false, 24: false, 25: false,
    26: false, 27: false, 28: false, 29: false, 30: 0, 31: false, 32: false, 33: false,
    34: false, 35: 2, 36: real(0), 37: 2, 38: 0, 39: 0, 40: false, 41: 2, 42: 0, 43: { 0: real(0.5) },
    44: 2, 45: 2, 46: 7, 47: 0, 48: 0, 49: real(-1), 50: real(-1), 51: 0, 52: false,
    53: paint(0, 0, 0), 54: paint(0, 0, 0), 55: { 99: '/SimpleBlender' },
    56: true, 57: false, 58: true, 59: false, 60: false, 61: 0, 62: 0, 63: real(1), 64: real(4),
    65: real(0), 66: [], 67: [], 68: 0, 69: 0, 70: 0, 71: 4, 72: real(0), 73: real(0),
    74: false, 75: false, 76: false, 77: true, 78: true, 79: paint(255, 255, 0), 80: false,
    81: 0, 82: real(3), 83: real(3), 84: false, 85: 0, 86: { 99: '/SimpleCustomFeature' },
    87: real(100), 88: true, 91: font, 92: real(0), 93: real(0), 94: real(0),
    95: { 0: real(0), 1: 0 }, 96: true
  };
}

function normalParagraph(): Dictionary {
  return {
    0: 0, 1: real(0), 2: real(0), 3: real(0), 4: real(0), 5: real(0), 6: 1, 7: real(1.2),
    8: 0, 9: true, 10: 6, 11: 2, 12: 2, 13: 0, 14: real(36), 15: true, 16: real(0.5),
    17: coordinates(0.8, 1, 1.33), 18: coordinates(0, 0, 0), 19: coordinates(1, 1, 1),
    20: 6, 21: false, 22: 0, 23: true, 24: 0, 25: 0, 26: false, 27: null, 28: null,
    29: false, 30: {}, 31: real(36), 32: {}, 33: 0, 34: 7, 35: 1, 36: null, 37: 0,
    38: false, 39: 0, 40: 2, 41: 0
  };
}

function engineSettings(): Dictionary {
  const marks = ['“”‘’','””’’','«»‘’','«»‘’','„“‚‘','„“‚‘','«»‹›','“”‘’','«»‘’','«»‘’',
    '“”‘’','“”‘’','“”‘’','””’’','“”‘’','“”‘’','””’’','“”‘’','«»‘’','«»‘’',
    '„“‚‘','„“‚‘','„“‚‘','„”‘’','„”‚’','«»‹›','“”‘’','“”‘’','„”’’','〝〞',
    '「」','„“‘’','“”‘’','„“‚‘','«»‘’','“”‘’','„“‚‘','«»‘’','„“‚‘','«»<>',
    '„“‚‘','«»<>','„“‚‘','“”‘’','«»‹›','“”‘’'];
  return {
    0: { 0: 0, 1: Array.from(' \r\t\u2029\u0003\u3000\u00ad', (ch, i) => ({ 0: ch, 1: '1605513'[i] })) },
    1: 0, 2: 0, 3: real(0.583), 4: real(0.333), 5: real(0.583), 6: real(0.333), 7: real(0.7),
    8: true, 9: marks.map((m, i) => ({ 0: i, 1: m[0], 2: m[1], 3: m[2], 4: m[3] })),
    15: { 0: 'Hunspell' }, 16: false, 17: 0
  };
}

function indexed(items: Dictionary[]): Dictionary {
  return { 0: items.map(item => ({ 0: item })), 1: items.map((_, i) => ({ 0: i })) };
}

export interface EngineFont { name: string; script: number; type: number; version?: string; weight?: number; design?: number[] }

// Composition profile observed in Photoshop 2026 on Windows. The masks are
// shared by the Arial and poster controls; the font list is document-specific.
export const engineVersion: Dictionary = { 0: 7, 1: 9, 2: 0, 3: 'Photoshop' };

export function encodePointEngine(fonts: EngineFont[], editors: Dictionary[], paths: (Dictionary | undefined)[] = []): string {
  const style = normalStyle(1); // 0 is AdobeInvisFont, 1 is the first actual face
  const paragraph = normalParagraph();
  const moji = ['GyomatsuYakumonoZenkakuOrHankaku', 'Photoshop6MojiKumiSet4', 'Photoshop6MojiKumiSet3', 'Photoshop6MojiKumiSet2',
    'Photoshop6MojiKumiSet1', 'YakumonoHankaku', 'GyomatsuYakumonoHankaku',
    'GyomatsuYakumonoZenkaku', 'YakumonoZenkaku'];
  const rules = encodeEngineData({ text: '' }).ResourceDict.KinsokuSet;
  const kinsoku = ['None', 'PhotoshopKinsokuHard', 'PhotoshopKinsokuSoft', 'Hard', 'Soft'].map((name, i) => {
    const rule = i ? rules[(i - 1) % 2] : undefined;
    return { 0: name, 5: { 0: rule?.NoStart ?? '', 1: rule?.NoEnd ?? '', 2: rule?.Keep ?? '',
      3: rule?.Hanging ?? '', 4: i ? (i - 1) % 2 + 1 : 0 } };
  });
  kinsoku.unshift({ 0: 'Soft_v2', 5: { 0: '’”、。々〉》」』】〕ゝゞ・ヽヾ！），．：；？］｝〵〟〙〗)]}⦆».,',
    1: '‘“(〔[{〈《「『【⦅〘〖«〝（［｛〳〴', 2: '—‥…―', 3: '、。，．　', 4: 3 } });
  const lists = ['DoubleZeroPrefixNumeric', 'SingleZeroPrefixNumeric', 'Numeric', 'UppercaseAlpha',
    'LowercaseAlpha', 'UppercaseRomanNum', 'LowercaseRomanNum', 'Bullet'];
  const resources: Dictionary = {
    1: { 0: fonts.map(font => ({ 0: { 99: '/CoolTypeFont',
      0: { 0: font.name, 1: font.script || undefined, 2: font.type,
        4: font.design, 5: font.version } } })) },
    2: indexed([{ 0: '' }]),
    3: indexed(moji.map((name, i) => ({ 0: name, 5: { 0: 0, 3: [5, 2, 4, 3, 1, 1, 3, 4, 2][i] } }))),
    4: indexed(kinsoku),
    5: indexed([{ 0: 'Normal RGB', 6: style }, { 0: 'None', 5: 0, 6: {} }]),
    6: indexed([{ 0: 'Normal RGB', 5: paragraph }, { 0: 'Basic Paragraph', 5: { ...paragraph, 32: style, 35: 0 }, 6: 0 }]),
    8: { 0: editors.map((_, i) => paths[i] ?? ({ 0: { 2: { 6: coordinates(-1, -1), 11: { 4: -1, 18: -1 } } } })) },
    9: indexed(lists.map((name, i) => ({ 0: 'kPredefined' + name + 'ListStyleTag', 6: [8, 7, 1, 2, 3, 4, 5, 6][i] })))
  };
  const profile = {
    0: 0, 1: engineVersion,
    2: new EngineFlags('00001001001111001100011100011101100000010000110000000'),
    3: new EngineFlags('01110'),
    4: fonts.slice(1).map((font, i) => ({ 0: i + 1, 1: font.version }))
  };
  const engine = { 0: engineSettings(), 1: editors, 2: style, 3: paragraph, 4: engineVersion, 5: [profile] };
  return btoa(' /98 << /0 13 >> /0 ' + serialize(resources) + ' /1 ' + serialize(engine));
}
