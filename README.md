# LabVIEW Roadshow CI/CD Demo

NI 深圳 Roadshow 闭门会 CI/CD 环节的演示仓库：一个真实的 LabVIEW 项目，加上 GitHub Actions CI/CD。

## 项目

`ResistanceSweep/`：模拟 SMU 电阻扫描（LabVIEW 2026 格式，无需硬件）。

- `Main.vi`：扫描电压、测电流、判断限值。
- `SimSMU/SimSMU.lvlib`：Open / Set Voltage / Measure Current / Check Limit / Close。

VI 由 LabVIEW MCP 生成。框图截图见 `docs/screenshots/`。

## CI/CD

| Workflow | 触发 | 内容 | 是否需要 LabVIEW |
|---|---|---|---|
| `LabVIEW CI` / 静态检查 | push、PR | 解析 .lvproj/.lvlib，检查引用和 VI 文件头 | 否 |
| `LabVIEW CI` / Mass Compile | push、PR | 在 NI LabVIEW Linux 容器中 headless 编译全部 VI | 是（NI 官方容器） |
| `LabVIEW CI` / VI 快照 | push、PR | 每个 VI 生成前面板 + 框图 HTML，作为产物下载 | 是（NI 官方容器） |
| `LabVIEW CI` / VI 浏览器 | push 到 main | 按提交渲染快照（按 blob 缓存），发布到 GitHub Pages | 是（NI 官方容器） |
| `VIDiff` | 改动 VI 的 PR | `CreateComparisonReport` 生成图形化比较报告 | 是（NI 官方容器） |

GitHub hosted runner 不带 LabVIEW，也不附带 LabVIEW 许可。LabVIEW 相关 job 使用 Docker Hub 上的
[`nationalinstruments/labview`](https://hub.docker.com/r/nationalinstruments/labview) 镜像。按 NI 的容器许可条款，
只有已拥有 LabVIEW 开发许可的团队，才能把容器用于 CI/CD、自动化测试和报告生成，不能用于日常开发。

## 查看 VI 和 diff

**VI 浏览器**：<https://coderuhao.github.io/labview-roadshow-cicd-demo/>

- 左侧 VI 树（可搜索、可折叠，标出新增/修改/删除），右侧切换前面板、程序框图、连接器、子 VI、层次结构；
- 顶部选择提交：`main` 最近的提交和打开的 PR 都可以浏览，改动过的 VI 可以和改动前并排对比；
- 每个视图都有可分享的链接，例如
  [PR #1 中 Check Limit.vi 的程序框图对比](https://coderuhao.github.io/labview-roadshow-cicd-demo/?sha=442b531353d407378818ccd4bd638673ae8573ad&vi=ResistanceSweep%2FSimSMU%2FCheck+Limit.vi&pane=bd&cmp=1)；
- 支持深色/浅色主题、拖动调整侧栏宽度、缩放平移（滚轮、拖动、双指），窄屏下侧栏收为抽屉。

每次推送到 `main`，`LabVIEW CI` 的 `pages` job 在 NI LabVIEW 容器中渲染快照并发布。实现和数据格式见
[docs/vi-browser.md](docs/vi-browser.md)。PR 的 `vi-snapshots-*` 和 `vidiff-report-*` 仍以 Actions 产物提供。

也可以直接安装 NI 的 [LabVIEW-CI-CD-Toolkit](https://github.com/ni/LabVIEW-CI-CD-Toolkit)（仪表盘 + VI Browser + VIDiff）。
## 本地运行静态检查

```
python tools/static_check.py .
```
