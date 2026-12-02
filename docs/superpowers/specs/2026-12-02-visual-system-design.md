# 寰球 AI 视觉系统重塑：影棚双色温

- 日期：2026-12-02。
- 状态：已通过首页样稿确认并进入正式实施。顶栏材质切换按实施计划保留原有点阵控件。
- 范围：工作台（`前端设计审查/ai.html` + `live.js`）、商家后台（`商家管理后台.html` + `merchant.js`）、玻璃与商务两套外观（`glass` / `pro`）、银白/雾灰/黑曜三档材质。
- 目标：解决“全屏一个冷灰色调、单调、发灰、没有主次”的问题，建立一套舒服、耐看、可长期维护的视觉系统。
- 依据：现有主题与组件代码（本文逐条标注 `文件:行`）、`docs/2026-12-01-前端UI性能与美观优化计划.md`、`docs/superpowers/specs/2026-12-01-commerce-content-ui/00-product-shell-and-design-system.md`。
- 数据口径：文中对比度按 WCAG 公式计算；落地时必须对渲染帧取色复核，玻璃背景以实际合成为准。

---

## 0. 一句话结论

当前界面不是“缺颜色”，而是**缺色彩职责**：背景、面板、边线、图标、选中态、主按钮全部由同一组冷蓝灰派生，所以怎么调深浅都还是同一块灰蓝。方案是把现有玻璃折射里已经存在的**橙蓝双色光**提升为品牌语言：冷中性瓷灰打底，日光蓝负责行动，钨丝橙负责品牌与注意力，功能色只进图标和标签。

---

## 1. 现状诊断

| 编号 | 现象 | 代码证据 | 后果 |
|---|---|---|---|
| VIS-1 | 六套主题实际是同一套色 | `theme-palettes.css:27-33`：`glass/paper/jade/tide/rose/amber` 的 `--palette-pigment/sheen/bloom` 完全相同；`themes.js:19-20` 又把旧主题全部归一成 `glass` | 换主题没有视觉变化，用户感知为“只有一套灰蓝” |
| VIS-2 | 主操作色几乎不承担行动 | `ai.html:106-110`：`--action:#2F4F6F`，低饱和深蓝；图标、链接、选中、按钮、焦点全用它 | 全屏只有一种彩色信号，且不够亮，读起来像深灰 |
| VIS-3 | 背景与卡片明度太接近 | `ai.html:84` 画布 `#C7D0DB→#D6DEE8→#BFC9D5`；卡片 `#EEF3F8→#D6DEE9` | 没有图底关系，界面像一张糊在一起的灰纸 |
| VIS-4 | 所有表面共用同一套玻璃 | `studio-optics.css:118-157` 的 `--lg-surface` 与 8 层 `--bevel-shadow`；`:234-260` 把侧栏、顶栏、卡片、输入框、建议卡全部列入同一材质 | 没有主次，只有“到处都是玻璃” |
| VIS-5 | 文字被压灰 | `studio-optics.css:16-23` 把白材质文字设为 `0.86/0.56/0.40`；该文件在 `ai.html:2777` 加载，晚于内联令牌，覆盖了 `ai.html:101-104` 更好的 `0.92/0.74/0.62` | 次级文字约 4.0:1、三级约 2.5:1，这是“灰扑扑、累眼”的最大单一原因 |
| VIS-6 | 标题没有重量 | `studio-optics.css:57-63` 把所有 h1/h2/h3 强制成 `font-weight:500 !important` | 标题和正文几乎同一重量，页面没有视觉锚点 |
| VIS-7 | 装饰与信息同灰阶 | 细线、点阵、球体、图标、说明文字都在同一亮度带 | 信息被装饰稀释，越看越平 |
| VIS-8 | 一个被埋没的好资产 | `ai.html:145-148` 的玻璃折射边缘已使用橙 `#e54d0c` + 蓝 `#1858d8` 的双色光，注释写着“橙蓝双色” | 这是现成的、有辨识度的视觉基因，目前只在鼠标边缘出现 |

---

## 2. 设计概念：影棚双色温（Studio Light）

产品是商品图片/视频的生产工具，界面应该像一间打光良好的摄影棚，而不是一块蓝灰仪表盘。

- **背景纸**：冷中性瓷灰，负责安静、准确、不干扰商品颜色判断。
- **日光**：日光蓝，负责“可以点、可以走”的行动。
- **钨丝灯**：钨丝橙，负责品牌、选中、积分、生成中这些“有温度、值得看一眼”的时刻。
- **功能色**：只在图标、标签、2px 细条上出现，负责找功能，不负责铺面积。
- **一个高光主角**：每屏只有一个玻璃高光时刻（品牌球/输入区），其余表面安静。

### 2.1 五条硬规则

1. **60-30-10**：约 60% 中性画布、30% 面板/文字层级、10% 品牌与语义色。
2. **冷暖对比优于多色相堆叠**：冷中性底 + 一个暖强调色，比五个低饱和彩色更丰富、更稳定。
3. **每种颜色必须有职责**：品牌、主操作、AI、成功/警告/危险、功能分类。没有职责的颜色删掉。
4. **层级先靠明度，再靠边线/阴影，最后才靠色相**：画布、侧栏、卡片、浮层先拉开 4–6% 明度差。
5. **内容区必须中性**：图片/视频预览台不能用暖底或品牌色染色，否则商品颜色判断会失真。

### 2.2 视觉签名

- 品牌球/首页 hero：橙蓝双色折射，是全站唯一允许“高光溢出”的地方。
- 输入区：白色近实底 + 1px 冷边线 + 柔和投影，是全站最强的内容表面。
- 选中态：白色药丸 + 2px 橙色左标，不用大面积橙底。
- 功能图标：低饱和分类色，只出现在 16px 图标、2px 细条、12px 标签上。

