# VI 浏览器：NI 的做法和本仓库的实现

在线地址：<https://coderuhao.github.io/labview-roadshow-cicd-demo/>

## 1. NI LabVIEW-CI-CD-Toolkit 的 VI Browser 是怎么做的

参考页面：`https://ni.github.io/LabVIEW-CI-CD-Toolkit/vi-snapshots/index.html?sha=…&vi=example%2FBasic+Functions%2FAdd.vi&pane=bd&plat2=windows`

结论来自公开的 Pages 站点和仓库（`git clone https://github.com/ni/LabVIEW-CI-CD-Toolkit`）。

**部署**：纯静态站点，提交在 `gh-pages` 分支，由 GitHub Pages 发布。`vi-snapshots/index.html` 就是单页查看器，
源文件是 `.github/pages/vi-browser.html`（同一份也打包在 `actions/snapshots/vi-browser.html`），配合
`vi-render.js` 和 `vi-interactive.html`。

**生成**：可复用的 composite action `actions/snapshots`：

1. `build-snapshots.ps1` 对每个提交建 detached git worktree，在一个常驻的 **Windows** LabVIEW 容器里用 `docker exec` 渲染；
2. 只渲染缓存里没有的 VI。快照按 **VI 文件的 git blob SHA** 做内容寻址，内容没变的 VI 跨提交复用；
   已部署的 `gh-pages` 上的 `by-blob/` 作为增量种子，`backfill` 模式可以按时间预算分多次补历史；
3. 渲染器是 Go 写的 `lvctl toimages`（经 VI Server 导出前面板/框图图像和帧数据，产出 `<blob>.windows.json`，
   查看器据此做可平移、可缩放、可切换条件结构分支的“交互式”框图）。Linux 容器渲染结果作为另一种平台（`plat2=linux`）；
4. `build-gallery.py` 写数据文件。

**数据格式**：

| 文件 | 内容 |
|---|---|
| `vi-snapshots/commits.json` | 有快照的提交列表：`sha`、`short`、`message`、`author`、`date`、`vi_count` |
| `vi-snapshots/<sha>/manifest.json` | 该提交的每个 VI：`vi_name`、`group`（顶层目录）、`vi_rel`、`blob`、`commit_sha`、`html` |
| `vi-snapshots/by-blob/<ab>/<blob>.html`（及 `.windows.json`） | 按 blob 存放的快照 |
| `files.json` / VIDiff 的 `changes.json` | `files.json` 记录每个改过 VI 的提交及其各 VI 的 blob，用来找上一版本；`changes.json` 来自 VIDiff，用于树上的改动标记和“只看改动” |

**URL 参数**：`sha` 选提交，`vi` 为 VI 相对路径，`pane=bd|fp` 选前面板/框图，`plat2=windows|linux` 选渲染平台；
另有 `changed=1`（只看改动）、`view=diff`、`lens`。交互时用 `history.replaceState` 同步地址栏，所以任意视图都能直接分享。

**能否直接复用**：不能。

- 仓库根目录没有 LICENSE 文件，README 也没有授权条款，默认保留所有权利，不能复制它的 HTML/JS；
- `actions/snapshots` 需要 Windows runner 和 Windows LabVIEW 镜像（`shell: powershell`、`latest-windows`），
  本仓库的 CI 用的是 Linux 容器 `nationalinstruments/labview:2026q3-linux`。

所以本仓库参考它的**数据模型和交互方式**，查看器和构建脚本全部自行实现。

## 2. 本仓库的实现

```
push 到 main
  └─ LabVIEW CI / pages job
       1. vi_gallery.py prepare  选提交：main 的 first-parent 历史（最多 30 个）+ 打开的 PR head
                                 列出每个提交的 VI 和 blob，缓存未命中的 blob 建 worktree 和渲染清单
       2. LabVIEW Linux 容器      每个提交一个新容器，render_worklist.sh 用 NI 的 PrintToSingleFileHtml
                                 操作把每个 VI 打印成单文件 HTML
       3. vi_gallery.py ingest   把 HTML 拆成 fp/bd/cp/hier PNG + vi.json（说明、控件树、子 VI、修订历史）
       4. vi_gallery.py publish  写 commits.json、<sha>/manifest.json，计算改动状态，拷贝查看器
       5. actions/deploy-pages   以 GitHub Actions 方式发布（Pages 的 source 设为 GitHub Actions）
```

- 缓存：`.vi-store` 用 `actions/cache` 按 blob 保存，之后的运行只渲染新内容的 VI。
- 改动状态：`main` 的提交对比 first parent，PR 对比它与 `main` 的 merge-base；`status` 为
  `added` / `modified` / `removed` / `unchanged`，修改过的 VI 带 `prev_blob` / `prev_data`，供并排对比。
- 不影响原有 job：`static-check`、`mass-compile`、`vi-snapshots`（PR 产物）和 `VIDiff` workflow 保持不变。

### 站点结构

```
index.html  app.css  app.js            查看器（pages/vi-browser/）
snapshots/site.json                    仓库 URL、最新 main 提交、提交列表
snapshots/commits.json                 提交列表（字段兼容 NI，另加 ref/base/changed_count/pr）
snapshots/<sha>/manifest.json          VI 列表（字段兼容 NI，另加 status/ok/data/prev_blob/prev_data）
snapshots/by-blob/<ab>/<blob>/         vi.json、fp.png、bd.png、cp.png、hier.png、snapshot.html（原始快照）
```

### URL 参数

| 参数 | 取值 | 说明 |
|---|---|---|
| `sha` | 完整或前缀 SHA | 省略时为 `main` 最新提交 |
| `vi` | VI 相对路径 | 例如 `ResistanceSweep/SimSMU/Check Limit.vi`；省略时显示总览 |
| `pane` | `fp`、`bd`、`cp`、`sub`、`hier` | 前面板、程序框图、连接器、子 VI、层次结构 |
| `cmp` | `1` | 与改动前的版本并排对比（仅修改过的 VI） |
| `changed` | `1` | 树和总览只显示改动的 VI |

示例：`?sha=442b531353d407378818ccd4bd638673ae8573ad&vi=ResistanceSweep%2FSimSMU%2FCheck+Limit.vi&pane=bd&cmp=1`

### 快捷键

`/` 搜索，`F` / `B` 前面板 / 框图，`[` / `]` 上一个 / 下一个 VI，`+` / `-` / `0` 缩放 / 适应窗口。

要看清小字，点缩放百分比恢复到 100%，或用 `+` 放大；图像会对齐屏幕像素，100% 及以上保留像素边缘。适应窗口时若需要缩小，仍使用平滑缩放。快照是 LabVIEW 导出的位图，放大不会增加原始细节。

### 和 NI 版本的差异

- 快照是 LabVIEW 打印出的静态图片，不是 `lvctl` 的交互式帧数据，所以不能在框图里切换条件结构的分支；
- 只有 Linux 容器一种渲染平台，没有 `plat2`；
- PR 更新不会立即刷新 Pages（部署只在 `main` 上运行），下一次推送到 `main` 或手动运行 `LabVIEW CI` 时一并更新。
