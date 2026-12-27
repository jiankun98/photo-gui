import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { z } from 'zod';
import { photoshopScript } from './photoshop-script.js';

const value = z.number().finite().min(-100000).max(100000);
const dimension = z.number().int().min(1).max(30000);
const color = z.string().regex(/^[0-9a-f]{6}$/i);
const label = z.string().trim().min(1).max(255).regex(/^[^\x00-\x1f]+$/);
const point = z.tuple([value, value]);
const knot = z.object({ anchor: point, left: point, right: point }).strict();
const common = { name: label, x: value, y: value, color };
const text = z.object({
  ...common, kind: z.literal('text'), font: label, size: z.number().min(1).max(1296),
  text: z.string().min(1).max(30000).regex(/^[^\x00]+$/).transform(s => s.replace(/\r\n?|\n/g, '\r')),
  layout: z.discriminatedUnion('type', [
    z.object({ type: z.literal('point') }).strict(),
    z.object({ type: z.literal('paragraph'), width: dimension, height: dimension }).strict(),
    z.object({ type: z.literal('vertical') }).strict(),
    z.object({ type: z.literal('arc'), bend: z.number().min(-100).max(100) }).strict(),
    z.object({ type: z.literal('curve'), knots: z.array(knot).min(2).max(256) }).strict()
  ]).default({ type: 'point' }),
  alignment: z.enum(['left', 'center', 'right']).optional(),
  leading: z.number().positive().max(5000).optional(),
  tracking: z.number().int().min(-1000).max(1000).optional(),
  styles: z.array(z.object({
    end: z.number().int().positive(), font: label.optional(), size: z.number().min(1).max(1296).optional(),
    tracking: z.number().int().min(-1000).max(1000).optional(), color: color.optional()
  }).strict()).min(1).max(512).optional()
}).strict();

export const photoshopLayout = z.object({
  width: dimension, height: dimension, background: z.enum(['transparent', 'white']).default('transparent'),
  layers: z.array(z.discriminatedUnion('kind', [
    z.object({ ...common, kind: z.literal('rect'), width: dimension, height: dimension }).strict(), text
  ])).min(1).max(1024)
}).strict().superRefine((doc, ctx) => {
  if (doc.width * doc.height > 100000000) ctx.addIssue({ code: 'custom', message: 'Canvas exceeds 100 MP' });
  for (const layer of doc.layers) {
    if (layer.kind !== 'text' || !layer.styles) continue;
    let start = 0;
    for (const { end } of layer.styles) {
      if (end <= start || end > layer.text.length || /[\uDC00-\uDFFF]/.test(layer.text.charAt(end))) {
        ctx.addIssue({ code: 'custom', message: 'Invalid UTF-16 style boundary on ' + layer.name });
      }
      start = end;
    }
    if (start !== layer.text.length) ctx.addIssue({ code: 'custom', message: 'Incomplete styles on ' + layer.name });
  }
});

const conversion = z.object({
  profile: label, intent: z.enum(['relative', 'perceptual', 'absolute', 'saturation']).default('relative'),
  blackPoint: z.boolean().default(true), dither: z.boolean().default(false), flatten: z.boolean().default(false)
}).strict();
export type PhotoshopJob = { output: string } & (
  { layout: z.input<typeof photoshopLayout>; input?: never; conversion?: z.input<typeof conversion> } |
  { layout?: never; input: string; conversion: z.input<typeof conversion> }
);