---

## 3. 色彩系统

### 3.1 色彩职责与预算

| 层级 | 角色 | 面积预算 | 典型位置 |
|---|---|---|---|
| 中性 | 画布、外壳、卡片、边线、文字 | ≥80% | 全站 |
| 主操作 | 日光蓝 `--brand` / 商务黑 `--action-strong` | ≤10% | 主按钮、链接、焦点环、发送键 |
| 品牌强调 | 钨丝橙 `--warm` | ≤3% | 品牌球、选中左标、积分点、生成中 |
| AI/洞察 | 日光青 `--ai` | ≤2% | AI 图标、思考态、提示词增强 |
| 语义 + 功能分类 | 成功/警告/危险/信息 + 七类功能色 | ≤5% | 状态点、Toast、图标、2px 细条、12px 标签 |

以上为各项上限，整体彩色面积控制在 15–20%；中性 ≥80% 是硬约束。

**禁止**：用品牌色铺整块卡片背景；用语义色做装饰；同屏出现两个实心主按钮；用橙色表示删除/危险。

### 3.2 中性令牌：玻璃 / 银白

| 令牌 | 值 | 用途 |
|---|---|---|
| `--surface-canvas` | `#EDEFF2` | 主画布 |
| `--surface-rail` | `#F5F6F8` | 顶栏、侧栏 |
| `--surface-card` | `#FFFFFF` | 内容卡、输入区 |
| `--surface-float` | `#FFFFFF` | 弹窗、Popover |
| `--surface-sunken` | `#E4E7EC` | 输入井、表头、分段控件底 |
| `--surface-hover` | `rgba(24,32,43,.045)` | 悬停 |
| `--surface-selected` | `#FFFFFF` | 导航选中 |
| `--ink-1` | `#18202B` | 标题、正文 |
| `--ink-2` | `#46515F` | 说明、标签 |
| `--ink-3` | `#5E6875` | 元数据 |
| `--ink-muted` | `#7A8492` | 仅占位符、禁用态 |
| `--line-1` | `#D9DEE5` | 默认边线 |
| `--line-2` | `#BFC7D2` | 强边线、输入框悬停 |
| `--line-soft` | `rgba(24,32,43,.06)` | 分隔线 |

### 3.3 中性令牌：玻璃 / 雾灰

| 令牌 | 值 |
|---|---|
| `--surface-canvas` | `#272C33` |
| `--surface-rail` | `#2E343C` |
| `--surface-card` | `#343B44` |
| `--surface-float` | `#3A424C` |
| `--surface-sunken` | `#23282F` |
| `--ink-1` | `#F3F6FA` |
| `--ink-2` | `#C9D2DD` |
| `--ink-3` | `#A6B1BF` |
| `--ink-muted` | `#8793A3` |
| `--line-1` | `rgba(255,255,255,.12)` |
| `--line-2` | `rgba(255,255,255,.22)` |

### 3.4 中性令牌：玻璃 / 黑曜

| 令牌 | 值 |
|---|---|
| `--surface-canvas` | `#0E1116` |
| `--surface-rail` | `#151920` |
| `--surface-card` | `#1A1F27` |
| `--surface-float` | `#20262F` |
| `--surface-sunken` | `#0B0E12` |
| `--ink-1` | `#F2F5F9` |
| `--ink-2` | `#C3CBD6` |
| `--ink-3` | `#98A3B2` |
| `--ink-muted` | `#7C8795` |
| `--line-1` | `rgba(255,255,255,.10)` |
| `--line-2` | `rgba(255,255,255,.18)` |

### 3.5 品牌、语义与 AI 色

| 令牌 | 玻璃/银白 | 玻璃/雾灰 | 玻璃/黑曜 | 商务/白 |
|---|---|---|---|---|
| `--brand` | `#1F5F8A` | `#8CB8DC` | `#6FA8D6` | `#1F63D6` |
| `--brand-hover` | `#174A6D` | `#A6C8E6` | `#8DBFE6` | `#1A55B8` |
| `--brand-soft` | `#E8F0F6` | `rgba(140,184,220,.14)` | `rgba(111,168,214,.14)` | `#EAF1FC` |
| `--on-brand` | `#FFFFFF` | `#101820` | `#0B1016` | `#FFFFFF` |
| `--action-strong` | `#1F5F8A` | `#8CB8DC` | `#6FA8D6` | `#17191D` |
| `--on-action-strong` | `#FFFFFF` | `#101820` | `#0B1016` | `#FFFFFF` |
| `--warm` | `#C2662E` | `#E0925C` | `#E0925C` | `#C2662E` |
| `--warm-ink` | `#A95422` | `#F0B285` | `#F0B285` | `#A95422` |
| `--warm-soft` | `#FBF1EA` | `rgba(224,146,92,.14)` | `rgba(224,146,92,.14)` | `#FBF1EA` |
| `--ai` | `#2E7D8C` | `#67B8C4` | `#67B8C4` | `#2E7D8C` |
| `--ai-ink` | `#266873` | `#8ED0D9` | `#8ED0D9` | `#266873` |
| `--ai-soft` | `#E8F4F5` | `rgba(103,184,196,.14)` | `rgba(103,184,196,.14)` | `#E8F4F5` |
| `--ok` | `#2B7354` | `#6FC49A` | `#6FC49A` | `#1A7F37` |
| `--ok-soft` | `#E9F4EF` | `rgba(111,196,154,.14)` | `rgba(111,196,154,.14)` | `#E9F4EF` |
| `--warn` | `#8F5A16` | `#E0B36A` | `#E0B36A` | `#8A5C00` |
| `--warn-soft` | `#FBF2E3` | `rgba(224,179,106,.14)` | `rgba(224,179,106,.14)` | `#FBF2E3` |
| `--danger` | `#B3402E` | `#E58A7E` | `#E58A7E` | `#CF222E` |
| `--danger-soft` | `#FBEDEA` | `rgba(229,138,126,.14)` | `rgba(229,138,126,.14)` | `#FBEDEA` |
| `--info` | `#2E6F8E` | `#7FB8D6` | `#7FB8D6` | `#2E6F8E` |
| `--info-soft` | `#E9F2F7` | `rgba(127,184,214,.14)` | `rgba(127,184,214,.14)` | `#E9F2F7` |

