# 影棚双色温视觉系统实施计划

实施记录已归档。任务 1–12 在已交付测试版的代码上完成，兼容入口和材质开关沿用实装版本。应用版本为 `694207f`，测试结果、前后截图和实际取色见[视觉验收记录](../../studio-ui-review/2026-12-03-studio-light/README.md)。下文保留审定时的步骤与示例。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改信息架构、不新增第三套风格、不动顶栏黑/灰/白材质切换的前提下，把工作台与商家后台从单一冷灰蓝升级为「冷中性底 + 日光蓝行动 + 钨丝橙品牌 + 功能色图标」的耐看视觉系统。

**Architecture:** 新增 `studio-design-tokens.css` 作为唯一语义令牌源，按 `data-style` × `data-material` 六种组合定义表面、文字、品牌、语义与分类色；同文件把旧令牌映射到语义令牌，组件 CSS 逐步消费新令牌。`studio-optics.css`、`studio-pro.css`、`studio-foundation.css` 只保留材质与排版职责，不再用低对比 alpha 覆盖文字。视觉行为由静态令牌/对比度测试和 Playwright 计算样式测试共同守住。

**Tech Stack:** 静态 HTML + CSS + 原生 ES modules；后端 Node 24 `node --test`；Fastify `inject` 资源图测试；Playwright（`FAI_TEST_PLAYWRIGHT_PATH`）浏览器测试。

**Spec:** `docs/superpowers/specs/2026-12-02-visual-system-design.md`

---

## Global Constraints

- 顶栏黑/灰/白材质切换（含点阵开关）**保持现状**：不改视觉、尺寸、交互；不修改 `dot-matrix-switch.css` / `dot-matrix-switch.js` 的任何样式或行为。
- 只丰富 `glass` 与 `pro` 两套风格；不新增第三套风格。
- 不新增外部字体请求。
- 正文/次级/三级文字 ≥ 4.5:1；图标/焦点 ≥ 3:1；玻璃底按渲染帧取色复核。
- 橙色面积 ≤ 3%；同屏只有一个实心主按钮。
- 不新增嵌套 `backdrop-filter`；玻璃只保留顶栏、侧栏、输入区、弹窗四类表面。
- 所有新增 CSS/JS 必须登记到 `backend/src/studio.js` 的 `styles` / `scripts` 数组，并通过 `backend/test/studio-resource-graph.test.js`。
- 新组件代码不写一次性 hex；统一走语义令牌。占位符/禁用态才允许 `--ink-muted`。
- 文件行数遵守 `AGENTS.md`：UI 组件 ≤400 行，其他 JS ≤300 行；超限先拆。
- 测试里修改 `process.env` 必须恢复原值（`t.after`）。

## File Structure

**新增**

| 文件 | 职责 |
|---|---|
| `前端设计审查/studio-design-tokens.css` | 唯一语义令牌源：六种组合 + 旧令牌映射 |
| `backend/test/ui-visual-tokens.test.js` | 令牌完整性、值、对比度、禁改项静态测试 |
| `backend/test/visual-system-browser.test.js` | 首页/外壳/工作台/商家后台计算样式与截图 |

**修改**

| 文件 | 职责 |
|---|---|
| `backend/src/studio.js:5` | 登记 `studio-design-tokens.css` |
| `前端设计审查/ai.html:2776` | 在 `studio-admin.css` 前引入令牌文件 |
| `前端设计审查/商家管理后台.html:12` | 在 `themes.css` 后引入令牌文件 |
| `前端设计审查/studio-optics.css` | 删除低对比文字覆盖、标题 500 `!important`、8 层 bevel；缩小玻璃表面 |
| `前端设计审查/studio-pro.css` | `--pro-*` 映射到语义令牌；新增 warm/ai/category |
| `前端设计审查/studio-foundation.css` | `#studio` 令牌映射；环境光 wallpaper |
| `前端设计审查/theme-palettes.css` | 收敛重复色板；补分类色 |
| `前端设计审查/themes.js` | 色板名称/描述；保持 2 套色板 |
| `前端设计审查/live-agent.css` | hero、胶囊、输入区、建议卡、账户卡 |
| `前端设计审查/live-agent-home.js` | 快捷入口 `data-category` |
| `前端设计审查/live.css`、`components.css`、`workbench-layout.css`、`liquid-glass.css`、`liquid-layout.css` | 外壳、卡片、表单、表格、状态、环境光 |
| `前端设计审查/image-generation/style.css`、`live-video-*.css`、`scene-desk.css`、`media-skills.css` | 图片/视频预览与参数区 |
| `前端设计审查/knowledge-center.css`、`library-directory.css` | 知识/素材卡片与空态 |
| `前端设计审查/studio-admin.css`、`merchant.css`、`studio-pro-shell.css`、`studio-pro-content.css` | 商家后台表面、表格、KPI、表单 |

---

## Task 1: 令牌契约 + 玻璃/银白基础

**Files:**
- Create: `backend/test/ui-visual-tokens.test.js`
- Create: `前端设计审查/studio-design-tokens.css`
- Modify: `backend/src/studio.js:5`
- Modify: `前端设计审查/ai.html:2776`

**Interfaces:**
- Produces: `--surface-canvas`、`--surface-rail`、`--surface-card`、`--surface-float`、`--surface-sunken`、`--surface-preview`、`--ink-1..3`、`--ink-muted`、`--line-1..2`、`--brand*`、`--action-strong`、`--on-action-strong`、`--warm*`、`--ai*`、`--ok/warn/danger/info*`、`--cat-*`、`--elev-1..3`、`--r-control/card/dialog/composer`。
- Consumes: 无。

- [ ] **Step 1: 写失败测试**

Create `backend/test/ui-visual-tokens.test.js`:

```js
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../../前端设计审查/', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');

function rule(css, selector) {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, 'missing selector ' + selector);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(open + 1, i);
  }
  throw new Error('unclosed selector ' + selector);
}

function tokens(text) {
  const map = new Map();
  for (const match of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map.set(match[1], match[2].trim());
  return map;
}

function linear(value) {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const [r, g, b] = hex.replace('#', '').match(/../g).map(pair => linear(parseInt(pair, 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [bright, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (bright + 0.05) / (dark + 0.05);
}

const required = [
  '--surface-canvas', '--surface-rail', '--surface-card', '--surface-float', '--surface-sunken', '--surface-preview',
  '--ink-1', '--ink-2', '--ink-3', '--ink-muted', '--line-1', '--line-2',
  '--brand', '--brand-hover', '--brand-soft', '--on-brand', '--action-strong', '--on-action-strong',
  '--warm', '--warm-ink', '--warm-soft', '--ai', '--ai-ink', '--ai-soft',
  '--ok', '--ok-soft', '--warn', '--warn-soft', '--danger', '--danger-soft', '--info', '--info-soft',
  '--cat-image', '--cat-video', '--cat-product', '--cat-copy', '--cat-task', '--cat-knowledge', '--cat-data',
  '--elev-1', '--elev-2', '--elev-3', '--r-control', '--r-card', '--r-dialog', '--r-composer',
];

test('glass/white tokens are complete and readable', async () => {
  const css = await read('studio-design-tokens.css');
  const t = tokens(rule(css, ':root[data-style="glass"][data-material="white"]'));
  for (const name of required) assert.ok(t.has(name), 'missing ' + name);
  assert.equal(t.get('--surface-canvas'), '#EDEFF2');
  assert.equal(t.get('--ink-1'), '#18202B');
  assert.ok(contrast(t.get('--ink-2'), '#FFFFFF') >= 4.5, 'ink-2 on card');
  assert.ok(contrast(t.get('--ink-3'), '#EDEFF2') >= 4.5, 'ink-3 on canvas');
  assert.ok(contrast(t.get('--ok'), t.get('--ok-soft')) >= 4.5, 'ok on ok-soft');
  assert.ok(contrast(t.get('--cat-copy'), '#FFFFFF') >= 4.5, 'cat-copy on card');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
```

Expected: FAIL，`ENOENT` 或 `missing selector`，因为 `studio-design-tokens.css` 还不存在。

- [ ] **Step 3: 创建令牌文件（玻璃/银白 + 旧令牌映射）**

Create `前端设计审查/studio-design-tokens.css`:

