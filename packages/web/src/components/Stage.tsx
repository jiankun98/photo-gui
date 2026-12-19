import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { PackageContents } from '@canvas-gui/core/package/browser';
import type { SceneNode, SvgElementInfo } from '@canvas-gui/core/schema';
import type { TreeItem } from '../lib/model';
import { flattenTree, nodeFillColor, nodeFontSize, nodeTextColor } from '../lib/model';
import { compileSceneForBrowser } from '../lib/render';
import { mountCompiledDocument } from '../lib/mount';
import type { ViewMode } from './Toolbar';
import type { Selection } from './LayerTree';
import { framePointToSvg, itemBoxInNodeFrame, mapBoxToFrame } from '../lib/svg-items';

export interface DragState {
  kind: 'item' | 'node';
  nodeId: string;
  itemId?: string;
  /** Accumulated pointer delta in canvas pixels (already divided by zoom). */
  dx: number;
  dy: number;
}

export interface HoverTarget {
  nodeId: string;
  element: SvgElementInfo;
}

interface StageProps {
  mode: ViewMode;
  canvas: { width: number; height: number };
  previewUrl: string | null;
  tree: TreeItem;
  contents: PackageContents;
  selection: Selection | null;
  onSelectNode(id: string): void;
  onSelectItem(nodeId: string, itemId: string): void;
  onClearSelection(): void;
  imageUrls: Map<string, string>;
  /** Live SVG preview URLs by node id, reflecting pending edits. */
  svgUrls: Map<string, string>;
  zoom: number;
  onCtrlWheel(deltaY: number): void;
  /** Background-element picking is on: a click promotes an element to a movable item. */
  picking: boolean;
  hover: HoverTarget | null;
  /** Pointer moved over an svg node while picking; coordinates are SVG user space. */
  onHoverPoint(nodeId: string, x: number, y: number): void;
  onHoverEnd(): void;
  /** Click in SVG user space while picking. */
  onPickPoint(nodeId: string, x: number, y: number): void;
  drag: DragState | null;
  onDragStart(drag: DragState): void;
  onDragMove(dx: number, dy: number): void;
  onDragEnd(commit: boolean): void;
  /**
   * Execute package Canvas 2D scripts in the breakdown view.
   * The editor turns this on: the source is verified static by `checkCanvasSource`
   * (no DOM, no network, no timers, seeded RNG), and without it the picture is a lie.
   */
  executeCanvasScripts: boolean;
  onMountState(state: { ready: boolean; error: string | null; skippedCanvasNodeIds: string[] }): void;
}

const NEUTRAL_FILL = 'rgba(29, 26, 22, 0.06)';
/** Pointer travel below this many pixels is a click, not a drag. */
const DRAG_THRESHOLD = 3;

function NodeContent({
  node,
  imageUrls,
  svgUrl
}: {
  node: SceneNode;
  imageUrls: Map<string, string>;
  svgUrl: string | undefined;
}) {
  switch (node.type) {
    case 'text': {
      const fontSize = nodeFontSize(node.style) ?? 16;
      const color = nodeTextColor(node.style) ?? '#1d1a16';
      return (
        <div
          className="bd-text"
          style={{
            fontSize: `${Math.max(8, Math.min(fontSize, 400))}px`,
            color,
            textAlign: (node.style?.textAlign as CSSProperties['textAlign']) ?? 'left',
            lineHeight: (node.style?.lineHeight as string | number | undefined) ?? 1.4
          }}
        >
          {node.text}
        </div>
      );
    }
    case 'image': {
      const url = imageUrls.get(node.asset);
      if (!url) return <div className="bd-placeholder">图片资源缺失</div>;
      return (
        <img
          className="bd-image"
          src={url}
          alt={node.alt ?? ''}
          style={{
            objectFit: (node.fit ?? 'cover') as CSSProperties['objectFit'],
            objectPosition: node.position ?? '50% 50%'
          }}
        />
      );
    }
    case 'svg':
      // Rendered as an <img>: the browser never executes scripts and never fetches remote
      // resources from an SVG image, so the source stays inert while staying visible.
      return svgUrl ? (
        <img
          className="bd-svg-image"
          src={svgUrl}
          alt=""
          draggable={false}
          style={{ objectFit: (node.fit ?? 'contain') as CSSProperties['objectFit'] }}
        />
      ) : (
        <div className="bd-placeholder">SVG 源码缺失</div>
      );
    case 'canvas':
      return <div className="bd-placeholder">Canvas · 脚本不执行</div>;
    case 'box':
    case 'group':
      return null;
    default:
      return <div className="bd-placeholder">未知类型</div>;
  }
}

