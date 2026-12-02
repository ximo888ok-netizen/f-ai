# 商家后台治理与体验改造实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 保留已有前后台真实业务链路，修正管理关系和导航，补齐大企业操作、审计及模型凭据运维缺口。

**Architecture:** 前台关系元数据由浏览器纯模块维护，服务端继续独立执行权限和业务策略；后台复用既有共享接口。审计复用 merchant_events，模型轮换单独增加凭据版本与受理锁协议，不复制业务数据库。

**Tech Stack:** Node.js 24、Fastify、原生 ES modules/CSS、PostgreSQL/PGlite、现有 Playwright 测试、Windows WebView2。

**Spec:** [商家后台深度审查与改造方案](../../2026-12-03-商家后台审查与改造方案.md)。下列步骤保留审定时的验收口径。各任务的实施结果、复验方式与外部验收边界见[交接复盘](../../studio-ui-review/2026-12-03-merchant-governance/README.md)。

## Global Constraints

- 生产业务仅使用真实 API、数据库和文件；测试夹具限隔离数据库和测试进程。
- 保留前后台独立入口、客户前台隐藏管理入口、成员私有与主动共享/交审边界。
- 保留 23 条旧商家根路由及其有效子路由；不删除数据或已完成的管理能力。
- 保留 glass/pro 两风格、白/灰/黑三材质及已有偏好；顶栏材质开关的外观、尺寸、交互不改。
- 所有新增前端 JS/CSS 登记到 `backend/src/studio.js`。浏览器模块无后端依赖，新增普通 JS ≤300 行，服务层 ≤400 行。
- 测试修改环境变量必须恢复；不把条件 skip 当通过；不自动提交、发布或触发真实外部写入。
- 优先修改现有源头，不叠加另一套状态、连接、资产或权限真源。历史数据库迁移不修改。

## Review Focus

- 企业切换时旧请求/旧候选列表不能覆盖新企业；Task 2、3、6 验证。
- 搜索、翻页后未显示的已选成员不能丢失；停用成员不能被重新授予；Task 3 验证。
- 权限/服务未配置/读取失败不能都呈现为“无数据”；Task 1、2、6 验证。
- 凭据更新与普通模型/三阶段语音任务并发不能误换签名或重复扣费；Task 5 验证。
- 同域两标签与不同浏览器不是同一种同步；个人输入和凭据不得进入广播；Task 6 验证。

## 文件与职责

以下新增路径是实施目标，不是本次已生成的产品文件。

| 文件 | 职责 |
| --- | --- |
| `前端设计审查/studio-feature-directory.js`（新） | 纯数据/查询：前台功能、归属、治理关系、插件标识 |
| `前端设计审查/merchant-workbench.js` | 渲染功能查找与真实能力状态，继续导出旧兼容目录或同步迁移消费者 |
| `前端设计审查/merchant-ui.js`、`merchant.js`、`merchant.css` | 七领域导航、当前页面、未知路由、移动可达性 |
| `前端设计审查/merchant-member-picker.js`（新） | 搜索分页、已选成员、取消与过期请求控制 |
| `前端设计审查/merchant-settings.js`、`merchant-projects.js` | 消费选择器；如职责超限先按功能拆分，不扩大主文件 |
| `backend/src/workspace.js`、`workspace-library.js` | 在已有写事务内增加管理审计 |
| `backend/src/merchant-model-credentials.js`（新） | 凭据更新契约、权限、事务、并发状态检查 |
| `backend/src/merchant-models.js`、`tasks.js`、`voice-turn.js`、`merchant-connections.js` | 模型凭据版本、普通/三阶段任务依赖、同一锁协议与版本读取 |
| `前端设计审查/workspace-updates.js` | 精确的变更提示，不广播记录 |
| `backend/test/*merchant*`、`test-support` | 目录契约、双端行为、竞态与真实 PG 通路 |

## Task 1：准确的功能关系与状态

**Files:** 新建 `studio-feature-directory.js`、`backend/test/merchant-feature-directory.test.js`；修改 `merchant-workbench.js`、`merchant-settings.js`、`backend/src/studio.js`、`backend/test/merchant-workbench-parity.test.js`。

**Interfaces:** 导出 `studioFeatureDirectory`（只读记录数组）与 `findStudioFeature(route)`（返回匹配项或 null）。记录字段为 `id`、`route`、`label`、`ownership`、`managementRoute`、`managementDescription`、`pluginId`。`ownership` 取 `workspace-config/shared-business/personal/submitted`；无后台动作时 `managementRoute: null`。页面混合多个域时拆成关键子路由记录，不用一个根路由统包。匹配使用最长合法路径前缀，不能使 `models-old` 命中 `models`。