```css
/* Studio Light semantic tokens. Single source of truth for glass/pro and light/gray/dark. */

:root[data-style="glass"][data-material="white"] {
  --surface-canvas: #EDEFF2;
  --surface-rail: #F5F6F8;
  --surface-card: #FFFFFF;
  --surface-float: #FFFFFF;
  --surface-sunken: #E4E7EC;
  --surface-preview: #E9ECEF;
  --surface-hover: rgba(24, 32, 43, .045);
  --surface-selected: #FFFFFF;

  --ink-1: #18202B;
  --ink-2: #46515F;
  --ink-3: #5E6875;
  --ink-muted: #7A8492;

  --line-1: #D9DEE5;
  --line-2: #BFC7D2;
  --line-soft: rgba(24, 32, 43, .06);

  --brand: #1F5F8A;
  --brand-hover: #174A6D;
  --brand-soft: #E8F0F6;
  --on-brand: #FFFFFF;
  --action-strong: #1F5F8A;
  --action-hover: #174A6D;
  --on-action-strong: #FFFFFF;

  --warm: #C2662E;
  --warm-ink: #A95422;
  --warm-soft: #FBF1EA;

  --ai: #2E7D8C;
  --ai-ink: #266873;
  --ai-soft: #E8F4F5;

  --ok: #2B7354;
  --ok-soft: #E9F4EF;
  --warn: #8F5A16;
  --warn-soft: #FBF2E3;
  --danger: #B3402E;
  --danger-soft: #FBEDEA;
  --info: #2E6F8E;
  --info-soft: #E9F2F7;

  --cat-image: #2E7D8C;
  --cat-video: #6B5B95;
  --cat-product: #1F5F8A;
  --cat-copy: #9C6218;
  --cat-task: #5B7A6B;
  --cat-knowledge: #6F6A8A;
  --cat-data: #4F6D8A;

  --elev-1: 0 1px 2px rgba(16, 24, 40, .05);
  --elev-2: 0 8px 24px -12px rgba(16, 24, 40, .14);
  --elev-3: 0 18px 48px -18px rgba(16, 24, 40, .22);

  --r-control: 8px;
  --r-card: 12px;
  --r-dialog: 16px;
  --r-composer: 20px;
}

/* Legacy aliases: let existing components inherit the new palette before they are migrated. */
:root[data-style="glass"],
:root[data-style="pro"] {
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
  --action: var(--action-strong);
  --action-ink: var(--on-action-strong);
  --selected-ink: var(--ink-1);
  --text-primary: var(--ink-1);
  --text-secondary: var(--ink-2);
  --text-tertiary: var(--ink-3);
  --text-muted: var(--ink-muted);
  --studio-accent: var(--brand);
  --studio-action: var(--action-strong);
  --studio-on-action: var(--on-action-strong);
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

- [ ] **Step 4: 注册并引入**

`backend/src/studio.js:5` 的 `styles` 数组开头加入 `'studio-design-tokens.css'`：

```js
const styles = ['studio-design-tokens.css', 'studio-optics.css', 'studio-admin.css', /* … 其余不变 */];
```

`前端设计审查/ai.html:2776`，在 `<link rel="stylesheet" href="/studio/studio-admin.css">` 之前加入：

```html
<link rel="stylesheet" href="/studio/studio-design-tokens.css">
```

- [ ] **Step 5: 运行测试**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: 两个测试都 PASS。资源图测试会确认 `/studio/studio-design-tokens.css` 返回 200。

- [ ] **Step 6: 提交**

```bash
git add backend/test/ui-visual-tokens.test.js backend/src/studio.js 前端设计审查/studio-design-tokens.css 前端设计审查/ai.html
git commit -m "feat(visual): add semantic token foundation for studio light"
```

---

## Task 2: 六种组合 + 对比度矩阵

**Files:**
- Modify: `backend/test/ui-visual-tokens.test.js`
- Modify: `前端设计审查/studio-design-tokens.css`
- Modify: `前端设计审查/商家管理后台.html:12`

**Interfaces:**
- Consumes: Task 1 的令牌命名。
- Produces: 六种组合全部定义；`--action-strong` 在商务风格为黑色，玻璃风格为日光蓝。

- [ ] **Step 1: 扩展失败测试为六种组合**

在 `ui-visual-tokens.test.js` 末尾加入：

```js
const combos = [
  { name: 'glass/white', selector: ':root[data-style="glass"][data-material="white"]', ink: '#18202B', canvas: '#EDEFF2', card: '#FFFFFF', brand: '#1F5F8A' },
  { name: 'glass/gray', selector: ':root[data-style="glass"][data-material="gray"]', ink: '#F3F6FA', canvas: '#272C33', card: '#343B44', brand: '#8CB8DC' },
  { name: 'glass/black', selector: ':root[data-style="glass"]:is([data-material="dark"], [data-material="black"])', ink: '#F2F5F9', canvas: '#0E1116', card: '#1A1F27', brand: '#6FA8D6' },
  { name: 'pro/white', selector: ':root[data-style="pro"][data-material="white"]', ink: '#17191D', canvas: '#F3F3F4', card: '#FFFFFF', brand: '#1F63D6' },
  { name: 'pro/gray', selector: ':root[data-style="pro"][data-material="gray"]', ink: '#F3F3F3', canvas: '#26272A', card: '#313236', brand: '#6AA8FF' },
  { name: 'pro/black', selector: ':root[data-style="pro"]:is([data-material="dark"], [data-material="black"])', ink: '#F5F5F5', canvas: '#121212', card: '#1C1C1C', brand: '#4D9FFF' },
];

