import { useEffect, useMemo, useState } from 'react';
import type { PackageContents } from '@canvas-gui/core/package/browser';
import { readLeadingTranslate, type CgErrorShape, type SceneNode } from '@canvas-gui/core/schema';
import { getComponent } from '@canvas-gui/widget';
import type { ParamMeta } from '@canvas-gui/widget';
import { formatBytes, formatFrame, formatValue } from '../lib/format';
import { listEntries, readText } from '../lib/package';
import { contentInsets, findTreeItem, type TreeItem } from '../lib/model';
import type { Selection } from './LayerTree';
import { itemBoxInNodeFrame } from '../lib/svg-items';

type Tab = 'properties' | 'assets' | 'metadata' | 'diagnostics';

interface InspectorProps {
  contents: PackageContents;
  tree: TreeItem | null;
  selection: Selection | null;
  warnings: CgErrorShape[];
  onSetItemAttribute(nodeId: string, itemId: string, name: 'opacity' | 'fill' | 'stroke', value: string): void;
  onSetNodeFrame(nodeId: string, frame: { x: number; y: number; width: number; height: number }): void;
  onSetNodeOpacity(nodeId: string, opacity: number | null): void;
  onSetNodeColor(nodeId: string, key: 'backgroundColor' | 'color', value: string | null): void;
}

/**
 * Text input that keeps a local draft and commits on blur or Enter.
 *
 * Committing on every keystroke would reject half-typed values (`#0` is not a valid
 * colour) and snap the field back, so the user could never finish typing.
 */