- [ ] 写目录契约测试：覆盖当前 33 个客户根路由；排除 `admin`；每个非空管理目标在现有商家路由中；`inbox`、个人记忆与私人素材不声明管理员可读；`team` 对应 `members`；`settings/feedback` 与私人设置分别描述。
- [ ] 运行 `node --test test/merchant-feature-directory.test.js`，确认失败原因是契约尚不存在。
- [ ] 实现目录，修正“插件市场/企业成员/项目接入”等与实际职责不符的名称；前台打开链接继续以当前账号身份访问，不伪装“查看任意成员”。
- [ ] 功能行只从已有 `/v1/merchant/features`、`/v1/plugins` 派生状态。显示企业开关、服务配置、当前账号可用三个不同事实；未设插件门禁的个人功能不生成假开关。
- [ ] 将读取失败、无配置、无权限分别显示；失败不回落到假“已启用”。为异常分支补一次 API 错误的浏览器断言。
- [ ] 运行目录测试、`merchant-workbench-parity.test.js` 与 `studio-resource-graph.test.js`；浏览器部分须实际执行。期望分类正确、原业务闭环仍可用、无资源 404。

## Task 2：七领域导航与可定位的页面

**Files:** 修改 `merchant-ui.js`、`merchant.js`、`merchant.css`、`商家管理后台.html`、`backend/test/ui-merchant-layout.test.js`；必要时新增 `merchant-navigation.js` 保持主模块上限。

**Interfaces:** `merchantGroups` 继续描述领域和已有 route IDs；导航/移动下拉/查找共用该数据。`resolveMerchantRoute(hash)` 返回 `{ page, args, known }`；空 hash 为 overview，未知根路由为明确未找到状态。已知根路由的参数仍交给对应页面解析。

- [ ] 先补浏览器断言：`/merchant` 显示总览；23 条旧地址可达；未知地址有返回总览按钮；`draft-reviews/:id`、`copy-review/taobao`、`feedback/pending`、`schedules/failed` 参数保留。
- [ ] 七领域按规格第 3 节归类；只展开当前领域，键盘可展开其他领域；`workbench` 移至查找/帮助而保持兼容。修改原“侧栏集合等于所有路由”的测试，使其校验侧栏+查找+子页的可达全集。
- [ ] 在页面标题区说明企业、当前职责和主操作；“服务接入”只改用户文案，hash 仍为 `connections`。
- [ ] 不重新加入前台管理入口；保留测试中入口数量为 0 的边界断言。
- [ ] 1366/1536/1920 和 390 宽度检查标题、下拉与表格；焦点可见、键盘可导航、切企业后当前页合法。执行 `ui-merchant-layout.test.js` 及原商家导航相关测试。

## Task 3：可扩展的成员选择器

**Files:** 新建 `merchant-member-picker.js`；修改 `merchant-settings.js`、`merchant-projects.js`、现有成员查询调用；新增 `backend/test/merchant-member-picker-browser.test.js`。

**Interfaces:** `mountMerchantMemberPicker({ root, ctx, selectedMembers, maxSelected })` 返回 `{ getSelectedIds(), destroy() }`。选择状态只由此实例写入；`ctx.signal` 中止时销毁。分页默认 50 人，搜索请求使用已有 `/v1/members` 支持的参数，不创造第二个成员服务。

- [ ] 先以隔离夹具建立 1000 成员用例：从第一页选人 → 搜索其他人 → 翻页 → 保存，原选择仍保留；试用 101 人明确拒绝，空试用名单遵循现有校验。
- [ ] 在选择器外保留已选成员区域。不可见/停用/失去资格的已选项明确显示，不能静默丢弃或继续作为新授权。
- [ ] 改为按需查询当前页，不在六个功能编辑器内复制全员 DOM；搜索过期响应丢弃，切工作区时清空实例。
- [ ] 为项目已授权成员和候选名单分别使用现有分页；查不到的 ID 显示需刷新，不借此放宽权限。
- [ ] 验证 403、503、请求中关闭编辑器、连续搜索乱序返回；保存失败保留选择和错误。期望候选 DOM ≤50 项，加已选项单独展示。
- [ ] 执行新浏览器测试及 `merchant.test.js`，保持试用、项目归档与授权规则。

## Task 4：知识与专家技能的管理审计

**Files:** 修改 `backend/src/workspace.js`、`workspace-library.js`、`前端设计审查/admin-workspace.js` 的动作标签；新增 `backend/test/merchant-resource-audit.test.js`。若现有服务超限，将本次新增事务逻辑提取到同目录职责模块。

