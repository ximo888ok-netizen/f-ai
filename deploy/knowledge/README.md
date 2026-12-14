# 云端知识库运维与复测

代码不会自动变更服务器。仅将本目录用于经授权的运维部署。客户端无需下载语义模型或保存数据库密钥。

## 检索和数据库

1. 对现有数据库做完整备份。按仓库的迁移器在测试库执行 `npm run migrate`。使用独立企业数据库时，每个库均需迁移。没有开启语义组件时可以直接用关键词路径。
2. 语义组件使用 Linux、PostgreSQL 16 和 pgvector，验证版本为 0.8.7。由数据库管理员安装扩展并在对应库执行 `CREATE EXTENSION IF NOT EXISTS vector;`。应用账号无需安装扩展的权限。
3. 推理目录内放置 `model_int8.onnx`、`tokenizer.json` 和 `lib/`。源模型为 [BAAI/bge-small-zh-v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5)，使用 [Xenova 的 ONNX 量化版本](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/main/onnx)。逐项比对 `src/knowledge-encoder.py` 中的 SHA-256。文件不匹配会回退到关键词。实测环境使用系统 Python 3.10，私有 lib 目录安装 onnxruntime 1.23.2、numpy 2.2.6、tokenizers 0.22.1 及所需依赖。服务用户只读访问。
4. 为用户 API 设置 `FAI_KB_ENCODER` 指向该推理目录。可选 OCR 目录由 `FAI_KB_OCR` 指定，须包含 `usr/bin/tesseract`、对应动态库和 `usr/share/tesseract-ocr/4.00/tessdata` 下的简体中文、英文语言包。需要 `/usr/bin/prlimit`。容器镜像默认不带这些资源。生产环境中应将资源作为只读卷并确认 Python 及 CPU 架构匹配。检查 `/v1/knowledge/summary` 中的 `retrieval`、`indexed` 和 `chunks`。
5. 检索对允许访问的候选项做精确距离计算，更新后按文档修订号重建片段。语义服务不直接调用第三方模型。创作和客服若继续调用外部生成模型，应独立检查外发数据权限和加密传输。

## 可选向量与并发测试

默认命令见[联调说明](../../docs/2026-12-14-cloud-knowledge.md)。如需复测向量，另备一个仅本机可访问、完全空白、名称以 `fai_kb_test_` 开头的 PostgreSQL 测试库。准备 pgvector 和编码器后，为该测试进程单独注入 `FAI_KB_TEST_DATABASE_URL` 及 `FAI_KB_ENCODER`，在 backend 运行 `node --test test/knowledge-enterprise.test.js`。请勿指向生产。测试使用模拟数据，写入结果供核查，不自动清理数据库。测试涵盖索引覆盖、同义问法、权限、改稿失效、超额限流和降级。独立计时只反映运行测试的机器。

## 加密快照与恢复演练

`fai-kb-snapshot.py` 是服务器侧工具，配套的 systemd 配置供管理员按环境选装。先核对脚本使用的应用数据库名、Linux 运行用户以及 PostgreSQL 16 工具路径。需要 Python 3、cryptography、setpriv 和 systemd。不要在开发机上执行整套生产部署。

- 服务文件预期将脚本安装为 `/usr/local/sbin/fai-kb-snapshot`，由 root 持有，权限 0700。备份目录为 `/var/backups/fai-kb-private`，仅 root 访问，权限 0700。加密密钥由部署方安全生成，使用 32 个随机字节，路径 `/etc/fai-kb-snapshot.key`，权限 0600。禁止覆盖已有密钥。应在独立的安全位置托管密钥副本。
- 先运行一次 service。确认成功后，以管理员身份在服务器执行 `/usr/bin/python3 -I -B /usr/local/sbin/fai-kb-snapshot verify` 检查归档，再用同一命令的 `drill` 子命令在临时隔离数据库恢复结构与数据。演练不会回灌业务库。确认服务正常后才启用 timer。
- 默认按北京时间每日 03:45 调度。仅轮换本工具生成的备份，保留最近 7 份成功快照。单份加密归档上限约 900 MiB，剩余空间不足 6 GiB 时停止。请监控服务退出状态、最后成功时间和可用空间。定时器处于 active 不代表每次备份成功。
- 快照仅覆盖 11 张知识库表。账号、工作区、其他业务表、独立数据库和外部文件需另行备份。隔离恢复验证不等于整站回滚。正式恢复须先核对依赖、外键、权限、迁移和最新业务写入。同机加密快照不能覆盖整机丢失。