商务/雾灰与商务/黑曜沿用 `studio-pro.css:54-102` 的既有表面，只把 `--brand` 保持为 `#6AA8FF` / `#4D9FFF`，并新增 `--warm`、`--warm-ink`、`--warm-soft`、`--ai`、`--ai-soft`。

**主操作色分工**：玻璃风格的主按钮用日光蓝 `--action-strong`；商务风格保留既有黑色主按钮（`--action-strong:#17191D`，深色为浅色按钮），蓝色 `--brand` 只做链接、焦点、选中和数据高亮。这样既不丢掉商务风格的克制，也不会让两种风格各说各话。

### 3.6 功能分类色（C 层）

只允许用于：16px 图标、2px 细条、12px 标签、空态小插画。不得用于卡片背景、按钮填充、大面积渐变。

| 分类 | 浅色 | 深色 |
|---|---|---|
| 图片 `image` | `#2E7D8C` | `#67B8C4` |
| 视频 `video` | `#6B5B95` | `#9A8BC4` |
| 商品 `product` | `#1F5F8A` | `#6FA8D6` |
| 文案 `copy` | `#9C6218` | `#D3A15C` |
| 任务 `task` | `#5B7A6B` | `#8FB3A1` |
| 知识 `knowledge` | `#6F6A8A` | `#A79BC4` |
| 数据 `data` | `#4F6D8A` | `#8FAECD` |

首页六个快捷胶囊的分类映射：

| 胶囊 | 分类 |
|---|---|
| 生成图片 | `image` |
| 生成视频 | `video` |
| 查商品 | `product` |
| 建拼多多草稿 | `copy` |
| 做方形主图 | `image` |
| 看最近任务 | `task` |

> 截图中的六个入口与 `live-agent-home.js:11-13` 当前的 `starters`（4 项）不完全一致；实施时以实际渲染入口为准，把分类字段补到所有可见入口，缺省用 `--ink-3`。

### 3.7 对比度校验

| 组合 | 实测对比度 | 结论 |
|---|---|---|
| `--ink-1` `#18202B` / `#FFFFFF` | 16.40:1 | 通过 |
| `--ink-2` `#46515F` / `#FFFFFF` | 8.07:1 | 通过 |
| `--ink-3` `#5E6875` / `#FFFFFF` | 5.66:1 | 通过 |
| `--ink-3` `#5E6875` / `#EDEFF2` | 4.91:1 | 通过 |
| `--ink-3` `#5E6875` / `#E4E7EC` | 4.56:1 | 通过（刚好过线，不再调浅） |
| `--ink-muted` `#7A8492` / `#FFFFFF` | 3.79:1 | 仅占位符/禁用，不承载必读信息 |
| 白字 / `--brand` `#1F5F8A` | 6.86:1 | 通过 |
| `--brand` `#1F5F8A` / `--brand-soft` `#E8F0F6` | 5.95:1 | 通过 |
| `--warm-ink` `#A95422` / `#FFFFFF` | 5.28:1 | 通过 |
| `--warm` `#C2662E` / `#FFFFFF` | 4.01:1 | 仅图标/标记（≥3:1），不作小字正文 |
| `--ai-ink` `#266873` / `#FFFFFF` | 6.34:1 | 通过 |
| `--ai` `#2E7D8C` / `#FFFFFF` | 4.74:1 | 通过 |
| `--ok` `#2B7354` / `#FFFFFF` | 5.71:1 | 通过 |
| `--ok` `#2B7354` / `--ok-soft` `#E9F4EF` | 5.07:1 | 通过 |
| `--warn` `#8F5A16` / `#FFFFFF` | 5.77:1 | 通过 |
| `--warn` `#8F5A16` / `--warn-soft` `#FBF2E3` | 5.19:1 | 通过 |
| `--danger` `#B3402E` / `#FFFFFF` | 5.69:1 | 通过 |
| `--danger` `#B3402E` / `--danger-soft` `#FBEDEA` | 4.99:1 | 通过 |
| 白字 / 商务 `--brand` `#1F63D6` | 5.51:1 | 通过 |
| 商务 `--ink-3` `#626A76` / `#FFFFFF` | 5.46:1 | 通过 |
| 商务 `--ink-3` `#626A76` / `#F3F3F4` | 4.93:1 | 通过 |
| `--cat-copy` `#9C6218` / `#FFFFFF` | 5.02:1 | 通过 |

落地校验：三档材质 × 两套风格 × 实际渲染帧取色，正文/次级/三级文字 ≥4.5:1；图标/焦点 ≥3:1；玻璃底必须按合成后的颜色计算。

---

## 4. 字体系统

保留现有字体文件，不新增外部请求。

