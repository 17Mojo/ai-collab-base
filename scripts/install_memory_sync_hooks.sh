#!/usr/bin/env sh
# 兼容入口（台账 N90）。真实实现已迁到 install_memory_sync_hook.py：
# 旧版用 `cat > .git/hooks/pre-commit` 整文件覆盖，会把后装的 result-gate 块
# （N89）一起抹掉。现在按标记块维护，安装顺序无关。
exec python3 "$(cd "$(dirname "$0")" && pwd)/install_memory_sync_hook.py" "$@"
