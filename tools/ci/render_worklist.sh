#!/bin/bash
# 在 LabVIEW 容器内运行：按工作清单为一组 VI 生成单文件 HTML 快照，供 VI 浏览器使用。
# 用法：render_worklist.sh <worklist.tsv> <输出目录>
# 工作清单每行：<git blob SHA>\t<容器内 VI 绝对路径>；输出 <输出目录>/<blob>.html。
# 依赖 NI 官方示例的 PrintToSingleFileHtml 自定义操作（挂载在 /ni-helper）。
set -u
LV_YEAR="${LV_YEAR:-2026}"
LABVIEW_PATH="/usr/local/natinst/LabVIEW-${LV_YEAR}-64/labviewprofull"
LIST="$1"
OUT="$2"
mkdir -p "$OUT"
FAILED=0
while IFS=$'\t' read -r blob vi; do
  [ -n "$blob" ] || continue
  echo "== $blob $vi"
  if ! LabVIEWCLI -OperationName PrintToSingleFileHtml -LabVIEWPath "$LABVIEW_PATH" \
      -AdditionalOperationDirectory /ni-helper -LogToConsole TRUE \
      -VI "$vi" -OutputPath "$OUT/$blob.html" -o -c -Headless || [ ! -f "$OUT/$blob.html" ]; then
    echo "::warning::生成快照失败：$vi"
    FAILED=$((FAILED + 1))
  fi
done < "$LIST"
echo "失败 $FAILED 个"
exit 0