export function Stage(props: StageProps) {
  const items = useMemo(() => flattenTree(props.tree), [props.tree]);
  const showLabels = props.zoom >= 0.5;
  const dragOrigin = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [mountFailed, setMountFailed] = useState(false);

  const scaledWidth = props.canvas.width * props.zoom;
  const scaledHeight = props.canvas.height * props.zoom;

  // The breakdown view shows the REAL compiled picture underneath the selection
  // overlays. An approximate re-implementation would drop gradients, shadows, borders
  // and canvas output, so a dark design would look washed out and unreadable.
  useEffect(() => {
    const host = hostRef.current;
    if (props.mode !== 'breakdown' || !host) {
      props.onMountState({ ready: false, error: null, skippedCanvasNodeIds: [] });
      return;
    }

    let disposed = false;
    let stage: ReturnType<typeof mountCompiledDocument> | undefined;
    const skipped: string[] = [];

    try {
      const html = compileSceneForBrowser(props.contents);
      stage = mountCompiledDocument(html, props.contents, {
        executeCanvasScripts: props.executeCanvasScripts,
        onSkippedCanvasNodes: (ids) => skipped.push(...ids)
      });
      host.replaceChildren(stage.host);
      setMountFailed(false);
    } catch (error) {
      setMountFailed(true);
      props.onMountState({ ready: false, error: (error as Error).message, skippedCanvasNodeIds: [] });
      return;
    }

    void stage.ready.then(() => {
      if (disposed) return;
      props.onMountState({ ready: true, error: null, skippedCanvasNodeIds: skipped });
    });

    return () => {
      disposed = true;
      stage?.dispose();
      host.replaceChildren();
    };
  }, [props.mode, props.contents, props.executeCanvasScripts, props.onMountState]);

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>, state: DragState) => {
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOrigin.current = { x: event.clientX, y: event.clientY, moved: false };
    props.onDragStart(state);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOrigin.current;
    if (!origin) return;
    const rawDx = event.clientX - origin.x;
    const rawDy = event.clientY - origin.y;
    if (!origin.moved && Math.hypot(rawDx, rawDy) < DRAG_THRESHOLD) return;
    origin.moved = true;
    props.onDragMove(rawDx / props.zoom, rawDy / props.zoom);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOrigin.current;
    if (!origin) return;
    dragOrigin.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    props.onDragEnd(origin.moved);
  };

  return (
    <main
      className="stage"
      onWheel={(event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        props.onCtrlWheel(event.deltaY);
      }}
      onClick={() => props.onClearSelection()}
    >
      <div className="stage-inner" style={{ width: scaledWidth, height: scaledHeight }}>
        <div
          className="stage-scale checker"
          style={{
            width: props.canvas.width,
            height: props.canvas.height,
            transform: `scale(${props.zoom})`,
            transformOrigin: '0 0'
          }}
        >
          {/* Real compiled output; only mounted in breakdown mode. */}
          <div className="stage-compiled" ref={hostRef} aria-hidden />
          {props.mode === 'preview' ? (
            props.previewUrl ? (
              <img
                className="preview-image"
                src={props.previewUrl}
                alt="包内 preview.png"
                width={props.canvas.width}
                height={props.canvas.height}
                draggable={false}
              />
            ) : (
              <div className="stage-empty">包内没有 preview.png</div>
            )
          ) : (
            items.map((item) => {
              const { node, abs } = item;
              const selected = props.selection?.nodeId === node.id && props.selection.itemId === undefined;
              // With the real picture mounted the overlay only draws outlines; the
              // approximate fill/content is a fallback for when mounting fails.
              const approximate = mountFailed;
              const fill =
                approximate && node.type === 'box' ? nodeFillColor(node.style) ?? NEUTRAL_FILL : undefined;
              const hidden = node.visible === false;
              const scan = item.svgScan;
              const svgFit = node.type === 'svg' ? node.fit : undefined;
              const pickable = props.picking && node.type === 'svg' && Boolean(scan);
              const nodeDrag = props.drag?.kind === 'node' && props.drag.nodeId === node.id ? props.drag : null;
              const style: CSSProperties = {
                left: abs.x,
                top: abs.y,
                width: abs.width,
                height: abs.height,
                opacity: hidden ? 0.35 : 1,
                transform: [
                  nodeDrag ? `translate(${nodeDrag.dx}px, ${nodeDrag.dy}px)` : '',
                  node.rotation ? `rotate(${node.rotation}deg)` : ''
                ]
                  .filter(Boolean)
                  .join(' ') || undefined,
                transformOrigin: node.transformOrigin
              };

              const toSvgPoint = (event: ReactPointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
                if (!scan) return null;
                const rect = event.currentTarget.getBoundingClientRect();
                const localX = (event.clientX - rect.left) / props.zoom;
                const localY = (event.clientY - rect.top) / props.zoom;
                return framePointToSvg(localX, localY, scan.viewBox, node.frame, svgFit);
              };

              const hoverBox =
                props.hover && props.hover.nodeId === node.id && scan && node.type === 'svg'
                  ? (() => {
                      const box = props.hover.element.box ?? props.hover.element.subtreeBox;
                      return box ? mapBoxToFrame(box, scan.viewBox, node.frame, svgFit) : null;
                    })()
                  : null;

              return (
                <div
                  key={node.id}
                  className={[
                    'bd-node',
                    `bd-${node.type}`,
                    selected ? 'selected' : '',
                    hidden ? 'hidden-node' : '',
                    pickable ? 'pickable' : '',
                    nodeDrag ? 'dragging' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={style}
                  onPointerDown={(event) => {
                    // A node drag only starts outside picking mode; picking uses clicks.
                    if (pickable) return;
                    beginDrag(event, { kind: 'node', nodeId: node.id, dx: 0, dy: 0 });
                  }}
                  onPointerMove={(event) => {
                    if (pickable) {
                      const point = toSvgPoint(event);
                      if (point) props.onHoverPoint(node.id, point.x, point.y);
                      return;
                    }
                    moveDrag(event);
                  }}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onPointerLeave={() => {
                    if (pickable) props.onHoverEnd();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (pickable) {
                      const point = toSvgPoint(event as unknown as ReactPointerEvent<HTMLDivElement>);
                      if (point) props.onPickPoint(node.id, point.x, point.y);
                      return;
                    }
                    props.onSelectNode(node.id);
                  }}
                  title={`${node.type} · ${node.id} · 拖拽移动`}
                >
                  {fill ? <div className="bd-fill" style={{ background: fill }} /> : null}
                  {approximate ? (
                    <NodeContent
                      node={node}
                      imageUrls={props.imageUrls}
                      svgUrl={node.type === 'svg' ? props.svgUrls.get(node.id) : undefined}
                    />
                  ) : null}

                  {hoverBox ? (
                    <div
                      className="svg-pick-box"
                      style={{ left: hoverBox.x, top: hoverBox.y, width: hoverBox.width, height: hoverBox.height }}
                    >
                      <span className="svg-item-label">{props.hover?.element.tag}</span>
                    </div>
                  ) : null}

                  {node.type === 'svg' && scan
                    ? scan.items.map((svgItem) => {
                        const box = itemBoxInNodeFrame(svgItem, scan, node.frame, svgFit);
                        if (!box) return null;
                        const itemSelected =
                          props.selection?.nodeId === node.id && props.selection.itemId === svgItem.id;
                        const dragging =
                          props.drag?.kind === 'item' &&
                          props.drag.nodeId === node.id &&
                          props.drag.itemId === svgItem.id
                            ? props.drag
                            : null;
                        return (
                          <div
                            key={svgItem.id}
                            className={[
                              'svg-item-box',
                              itemSelected ? 'selected' : '',
                              dragging ? 'dragging' : '',
                              props.picking ? 'pass-through' : ''
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            style={{
                              left: box.x,
                              top: box.y,
                              width: box.width,
                              height: box.height,
                              // The overlay lives in node-frame pixels, so the raw pointer
                              // delta is already the right unit for the drag preview.
                              transform: dragging ? `translate(${dragging.dx}px, ${dragging.dy}px)` : undefined
                            }}
                            onPointerDown={(event) => {
                              if (!props.picking) {
                                beginDrag(event, { kind: 'item', nodeId: node.id, itemId: svgItem.id, dx: 0, dy: 0 });
                              }
                            }}
                            onPointerMove={moveDrag}
                            onPointerUp={endDrag}
                            onPointerCancel={endDrag}
                            onClick={(event) => {
                              if (props.picking) return;
                              event.stopPropagation();
                              props.onSelectItem(node.id, svgItem.id);
                            }}
                            title={`可移动项 ${svgItem.id} · 拖拽移动`}
                          >
                            <span className="svg-item-label">{svgItem.id}</span>
                          </div>
                        );
                      })
                    : null}

                  {showLabels || selected ? (
                    <span className="bd-label">
                      {node.type} · {node.id}
                    </span>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </div>
    </main>
  );
}
