import { lazy, Suspense, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';

export type ViewMode = 'preview' | 'breakdown';

const PsdTools = lazy(() => import('./PsdTools'));

interface ToolbarProps {
  originalPsd?: File;
  fileName: string | null;
  hasPackage: boolean;
  viewMode: ViewMode;
  onViewModeChange(mode: ViewMode): void;
  zoom: number;
  zoomMode: 'fit' | 'manual';
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomFit(): void;
  onZoomActual(): void;
  onOpenFile(file: File): void;
  onExportPng(): void;
  onExportHtml(): void;
  onRenderPng(): void;
  rendering: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  dirty: boolean;
  picking: boolean;
  onTogglePicking(): void;
  onExportPackage(): void;
  exporting: boolean;
}

export function Toolbar(props: ToolbarProps) {
  const [tools, setTools] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) props.onOpenFile(file);
    event.target.value = '';
  };

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <span className="brand">canvas-gui</span>
        <span className="brand-sub">设计文件编辑器</span>
      </div>

      <div className="toolbar-group">
        <button type="button" className="btn primary" onClick={() => inputRef.current?.click()}>
          打开设计文件
        </button>
        <button type="button" className="btn" onClick={() => setTools(true)}>PSD 工具</button>
        {tools && <Suspense fallback={<span role="status">加载中…</span>}>
          <PsdTools original={props.originalPsd} dirty={props.dirty} close={() => setTools(false)} />
        </Suspense>}
        <input
          ref={inputRef}
          type="file"
          accept=".cgpkg,.psd,.psb,.sketch,.json"
          hidden
          onChange={handleChange}
        />
        {props.fileName ? (
          <span className="file-name" title={props.fileName}>
            {props.fileName}
          </span>
        ) : null}
        {props.dirty ? <span className="chip warn">已修改</span> : null}
      </div>

      <div className="toolbar-group segmented" role="group" aria-label="视图">
        <button
          type="button"
          className={props.viewMode === 'preview' ? 'seg active' : 'seg'}
          onClick={() => props.onViewModeChange('preview')}
          disabled={!props.hasPackage}
        >
          预览图
        </button>
        <button
          type="button"
          className={props.viewMode === 'breakdown' ? 'seg active' : 'seg'}
          onClick={() => props.onViewModeChange('breakdown')}
          disabled={!props.hasPackage}
        >
          结构拆解
        </button>
      </div>

      <div className="toolbar-group">
        <button type="button" className="btn" onClick={props.onUndo} disabled={!props.canUndo} title="撤销 (Ctrl+Z)">
          撤销
        </button>
        <button
          type="button"
          className="btn"
          onClick={props.onRedo}
          disabled={!props.canRedo}
          title="重做 (Ctrl+Shift+Z)"
        >
          重做
        </button>
        <button
          type="button"
          className={props.picking ? 'btn active' : 'btn'}
          onClick={props.onTogglePicking}
          disabled={!props.hasPackage || props.viewMode !== 'breakdown'}
          title="点选背景元素，把它标记为可移动项"
        >
          点选补 id
        </button>
      </div>

      <div className="toolbar-group">
        <button type="button" className="btn" onClick={props.onZoomOut} disabled={!props.hasPackage} title="缩小">
          −
        </button>
        <span className="zoom-readout">{Math.round(props.zoom * 100)}%</span>
        <button type="button" className="btn" onClick={props.onZoomIn} disabled={!props.hasPackage} title="放大">
          +
        </button>
        <button
          type="button"
          className={props.zoomMode === 'fit' ? 'btn active' : 'btn'}
          onClick={props.onZoomFit}
          disabled={!props.hasPackage}
        >
          适应窗口
        </button>
        <button
          type="button"
          className={props.zoomMode === 'manual' && props.zoom === 1 ? 'btn active' : 'btn'}
          onClick={props.onZoomActual}
          disabled={!props.hasPackage}
        >
          100%
        </button>
      </div>

      <div className="toolbar-group right">
        <button
          type="button"
          className="btn primary"
          onClick={props.onExportPackage}
          disabled={!props.hasPackage || props.exporting}
          title="重新渲染预览并导出包含编辑的 .cgpkg"
        >
          {props.exporting ? '导出中…' : '导出 .cgpkg'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={props.onRenderPng}
          disabled={!props.hasPackage || props.rendering}
          title="在浏览器内重新渲染并导出 PNG（不执行包内 Canvas 脚本）"
        >
          {props.rendering ? '渲染中…' : '导出 PNG'}
        </button>
        <button type="button" className="btn" onClick={props.onExportPng} disabled={!props.hasPackage}>
          下载 preview.png
        </button>
        <button type="button" className="btn" onClick={props.onExportHtml} disabled={!props.hasPackage}>
          下载 compiled/index.html
        </button>
      </div>
    </header>
  );
}
