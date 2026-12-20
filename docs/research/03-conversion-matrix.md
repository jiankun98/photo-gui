# 03 转换矩阵（PSD / Sketch / Figma 共 6 条有向路径）

> Axure 已移除，因此不再包含 Axure 相关路径或交互语义评级。  
> 等级定义：A=结构化高保真；B=结构化部分转换；C=视觉保真/需桥接或降级；D=不建议直接转换/无可靠原生能力。  
> 说明：带“规划”的等级是待 M3/M4 实现的预估；“已验证”仅表示本仓库 M1 的 PSD/Sketch → UDD → Scene 纵向链路。

## 1. 汇总矩阵

| 路径 | 原生等级（预期） | 桥接/降级路径 | 状态 | 关键前提 |
|---|---|---|---|---|
| PSD → Sketch | **B** | — | **首版已实现**（UDD 编排 + `cg convert`；实机未验证） | Sketch JSON 写入与 Sketch.app 实机打开验证 |
| PSD → Figma | **D**（原生 `.fig`） | **C**（UDD → Figma bridge JSON，经内置 Figma 插件导入当前页） | **桥接首版已实现**（Figma 客户端实机未验证） | 需官方 Figma 客户端运行内置插件；原生 `.fig` 不写；不保留原型交互 |
| Sketch → PSD | **B** | — | **首版已实现**（UDD 编排 + `cg convert`；实机未验证） | `ag-psd` 写入与 Photoshop 实机/回读验证 |
| Sketch → Figma | **D**（原生 `.fig`） | **C**（UDD → Figma bridge JSON，经内置 Figma 插件导入当前页） | **桥接首版已实现**（Figma 客户端实机未验证） | 需 Figma 客户端/插件 |
| Figma → PSD | **D**（本地 `.fig`） | **C**（Figma 插件/REST 节点 JSON → UDD → PSD） | **桥接首版已实现**（Figma 客户端实机未验证） | 需 Figma 客户端插件或 REST 令牌；本地 `.fig` 不可靠 |
| Figma → Sketch | **D**（本地 `.fig`） | **C**（Figma 插件/REST 节点 JSON → UDD → Sketch） | **桥接首版已实现**（Figma 客户端实机未验证） | 同上 |

## 2. 逐条路径分析

### 2.1 PSD → Sketch（B，规划）

1. 文件可读：PSD 已可读取（M1 验证）；Sketch 目标需 M3 写入。
2. 图层结构：组/图层层级可映射；剪贴蒙版/复杂蒙版降级。
3. 文字可编辑：可保留内容与基础样式，但字体缺失需提示；复杂文字效果/变形降级。
4. 图片：像素图层可导出 PNG/保留；智能对象栅格化。
5. 矢量路径：可尝试转 Sketch shapePath；否则矩形/栅格降级。
6. 蒙版：M1 记录不应用；目标导出需显式降级清单。
7. 效果：基础阴影/模糊可映射，斜角/发光/图案叠加不支持。
8. 布局规则：PSD 无 Auto Layout，无需转换。
9. 交互逻辑：两者无页面交互模型，不适用。
10. 导出目标格式：需要 M3 Sketch writer。
11. 外部依赖：纯 Web 可行；实机验证依赖 Sketch.app。
12. 许可/商业限制：格式实现自研；不捆绑 Adobe/Sketch 资产。

### 2.2 PSD → Figma（原生 D，桥接 C）

- 可读 PSD；但无法纯 Web 生成 `.fig` 原生文件。
- 可把 UDD 作为中间结构，由 Figma Plugin 在官方客户端中重建 Frame/Text/Shape/Image；蒙版/效果/智能对象降级。
- 依赖 Figma 客户端/插件与用户授权；原型交互不保留；当前未实现。

### 2.3 Sketch → PSD（B，规划）

1. Sketch 已可读取；PSD 目标需 M3 写入。
2. 图层/组/符号：符号可展开为组；实例解析后丢失组件语义。
3. 文本：可写文字图层；Sketch 专有排版/字距/文本路径可能降级。
4. 图片：可保留为位图图层。
5. 矢量：可写形状/路径或栅格化，取决于 M3 writer 覆盖。
6. 蒙版：现有 `ag-psd` 写入能力需 PoC 验证；默认降级。
7. 效果：基础投影/描边可映射，其余降级。
8. 布局：无 Auto Layout；Sketch 约束不保留。
9. 交互：Sketch 原型交互不保留。
10. 导出 PSD：需要 PSD writer 与回读验证。
11. 外部依赖：纯 Web 可做，Photoshop 实机打开用于验收（当前未验证）。
12. 许可：`ag-psd` MIT；无商业限制已知风险。

### 2.4 Sketch → Figma（原生 D，桥接 C）

- 与 PSD→Figma 相同：可作为中间数据来源，经 Plugin 重建；无原生 `.fig` 写入承诺。

### 2.5 Figma → PSD（原生 D，桥接 C）

1. Figma 原生可读：仅 REST API（令牌）或 Plugin 内导出；本地 `.fig` 未验证。
2. 图层结构：可经中间 JSON 转 UDD，再由 M3 PSD writer 写入。
3. 文字：API/Plugin 可提供文本与样式，但字体未嵌入需替代/告警。
4. 图片：可导出 PNG/二进制资源。
5. 矢量：可导出路径；复杂效果降级。
6. 蒙版：可导出信息，PSD 写入是否支持待验证。
7. 效果：部分降级。
8. 布局规则：Auto Layout/Constraints 转绝对定位并记录降级。
9. 交互：Figma Prototype 不保留（D）。
10. 导出 PSD：需桥接 + PSD writer。
11. 外部依赖：Figma 云端/令牌或官方客户端/插件。
12. 许可：需遵守 Figma 服务条款与用户数据授权。

### 2.6 Figma → Sketch（原生 D，桥接 C）

- 同 2.5；目标改为 Sketch writer（M3 后可用）。
- 组件/变量/Styles 尽量作为元数据保留；Auto Layout/Prototype 降级或忽略。

## 3. 已验证范围与缺口

- **已验证**：`PSD → UDD`、`Sketch → UDD`、`UDD → Scene v1 → HTML/PNG`；**首版 `PSD ↔ Sketch` 经 UDD 转换**（`formats-convert` / `cg convert`）：输出可再次被对应适配器导入、保留文本/图片/矩形/矢量路径，确定性字节可通过测试。
- **缺口**：Sketch.app / Photoshop 实机打开验证；复杂效果/蒙版/组件/实例/富文本样式细节；PSD 文本与矢量预览栅格；Figma 任何真实读取/桥接。
- 任何导出器必须输出降级报告（unsupported/degraded），否则不得宣称转换成功。