| 角色 | 字体 | 字号/行高 | 字重 |
|---|---|---|---|
| 首页 hero | Plus Jakarta Sans / Noto Sans SC | 32/40（≥1440 可到 36/44） | 600 |
| 页面标题 | Plus Jakarta Sans / Noto Sans SC | 24/32 | 600 |
| 区域标题 | Plus Jakarta Sans / Noto Sans SC | 18/26 | 600 |
| 卡片标题 | Inter / Noto Sans SC | 15/22 | 600 |
| 正文/按钮 | Inter / Noto Sans SC | 14/22 | 400 / 500 |
| 字段标签 | Inter / Noto Sans SC | 13/20 | 500 |
| 辅助说明 | Inter / Noto Sans SC | 12/18 | 400 |
| 角标/微元数据 | Inter / JetBrains Mono | 11/16 | 500，仅限数字角标 |

- 中文正文 `letter-spacing: .01em`；拉丁标题 `-0.02em`。
- 金额、积分、任务数、时间使用 `font-variant-numeric: tabular-nums`。
- **移除 `studio-optics.css:57-63` 的全局 `font-weight:500 !important`**；h1/h2 回到 600，h3 600，正文 400，导航 500。
- 不使用全大写英文标签；不额外加“eyebrow”小标题。

---

## 5. 空间、表面与层级

### 5.1 间距与圆角

- 4px 基础网格；常用 8 / 12 / 16 / 24 / 32 / 48。
- 控件高 32（紧凑）/ 36（默认）/ 40（主操作）；触摸目标 ≥44。
- 圆角：控件 8、卡片 12、弹窗 16、输入区 20、胶囊 999。
- 页面左右留白 16–24；区块间距 24–32；卡片内边距 16–20。

### 5.2 表面层级

| 层级 | 材质 | 典型元素 | 阴影 |
|---|---|---|---|
| L0 画布 | 纯色 + 极淡环境光 | 主背景 | 无 |
| L1 外壳 | 近实色 `--surface-rail` + 1px 边线 | 顶栏、侧栏 | `--elev-1` |
| L2 卡片 | 实色 `--surface-card` + 1px 边线 | 内容卡、输入区 | `--elev-1` / `--elev-2` |
| L3 浮层 | 实色 `--surface-float` + 1px 边线 | 弹窗、Popover | `--elev-3` |
| 玻璃 | 一层 blur + 一道内高光 | 顶栏、侧栏、输入区、弹窗 | 同层级 |

阴影令牌：

```css
--elev-1: 0 1px 2px rgba(16,24,40,.05);
--elev-2: 0 8px 24px -12px rgba(16,24,40,.14);
--elev-3: 0 18px 48px -18px rgba(16,24,40,.22);
```

### 5.3 玻璃使用规则

- 玻璃只允许出现在四类表面：顶栏、侧栏、输入区、弹窗/Popover。
- 内容卡、表格、参数区、错误提示、费用区一律用实色底。
- 禁止嵌套 `backdrop-filter`；禁止给每张卡片单独建 SVG 滤镜。
- 玻璃内高光只保留一道 `inset 0 1px 0 rgba(255,255,255,.72)`，删除 8 层 `--bevel-shadow`。
- `prefers-reduced-transparency` 与 `forced-colors` 下退回实色。

### 5.4 背景环境光

```css
body::before {
  content: "";
  position: fixed;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(60rem 36rem at 12% -8%, rgba(194,102,46,.07), transparent 62%),
    radial-gradient(52rem 34rem at 92% 108%, rgba(31,95,138,.08), transparent 64%);
  z-index: 0;
}
```

只保留这一层；不再叠加多个流动光斑。点阵/噪点可选，透明度 ≤2%。

---

## 6. 组件规范

### 6.1 顶栏 `.topline`

- 高度 56，圆角 14，背景 `--surface-rail`（玻璃风格可 88% + blur 16px），1px `--line-1`，`--elev-1`。
- 左侧：菜单按钮 32×32，品牌球 30×30，品牌名 15/20 600 `--ink-1`。
- 中部：三段切换（新建任务 / 工作台 / 图片生成），高 32，选中为白色药丸 + 1px `--line-1` + `--ink-1`，未选中 `--ink-2`，图标 14px。
- 右侧材质切换（黑/灰/白 + 点阵开关）**保持现状，不重新设计**：不改尺寸、样式、交互与点阵外观；仅当周边顶栏调整导致边线/间距明显不协调时，允许做最小限度的边距适配，且需单独确认。
- 右侧其余元素：积分胶囊（`--warm` 圆点 + 等宽数字 + 12px “积分”）、通知图标 32×32。
- 窗口控制保持系统原生，不参与视觉系统。

### 6.2 侧栏 `.rail`

- 宽度 222（宽屏 218–252），圆角 14，背景 `--surface-rail`，1px `--line-1`，`--elev-1`。
- “新建任务”按钮：40 高，`--brand-soft` 底 + `--brand` 文字 + 1px `color-mix(in srgb, var(--brand) 22%, transparent)` 边线，圆角 10，图标 16；用 tonal 而不是实心，避免和输入区发送键抢“唯一实心主操作”。
- 导航项：38 高，13/20 500，图标 16，间距 10，圆角 9；默认 `--ink-2`；悬停 `--surface-card` + `--ink-1`；选中 `--surface-card` + `--ink-1` + 2px `--warm` 左标（`::before` 或 `box-shadow: inset 2px 0 0 var(--warm)`）。
- 选中图标用 `--warm`；未选中图标 `--ink-3`。
- 分区标题“任务记录”11/16 500 `--ink-3`；计数徽标 `--surface-sunken` + `--ink-3`，11/16。
- 空态“暂无任务”12/18 `--ink-3`，不加卡片。
- “查找功能”行：13/20 `--ink-2`，右侧 `kbd` 11px mono，`--surface-sunken` 底。
- 底部账户卡：白色，圆角 12，1px `--line-1`，头像 32×32 `--warm-soft` 底 + `--warm-ink` 首字，姓名 13/20 500，角色 12/16 `--ink-3`，chevron `--ink-3`。

