# 新环境初始化与常用入口（台账 N90）
#
# 入口统一指向 python 脚本，make 只做转发：Windows / 无 make 的环境
# 直接 `python3 scripts/bootstrap.py` 即可，不因为缺 make 而少一条路。

PY ?= python3
EXT_DIR := chrome-extension

.DEFAULT_GOAL := help
.PHONY: help bootstrap bootstrap-all check test test-unit test-e2e lint extension hooks-cron

help: ## 显示本帮助
	@printf '用法: make <target>\n\n'
	@printf '  bootstrap        新环境初始化：pre-commit 两个门禁块 + memory 镜像（幂等）\n'
	@printf '  bootstrap-all    同上，并装 Python 依赖、构建 Chrome 扩展\n'
	@printf '  check            只检查不动文件（CI / 新机自检），未就绪退出码非零\n'
	@printf '  test             全量 pytest\n'
	@printf '  test-unit        只跑单元测试\n'
	@printf '  test-e2e         只跑 e2e\n'
	@printf '  lint             ruff check + format --check\n'
	@printf '  extension        构建 Chrome 扩展（npm install && npm run build）\n'
	@printf '  hooks-cron       打印 memory 近实时同步的 cron 行\n'

bootstrap: ## 新环境初始化（hook + memory）
	$(PY) scripts/bootstrap.py

bootstrap-all: ## 初始化并装依赖、构建扩展
	$(PY) scripts/bootstrap.py --with-deps --with-extension

check: ## 只检查，不改文件
	$(PY) scripts/bootstrap.py --check

test: ## 全量测试
	$(PY) -m pytest tests -q

test-unit: ## 单元测试
	$(PY) -m pytest tests/unit -q

test-e2e: ## e2e 测试
	$(PY) -m pytest tests/e2e -q

lint: ## 风格门禁
	$(PY) -m ruff check .
	$(PY) -m ruff format --check .

extension: ## 构建 Chrome 扩展
	cd $(EXT_DIR) && npm install && npm run build

hooks-cron: ## 打印 memory 同步 cron 行
	$(PY) scripts/install_memory_sync_hook.py --print-cron
