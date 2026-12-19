import type { PackageManifest } from '@canvas-gui/core/package/browser';
import type { CgErrorShape } from '@canvas-gui/core/schema';
import { formatBytes } from '../lib/format';

interface StatusBarProps {
  fileName: string | null;
  bytes: number;
  manifest: PackageManifest | null;
  nodeCount: number;
  zoom: number;
  warnings: CgErrorShape[];
  errors: CgErrorShape[];
  viewMode: 'preview' | 'breakdown';
  dirty: boolean;
  historyLabel: string;
  canUndo: boolean;
  canRedo: boolean;
}

export function StatusBar(props: StatusBarProps) {
  const { manifest } = props;
  return (
    <footer className="statusbar">
      <span className="status-item">
        {props.fileName ? `${props.fileName} · ${formatBytes(props.bytes)}` : '未打开文件'}
      </span>
      {manifest ? (
        <>
          <span className="status-item">包 v{manifest.packageVersion}</span>
          <span className="status-item">场景 v{manifest.sceneSchemaVersion}</span>
          <span className="status-item">编译器 {manifest.compilerVersion}</span>
          <span className="status-item">渲染器 {manifest.rendererVersion}</span>
          <span className="status-item">Chromium {manifest.chromiumVersion ?? '—'}</span>
        </>
      ) : null}
      {manifest ? <span className="status-item">节点 {props.nodeCount}</span> : null}
      <span className="status-item">视图 {props.viewMode === 'preview' ? '预览图' : '结构拆解'}</span>
      <span className="status-item">缩放 {Math.round(props.zoom * 100)}%</span>
      {props.dirty ? <span className="status-item warn">已修改 · {props.historyLabel}</span> : null}
      <span className="status-spacer" />
      <span className="status-item">
        历史 {props.canUndo ? '可撤销' : '—'} / {props.canRedo ? '可重做' : '—'}
      </span>
      <span className={props.errors.length > 0 ? 'status-item error' : 'status-item'}>
        错误 {props.errors.length}
      </span>
      <span className={props.warnings.length > 0 ? 'status-item warn' : 'status-item'}>
        警告 {props.warnings.length}
      </span>
    </footer>
  );
}