**Interfaces:** 复用 `audit(tx, request, 'workspace', action, targetId, detail)`。新增动作固定为 `knowledge-base.created/updated/deleted`、`knowledge-document.created/updated/deleted`、`knowledge-grant.created/revoked`、`library-entry.created/updated/deleted/state-changed`。仅 `request.context.kind === 'enterprise'` 时写企业审计；不得给共享接口整体添加 enterprise 门禁，个人工作区继续可用。

- [ ] 先写成功/回滚用例：修改、授权、撤权后出现一条对应企业事件；故障注入导致事务回滚时，数据与成功事件都不存在。
- [ ] 所有事件只记录 ID、动作、必要版本和范围；不记录知识正文、文件内容、访问凭据或完整请求。
- [ ] 审计写入与原资源写入合并到同一事务；避免在业务提交后单独补日志。保留唯一数据写者。
- [ ] 更新中文动作名称，旧事件仍能读取；保持游标排序与跨库审计合并行为。
- [ ] 覆盖内置/自建专家技能启停；状态真正变化才记事件，幂等重复不新增日志；个人工作区执行同类操作仍成功且不产生企业审计。
- [ ] 测试普通成员不可读取管理日志、企业 B 不可读取 A 事件、独立库写入后仍可查询。运行新测试、知识授权和共享资源相关回归。

## Task 5：模型凭据安全轮换

**Files:** 新建 `backend/src/merchant-model-credentials.js`、`backend/test/merchant-model-credentials.test.js`、按当前最大序号新增迁移；修改 `merchant-models.js`、`merchant-connections.js`、模型配置读取/受理模块、`voice-turn.js`、模型管理对话框及服务端资源注册。

**Interfaces:** `PATCH /v1/merchant/models/:id/credentials`，body `{ revision, apiKey }`；owner-only；响应 `{ id, revision, updatedAt }`。冲突 `MODEL_CREDENTIAL_CHANGED`，在途阻止 `MODEL_IN_USE`，未停用返回 `MODEL_DISABLE_REQUIRED`；均为 409。`credential_revision/credentials_updated_at` 独立于模型启停 revision。既有 `GET /v1/merchant/connections` 的自建模型条目新增 `credentialRevision/credentialsUpdatedAt`；部署模型为 null；所有响应不含秘密。

- [ ] 先写接口测试：owner 可轮换、admin/member 拒绝、跨企业不可见、错误旧 revision 409、响应/日志不含秘密；重启后新凭据有效。
- [ ] 先读 `tasks.js`、`worker.js` 的 modelSignature 与 `voice-turn.js` 三阶段配置；列出普通模型与三阶段依赖。按稳定模型 ID 顺序获取共享事务锁，在锁内重读配置。独立 WebRTC bindings 不使用该凭据，保持原路径。
- [ ] 非终态依赖包含普通 `model:<id>` 和三阶段参数 `transcriptionModelId/chatModelId/speechModelId`；存在任一依赖拒绝轮换。并发“提交任务 vs 轮换”必须线性化，不能让旧签名与新凭据混用。
- [ ] 要求连接已停用且更新后保持停用；沿用加密封装，最近检查失效，审计同事务。失败回滚保留原凭据/版本。另测轮换与重新启用并发，不能跳过检查状态重验。
- [ ] 前端提示停用、处理在途任务、输入新凭据、按 `canCheck` 检查并启用。无 probe 时标未验证并沿用原启用规则，不能要求不存在的探测。密钥不持久化到浏览器。
- [ ] 响应丢失后读现有连接目录版本：未变可重试，已变要求核对，不能盲目二次覆盖；测试 GET 版本、重启及独立库恢复后的字段一致。
- [ ] 运行模型登记、传输、执行、轮换与同步测试；真实 PostgreSQL 下用两个独立连接同时提交，验证无重复执行或扣费。
- [ ] 更新 OpenAPI、迁移/独立库迁移清单及恢复验收；存量模型 revision 初始化清楚。保留历史模型与账本，不新增物理删除。

## Task 6：跨端提示与实际验收

**Files:** 修改 `workspace-updates.js`、相关浏览器测试；按需新增 `backend/test-support/merchant-test-database.js` 与 `backend/test/merchant-concurrency.test.js`；保持现有 CI 工作流结构。

**Interfaces:** 广播只含工作区与变更类型，不含业务内容/会话；接收方调用自己的授权 API。fixture 在配置 `FAI_TEST_DATABASE_URL` 时使用该 suite 独占的 PostgreSQL 测试库，否则 PGlite。沿用 CI 每 suite 新建数据库的方法，名称带本轮随机标识，串行运行 suite；仅清理由本轮创建且名称/连接信息核对一致的测试库，不清空已有数据库。