// Keep user data out of the PowerShell command. ExtendScript only receives a
// validated JSON literal with non-ASCII characters escaped, including U+2028.
const bridge = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$script = [Console]::In.ReadToEnd()
$app = New-Object -ComObject Photoshop.Application
[Console]::Write($app.DoJavaScript($script))
`;
function run(script: string): Promise<string> {
  return new Promise((accept, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', bridge], { windowsHide: true });
    let out = '', error = '';
    child.stdout.setEncoding('utf8').on('data', s => { out += s; });
    child.stderr.setEncoding('utf8').on('data', s => { error += s; });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', code => {
      if (code || !out.startsWith('OK\t')) reject(new Error(out || error || 'Photoshop did not return a result'));
      else accept(out);
    });
    child.stdin.end(script);
  });
}

// Check resource 1039 before Photoshop can silently assign the working space
// to an untagged file. Read headers only, even for a multi-gigabyte PSB.
export async function requireEmbeddedProfile(file: string) {
  const handle = await open(file, 'r');
  try {
    const read = async (offset: number, length: number) => {
      const data = Buffer.alloc(length);
      const { bytesRead } = await handle.read(data, 0, length, offset);
      if (bytesRead !== length) throw Error('Truncated PSD resource');
      return data;
    };
    const header = await read(0, 30);
    if (header.toString('ascii', 0, 4) !== '8BPS' || ![1, 2].includes(header.readUInt16BE(4))) throw Error('Invalid PSD header');
    const space = new Map([[1, 'GRAY'], [3, 'RGB '], [4, 'CMYK'], [9, 'Lab ']]).get(header.readUInt16BE(24));
    let pos = 30 + header.readUInt32BE(26);
    const end = pos + 4 + (await read(pos, 4)).readUInt32BE(0);
    pos += 4;
    if (end > (await handle.stat()).size) throw Error('Truncated resource section');
    for (let i = 0; pos < end && i < 65536; ++i) {
      const block = await read(pos, 7);
      const nameSize = block[6] + 1;
      pos += 6 + nameSize + nameSize % 2;
      const size = (await read(pos, 4)).readUInt32BE(0);
      pos += 4;
      if (pos + size > end) throw Error('Invalid resource size');
      if (block.readUInt16BE(4) === 1039 && block.toString('ascii', 0, 4) === '8BIM' && size >= 132) {
        const profile = await read(pos, 128);
        if (profile.toString('ascii', 36, 40) !== 'acsp' || profile.toString('ascii', 16, 20) !== space ||
            profile.readUInt32BE(0) !== size) throw Error('Invalid or mismatched ICC header');
        return;
      }
      pos += size + size % 2;
    }
    throw Error('An embedded source ICC profile is required');
  } finally {
    await handle.close();
  }
}

/** Explicit Windows desktop operation. Never activated by a document on import. */
export async function renderPhotoshop(job: PhotoshopJob) {
  const output = resolve(job.output);
  if (extname(output).toLowerCase() !== '.psd') throw Error('Specify a new .psd output');
  if ((job.layout !== undefined) === (job.input !== undefined)) throw Error('Choose one layout or input PSD');
  const layout = job.layout === undefined ? undefined : photoshopLayout.parse(job.layout);
  const transform = job.conversion === undefined ? undefined : conversion.parse(job.conversion);
  if (!layout && !transform) throw Error('A profile is required for existing files');
  if (job.input !== undefined && (typeof job.input !== 'string' || !/\.ps[bd]$/i.test(job.input))) throw Error('Expected a PSD or PSB file');
  if (process.platform !== 'win32') throw Error('Photoshop automation requires Windows and Adobe Photoshop');
  const dir = await mkdtemp(join(tmpdir(), 'cg-photoshop-'));
  try {
    // Work on a private duplicate, even if the user already has the source open.
    const input = job.input === undefined ? undefined : join(dir, 'input' + extname(job.input));
    if (input && job.input) {
      await copyFile(job.input, input, constants.COPYFILE_EXCL);
      await requireEmbeddedProfile(input);
    }
    const target = join(dir, 'result.psd');
    const payload = JSON.stringify({ input, target, layout, transform })
      .replace(/[^\x20-\x7e]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    const result = await run('(' + photoshopScript + ')(' + payload + ')');
    const [, version, sourceProfile, profile, mode, depth, count] = result.split('\t');
    if (transform && profile !== transform.profile) throw Error('Photoshop did not apply the requested profile');
    if (transform) await requireEmbeddedProfile(target);
    await copyFile(target, output, constants.COPYFILE_EXCL);
    return { output, version, sourceProfile, profile, mode, depth, textLayers: Number(count) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
