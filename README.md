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
| `VIDiff` | 改动 VI 的 PR | `CreateComparisonReport` 生成图形化比较报告 | 是（NI 官方容器） |

GitHub hosted runner 不带 LabVIEW，也不附带 LabVIEW 许可。LabVIEW 相关 job 使用 Docker Hub 上的
[`nationalinstruments/labview`](https://hub.docker.com/r/nationalinstruments/labview) 镜像。按 NI 的容器许可条款，
只有已拥有 LabVIEW 开发许可的团队，才能把容器用于 CI/CD、自动化测试和报告生成，不能用于日常开发。

## 查看 VI 和 diff

本仓库为私有仓库，账号为 GitHub Free，不能使用 GitHub Pages。所以报告以 Actions 产物形式提供：
打开 Actions 运行记录，下载 `vi-snapshots-*` 或 `vidiff-report-*`，解压后用浏览器打开 HTML。

改为公开仓库后（`gh repo edit <owner>/<repo> --visibility public --accept-visibility-change-consequences`），
可以把这些 HTML 发布到 GitHub Pages 在线查看，或直接安装 NI 的
[LabVIEW-CI-CD-Toolkit](https://github.com/ni/LabVIEW-CI-CD-Toolkit)（仪表盘 + VI Browser + VIDiff）。

## 本地运行静态检查

```
python tools/static_check.py .
```
