# 「商务」界面风格实施计划

> 按任务顺序执行，每项完成后跑对应验证再进入下一项。

**目标：** 在现有「玻璃」风格之外新增一套「商务」风格。用户在外观设置中切换，布局、字体和字号保持不变。

**做法：** 根节点加 `data-style="pro"`，新增的样式文件最后加载，只覆盖颜色、边线、阴影、圆角、背景和动效。玻璃风格的样式文件基本不改。
风格选择和现有主题一样，按成员保存在服务端 `/v1/settings` 的 `studioStyle` 字段，本机 localStorage 同时缓存，使页面在首帧之前就应用风格。

**技术栈：** 原生 CSS（cascade layers、`:is()`、`color-mix()`）、原生 JS 模块、Fastify 偏好校验、Node test runner、Playwright 浏览器用例。

**设计依据：** 对话中确认的视觉语言，色值见下方「全局约束」。

## 全局约束

- 默认风格仍是 `glass`。`studioStyle` 只接受 `glass` 和 `pro` 两个值。
- 三档色值（底色 / 顶栏侧栏 / 卡片 / 弹窗 / 文字基色 / 强调色）：
  - 白档：`#F3F3F4` / `#FBFBFB` / `#FFFFFF` / `#FFFFFF` / `#0D0D0D` / `#1F63D6`
  - 灰档：`#26272A` / `#2C2D30` / `#313236` / `#38393D` / `#F3F3F3` / `#6AA8FF`
  - 黑档：`#121212` / `#181818` / `#1C1C1C` / `#232323` / `#F5F5F5` / `#4D9FFF`
- 文字三级（基色透明度）：白档 92% / 68% / 60%，灰档 92% / 70% / 62%，黑档 92% / 68% / 56%。任何底色上都不低于 4.5:1。
- 边线 1px，取文字基色的 9%。悬停叠 4%，选中叠 6%，按下叠 8%。
- 圆角：卡片和面板 12px，按钮和输入框 8px，输入框整体 14px，药丸形保持全圆。
- 主按钮和开关打开态用文字基色。强调色只用于焦点环、链接、进度和选区。
- 状态色：白档 成功 `#1A7F37` / 警告 `#8A5C00` / 错误 `#CF222E`；灰档和黑档 `#3FB950` / `#D29922` / `#FF7B72`。
- 动效只保留 120–180ms 的颜色和透明度过渡。页面切换 150ms 淡入。没有循环动画、背景模糊、渐变、颗粒和发光。
- 布局不变：同一页面在两种风格下，所有可见元素的位置和尺寸一致。

## 任务

### 1. 服务端保存风格

- 修改 `backend/src/support.js`：`preferenceSchema` 增加 `studioStyle: choice('glass', 'pro')`。
- 测试 `backend/test/studio.test.js`：设置读写包含 `studioStyle`，非法值返回 400。
- 验证：`node --test test/studio.test.js`。

### 2. 前端切换与持久化

- `前端设计审查/themes.js`：读写 `studioStyle`，首帧前写入 `data-style`。外观对话框增加「界面风格」，「材质」弹层增加同一切换。商务风格下隐藏只对玻璃生效的调节项。跨标签页同步。
- `前端设计审查/studio-appearance.js`：新增 `style` 分组，派发 `studio-style` 事件后写回 `/v1/settings`。
- 商务风格下停掉玻璃专属计算：`live-spatial.js`（WebGL 背景）、`liquid-glass.js` 与 `liquid-glass.ts`（鼠标光斑）、`glass.js`（折射滤镜）、`dot-matrix-switch.js`（点阵开关绘制）、`theme-motion.js`（模式切换飞行动画）。
- 验证：浏览器中切换两种风格，刷新后保持；首帧不闪；WebGL 和点阵开关的 rAF 在商务风格下为 0。

### 3. 商务风格样式

- 新增 `studio-pro.css`（令牌与全局规则）、`studio-pro-shell.css`（顶栏、侧栏、Logo、黑灰白开关、弹层与对话框）、`studio-pro-content.css`（卡片、按钮、表单、输入框、工作台首页与业务页）、`studio-pro-merchant.css`（商家后台与管理控制台）。每个文件不超过 400 行。
- 在 `ai.html` 与 `商家管理后台.html` 的最后一个样式之后引入，在 `backend/src/studio.js` 的公开资源清单中登记。
- 验证：逐页计算样式审计，确认商务风格下没有背景模糊、渐变表面、文字阴影和循环动画。三档各截图检查观感与对比度。

### 4. 验收用例与回归

- 新增 `backend/test/studio-style-browser.test.js`：
  - 两种风格下主要页面布局一致；
  - 商务风格没有玻璃效果和动画循环；
  - 切换后刷新保持，并写回服务端。
- 验证：`FAI_TEST_PLAYWRIGHT_PATH=… node --test test/studio-style-browser.test.js`，再跑后端全量，与基线对比。