for (const combo of combos) {
  test(combo.name + ' tokens meet the contrast contract', async () => {
    const css = await read('studio-design-tokens.css');
    const t = tokens(rule(css, combo.selector));
    for (const name of required) assert.ok(t.has(name), combo.name + ' missing ' + name);
    assert.equal(t.get('--ink-1'), combo.ink);
    assert.equal(t.get('--surface-canvas'), combo.canvas);
    assert.equal(t.get('--surface-card'), combo.card);
    assert.equal(t.get('--brand'), combo.brand);
    assert.ok(contrast(t.get('--ink-1'), combo.card) >= 4.5, combo.name + ' ink-1 on card');
    assert.ok(contrast(t.get('--ink-2'), combo.card) >= 4.5, combo.name + ' ink-2 on card');
    assert.ok(contrast(t.get('--ink-3'), combo.canvas) >= 4.5, combo.name + ' ink-3 on canvas');
    assert.ok(contrast(t.get('--brand'), combo.card) >= 3, combo.name + ' brand on card');
  });
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: glass/gray、glass/black、pro/white、pro/gray、pro/black 五个用例 FAIL（`missing selector`）。

- [ ] **Step 3: 追加五个组合**

在 `studio-design-tokens.css` 的 `glass/white` 块之后、legacy aliases 之前追加：

```css
:root[data-style="glass"][data-material="gray"] {
  --surface-canvas: #272C33;
  --surface-rail: #2E343C;
  --surface-card: #343B44;
  --surface-float: #3A424C;
  --surface-sunken: #23282F;
  --surface-preview: #2A2F36;
  --surface-hover: rgba(255, 255, 255, .06);
  --surface-selected: #3A424C;
  --ink-1: #F3F6FA;
  --ink-2: #C9D2DD;
  --ink-3: #A6B1BF;
  --ink-muted: #8793A3;
  --line-1: rgba(255, 255, 255, .12);
  --line-2: rgba(255, 255, 255, .22);
  --line-soft: rgba(255, 255, 255, .08);
  --brand: #8CB8DC;
  --brand-hover: #A6C8E6;
  --brand-soft: rgba(140, 184, 220, .14);
  --on-brand: #101820;
  --action-strong: #8CB8DC;
  --action-hover: #A6C8E6;
  --on-action-strong: #101820;
  --warm: #E0925C;
  --warm-ink: #F0B285;
  --warm-soft: rgba(224, 146, 92, .14);
  --ai: #67B8C4;
  --ai-ink: #8ED0D9;
  --ai-soft: rgba(103, 184, 196, .14);
  --ok: #6FC49A; --ok-soft: rgba(111, 196, 154, .14);
  --warn: #E0B36A; --warn-soft: rgba(224, 179, 106, .14);
  --danger: #E58A7E; --danger-soft: rgba(229, 138, 126, .14);
  --info: #7FB8D6; --info-soft: rgba(127, 184, 214, .14);
  --cat-image: #67B8C4; --cat-video: #9A8BC4; --cat-product: #6FA8D6; --cat-copy: #D3A15C;
  --cat-task: #8FB3A1; --cat-knowledge: #A79BC4; --cat-data: #8FAECD;
  --elev-1: 0 1px 2px rgba(0, 0, 0, .24);
  --elev-2: 0 8px 24px -12px rgba(0, 0, 0, .38);
  --elev-3: 0 18px 48px -18px rgba(0, 0, 0, .5);
  --r-control: 8px; --r-card: 12px; --r-dialog: 16px; --r-composer: 20px;
}

:root[data-style="glass"]:is([data-material="dark"], [data-material="black"]) {
  --surface-canvas: #0E1116;
  --surface-rail: #151920;
  --surface-card: #1A1F27;
  --surface-float: #20262F;
  --surface-sunken: #0B0E12;
  --surface-preview: #15181D;
  --surface-hover: rgba(255, 255, 255, .055);
  --surface-selected: #20262F;
  --ink-1: #F2F5F9;
  --ink-2: #C3CBD6;
  --ink-3: #98A3B2;
  --ink-muted: #7C8795;
  --line-1: rgba(255, 255, 255, .10);
  --line-2: rgba(255, 255, 255, .18);
  --line-soft: rgba(255, 255, 255, .07);
  --brand: #6FA8D6;
  --brand-hover: #8DBFE6;
  --brand-soft: rgba(111, 168, 214, .14);
  --on-brand: #0B1016;
  --action-strong: #6FA8D6;
  --action-hover: #8DBFE6;
  --on-action-strong: #0B1016;
  --warm: #E0925C;
  --warm-ink: #F0B285;
  --warm-soft: rgba(224, 146, 92, .14);
  --ai: #67B8C4;
  --ai-ink: #8ED0D9;
  --ai-soft: rgba(103, 184, 196, .14);
  --ok: #6FC49A; --ok-soft: rgba(111, 196, 154, .14);
  --warn: #E0B36A; --warn-soft: rgba(224, 179, 106, .14);
  --danger: #E58A7E; --danger-soft: rgba(229, 138, 126, .14);
  --info: #7FB8D6; --info-soft: rgba(127, 184, 214, .14);
  --cat-image: #67B8C4; --cat-video: #9A8BC4; --cat-product: #6FA8D6; --cat-copy: #D3A15C;
  --cat-task: #8FB3A1; --cat-knowledge: #A79BC4; --cat-data: #8FAECD;
  --elev-1: 0 1px 2px rgba(0, 0, 0, .4);
  --elev-2: 0 8px 24px -12px rgba(0, 0, 0, .55);
  --elev-3: 0 18px 48px -18px rgba(0, 0, 0, .68);
  --r-control: 8px; --r-card: 12px; --r-dialog: 16px; --r-composer: 20px;
}

:root[data-style="pro"][data-material="white"] {
  --surface-canvas: #F3F3F4;
  --surface-rail: #FBFBFB;
  --surface-card: #FFFFFF;
  --surface-float: #FFFFFF;
  --surface-sunken: #F0F1F3;
  --surface-preview: #E9ECEF;
  --surface-hover: rgba(23, 25, 29, .04);
  --surface-selected: #FFFFFF;
  --ink-1: #17191D;
  --ink-2: #525A65;
  --ink-3: #626A76;
  --ink-muted: #8A919C;
  --line-1: #D5DAE2;
  --line-2: #B9C0CB;
  --line-soft: rgba(23, 25, 29, .06);
  --brand: #1F63D6;
  --brand-hover: #1A55B8;
  --brand-soft: #EAF1FC;
  --on-brand: #FFFFFF;
  --action-strong: #17191D;
  --action-hover: #2B2B2C;
  --on-action-strong: #FFFFFF;
  --warm: #C2662E;
  --warm-ink: #A95422;
  --warm-soft: #FBF1EA;
  --ai: #2E7D8C;
  --ai-ink: #266873;
  --ai-soft: #E8F4F5;
  --ok: #1A7F37; --ok-soft: #E9F4EF;
  --warn: #8A5C00; --warn-soft: #FBF2E3;
  --danger: #CF222E; --danger-soft: #FBEDEA;
  --info: #2E6F8E; --info-soft: #E9F2F7;
  --cat-image: #2E7D8C; --cat-video: #6B5B95; --cat-product: #1F5F8A; --cat-copy: #9C6218;
  --cat-task: #5B7A6B; --cat-knowledge: #6F6A8A; --cat-data: #4F6D8A;
  --elev-1: 0 1px 2px rgba(16, 24, 40, .05);
  --elev-2: 0 8px 24px -12px rgba(16, 24, 40, .14);
  --elev-3: 0 18px 48px -18px rgba(16, 24, 40, .22);
  --r-control: 8px; --r-card: 12px; --r-dialog: 16px; --r-composer: 20px;
}

:root[data-style="pro"][data-material="gray"] {
  --surface-canvas: #26272A;
  --surface-rail: #2C2D30;
  --surface-card: #313236;
  --surface-float: #38393D;
  --surface-sunken: #242528;
  --surface-preview: #2A2F36;
  --surface-hover: rgba(243, 243, 243, .05);
  --surface-selected: #38393D;
  --ink-1: #F3F3F3;
  --ink-2: #C9C9CC;
  --ink-3: #A6A6AB;
  --ink-muted: #85858C;
  --line-1: rgba(243, 243, 243, .12);
  --line-2: rgba(243, 243, 243, .22);
  --line-soft: rgba(243, 243, 243, .08);
  --brand: #6AA8FF;
  --brand-hover: #8CBCFF;
  --brand-soft: rgba(106, 168, 255, .14);
  --on-brand: #101216;
  --action-strong: #F3F3F3;
  --action-hover: #FFFFFF;
  --on-action-strong: #161618;
  --warm: #E0925C; --warm-ink: #F0B285; --warm-soft: rgba(224, 146, 92, .14);
  --ai: #67B8C4; --ai-ink: #8ED0D9; --ai-soft: rgba(103, 184, 196, .14);
  --ok: #6FC49A; --ok-soft: rgba(111, 196, 154, .14);
  --warn: #E0B36A; --warn-soft: rgba(224, 179, 106, .14);
  --danger: #E58A7E; --danger-soft: rgba(229, 138, 126, .14);
  --info: #7FB8D6; --info-soft: rgba(127, 184, 214, .14);
  --cat-image: #67B8C4; --cat-video: #9A8BC4; --cat-product: #6FA8D6; --cat-copy: #D3A15C;
  --cat-task: #8FB3A1; --cat-knowledge: #A79BC4; --cat-data: #8FAECD;
  --elev-1: 0 1px 2px rgba(0, 0, 0, .24);
  --elev-2: 0 8px 24px -12px rgba(0, 0, 0, .38);
  --elev-3: 0 18px 48px -18px rgba(0, 0, 0, .5);
  --r-control: 8px; --r-card: 12px; --r-dialog: 16px; --r-composer: 20px;
}

:root[data-style="pro"]:is([data-material="dark"], [data-material="black"]) {
  --surface-canvas: #121212;
  --surface-rail: #181818;
  --surface-card: #1C1C1C;
  --surface-float: #232323;
  --surface-sunken: #161616;
  --surface-preview: #15181D;
  --surface-hover: rgba(245, 245, 245, .05);
  --surface-selected: #232323;
  --ink-1: #F5F5F5;
  --ink-2: #CCCCCC;
  --ink-3: #A3A3A3;
  --ink-muted: #858585;
  --line-1: rgba(245, 245, 245, .12);
  --line-2: rgba(245, 245, 245, .22);
  --line-soft: rgba(245, 245, 245, .08);
  --brand: #4D9FFF;
  --brand-hover: #73B4FF;
  --brand-soft: rgba(77, 159, 255, .14);
  --on-brand: #0B1016;
  --action-strong: #F5F5F5;
  --action-hover: #FFFFFF;
  --on-action-strong: #141414;
  --warm: #E0925C; --warm-ink: #F0B285; --warm-soft: rgba(224, 146, 92, .14);
  --ai: #67B8C4; --ai-ink: #8ED0D9; --ai-soft: rgba(103, 184, 196, .14);
  --ok: #6FC49A; --ok-soft: rgba(111, 196, 154, .14);
  --warn: #E0B36A; --warn-soft: rgba(224, 179, 106, .14);
  --danger: #E58A7E; --danger-soft: rgba(229, 138, 126, .14);
  --info: #7FB8D6; --info-soft: rgba(127, 184, 214, .14);
  --cat-image: #67B8C4; --cat-video: #9A8BC4; --cat-product: #6FA8D6; --cat-copy: #D3A15C;
  --cat-task: #8FB3A1; --cat-knowledge: #A79BC4; --cat-data: #8FAECD;
  --elev-1: 0 1px 2px rgba(0, 0, 0, .4);
  --elev-2: 0 8px 24px -12px rgba(0, 0, 0, .55);
  --elev-3: 0 18px 48px -18px rgba(0, 0, 0, .68);
  --r-control: 8px; --r-card: 12px; --r-dialog: 16px; --r-composer: 20px;
}
```

- [ ] **Step 4: 商家后台引入令牌**

`前端设计审查/商家管理后台.html:12`，在 `themes.css` 之后加入：

```html
<link rel="stylesheet" href="/studio/studio-design-tokens.css">
```

- [ ] **Step 5: 运行测试**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: 7 个令牌用例全部 PASS；资源图 PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/ui-visual-tokens.test.js 前端设计审查/studio-design-tokens.css 前端设计审查/商家管理后台.html
git commit -m "feat(visual): define semantic tokens for every material and style"
```

---

## Task 3: 排版、材质与旧令牌迁移

**Files:**
- Modify: `backend/test/ui-visual-tokens.test.js`
- Modify: `前端设计审查/studio-optics.css`
- Modify: `前端设计审查/studio-pro.css`
- Modify: `前端设计审查/studio-foundation.css`

**Interfaces:**
- Consumes: Task 1–2 的语义令牌。
- Produces: `--pro-t1/--pro-t2/--pro-t3` 与 `--ink-*` 对齐；标题 600；玻璃 bevel 收敛为 1 道内高光 + 2 层阴影。

- [ ] **Step 1: 写失败测试**

在 `ui-visual-tokens.test.js` 末尾加入：

```js
test('optics stops overriding readable text and heading weight', async () => {
  const css = await read('studio-optics.css');
  assert.doesNotMatch(css, /--text-secondary:\s*rgba\(24,\s*36,\s*54,\s*0\.56\)/);
  assert.doesNotMatch(css, /--text-tertiary:\s*rgba\(28,\s*42,\s*62,\s*0\.40\)/);
  const heading = rule(css, 'h1, h2, h3, .brand-name');
  assert.doesNotMatch(heading, /font-weight:\s*500\s*!important/);
  const bevel = /--bevel-shadow:\s*([^;]+);/.exec(css);
  assert.ok(bevel, 'bevel-shadow token exists');
  assert.ok((bevel[1].match(/inset/g) || []).length <= 2, 'bevel-shadow has at most 2 inset layers');
});

test('pro tokens alias the semantic layer', async () => {
  const css = await read('studio-pro.css');
  assert.match(css, /--pro-t1:\s*var\(--ink-1\)/);
  assert.match(css, /--pro-t2:\s*var\(--ink-2\)/);
  assert.match(css, /--pro-t3:\s*var\(--ink-3\)/);
  assert.match(css, /--pro-accent:\s*var\(--brand\)/);
  assert.match(css, /--pro-primary:\s*var\(--action-strong\)/);
});

test('studio foundation consumes semantic tokens', async () => {
  const css = await read('studio-foundation.css');
  assert.match(css, /--studio-ink:\s*var\(--ink-1\)/);
  assert.match(css, /--studio-secondary:\s*var\(--ink-2\)/);
  assert.match(css, /--studio-canvas:\s*var\(--surface-canvas\)/);
  assert.match(css, /--studio-solid:\s*var\(--surface-card\)/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: 新增 3 个用例 FAIL。

- [ ] **Step 3: 修改 `studio-optics.css`**

1. 删除 `:root[data-material="white"]`、`gray`、`dark/black` 三块里的 `--ink/--sub/--muted/--text-primary/--text-secondary/--text-tertiary` 覆盖，改为：

```css
:root[data-material] {
  --ink: var(--ink-1);
  --sub: var(--ink-2);
  --muted: var(--ink-3);
  --text-primary: var(--ink-1);
  --text-secondary: var(--ink-2);
  --text-tertiary: var(--ink-3);
}
```

2. 把标题规则 `h1, h2, h3, .brand-name, …` 里的 `font-weight: 500 !important` 改为 `font-weight: 600 !important`（保留 `!important` 只用于对抗旧内联样式；Task 12 清理时再评估删除）。

3. 把三档材质的 `--bevel-shadow` 收敛为：

```css
:root[data-material="white"] {
  --bevel-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .72),
    0 1px 2px rgba(16, 24, 40, .05),
    0 8px 24px -12px rgba(16, 24, 40, .14);
}
:root[data-material="gray"] {
  --bevel-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .28),
    0 1px 2px rgba(0, 0, 0, .24),
    0 8px 24px -12px rgba(0, 0, 0, .38);
}
:root:is([data-material="dark"], [data-material="black"]) {
  --bevel-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .18),
    0 1px 2px rgba(0, 0, 0, .4),
    0 8px 24px -12px rgba(0, 0, 0, .55);
}
```

4. 从 `.titlebar, .sidebar, .glass-card, …` 的表面选择器列表里删除 `.glass-card`、`.card`、`.suggest-card`、`.commerce-stage`、`.commerce-copy`、`.upload-card`、`.screen-card`、`.silver-panel`；把列表改为：

```css
.titlebar,
.sidebar,
#studio .live-main > .live-panel,
#studio .live-grid > .live-panel,
.composer-box,
#studio #main form.composer-box,
#studio #main form.agent-composer,
.adm-panel,
.adm-kpi-card,
.admin-entry-card {
  background: var(--lg-surface) !important;
  border: 0 !important;
  box-shadow: var(--bevel-shadow) !important;
  backdrop-filter: blur(var(--blur, 28px)) saturate(var(--sat, 185%)) !important;
  -webkit-backdrop-filter: blur(var(--blur, 28px)) saturate(var(--sat, 185%)) !important;
  transition: box-shadow 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
```

> `.live-panel` 只保留在玻璃列表里当“大页面板”使用；普通内容卡在 Task 8 改成实色后，不会再被这里匹配到，因为 Task 8 的规则后加载且选择器更具体。若出现层叠冲突，以 Task 8 的实色规则为准。

- [ ] **Step 4: 修改 `studio-pro.css`**

在 `:root[data-style="pro"]` 令牌块之后加入映射：

```css
:root[data-style="pro"],
:root[data-style="pro"]#studio,
:root[data-style="pro"] :is(#studio, dialog, .ui-dialog, .studio-popover, .glass-overlay) {
  --pro-t1: var(--ink-1);
  --pro-t2: var(--ink-2);
  --pro-t3: var(--ink-3);
  --pro-accent: var(--brand);
  --pro-primary: var(--action-strong);
  --pro-primary-hover: var(--action-hover);
  --pro-on-primary: var(--on-action-strong);
  --pro-ok: var(--ok);
  --pro-warn: var(--warn);
  --pro-bad: var(--danger);
}
```

保留原有 `--pro-canvas/--pro-card/...` 表面值，避免一次性重写；Task 11 再把它们映射到 `--surface-*`。

- [ ] **Step 5: 修改 `studio-foundation.css`**

把 `#studio` 的硬编码令牌改为语义引用：

```css
#studio {
  --studio-canvas: var(--surface-canvas);
  --studio-solid: var(--surface-card);
  --studio-ink: var(--ink-1);
  --studio-secondary: var(--ink-2);
  --studio-accent: var(--brand);
  --studio-field: var(--surface-sunken);
  --studio-overlay: var(--surface-float);
  --line-strong: var(--line-2);
  --line: var(--line-1);
}
```

保留 `--glass-rgb`、`--studio-panel-shadow`、`--studio-panel-filter` 等材质令牌；只替换颜色来源。

- [ ] **Step 6: 运行测试**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: 全部 PASS。

- [ ] **Step 7: 提交**

```bash
git add backend/test/ui-visual-tokens.test.js 前端设计审查/studio-optics.css 前端设计审查/studio-pro.css 前端设计审查/studio-foundation.css
git commit -m "refactor(visual): move optics and pro styles onto semantic tokens"
```

---

## Task 4: 外壳（顶栏 + 侧栏），材质切换保持现状

**Files:**
- Create: `backend/test/visual-system-browser.test.js`
- Modify: `前端设计审查/ai.html`（`.titlebar/.topline`、`.sidebar/.rail`、`.nav-item/.navitem` 规则）
- Modify: `前端设计审查/workbench-layout.css`

**Interfaces:**
- Consumes: `--surface-rail`、`--surface-card`、`--ink-1/2/3`、`--warm`、`--line-1/2`、`--elev-1`。
- Produces: 外壳计算样式稳定；材质切换 DOM 与样式不变。

- [ ] **Step 1: 写失败测试**

Create `backend/test/visual-system-browser.test.js`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

const enabled = !!process.env.FAI_TEST_PLAYWRIGHT_PATH;

test('shell uses studio light surfaces and keeps the material switcher untouched', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '#chatStage');
  const shell = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const rail = document.querySelector('.rail, .sidebar');
    const active = document.querySelector('#nav .navitem[aria-current="page"], #nav .nav-item.active, #nav .navitem.active');
    return {
      canvas: root.getPropertyValue('--surface-canvas').trim(),
      railToken: root.getPropertyValue('--surface-rail').trim(),
      warm: root.getPropertyValue('--warm').trim(),
      railBackground: rail ? getComputedStyle(rail).backgroundColor : '',
      activeShadow: active ? getComputedStyle(active).boxShadow : '',
      switcher: !!document.querySelector('.dm-track'),
    };
  });
  assert.equal(shell.canvas, '#EDEFF2');
  assert.equal(shell.railToken, '#F5F6F8');
  assert.equal(shell.warm, '#C2662E');
  assert.ok(shell.railBackground !== 'rgba(0, 0, 0, 0)', 'sidebar has a solid surface');
  assert.match(shell.activeShadow, /rgb\(194, 102, 46\)/);
  assert.equal(shell.switcher, true, 'material switcher is still present');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
```

Expected: FAIL（侧栏背景透明或 active 没有暖色左标）。

- [ ] **Step 3: 修改外壳 CSS**

在 `前端设计审查/ai.html` 的内联 `<style>` **末尾追加**以下覆盖规则；不要删除现有布局规则，避免影响侧栏折叠、移动端抽屉等行为：

```css
:is(.titlebar, .topline),
:is(.sidebar, .rail) {
  background: var(--surface-rail);
  border: 1px solid var(--line-1);
  box-shadow: var(--elev-1);
  backdrop-filter: blur(16px) saturate(140%);
}

:is(.nav-item, .navitem) {
  min-height: 38px;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--ink-2);
  font-size: 13px;
  font-weight: 500;
}

:is(.nav-item, .navitem):hover {
  background: var(--surface-card);
  color: var(--ink-1);
}

:is(.nav-item, .navitem).active,
:is(.nav-item, .navitem)[aria-current="page"] {
  background: var(--surface-card);
  color: var(--ink-1);
  box-shadow: inset 2px 0 0 var(--warm), var(--elev-1);
}

:is(.nav-item, .navitem).active svg,
:is(.nav-item, .navitem)[aria-current="page"] svg {
  color: var(--warm);
}
```

在 `workbench-layout.css` 的 `.app-shell .rail` 规则中补：

```css
.app-shell .rail {
  background: var(--surface-rail);
  border: 1px solid var(--line-1);
}
```

- [ ] **Step 4: 添加材质切换守卫测试**

在 `ui-visual-tokens.test.js` 末尾加入：

```js
test('the material switcher files stay outside the new visual system', async () => {
  for (const file of ['dot-matrix-switch.css', 'dot-matrix-switch.js']) {
    const text = await read(file);
    for (const token of ['--warm', '--brand', '--action-strong', '--surface-', '--cat-']) {
      assert.ok(!text.includes(token), file + ' must not consume ' + token);
    }
  }
});
```

- [ ] **Step 5: 运行测试**

Run:

```powershell
cd backend
node --test test/ui-visual-tokens.test.js
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
node --test test/studio-resource-graph.test.js
```

Expected: 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/visual-system-browser.test.js backend/test/ui-visual-tokens.test.js 前端设计审查/ai.html 前端设计审查/workbench-layout.css
git commit -m "feat(visual): apply studio light surfaces to shell"
```

---

## Task 5: 首页 hero + 快捷胶囊分类色

**Files:**
- Modify: `backend/test/visual-system-browser.test.js`
- Modify: `前端设计审查/live-agent-home.js:11-13,73-74`
- Modify: `前端设计审查/live-agent.css`

**Interfaces:**
- Consumes: `--ink-1/2`、`--cat-*`、`--surface-card`、`--line-1`、`--warm`。
- Produces: `.skill-pill[data-category]`，分类值 `image/video/product/copy/task/knowledge/data`。

- [ ] **Step 1: 写失败测试**

在 `visual-system-browser.test.js` 追加：

```js
test('home hero and starter icons use the studio light hierarchy', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '#chatStage');
  const hero = await page.locator('#agent-title').evaluate(el => {
    const s = getComputedStyle(el);
    return { weight: s.fontWeight, size: parseFloat(s.fontSize), color: s.color };
  });
  assert.equal(hero.weight, '600');
  assert.ok(hero.size >= 32, 'hero is at least 32px');
  assert.equal(hero.color, 'rgb(24, 32, 43)');

  const pills = await page.locator('.agent-starters .skill-pill').evaluateAll(els => els.map(el => ({
    category: el.dataset.category,
    hasIcon: !!el.querySelector('svg'),
  })));
  assert.ok(pills.length >= 4, 'existing starters are preserved');
  assert.ok(pills.every(pill => pill.category && pill.hasIcon), 'every pill has a category and icon');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && $env:FAI_TEST_PLAYWRIGHT_PATH="<...>"; node --test test/visual-system-browser.test.js`

Expected: FAIL（hero 字重 650 或 `data-category` 缺失）。

- [ ] **Step 3: 给 starters 加分类**

`前端设计审查/live-agent-home.js:11-13` 改为：

```js
const starters = [
  ['查商品', '查看我的商品', 'products', 'product'],
  ['建拼多多草稿', '新建商品草稿', 'copywriting', 'copy'],
  ['做方形主图', '做方形主图', 'image', 'image'],
  ['看最近任务', '查看最近任务', 'tasks', 'task'],
];
```

`live-agent-home.js:73-74` 的渲染改为：

```js
layout.querySelector('.agent-starters').innerHTML = starters.map(([label, prompt, icon, category]) =>
  '<button class="skill-pill" type="button" data-category="' + h(category) + '" data-prompt="' + h(prompt) + '">' + studioIcon(icon) + label + '</button>').join('');
```

> 不改入口数量与文案；如果运行时页面还渲染「生成图片/生成视频」等其他入口，在同一数据源补同样的第 4 项分类。

- [ ] **Step 4: 调整 hero 与胶囊 CSS**

在 `前端设计审查/live-agent.css` 中改：

```css
.agent-heading h1 {
  font-size: clamp(32px, 3.1vw, 36px);
  line-height: 1.22;
  font-weight: 600;
  letter-spacing: -.03em;
  color: var(--ink-1);
}
.agent-heading p { color: var(--ink-2); font-size: 14px; line-height: 22px; }

.agent-starters .skill-pill {
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 34px; padding: 7px 12px;
  border: 1px solid var(--line-1);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface-card) 72%, transparent);
  color: var(--ink-2);
  font-size: 13px; font-weight: 500;
  transition: border-color 120ms, color 120ms, transform 120ms;
}
.agent-starters .skill-pill svg { width: 15px; height: 15px; color: var(--ink-3); }
.agent-starters .skill-pill[data-category="image"] svg { color: var(--cat-image); }
.agent-starters .skill-pill[data-category="video"] svg { color: var(--cat-video); }
.agent-starters .skill-pill[data-category="product"] svg { color: var(--cat-product); }
.agent-starters .skill-pill[data-category="copy"] svg { color: var(--cat-copy); }
.agent-starters .skill-pill[data-category="task"] svg { color: var(--cat-task); }
.agent-starters .skill-pill[data-category="knowledge"] svg { color: var(--cat-knowledge); }
.agent-starters .skill-pill[data-category="data"] svg { color: var(--cat-data); }
.agent-starters .skill-pill:hover {
  border-color: var(--line-2);
  color: var(--ink-1);
  transform: translateY(-1px);
}
```

- [ ] **Step 5: 运行测试**

Run:

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/visual-system-browser.test.js 前端设计审查/live-agent-home.js 前端设计审查/live-agent.css
git commit -m "feat(visual): add studio light hero and category-tinted starters"
```

---

## Task 6: 输入区、建议卡、账户卡

**Files:**
- Modify: `backend/test/visual-system-browser.test.js`
- Modify: `前端设计审查/live-agent.css`
- Modify: `前端设计审查/studio-optics.css`（composer 覆盖）
- Modify: `前端设计审查/ai.html`（账户卡、建议卡）

**Interfaces:**
- Consumes: `--surface-card`、`--surface-sunken`、`--action-strong`、`--on-action-strong`、`--warm-soft`、`--warm-ink`、`--r-composer`、`--elev-2/3`。
- Produces: 输入区是唯一实心主操作；建议卡 12px 圆角 + 2px 分类条。

- [ ] **Step 1: 写失败测试**

追加：

```js
test('composer and suggestions are the only raised surfaces', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '#chatStage');
  const composer = await page.locator('.agent-composer > .glow-body').evaluate(el => {
    const s = getComputedStyle(el);
    return { radius: parseFloat(s.borderRadius), background: s.backgroundColor };
  });
  assert.equal(composer.radius, 20);
  assert.notEqual(composer.background, 'rgba(0, 0, 0, 0)');

  const send = await page.locator('.agent-send').evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(send, 'rgb(31, 95, 138)');

  const card = await page.locator('.suggest-card').first().evaluate(el => {
    const s = getComputedStyle(el);
    return { radius: parseFloat(s.borderRadius), left: parseFloat(s.borderLeftWidth) };
  });
  assert.equal(card.radius, 12);
  assert.equal(card.left, 2);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && $env:FAI_TEST_PLAYWRIGHT_PATH="<...>"; node --test test/visual-system-browser.test.js`

Expected: FAIL（composer 半径 24/26，send 背景透明或灰色）。

- [ ] **Step 3: 修改 composer 覆盖规则**

`前端设计审查/studio-optics.css:284-299` 的 `.agent-composer.glass-glow-item > .glow-body` 规则改为：

```css
#studio #main .agent-home .agent-composer.glass-glow-item > .glow-body {
  background: color-mix(in srgb, var(--surface-card) 90%, transparent) !important;
  border: 1px solid var(--line-1) !important;
  border-radius: var(--r-composer) !important;
  box-shadow: var(--elev-2) !important;
  backdrop-filter: blur(20px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(20px) saturate(140%) !important;
}
```

把 `::before` 的 `--bevel-rim-grad` 双层描边改为单层内高光：

```css
#studio #main .agent-home .agent-composer.glass-glow-item > .glow-body::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .72);
  z-index: 4;
}
```

- [ ] **Step 4: 输入区与建议卡 CSS**

在 `live-agent.css` 追加：

```css
.agent-composer:focus-within > .glow-body {
  border-color: color-mix(in srgb, var(--brand) 45%, var(--line-1)) !important;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 22%, transparent), var(--elev-3) !important;
}
.agent-composer .agent-send {
  background: var(--action-strong);
  color: var(--on-action-strong);
  border-radius: 999px;
}
.agent-composer .agent-send:disabled {
  background: var(--surface-sunken);
  color: var(--ink-muted);
}
.suggest-card {
  border: 1px solid var(--line-1);
  border-left: 2px solid color-mix(in srgb, var(--cat-product) 60%, transparent);
  border-radius: var(--r-card);
  background: color-mix(in srgb, var(--surface-card) 70%, transparent);
}
.suggest-card:hover { border-color: var(--line-2); }
.suggest-card > span:last-child { color: var(--ink-3); }
.suggest-card:hover > span:last-child { color: var(--brand); }
```

账户卡在 `ai.html` 把 `.account-trigger` 改为：

```css
.account-trigger {
  background: var(--surface-card);
  border: 1px solid var(--line-1);
  border-radius: var(--r-card);
  box-shadow: var(--elev-1);
}
.account-avatar {
  background: var(--warm-soft);
  color: var(--warm-ink);
}
.account-name { color: var(--ink-1); font-size: 13px; font-weight: 500; }
.account-sub { color: var(--ink-3); font-size: 12px; }
```

- [ ] **Step 5: 运行测试**

Run:

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/visual-system-browser.test.js 前端设计审查/live-agent.css 前端设计审查/studio-optics.css 前端设计审查/ai.html
git commit -m "feat(visual): refine composer, suggestions and account surfaces"
```

