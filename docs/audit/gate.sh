#!/usr/bin/env bash
# 启动门禁：一条命令跑完全部门禁项（对齐 .agents/skills/dsh-pet-dev 第 5 步 + M2 的 i18n 项）。
#
# 用法（在仓库根或任意目录均可）：
#   bash docs/audit/gate.sh           # 全量 9 项
#   bash docs/audit/gate.sh quick     # 只跑 typecheck + lint + bundle
#   bash docs/audit/gate.sh strict    # 全量 8 项，已知失败也判失败
#
# 退出码：0 = 全部门禁通过（含"已知失败"降级为警告）；非 0 = 出现了新的失败。
#
# 已知失败（KNOWN_FAIL）：上游 HEAD 7446334 自身不通过的项。
# 现状只有一项：format:check 在 dsh-pet/electron-builder.yml:78
#   期望 identity: '-'，实际 identity: "-"（YAML 引号风格）。
# M0 的硬约束是"不修改任何源码"，所以这里只降级为警告并打印修复提示，
# 已知失败（KNOWN_FAIL）：机制保留，当前为空。
# M0 期唯一一项是 format:check（dsh-pet/electron-builder.yml:78 期望 identity: '-'），
# 已在 M1 开局用一个字符的提交修掉，故不再豁免：任何一项失败都判失败。
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PKG_DIR="$REPO_ROOT/dsh-pet"
MODE="${1:-full}"
KNOWN_FAIL=""

cd "$PKG_DIR" || { echo "[gate] 找不到包目录：$PKG_DIR" >&2; exit 2; }

FAILED=0
step() {
  local label="$1"; shift
  local t0 t1 rc known
  t0=$(date +%s)
  echo "=== [gate] $label"
  "$@"
  rc=$?
  t1=$(date +%s)
  known=0
  case " $KNOWN_FAIL " in *" $label "*) known=1 ;; esac
  if [ "$rc" -ne 0 ]; then
    if [ "$known" -eq 1 ] && [ "$MODE" != "strict" ]; then
      echo "=== [gate] KNOWN-FAIL $label (exit=$rc, $((t1 - t0))s) —— 上游既有问题，不计入失败" >&2
      return 0
    fi
    echo "=== [gate] FAIL $label (exit=$rc, $((t1 - t0))s)" >&2
    FAILED=$rc
    return "$rc"
  fi
  echo "=== [gate] PASS $label ($((t1 - t0))s)"
}

# 第一项：私密信息扫描。任何一步都可以重跑，但密钥一旦进了历史就删不掉——所以最先拦。
step secret-scan   node scripts/check-secrets.mjs --all || exit $FAILED
step typecheck     pnpm run typecheck     || exit $FAILED
step lint          pnpm run lint          || exit $FAILED
step format:check  pnpm run format:check  || exit $FAILED
step check:cycles  pnpm run check:cycles  || exit $FAILED
step check:runtime pnpm run check:runtime || exit $FAILED
step check:openapi pnpm run check:openapi || exit $FAILED
# 语言字典：8 种语言的键集 / 占位符 / 完整性（M2 门禁「8 语言无缺 key」）
step check:i18n    pnpm run check:i18n    || exit $FAILED
if [ "$MODE" != "quick" ]; then
  step unit-tests   pnpm test               || exit $FAILED
  step script-tests pnpm run test:scripts   || exit $FAILED
fi
step bundle        pnpm run bundle        || exit $FAILED

echo "=== [gate] 门禁通过（mode=$MODE${KNOWN_FAIL:+, 已知失败: $KNOWN_FAIL}）"
