import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { blobUrl, downloadBytes, revokeUrls } from './lib/blob';
import { buildTree, countNodes, findTreeItem, flattenTree } from './lib/model';
import { attachSvgScans, frameDeltaToSvg } from './lib/svg-items';
import { loadPackageFile, type LoadResult } from './lib/package';
import { loadDesignFile, isDesignFileName, type DesignLoadResult } from './lib/design-import';
import { renderSceneToPng } from './lib/render';
import { applySession, exportEditedPackage } from './lib/export-package';
import {
  canRedo,
  canUndo,
  commit,
  createSession,
  isDirty,
  readSource,
  redo,
  undo,
  withSource,
  type EditSession
} from './lib/edit-session';
import { markItem, setItemAttribute, suggestItemId, translateItem } from './lib/svg-edit-ops';
import { setNodeColor, setNodeFrame, setNodeOpacity } from './lib/node-edit-ops';
import { pickSvgElement, scanSvgElements, type SvgElementInfo } from '@canvas-gui/core/schema';
import { DropZone, EmptyState } from './components/DropZone';
import { DegradationPanel } from './components/DegradationPanel';
import { ErrorView } from './components/ErrorView';
import { Inspector } from './components/Inspector';
import { LayerTree, type Selection } from './components/LayerTree';
import { Stage, type DragState, type HoverTarget } from './components/Stage';
import { StatusBar } from './components/StatusBar';
import { Toolbar, type ViewMode } from './components/Toolbar';

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 8;
const ZOOM_STEP = 1.25;
const FIT_PADDING = 48;