---

## Task 7: 玻璃作用面与环境光

**Files:**
- Modify: `backend/test/ui-visual-tokens.test.js`
- Modify: `前端设计审查/glass.js:99`
- Modify: `前端设计审查/studio-foundation.css:26,43,48`
- Modify: `前端设计审查/liquid-layout.css`

**Interfaces:**
- Consumes: `--surface-canvas`、`--elev-*`。
- Produces: 内容卡不再有 `backdrop-filter`；环境光为左上暖、右下冷。

- [ ] **Step 1: 写失败测试**

在 `ui-visual-tokens.test.js` 末尾加入：

```js
test('glass filters skip content cards and keep the shell', async () => {
  const js = await read('glass.js');
  const match = /const surfaces='([^']+)'/.exec(js);
  assert.ok(match, 'surfaces selector exists');
  const surfaces = match[1];
  assert.ok(!surfaces.includes('.card'), 'content cards are not glass-filtered');
  assert.ok(!surfaces.includes('.deskTile'), 'desk tiles are not glass-filtered');
  assert.ok(surfaces.includes('.topline'), 'topline keeps glass');
  assert.ok(surfaces.includes('.rail'), 'rail keeps glass');
});

test('ambient wallpaper uses warm top-left and cool bottom-right', async () => {
  const css = await read('studio-foundation.css');
  assert.match(css, /rgba\(194,\s*102,\s*46,\s*\.07\)/);
  assert.match(css, /rgba\(31,\s*95,\s*138,\s*\.08\)/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: 新增 2 个用例 FAIL。

- [ ] **Step 3: 缩小玻璃作用面**

`前端设计审查/glass.js:99` 的 `surfaces` 改为：

```js
const surfaces='.quickFloat,.node,.medium,.composerShell,.glass-segment:is(.hubTabs,.modes,.medium,.tabs,.slideTabs),.rail,.topline,dialog[open],[data-optical-surface]';
```

- [ ] **Step 4: 更新环境光**

`前端设计审查/studio-foundation.css:26` 的 `--studio-wallpaper-image` 改为：

```css
--studio-wallpaper-image:
  radial-gradient(60rem 36rem at 12% -8%, rgba(194, 102, 46, .07), transparent 62%),
  radial-gradient(52rem 34rem at 92% 108%, rgba(31, 95, 138, .08), transparent 64%),
  var(--surface-canvas);