### 6.3 首页 hero `.agent-heading`

- 容器宽 760–800，顶部留白 `clamp(40px, 10vh, 120px)`。
- 品牌球 56×56：白色玻璃盘 + 橙蓝双色折射环；全页唯一高光。
- H1 32/40 600 `--ink-1`（≥1440 可到 36/44）；副标题 14/22 400 `--ink-2`。
- 背后 `radial-gradient(24rem 16rem at 50% 20%, rgba(194,102,46,.06), transparent 70%)`，只此一层。
- 不加英文 eyebrow、不加编号、不加装饰性标签。

### 6.4 快捷胶囊 `.skill-pill`

- 高 34，内边距 7/12，圆角 999，背景 `--surface-card` 72%，1px `--line-1`，文字 13/20 500 `--ink-2`。
- 图标 15px，按 `data-category` 取分类色；标签保持中性。
- 悬停：背景 `--surface-card`，边线 `--line-2`，文字 `--ink-1`，图标加深，`translateY(-1px)`，120ms。
- 不做整块渐变、不做发光、不做彩色底。
- `live-agent-home.js:11-13` 的 `starters` 数组增加第 4 项分类，渲染为 `data-category`；无分类时退回 `--ink-3`。

### 6.5 输入区 `.agent-composer`

- 宽 100%，最大 800，圆角 20，背景 `--surface-card`（玻璃风格 90% + blur 20px），1px `--line-1`，`--elev-2`。
- 文本域 15/22，最小高 56，占位符 `--ink-muted`。
- 聚焦：边框 `--brand` 45%，外环 `0 0 0 3px var(--focus-ring)`，`--elev-3`；不再整块发光。
- 工具栏：附件 32×32 `--surface-sunken` 底 + `--ink-2` 图标；“强化提示词”文字按钮 + `--ai` 图标 + `--ink-2` 文字；模型选择器 32 高中性胶囊 + 状态点（`--ok`/`--warn`/`--ink-muted`）+ 12px 文字；发送键 36×36 圆形 `--action-strong` 填充 + `--on-action-strong` 箭头（玻璃为日光蓝，商务为黑），禁用 `--surface-sunken` + `--ink-muted`。
- 输入区是全屏唯一“实心主操作”的所在；同一屏不再出现第二个实心主按钮。

### 6.6 建议卡 `.suggest-card`

- 两列，间距 12，高 52，圆角 12，背景 `--surface-card` 70%，1px `--line-1`，内边距 12/14。
- 左侧 2px 分类色细条（`--cat-*` 60%），标题 14/22 500 `--ink-1`，箭头 14px `--ink-3`。
- 悬停：边线 `--line-2`，箭头 `--brand`，背景 `--surface-card`。
- 不与输入区抢玻璃高光；不使用大圆角 18/26。

### 6.7 对话消息

- 用户消息：`--brand-soft` 底 + `--ink-1` 文字，圆角 14/14/4/14；不再用整块 `--brand` 填充。
- 助手消息：无底色，`--ink-1` 正文；作者名 12/18 `--ink-3`。
- 结果链接：`--surface-card` + 1px `--line-1` + 圆角 10；悬停边线 `--line-2`。
- 状态文字 `--ink-3`；错误 `--danger`；生成中 `--ai`。

### 6.8 表单、表格、状态

- 输入框 36 高，`--surface-sunken` 底（商务风格 `--surface-card`），1px `--line-1`，圆角 8，聚焦 `--brand` 环。
- 表头 `--surface-sunken`，12/18 500 `--ink-3`；行高 44，分隔线 `--line-soft`。
- 状态标签：`--ok-soft`/`--ok`、`--warn-soft`/`--warn`、`--danger-soft`/`--danger`、`--info-soft`/`--info`；必须带文字或图标，不能只靠颜色。
- 金额/积分用 `--warm-ink` 或 `--ink-1` + tabular-nums；不要用品牌蓝表示金额。

### 6.9 弹层、Toast

- 弹窗：`--surface-float`，圆角 16，1px `--line-1`，`--elev-3`；遮罩 `rgba(16,24,40,.32)`。
- 标题 16/24 600，正文 14/22，底部按钮 36 高。
- Toast：`--surface-float` + 1px `--line-1` + `--elev-3`；成功 `--ok` 图标、错误 `--danger` 图标；错误不自动消失。

### 6.10 商家后台

- 首次打开沿用工作台默认玻璃风格，已有用户继续使用自己的风格与材质偏好。商务风格使用同一套语义令牌。
- 密度高于工作台：控件 32–36，正文 13–14，表头 12。
- KPI 数字 28/36 600 tabular；趋势色只用语义色，不用品牌色。
- 侧栏、顶栏、表格、弹窗与工作台保持同一套表面层级。
- 保留 `studio-pro.css` 的 `--pro-*` 作为内部别名，最终映射到语义令牌，避免一次性重写。

---

## 7. 页面应用

### 7.1 首页

- 背景：`--surface-canvas` + 一层环境光 + 可选 1.5% 点阵。
- 顶栏、侧栏、hero、胶囊、输入区、建议卡按第 6 节。
- 空白区域不再“死灰”：环境光让左上偏暖、右下偏冷，像影棚背景纸。
- 不新增内容卡片；不为了填满而堆功能。

### 7.2 工作台

