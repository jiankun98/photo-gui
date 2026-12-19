/**
 * Node SDK project handle.
 *
 * Orchestration only: component parameters and node construction come from `@canvas-gui/widget`,
 * scene semantics from `@canvas-gui/core/scene`, compilation from `core/compile`,
 * rendering from `core/render` and packaging from `core/package`.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CgError,
  findNode,
  flattenNodes,
  validateScene,
  type CgErrorShape,
  type Result,
  type Scene,
  type SceneMeta,
  type SceneNode,
  type SourceRef,
  type StyleMap
} from '@canvas-gui/core/schema';
import {
  Workspace,
  addFontAsset,
  addImageAsset,
  addNode,
  createScene,
  groupNodes,
  moveNode,
  removeAsset,
  removeNode,
  removeStylesheet,
  setMeta,
  setNodeSource,
  setStylesheet,
  setTokens,
  ungroupNode,
  updateNode,
  type AddFontInput,
  type AddImageAssetInput,
  type SceneChange
} from '@canvas-gui/core/scene';
import { COMPILER_VERSION, compileScene } from '@canvas-gui/core/compile';
import {
  RENDERER_VERSION,
  inspectBuild,
  renderBuild,
  writeBuild,
  type InspectResult,
  type RenderReport
} from '@canvas-gui/core/render';
import { packageDigest, packPackageToFile, unpackPackageFile } from '@canvas-gui/core/package';
import {
  buildNode,
  type BoxInput,
  type CanvasInput,
  type GroupInput,
  type ImageInput,
  type SvgInput,
  type TextInput
} from '@canvas-gui/widget';
import { failure, success, type OpResult, type SceneDiff, type SceneDiffEntry } from './result.js';

const STAGE = 'agent.sdk';
const MAX_SNAPSHOTS = 64;

export interface CreateProjectInput {
  directory: string;
  canvas: { width: number; height: number; background?: string };
  meta?: SceneMeta;
  tokens?: Record<string, string>;
}

export interface ImportPackageInput {
  file: string;
  directory: string;
}

export interface OpOptions {
  expectedRevision?: number;
  /** Save `scene.json` after the operation. Defaults to true. */
  save?: boolean;
}

export interface NodeAddOptions extends OpOptions {
  parentId?: string;
  index?: number;
}

export interface SourceNodeInput {
  /** Inline SVG / Canvas source text, or an existing `{ path, sha256 }` reference. */
  source: string | SourceRef;
  /** Explicit path under `nodes/` when passing inline text. Defaults to `nodes/<id>.<ext>`. */
  path?: string;
}

export interface SceneSummary {
  revision: number;
  canvas: Scene['canvas'];
  meta: Scene['meta'];
  nodeCount: number;
  nodeTypes: Record<string, number>;
  assets: { fonts: string[]; images: string[] };
  styles: string[];
  sources: string[];
}

export interface RenderOptions {
  output?: string;
  report?: string;
  buildDir?: string;
  executablePath?: string;
}