```

深色两处（`:43`、`:48`）改为：

```css
/* dark */
--studio-wallpaper-image:
  radial-gradient(60rem 36rem at 12% -8%, rgba(224, 146, 92, .07), transparent 62%),
  radial-gradient(52rem 34rem at 92% 108%, rgba(111, 168, 214, .09), transparent 64%),
  var(--surface-canvas);

/* gray */
--studio-wallpaper-image:
  radial-gradient(60rem 36rem at 12% -8%, rgba(224, 146, 92, .06), transparent 62%),
  radial-gradient(52rem 34rem at 92% 108%, rgba(140, 184, 220, .08), transparent 64%),
  var(--surface-canvas);
```

`liquid-layout.css` 里如果仍有 `.card`/`.live-panel` 的 `--liquid-optics` 赋值，改为 `--liquid-optics: none`。

- [ ] **Step 5: 运行测试**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/ui-visual-tokens.test.js 前端设计审查/glass.js 前端设计审查/studio-foundation.css 前端设计审查/liquid-layout.css
git commit -m "perf(visual): limit glass to shell surfaces and add studio ambient light"
```

---

## Task 8: 工作台、表单、表格、状态

**Files:**
- Modify: `backend/test/visual-system-browser.test.js`
- Modify: `前端设计审查/components.css`
- Modify: `前端设计审查/live.css`
- Modify: `前端设计审查/workbench-layout.css`
- Modify: `前端设计审查/ai.html:3130`（信息性 muted 文案）

