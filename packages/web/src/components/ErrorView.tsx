import type { CgErrorShape } from '@canvas-gui/core/schema';

interface ErrorViewProps {
  fileName: string;
  errors: CgErrorShape[];
  onReset(): void;
}

/**
 * Validation failures stop here: no preview is shown, so a broken package can never
 * be mistaken for a usable design.
 */
export function ErrorView({ fileName, errors, onReset }: ErrorViewProps) {
  return (
    <main className="error-view">
      <div className="error-card">
        <h2>无法打开 {fileName}</h2>
        <p className="error-lead">
          校验未通过，已停止解析。界面不会显示任何部分内容。
        </p>

        {errors.map((error, index) => (
          <section className="error-item" key={`${error.code}-${index}`}>
            <div className="error-code">{error.code}</div>
            <dl className="kv-grid">
              <span>阶段</span>
              <span className="mono">{error.stage}</span>
              <span>说明</span>
              <span>{error.message}</span>
              {error.path ? (
                <>
                  <span>路径</span>
                  <span className="mono">{error.path}</span>
                </>
              ) : null}
              {error.nodeId ? (
                <>
                  <span>节点</span>
                  <span className="mono">{error.nodeId}</span>
                </>
              ) : null}
              {error.assetId ? (
                <>
                  <span>资源</span>
                  <span className="mono">{error.assetId}</span>
                </>
              ) : null}
              {error.suggestion ? (
                <>
                  <span>建议</span>
                  <span>{error.suggestion}</span>
                </>
              ) : null}
            </dl>
          </section>
        ))}

        <button type="button" className="btn primary" onClick={onReset}>
          重新选择文件
        </button>
      </div>
    </main>
  );
}
