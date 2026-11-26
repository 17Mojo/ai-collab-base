# 新环境初始化与常用入口（台账 N90）
#
# 入口统一指向 python 脚本，make 只做转发：Windows / 无 make 的环境
# 直接 `python3 scripts/bootstrap.py` 即可，不因为缺 make 而少一条路。

PY ?= python3
EXT_DIR := chrome-extension

.DEFAULT_GOAL := help
.PHONY: help bootstrap bootstrap-all check test test-unit test-e2e check-gaps lint extension hooks-cron

help: ## 显示本帮助
	@printf '用法: make <target>\n\n'
	@printf '  bootstrap        新环境初始化：pre-commit 两个门禁块 + memory 镜像（幂等）\n'
	@printf '  bootstrap-all    同上，并装 Python 依赖、构建 Chrome 扩展\n'
	@printf '  check            只检查不动文件（CI / 新机自检），未就绪退出码非零\n'
	@printf '  test             全量 pytest\n'
	@printf '  test-unit        只跑单元测试\n'
	@printf '  test-e2e         只跑 e2e\n'
	@printf '  check-gaps       只校验 known_gaps.json 格式（0.2 秒，改完台账就顺手跑）\n'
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

# 台账格式的自查入口（0.2 秒）。
#
# 为什么单独给一条：这个检查本来就在 `tests/unit` 里，位置没错 —— 错的是
# **没人跑**。2026-11-26 发现 13 条 closed 条目缺 `closed_at`，格式门禁
# 红了不知道多少轮，因为那几轮全在 JS 侧工作，`make test-unit` 一次都没跑。
#
# 全量 unit 要 2 分钟（本机沙箱还有别的坑，见 N207），而「我刚把台账改了」
# 这个动作只需要 0.2 秒的确认。成本降下来，它才会真的被执行。
#
# `BASETEMP` 是给受限环境留的口子：某些沙箱里 `/var/folders` 不可写，
# pytest 默认临时目录建不出来（与本目标无关），需要指到别处：
#     make check-gaps BASETEMP="$HOME/.pytest-tmp"
check-gaps: ## 只校验台账格式
	$(PY) -m pytest tests/unit/test_declared_env_and_gaps.py -q $(if $(BASETEMP),--basetemp=$(BASETEMP),)

lint: ## 风格门禁
	$(PY) -m ruff check .
	$(PY) -m ruff format --check .

extension: ## 构建 Chrome 扩展
	cd $(EXT_DIR) && npm install && npm run build

hooks-cron: ## 打印 memory 同步 cron 行
	$(PY) scripts/install_memory_sync_hook.py --print-cron