**Interfaces:**
- Consumes: `--surface-card`、`--surface-sunken`、`--line-1`、`--ink-3`、`--ok/warn/danger/info`、`--elev-1`。
- Produces: 内容卡实色；表头 sunken；状态文字/图标使用语义色。

- [ ] **Step 1: 写失败测试**

追加：

```js
test('workbench cards are opaque and table headers use the sunken surface', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('home', '.work');
  const card = page.locator('.work .live-panel, .work .card').first();
  const style = await card.evaluate(el => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, blur: s.backdropFilter };
  });
  assert.notEqual(style.background, 'rgba(0, 0, 0, 0)');
  assert.equal(style.blur, 'none');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && $env:FAI_TEST_PLAYWRIGHT_PATH="<...>"; node --test test/visual-system-browser.test.js`

Expected: FAIL（卡片仍是半透明或带 blur）。

- [ ] **Step 3: 卡片、表格、表单、状态 CSS**

在 `components.css` 追加：

```css
:is(.card, .live-panel) {
  background: var(--surface-card);
  border: 1px solid var(--line-1);
  border-radius: var(--r-card);
  box-shadow: var(--elev-1);
  backdrop-filter: none;
}
:is(.rows th, table th) {
  background: var(--surface-sunken);
  color: var(--ink-3);
  font-size: 12px;
  font-weight: 500;
}
:is(.rows td, table td) {
  border-color: var(--line-soft);
}
input:not([type="range"], [type="file"], [type="radio"], [type="checkbox"]),
select,
textarea {
  background: var(--surface-sunken);
  border: 1px solid var(--line-1);
  border-radius: var(--r-control);
  color: var(--ink-1);
}
:is(input, select, textarea):focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
```

