# 个人与企业知识库后端联调与验收

适用于迁移 074–078。工作台、官网、动画保持原状。升级前备份控制库与每个独立库，在全部数据库执行相同迁移。独立库不可用时保留错误状态，不切回共享库写业务数据。原有的 PGlite 与 PostgreSQL 回归任务会自动选中新增的 knowledge-*.test.js。

## 运营提交到客服

1. 店铺管理员通过 `PUT /v1/cs/shops/:id/knowledge-scope` 提交当前 revision、baseIds 和 links。每条映射包含平台 goodsId、skuId 和工作区 productId。店铺的运营账号和客服账号通过工作区、平台及平台店铺号配对。绑定通用库可同时供客服及创作使用。
2. `POST /v1/ops/listing/sync-kb` 接收 platform、title、content。定向提交还应携带 shopId、baseId、goodsId、skuId、productId、scopeRevision。`POST /v1/cs/knowledge/ai-learn` 生成的候选问答也走审核。候选项保持禁用，只有正式文档参与企业库答复。
3. 缺少目标时返回 `needs_mapping`。通过 `POST /v1/cs/knowledge/:id/submit` 补目标。`GET /v1/cs/knowledge/:id/status` 可区分待关联、待审核、已生效、已过期、已撤回及受限。只在 `active=true` 时显示可用于答复。前端需要读取该字段，不能根据 HTTP 201 判断已生效。
4. 另一位管理员读取待审原稿，通过 `PATCH /v1/knowledge/bases/:id/documents/:documentId` 传当前 revision 和 publication=published。修改正文后再次送审。撤回时传 archived。不要把商品改绑到其他店铺复用旧审批。编辑表单应传 revision。旧版表单仅能凭同一服务进程内、同一登录会话最近 15 分钟的完整读取或创建记录提交一次。冲突时保留输入并重新读取。
5. `POST /v1/cs/knowledge/catalog` 按 shopId 批量接收 items。单项含 goodsId、skuId、title、available、observedAt、priceMinor（分）及 stock。相同观测时间的不同内容产生冲突。下架、无对应规格和超 15 分钟的快照不能提供有效报价。上游列表中缺少某条商品不能据此判断已下架。
6. 标题、卖点和评价草稿可选 knowledgeBaseIds、productId、skuId、scopeRevision 等字段。只使用已发布、未过期并允许对外的证据。依据被撤销后，须重新生成。发送给平台前仍适用原有的授权和审批流程。

## 授权、个人投稿与文件导入

| 接口 | 说明 |
|---|---|
| GET / PUT `/v1/knowledge/identities/:memberId` | 企业所有者维护用户标签、机密资料资格及 revision。标签前缀为 department、position、group。 |
| GET / PUT `/v1/knowledge/bases/:id/documents/:documentId/access` | 所有者维护 classification、principals、revision。支持 public、internal、confidential。public 仍受库授权约束。来源权限与本地授权同时生效。 |
| POST `/v1/knowledge/bases/:id/submissions` | 使用目标企业会话。提交 requestId、sourceWorkspaceId、sourceDocumentId、sourceRevision 和 confirm=true。只复制本人选定的个人标题和正文，保留到期限制，默认内部待审，不同步后续私有修改。 |
| POST / GET `/v1/knowledge/bases/:id/imports` | 每批最多 20 个文件，files 项含 name、size 和可选 sha256、category、customerScope。单文件最多 32 MiB。 |
| PUT `/v1/knowledge/imports/:id/parts/:index` | 下标从 0 开始，每片 512 KiB，末片按实际长度。提交 dataBase64。相同片可重传，不同内容会冲突。 |
| POST `/v1/knowledge/imports/:id/complete` | 入队或对失败任务重试。GET 对应导入任务核对分片、状态、错误及草稿 ID，DELETE 取消任务或移除回执。已完成的草稿保留。 |

支持 TXT、Markdown、CSV、TSV、DOCX、XLSX、PDF、PNG、JPEG、SRT、VTT、WAV。解析最多 100 万字符，按最多 20 万字符拆为内部草稿。空间内暂存最多 128 份、128 MiB，24 小时后清理。成功时立即移除暂存分片。原文件应保留在用户自己的资料存储中。分段保留页码、工作表和行号、标题、时间或图片定位信息。正文发生变化时重新切分。

