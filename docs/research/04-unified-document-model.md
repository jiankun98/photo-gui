# 04 统一设计数据模型（UDD）

## 1. 为什么新增 UDD 而不是扩展 Scene v1

- `Scene v1` 的契约是固定画布、单根 `group`、六类节点、确定性编译与 `.cgpkg` 校验；它服务渲染与智能体。
- 多页面/画板、完整 transform、富文本 runs、蒙版、组件/实例、原生元数据会破坏 `core/schema` 的校验边界和渲染确定性。
- 因此采用 **UDD 作为编辑/导入事实源**，`Scene v1` 只做“投影目标”：`UDD → Scene → compiler → renderer`。UDD 不依赖 `core/compiler`/`renderer`，只复用 `core/schema` 的基础类型与哈希实现。

## 2. 已实现模型（`@canvas-gui/document`，schemaVersion 1）

文件：`packages/document/src/types.ts`。

顶层字段：

```json
{
  "format": "canvas-gui.document",
  "schemaVersion": 1,
  "revision": 1,
  "meta": { "title": "示例" },
  "pages": [
    {
      "id": "page-1",
      "name": "Page 1",
      "children": [
        {
          "id": "board-1",
          "kind": "frame",
          "name": "Home",
          "frame": { "x": 0, "y": 0, "width": 1440, "height": 900 },
          "opacity": 1,
          "visible": true,
          "locked": false,
          "fills": [{ "type": "solid", "color": "#ffffff" }],
          "clipsContent": true,
          "source": {
            "format": "sketch",
            "nativeId": "ARTBOARD-1",
            "rawRef": "pages/page-1.json#/layers/0",
            "dirty": false
          },
          "children": [
            {
              "id": "title-1",
              "kind": "text",
              "name": "标题",
              "frame": { "x": 80, "y": 64, "width": 520, "height": 56 },
              "opacity": 1,
              "visible": true,
              "locked": false,
              "text": {
                "runs": [
                  {
                    "text": "Hello",
                    "style": { "fontFamily": "Inter-Bold", "fontSize": 40, "fontWeight": 700, "color": "#111111" }
                  }
                ]
              }
            }
          ]
        }
      ]
    }
  ],
  "assets": {
    "images": [
      { "id": "img-1", "mime": "image/png", "sha256": "…", "byteLength": 1234, "width": 32, "height": 32 }
    ],
    "fonts": [],
    "blobs": [
      { "id": "blob-original", "mime": "application/zip", "sha256": "…", "byteLength": 5678, "kind": "original" }
    ]
  },
  "components": [],
  "variables": {},
  "prototypes": [],
  "source": {
    "format": "sketch",
    "fileName": "design.sketch",
    "mime": "application/vnd.sketch",
    "sha256": "…",
    "byteLength": 5678,
    "originalRef": "…"
  },
  "compatibility": {
    "importer": "@canvas-gui/formats-sketch",
    "importerVersion": "0.1.0",
    "level": "B",
    "unsupported": [],
    "degraded": []
  }
}
```

节点公共字段：`id/kind/name/frame(绝对页面坐标)/transform/opacity/visible/locked/blendMode/fills/strokes/effects/cornerRadius/clipsContent/masks/children/source/extensions`。

节点类型：`frame`、`group`、`shape`、`text`、`image`、`vector`、`mask`、`component`、`instance`、`canvas`、`opaque`。

结构字段：

- `shape.shape`：`rectangle/ellipse/line/polygon/path/unknown`，可带 path/points/viewBox；
- `text.text.runs`：文本 + 可选样式（字体、字号、字重、斜体、颜色、行高、字距、对齐、装饰、垂直对齐）；
- `image.image`：`assetId`、`fit`、`position`、`alt`；
- `vector.vector.paths`：SVG path `d`、填充规则、可选路径级 fill/stroke；
- `mask.mask`：`alpha/outline/vector`；
- `instance.instance`：`componentId/symbolId/overrides`；
- `opaque.opaque`：无法解析内容的占位（保留 `rawRef` 与 nativeClass）。