function CommitTextInput({
  id,
  value,
  placeholder,
  onCommit
}: {
  id?: string;
  value: string;
  placeholder?: string;
  onCommit(next: string): void;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);

  // Follow external changes (undo/redo, another edit) while the field is not being typed in.
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);

  const commit = () => {
    setFocused(false);
    if (draft !== value) onCommit(draft);
  };

  return (
    <input
      id={id}
      type="text"
      className="mono edit-text"
      value={draft}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setDraft(value);
          setFocused(false);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function SvgItemPanel({
  tree,
  selection,
  onSetAttribute
}: {
  tree: TreeItem;
  selection: Selection;
  onSetAttribute(nodeId: string, itemId: string, name: 'opacity' | 'fill' | 'stroke', value: string): void;
}) {
  const treeItem = findTreeItem(tree, selection.nodeId);
  const scan = treeItem?.svgScan;
  const item = scan?.items.find((candidate) => candidate.id === selection.itemId);
  if (!treeItem || !scan || !item) {
    return <div className="empty-hint">未找到该可移动项</div>;
  }
  const node = treeItem.node;
  const box = node.type === 'svg' ? itemBoxInNodeFrame(item, scan, node.frame, node.fit) : null;
  const translate = readLeadingTranslate(item.transform);

  return (
    <div className="tab-body">
      <div className="node-head">
        <span className="type-badge type-svg-item">item</span>
        <span className="node-id mono">{item.id}</span>
        {item.kind ? <span className="node-name">{item.kind}</span> : null}
      </div>

      <h4>可编辑属性</h4>
      <div className="edit-grid">
        <label htmlFor="edit-opacity">opacity</label>
        <div className="edit-row">
          <input
            id="edit-opacity-range"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={item.opacity === null ? 1 : Number(item.opacity)}
            onChange={(event) => onSetAttribute(node.id, item.id, 'opacity', event.target.value)}
          />
          <CommitTextInput
            id="edit-opacity"
            value={item.opacity ?? ''}
            placeholder="1"
            onCommit={(next) => onSetAttribute(node.id, item.id, 'opacity', next)}
          />
        </div>

        <label htmlFor="edit-fill">fill</label>
        <div className="edit-row">
          <input
            type="color"
            value={toColorInput(item.fill)}
            onChange={(event) => onSetAttribute(node.id, item.id, 'fill', event.target.value)}
          />
          <CommitTextInput
            id="edit-fill"
            value={item.fill ?? ''}
            placeholder="未设置"
            onCommit={(next) => onSetAttribute(node.id, item.id, 'fill', next)}
          />
        </div>

        <label htmlFor="edit-stroke">stroke</label>
        <div className="edit-row">
          <input
            type="color"
            value={toColorInput(item.stroke)}
            onChange={(event) => onSetAttribute(node.id, item.id, 'stroke', event.target.value)}
          />
          <CommitTextInput
            id="edit-stroke"
            value={item.stroke ?? ''}
            placeholder="未设置"
            onCommit={(next) => onSetAttribute(node.id, item.id, 'stroke', next)}
          />
        </div>
      </div>
      <div className="hint">
        只接受纯色字面量（#hex / rgb() / hsl() / 颜色名）。渐变引用 url(#id) 不会被覆盖，拖拽可移动位置。文本框在失焦或回车时提交。
      </div>

      <h4>结构</h4>
      <div className="kv-grid">
        <span>标签</span>
        <span className="mono">{item.tag}</span>
        <span>路径</span>
        <span className="mono">{item.path}</span>
        <span>所在节点</span>
        <span className="mono">{node.id}</span>
        <span>transform</span>
        <span className="mono">{item.transform ?? '—'}</span>
        <span>偏移（translate）</span>
        <span className="mono">{translate ? `${translate.x}, ${translate.y}` : '0, 0'}</span>
        <span>包围盒（SVG 坐标系）</span>
        <span className="mono">
          {item.bbox
            ? `${item.bbox.x.toFixed(1)}, ${item.bbox.y.toFixed(1)} · ${item.bbox.width.toFixed(1)} × ${item.bbox.height.toFixed(1)}`
            : '无法计算'}
        </span>
        <span>包围盒（节点内）</span>
        <span className="mono">
          {box ? `${box.x.toFixed(1)}, ${box.y.toFixed(1)} · ${box.width.toFixed(1)} × ${box.height.toFixed(1)}` : '—'}
        </span>
      </div>

      <h4>所在 SVG 统计</h4>
      <div className="kv-grid">
        <span>可移动项</span>
        <span className="mono">{scan.items.length}</span>
        <span>背景元素</span>
        <span className="mono">{scan.backgroundElementCount}</span>
        <span>元素总数</span>
        <span className="mono">{scan.elementCount}</span>
      </div>
    </div>
  );
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `<input type="color">` only accepts `#rrggbb`; anything else falls back to black. */
function toColorInput(value: string | null): string {
  if (!value) return '#000000';
  const trimmed = value.trim();
  if (!HEX_COLOR.test(trimmed)) return '#000000';
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

/** Editable node fields: geometry, opacity and the two colour declarations. */
function NodeEditor({
  node,
  onSetFrame,
  onSetOpacity,
  onSetColor
}: {
  node: SceneNode;
  onSetFrame(frame: { x: number; y: number; width: number; height: number }): void;
  onSetOpacity(opacity: number | null): void;
  onSetColor(key: 'backgroundColor' | 'color', value: string | null): void;
}) {
  const frame = node.frame;
  const style = node.style as Record<string, unknown> | undefined;
  const backgroundColor = typeof style?.backgroundColor === 'string' ? style.backgroundColor : null;
  const color = typeof style?.color === 'string' ? style.color : null;

  const numberField = (key: 'x' | 'y' | 'width' | 'height') => (
    <CommitTextInput
      id={`edit-frame-${key}`}
      value={String(frame[key])}
      onCommit={(next) => {
        const parsed = Number(next);
        if (!Number.isFinite(parsed)) return;
        onSetFrame({ ...frame, [key]: parsed });
      }}
    />
  );

  return (
    <>
      <h4>可编辑属性</h4>
      <div className="edit-grid">
        <label htmlFor="edit-frame-x">x</label>
        <div className="edit-row">{numberField('x')}</div>
        <label htmlFor="edit-frame-y">y</label>
        <div className="edit-row">{numberField('y')}</div>
        <label htmlFor="edit-frame-width">width</label>
        <div className="edit-row">{numberField('width')}</div>
        <label htmlFor="edit-frame-height">height</label>
        <div className="edit-row">{numberField('height')}</div>

        <label htmlFor="edit-node-opacity">opacity</label>
        <div className="edit-row">
          <input
            id="edit-node-opacity-range"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={node.opacity ?? 1}
            onChange={(event) => onSetOpacity(Number(event.target.value))}
          />
          <CommitTextInput
            id="edit-node-opacity"
            value={node.opacity === undefined ? '' : String(node.opacity)}
            placeholder="1"
            onCommit={(next) => {
              if (next.trim() === '') {
                onSetOpacity(null);
                return;
              }
              const parsed = Number(next);
              if (Number.isFinite(parsed)) onSetOpacity(parsed);
            }}
          />
        </div>

        <label htmlFor="edit-node-bg">backgroundColor</label>
        <div className="edit-row">
          <input
            type="color"
            value={toColorInput(backgroundColor)}
            onChange={(event) => onSetColor('backgroundColor', event.target.value)}
          />
          <CommitTextInput
            id="edit-node-bg"
            value={backgroundColor ?? ''}
            placeholder="未设置"
            onCommit={(next) => onSetColor('backgroundColor', next.trim() === '' ? null : next)}
          />
        </div>

        <label htmlFor="edit-node-color">color</label>
        <div className="edit-row">
          <input
            type="color"
            value={toColorInput(color)}
            onChange={(event) => onSetColor('color', event.target.value)}
          />
          <CommitTextInput
            id="edit-node-color"
            value={color ?? ''}
            placeholder="未设置"
            onCommit={(next) => onSetColor('color', next.trim() === '' ? null : next)}
          />
        </div>
      </div>
      <div className="hint">
        几何与颜色改动会写入场景并重新校验；无法通过校验的改动会被拒绝。文本框在失焦或回车时提交，清空表示移除该声明。
      </div>
    </>
  );
}

function paramValue(node: SceneNode, param: ParamMeta): unknown {
  if (param.layer === 'style') return (node.style as Record<string, unknown> | undefined)?.[param.name];
  return (node as unknown as Record<string, unknown>)[param.name];
}

function ParamTable({ node, params, emptyText }: { node: SceneNode; params: ParamMeta[]; emptyText: string }) {
  if (params.length === 0) return <div className="empty-hint">{emptyText}</div>;
  return (
    <table className="param-table">
      <thead>
        <tr>
          <th>参数</th>
          <th>当前值</th>
          <th>默认</th>
        </tr>
      </thead>
      <tbody>
        {params.map((param) => (
          <tr key={param.name} title={param.description}>
            <td>
              <span className="param-name">{param.name}</span>
              {param.required ? <span className="chip warn">必填</span> : null}
              <div className="param-desc">{param.description}</div>
            </td>
            <td className="mono">{formatValue(paramValue(node, param))}</td>
            <td className="mono muted">{param.default === undefined ? '—' : formatValue(param.default)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PropertiesTab({
  node,
  onSetFrame,
  onSetOpacity,
  onSetColor
}: {
  node: SceneNode | null;
  onSetFrame(frame: { x: number; y: number; width: number; height: number }): void;
  onSetOpacity(opacity: number | null): void;
  onSetColor(key: 'backgroundColor' | 'color', value: string | null): void;
}) {
  const definition = useMemo(() => {
    if (!node) return undefined;
    try {
      return getComponent(node.type);
    } catch {
      return undefined;
    }
  }, [node]);

  if (!node) return <div className="empty-hint">在左侧图层或拆解视图中选择一个节点</div>;

  const styleEntries = Object.entries(node.style ?? {});
  const insets = contentInsets(node.style);

  return (
    <div className="tab-body">
      <div className="node-head">
        <span className={`type-badge type-${node.type}`}>{node.type}</span>
        <span className="node-id mono">{node.id}</span>
        {node.name ? <span className="node-name">{node.name}</span> : null}
      </div>

      <NodeEditor node={node} onSetFrame={onSetFrame} onSetOpacity={onSetOpacity} onSetColor={onSetColor} />

      <h4>只读字段</h4>
      <div className="kv-grid">
        <span>frame</span>
        <span className="mono">{formatFrame(node.frame)}</span>
        <span>rotation</span>
        <span className="mono">{formatValue(node.rotation ?? 0)}</span>
        <span>blendMode</span>
        <span className="mono">{formatValue(node.blendMode ?? 'normal')}</span>
        <span>transformOrigin</span>
        <span className="mono">{formatValue(node.transformOrigin ?? '50% 50%')}</span>
        <span>visible / locked</span>
        <span className="mono">
          {node.visible === false ? 'false' : 'true'} / {node.locked ? 'true' : 'false'}
        </span>
        <span>clip</span>
        <span className="mono">{formatValue(node.clip ?? null)}</span>
        <span>classes</span>
        <span className="mono">{formatValue(node.classes ?? [])}</span>
        <span>内容框内缩</span>
        <span className="mono">
          {insets.top}/{insets.right}/{insets.bottom}/{insets.left}
          {insets.exact ? '' : '（含无法解析为 px 的值，近似）'}
        </span>
      </div>

      {definition ? (
        <>
          <h4>公共字段</h4>
          <ParamTable node={node} params={definition.commonParams} emptyText="无" />
          <h4>结构字段</h4>
          <ParamTable node={node} params={definition.structuralParams} emptyText="该组件没有结构字段" />
          <h4>
            style 声明 <span className="muted">（开放集合，实际 {styleEntries.length} 条）</span>
          </h4>
          {styleEntries.length === 0 ? (
            <div className="empty-hint">该节点没有 style 声明</div>
          ) : (
            <table className="param-table">
              <thead>
                <tr>
                  <th>键</th>
                  <th>值</th>
                </tr>
              </thead>
              <tbody>
                {styleEntries.map(([key, value]) => (
                  <tr key={key}>
                    <td className="mono">{key}</td>
                    <td className="mono">{formatValue(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <>
          <h4>未知节点类型</h4>
          <div className="empty-hint">该类型不在组件目录中，仅显示原始数据</div>
          <pre className="source">{JSON.stringify(node, null, 2)}</pre>
        </>
      )}
    </div>
  );
}

function SourceBlock({ path, text }: { path: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="source-block">
      <button type="button" className="source-toggle" onClick={() => setOpen((value) => !value)}>
        {open ? '▾' : '▸'} {path}
      </button>
      {open ? <pre className="source">{text}</pre> : null}
    </div>
  );
}

function AssetsTab({ contents }: { contents: PackageContents }) {
  const { scene } = contents;
  const sources = listEntries(contents, 'nodes/');

  return (
    <div className="tab-body">
      <h4>字体（{scene.assets?.fonts?.length ?? 0}）</h4>
      {(scene.assets?.fonts ?? []).length === 0 ? <div className="empty-hint">无</div> : null}
      {(scene.assets?.fonts ?? []).map((font) => (
        <div className="asset-card" key={font.id}>
          <div className="asset-title">{font.id}</div>
          <div className="kv-grid">
            <span>family</span>
            <span className="mono">{font.family}</span>
            <span>weight / style</span>
            <span className="mono">
              {font.weight} / {font.style}
            </span>
            <span>path</span>
            <span className="mono">{font.path}</span>
            <span>mime / 大小</span>
            <span className="mono">
              {font.mime} · {formatBytes(contents.files.get(font.path)?.byteLength ?? 0)}
            </span>
            <span>sha256</span>
            <span className="mono">{font.sha256.slice(0, 16)}…</span>
            <span>license / source</span>
            <span className="mono">
              {font.license} / {font.source}
            </span>
          </div>
        </div>
      ))}

      <h4>图片（{scene.assets?.images?.length ?? 0}）</h4>
      {(scene.assets?.images ?? []).length === 0 ? <div className="empty-hint">无</div> : null}
      {(scene.assets?.images ?? []).map((image) => (
        <div className="asset-card" key={image.id}>
          <div className="asset-title">{image.id}</div>
          <div className="kv-grid">
            <span>path</span>
            <span className="mono">{image.path}</span>
            <span>尺寸</span>
            <span className="mono">
              {image.width} × {image.height}
            </span>
            <span>mime / 大小</span>
            <span className="mono">
              {image.mime} · {formatBytes(contents.files.get(image.path)?.byteLength ?? 0)}
            </span>
            <span>sha256</span>
            <span className="mono">{image.sha256.slice(0, 16)}…</span>
          </div>
        </div>
      ))}

      <h4>源码（{sources.length}）</h4>
      <div className="hint">CSS / SVG / Canvas 脚本按纯文本显示，默认折叠。本界面不执行、不插入 DOM。</div>
      {sources.map((path) => (
        <SourceBlock key={path} path={path} text={readText(contents, path)} />
      ))}

      <h4>包内文件（{contents.files.size}）</h4>
      <table className="param-table">
        <thead>
          <tr>
            <th>路径</th>
            <th>大小</th>
          </tr>
        </thead>
        <tbody>
          {[...contents.files.keys()].sort().map((path) => (
            <tr key={path}>
              <td className="mono">{path}</td>
              <td className="mono">{formatBytes(contents.files.get(path)?.byteLength ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MetadataTab({ contents }: { contents: PackageContents }) {
  const { manifest, scene } = contents;
  const meta = scene.meta ?? {};
  return (
    <div className="tab-body">
      {manifest.containsExecutableCode ? (
        <div className="notice">此设计包含 Canvas 脚本，本界面不会执行。</div>
      ) : null}

      <h4>包</h4>
      <div className="kv-grid">
        <span>format</span>
        <span className="mono">{manifest.format}</span>
        <span>packageVersion</span>
        <span className="mono">{manifest.packageVersion}</span>
        <span>sceneSchemaVersion</span>
        <span className="mono">{manifest.sceneSchemaVersion}</span>
        <span>createdAt</span>
        <span className="mono">{manifest.createdAt}</span>
        <span>generator</span>
        <span className="mono">
          {manifest.generator.name} {manifest.generator.version}
        </span>
        <span>compiler / renderer</span>
        <span className="mono">
          {manifest.compilerVersion} / {manifest.rendererVersion}
        </span>
        <span>chromium</span>
        <span className="mono">{manifest.chromiumVersion ?? '—'}</span>
        <span>canvasApiVersion</span>
        <span className="mono">{manifest.canvasApiVersion}</span>
        <span>canvas</span>
        <span className="mono">
          {manifest.canvas.width} × {manifest.canvas.height} @ {manifest.canvas.deviceScaleFactor}x
        </span>
        <span>capabilities</span>
        <span className="mono">{manifest.capabilities.join(', ')}</span>
        <span>containsExecutableCode</span>
        <span className="mono">{String(manifest.containsExecutableCode)}</span>
      </div>

      <h4>场景</h4>
      <div className="kv-grid">
        <span>schemaVersion / revision</span>
        <span className="mono">
          {scene.schemaVersion} / {scene.revision}
        </span>
        <span>画布</span>
        <span className="mono">
          {scene.canvas.width} × {scene.canvas.height} · {scene.canvas.unit ?? 'px'} · {scene.canvas.colorSpace ?? 'srgb'} ·{' '}
          {scene.canvas.background ?? '—'}
        </span>
        <span>render</span>
        <span className="mono">{formatValue(scene.render ?? {})}</span>
      </div>

      <h4>meta</h4>
      <div className="kv-grid">
        {Object.entries(meta).map(([key, value]) => (
          <FragmentRow key={key} label={key} value={formatValue(value)} />
        ))}
        {Object.keys(meta).length === 0 ? <span className="muted">无</span> : null}
      </div>

      <h4>provenance</h4>
      <pre className="source">{JSON.stringify(scene.provenance ?? {}, null, 2)}</pre>
    </div>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span>{label}</span>
      <span className="mono">{value}</span>
    </>
  );
}

function DiagnosticsTab({ contents, warnings }: { contents: PackageContents; warnings: CgErrorShape[] }) {
  const report = contents.renderReport as Record<string, unknown> | undefined;
  const reportWarnings = (report?.warnings as CgErrorShape[] | undefined) ?? [];
  const reportErrors = (report?.errors as CgErrorShape[] | undefined) ?? [];
  const fonts = (report?.fonts as { id?: string; status?: string }[] | undefined) ?? [];
  const images = (report?.images as { id?: string; status?: string }[] | undefined) ?? [];
  const canvases = (report?.canvasNodes as { id?: string; status?: string }[] | undefined) ?? [];

  return (
    <div className="tab-body">
      <h4>校验警告（{warnings.length}）</h4>
      {warnings.length === 0 ? <div className="empty-hint">无</div> : null}
      {warnings.map((warning, index) => (
        <div className="diag-card" key={`${warning.code}-${index}`}>
          <div className="diag-code">{warning.code}</div>
          <div className="diag-message">{warning.message}</div>
          {warning.path ? <div className="mono muted">path: {warning.path}</div> : null}
          {warning.suggestion ? <div className="diag-suggestion">建议：{warning.suggestion}</div> : null}
        </div>
      ))}

      <h4>渲染报告</h4>
      {!report ? <div className="empty-hint">包内没有渲染报告</div> : null}
      {report ? (
        <>
          <div className="kv-grid">
            <span>ok</span>
            <span className="mono">{String(report.ok)}</span>
            <span>renderer</span>
            <span className="mono">{formatValue(report.renderer)}</span>
            <span>canvas</span>
            <span className="mono">{formatValue(report.canvas)}</span>
            <span>timings</span>
            <span className="mono">{formatValue(report.timings)}</span>
          </div>

          <h4>字体状态（{fonts.length}）</h4>
          {fonts.map((font, index) => (
            <div className="mono" key={`font-${index}`}>
              {font.id} · {font.status}
            </div>
          ))}

          <h4>图片状态（{images.length}）</h4>
          {images.map((image, index) => (
            <div className="mono" key={`image-${index}`}>
              {image.id} · {image.status}
            </div>
          ))}

          <h4>Canvas 节点（{canvases.length}）</h4>
          {canvases.map((canvas, index) => (
            <div className="mono" key={`canvas-${index}`}>
              {canvas.id} · {canvas.status}
            </div>
          ))}

          <h4>报告警告 / 错误</h4>
          {reportWarnings.length === 0 && reportErrors.length === 0 ? (
            <div className="empty-hint">无</div>
          ) : null}
          {[...reportErrors, ...reportWarnings].map((item, index) => (
            <div className="diag-card" key={`report-${index}`}>
              <div className="diag-code">{item.code}</div>
              <div className="diag-message">{item.message}</div>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

export function Inspector({
  contents,
  tree,
  selection,
  warnings,
  onSetItemAttribute,
  onSetNodeFrame,
  onSetNodeOpacity,
  onSetNodeColor
}: InspectorProps) {
  const [tab, setTab] = useState<Tab>('properties');
  const selectedNode: SceneNode | null =
    tree && selection && selection.itemId === undefined ? findTreeItem(tree, selection.nodeId)?.node ?? null : null;

  return (
    <aside className="panel right">
      <div className="tabs" role="tablist">
        {(
          [
            ['properties', '属性'],
            ['assets', '资源'],
            ['metadata', '元数据'],
            ['diagnostics', '诊断']
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'tab active' : 'tab'}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'properties' ? (
        tree && selection?.itemId !== undefined ? (
          <SvgItemPanel tree={tree} selection={selection} onSetAttribute={onSetItemAttribute} />
        ) : (
          <PropertiesTab
            node={selectedNode}
            onSetFrame={(frame) => selectedNode && onSetNodeFrame(selectedNode.id, frame)}
            onSetOpacity={(opacity) => selectedNode && onSetNodeOpacity(selectedNode.id, opacity)}
            onSetColor={(key, value) => selectedNode && onSetNodeColor(selectedNode.id, key, value)}
          />
        )
      ) : null}
      {tab === 'assets' ? <AssetsTab contents={contents} /> : null}
      {tab === 'metadata' ? <MetadataTab contents={contents} /> : null}
      {tab === 'diagnostics' ? <DiagnosticsTab contents={contents} warnings={warnings} /> : null}
      <div className="panel-footnote">编辑仅改写 SVG 源码字节 · 导出时重新校验并打包</div>
    </aside>
  );
}
