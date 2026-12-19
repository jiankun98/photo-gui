/**
 * Widget parameter metadata types.
 * A component exposes three parameter layers: common fields, structural fields and `style`.
 */

import type { StyleMap } from '@canvas-gui/core/schema';

export const WIDGET_VERSION = '0.1.0';

export type ParamLayer = 'common' | 'structural' | 'style';

export type ParamType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'object'
  | 'array'
  | 'frame'
  | 'clip'
  | 'source'
  | 'style';

export type ParamUnit = 'px' | 'deg' | 'ratio' | 'none';

export interface ParamMeta {
  /** Parameter name as accepted by the builder / present in the scene node. */
  name: string;
  layer: ParamLayer;
  type: ParamType;
  required: boolean;
  default?: unknown;
  enum?: readonly string[];
  unit?: ParamUnit;
  /** Style catalog group id, for `style` parameters. */
  group?: string;
  description: string;
  example?: unknown;
}

export interface StyleParamMeta {
  /** camelCase key used in a node `style` map. */
  name: string;
  /** CSS property the key compiles to. */
  css: string;
  type: 'string' | 'number';
  /** `px` means a numeric value compiles to pixels; `none` keeps the number unitless. */
  unit: 'px' | 'none';
  default?: unknown;
  enum?: readonly string[];
  description: string;
  example?: unknown;
}

export interface StyleParamGroup {
  id: string;
  title: string;
  description: string;
  params: StyleParamMeta[];
}

export interface ComponentDefinition {
  type: 'group' | 'box' | 'text' | 'image' | 'svg' | 'canvas';
  title: string;
  summary: string;
  /** Every parameter, in layer order: common → structural → style. */
  params: ParamMeta[];
  commonParams: ParamMeta[];
  structuralParams: ParamMeta[];
  styleParams: ParamMeta[];
  /** Default values applied by the builder for common and structural fields. */
  defaults: Record<string, unknown>;
  /** Default `style` map applied by the builder before user values. */
  styleDefaults: StyleMap;
  /** Package-level invariants the component declares. */
  invariants: string[];
}
