#!/bin/bash
# 在 LabVIEW 容器内运行：为仓库中每个 VI 生成一个包含前面板和框图图片的单文件 HTML，并生成索引页。
# 依赖 NI 官方示例的 PrintToSingleFileHtml 自定义操作（挂载在 /ni-helper）。
set -u
LV_YEAR="${LV_YEAR:-2026}"
LABVIEW_PATH="/usr/local/natinst/LabVIEW-${LV_YEAR}-64/labviewprofull"
OUT=/workspace/vi-snapshots
mkdir -p "$OUT"
FAILED=0
INDEX="$OUT/index.html"
echo '<!DOCTYPE html><meta charset="utf-8"><title>VI snapshots</title><h1>VI snapshots</h1><ul>' > "$INDEX"

cd /workspace
while IFS= read -r -d '' vi; do
  rel="${vi#./}"
  name="$(echo "$rel" | tr '/ ' '__').html"
  echo "== $rel"
  if LabVIEWCLI -OperationName PrintToSingleFileHtml -LabVIEWPath "$LABVIEW_PATH" \
      -AdditionalOperationDirectory /ni-helper -LogToConsole TRUE \
      -VI "/workspace/$rel" -OutputPath "$OUT/$name" -o -c -Headless && [ -f "$OUT/$name" ]; then
    echo "<li><a href=\"$name\">$rel</a></li>" >> "$INDEX"
  else
    echo "::error::生成快照失败：$rel"
    FAILED=$((FAILED + 1))
  fi
done < <(find . -name '*.vi' -not -path './ni/*' -print0 | sort -z)

echo '</ul>' >> "$INDEX"
exit $FAILED
