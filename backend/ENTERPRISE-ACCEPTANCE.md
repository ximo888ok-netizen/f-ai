# 视频、客服与运营的后端验收

发布候选沿用主分支 09463f8 的客户端，将知识库联调版 3c9595c 中的后端依赖一并移植。测试使用隔离数据库、虚构商品和模拟上游，不使用生产店铺、客户原文、模型密钥或真实预算。前端与正式站独立发布。

## 基线与放行条件

在 GitHub Actions 的 Backend full regression 中分别检查 PGlite 和 PostgreSQL 的所有分组用例，核对零跳过、全新部署、备份恢复和媒体样片。用同样的工作流记录改动前基线。任何未通过的必测项都要查明原因，不能用部分用例的结果替代整体验收。

发布前检查企业独立库路由、权限撤销、重复请求、进程中断、外部结果不明和越权访问。生产店铺回执、模型质量和费用、目标吞吐量、异地恢复时间由获授权的环境另行验收。

## 部署和接口约定

先在隔离环境备份并运行（控制库与配置的企业独立库都要迁移） `npm run migrate`。确认 `/ready` 成功后再启用新进程。使用原有的账号会话和 `x-workspace-id`。视频、运营和客服沿用工作区权限，后台会复核。用户 API 或合并部署运行后台任务，单独的管理 API 不运行这些任务。执行切库前停写，等待在途请求结束，核对新旧版本迁移清单。降级只能使用与数据库结构兼容的代码，禁止用历史快照覆盖仍在写入的生产库。

工作台需要单独实现以下交互。前端未带审批号的高风险请求会收到待审提示，不能当成执行成功。

### 视频

1. 使用 `POST /v1/media/product-video-batches/preflight`，参数 `items` 为 1 至 12 个已保存的分镜，每项含 `storyboardId` 和 `revision`，可配对传入 `productId` 和 `sku`。预检不收费。展示每个镜头的 `issues`，阻断项消除后再确认。规格、价格、来源和分辨率属于规则检查，人物、颜色、实物和授权素材还需人工核对。
2. 用户确认后 `POST /v1/media/product-video-batches`，传原样的 `items`、`reviewToken` 和唯一 `idempotencyKey`。一次意图复用同一键。变更素材或分镜先重新预检。单账号在途上限为 36 项。
3. `GET /v1/media/product-video-batches` 和 `GET /v1/media/product-video-batches/{id}` 查询批次。展示各项状态、下次执行时间、失败原因与仍有权下载的三版结果。`POST /v1/media/product-video-batches/{id}/cancel` 停止未完成项，进行中的编码即使晚到也不能发布。
4. 合成只用已有素材，服务需提供 FFmpeg、FFprobe 和中文字体。瞬时故障最多尝试三次。每进程一个批量合成槽，独立库轮转。模型生成仍走任务中心，回执不明先核对上游任务，不能重复购买。已接单的任务按原线路查单。

### 客服

- `GET /v1/cs/shops/{id}/knowledge-scope` 读取当前版本。`PUT` 同一路径提交 `revision`、`baseIds` 和 `links`。每条映射含 `goodsId`、可选 `skuId`、工作台 `productId`。使用平台稳定标识，不能用商家展示名猜规格。清空授权后停止原企业知识调用。绑定前沿用店铺已维护的资料。
- 以两个同名商品分别绑定不同规格说明，验证追问、切品、停权、过期、政策冲突、未找到证据与人工接管。缺乏证据、存在风险或商品不明确时交人工。助手草稿也要复核。不能根据命中率声称回答准确率。
- `GET /v1/cs/quality?shopId=…&days=7` 查看质检汇总。对自动回复调用 `PUT /v1/cs/messages/{id}/quality`，`label` 可选 `correct`、`incorrect`、`unsafe`。保留人工复核样本量，未复核时不要显示百分之百。
- `GET /v1/cs/quality/reconciliation?shopId=…` 查看待核对发送。人工检查平台记录后 `PUT /v1/cs/messages/{id}/reconciliation`，`outcome` 填 `verified_sent` 或 `verified_absent`。核对本身不会触发补发。
- 手工发信 `POST /v1/cs/conversations/{id}/send` 可传 `Idempotency-Key` 请求头或请求体 `requestId`。同一次操作始终复用一个键。旧客户端同轮同内容 30 秒内重复提交会复用结果。自动或人工消息回执未明时暂停同一会话的发信。缺失平台消息标识、识别到买家主动要求人工、绑定规格与咨询数量冲突时优先交给人工。
- `GET /v1/cs/quality/manual-reconciliation?shopId=…` 列出人工发送待核对记录。核验平台后 `PUT /v1/cs/manual-deliveries/{id}/reconciliation`，传 `outcome`（`verified_sent` 或 `verified_absent`）及凭据编号 `reference`。确认未发后若要补发，需人工发起并使用新键。

### 运营