- 页面标题 24/32 600 `--ink-1`；区域标题 18/26 600。
- 内容卡 `--surface-card` + 1px `--line-1` + `--elev-1`，不再整卡玻璃。
- KPI 数字 28/36 600 tabular；说明 12/18 `--ink-3`。
- 主操作每屏一个 `--action-strong` 填充按钮（玻璃为日光蓝，商务为黑）；次操作 `--surface-card` + 1px 边线。

### 7.3 图片/视频生产

- 预览台背景使用专用中性令牌 `--surface-preview`（浅色 `#E9ECEF` / 雾灰 `#2A2F36` / 黑曜 `#15181D`），可切换透明棋盘；不用品牌色染色。
- 参数区白底、12px 标签、36px 控件；费用/积分用 `--warm-ink`。
- 生成按钮 `--action-strong`；取消/删除用 `--danger` 文字按钮，不用主色。
- 任务状态用语义色 + 文字，不用彩色边框区分原图/参考图/成品/选用。

### 7.4 任务、知识、素材

- 列表/表格按 6.8；空态用 `--ink-3` 说明 + 一个主操作。
- 分类图标用 `--cat-*`；标签用 12px 中性底 + 分类色文字。
- 素材缩略图容器中性底，避免色偏。

### 7.5 商家后台

- 按 6.10；总览、成员、模型、用量、资源、反馈、设置全部走同一套令牌。
- 图表分类色取 `--cat-*` 的深色变体，按固定顺序分配，不随机。

---

## 8. 动效

- 时长：悬停 120ms、聚焦 160ms、弹层 180ms、页面切换 240ms。
- 缓动：`cubic-bezier(.2,.8,.2,1)`；按压 `scale(.985)`。
- 入场：每页只保留一次编排（品牌球 → 标题 → 输入区，40ms 错峰淡入上移）；不做每卡 fade-up。
- 生成中：输入区边缘 1.6s 暖色微光扫过，完成即停；不用常驻发光。
- 尊重 `prefers-reduced-motion`：关闭位移与扫光，只保留透明度变化。
- 不新增常驻 `requestAnimationFrame`；现有 `dot-matrix-switch.js` 按性能计划收敛。

---

## 9. 无障碍与性能约束

### 9.1 无障碍

- 正文/次级/三级文字 ≥4.5:1；大字 ≥3:1；图标/焦点 ≥3:1。
- 焦点环：2px `--brand` + 2px offset；玻璃与实色底都必须可见。
- 状态不能只靠颜色：加文字或图标。
- 键盘：Tab 顺序跟视觉顺序；弹窗锁焦；Esc 关闭非破坏性弹层。
- `prefers-reduced-transparency`、`prefers-contrast`、`forced-colors` 下退回实色、去掉 blur。
- 触摸目标 ≥44×44（视觉尺寸可 36，用 padding 扩大）。

### 9.2 性能

- 玻璃只保留四类表面；删除内容卡上的 `backdrop-filter`。
- 不新增嵌套 `backdrop-filter`；不新增 SVG 滤镜。
- 不新增常驻 rAF；动画必须有停止条件。
- 颜色全部走 CSS 变量，不在运行时做颜色计算。
- 新增令牌文件目标 ≤6KB（未压缩）。

---

## 10. 令牌架构与文件映射

### 10.1 单一真源

新增 `前端设计审查/studio-design-tokens.css`，作为唯一语义令牌源：

```css
:root[data-material="white"] { /* 玻璃/银白 */ }
:root[data-material="gray"]  { /* 玻璃/雾灰 */ }
:root:is([data-material="dark"], [data-material="black"]) { /* 玻璃/黑曜 */ }
:root[data-style="pro"][data-material="white"] { /* 商务/白 */ }
:root[data-style="pro"][data-material="gray"]  { /* 商务/雾灰 */ }
:root[data-style="pro"]:is([data-material="dark"], [data-material="black"]) { /* 商务/黑曜 */ }
```

同一文件把旧令牌映射到语义令牌，避免一次性重写 30 多个样式表：

```css
:root[data-material="white"] {
  --bg: var(--surface-canvas);
  --panel: var(--surface-card);
  --paper: var(--surface-card);
  --surface: var(--surface-card);
  --control: var(--surface-rail);
  --ink: var(--ink-1);
  --sub: var(--ink-2);
  --muted: var(--ink-3);
  --line: var(--line-1);
  --line-strong: var(--line-2);
  --accent: var(--brand);
  --action: var(--brand);
  --action-hover: var(--brand-hover);
  --action-ink: var(--on-brand);
  --selected-ink: var(--ink-1);
  --text-primary: var(--ink-1);
  --text-secondary: var(--ink-2);
  --text-tertiary: var(--ink-3);
  --text-muted: var(--ink-muted);
  --studio-accent: var(--brand);
  --studio-action: var(--brand);
  --studio-on-action: var(--on-brand);
  --studio-ink: var(--ink-1);
  --studio-secondary: var(--ink-2);
  --studio-canvas: var(--surface-canvas);
  --studio-solid: var(--surface-card);
  --studio-sheet: var(--surface-card);
  --studio-chrome: var(--surface-rail);
  --studio-field: var(--surface-sunken);
  --studio-overlay: var(--surface-float);
}
```

### 10.2 加载顺序

```text
themes.js（首帧前设置 data-*）
  ↓
themes.css / theme-palettes.css（原始色板）
  ↓
studio-design-tokens.css（语义令牌 + 旧令牌映射）
  ↓
studio-foundation.css / studio-optics.css / studio-pro.css（材质与排版）
  ↓
components.css / live.css / live-agent.css / liquid-*.css / workbench-layout.css（组件）
  ↓
ai.html 内联样式（只保留布局与少量页面级覆盖）
```