## 来源、检索与评测

- 使用 `POST /v1/knowledge/sources` 指定 baseId、name、kind。通过 GET 读取自己的来源和字符串游标。`POST /v1/knowledge/sources/:id/sync` 提交 cursor 和 changes。每项用 key、递增的 version 定位。web 需要无凭据和查询参数的 HTTPS 链接 url、标题 name 和正文 content。drive 和 feed 接收上游推送的标题与正文。服务不自行抓取任意网址。principals 缺省仅来源创建者可见，空数组表示全部不可见。上游如有权限变更应连同新版内容推送。deleted=true 用于删除。更新会移除旧的来源副本并生成新草稿。
- `PUT /v1/knowledge/sources/:id/watch` 支持新建的 feishu 和 webdav 来源。飞书由 enabled=true、connector、peer 指定已经验证的消息会话，网盘由 enabled=true、fileName 指定本人已备份的同名文件。每次轮询通过原有授权读取，不扫描用户电脑。暂停用 enabled=false。订阅独占来源，不能混用手工推送。连接中断时检查 syncError，恢复后核对本地连接器记录。外部系统的删除需要先传递到连接器。
- `POST /v1/knowledge/ask` 支持 query、previousQuestion、baseIds、documentIds、category、productId、compare、weights、rerank、limit。每个权重项含 baseId 和 0.5 至 2 的 weight。返回引文及版本，证据不足或冲突交由人工复核。`GET /v1/knowledge/documents/:id/passages` 用 revision、ordinal 定位当前可读的片段。
- `POST /v1/knowledge/table/query` 指定 documentId、sheet 和 question，或用 filters、column、operation。支持查行、合计、均值、计数、极值与单行毛利率。对歧义、空值、无效金额和售价为零的毛利率请求拒绝计算。自然语言范围限现有表头、字段值和固定计算，不执行用户输入的 SQL 或公式。
- `POST /v1/knowledge/topics` 现场生成可见范围内的分类摘要、商品与关键词关系及到期建议。每页 100 份。`POST /v1/knowledge/similar-images` 提交 dataBase64，在最多 5000 个候选中用本地感知哈希寻找近似图。相似度不能证明商品或规格相同。
- `PUT /v1/knowledge/outcomes/:id` 提交 label。`GET /v1/knowledge/insights` 返回七天问答统计、纠错建议、P95、重排调用文档数与可选费用估算。只记录固定主题、结果类型和计量数据，保留 90 天。
- `POST /v1/knowledge/evaluate` 每次最多 100 个临时 cases。每题指定 query 和 expected，正例另需 documentId、phrase，可选 ordinal。返回逐题排名、片段匹配、前五召回率、平均倒数排名、应拒答题正确拒答率和耗时。这里的正确率是预期出处及字面片段的自动判定，不能替代人工业务评审。原每库检索题库上限提升为 200。

## 部署和验收边界

向量检索沿用 FAI_KB_ENCODER 与 pgvector，未配置时保留关键词检索。可选 FAI_KB_RERANK_MODEL 指定工作区可用的重排模型别名，只有管理者显式请求重排时才会发送可对外的片段。FAI_KB_RERANK_CNY_PER_DOCUMENT 可设置每篇重排参考价，未知单价返回空。OCR 需要 FAI_KB_OCR。WAV 需要本机部署的 FAI_KB_WHISPER_CPP 和 FAI_KB_WHISPER_MODEL。图片无法识别文字时标记 IMAGE_HASH_ONLY，扫描页无法识别时返回失败。认证资料与模型文件由部署方配置。

验收使用合成样本。核对两店、同名两规格、双审、改价、下架、过期、撤回、旧回答脱敏、个人投稿、切库恢复、断点续传、表格计算、图片近似查找、订阅暂停与恢复。正式店铺、付费模型、真实协同账号、长时间压力、生产灾备与真实文档准确率另行验证。