- `GET/POST /v1/ops/reviews/schedules` 读取和保存巡检，使用 `shopId`、`mode`（`scheduled` 或 `ai`）、`dailyTime`、`timezone` 与 `enabled`。按店铺时区检查已同步的低分评价，复用已有研判，没有分析则留下待审建议。没有安排额外的付费模型调用。旧版“定时举报”界面应改称“定时巡检”，不会自动举报。
- `GET /v1/ops/reviews/findings?shopId=…` 读取建议。`POST /v1/ops/reviews/findings/{id}/resolve` 提交 `shopId` 与 `state`（`reviewed` 或 `dismissed`）。处理建议和向平台提交是两个动作。
- `GET /v1/ops/daily-reports/preview?bookId=…&day=YYYY-MM-DD` 预览，`POST /v1/ops/daily-reports` 带 `bookId` 和 `day` 保存当日首次快照，重复请求读取原记录。`GET/POST /v1/ops/daily-reports/schedules` 管理定时报表，按 `bookId` 设置。`GET /v1/ops/schedule-runs` 查执行记录，可按 `shopId`、`bookId`、`scheduleId` 或 `runId` 筛选。日期默认按上海时区。日报只使用已入账的数据，流量与销售额比较前一日。库存和未结事项是生成时的快照，缺少成本时不推算利润。
- 调度每 20 秒轮询，有停机补跑和限次重试。通知只存工作区内。建议用两家企业、每家三店，重复平台商品号，跨日并发触发并停权，逐个核对执行槽、告警及归属。
- 单条与批量邀评、回评、举报使用同一份发送记录。对重复目标、已跳过订单、黑名单和待核对记录禁止重发。邀评日限额按上海时区统计，包含尚未取得回执的名额。平台掉线时用 `GET /v1/ops/deliveries?shopId=…` 查询待核对明细，另一位管理员核对后 `POST /v1/ops/deliveries/{id}/reconcile` 提交 `outcome`（`verified_sent` 或 `verified_absent`）和凭据编号 `reference`。只保存编号摘要。中断超过 30 分钟才允许处理在途记录。举报还要分别核对整批审批单。核对本身不触发重发。

### 双人复核与结果核对

覆盖 `POST /v1/ops/ads/` 下的 `update-budget`、`update-bid`、`update-status`、`create`，另有活动报名 `/v1/ops/enroll/execute`、评价举报 `/v1/ops/reviews/{id}/report` 和 `/v1/ops/reviews/batch-report`。报名 `priceMap` 必须逐个商品传正整数分。

1. 原请求第一次返回 HTTP 409，错误码 `OPS_APPROVAL_REQUIRED`。响应头 `x-ops-approval-id` 为申请号。此时未向平台发送。审批有效期 30 分钟。
2. 管理员用 `GET /v1/ops/approvals` 或 `GET /v1/ops/approvals/{id}` 逐项查验。企业内由另一名有权限的管理员 `POST /v1/ops/approvals/{id}/decision`，`decision` 选 `approve` 或 `reject`，申请人可 `cancel`。个人工作区也必须显式确认。
3. 由原申请人发送相同请求并附 `x-ops-approval-id`。参数、店铺或授权发生变化时停止。审批号只可认领一次。结果查看审批详情与企业审计。不要自动重试部分成功的批次。
4. 返回 `OPS_OUTCOME_UNKNOWN` 或发生异常中断，先查平台。结果不明或运行超过 30 分钟后，另一名管理员可 `POST /v1/ops/approvals/{id}/reconcile` 提交 `state`（`succeeded`、`partial` 或 `failed`）与 `reference` 核对依据编号，只记录编号摘要。不会自动重发。
5. 同一平台店铺的客服号与运营号共用目标校验。不同审批单涉及同一广告、商品活动或评价时，在途或待核对目标返回 `OPS_TARGET_BUSY`。期间其他操作已完成或部分成功，旧审批会返回 `OPS_APPROVAL_STALE`，须取消旧单并重新核对。举报先逐条核对发送明细，再核对整单。若两条中仅一条已发，只能选择 `partial`。

### 故障恢复和值守

在部署端通过密钥管理工具提供 `FAI_OFFSITE_BACKUP_KEY`，独立随机 32 字节的标准 Base64。`FAI_OFFSITE_BACKUP_DIR` 指向预先挂载的异地存储绝对路径。推荐设置 `FAI_OFFSITE_VOLUME_ID` 并与根目录下 `.fai-volume` 内容对应，防止挂载丢失。临时目录需在受控本地加密卷上。独立保存模型密钥、企业库连接设置和外部对象文件。不要把数据库备份、密钥、客户记录或业务素材交给 CI。

- 从 backend 目录执行 `node src/admin.js offsite-backup <id>`，每次选择新的小写字母、数字、短横线或下划线组合。外部调度程序可按恢复目标定期调用，退出码非零要通知值守。备份期间冻结跨库业务写入，逐库快照不保证分布式时间点一致性。
- `node src/admin.js verify-offsite <id>` 无须连接数据库。演练时准备同名别名的全空隔离库，确认环境后执行 `node src/admin.js restore-offsite <id> --confirm-empty-targets`。所有归档和库预检完成再写入。恢复逐库执行，意外中断后检查各个库，重新准备空目标。完成后再核对登录、资料、任务、余额与租户路由。
- `GET /v1/diagnostics/alerts` 增加 `VIDEO_BATCH_DELAY`、`VIDEO_BATCH_FAILED`、`OPS_JOB_DELAY`、`OPS_JOB_FAILED`、`OPS_RECONCILIATION_REQUIRED` 和 `CS_RECONCILIATION_REQUIRED`。沿用 `npm run ops:probe` 的授权会话、工作区与告警通道，外部监测按工作区调用。确认人为中断、通知失败后重试、恢复后不重复报警。
- 云端合成样本、模拟挂载及加速时钟的测试只提供技术验收。生产环境的真实回执、跨机恢复、值守人员收件与长时间峰值运行另行验证。
