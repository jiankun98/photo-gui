/**
 * MCP server for canvas-gui.
 *
 * Protocol adaptation only: component metadata comes from `@canvas-gui/widget`,
 * every scene semantic comes from `@canvas-gui/core`. Each project has a write lock so
 * only one mutating tool runs at a time; read-only tools stay concurrent.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { sha256OfBytes, toErrorShape } from '@canvas-gui/core/schema';
import { convertDesign } from '@canvas-gui/formats-convert';
import { COMPONENT_EXAMPLES, listComponents, listStyleGroups } from '@canvas-gui/widget';
import { Project } from '../sdk/project.js';
import { createSystemFontResolver } from '../cli/system-fonts.js';
import { createCgpkgNodeRasterizer } from '../cli/node-rasterizer.js';
import { writeFontPackage } from '../cli/font-package.js';

export const MCP_SERVER_NAME = 'canvas-gui';
export const MCP_SERVER_VERSION = '0.1.0';

type ToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
};

function jsonResult(value: unknown, isError = false): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError };
}

function errorResult(error: unknown): ToolResult {
  const shape = toErrorShape(error);
  return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: shape }, null, 2) }], isError: true };
}

/** Serializes mutating operations per project; reads are not locked. */
class ProjectRegistry {
  private readonly projects = new Map<string, Project>();
  private readonly locks = new Map<string, Promise<unknown>>();

  set(id: string, project: Project): void {
    this.projects.set(id, project);
  }

  get(id: string): Project {
    const project = this.projects.get(id);
    if (!project) {
      throw new Error(`Unknown projectId "${id}". Call cg_project_open or cg_project_create first.`);
    }
    return project;
  }

  has(id: string): boolean {
    return this.projects.has(id);
  }

  delete(id: string): void {
    this.projects.delete(id);
    this.locks.delete(id);
  }

  list(): string[] {
    return [...this.projects.keys()];
  }

  /** Run a mutating operation while holding the project lock. */
  async withLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const next = previous.then(operation, operation);
    this.locks.set(
      id,
      next.then(
        () => undefined,
        () => undefined
      )
    );
    return next;
  }
}

const frameSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().min(0),
  height: z.number().min(0)
});

const styleSchema = z.record(z.union([z.string(), z.number()]));

