interface DropZoneProps {
  visible: boolean;
}

export function DropZone({ visible }: DropZoneProps) {
  if (!visible) return null;
  return (
    <div className="dropzone">
      <div className="dropzone-box">松开以打开 .cgpkg 设计文件</div>
    </div>
  );
}

interface EmptyStateProps {
  onPick(): void;
}

export function EmptyState({ onPick }: EmptyStateProps) {
  return (
    <main className="empty-state">
      <div className="empty-card">
        <h2>打开一个 .cgpkg 设计文件</h2>
        <p>把文件拖到这里，或点击下方按钮选择文件。</p>
        <button type="button" className="btn primary" onClick={onPick}>
          选择 .cgpkg 文件
        </button>
        <ul className="empty-rules">
          <li>只接受 .cgpkg；HTML、PNG、裸 scene.json 都不是导入入口。</li>
          <li>本界面只读：不执行包内脚本、不加载 compiled/index.html、不写回设计文件。</li>
          <li>预览来自包内 preview.png，与导出时的渲染结果一致。</li>
        </ul>
      </div>
    </main>
  );
}