> 注：只保留项目中真实存在的选择器；如果某个页面没有 `.rows` 或 `table`，删掉对应分支，不要留下无效选择器。

状态色在 `live.css` 统一：

```css
.task-state-dot[data-state="succeeded"] { --status-color: var(--ok); }
.task-state-dot[data-state="running"] { --status-color: var(--info); }
.task-state-dot[data-state="failed"] { --status-color: var(--danger); }
.task-state-dot[data-state="pending"] { --status-color: var(--warn); }
```

- [ ] **Step 4: 清理信息性 muted 文案**

`ai.html:3130` 的“查看当前工作区的工具与能力”从 `var(--text-muted)` 改为 `var(--ink-3)`。同一改动原则适用于本任务触碰的 `live.js` / `live-tasks.js`：正文/说明用 `--ink-3`；`--text-muted` 只留占位符、图标、禁用态。

- [ ] **Step 5: 运行测试**

Run:

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
node --test test/studio-resource-graph.test.js
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/visual-system-browser.test.js 前端设计审查/components.css 前端设计审查/live.css 前端设计审查/workbench-layout.css 前端设计审查/ai.html
git commit -m "feat(visual): use opaque workbench cards and semantic status colors"
```

---

## Task 9: 图片/视频生产页

**Files:**
- Modify: `前端设计审查/live.css`
- Modify: `前端设计审查/image-generation/style.css`
- Modify: `前端设计审查/live-video-prompt.css`
- Modify: `前端设计审查/live-video-quick.css`
- Modify: `前端设计审查/live-video-director.css`
- Modify: `前端设计审查/scene-desk.css`
- Modify: `前端设计审查/media-skills.css`

**Interfaces:**
- Consumes: `--surface-preview`、`--surface-card`、`--action-strong`、`--warm-ink`、`--ink-2/3`。
- Produces: 预览台中性底；生成按钮 `--action-strong`；费用/积分 `--warm-ink`。

- [ ] **Step 1: 写静态契约测试**

在 `ui-visual-tokens.test.js` 末尾加入：

```js
test('production previews use the neutral preview surface and warm cost ink', async () => {
  const css = [
    await read('live.css'),
    await read('image-generation/style.css'),
    await read('live-video-quick.css'),
  ].join('\n');
  assert.match(css, /--surface-preview/);
  assert.match(css, /--warm-ink/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: FAIL（尚未引用 `--surface-preview` / `--warm-ink`）。

- [ ] **Step 3: 预览台与参数区 CSS**

在 `live.css` / `image-generation/style.css` / 视频样式里统一：

```css
:is(.live-original, .result-canvas, .preview-stage, .media-preview) {
  background: var(--surface-preview);
  border: 1px solid var(--line-1);
  border-radius: var(--r-card);
  color: var(--ink-2);
}
:is([data-tool-cost], .cost-line, .credit-cost) {
  color: var(--warm-ink);
  font-variant-numeric: tabular-nums;
}
:is(.primary, .start, .generate-button) {
  background: var(--action-strong);
  color: var(--on-action-strong);
  border-radius: var(--r-control);
}
```

> 只写真实存在的选择器；不存在的类名不要留在最终代码里。

- [ ] **Step 4: 运行测试**

Run:

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: PASS。

- [ ] **Step 5: 人工截图**

在浏览器中打开图片/视频生产页，确认预览台没有暖色染色；生成按钮是全屏唯一实心主操作；费用文字可读。截图存到评审记录。

- [ ] **Step 6: 提交**

```bash
git add 前端设计审查/live.css 前端设计审查/image-generation/style.css 前端设计审查/live-video-prompt.css 前端设计审查/live-video-quick.css 前端设计审查/live-video-director.css 前端设计审查/scene-desk.css 前端设计审查/media-skills.css backend/test/ui-visual-tokens.test.js
git commit -m "feat(visual): neutralize production previews and align cost/action colors"
```

---

## Task 10: 任务、知识、素材页

**Files:**
- Modify: `前端设计审查/live.css`
- Modify: `前端设计审查/knowledge-center.css`
- Modify: `前端设计审查/library-directory.css`
- Modify: `前端设计审查/components.css`

**Interfaces:**
- Consumes: `--cat-*`、`--surface-card`、`--surface-sunken`、`--ink-2/3`、`--ok/warn/danger/info`。
- Produces: 分类图标/标签使用功能色；空态与列表文字达到 AA。

- [ ] **Step 1: 写静态契约测试**

```js
test('knowledge and library surfaces consume semantic category colors', async () => {
  const css = (await read('knowledge-center.css')) + (await read('library-directory.css'));
  assert.match(css, /--cat-knowledge/);
  assert.match(css, /--cat-data/);
  assert.match(css, /--surface-card/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: FAIL。

- [ ] **Step 3: 分类色与空态 CSS**

在 `knowledge-center.css` / `library-directory.css` 追加：

```css
:is(.knowledge-card, .library-card, .directory-card) {
  background: var(--surface-card);
  border: 1px solid var(--line-1);
  border-radius: var(--r-card);
  box-shadow: var(--elev-1);
}
:is(.knowledge-card, .library-card) .icon,
[data-category="knowledge"] .icon {
  color: var(--cat-knowledge);
}
[data-category="data"] .icon { color: var(--cat-data); }
:is(.empty, .empty-state) {
  color: var(--ink-3);
  font-size: 13px;
  line-height: 20px;
}
```

- [ ] **Step 4: 运行测试**

```bash
cd backend
node --test test/ui-visual-tokens.test.js
node --test test/studio-resource-graph.test.js
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add 前端设计审查/live.css 前端设计审查/knowledge-center.css 前端设计审查/library-directory.css 前端设计审查/components.css backend/test/ui-visual-tokens.test.js
git commit -m "feat(visual): align knowledge and library cards with semantic tokens"
```

---

## Task 11: 商家后台

**Files:**
- Modify: `backend/test/visual-system-browser.test.js`
- Modify: `前端设计审查/studio-pro.css`
- Modify: `前端设计审查/studio-admin.css`
- Modify: `前端设计审查/merchant.css`
- Modify: `前端设计审查/studio-pro-shell.css`
- Modify: `前端设计审查/studio-pro-content.css`

**Interfaces:**
- Consumes: `--surface-*`、`--ink-*`、`--action-strong`、`--brand`、`--ok/warn/danger`。
- Produces: 商家后台与工作台共享表面层级；保留商务黑色主按钮；表格密度不变。

- [ ] **Step 1: 写失败测试**

追加：

```js
test('merchant admin shares the semantic surface hierarchy', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const { page, origin } = await createStudioFixture(t);
  await page.goto(origin + '/merchant#models');
  await page.locator('#merchantContent').waitFor();
  const surface = await page.locator('#merchantContent .card').first().evaluate(el => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, blur: s.backdropFilter, radius: parseFloat(s.borderRadius) };
  });
  assert.notEqual(surface.background, 'rgba(0, 0, 0, 0)');
  assert.equal(surface.blur, 'none');
  assert.ok(surface.radius <= 16, 'admin cards keep a restrained radius');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && $env:FAI_TEST_PLAYWRIGHT_PATH="<...>"; node --test test/visual-system-browser.test.js`

Expected: FAIL（后台卡片仍带玻璃或圆角过大）。

- [ ] **Step 3: 映射商务表面**

在 `studio-pro.css` 的旧令牌映射块中追加：

```css
:root[data-style="pro"],
:root[data-style="pro"]#studio,
:root[data-style="pro"] :is(#studio, dialog, .ui-dialog, .studio-popover, .glass-overlay) {
  --pro-canvas: var(--surface-canvas);
  --pro-chrome: var(--surface-rail);
  --pro-card: var(--surface-card);
  --pro-pop: var(--surface-float);
  --pro-field: var(--surface-sunken);
  --pro-raised: var(--surface-card);
  --pro-line: var(--line-1);
  --pro-line-strong: var(--line-2);
  --pro-hover: var(--surface-hover);
  --pro-selected: var(--surface-selected);
  --pro-ink: var(--ink-1);
  --pro-t1: var(--ink-1);
  --pro-t2: var(--ink-2);
  --pro-t3: var(--ink-3);
  --pro-accent: var(--brand);
  --pro-primary: var(--action-strong);
  --pro-primary-hover: var(--action-hover);
  --pro-on-primary: var(--on-action-strong);
  --pro-ok: var(--ok);
  --pro-warn: var(--warn);
  --pro-bad: var(--danger);
}
```

在 `studio-admin.css` / `merchant.css` 追加：

```css
#merchantContent :is(.card, .live-panel) {
  background: var(--surface-card);
  border: 1px solid var(--line-1);
  border-radius: var(--r-card);
  box-shadow: var(--elev-1);
  backdrop-filter: none;
}
#merchantContent :is(th, .rows th) {
  background: var(--surface-sunken);
  color: var(--ink-3);
}
#merchantContent :is(.adm-kpi-val, .metric-value) {
  color: var(--ink-1);
  font-variant-numeric: tabular-nums;
}
```

- [ ] **Step 4: 运行测试**

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
node --test test/studio-resource-graph.test.js
```