const commonNodeShape = {
  id: z.string().describe('Stable unique node id ([A-Za-z0-9_-]+)'),
  frame: frameSchema.describe('Frame relative to the parent content box'),
  name: z.string().optional(),
  classes: z.array(z.string()).optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
  opacity: z.number().min(0).max(1).optional(),
  blendMode: z.enum(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten']).optional(),
  rotation: z.number().min(-360).max(360).optional(),
  transformOrigin: z.string().optional(),
  clip: z.object({ type: z.literal('rect'), radius: z.number().min(0) }).nullable().optional(),
  style: styleSchema.optional().describe('Open CSS declaration map (camelCase keys or --* custom properties)')
};

export function createMcpServer(): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const registry = new ProjectRegistry();

  // --- project -------------------------------------------------------------------

  server.registerTool(
    'cg_project_create',
    {
      title: 'Create project',
      description: 'Create a workspace from scratch.',
      inputSchema: {
        projectId: z.string(),
        directory: z.string(),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        background: z.string().optional(),
        title: z.string().optional()
      }
    },
    async ({ projectId, directory, width, height, background, title }) => {
      try {
        const project = await Project.create({
          directory,
          canvas: { width, height, background },
          meta: title ? { title } : undefined
        });
        registry.set(projectId, project);
        return jsonResult({ ok: true, projectId, directory: project.directory, revision: project.revision });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_project_import',
    {
      title: 'Import package',
      description: 'Verify a .cgpkg and unpack it losslessly into an empty workspace directory.',
      inputSchema: { projectId: z.string(), file: z.string(), directory: z.string() }
    },
    async ({ projectId, file, directory }) => {
      try {
        const project = await Project.importPackage({ file, directory });
        registry.set(projectId, project);
        return jsonResult({ ok: true, projectId, directory: project.directory, revision: project.revision });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_project_open',
    {
      title: 'Open project',
      description: 'Open an existing workspace directory.',
      inputSchema: { projectId: z.string(), directory: z.string() }
    },
    async ({ projectId, directory }) => {
      try {
        const project = await Project.open(directory);
        registry.set(projectId, project);
        return jsonResult({ ok: true, projectId, summary: project.summary() });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_project_info',
    {
      title: 'Project info',
      description: 'Return a compact summary of the project.',
      inputSchema: { projectId: z.string() }
    },
    async ({ projectId }) => {
      try {
        return jsonResult({ ok: true, summary: registry.get(projectId).summary() });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_project_close',
    {
      title: 'Close project',
      description: 'Drop the project handle. The workspace files are left untouched.',
      inputSchema: { projectId: z.string() }
    },
    async ({ projectId }) => {
      registry.delete(projectId);
      return jsonResult({ ok: true, projectId, open: registry.list() });
    }
  );

  // --- reads ---------------------------------------------------------------------

  server.registerTool(
    'cg_scene_get',
    {
      title: 'Scene summary',
      description: 'Return a scene summary. Source text is never included by default.',
      inputSchema: { projectId: z.string() }
    },
    async ({ projectId }) => {
      try {
        return jsonResult({ ok: true, summary: registry.get(projectId).summary() });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_scene_query',
    {
      title: 'Query nodes',
      description: 'Query nodes by id, type, name or visibility.',
      inputSchema: {
        projectId: z.string(),
        type: z.enum(['group', 'box', 'text', 'image', 'svg', 'canvas']).optional(),
        name: z.string().optional(),
        visible: z.boolean().optional()
      }
    },
    async ({ projectId, ...filter }) => {
      try {
        const nodes = registry.get(projectId).queryNodes(filter);
        return jsonResult({ ok: true, count: nodes.length, nodes });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_get',
    {
      title: 'Get node',
      description: 'Return a single node and its source reference.',
      inputSchema: { projectId: z.string(), nodeId: z.string() }
    },
    async ({ projectId, nodeId }) => {
      try {
        const node = registry.get(projectId).getNode(nodeId);
        if (!node) return jsonResult({ ok: false, error: { code: 'SCENE_NODE_NOT_FOUND', message: `Node "${nodeId}" does not exist`, stage: 'mcp' } }, true);
        return jsonResult({ ok: true, node });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_source_get',
    {
      title: 'Get source',
      description: 'Read a CSS / SVG / Canvas source file on demand.',
      inputSchema: { projectId: z.string(), path: z.string() }
    },
    async ({ projectId, path: sourcePath }) => {
      try {
        return jsonResult({ ok: true, path: sourcePath, source: await registry.get(projectId).getSource(sourcePath) });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_diff',
    {
      title: 'Diff revisions',
      description: 'Compare two revisions recorded in the current session.',
      inputSchema: { projectId: z.string(), from: z.number().int(), to: z.number().int() }
    },
    async ({ projectId, from, to }) => {
      try {
        return jsonResult({ ok: true, diff: registry.get(projectId).diff(from, to) });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_component_catalog',
    {
      title: 'Component catalog',
      description: 'Return the widget component catalog: common fields, structural fields, style parameters, defaults and examples.',
      inputSchema: { type: z.enum(['group', 'box', 'text', 'image', 'svg', 'canvas']).optional() }
    },
    async ({ type }) => {
      const components = listComponents().filter((definition) => !type || definition.type === type);
      return jsonResult({
        ok: true,
        components,
        styleGroups: listStyleGroups(),
        examples: COMPONENT_EXAMPLES.filter((example) => !type || example.type === type)
      });
    }
  );

  // --- writes --------------------------------------------------------------------

  server.registerTool(
    'cg_node_add',
    {
      title: 'Add node',
      description: 'Add a node. Parameters come from the widget catalog (cg_component_catalog).',
      inputSchema: {
        projectId: z.string(),
        type: z.enum(['group', 'box', 'text', 'image', 'svg', 'canvas']),
        parentId: z.string().optional(),
        index: z.number().int().min(0).optional(),
        expectedRevision: z.number().int().optional(),
        input: z.object(commonNodeShape).passthrough()
      }
    },
    async ({ projectId, type, parentId, index, expectedRevision, input }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).addNode(type, input, { parentId, index, expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_update',
    {
      title: 'Update node',
      description: 'Patch node fields. Ids and types are immutable.',
      inputSchema: {
        projectId: z.string(),
        nodeId: z.string(),
        patch: z.record(z.unknown()),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeId, patch, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).updateNode(nodeId, patch as never, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_remove',
    {
      title: 'Remove node',
      description: 'Remove a node.',
      inputSchema: { projectId: z.string(), nodeId: z.string(), expectedRevision: z.number().int().optional() }
    },
    async ({ projectId, nodeId, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).removeNode(nodeId, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_move',
    {
      title: 'Move node',
      description: 'Reparent and/or reorder a node.',
      inputSchema: {
        projectId: z.string(),
        nodeId: z.string(),
        parentId: z.string().optional(),
        index: z.number().int().min(0).optional(),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeId, parentId, index, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).moveNode(nodeId, { parentId, index }, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_reorder',
    {
      title: 'Reorder node',
      description: 'Change paint order inside a parent.',
      inputSchema: {
        projectId: z.string(),
        nodeId: z.string(),
        parentId: z.string().optional(),
        index: z.number().int().min(0).optional(),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeId, parentId, index, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).reorder(nodeId, { parentId, index }, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_group',
    {
      title: 'Group nodes',
      description: 'Group sibling nodes into a new group node.',
      inputSchema: {
        projectId: z.string(),
        nodeIds: z.array(z.string()).min(1),
        id: z.string(),
        name: z.string().optional(),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeIds, id, name, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).group(nodeIds, { id, name }, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_node_ungroup',
    {
      title: 'Ungroup node',
      description: 'Dissolve a group and restore its children.',
      inputSchema: { projectId: z.string(), nodeId: z.string(), expectedRevision: z.number().int().optional() }
    },
    async ({ projectId, nodeId, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).ungroup(nodeId, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_style_set',
    {
      title: 'Set node style',
      description: 'Replace the CSS declaration map of a node.',
      inputSchema: {
        projectId: z.string(),
        nodeId: z.string(),
        style: styleSchema,
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeId, style, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).setStyle(nodeId, style, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_tokens_set',
    {
      title: 'Set CSS tokens',
      description: 'Replace the scene CSS variable tokens.',
      inputSchema: {
        projectId: z.string(),
        cssVariables: z.record(z.string()),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, cssVariables, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).setTokens(cssVariables, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_stylesheet_set',
    {
      title: 'Set stylesheet',
      description: 'Write a scene stylesheet into nodes/ and register it.',
      inputSchema: {
        projectId: z.string(),
        id: z.string(),
        source: z.string(),
        path: z.string().optional(),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, id, source, path: sourcePath, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).setStylesheet(id, source, { path: sourcePath, expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_source_set',
    {
      title: 'Set node source',
      description: 'Write the SVG or Canvas source of a node into nodes/.',
      inputSchema: {
        projectId: z.string(),
        nodeId: z.string(),
        source: z.string(),
        path: z.string().optional(),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, nodeId, source, path: sourcePath, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).setNodeSource(nodeId, source, { path: sourcePath, expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_asset_add',
    {
      title: 'Add asset',
      description: 'Register a font or image asset from a file inside the project directory.',
      inputSchema: {
        projectId: z.string(),
        kind: z.enum(['font', 'image']),
        id: z.string(),
        file: z.string(),
        family: z.string().optional(),
        weight: z.number().int().optional(),
        style: z.enum(['normal', 'italic']).optional(),
        license: z.string().default('user-supplied'),
        expectedRevision: z.number().int().optional()
      }
    },
    async ({ projectId, kind, id, file, family, weight, style, license, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, async () => {
          const project = registry.get(projectId);
          return kind === 'font'
            ? project.addFont({ id, file, family: family ?? id, weight, style, license }, { expectedRevision })
            : project.addImageAsset({ id, file, license }, { expectedRevision });
        });
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_asset_remove',
    {
      title: 'Remove asset',
      description: 'Remove an unused asset.',
      inputSchema: { projectId: z.string(), assetId: z.string(), expectedRevision: z.number().int().optional() }
    },
    async ({ projectId, assetId, expectedRevision }) => {
      try {
        const result = await registry.withLock(projectId, () =>
          registry.get(projectId).removeAsset(assetId, { expectedRevision })
        );
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // --- validation & output -------------------------------------------------------

  server.registerTool(
    'cg_validate',
    {
      title: 'Validate scene',
      description: 'Validate the scene, references, sources and limits.',
      inputSchema: { projectId: z.string() }
    },
    async ({ projectId }) => {
      try {
        const project = registry.get(projectId);
        const result = await project.validate();
        return jsonResult({ ok: result.ok, revision: project.revision, errors: result.errors, warnings: result.warnings }, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_render',
    {
      title: 'Render PNG',
      description: 'Compile and render the scene to a PNG inside the project directory.',
      inputSchema: {
        projectId: z.string(),
        output: z.string().optional(),
        report: z.string().optional(),
        includeImage: z.boolean().optional()
      }
    },
    async ({ projectId, output, report, includeImage }) => {
      try {
        const project = registry.get(projectId);
        const result = await project.render({
          output: output ? path.join(project.directory, output) : undefined,
          report: report ? path.join(project.directory, report) : undefined
        });
        const payload = {
          ok: result.ok,
          path: result.path,
          width: result.width,
          height: result.height,
          sha256: result.sha256,
          reportPath: result.reportPath,
          warnings: result.warnings,
          errors: result.errors
        };
        if (includeImage && result.ok) {
          const file = result.path ? await fs.readFile(result.path) : undefined;
          if (file) {
            return {
              content: [
                { type: 'text' as const, text: JSON.stringify(payload, null, 2) },
                { type: 'image' as const, data: file.toString('base64'), mimeType: 'image/png' }
              ]
            };
          }
        }
        return jsonResult(payload, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_inspect',
    {
      title: 'Inspect render',
      description: 'Return the real rendered state. Pass a node id for details; otherwise a summary is returned.',
      inputSchema: { projectId: z.string(), nodeId: z.string().optional() }
    },
    async ({ projectId, nodeId }) => {
      try {
        const result = await registry.get(projectId).inspect(nodeId);
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_export_png',
    {
      title: 'Export PNG',
      description: 'Export the final PNG.',
      inputSchema: { projectId: z.string(), output: z.string() }
    },
    async ({ projectId, output }) => {
      try {
        const project = registry.get(projectId);
        const result = await project.exportPng(path.join(project.directory, output));
        return jsonResult(
          { ok: result.ok, path: result.path, sha256: result.sha256, errors: result.errors, warnings: result.warnings },
          !result.ok
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_export_html',
    {
      title: 'Export HTML',
      description: 'Export a standalone read-only HTML file. It cannot be imported back.',
      inputSchema: { projectId: z.string(), output: z.string(), standalone: z.boolean().optional() }
    },
    async ({ projectId, output, standalone }) => {
      try {
        const project = registry.get(projectId);
        const result = await project.exportHtml(path.join(project.directory, output), { standalone });
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_export_package',
    {
      title: 'Export package',
      description: 'Validate, render, write a .cgpkg and re-verify it by reading it back.',
      inputSchema: { projectId: z.string(), output: z.string() }
    },
    async ({ projectId, output }) => {
      try {
        const project = registry.get(projectId);
        const result = await project.exportPackage(path.join(project.directory, output));
        return jsonResult(result, !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'cg_convert',
    {
      title: 'Convert design file',
      description:
        'Convert PSD/PSB, Sketch and Figma bridge JSON via UDD. Writes the converted file and returns a structured degradation report.',
      inputSchema: {
        input: z.string(),
        output: z.string(),
        to: z.enum(['psd', 'sketch', 'figma']),
        from: z.enum(['psd', 'sketch', 'figma', 'cgpkg']).optional(),
        generateTextLayout: z.boolean().optional().describe('Generate PSD Txt2 for editable text (default true)'),
        preserveColorMode: z.boolean().optional().describe('Preserve original PSD bit depth and color mode on rebuild (default true)'),
        textPreviews: z.boolean().optional().describe('Render bitmap previews for editable PSD text from .cgpkg (needs Chromium/Edge); text stays editable and visible immediately on open'),
        fontPackage: z.boolean().optional().describe('Write companion font folder (fonts/, fonts-map.json, install guide) with font binaries matching Txt2 beside output PSD'),
        fontPackageDir: z.string().optional().describe('Directory for the font package (implies fontPackage: true)'),
        report: z.string().optional(),
        pageId: z.string().optional(),
        frameId: z.string().optional()
      }
    },
    async ({ input, output, to, from, report, pageId, frameId, generateTextLayout, preserveColorMode, textPreviews, fontPackage, fontPackageDir }) => {
      try {
        const wantTextPreviews = textPreviews === true;
        const wantFontPackage = fontPackage === true || typeof fontPackageDir === 'string';
        if (wantTextPreviews && to !== 'psd') return jsonResult({ ok: false, errors: [{ code: 'TEXT_PREVIEWS_CONFLICT', message: 'textPreviews requires to = psd', stage: 'mcp' }] }, true);
        if (wantFontPackage && to !== 'psd') return jsonResult({ ok: false, errors: [{ code: 'FONT_PACKAGE_REQUIRES_PSD', message: 'fontPackage requires to = psd', stage: 'mcp' }] }, true);
        const inputPath = path.resolve(input);
        const outputPath = path.resolve(output);
        const bytes = new Uint8Array(await fs.readFile(inputPath));
        let textPreviewRasterizer;
        if (wantTextPreviews) {
          const built = await createCgpkgNodeRasterizer(bytes);
          if (!built.ok) return jsonResult({ ok: false, errors: [{ code: built.error.code, message: built.error.message, stage: 'mcp' }] }, true);
          textPreviewRasterizer = built.rasterizer;
        }
        const systemFontResolver = to === 'psd' ? createSystemFontResolver() : undefined;
        const usedFonts = new Map<string, { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }>();
        const result = await convertDesign(bytes, {
          to,
          generateTextLayout,
          ...(preserveColorMode !== undefined ? { preserveColorMode } : {}),
          ...(systemFontResolver ? { resolveFontBytes: systemFontResolver } : {}),
          ...(textPreviewRasterizer ? { textPreviews: true, textPreviewRasterizer } : {}),
          ...(wantFontPackage ? {
            preferResolvedFontBytes: true,
            onFontUsed: (font: { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }) => { usedFonts.set(font.name, font); }
          } : {}),
          ...(from ? { from } : {}),
          fileName: path.basename(inputPath),
          outputFileName: path.basename(outputPath),
          ...(pageId ? { pageId } : {}),
          ...(frameId ? { frameId } : {})
        });
        if (!result.ok || !result.data) {
          return jsonResult({ ok: false, errors: result.errors, warnings: result.warnings }, true);
        }
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.writeFile(outputPath, result.data.bytes);
        let fontPackageReport: Awaited<ReturnType<typeof writeFontPackage>> | undefined;
        if (wantFontPackage) {
          const stemOut = path.basename(outputPath).replace(/\.[^.]+$/, '');
          const fontDir = fontPackageDir ? path.resolve(fontPackageDir) : path.join(path.dirname(outputPath), `${stemOut}.fonts`);
          fontPackageReport = await writeFontPackage({
            directory: fontDir,
            psdFileName: path.basename(outputPath),
            document: result.data.document,
            store: result.data.assets,
            usedFonts,
            ...(systemFontResolver ? { resolveFontBytes: systemFontResolver } : {})
          });
        }
        const payload = {
          ok: true,
          from: result.data.from,
          to: result.data.to,
          input: inputPath,
          output: outputPath,
          bytes: result.data.bytes.byteLength,
          sha256: sha256OfBytes(result.data.bytes),
          ...(result.data.preservedOriginal ? { preservedOriginal: true } : {}),
          ...(result.data.nativeDelta ? { nativeDelta: result.data.nativeDelta } : {}),
          ...(result.data.preservedFormat ? { preservedFormat: result.data.preservedFormat } : {}),
          ...(fontPackageReport ? { fontPackage: fontPackageReport } : {}),
          warnings: result.data.warnings,
          unsupported: result.data.unsupported,
          degraded: result.data.degraded
        };
        if (report) {
          const reportPath = path.resolve(report);
          await fs.mkdir(path.dirname(reportPath), { recursive: true });
          await fs.writeFile(reportPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        }
        return jsonResult(payload);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  return server;
}

export async function startMcpServer(): Promise<McpServer> {
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
  return server;
}

export { ProjectRegistry };
