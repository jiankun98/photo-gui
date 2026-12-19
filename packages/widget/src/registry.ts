/**
 * Component registry and node normalization.
 * `widget` is the single source of component metadata, defaults and node builders.
 */

import { CgError, NODE_TYPES, type NodeType, type SceneNode } from '@canvas-gui/core/schema';
import {
  COMPONENT_DEFINITIONS,
  buildBox,
  buildCanvas,
  buildGroup,
  buildImage,
  buildSvg,
  buildText,
  type BoxInput,
  type CanvasInput,
  type GroupInput,
  type ImageInput,
  type SvgInput,
  type TextInput
} from './components.js';
import type { ComponentDefinition, ParamMeta } from './types.js';

const STAGE = 'widget.registry';

export const COMPONENT_TYPES: readonly NodeType[] = NODE_TYPES;

const REGISTRY = new Map<string, ComponentDefinition>(
  COMPONENT_DEFINITIONS.map((definition) => [definition.type, definition])
);

export function getComponent(type: string): ComponentDefinition {
  const definition = REGISTRY.get(type);
  if (!definition) {
    throw new CgError({
      code: 'WIDGET_COMPONENT_UNKNOWN',
      message: `Unknown component type "${type}"`,
      stage: STAGE,
      details: { available: [...REGISTRY.keys()] },
      suggestion: `Use one of: ${[...REGISTRY.keys()].join(', ')}`
    });
  }
  return definition;
}

export function listComponents(): ComponentDefinition[] {
  return COMPONENT_DEFINITIONS.map((definition) => ({ ...definition }));
}

export function listParams(type: string, layer?: ParamMeta['layer']): ParamMeta[] {
  const definition = getComponent(type);
  if (!layer) return [...definition.params];
  return definition.params.filter((param) => param.layer === layer);
}

export type NodeInputByType = {
  group: GroupInput;
  box: BoxInput;
  text: TextInput;
  image: ImageInput;
  svg: SvgInput;
  canvas: CanvasInput;
};

/** Build a node of any component type. */
export function buildNode<T extends NodeType>(type: T, input: NodeInputByType[T]): SceneNode {
  switch (type) {
    case 'group':
      return buildGroup(input as GroupInput);
    case 'box':
      return buildBox(input as BoxInput);
    case 'text':
      return buildText(input as TextInput);
    case 'image':
      return buildImage(input as ImageInput);
    case 'svg':
      return buildSvg(input as SvgInput);
    case 'canvas':
      return buildCanvas(input as CanvasInput);
    default:
      return getComponent(type) as never;
  }
}

/**
 * Normalize an existing node (for example one that came from an imported package):
 * fill defaults, deduplicate classes, bind the font alias. Ids and structure are preserved.
 */
export function normalizeNode(node: SceneNode): SceneNode {
  const common = {
    id: node.id,
    frame: node.frame,
    name: node.name,
    visible: node.visible,
    locked: node.locked,
    opacity: node.opacity,
    blendMode: node.blendMode,
    rotation: node.rotation,
    transformOrigin: node.transformOrigin,
    clip: node.clip,
    classes: node.classes,
    style: node.style
  };
  switch (node.type) {
    case 'group':
      return buildGroup({ ...common, children: node.children.map(normalizeNode) });
    case 'box':
      return buildBox(common);
    case 'text':
      return buildText({ ...common, text: node.text, fontAsset: node.fontAsset });
    case 'image':
      return buildImage({ ...common, asset: node.asset, fit: node.fit, position: node.position, alt: node.alt });
    case 'svg':
      return buildSvg({ ...common, source: node.source, fit: node.fit });
    case 'canvas':
      return buildCanvas({
        ...common,
        source: node.source,
        seed: node.seed,
        renderer: node.renderer,
        apiVersion: node.apiVersion,
        params: node.params
      });
    default:
      throw new CgError({
        code: 'WIDGET_COMPONENT_UNKNOWN',
        message: `Unknown component type "${(node as SceneNode).type}"`,
        stage: STAGE
      });
  }
}

export { buildBox, buildCanvas, buildGroup, buildImage, buildSvg, buildText };
export type { BoxInput, CanvasInput, GroupInput, ImageInput, SvgInput, TextInput };