export interface RenderOutcome {
  ok: boolean;
  path?: string;
  width: number;
  height: number;
  sha256?: string;
  reportPath?: string;
  report: RenderReport;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

export interface ExportResult {
  ok: boolean;
  path: string;
  bytes: number;
  sha256?: string;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

function agentError(code: string, message: string, extra: Record<string, unknown> = {}): CgError {
  return new CgError({ code, message, stage: STAGE, ...extra });
}

function mimeOf(relativePath: string): string {
  switch (path.extname(relativePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

export class Project {
  private readonly workspace: Workspace;
  private readonly snapshots = new Map<number, Scene>();

  private constructor(workspace: Workspace) {
    this.workspace = workspace;
    this.snapshots.set(workspace.scene.revision, structuredClone(workspace.scene));
  }

  static async create(input: CreateProjectInput): Promise<Project> {
    const scene = createScene({ canvas: input.canvas, meta: input.meta, tokens: input.tokens });
    const workspace = await Workspace.create(input.directory, scene);
    return new Project(workspace);
  }

  static async open(directory: string): Promise<Project> {
    const workspace = await Workspace.open(directory);
    return new Project(workspace);
  }

  static async importPackage(input: ImportPackageInput): Promise<Project> {
    const result = await unpackPackageFile(input.file);
    if (!result.ok || !result.data) {
      const first = result.errors[0];
      throw agentError(first?.code ?? 'PACKAGE_INVALID', first?.message ?? 'Package verification failed', {
        path: first?.path,
        details: { errors: result.errors },
        suggestion: first?.suggestion
      });
    }

    const target = path.resolve(input.directory);
    const existing = await fs.readdir(target).catch(() => undefined);
    if (existing && existing.length > 0) {
      throw agentError('AGENT_WORKSPACE_NOT_EMPTY', `Target directory "${input.directory}" is not empty`, {
        path: input.directory,
        suggestion: 'Import into a new or empty directory so nothing is overwritten'
      });
    }

    const contents = result.data;
    const staging = `${target}.importing`;
    await fs.rm(staging, { recursive: true, force: true });

    try {
      const scene: Scene = {
        ...contents.scene,
        provenance: {
          ...(contents.scene.provenance ?? {}),
          importedFrom: path.basename(input.file),
          importedAt: new Date().toISOString(),
          packageVersion: contents.manifest.packageVersion,
          compilerVersion: contents.manifest.compilerVersion,
          rendererVersion: contents.manifest.rendererVersion,
          chromiumVersion: contents.manifest.chromiumVersion
        }
      };

      const workspace = await Workspace.create(staging, scene);
      for (const [relative, data] of contents.files) {
        if (relative === 'scene.json') continue;
        if (relative.startsWith('assets/') || relative.startsWith('nodes/')) {
          await workspace.writeBinary(relative, data);
        }
      }

      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(staging, target);
      return await Project.open(target);
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  get directory(): string {
    return this.workspace.directory;
  }

  get scene(): Scene {
    return this.workspace.scene;
  }

  get revision(): number {
    return this.workspace.scene.revision;
  }

  // --- reads ---------------------------------------------------------------------

  summary(): SceneSummary {
    const scene = this.workspace.scene;
    const nodes = flattenNodes(scene.root);
    const nodeTypes: Record<string, number> = {};
    for (const node of nodes) nodeTypes[node.type] = (nodeTypes[node.type] ?? 0) + 1;
    return {
      revision: scene.revision,
      canvas: scene.canvas,
      meta: scene.meta,
      nodeCount: nodes.length,
      nodeTypes,
      assets: {
        fonts: (scene.assets?.fonts ?? []).map((font) => font.id),
        images: (scene.assets?.images ?? []).map((image) => image.id)
      },
      styles: (scene.styles ?? []).map((style) => style.id),
      sources: nodes
        .filter((node) => node.type === 'svg' || node.type === 'canvas')
        .map((node) => (node as { source?: SourceRef }).source?.path ?? '')
        .filter(Boolean)
    };
  }

  getNode(id: string): SceneNode | undefined {
    return findNode(this.workspace.scene.root, id);
  }

  queryNodes(filter: { type?: string; name?: string; visible?: boolean } = {}): SceneNode[] {
    return flattenNodes(this.workspace.scene.root).filter((node) => {
      if (filter.type && node.type !== filter.type) return false;
      if (filter.name && node.name !== filter.name) return false;
      if (filter.visible !== undefined && (node.visible !== false) !== filter.visible) return false;
      return true;
    });
  }

  async getSource(relativePath: string): Promise<string> {
    return this.workspace.readSource(relativePath);
  }

  diff(fromRevision: number, toRevision: number): SceneDiff {
    const before = this.snapshots.get(fromRevision);
    const after = this.snapshots.get(toRevision) ?? this.workspace.scene;
    if (!before) {
      throw agentError('AGENT_REVISION_NOT_FOUND', `Revision ${fromRevision} is not available in this session`, {
        suggestion: 'Diff revisions produced in the current session, or re-open the project'
      });
    }
    const entries: SceneDiffEntry[] = [];
    const beforeNodes = new Map(flattenNodes(before.root).map((node) => [node.id, node]));
    const afterNodes = new Map(flattenNodes(after.root).map((node) => [node.id, node]));
    for (const [id, node] of afterNodes) {
      const previous = beforeNodes.get(id);
      if (!previous) entries.push({ nodeId: id, op: 'added', after: node });
      else if (JSON.stringify(previous) !== JSON.stringify(node)) {
        entries.push({ nodeId: id, op: 'changed', before: previous, after: node });
      }
    }
    for (const [id, node] of beforeNodes) {
      if (!afterNodes.has(id)) entries.push({ nodeId: id, op: 'removed', before: node });
    }
    return { from: fromRevision, to: toRevision, entries };
  }

  // --- writes --------------------------------------------------------------------

  private async run<T>(
    operation: (scene: Scene) => { scene: Scene; changed: SceneChange[] },
    options: OpOptions,
    data?: (scene: Scene) => T
  ): Promise<OpResult<T>> {
    try {
      if (options.expectedRevision !== undefined && options.expectedRevision !== this.revision) {
        throw agentError(
          'SCENE_REVISION_CONFLICT',
          `Expected revision ${options.expectedRevision} but the scene is at ${this.revision}`,
          { suggestion: 'Re-read the scene and retry with the current revision' }
        );
      }
      const changed = this.workspace.apply(operation);
      this.snapshots.set(this.revision, structuredClone(this.workspace.scene));
      if (this.snapshots.size > MAX_SNAPSHOTS) {
        this.snapshots.delete(Math.min(...this.snapshots.keys()));
      }
      if (options.save !== false) await this.workspace.save();
      return success(this.revision, changed, data ? data(this.workspace.scene) : undefined);
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  async addNode(
    type: 'group' | 'box' | 'text' | 'image' | 'svg' | 'canvas',
    input: unknown,
    options: NodeAddOptions = {}
  ): Promise<OpResult<SceneNode>> {
    try {
      const node = buildNode(type, input as never);
      return await this.run(
        (scene) => addNode(scene, node, { parentId: options.parentId, index: options.index }),
        options,
        (scene) => findNode(scene.root, node.id)
      );
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  addGroup(input: GroupInput, options: NodeAddOptions = {}): Promise<OpResult<SceneNode>> {
    return this.addNode('group', input, options);
  }

  addBox(input: BoxInput, options: NodeAddOptions = {}): Promise<OpResult<SceneNode>> {
    return this.addNode('box', input, options);
  }

  addText(input: TextInput, options: NodeAddOptions = {}): Promise<OpResult<SceneNode>> {
    return this.addNode('text', input, options);
  }

  addImage(input: ImageInput, options: NodeAddOptions = {}): Promise<OpResult<SceneNode>> {
    return this.addNode('image', input, options);
  }

  /** Add an SVG node. `source` may be inline markup or an existing `{ path, sha256 }` reference. */
  async addSvg(input: Omit<SvgInput, 'source'> & SourceNodeInput, options: NodeAddOptions = {}): Promise<OpResult<SceneNode>> {
    return this.addSourceNode('svg', input, options);
  }

  /** Add a Canvas node. `source` may be inline script text or an existing `{ path, sha256 }` reference. */
  async addCanvas(
    input: Omit<CanvasInput, 'source'> & SourceNodeInput,
    options: NodeAddOptions = {}
  ): Promise<OpResult<SceneNode>> {
    return this.addSourceNode('canvas', input, options);
  }

  private async addSourceNode(
    type: 'svg' | 'canvas',
    input: (Omit<SvgInput, 'source'> | Omit<CanvasInput, 'source'>) & SourceNodeInput,
    options: NodeAddOptions
  ): Promise<OpResult<SceneNode>> {
    try {
      const extension = type === 'svg' ? '.svg' : '.js';
      let ref: SourceRef;
      if (typeof input.source === 'string') {
        const relative = input.path ?? `nodes/${input.id}${extension}`;
        ref = await this.workspace.writeSource(relative, input.source);
      } else {
        ref = input.source;
      }
      const node =
        type === 'svg'
          ? buildNode('svg', { ...(input as Omit<SvgInput, 'source'>), source: ref })
          : buildNode('canvas', { ...(input as Omit<CanvasInput, 'source'>), source: ref });
      return await this.run(
        (scene) => addNode(scene, node, { parentId: options.parentId, index: options.index }),
        options,
        (scene) => findNode(scene.root, node.id)
      );
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  /** Write inline source text to `nodes/` and return its reference. */
  async writeSource(relativePath: string, content: string): Promise<SourceRef> {
    return this.workspace.writeSource(relativePath, content);
  }

  updateNode(id: string, patch: Partial<SceneNode>, options: OpOptions = {}): Promise<OpResult<SceneNode>> {
    return this.run((scene) => updateNode(scene, id, patch), options, (scene) => findNode(scene.root, id));
  }

  setStyle(id: string, style: StyleMap, options: OpOptions = {}): Promise<OpResult<SceneNode>> {
    return this.run(
      (scene) => updateNode(scene, id, { style } as Partial<SceneNode>),
      options,
      (scene) => findNode(scene.root, id)
    );
  }

  removeNode(id: string, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => removeNode(scene, id), options);
  }

  moveNode(id: string, target: { parentId?: string; index?: number }, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => moveNode(scene, id, target), options);
  }

  reorder(id: string, target: { parentId?: string; index?: number }, options: OpOptions = {}): Promise<OpResult> {
    return this.moveNode(id, target, options);
  }

  group(ids: string[], groupOptions: { id: string; name?: string }, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => groupNodes(scene, ids, groupOptions), options);
  }

  ungroup(id: string, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => ungroupNode(scene, id), options);
  }

  setTokens(cssVariables: Record<string, string>, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => setTokens(scene, cssVariables), options);
  }

  setMeta(meta: SceneMeta, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => setMeta(scene, meta), options);
  }

  async setStylesheet(id: string, content: string, options: OpOptions & { path?: string } = {}): Promise<OpResult> {
    try {
      const relative = options.path ?? `nodes/${id}.css`;
      const ref = await this.workspace.writeSource(relative, content);
      return await this.run((scene) => setStylesheet(scene, { id, source: ref }), options);
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  removeStylesheet(id: string, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => removeStylesheet(scene, id), options);
  }

  async setNodeSource(nodeId: string, content: string, options: OpOptions & { path?: string } = {}): Promise<OpResult> {
    try {
      const node = this.getNode(nodeId);
      if (!node) throw agentError('SCENE_NODE_NOT_FOUND', `Node "${nodeId}" does not exist`, { nodeId });
      const extension = node.type === 'svg' ? '.svg' : node.type === 'canvas' ? '.js' : undefined;
      if (!extension) {
        throw agentError('SCENE_SOURCE_NOT_SUPPORTED', `Node "${nodeId}" does not accept a source reference`, { nodeId });
      }
      const relative = options.path ?? `nodes/${nodeId}${extension}`;
      const ref = await this.workspace.writeSource(relative, content);
      return await this.run((scene) => setNodeSource(scene, nodeId, ref), options);
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  async addFont(input: AddFontInput, options: OpOptions = {}): Promise<OpResult> {
    try {
      const asset = await this.workspace.addFont(input);
      return await this.run((scene) => addFontAsset(scene, asset), options, () => asset);
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  async addImageAsset(input: AddImageAssetInput, options: OpOptions = {}): Promise<OpResult> {
    try {
      const asset = await this.workspace.addImageAsset(input);
      return await this.run((scene) => addImageAsset(scene, asset), options, () => asset);
    } catch (error) {
      return failure(this.revision, error);
    }
  }

  removeAsset(assetId: string, options: OpOptions = {}): Promise<OpResult> {
    return this.run((scene) => removeAsset(scene, assetId), options);
  }

  async save(): Promise<void> {
    await this.workspace.save();
  }

  // --- validation & output -------------------------------------------------------

  async validate(): Promise<Result<Scene>> {
    const sources = await this.workspace.sourceMap();
    return validateScene(this.workspace.scene, { sources });
  }

  private async loadFiles(): Promise<{ sources: Map<string, string>; assets: Map<string, Uint8Array> }> {
    const sources = await this.workspace.sourceMap();
    const assets = new Map<string, Uint8Array>();
    for (const font of this.workspace.scene.assets?.fonts ?? []) {
      assets.set(font.path, await this.workspace.readBinary(font.path));
    }
    for (const image of this.workspace.scene.assets?.images ?? []) {
      assets.set(image.path, await this.workspace.readBinary(image.path));
    }
    return { sources, assets };
  }

  private compile(mode: 'inline' | 'url', sources: Map<string, string>, assets: Map<string, Uint8Array>): string {
    return compileScene(
      this.workspace.scene,
      {
        getSource: (relative) => sources.get(relative),
        getAsset: (relative) => {
          const data = assets.get(relative);
          if (!data) return undefined;
          return { mime: mimeOf(relative), base64: Buffer.from(data).toString('base64') };
        }
      },
      { assetMode: mode }
    ).html;
  }

  private async materializeBuild(buildDir: string): Promise<{ html: string; sources: Map<string, string>; assets: Map<string, Uint8Array> }> {
    const { sources, assets } = await this.loadFiles();
    const html = this.compile('url', sources, assets);
    const buildFiles = new Map<string, Uint8Array>();
    const encoder = new TextEncoder();
    for (const [relative, content] of sources) buildFiles.set(relative, encoder.encode(content));
    for (const [relative, data] of assets) buildFiles.set(relative, data);
    await writeBuild(buildDir, html, buildFiles);
    return { html, sources, assets };
  }

  async render(options: RenderOptions = {}): Promise<RenderOutcome> {
    const validation = await this.validate();
    if (!validation.ok) {
      return {
        ok: false,
        width: this.workspace.scene.canvas.width,
        height: this.workspace.scene.canvas.height,
        report: {
          ok: false,
          renderer: { version: RENDERER_VERSION, chromium: 'unknown' },
          canvas: {
            width: this.workspace.scene.canvas.width,
            height: this.workspace.scene.canvas.height,
            deviceScaleFactor: 1
          },
          viewport: {
            width: this.workspace.scene.canvas.width,
            height: this.workspace.scene.canvas.height,
            deviceScaleFactor: 1
          },
          locale: 'zh-CN',
          timezoneId: 'UTC',
          timings: {},
          fonts: [],
          images: [],
          svgs: [],
          canvasNodes: [],
          blockedRequests: [],
          consoleMessages: [],
          pageErrors: [],
          warnings: validation.warnings,
          errors: validation.errors
        },
        errors: validation.errors,
        warnings: validation.warnings
      };
    }

    const buildDir = options.buildDir ?? path.join(this.workspace.directory, 'build');
    await this.materializeBuild(buildDir);

    const result = await renderBuild({
      buildDir,
      width: this.workspace.scene.canvas.width,
      height: this.workspace.scene.canvas.height,
      deviceScaleFactor: this.workspace.scene.canvas.deviceScaleFactor ?? 1,
      background: this.workspace.scene.canvas.background,
      executablePath: options.executablePath
    });

    if (result.ok && result.png && options.output) {
      await fs.mkdir(path.dirname(path.resolve(options.output)), { recursive: true });
      await fs.writeFile(options.output, result.png);
    }
    if (options.report) {
      await fs.mkdir(path.dirname(path.resolve(options.report)), { recursive: true });
      await fs.writeFile(options.report, `${JSON.stringify(result.report, null, 2)}\n`, 'utf8');
    }

    return {
      ok: result.ok,
      path: options.output,
      width: this.workspace.scene.canvas.width,
      height: this.workspace.scene.canvas.height,
      sha256: result.sha256,
      reportPath: options.report,
      report: result.report,
      errors: result.errors,
      warnings: result.warnings
    };
  }

  async inspect(nodeId?: string, options: { buildDir?: string; executablePath?: string } = {}): Promise<InspectResult> {
    const buildDir = options.buildDir ?? path.join(this.workspace.directory, 'build');
    await this.materializeBuild(buildDir);
    return inspectBuild({
      buildDir,
      width: this.workspace.scene.canvas.width,
      height: this.workspace.scene.canvas.height,
      deviceScaleFactor: this.workspace.scene.canvas.deviceScaleFactor ?? 1,
      background: this.workspace.scene.canvas.background,
      executablePath: options.executablePath,
      nodeId
    });
  }

  async exportPng(output: string, options: { executablePath?: string } = {}): Promise<RenderOutcome> {
    return this.render({ output, executablePath: options.executablePath });
  }

  async exportHtml(output: string, options: { standalone?: boolean } = {}): Promise<ExportResult> {
    try {
      const validation = await this.validate();
      if (!validation.ok) {
        return { ok: false, path: output, bytes: 0, errors: validation.errors, warnings: validation.warnings };
      }
      const { sources, assets } = await this.loadFiles();
      const html = this.compile(options.standalone === false ? 'url' : 'inline', sources, assets);
      await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
      await fs.writeFile(output, html, 'utf8');
      return { ok: true, path: output, bytes: Buffer.byteLength(html, 'utf8'), errors: [], warnings: validation.warnings };
    } catch (error) {
      const shape =
        error instanceof CgError
          ? error.toShape()
          : { code: 'AGENT_EXPORT_FAILED', message: String(error), stage: STAGE };
      return { ok: false, path: output, bytes: 0, errors: [shape], warnings: [] };
    }
  }

  async exportPackage(output: string, options: { createdAt?: string; executablePath?: string } = {}): Promise<ExportResult> {
    try {
      const validation = await this.validate();
      if (!validation.ok) {
        return { ok: false, path: output, bytes: 0, errors: validation.errors, warnings: validation.warnings };
      }

      const buildDir = path.join(this.workspace.directory, 'build');
      const { html, sources, assets } = await this.materializeBuild(buildDir);

      const render = await renderBuild({
        buildDir,
        width: this.workspace.scene.canvas.width,
        height: this.workspace.scene.canvas.height,
        deviceScaleFactor: this.workspace.scene.canvas.deviceScaleFactor ?? 1,
        background: this.workspace.scene.canvas.background,
        executablePath: options.executablePath
      });
      if (!render.ok || !render.png) {
        return { ok: false, path: output, bytes: 0, errors: render.errors, warnings: [...validation.warnings, ...render.warnings] };
      }

      const packed = await packPackageToFile(
        {
          scene: this.workspace.scene,
          sources,
          assets,
          preview: render.png,
          compiledHtml: html,
          renderReport: render.report,
          versions: {
            compiler: COMPILER_VERSION,
            renderer: RENDERER_VERSION,
            chromium: render.report.renderer.chromium
          },
          createdAt: options.createdAt ?? new Date().toISOString()
        },
        output
      );

      const verify = await unpackPackageFile(output);
      if (!verify.ok) {
        await fs.rm(output, { force: true });
        return { ok: false, path: output, bytes: 0, errors: verify.errors, warnings: [...validation.warnings, ...render.warnings] };
      }

      return {
        ok: true,
        path: output,
        bytes: packed.bytes.byteLength,
        sha256: packageDigest(packed.bytes),
        errors: [],
        warnings: [...validation.warnings, ...render.warnings]
      };
    } catch (error) {
      const shape =
        error instanceof CgError
          ? error.toShape()
          : { code: 'AGENT_EXPORT_FAILED', message: String(error), stage: STAGE };
      return { ok: false, path: output, bytes: 0, errors: [shape], warnings: [] };
    }
  }
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  return Project.create(input);
}

export async function openWorkspace(directory: string): Promise<Project> {
  return Project.open(directory);
}

export async function openPackage(input: ImportPackageInput): Promise<Project> {
  return Project.importPackage(input);
}
