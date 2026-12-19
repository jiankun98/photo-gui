/**
 * Workspace: the on-disk editing surface used by agents.
 * Layout: scene.json + assets/{fonts,images} + nodes/ (+ build/ and exports/ created on demand).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { imageSize } from 'image-size';
import { sha256OfBytes, sha256OfText } from '../shared/hash.js';
import { cgError } from '../schema/errors.js';
import { LIMITS } from '../schema/limits.js';
import { checkRelativePath, checkSourcePath } from '../schema/paths.js';
import type { FontAsset, ImageAsset, Scene, SourceRef } from '../schema/types.js';
import type { SceneChange, SceneOpResult } from './ops.js';

export const SCENE_FILE = 'scene.json';

const FONT_MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
};

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

export interface AddFontInput {
  id: string;
  file: string;
  family: string;
  weight?: number;
  style?: 'normal' | 'italic';
  license: string;
  source?: string;
}

export interface AddImageAssetInput {
  id: string;
  file: string;
  license: string;
  source?: string;
}

const STAGE = 'workspace';

export class Workspace {
  readonly directory: string;
  private current: Scene;

  private constructor(directory: string, scene: Scene) {
    this.directory = directory;
    this.current = scene;
  }

  static async create(directory: string, scene: Scene): Promise<Workspace> {
    await fs.mkdir(directory, { recursive: true });
    await fs.mkdir(path.join(directory, 'nodes'), { recursive: true });
    await fs.mkdir(path.join(directory, 'assets', 'fonts'), { recursive: true });
    await fs.mkdir(path.join(directory, 'assets', 'images'), { recursive: true });
    const workspace = new Workspace(directory, scene);
    await workspace.save();
    return workspace;
  }

  static async open(directory: string): Promise<Workspace> {
    const file = path.join(directory, SCENE_FILE);
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      throw cgError('WORKSPACE_SCENE_NOT_FOUND', STAGE, `No ${SCENE_FILE} found in ${directory}`, {
        path: file,
        suggestion: 'Create a project first or import a .cgpkg'
      });
    }
    let scene: Scene;
    try {
      scene = JSON.parse(raw) as Scene;
    } catch (error) {
      throw cgError('WORKSPACE_SCENE_INVALID', STAGE, `${SCENE_FILE} is not valid JSON: ${(error as Error).message}`, {
        path: file
      });
    }
    return new Workspace(directory, scene);
  }

  get scene(): Scene {
    return this.current;
  }

  resolve(relativePath: string): string {
    const check = checkRelativePath(relativePath);
    if (!check.ok) {
      throw cgError('WORKSPACE_PATH_INVALID', STAGE, `Invalid path "${relativePath}": ${check.reason}`, {
        path: relativePath
      });
    }
    return path.join(this.directory, ...relativePath.split('/'));
  }

  async save(): Promise<void> {
    const file = path.join(this.directory, SCENE_FILE);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(this.current, null, 2)}\n`, 'utf8');
  }

  /** Apply an operation in memory. Call save() to persist. */
  apply(operation: (scene: Scene) => SceneOpResult): SceneChange[] {
    const result = operation(this.current);
    this.current = result.scene;
    return result.changed;
  }

  async applyAndSave(operation: (scene: Scene) => SceneOpResult): Promise<SceneChange[]> {
    const changed = this.apply(operation);
    await this.save();
    return changed;
  }

  replaceScene(scene: Scene): void {
    this.current = scene;
  }

  async exists(relativePath: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(relativePath));
      return true;
    } catch {
      return false;
    }
  }

  async writeBinary(relativePath: string, data: Uint8Array): Promise<void> {
    const target = this.resolve(relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }

  async readBinary(relativePath: string): Promise<Uint8Array> {
    const target = this.resolve(relativePath);
    return new Uint8Array(await fs.readFile(target));
  }

  async writeSource(relativePath: string, content: string): Promise<SourceRef> {
    const extension = relativePath.endsWith('.css')
      ? '.css'
      : relativePath.endsWith('.svg')
        ? '.svg'
        : relativePath.endsWith('.js')
          ? '.js'
          : undefined;
    if (!extension) {
      throw cgError('WORKSPACE_SOURCE_EXTENSION_INVALID', STAGE, `Unsupported source extension: ${relativePath}`, {
        path: relativePath,
        suggestion: 'Only .css, .svg and .js sources are allowed; HTML is never a source'
      });
    }
    const check = checkSourcePath(relativePath, extension);
    if (!check.ok) {
      throw cgError('WORKSPACE_SOURCE_PATH_INVALID', STAGE, `Invalid source path: ${check.reason}`, {
        path: relativePath
      });
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > LIMITS.maxSourceBytes) {
      throw cgError('WORKSPACE_SOURCE_TOO_LARGE', STAGE, `Source exceeds ${LIMITS.maxSourceBytes} bytes`, {
        path: relativePath
      });
    }
    await this.writeBinary(relativePath, new TextEncoder().encode(content));
    return { path: relativePath, sha256: sha256OfText(content) };
  }

  async readSource(relativePath: string): Promise<string> {
    return new TextDecoder().decode(await this.readBinary(relativePath));
  }

  async listSources(): Promise<string[]> {
    const root = path.join(this.directory, 'nodes');
    const out: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative);
        else out.push(`nodes/${relative}`);
      }
    };
    await walk(root, '');
    return out.sort();
  }

  async sourceMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const sourcePath of await this.listSources()) {
      map.set(sourcePath, await this.readSource(sourcePath));
    }
    return map;
  }

  async addFont(input: AddFontInput): Promise<FontAsset> {
    const extension = path.extname(input.file).toLowerCase();
    const mime = FONT_MIME[extension];
    if (!mime) {
      throw cgError('WORKSPACE_FONT_TYPE_UNSUPPORTED', STAGE, `Unsupported font file: ${input.file}`, {
        assetId: input.id,
        suggestion: 'Use .woff2, .woff, .ttf or .otf'
      });
    }
    const data = new Uint8Array(await fs.readFile(input.file));
    if (data.byteLength > LIMITS.maxFontBytes) {
      throw cgError('WORKSPACE_FONT_TOO_LARGE', STAGE, `Font exceeds ${LIMITS.maxFontBytes} bytes`, {
        assetId: input.id
      });
    }
    const relativePath = `assets/fonts/${input.id}${extension}`;
    await this.writeBinary(relativePath, data);
    return {
      id: input.id,
      path: relativePath,
      mime,
      sha256: sha256OfBytes(data),
      family: input.family,
      weight: input.weight ?? 400,
      style: input.style ?? 'normal',
      license: input.license,
      source: input.source ?? 'internal'
    };
  }

  async addImageAsset(input: AddImageAssetInput): Promise<ImageAsset> {
    const extension = path.extname(input.file).toLowerCase();
    const mime = IMAGE_MIME[extension];
    if (!mime) {
      throw cgError('WORKSPACE_IMAGE_TYPE_UNSUPPORTED', STAGE, `Unsupported image file: ${input.file}`, {
        assetId: input.id,
        suggestion: 'Use .png, .jpg, .jpeg or .webp'
      });
    }
    const data = new Uint8Array(await fs.readFile(input.file));
    if (data.byteLength > LIMITS.maxImageBytes) {
      throw cgError('WORKSPACE_IMAGE_TOO_LARGE', STAGE, `Image exceeds ${LIMITS.maxImageBytes} bytes`, {
        assetId: input.id
      });
    }
    let dimensions: { width?: number; height?: number };
    try {
      dimensions = imageSize(data);
    } catch (error) {
      throw cgError('WORKSPACE_IMAGE_INVALID', STAGE, `Image cannot be decoded: ${(error as Error).message}`, {
        assetId: input.id
      });
    }
    const width = dimensions.width ?? 0;
    const height = dimensions.height ?? 0;
    if (width <= 0 || height <= 0) {
      throw cgError('WORKSPACE_IMAGE_INVALID', STAGE, 'Image dimensions could not be determined', {
        assetId: input.id
      });
    }
    const relativePath = `assets/images/${input.id}${extension}`;
    await this.writeBinary(relativePath, data);
    return {
      id: input.id,
      path: relativePath,
      mime,
      sha256: sha256OfBytes(data),
      width,
      height,
      license: input.license,
      source: input.source ?? 'internal'
    };
  }
}
