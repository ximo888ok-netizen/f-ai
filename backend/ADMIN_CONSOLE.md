# 工作台管理员控制台

## 平台内部服务商后台

在 `/platform` 使用已有的账号登录和图形验证码。部署人员将对应的平台操作者账号 UUID 写入 `FAI_PLATFORM_OPERATOR_IDS`，多个值使用逗号分隔。环境变量为空时所有平台接口拒绝访问。账号 UUID 可通过该账号已授权的 `GET /v1/auth/me` 返回值核对。更改权限后重启相应应用实例。

平台总览和客户目录读取控制库。客户详情、任务明细、积分流水和操作审计读取对应工作区的实际业务库，包括独立库。平台暂停功能会限制客户前台的可用能力和新任务提交。恢复平台开放后，企业原有开关、试用名单和发布版本继续参与计算。平台操作按工作区记录操作者、理由、版本和请求编号。企业审计可见动作和状态，内部理由由平台审计保留。

模型目录显示配置和可用性元数据。平台接口不返回模型密钥、成员私密反馈、任务输入或成品内容。通过原工作台和已授权的接入服务处理内容和供应商凭据。

## 商家后台与用户工作台

在 `/merchant` 登录并选择企业后，侧栏提供以下功能。手机可用「后台页面」切换。「前台功能」可以按名称查找具体入口，在当前标签页用同一账号和企业打开对应的用户工作台。

| 商家后台 | 对应的前台功能与数据范围 |
| --- | --- |
| 工作区总览、积分与额度 | 企业积分、已结算用量和成员钱包。所有者分配或收回可用积分，成员的余额和任务额度由相同的账本和限额接口计算。 |
| 成员与邀请、项目管理 | 邀请接受、角色与停用状态、项目授权和归档决定成员可进入的工作区、可见的项目和允许提交的任务。 |
| 功能管理、模型管理 | 插件、试用名单和发布版本决定前台能力。模型目录按工作区和成员过滤，用于新建任务、图片三种模式、视频、语音及其他模型工具。未获供应商授权的服务显示当前配置状态。 |
| 任务与模型用量 | 查企业成员的任务与实时语音会话，按日期、成员、能力及模型等条件核对任务状态和账本上的预占、扣除、释放。成员的提示词、素材和输出正文保留原访问范围。 |
| 企业知识库、专家与技能 | 同一套知识文档、授权、专家、专家团和技能供前台检索、引用和运行。个人知识、个人记忆按本人权限访问。 |
| 商品档案、店铺管理、经营与台账、客服工作台 | 两端使用相同的商品、分类、店铺、经营记录、报表和客服接口。外部经营数据和平台接待依赖该店有效授权。 |
| 项目接入 | 核对商家已获配的模型、店铺及连接；读取对应的网盘、消息渠道、语音等服务可用状态。 |
| 意见反馈 | 成员勾选「发给商家」的反馈进入待回复列表。提交回复后，成员在原反馈下查看。旧反馈和未勾选的反馈仅本人可见。 |
| 商品草稿审核 | 成员从草稿详情主动提交指定版本。商家审核商品资料快照，成员在原草稿查看结果。 |
| 定时任务、任务与模型用量 | 查找企业内的待派发和失败计划。已派发记录可用关联任务编号核对实际扣款。 |
| 文案校验、素材权利通知、飞书消息 | 商家修改的规则用于成员校验。权利通知与飞书收件、投递状态由原服务统一处理。 |
| 前台功能、操作记录 | 未交审草稿、个人素材、PSD、个人消息和设置等按原权限打开。管理审计按企业、操作对象和时间检索。 |

已打开的同源标签页会收到本企业相关写入的更新提示。点击「重新读取」或重新进入页面会按当前权限从服务器取数。其他设备也通过相同服务端接口读取。接入凭据由部署方管理。

## 管理员直达控制台

企业工作区所有者和管理员可通过工作台的直达地址 `/#admin` 打开控制台。默认使用当前工作台服务，沿用登录会话和工作区权限。服务器配置中可切换至已授权的自建后台。曾选择本地演示的账号会自动使用当前工作台服务。

## 当前工作台服务