## 3. 原生特性保留策略

1. **标准化字段**：跨格式通用语义进入 UDD 强类型字段，供编辑与 Scene 投影使用。
2. **extensions 命名空间**：格式专属属性放入 `extensions.<format>`（当前记录 `sketch._class`、`psd.rawRef` 等）。
3. **source/rawRef**：每个节点保留原生格式、原生 ID、在原文件中的 JSON/结构位置与 `dirty` 标记，支撑未来“未修改节点透传”。
4. **原始文件保留**：`source.originalRef`/`assets.blobs` 指向 `AssetStore` 中按 SHA-256 存储的原始文件；图片资源同样内容寻址。
5. **显式不支持/降级**：`compatibility.unsupported`、`compatibility.degraded` 与导入结果 warnings 记录丢失/近似项；节点不静默消失（未知内容成为 `opaque` 或 mask/instance 元数据）。
6. **未知字段保留**：校验/迁移保留未知字段；不把未知内容强行映射为错误语义。

## 4. 校验、迁移与资源存储

- `validateUddDocument()`：校验格式/版本/revision/pages/assets/source/compatibility；节点 ID 全局唯一（`[A-Za-z0-9_-]+`）、frame 有限、opacity 0..1、引用存在、fill/stroke/gradient/vector/text/shape/mask/instance/opaque 结构合法；错误带 code/stage/path/nodeId，失败关闭不静默修复。
- `migrateUddDocument()`：当前 schemaVersion 1；从规划稿 v0 迁移时补齐 `meta`、`assets.blobs`、`components`、`variables`、`prototypes`、节点 opacity/visible/locked 默认值与兼容性壳；未知版本返回 `UDD_SCHEMA_VERSION_UNSUPPORTED`。
- `AssetStore`：`MemoryAssetStore`（Worker/测试可用）与 `IndexedDbAssetStore`（浏览器持久化，懒打开 IndexedDB）；内容按 SHA-256 去重，限制单资源与总量，支持 put/get/has/list/delete。

## 5. Scene 投影规则（`projectUddToScene`）

- 选择一个页面与一个画板（`options.pageId`/`frameId`，默认首个页面/首个顶层 frame）；画布尺寸取画板宽高并记录取整告警。
- 坐标：UDD frame 为页面绝对坐标；Scene 投影将子节点 frame 转为相对父 group 的坐标。
- 映射：
  - `frame/group/component` → `group`；`rectangle/ellipse/unknown` shape → `box`（圆角/边框/阴影/模糊/渐变/图片填充映射到 `style`）；
  - `path/line/polygon/vector` → 生成 `nodes/<id>.svg` 并投影 `svg` 节点；
  - `text` → `text`（首 run 样式为主，多 run 扁平化并记录降级；字体需 `resolveFont/defaultFont` 提供字节，否则 `UDD_PROJECTION_FONT_MISSING`）；
  - `image` → `image`（Scene `assets.images` 关联 UDD 资源 SHA；需要 `assets` 提供字节才能输出二进制）；
  - `mask`、`opaque`、`canvas`、未解析 `instance`：跳过并在 warnings/degraded 记录；
  - 不支持的 blendMode、矩阵变换、多填充、未知效果等均记录降级。
- 最后用 `core/schema.validateScene` 对投影结果二次校验；不通过返回结构化错误。投影不修改输入 UDD。

## 6. 向后兼容

- `Scene v1` / `.cgpkg` v1 零改动；现有 `core` 编译、渲染、打包链路继续工作。
- UDD 独立版本演进；未来 `.cgpkg` 是否内嵌 UDD 由 M3+ ADR 决定，M1 不改变包格式。
- 未知的 UDD 顶层/节点扩展字段在迁移与校验中保留；新的格式适配器只需实现到 UDD 的映射，不改 Scene/编译器。
