#!/usr/bin/env bash
# PreToolUse(Bash) hook：agent 要執行 git commit 時，先跑型別檢查和測試，失敗就擋下（exit 2）。
# 工作區沒有程式相關改動（只改 docs/、TODO.md 等）時直接放行，不浪費 20 秒。
input=$(cat)
cmd=$(jq -r '.tool_input.command // empty' <<<"$input")

# 只攔 git commit（含 git -C <dir> commit、串在 && 後面的情況）
echo "$cmd" | grep -qE '(^|[;&|(]\s*)git( -C [^ ]+)? commit( |$)' || exit 0

# 檢查 commit 實際所在的 checkout（worktree 裡 commit 時不是 $CLAUDE_PROJECT_DIR）：
# git -C <dir> 優先，其次是 commit 前最後一個 cd <dir>，都沒有就用這次指令的 cwd
cd "$(jq -r '.cwd // empty' <<<"$input")" 2>/dev/null || cd "$CLAUDE_PROJECT_DIR" || exit 0
dir=$(sed -nE 's/.*git -C ([^ ]+) commit.*/\1/p' <<<"$cmd")
[ -n "$dir" ] || dir=$(sed -nE 's/(^|.*[;&|(])[[:space:]]*cd +([^ ;&|)]+).*git( -C [^ ]+)? commit.*/\2/p' <<<"$cmd")
dir=${dir//[\"\']/}
dir=${dir/#\~/$HOME}
if [ -n "$dir" ]; then cd "$dir" || exit 0; fi
cd "$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0

# 已暫存或未暫存的改動裡有程式、測試或建置設定才檢查
git status --porcelain | grep -qE ' (src/|scripts/|package(-lock)?\.json|tsconfig|vitest\.config)' || exit 0

if [ ! -d node_modules ]; then
  echo "commit 前檢查失敗：$PWD 沒有 node_modules，型別檢查和測試跑不了。先在這裡 npm ci 再 commit。" >&2
  exit 2
fi

if ! conv_out=$(bash scripts/check-conventions.sh 2>&1); then
  echo "commit 前檢查失敗：違反專案慣例，先修正再 commit。" >&2
  echo "$conv_out" >&2
  exit 2
fi

if ! tsc_out=$(npx tsc --noEmit 2>&1); then
  echo "commit 前檢查失敗：型別檢查沒過，先修正再 commit。" >&2
  echo "$tsc_out" | head -40 >&2
  exit 2
fi

# logs.test.ts 有已知的偶發逾時（TODO.md），失敗先重跑一次，兩次都失敗才擋
if ! test_out=$(bash scripts/test-brief.sh 2>&1) && ! test_out=$(bash scripts/test-brief.sh 2>&1); then
  echo "commit 前檢查失敗：測試沒過，先修正再 commit。（工作區所有改動都算在內；若失敗來自這次不 commit 的改動，請告知使用者由他決定）" >&2
  echo "$test_out" | head -80 >&2
  exit 2
fi

exit 0