Expected: PASS；后台表格密度与左对齐不变（复用 `ui-merchant-layout.test.js` 的断言）。

- [ ] **Step 5: 回归现有布局测试**

```powershell
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/ui-merchant-layout.test.js
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add backend/test/visual-system-browser.test.js 前端设计审查/studio-pro.css 前端设计审查/studio-admin.css 前端设计审查/merchant.css 前端设计审查/studio-pro-shell.css 前端设计审查/studio-pro-content.css
git commit -m "feat(visual): align merchant admin with semantic surfaces"
```

---

## Task 12: 色板收敛、清理与全量验收

**Files:**
- Modify: `backend/test/ui-visual-tokens.test.js`
- Modify: `前端设计审查/theme-palettes.css`
- Modify: `前端设计审查/themes.js`
- Modify: `前端设计审查/studio-optics.css`（清理残留 `!important`）
- Modify: `docs/superpowers/specs/2026-12-02-visual-system-design.md`（如实现有偏差，回写）

**Interfaces:**
- Consumes: 前 11 个任务。
- Produces: 只剩 glass/noir 两套真实色板；无死色；全量测试通过。

- [ ] **Step 1: 写失败测试**

```js
test('legacy duplicate palettes are removed', async () => {
  const css = await read('theme-palettes.css');
  for (const id of ['paper', 'jade', 'tide', 'rose', 'amber']) {
    assert.doesNotMatch(css, new RegExp('data-theme="' + id + '"'), id + ' palette still defined');
  }
  assert.match(css, /data-theme="glass"/);
  assert.match(css, /data-theme="noir"/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && node --test test/ui-visual-tokens.test.js`

Expected: FAIL（五个旧色板仍存在）。

- [ ] **Step 3: 收敛色板**

删除 `theme-palettes.css:27-33` 中 `paper/jade/tide/rose/amber` 五个选择器，只保留 `glass` 与 `noir`；把两者的 pigment/sheen/bloom 调整为：

```css
:is([data-theme="glass"], [data-chip="glass"]) {
  --palette-pigment: #1F5F8A;
  --palette-sheen: #C4D0DD;
  --palette-bloom: #8A9BB0;
}
:is([data-theme="noir"], [data-chip="noir"]) {
  --palette-pigment: #4E5864;
  --palette-sheen: #B8C2CE;
  --palette-bloom: #7D8794;
}
```

`themes.js` 的 `legacyThemes` 保留，用于把旧 URL/存储值归一成 `glass`；不要删兼容逻辑。

- [ ] **Step 4: 清理残留**

- 删除 `studio-optics.css` 中不再需要的标题 `!important`（确认 `ai.html` 内联规则已同步为 600 后再删）。
- 删除 `studio-optics.css` 里已迁移到令牌文件的硬编码文字色。
- 删除 `studio-pro.css` 里被语义映射覆盖的旧 `--pro-t1/t2/t3` 硬编码（保留 `--pro-ink-rgb` 供旧组件使用，直到确认无引用）。
- 搜索 `前端设计审查` 下本计划触碰的文件，确保没有引入一次性 hex：

```bash
cd 前端设计审查
grep -RInE "#(1F5F8A|C2662E|EDEFF2|18202B|2B7354|9C6218)" --include="*.css" --include="*.js" --include="*.html" .
```

Expected: 只允许出现在 `studio-design-tokens.css` 与 `theme-palettes.css`；其他文件若命中，改回语义令牌。

- [ ] **Step 5: 全量测试**

```bash
cd backend
npm test
```

Expected: 全量 PASS（没有 Playwright 环境时浏览器用例自动 skip）。

浏览器用例：

```powershell
cd backend
$env:FAI_TEST_PLAYWRIGHT_PATH = "<playwright 安装目录>"
node --test test/visual-system-browser.test.js
node --test test/ui-merchant-layout.test.js
node --test test/studio-resource-graph.test.js
```

Expected: 全部 PASS。

- [ ] **Step 6: 截图验收**

在 1366×768、1536×864、1920×1080 三档，分别切换：

- 材质：银白 / 雾灰 / 黑曜
- 风格：玻璃 / 商务

截图检查清单：

- 眯眼 1 秒能认出品牌、当前导航、主操作、输入区。
- 同屏只有一个实心主按钮。
- 橙色面积 ≤3%，只出现在品牌球、选中左标、积分点、生成中。
- 正文/次级/三级文字可读；没有 9–11px 说明文字。
- 顶栏黑/灰/白材质切换与点阵开关外观、尺寸、交互与改造前一致。
- 内容卡没有嵌套 blur。

- [ ] **Step 7: 提交**

```bash
git add backend/test/ui-visual-tokens.test.js backend/test/visual-system-browser.test.js 前端设计审查/theme-palettes.css 前端设计审查/themes.js 前端设计审查/studio-optics.css 前端设计审查/studio-pro.css
git commit -m "chore(visual): collapse duplicate palettes and finish acceptance cleanup"
```

---

## Self-Review

**Spec coverage:**

| Spec 章节 | 对应任务 |
|---|---|
| §1 现状诊断 | Task 1–3 的测试与迁移 |
| §2 设计概念/视觉签名 | Task 4–6 |
| §3.1 色彩职责与预算 | Task 1–2、Task 12 验收 |
| §3.2–3.5 六种材质令牌 | Task 1–2 |
| §3.6 功能分类色 | Task 5、9、10 |
| §3.7 对比度 | Task 1–2 自动测试 |
| §4 字体系统 | Task 3（标题 600）、Task 5（hero） |
| §5 空间/表面/层级 | Task 3、6、7、8、11 |
| §6.1 顶栏 | Task 4；材质切换守卫 |
| §6.2 侧栏 | Task 4 |
| §6.3 hero | Task 5 |
| §6.4 快捷胶囊 | Task 5 |
| §6.5 输入区 | Task 6 |
| §6.6 建议卡 | Task 6 |
| §6.7 对话消息 | Task 6（输入区/消息共用样式） |
| §6.8 表单/表格/状态 | Task 8 |
| §6.9 弹层/Toast | Task 3/6（弹层表面由令牌继承） |
| §6.10 商家后台 | Task 11 |
| §7 页面应用 | Task 4–11 |
| §8 动效 | Task 5/6 的 transition；不新增常驻 rAF |
| §9 无障碍/性能 | Task 1–2 对比度、Task 7 玻璃作用面、Task 12 验收 |
| §10 令牌架构/文件映射 | Task 1–3、Task 11–12 |
| §11 实施阶段 | 任务顺序与阶段一致 |
| §12 验收标准 | Task 12 全量验收 |
| §13 风险/回滚 | 分任务提交、旧令牌保留到 Task 12 |
| §14 不做什么 | Global Constraints + 材质切换守卫 |

**Placeholder scan:** 已检查；计划中没有 TBD/TODO/待补；所有代码步骤都给出可直接使用的选择器、令牌名与测试命令。

**Type consistency:** 令牌名在全计划中一致：`--surface-canvas/rail/card/float/sunken/preview`、`--ink-1/2/3/muted`、`--brand`、`--action-strong`、`--warm`、`--ai`、`--cat-*`、`--elev-1/2/3`、`--r-control/card/dialog/composer`。

**Known gap:** 业务页的状态标签、图表分类色和部分 JS 内联样式需要人工截图复核；自动化只能覆盖令牌契约与关键计算样式。Task 12 的截图清单是这部分的人工门禁。

---

## Execution Handoff

计划已写入 `docs/superpowers/plans/2026-12-02-visual-system.md`。执行方式二选一：

1. **Subagent-Driven（推荐）**：每个任务派一个全新 subagent，任务间由我复核；适合这种跨 14 个文件、需要逐步截图确认的视觉改造。
2. **Inline Execution**：在当前会话按任务批量执行，每个阶段停下来给你看截图。

选哪种？
