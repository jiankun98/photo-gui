import { useState } from 'react';
import type { UddDegradationRecord, UddUnsupportedFeature } from '@canvas-gui/document';

interface DegradationPanelProps {
  degraded: UddDegradationRecord[];
  unsupported: UddUnsupportedFeature[];
  formatLabel: string | null;
}

/**
 * 展示导入过程中的结构化降级与不支持特性。
 *
 * 设计格式无法无损映射到统一文档模型时，这些特性会被记录而不是静默丢弃；
 * 这里把它们摊开给用户，避免"看起来对但其实少了东西"。
 */
export function DegradationPanel({ degraded, unsupported, formatLabel }: DegradationPanelProps) {
  const [open, setOpen] = useState(false);
  const total = degraded.length + unsupported.length;
  if (total === 0) return null;

  return (
    <section className="degradation" aria-label="导入降级报告">
      <button type="button" className="degradation-toggle" onClick={() => setOpen((value) => !value)}>
        <span className="chip warn">降级 {total}</span>
        <span>
          {formatLabel ? `${formatLabel} 导入` : '导入'}时有 {total} 项特性未完全保留
        </span>
        <span className="degradation-caret">{open ? '收起' : '展开'}</span>
      </button>

      {open ? (
        <div className="degradation-body">
          {unsupported.length > 0 ? (
            <div className="degradation-group">
              <h4>不支持的特性（{unsupported.length}）</h4>
              <ul>
                {unsupported.map((item, index) => (
                  <li key={`${item.feature}-${item.nodeId ?? index}`}>
                    <code>{item.feature}</code>
                    <span>{item.message}</span>
                    {item.path ? <span className="degradation-path">{item.path}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {degraded.length > 0 ? (
            <div className="degradation-group">
              <h4>降级处理（{degraded.length}）</h4>
              <ul>
                {degraded.map((item, index) => (
                  <li key={`${item.feature}-${item.nodeId ?? index}`}>
                    <code>{item.feature}</code>
                    <span className="degradation-strategy">{item.strategy}</span>
                    <span>{item.message}</span>
                    {item.path ? <span className="degradation-path">{item.path}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