| 页面 | 实际服务 |
| --- | --- |
| 总览 | 读取工作区成员、积分钱包、模型通道和管理审计。最近七日按 UTC 汇总平台发放和任务结算。 |
| 用户管理 | 调用工作区邀请、角色和状态接口。成员接受一次性邀请并成为工作区成员后，管理页即可查询。账号资料由账号本人管理。 |
| 积分与充值 | 所有者可在自己的钱包和已启用成员的钱包之间分配或收回可用积分。已预占积分不参与划转。双边流水和审计记录在同一事务提交，提交标识用于重试去重。 |
| 订阅套餐 | 可读写实际的成员任务额度。会员订阅、现金订单和在线支付由接入的计费服务提供。 |
| 模型接入 | 列出部署预置和本企业自行接入的模型。企业所有者从 `/merchant#models` 添加模型；启停操作同步到成员可用模型列表和新任务。支持只读探测的通道可点击测试。 |
| 服务器配置 | 检查应用的 `/ready` 以及当前工作区共享或独立数据库的状态。 |

所有新增工作区路由使用 Bearer 登录凭据和 `X-Workspace-Id`。读取接口位于 `/v1/admin/workspace/overview`、`/v1/admin/workspace/members` 和 `/v1/admin/workspace/ledger`。积分划转向 `POST /v1/admin/workspace/credits/adjust` 提交 `userId`、带符号的 `delta`、`reason` 和客户端生成的 UUID `operationId`。

模型部署配置支持可选的 `"checkModels": true`，适用于提供 OpenAI 兼容 `GET /models` 列表的 `chat-completions`、`responses` 及 `openai-images` 协议。探测只读取部署者配置的供应商模型列表并核对模型 ID，不会提交生成任务。连通性验证成功后，15 分钟内可以启用该通道。

## 对接自建服务

在服务器配置中选择自建后端，填写 API 根地址、鉴权方式和该服务签发的管理凭据。工作台只在当前登录会话的内存中持有凭据。地址或鉴权方式变更时须重新输入。管理 API 需独立验证操作者的权限，并在同一事务中处理变更、账本与审计日志。

同源部署可以使用反向代理路径。跨域部署在工作台 API 进程中设置 `STUDIO_ADMIN_CONNECT_ORIGINS` 为以逗号分隔的 HTTPS 源，测试可用 HTTP 回环源。管理服务需要允许工作台来源、对应 HTTP 方法以及 `Authorization` 或 `X-Admin-Secret`，以及 `Content-Type`、`Idempotency-Key` 请求头。基础配置示例见 [.env.example](.env.example)。

以下是对接服务的 REST 契约。所有读取和带正文的响应使用 JSON，写入成功可返回 204。写入携带 Idempotency-Key，服务应按管理身份和操作标识去重，以便同一表单在超时后安全重试。错误响应使用非 2xx 状态码。控制台使用独立的管理凭据，健康检查不附带凭据。

| 资源 | 请求与响应 |
| --- | --- |
| `GET /v1/admin/overview` | 返回 `{totals:{users,revenueCents,credits,models},trend:[{date,revenueCents,usage}],audit:[{at,actor,message}]}`。trend 按日期升序返回最近七日，audit 按时间降序。 |
| `/v1/admin/users` | GET 返回 `{users:[{id,name,email,role,enabled,balance}]}`。POST 新增，PATCH /:id 更新资料或启停，DELETE /:id 删除。角色为 superadmin、admin 或 member。 |
| `POST /v1/admin/credits/adjust` | body 含 userId、delta、amountCents、reason。正负积分分别表示增加和扣减。入账金额独立记录。 |
| `/v1/admin/recharge-tiers` | GET 返回 `{tiers,rules,orders,ledger}`。档位为 id/name/priceCents/base/bonus/enabled，规则为 id/name/multiplier。订单含 id/at/userName/amountCents，流水含 at/userName/delta/balance/reason。PUT 按 action=tier、tier-status 或 rule 对单条记录更新。 |
| `/v1/admin/subscriptions` | GET 返回 `{plans,subscriptions}`。套餐含 id/name/priceCents/monthlyCredits/seats。订阅含 id/userId/userName/planId/until/cancelled。POST 开通（userId、planId）。PATCH /:id 按 plan、renew 或 cancel-sub 编辑套餐、续期或取消。 |
| `/v1/admin/models` | GET 返回 `{models:[{id,name,modelId,kind,baseUrl,hasKey,multiplier,enabled,isDefault}]}`。kind 为 llm、image 或 video。POST 新增，PUT /:id 按所给字段更新，DELETE /:id 移除。POST /:id/test 在服务端探测，返回 `{ok:true}` 才显示成功。读取接口仅返回密钥是否已配置，编辑时可提交新的 apiKey。 |
| `GET /health` | 报告服务健康时返回 `{status:"ok"}`。 |

服务器配置导出包含模式、Base URL、鉴权方式、Webhook、超时和接口清单，不含鉴权值或模型密钥。支付 Webhook 是部署配置项，由接入的服务处理回调。
