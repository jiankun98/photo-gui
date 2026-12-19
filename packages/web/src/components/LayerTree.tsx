import { useMemo, useState } from 'react';
import type { TreeItem } from '../lib/model';
import { buildTreeRows } from '../lib/tree-rows';

export interface Selection {
  nodeId: string;
  itemId?: string;
}

interface LayerTreeProps {
  tree: TreeItem;
  selection: Selection | null;
  onSelectNode(id: string): void;
  onSelectItem(nodeId: string, itemId: string): void;
}

export function LayerTree({ tree, selection, onSelectNode, onSelectItem }: LayerTreeProps) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const total = useMemo(() => {
    let count = 0;
    const walk = (item: TreeItem): void => {
      count += 1;
      item.children.forEach(walk);
    };
    walk(tree);
    return count;
  }, [tree]);

  const rows = useMemo(() => buildTreeRows(tree, query, collapsed), [tree, query, collapsed]);

  const toggle = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside className="panel left">
      <div className="panel-header">
        <span className="panel-title">图层</span>
        <span className="panel-count">{total}</span>
      </div>
      <div className="panel-search">
        <input
          type="search"
          placeholder="搜索 id / 名称 / 类型"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="tree" role="tree">
        {rows.map((row, index) => {
          const { item, depth, hasChildren, collapsed: isCollapsed, svgItem, svgBackground } = row;
          const { node } = item;

          if (svgItem) {
            const selected = selection?.nodeId === node.id && selection.itemId === svgItem.id;
            return (
              <div
                key={`${node.id}::${svgItem.id}`}
                role="treeitem"
                aria-selected={selected}
                className={selected ? 'tree-row selected' : 'tree-row'}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                onClick={() => onSelectItem(node.id, svgItem.id)}
              >
                <span className="twisty leaf">·</span>
                <span className="type-badge type-svg-item">item</span>
                <span className="tree-name" title={`${svgItem.tag} · ${svgItem.path}`}>
                  {svgItem.id}
                </span>
                <span className="tree-meta">
                  {svgItem.kind ? <span className="chip">{svgItem.kind}</span> : null}
                </span>
              </div>
            );
          }

          if (svgBackground) {
            return (
              <div
                key={`${node.id}::background`}
                role="treeitem"
                aria-selected={false}
                aria-disabled
                className="tree-row disabled"
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                title="背景元素不参与编辑。打开「点选补 id」后可在拆解视图中点选它"
              >
                <span className="twisty leaf">·</span>
                <span className="type-badge type-background">背景</span>
                <span className="tree-name muted">{svgBackground.backgroundElementCount} 个元素</span>
              </div>
            );
          }

          const selected = selection?.nodeId === node.id && selection.itemId === undefined;
          return (
            <div
              key={`${node.id}-${index}`}
              role="treeitem"
              aria-selected={selected}
              aria-expanded={hasChildren ? !isCollapsed : undefined}
              className={selected ? 'tree-row selected' : 'tree-row'}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              onClick={() => onSelectNode(node.id)}
            >
              <span
                className={hasChildren ? 'twisty' : 'twisty leaf'}
                onClick={(event) => {
                  event.stopPropagation();
                  if (hasChildren) toggle(node.id);
                }}
              >
                {hasChildren ? (isCollapsed ? '▸' : '▾') : '·'}
              </span>
              <span className={`type-badge type-${node.type}`}>{node.type}</span>
              <span className="tree-name" title={node.id}>
                {node.name ?? node.id}
              </span>
              <span className="tree-meta">
                {node.visible === false ? <span className="chip warn">隐藏</span> : null}
                {node.locked ? <span className="chip">锁定</span> : null}
                {(node.opacity ?? 1) < 1 ? (
                  <span className="chip">{Math.round((node.opacity ?? 1) * 100)}%</span>
                ) : null}
              </span>
            </div>
          );
        })}
        {rows.length === 0 ? <div className="empty-hint">无匹配节点</div> : null}
      </div>
      <div className="panel-footnote">可移动项可拖拽与改色 · 背景元素需先点选补 id</div>
    </aside>
  );
}