export function App() {
  const [load, setLoad] = useState<LoadResult | DesignLoadResult | null>(null);
  const [session, setSession] = useState<EditSession>(() => createSession());
  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [zoom, setZoom] = useState(1);
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [dragging, setDragging] = useState(false);
  const [centerSize, setCenterSize] = useState({ width: 0, height: 0 });
  const [rendering, setRendering] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<HoverTarget | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [mount, setMount] = useState<{ ready: boolean; error: string | null; skippedCanvasNodeIds: string[] }>({
    ready: false,
    error: null,
    skippedCanvasNodeIds: []
  });

  const centerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const baseContents = load?.ok ? load.contents : undefined;
  /** 导入的设计格式结果（含降级报告）；`.cgpkg` 入口没有这些字段。 */
  const designLoad = load && 'format' in load ? (load as DesignLoadResult) : null;
  const contents = useMemo(
    () => (baseContents ? applySession(baseContents, session) : undefined),
    [baseContents, session]
  );

  const tree = useMemo(() => {
    if (!contents) return null;
    const built = buildTree(contents.scene.root);
    attachSvgScans(built, contents);
    return built;
  }, [contents]);

  const nodeCount = useMemo(() => (contents ? countNodes(contents.scene) : 0), [contents]);

  // Blob URLs for every previewable byte buffer. Each batch is revoked on its own, so a
  // newer batch is never torn down by the cleanup of the previous one.
  const urls = useMemo(() => {
    const created: string[] = [];
    const make = (bytes: Uint8Array, mime: string): string => {
      const url = blobUrl(bytes, mime);
      created.push(url);
      return url;
    };

    const preview = contents?.files.get('preview.png');
    const images = new Map<string, string>();
    const svgs = new Map<string, string>();
    if (contents) {
      for (const image of contents.scene.assets?.images ?? []) {
        const data = contents.files.get(image.path);
        if (data) images.set(image.id, make(data, image.mime));
      }
      for (const item of flattenTree(buildTree(contents.scene.root))) {
        if (item.node.type !== 'svg') continue;
        const data = contents.files.get(item.node.source.path);
        if (data) svgs.set(item.node.id, make(data, 'image/svg+xml'));
      }
    }
    return { preview: preview ? make(preview, 'image/png') : null, images, svgs, created };
  }, [contents]);

  useEffect(() => () => revokeUrls(urls.created), [urls]);

  useEffect(() => {
    const element = centerRef.current;
    if (!element) return;
    const update = () => setCenterSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [load]);

  const fitZoom = useMemo(() => {
    if (!contents || centerSize.width === 0 || centerSize.height === 0) return 1;
    const available = Math.min(
      (centerSize.width - FIT_PADDING) / contents.scene.canvas.width,
      (centerSize.height - FIT_PADDING) / contents.scene.canvas.height
    );
    return Math.max(ZOOM_MIN, Math.min(1, available));
  }, [contents, centerSize]);

  useEffect(() => {
    if (zoomMode === 'fit') setZoom(fitZoom);
  }, [zoomMode, fitZoom]);

  const openFile = useCallback(async (file: File) => {
    // 设计格式（PSD/PSB、Sketch、Figma bridge JSON）走 UDD 导入；其余走 .cgpkg。
    const isDesign = isDesignFileName(file.name);
    const result: LoadResult | DesignLoadResult = isDesign
      ? await loadDesignFile(file)
      : await loadPackageFile(file);
    setLoad(result);
    setSession(createSession());
    setSelection(null);
    setZoomMode('fit');
    // 导入的设计文件没有包内 preview.png（那是导出时渲染的旧图），
    // 因此默认走「结构拆解」的实时渲染，避免用户看到 1×1 占位图。
    setViewMode(isDesign ? 'breakdown' : 'preview');
    setPicking(false);
    setHover(null);
    setDrag(null);
    setNote(null);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files?.[0];
      if (file) void openFile(file);
    },
    [openFile]
  );

  const manualZoom = useCallback((next: number) => {
    setZoomMode('manual');
    setZoom(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next)));
  }, []);

  // --- editing -----------------------------------------------------------------

  const svgNodeOf = useCallback(
    (nodeId: string) => {
      if (!tree || !contents) return null;
      const item = findTreeItem(tree, nodeId);
      if (!item || item.node.type !== 'svg') return null;
      return { item, path: item.node.source.path };
    },
    [tree, contents]
  );

  const applyEdit = useCallback(
    (path: string, source: string, label: string) => {
      setSession((previous) => commit(previous, withSource(previous, path, source, label)));
    },
    []
  );

  const handleSetItemAttribute = useCallback(
    (nodeId: string, itemId: string, name: 'opacity' | 'fill' | 'stroke', value: string) => {
      const target = svgNodeOf(nodeId);
      if (!target || !contents) return;
      const item = target.item.svgScan?.items.find((candidate) => candidate.id === itemId);
      if (!item) return;
      const source = readSource(contents, session, target.path);
      const outcome = setItemAttribute(source, target.path, item.path, name, value);
      if (!outcome.ok) {
        setNote({ text: outcome.errors[0]?.message ?? '编辑被拒绝', error: true });
        return;
      }
      setNote(null);
      applyEdit(target.path, outcome.source, `${itemId} ${name}`);
    },
    [svgNodeOf, contents, session, applyEdit]
  );

  const handleMountState = useCallback(
    (state: { ready: boolean; error: string | null; skippedCanvasNodeIds: string[] }) => {
      setMount(state);
    },
    []
  );

  const handleDragStart = useCallback((state: DragState) => {
    setDrag(state);
    setSelection(state.itemId ? { nodeId: state.nodeId, itemId: state.itemId } : { nodeId: state.nodeId });
  }, []);

  const handleDragMove = useCallback((dx: number, dy: number) => {
    setDrag((previous) => (previous ? { ...previous, dx, dy } : previous));
  }, []);

  const handleDragEnd = useCallback(
    (shouldCommit: boolean) => {
      const current = drag;
      setDrag(null);
      if (!current || !shouldCommit) return;
      if (!tree || !contents || !baseContents) return;

      if (current.kind === 'node') {
        const item = findTreeItem(tree, current.nodeId);
        if (!item) return;
        const frame = item.node.frame;
        const outcome = setNodeFrame(baseContents, session, item.node.id, {
          x: Math.round((frame.x + current.dx) * 1000) / 1000,
          y: Math.round((frame.y + current.dy) * 1000) / 1000,
          width: frame.width,
          height: frame.height
        });
        if (!outcome.ok || !outcome.snapshot) {
          setNote({ text: outcome.errors[0]?.message ?? '移动被拒绝', error: true });
          return;
        }
        setNote(null);
        setSession((previous) => commit(previous, outcome.snapshot!));
        return;
      }

      const target = svgNodeOf(current.nodeId);
      if (!target || !target.item.svgScan || target.item.node.type !== 'svg') return;
      const item = target.item.svgScan.items.find((candidate) => candidate.id === current.itemId);
      if (!item) return;
      const delta = frameDeltaToSvg(
        current.dx,
        current.dy,
        target.item.svgScan.viewBox,
        target.item.node.frame,
        target.item.node.fit
      );
      const source = readSource(contents, session, target.path);
      const outcome = translateItem(source, target.path, item.path, delta.dx, delta.dy);
      if (!outcome.ok) {
        setNote({ text: outcome.errors[0]?.message ?? '移动被拒绝', error: true });
        return;
      }
      setNote(null);
      applyEdit(target.path, outcome.source, `移动 ${current.itemId}`);
    },
    [drag, tree, svgNodeOf, contents, baseContents, session, applyEdit]
  );

  const handleSetNodeFrame = useCallback(
    (nodeId: string, frame: { x: number; y: number; width: number; height: number }) => {
      if (!baseContents) return;
      const outcome = setNodeFrame(baseContents, session, nodeId, frame);
      if (!outcome.ok || !outcome.snapshot) {
        setNote({ text: outcome.errors[0]?.message ?? '几何修改被拒绝', error: true });
        return;
      }
      setNote(null);
      setSession((previous) => commit(previous, outcome.snapshot!));
    },
    [baseContents, session]
  );

  const handleSetNodeOpacity = useCallback(
    (nodeId: string, opacity: number | null) => {
      if (!baseContents) return;
      const outcome = setNodeOpacity(baseContents, session, nodeId, opacity);
      if (!outcome.ok || !outcome.snapshot) {
        setNote({ text: outcome.errors[0]?.message ?? '透明度修改被拒绝', error: true });
        return;
      }
      setNote(null);
      setSession((previous) => commit(previous, outcome.snapshot!));
    },
    [baseContents, session]
  );

  const handleSetNodeColor = useCallback(
    (nodeId: string, key: 'backgroundColor' | 'color', value: string | null) => {
      if (!baseContents) return;
      const outcome = setNodeColor(baseContents, session, nodeId, key, value);
      if (!outcome.ok || !outcome.snapshot) {
        setNote({ text: outcome.errors[0]?.message ?? '颜色修改被拒绝', error: true });
        return;
      }
      setNote(null);
      setSession((previous) => commit(previous, outcome.snapshot!));
    },
    [baseContents, session]
  );

  const handleHoverPoint = useCallback(
    (nodeId: string, x: number, y: number) => {
      const target = svgNodeOf(nodeId);
      if (!target || !contents) return;
      const source = readSource(contents, session, target.path);
      const scan = scanSvgElements(source, target.path);
      const element = pickSvgElement(scan, x, y);
      setHover(element ? { nodeId, element } : null);
    },
    [svgNodeOf, contents, session]
  );

  const handlePickPoint = useCallback(
    (nodeId: string, x: number, y: number) => {
      const target = svgNodeOf(nodeId);
      if (!target || !contents) return;
      const source = readSource(contents, session, target.path);
      const scan = scanSvgElements(source, target.path);
      const element: SvgElementInfo | undefined = pickSvgElement(scan, x, y);
      if (!element) {
        setNote({ text: '该位置没有可标记的背景元素', error: true });
        return;
      }
      const id = suggestItemId(source, target.path);
      const outcome = markItem(source, target.path, element.path, id);
      if (!outcome.ok) {
        setNote({ text: outcome.errors[0]?.message ?? '标记失败', error: true });
        return;
      }
      setNote({ text: `已把 <${element.tag}> 标记为可移动项 ${id}`, error: false });
      applyEdit(target.path, outcome.source, `标记 ${id}`);
      setSelection({ nodeId, itemId: id });
    },
    [svgNodeOf, contents, session, applyEdit]
  );

  const handleUndo = useCallback(() => setSession((previous) => undo(previous)), []);
  const handleRedo = useCallback(() => setSession((previous) => redo(previous)), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  // --- export ------------------------------------------------------------------

  const baseName = (load?.fileName ?? 'design').replace(/\.cgpkg$/i, '');

  const exportPng = useCallback(() => {
    if (!contents) return;
    const data = contents.files.get('preview.png');
    if (!data) return;
    downloadBytes(data, `${baseName}-preview.png`, 'image/png');
  }, [contents, baseName]);

  const exportHtml = useCallback(() => {
    if (!contents) return;
    const data = contents.files.get('compiled/index.html');
    if (!data) return;
    downloadBytes(data, `${baseName}-compiled.html`, 'text/html');
  }, [contents, baseName]);

  const renderPng = useCallback(async () => {
    if (!contents) return;
    setRendering(true);
    setNote(null);
    try {
      const result = await renderSceneToPng(contents);
      downloadBytes(result.png, `${baseName}-rendered.png`, 'image/png');
      setNote({
        text:
          result.skippedCanvasNodeIds.length > 0
            ? `已导出 ${result.width}×${result.height} PNG。包内 Canvas 脚本不执行，以下节点为空白：${result.skippedCanvasNodeIds.join('、')}`
            : `已导出 ${result.width}×${result.height} PNG`,
        error: false
      });
    } catch (error) {
      setNote({ text: `浏览器渲染失败：${(error as Error).message}`, error: true });
    } finally {
      setRendering(false);
    }
  }, [contents, baseName]);

  const exportPackage = useCallback(async () => {
    if (!baseContents) return;
    setExporting(true);
    setNote(null);
    try {
      const outcome = await exportEditedPackage(baseContents, session);
      if (!outcome.ok || !outcome.bytes) {
        setNote({ text: outcome.errors[0]?.message ?? '导出失败', error: true });
        return;
      }
      downloadBytes(outcome.bytes, `${baseName}-edited.cgpkg`, 'application/zip');
      setNote({
        text:
          outcome.skippedCanvasNodeIds.length > 0
            ? `已导出 .cgpkg。Canvas 脚本未执行，以下节点在预览中为空白：${outcome.skippedCanvasNodeIds.join('、')}`
            : '已导出 .cgpkg',
        error: false
      });
    } catch (error) {
      setNote({ text: `导出失败：${(error as Error).message}`, error: true });
    } finally {
      setExporting(false);
    }
  }, [baseContents, session, baseName]);

  const errors = load && !load.ok ? load.errors : [];
  const warnings = load?.warnings ?? [];
  const dirty = isDirty(session);

  return (
    <div
      className="app"
      onDragOver={(event) => {
        event.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <Toolbar
        fileName={load?.fileName ?? null}
        hasPackage={Boolean(contents)}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        zoom={zoom}
        zoomMode={zoomMode}
        onZoomIn={() => manualZoom(zoom * ZOOM_STEP)}
        onZoomOut={() => manualZoom(zoom / ZOOM_STEP)}
        onZoomFit={() => setZoomMode('fit')}
        onZoomActual={() => manualZoom(1)}
        onOpenFile={(file) => void openFile(file)}
        onExportPng={exportPng}
        onExportHtml={exportHtml}
        onRenderPng={() => void renderPng()}
        rendering={rendering}
        canUndo={canUndo(session)}
        canRedo={canRedo(session)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        dirty={dirty}
        picking={picking}
        onTogglePicking={() => {
          setPicking((value) => !value);
          setHover(null);
        }}
        onExportPackage={() => void exportPackage()}
        exporting={exporting}
      />

      {note ? <div className={note.error ? 'banner error' : 'banner'}>{note.text}</div> : null}
      {viewMode === 'breakdown' && mount.error ? (
        <div className="banner error">拆解视图无法渲染真实画面，已退回结构示意：{mount.error}</div>
      ) : null}
      {viewMode === 'preview' && dirty ? (
        <div className="banner">
          包内 preview.png 是导出时的旧图，不代表当前编辑。切到「结构拆解」可看实时画面，或用「导出 PNG」重新出图。
        </div>
      ) : null}
      {picking ? (
        <div className="banner pick">
          点选模式：点击拆解视图中的背景元素，把它标记为可移动项。再次点击「点选补 id」退出。
        </div>
      ) : null}
      {designLoad ? (
        <DegradationPanel
          degraded={designLoad.degraded ?? []}
          unsupported={designLoad.unsupported ?? []}
          formatLabel={designLoad.format ? designLoad.format.toUpperCase() : null}
        />
      ) : null}

      <div className="workspace">
        {tree ? (
          <LayerTree
            tree={tree}
            selection={selection}
            onSelectNode={(id) => setSelection({ nodeId: id })}
            onSelectItem={(nodeId, itemId) => setSelection({ nodeId, itemId })}
          />
        ) : null}

        <div className="center" ref={centerRef}>
          {contents && tree ? (
            <Stage
              mode={viewMode}
              canvas={{
                width: contents.scene.canvas.width,
                height: contents.scene.canvas.height
              }}
              previewUrl={urls.preview}
              tree={tree}
              contents={contents}
              selection={selection}
              onSelectNode={(id) => setSelection({ nodeId: id })}
              onSelectItem={(nodeId, itemId) => setSelection({ nodeId, itemId })}
              onClearSelection={() => setSelection(null)}
              imageUrls={urls.images}
              svgUrls={urls.svgs}
              zoom={zoom}
              onCtrlWheel={(deltaY) => manualZoom(zoom * (deltaY > 0 ? 0.9 : 1.1))}
              picking={picking}
              hover={hover}
              onHoverPoint={handleHoverPoint}
              onHoverEnd={() => setHover(null)}
              onPickPoint={handlePickPoint}
              drag={drag}
              onDragStart={handleDragStart}
              onDragMove={handleDragMove}
              onDragEnd={handleDragEnd}
              executeCanvasScripts
              onMountState={handleMountState}
            />
          ) : load ? (
            <ErrorView fileName={load.fileName} errors={errors} onReset={() => setLoad(null)} />
          ) : (
            <EmptyState onPick={() => fileInputRef.current?.click()} />
          )}
        </div>

        {contents ? (
          <Inspector
            contents={contents}
            tree={tree}
            selection={selection}
            warnings={warnings}
            onSetItemAttribute={handleSetItemAttribute}
            onSetNodeFrame={handleSetNodeFrame}
            onSetNodeOpacity={handleSetNodeOpacity}
            onSetNodeColor={handleSetNodeColor}
          />
        ) : null}
      </div>

      <StatusBar
        fileName={load?.fileName ?? null}
        bytes={load?.bytes ?? 0}
        manifest={contents?.manifest ?? null}
        nodeCount={nodeCount}
        zoom={zoom}
        warnings={warnings}
        errors={errors}
        viewMode={viewMode}
        dirty={dirty}
        historyLabel={session.present.label}
        canUndo={canUndo(session)}
        canRedo={canRedo(session)}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept=".cgpkg,.psd,.psb,.sketch,.json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void openFile(file);
          event.target.value = '';
        }}
      />

      <DropZone visible={dragging} />
    </div>
  );
}