`studio-optics.css` 目前在内联样式之后加载（`ai.html:2777`），会覆盖文字令牌。本方案要求**直接修正 `studio-optics.css` 的令牌值**，而不是继续靠加载顺序打架。

### 10.3 文件改动清单

| 文件 | 改动 |
|---|---|
| `theme-palettes.css` | 把重复的 6 套色板收敛为 glass / noir 两套真实色板；新增分类色变量 |
| `themes.js` | 更新色板名称/描述；保持 2 套色板、3 档材质、2 种风格，不新增第三套风格 |
| `studio-design-tokens.css`（新增） | 语义令牌 + 旧令牌映射；按材质/风格分组 |
| `studio-optics.css` | 把 `--text-*` 改为引用 `--ink-1/--ink-2/--ink-3`，删除旧的 alpha 覆盖；删除标题 `500 !important`；把 8 层 bevel 收敛为 1 道内高光 + 2 层阴影；缩小玻璃表面列表 |
| `studio-pro.css` | 把 `--pro-*` 映射到语义令牌；新增 warm/ai/category；更新三档材质 |
| `studio-foundation.css` | 把 `#studio` 令牌映射到语义令牌；更新外壳表面 |
| `ai.html` | 内联令牌去字面量、改引用语义令牌；顶栏/侧栏/首页/输入区/建议卡按第 6 节调整；内联样式只留布局 |
| `live.css` / `live-agent.css` | 首页、对话、列表、表单的组件样式 |
| `liquid-glass.css` / `liquid-layout.css` | 玻璃表面、边框、阴影、背景环境光 |
| `components.css` / `workbench-layout.css` | 通用卡片、按钮、导航、布局 |
| `studio-admin.css` / `merchant.css` | 商家后台表面、表格、KPI、表单 |
| `live-agent-home.js` | `starters` 增加分类字段，输出 `data-category` |
| `backend/src/studio.js` | 登记 `studio-design-tokens.css`（`styles` 数组） |
| `backend/test/studio-resource-graph.test.js` | 如资源图断言需要，补新文件 |
| `dot-matrix-switch.js` / `dot-matrix-switch.css` | 视觉与交互保持现状；仅按既有性能计划做 rAF 收敛，不改变外观 |

### 10.4 旧令牌兼容

第一阶段不删除旧令牌，只做映射；组件按新令牌逐步迁移。旧令牌在第二阶段末尾统一清理，避免一次性改 30 多个文件导致回归面过大。

---

## 11. 实施阶段

| 阶段 | 内容 | 估算 | 交付判据 |
|---|---|---|---|
| P0 基线 | 跑 `backend` 测试；1366/1536/1920 × 浅/灰/黑 × glass/pro 截图；对比度脚本 | 1 人日 | 基线截图与对比度报告入库 |
| P1 令牌 + 外壳 + 首页 | 新增令牌文件；修正 optics/pro/foundation；顶栏、侧栏、hero、胶囊、输入区、建议卡 | 3–4 人日 | 首页三档材质 × 两风格截图通过；对比度 ≥4.5:1；眯眼测试通过 |
| P2 业务页 | 工作台、图片/视频、任务、知识、素材、表单/表格/状态 | 4–5 人日 | 各页截图通过；无新增字面量颜色 |
| P3 商家后台 | `--pro-*` 映射；总览、成员、模型、用量、资源、反馈、设置 | 2–3 人日 | 商务/浅灰黑三档通过；表格密度不变 |
| P4 清理 + 验收 | 删除旧令牌/死色；资源图测试；键盘/减弱动效/强制颜色；性能复核 | 2 人日 | 第 12 节全部通过 |

总计约 12–15 人日，与 `2026-12-01-前端UI性能与美观优化计划.md` 的 P2 估算同量级。

---

## 12. 验收标准

### 12.1 视觉

- 1366×768 / 1536×864 / 1920×1080 三档无横向滚动、无重叠、主操作在首屏内。
- 浅色/雾灰/黑曜 × glass/pro 六种组合文字可读、层级清晰、无嵌套模糊。
- 眯眼测试：1 秒内能认出品牌、当前导航、主操作、输入区。
- 同屏只有一个实心主按钮；橙色面积 ≤3%；功能色只出现在图标/细条/标签。
- 标题 600、正文 400、导航 500；不再出现“全页同一字重”。

### 12.2 可读性

- 正文/次级/三级文字 ≥4.5:1；图标/焦点 ≥3:1。
- 说明文字 ≥12px；9–11px 只用于数字角标。
- 玻璃底按渲染帧取色复核，偏差 <0.2 视为通过。

### 12.3 交互与无障碍

- Tab 顺序合理；焦点环在玻璃与实色底都可见。
- 弹窗锁焦；Esc 关闭；关闭还焦。
- `prefers-reduced-motion` 下无位移/扫光；`prefers-reduced-transparency` 下退回实色。
- 状态不只靠颜色。

### 12.4 工程

- `backend` 全量测试通过；资源图测试通过。
- 新增 CSS 已登记 `backend/src/studio.js`。
- 空闲 rAF = 0；路由切换无新增长任务 >50ms。
- 新组件代码中不出现一次性 hex（统一走语义令牌）。
- 不新增嵌套 `backdrop-filter`。

---

## 13. 风险与回滚

