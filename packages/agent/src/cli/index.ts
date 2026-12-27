/**
 * `cg` command line interface.
 *
 * JSON goes to stdout, diagnostics to stderr, exit codes are stable:
 *   0 success, 1 structured failure, 2 usage error.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Command } from 'commander';
import { sha256OfBytes, toErrorShape } from '@canvas-gui/core/schema';
import { convertDesign, detectDesignFormat, type SceneRasterizer } from '@canvas-gui/formats-convert';
import { unpackPackage } from '@canvas-gui/core/package/browser';
import { createCgpkgNodeRasterizer, createNodePackagePreviewRenderer, createNodeRasterizer, resolveChromium } from './node-rasterizer.js';
import { unpackPackageFile } from '@canvas-gui/core/package';
import { createSystemFontResolver } from './system-fonts.js';
import { writeFontPackage } from './font-package.js';
import { Project } from '../sdk/project.js';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`)
};

function emit(io: CliIo, value: unknown): void {
  io.stdout(JSON.stringify(value, null, 2));
}

function fail(io: CliIo, error: unknown): number {
  const shape = toErrorShape(error);
  emit(io, { ok: false, error: shape });
  io.stderr(`[cg] ${shape.code}: ${shape.message}`);
  return EXIT_FAILED;
}

async function readJsonInput<T>(inline: string | undefined, file: string | undefined): Promise<T> {
  if (inline) return JSON.parse(inline) as T;
  if (file) return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  throw new Error('Provide --input <json> or --input-file <path>');
}

async function openProject(directory: string): Promise<Project> {
  return Project.open(directory);
}

export function createProgram(io: CliIo = defaultIo): Command {
  const program = new Command();
  program
    .name('cg')
    .description('canvas-gui command line interface')
    .version('0.1.0')
    .option('--json', 'always print JSON (default)', true)
    .showHelpAfterError();

  const project = program.command('project').description('project lifecycle');

  project
    .command('create')
    .description('create a workspace from scratch')
    .requiredOption('--directory <dir>', 'workspace directory')
    .requiredOption('--width <n>', 'canvas width in px')
    .requiredOption('--height <n>', 'canvas height in px')
    .option('--background <color>', 'canvas background')
    .option('--title <title>', 'scene title')
    .action(async (options) => {
      try {
        const created = await Project.create({
          directory: options.directory,
          canvas: {
            width: Number(options.width),
            height: Number(options.height),
            background: options.background
          },
          meta: options.title ? { title: options.title } : undefined
        });
        emit(io, { ok: true, directory: created.directory, revision: created.revision });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  project
    .command('import')
    .description('import a .cgpkg into a workspace')
    .requiredOption('--file <file>', '.cgpkg file')
    .requiredOption('--directory <dir>', 'target workspace directory (must be empty)')
    .action(async (options) => {
      try {
        const imported = await Project.importPackage({ file: options.file, directory: options.directory });
        emit(io, { ok: true, directory: imported.directory, revision: imported.revision });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  project
    .command('open')
    .description('open an existing workspace')
    .requiredOption('--directory <dir>', 'workspace directory')
    .action(async (options) => {
      try {
        const opened = await openProject(options.directory);
        emit(io, { ok: true, directory: opened.directory, summary: opened.summary() });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('scene')
    .description('read scene information')
    .command('get')
    .description('print a scene summary, or a single node')
    .requiredOption('--project <dir>', 'workspace directory')
    .option('--node <id>', 'return a single node')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        if (options.node) {
          const node = opened.getNode(options.node);
          if (!node) {
            process.exitCode = fail(io, { code: 'SCENE_NODE_NOT_FOUND', message: `Node "${options.node}" does not exist`, stage: 'cli' });
            return;
          }
          emit(io, { ok: true, revision: opened.revision, node });
        } else {
          emit(io, { ok: true, summary: opened.summary() });
        }
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  const node = program.command('node').description('node operations');

  node
    .command('add')
    .description('add a node; parameters come from @canvas-gui/widget')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--type <type>', 'group | box | text | image | svg | canvas')
    .option('--input <json>', 'inline JSON input')
    .option('--input-file <file>', 'JSON input file')
    .option('--parent <id>', 'parent group id')
    .option('--index <n>', 'index inside the parent')
    .option('--expected-revision <n>', 'fail when the scene revision differs')
    .action(async (options) => {
      try {
        const input = await readJsonInput<Record<string, unknown>>(options.input, options.inputFile);
        const opened = await openProject(options.project);
        const result = await opened.addNode(options.type, input, {
          parentId: options.parent,
          index: options.index === undefined ? undefined : Number(options.index),
          expectedRevision: options.expectedRevision === undefined ? undefined : Number(options.expectedRevision)
        });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  node
    .command('update')
    .description('update node fields')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--id <id>', 'node id')
    .option('--input <json>', 'inline JSON patch')
    .option('--input-file <file>', 'JSON patch file')
    .option('--expected-revision <n>', 'fail when the scene revision differs')
    .action(async (options) => {
      try {
        const patch = await readJsonInput<Record<string, unknown>>(options.input, options.inputFile);
        const opened = await openProject(options.project);
        const result = await opened.updateNode(options.id, patch as never, {
          expectedRevision: options.expectedRevision === undefined ? undefined : Number(options.expectedRevision)
        });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  node
    .command('remove')
    .description('remove a node')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--id <id>', 'node id')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.removeNode(options.id);
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('source')
    .description('source operations')
    .command('set')
    .description('write a node source file (SVG or Canvas)')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--node <id>', 'node id')
    .option('--file <file>', 'file containing the source')
    .option('--content <text>', 'inline source text')
    .option('--path <relative>', 'explicit path under nodes/')
    .action(async (options) => {
      try {
        const content =
          options.content ?? (options.file ? await fs.readFile(options.file, 'utf8') : undefined);
        if (content === undefined) throw new Error('Provide --file or --content');
        const opened = await openProject(options.project);
        const result = await opened.setNodeSource(options.node, content, { path: options.path });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('stylesheet')
    .description('scene stylesheet operations')
    .command('set')
    .description('write a scene stylesheet')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--id <id>', 'stylesheet id')
    .option('--file <file>', 'file containing the CSS')
    .option('--content <text>', 'inline CSS')
    .option('--path <relative>', 'explicit path under nodes/')
    .action(async (options) => {
      try {
        const content =
          options.content ?? (options.file ? await fs.readFile(options.file, 'utf8') : undefined);
        if (content === undefined) throw new Error('Provide --file or --content');
        const opened = await openProject(options.project);
        const result = await opened.setStylesheet(options.id, content, { path: options.path });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('asset')
    .description('asset operations')
    .command('add')
    .description('register a font or image asset')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--kind <kind>', 'font | image')
    .requiredOption('--id <id>', 'asset id')
    .requiredOption('--file <file>', 'source file')
    .option('--family <name>', 'font family (fonts only)')
    .option('--weight <n>', 'font weight (fonts only)')
    .option('--style <style>', 'font style (fonts only)')
    .option('--license <text>', 'license note', 'user-supplied')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result =
          options.kind === 'font'
            ? await opened.addFont({
                id: options.id,
                file: options.file,
                family: options.family ?? options.id,
                weight: options.weight === undefined ? undefined : Number(options.weight),
                style: options.style,
                license: options.license
              })
            : options.kind === 'image'
              ? await opened.addImageAsset({ id: options.id, file: options.file, license: options.license })
              : null;
        if (!result) throw new Error('--kind must be font or image');
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('validate')
    .description('validate the scene')
    .requiredOption('--project <dir>', 'workspace directory')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.validate();
        emit(io, { ok: result.ok, revision: opened.revision, errors: result.errors, warnings: result.warnings });
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('render')
    .description('compile and render a PNG')
    .requiredOption('--project <dir>', 'workspace directory')
    .option('--output <file>', 'PNG output path')
    .option('--report <file>', 'render report path')
    .option('--chromium <file>', 'Chromium executable')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.render({
          output: options.output,
          report: options.report,
          executablePath: options.chromium
        });
        emit(io, {
          ok: result.ok,
          path: result.path,
          width: result.width,
          height: result.height,
          sha256: result.sha256,
          reportPath: result.reportPath,
          warnings: result.warnings,
          errors: result.errors
        });
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('inspect')
    .description('inspect the real rendered state')
    .requiredOption('--project <dir>', 'workspace directory')
    .option('--node <id>', 'return details for a single node')
    .option('--chromium <file>', 'Chromium executable')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.inspect(options.node, { executablePath: options.chromium });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  const exportCommand = program.command('export').description('export deliverables');

  exportCommand
    .command('png')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--output <file>', 'PNG output path')
    .option('--chromium <file>', 'Chromium executable')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.exportPng(options.output, { executablePath: options.chromium });
        emit(io, { ok: result.ok, path: result.path, sha256: result.sha256, errors: result.errors, warnings: result.warnings });
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  exportCommand
    .command('html')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--output <file>', 'HTML output path')
    .option('--no-standalone', 'reference package assets instead of inlining them')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.exportHtml(options.output, { standalone: options.standalone });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  exportCommand
    .command('package')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--output <file>', '.cgpkg output path')
    .option('--chromium <file>', 'Chromium executable')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        const result = await opened.exportPackage(options.output, { executablePath: options.chromium });
        emit(io, result);
        process.exitCode = result.ok ? EXIT_OK : EXIT_FAILED;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('photoshop')
    .description('Use local Windows Photoshop for editable layout or ICC conversion')
    .option('--layout <file>', 'create editable type from JSON')
    .option('--input <file>', 'convert a tagged PSD/PSB instead of creating a layout')
    .option('--profile <name>', 'installed destination ICC profile name')
    .option('--intent <intent>', 'relative, perceptual, absolute or saturation', 'relative')
    .option('--no-black-point', 'disable black point compensation')
    .option('--flatten-proof', 'flatten the private copy before ICC conversion, removing editability')
    .option('--dither', 'enable dithering during profile conversion')
    .requiredOption('--output <file>', 'new layered .psd file')
    .action(async options => {
      try {
        if (!!options.input === !!options.layout) throw Error('Specify exactly one of --layout and --input');
        if (options.flattenProof && !options.profile) throw Error('--flatten-proof requires --profile');
        const { renderPhotoshop } = await import('../sdk/photoshop.js');
        const conversion = { profile: options.profile, intent: options.intent,
          blackPoint: options.blackPoint, dither: !!options.dither, flatten: !!options.flattenProof };
        const output = options.output;
        const data = options.layout
          ? await renderPhotoshop({ output, layout: JSON.parse(await fs.readFile(options.layout, 'utf8')),
              conversion: options.profile ? conversion : undefined })
          : await renderPhotoshop({ output, input: options.input, conversion });
        emit(io, { ok: true, data });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('convert')
    .description('convert PSD/PSB, Sketch and Figma bridge JSON via UDD with a structured degradation report')
    .requiredOption('--input <file>', 'input .psd/.psb/.sketch/.figma.json/.cgpkg file')
    .option('--rasterize', 'rasterize SVG/Canvas/complex-CSS nodes when converting .cgpkg (requires Chromium)')
    .option('--execute-canvas-scripts', 'allow running .cgpkg Canvas node scripts while rasterizing (untrusted files: keep off)')
    .option('--rasterize-text', 'rasterize text layers too, so the file displays correctly without installing fonts (text becomes non-editable)')
    .option('--generate-txt2', 'generate Txt2 for editable PSD text from font files (default)')
    .option('--no-generate-txt2', 'skip PSD Txt2 generation and keep the original text export path')
    .option('--preserve-color-mode', 'preserve original PSD bit depth and color mode on rebuild (default)')
    .option('--no-preserve-color-mode', 'rebuild PSD as 8-bit RGB even if source used another mode or bit depth')
    .option('--no-system-fonts', 'do not look up missing font files from installed system fonts for PSD Txt2')
    .option('--text-previews', 'render bitmap previews for editable PSD text from .cgpkg (needs Chromium/Edge); text stays editable and visible immediately on open')
    .option('--font-package [dir]', 'also write a companion font folder (fonts/, fonts-map.json, 安装说明.md) with binaries matching Txt2; default <output>.fonts beside PSD')
    .requiredOption('--to <format>', 'output format: psd | sketch | figma | cgpkg')
    .option('--output <file>', 'output file path (default: sibling with target extension)')
    .option('--report <file>', 'write JSON conversion report to a file')
    .option('--page <id>', 'UDD page id for PSD output')
    .option('--frame <id>', 'UDD frame id for PSD output')
    .action(async (options) => {
      try {
        const input = path.resolve(options.input);
        const to = String(options.to).toLowerCase();
        if (options.generateTxt2 && (to !== 'psd' || options.rasterizeText)) {
          process.exitCode = fail(io, {
            code: 'PSD_TXT2_CONFLICT',
            message: '--generate-txt2 requires --to psd without --rasterize-text',
            stage: 'cli'
          });
          return;
        }
        const useTextPreviews = options.textPreviews === true;
        const wantFontPackage = Boolean(options.fontPackage);
        if (useTextPreviews && (to !== 'psd' || options.rasterizeText)) {
          process.exitCode = fail(io, { code: 'TEXT_PREVIEWS_CONFLICT', message: '--text-previews requires --to psd without --rasterize-text', stage: 'cli' });
          return;
        }
        if (useTextPreviews && !path.basename(input).toLowerCase().endsWith('.cgpkg')) {
          process.exitCode = fail(io, { code: 'TEXT_PREVIEWS_REQUIRES_CGPKG', message: '--text-previews currently renders previews from .cgpkg inputs', stage: 'cli' });
          return;
        }
        if (wantFontPackage && to !== 'psd') {
          process.exitCode = fail(io, { code: 'FONT_PACKAGE_REQUIRES_PSD', message: '--font-package requires --to psd', stage: 'cli' });
          return;
        }
        if (to !== 'psd' && to !== 'sketch' && to !== 'figma' && to !== 'cgpkg') {
          process.exitCode = fail(io, {
            code: 'FORMAT_UNSUPPORTED',
            message: '--to must be psd, sketch, figma or cgpkg',
            stage: 'cli'
          });
          return;
        }
        const bytes = new Uint8Array(await fs.readFile(input));
        const inputName = path.basename(input);
        const stem = inputName.replace(/\.figma\.json$/i, '').replace(/\.[^.]+$/, '');
        const defaultOutputName = to === 'figma' ? `${stem}.figma.json` : `${stem}.${to}`;
        const output = options.output
          ? path.resolve(options.output)
          : path.join(path.dirname(input), defaultOutputName);
        let rasterize: SceneRasterizer | undefined;
        let previewExecutable: string | undefined;
        if (to === 'cgpkg' && await detectDesignFormat(bytes) !== 'cgpkg') {
          previewExecutable = await resolveChromium();
          if (!previewExecutable) {
            process.exitCode = fail(io, { code: 'CGPKG_RENDERER_REQUIRED',
              message: 'Exporting .cgpkg requires a Chromium/Chrome/Edge executable', stage: 'cli',
              suggestion: 'Set CG_CHROMIUM_EXECUTABLE or install Chrome/Edge' });
            return;
          }
        }
        if (options.rasterize && inputName.toLowerCase().endsWith('.cgpkg')) {
          const executablePath = await resolveChromium();
          if (!executablePath) {
            process.exitCode = fail(io, {
              code: 'RASTERIZE_NO_CHROMIUM',
              message: '--rasterize needs a Chromium/Chrome/Edge executable',
              stage: 'cli',
              suggestion: 'Set CG_CHROMIUM_EXECUTABLE or install Chrome/Edge'
            });
            return;
          }
          const unpacked = unpackPackage(bytes);
          if (!unpacked.ok || !unpacked.data) {
            process.exitCode = fail(io, unpacked.errors[0] ?? { code: 'CGPKG_UNPACK_FAILED', message: 'Cannot unpack .cgpkg', stage: 'cli' });
            return;
          }
          rasterize = createNodeRasterizer({
            contents: unpacked.data,
            executablePath,
            executeCanvasScripts: options.executeCanvasScripts === true
          });
        }
        let textPreviewRasterizer: SceneRasterizer | undefined;
        if (useTextPreviews) {
          if (rasterize) {
            textPreviewRasterizer = rasterize;
          } else {
            const built = await createCgpkgNodeRasterizer(bytes);
            if (!built.ok) {
              process.exitCode = fail(io, { code: built.error.code, message: built.error.message, stage: 'cli', suggestion: 'Set CG_CHROMIUM_EXECUTABLE or install Chrome/Edge' });
              return;
            }
            textPreviewRasterizer = built.rasterizer;
          }
        }
        const systemFontResolver = to === 'psd' && options.systemFonts !== false ? createSystemFontResolver() : undefined;
        const usedFonts = new Map<string, { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }>();
        const result = await convertDesign(bytes, {
          to,
          fileName: inputName,
          outputFileName: path.basename(output),
          generateTextLayout: options.generateTxt2,
          preserveColorMode: options.preserveColorMode !== false,
          ...(systemFontResolver ? { resolveFontBytes: systemFontResolver } : {}),
          ...(useTextPreviews && textPreviewRasterizer ? { textPreviews: true, textPreviewRasterizer } : {}),
          ...(wantFontPackage ? {
            preferResolvedFontBytes: true,
            onFontUsed: (font: { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }) => { usedFonts.set(font.name, font); }
          } : {}),
          ...(options.page ? { pageId: String(options.page) } : {}),
          ...(options.frame ? { frameId: String(options.frame) } : {}),
          ...(rasterize ? { rasterize } : {}),
          ...(previewExecutable ? { renderPreview: createNodePackagePreviewRenderer(previewExecutable) } : {}),
          ...(options.rasterizeText ? { rasterizeText: true } : {})
        });
        if (!result.ok || !result.data) {
          process.exitCode = fail(io, result.errors[0] ?? { code: 'CONVERT_FAILED', message: 'Conversion failed', stage: 'cli' });
          return;
        }
        const data = result.data;
        await fs.mkdir(path.dirname(output), { recursive: true });
        await fs.writeFile(output, data.bytes);
        let fontPackageReport: Awaited<ReturnType<typeof writeFontPackage>> | undefined;
        if (wantFontPackage) {
          const stemOut = path.basename(output).replace(/\.[^.]+$/, '');
          const fontDir = typeof options.fontPackage === 'string' && options.fontPackage.trim() !== ''
            ? path.resolve(options.fontPackage)
            : path.join(path.dirname(output), `${stemOut}.fonts`);
          fontPackageReport = await writeFontPackage({
            directory: fontDir,
            psdFileName: path.basename(output),
            document: data.document,
            store: data.assets,
            usedFonts,
            ...(systemFontResolver ? { resolveFontBytes: systemFontResolver } : {})
          });
        }
        const report = {
          ok: true,
          from: data.from,
          to: data.to,
          input,
          output,
          bytes: data.bytes.byteLength,
          sha256: sha256OfBytes(data.bytes),
          ...(data.preservedOriginal ? { preservedOriginal: true } : {}),
          ...(data.nativeDelta ? { nativeDelta: data.nativeDelta } : {}),
          ...(data.preservedFormat ? { preservedFormat: data.preservedFormat } : {}),
          ...(fontPackageReport ? { fontPackage: fontPackageReport } : {}),
          warnings: data.warnings,
          unsupported: data.unsupported,
          degraded: data.degraded
        };
        if (options.report) {
          const reportPath = path.resolve(String(options.report));
          await fs.mkdir(path.dirname(reportPath), { recursive: true });
          await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        emit(io, report);
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('preview')
    .description('open a read-only preview in the system browser (derived artifact only)')
    .option('--project <dir>', 'workspace directory')
    .option('--package <file>', '.cgpkg file')
    .action(async (options) => {
      try {
        if (!options.project && !options.package) throw new Error('Provide --project or --package');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-preview-'));
        let html: string;

        if (options.package) {
          const result = await unpackPackageFile(options.package);
          if (!result.ok || !result.data) {
            process.exitCode = fail(io, result.errors[0] ?? { code: 'PACKAGE_INVALID', message: 'Package verification failed', stage: 'cli' });
            return;
          }
          html = result.data.compiledHtml;
          for (const [relative, data] of result.data.files) {
            if (relative === 'compiled/index.html') continue;
            if (relative.startsWith('assets/') || relative.startsWith('nodes/')) {
              const target = path.resolve(tempDir, ...relative.split('/'));
              await fs.mkdir(path.dirname(target), { recursive: true });
              await fs.writeFile(target, data);
            }
          }
        } else {
          const opened = await openProject(options.project);
          const validation = await opened.validate();
          if (!validation.ok) {
            process.exitCode = fail(io, validation.errors[0] ?? { code: 'SCENE_INVALID', message: 'Scene is invalid', stage: 'cli' });
            return;
          }
          const result = await opened.exportHtml(path.join(tempDir, 'index.html'), { standalone: true });
          if (!result.ok) {
            process.exitCode = fail(io, result.errors[0] ?? { code: 'AGENT_EXPORT_FAILED', message: 'Preview compilation failed', stage: 'cli' });
            return;
          }
          html = await fs.readFile(path.join(tempDir, 'index.html'), 'utf8');
        }

        const entry = path.join(tempDir, 'index.html');
        if (options.package) await fs.writeFile(entry, html, 'utf8');
        await openInBrowser(entry);
        emit(io, { ok: true, path: entry, note: 'preview is a derived artifact; it is not a design file' });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  program
    .command('diff')
    .description('compare two revisions of the current session')
    .requiredOption('--project <dir>', 'workspace directory')
    .requiredOption('--from <n>', 'from revision')
    .requiredOption('--to <n>', 'to revision')
    .action(async (options) => {
      try {
        const opened = await openProject(options.project);
        emit(io, { ok: true, diff: opened.diff(Number(options.from), Number(options.to)) });
        process.exitCode = EXIT_OK;
      } catch (error) {
        process.exitCode = fail(io, error);
      }
    });

  return program;
}

async function openInBrowser(file: string): Promise<void> {
  const target = path.resolve(file);
  const url = process.platform === 'win32' ? target : `file://${target}`;
  const command =
    process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', reject);
    child.on('spawn', () => resolve());
  });
}

export async function runCli(argv: string[] = process.argv): Promise<number> {
  const program = createProgram();
  program.exitOverride((error) => {
    throw error;
  });
  try {
    await program.parseAsync(argv);
    return process.exitCode === undefined ? EXIT_OK : Number(process.exitCode);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'commander.helpDisplayed' || code === 'commander.version') return EXIT_OK;
    if (code === 'commander.help') return EXIT_OK;
    defaultIo.stderr(`[cg] usage error: ${(error as Error).message}`);
    return EXIT_USAGE;
  }
}