- [ ] 为权利转送、飞书投递等确需跨端刷新提示的动作增加测试；未保存表单只显示提示，不自动覆盖。
- [ ] 同标签导航、双标签、无 BroadcastChannel、不同浏览器分别检查；不同浏览器明确手动/回到页面重读，不声称广播跨设备生效。
- [ ] 将邀请、项目授权、功能试用、凭据轮换的关键竞态接入真实 PG；两个独立连接争抢，断言只有一个版本成功、无重复审计/扣费。
- [ ] 固定回归已受理任务在成员停用后继续按原规则完成；新请求和未来派发拒绝，个人工作区不受影响。
- [ ] 实际执行双端链路：商品/台账/话术读写，文案规则生效，权利转送，草稿退回重交，反馈私密/共享，模型目录更新，知识撤权。
- [ ] 运行下列候选验证并记录通过/失败/skip 数；浏览器依赖缺失时不签收浏览器阶段。

```powershell
Set-Location backend
npm.cmd test -- --test-concurrency=2
npm.cmd run --silent openapi
node --test test/studio-resource-graph.test.js
node --test --test-concurrency=1 test/merchant-workbench-parity.test.js test/merchant-content-browser.test.js test/merchant-draft-review-browser.test.js test/merchant-model-sync-browser.test.js test/ui-merchant-shared-resources.test.js
```

上面的全量命令适用于未配置 `FAI_TEST_DATABASE_URL` 的 PGlite 环境。若环境已有数据库变量，先确认其用途，不能直接对该地址运行全量测试。真实 PG 按 `.github/workflows/backend-full.yml` 的逐 suite 独占数据库流程执行；新增竞态文件的单 suite 命令为 `node --test --test-concurrency=1 test/merchant-concurrency.test.js`。suite 内竞态使用该独占库的两个连接，suite 间不共用库；结束只清理本轮创建的测试库。运行浏览器前配置已有 Playwright 路径，不要把测试供应商称为生产真实供应商。

## Task 7：视觉方案衔接与交付门槛

**Files:** 按 `2026-12-02-visual-system.md` 的已列文件执行；不重复创建一套主题或令牌计划。

- [ ] 先修正文档冲突：默认玻璃/已有偏好不改；后台入口保持独立；点阵性能任务与视觉禁改范围分离。
- [ ] 完成现有视觉计划 Task 1–3，再进行外壳、首页、业务与后台迁移。保留已有 `studio-pro*.css` 成果。
- [ ] 六种外观 × 三种桌面尺寸检查，另查窄屏、键盘、错误态、减弱动效/透明度和焦点；测量对比度，不能以目测代替。
- [ ] 每个交付包维护真实截图与测试证据。数据库变更采用向后兼容添加，应用回滚保留已有记录，不能以删除新表或历史任务回滚。
- [ ] 指定真实外部环境和 Windows 宿主的验收独立记录；未具备授权的付费调用/发信/店铺写入留待正式验收，不生成模拟成功。

## 实施与交接记录

任务 1–7 的产品代码、权限回归、独立双库竞争、可读性和 Windows 宿主验证已落地。上方保留原始实施步骤和运行命令。各项交付的入口、验证依据以及需要接手方指定环境的真实业务见[商家后台治理交接](../../studio-ui-review/2026-12-03-merchant-governance/README.md)。

| 任务 | 接手时可以怎样核验 |
| --- | --- |
| 1 功能目录 | 在「前台功能查找」分别搜索企业功能和个人功能，核对管理动作、服务配置及当前账号权限。 |
| 2 导航与深链 | 分别从总览、旧书签、审核详情和未知地址进入，在窄屏切换领域。 |
| 3 成员选择 | 在试用名单和项目授权中跨页选人，切换搜索后核对原选择；对照千人成员和跨库停用竞态用例。 |
| 4 管理审计 | 对企业知识与技能执行授权、撤销和幂等重试，核对事件数量及字段；故障回滚见审计用例。 |
| 5 模型凭据 | 在隔离企业用所有者身份停用模型并轮换，核对凭据版本、检查状态、权限及在途任务冲突。 |
| 6 跨端更新 | 同时打开商家端和用户端，保留未保存的编辑，改动企业配置后分别核对提示与手动重读结果。 |
| 7 视觉与交付 | 查看实测的 24 组后台截图、键盘焦点对比度、Windows 生命周期和数据库恢复记录；生产外部服务需指定租户、目标和额度。 |

## 完成定义与延期项

只有所选择交付包的功能、权限、数据回读、异常和回归全部通过才标完成。文档已写、目录已覆盖、CI 文件存在、测试跳过均不等于功能验收通过。

本计划不包含完整图文审核、企业共享素材、PDF/OCR/向量检索、代成员修改计划、零中断密钥多版本轮换。这些扩展的范围与数据边界见规格第 7 节，单独拆计划。