| 风险 | 说明 | 处置 |
|---|---|---|
| 层叠冲突 | `studio-optics.css` 有大量 `!important`，且加载晚于内联样式 | 先改值、再删 `!important`；每步截图对比；不一次性重排全部样式 |
| 玻璃签名被削弱 | 玻璃是本项目卖点 | 只收敛“作用面与层数”，保留顶栏/侧栏/输入区/弹窗的玻璃质感 |
| 橙色过量 | 橙色在电商语境容易读成促销 | 严格 3% 预算；只用于品牌球、选中左标、积分点、生成中；删除/危险禁用橙 |
| 深色模式暖光过亮 | 橙色在深底上更跳 | 深色用 `#E0925C` 而非高饱和橙；降低光晕透明度 |
| 商家后台密度变化 | 后台表格密集，圆角/间距放大会降低效率 | 后台使用独立密度令牌（控件 32–36、行高 40–44），颜色共享、尺寸不共享 |
| 资源图测试失败 | 新增 CSS 未登记会 404 | 在 `backend/src/studio.js:5` 的 `styles` 数组登记，并跑 `studio-resource-graph.test.js` |
| 回滚 | 视觉改动面大 | 新令牌文件可整体移除；旧令牌保留到 P4；按阶段提交，每阶段可独立回滚 |

---

## 14. 不做什么

- 不新增第三套界面风格；只丰富 `glass` 与 `pro`。
- 不换框架、不重写路由、不改信息架构。
- 不新增外部字体请求。
- 不做插画系统、不做图标重绘、不做营销页。
- 不为了填满首页空白而新增功能卡片。
- 不把橙色用于删除、错误、危险操作。
- 不继续用“到处大圆角 + 到处玻璃”制造层级。
- 不改顶栏的黑/灰/白材质切换（含点阵开关）——视觉、尺寸、交互全部保持现状。

---

## 附录 A：令牌总表（实现时逐项勾兑）

```css
/* 玻璃 / 银白 */
--surface-canvas:#EDEFF2; --surface-rail:#F5F6F8; --surface-card:#FFFFFF;
--surface-float:#FFFFFF; --surface-sunken:#E4E7EC; --surface-preview:#E9ECEF;
--ink-1:#18202B; --ink-2:#46515F; --ink-3:#5E6875; --ink-muted:#7A8492;
--line-1:#D9DEE5; --line-2:#BFC7D2;
--brand:#1F5F8A; --brand-hover:#174A6D; --brand-soft:#E8F0F6; --on-brand:#FFFFFF;
--action-strong:#1F5F8A; --on-action-strong:#FFFFFF;
--warm:#C2662E; --warm-ink:#A95422; --warm-soft:#FBF1EA;
--ai:#2E7D8C; --ai-ink:#266873; --ai-soft:#E8F4F5;
--ok:#2B7354; --ok-soft:#E9F4EF; --warn:#8F5A16; --warn-soft:#FBF2E3;
--danger:#B3402E; --danger-soft:#FBEDEA; --info:#2E6F8E; --info-soft:#E9F2F7;
--cat-image:#2E7D8C; --cat-video:#6B5B95; --cat-product:#1F5F8A;
--cat-copy:#9C6218; --cat-task:#5B7A6B; --cat-knowledge:#6F6A8A; --cat-data:#4F6D8A;
--elev-1:0 1px 2px rgba(16,24,40,.05);
--elev-2:0 8px 24px -12px rgba(16,24,40,.14);
--elev-3:0 18px 48px -18px rgba(16,24,40,.22);
--r-control:8px; --r-card:12px; --r-dialog:16px; --r-composer:20px;
```

```css
/* 商务 / 白 */
--surface-canvas:#F3F3F4; --surface-rail:#FBFBFB; --surface-card:#FFFFFF;
--surface-float:#FFFFFF; --surface-sunken:#F0F1F3; --surface-preview:#E9ECEF;
--ink-1:#17191D; --ink-2:#525A65; --ink-3:#626A76; --ink-muted:#8A919C;
--line-1:#D5DAE2; --line-2:#B9C0CB;
--brand:#1F63D6; --brand-hover:#1A55B8; --brand-soft:#EAF1FC; --on-brand:#FFFFFF;
--action-strong:#17191D; --on-action-strong:#FFFFFF;
--warm:#C2662E; --warm-ink:#A95422; --warm-soft:#FBF1EA;
--ai:#2E7D8C; --ai-ink:#266873; --ai-soft:#E8F4F5;
--ok:#1A7F37; --ok-soft:#E9F4EF; --warn:#8A5C00; --warn-soft:#FBF2E3;
--danger:#CF222E; --danger-soft:#FBEDEA; --info:#2E6F8E; --info-soft:#E9F2F7;
```

雾灰/黑曜按第 3.3–3.5 节替换表面与文字，品牌色沿用 `#6AA8FF` / `#4D9FFF`（商务）与 `#8CB8DC` / `#6FA8D6`（玻璃）。

## 附录 B：组件检查清单

- [ ] 顶栏只有一个品牌高光；黑/灰/白材质切换（含点阵开关）保持现状；积分点用暖色。
- [ ] 侧栏选中项有 2px 暖色左标；没有第二个实心主按钮。
- [ ] 首页 hero 标题 600；副标题 `--ink-2`；背景只有一层环境光。
- [ ] 快捷胶囊图标有分类色，表面保持中性；无整块渐变。
- [ ] 输入区是白色最强表面；发送键是唯一实心主操作；聚焦环可见。
- [ ] 建议卡左侧 2px 分类条；不与输入区抢高光。
- [ ] 内容卡是实色，不是玻璃；没有嵌套 blur。
- [ ] 表格/表单/状态使用语义色 + 文字，不只靠颜色。
- [ ] 深色模式暖光不刺眼；浅色模式不是纯白一片。
- [ ] 1366/1536/1920 三档截图通过；对比度报告通过；资源图测试通过。
