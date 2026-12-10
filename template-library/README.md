# F/AI Studio 电商模板库与调研资料

本目录存放按电商类目清洗归类后的模板配方、分镜时间轴、生成台原型及调研资料（共 `9,655` 条干净无水印电商模板，已剔除重复下载包、带水印素材、D 淘汰及 PPT/简历/证书等非电商条目）。

## 目录结构

- `01_图片模板/`（`9,210` 条，按 15 个品类/场景独立分目录）：每个子目录包含 `templates.json`、`templates.csv` 及本地 `images/`。
- `02_视频模板/`（`445` 条，按资源完整度分 3 个子目录）：包含 `templates.json`（含视频规格与分镜时间轴）、`templates.csv` 及本地 `images/`、`videos/`（其中 `CapCut_无水印成片与分镜/` 含 `219` 条无水印 `.mp4` 样片）。
- `03_电商项目文档/`：电商视觉/运营调研报告、UI 指标表、热销表、技能包及竞品截图。
- `模板库_生成台/`：精简后的 `recipes.json` 与原型预览页 `index.html`。
- `index.html`：目录总览入口。
- `restore-media.sh`：一键从 GitHub Release（`template-library-v1`）还原全部约 `3.3 GB` 图片与视频素材的脚本。

## 完整媒体文件还原方式

所有结构化配方（`templates.json` / `templates.csv` / `recipes.json`）、分镜时间轴、原型页与调研文档均直接存储在 Git 分支中；`images/` 与 `videos/` 大体积媒体文件（约 `3.3 GB`，分 5 个包 + `SHA256SUMS.txt`）已完整上传至本仓库 GitHub Release **`template-library-v1`**。

新克隆仓库后如需还原完整本地图片与视频，直接运行：

```bash
bash template-library/restore-media.sh
```
