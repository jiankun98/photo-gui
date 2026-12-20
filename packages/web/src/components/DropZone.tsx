interface DropZoneProps {
  visible: boolean;
}

export function DropZone({ visible }: DropZoneProps) {
  if (!visible) return null;
  return (
    <div className="dropzone">
      <div className="dropzone-box">
        松开以打开设计文件（.cgpkg / .psd / .psb / .sketch / .figma.json）
      </div>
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
        <h2>打开一个设计文件</h2>
        <p>把文件拖到这里，或点击下方按钮选择文件。</p>
        <button type="button" className="btn primary" onClick={onPick}>
          选择设计文件
        </button>
        <ul className="empty-rules">
          <li>
            支持 <code>.cgpkg</code>、<code>.psd</code>、<code>.psb</code>、<code>.sketch</code>、
            <code>.figma.json</code>（Figma 插件导出的桥接 JSON）。
          </li>
          <li>HTML、PNG、裸 scene.json 与原生 .fig 都不是导入入口。</li>
          <li>文件全程在浏览器本地处理：不上传、不执行输入中的脚本、不写回原文件。</li>
          <li>设计格式经统一文档模型导入，不支持的特性进入降级报告，不会静默丢失。</li>
        </ul>
      </div>
    </main>
  );
}
