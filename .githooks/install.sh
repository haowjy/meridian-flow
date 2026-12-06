#!/bin/sh
# A local core.hooksPath would be shared by every worktree, including checkouts of older branches.
# This shim sits in the shared hooks directory and runs each worktree's own .githooks/pre-commit.
common_dir=$(git rev-parse --git-common-dir 2>/dev/null) || exit 0
if [ -n "$(git config --get core.hooksPath)" ]; then
  echo "core.hooksPath is set, so git will not run .githooks/pre-commit; call it from your own hook." >&2
  exit 0
fi
mkdir -p "$common_dir/hooks"
# Hooks lefthook wrote call a lefthook binary that is no longer installed; leave anyone else's hooks alone.
for hook in "$common_dir"/hooks/*; do
  [ -f "$hook" ] && grep -q lefthook "$hook" && rm -f "$hook"
done
cat >"$common_dir/hooks/pre-commit" <<'SHIM'
#!/bin/sh
[ -x .githooks/pre-commit ] || exit 0
exec .githooks/pre-commit "$@"
SHIM
chmod +x "$common_dir/hooks/pre-commit"
