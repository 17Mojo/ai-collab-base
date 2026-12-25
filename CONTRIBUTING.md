# 参与 AI Collab Base 的约定

本文件写给在本仓库动手的人——维护者本人，以及后续接手的协作者。它说明**在这个仓库里干活要遵守什么**，不是通用开源社区模板：本仓库目前只有一位维护者、没有任何外部贡献者，也没有 Code of Conduct / Issue 模板 / 贡献者名录这些社区流程的落点，因此下面只保留**能在这个仓库里真正执行**的约定。

## 📋 目录

- [仓库是什么](#仓库是什么)
- [环境准备](#环境准备)
- [一键初始化](#一键初始化)
- [本地运行](#本地运行)
- [分支与提交约定](#分支与提交约定)
- [提交门禁](#提交门禁)
- [测试与质量门禁](#测试与质量门禁)
- [改动代码前先看测试在守护什么](#改动代码前先看测试在守护什么)
- [文件放置约定](#文件放置约定)
- [结果报告的四段契约](#结果报告的四段契约)
- [OpenSpec 变更流程](#openspec-变更流程)
- [事实源与变更记录](#事实源与变更记录)
- [隐私红线](#隐私红线)
- [硬性禁止](#硬性禁止)

## 仓库是什么

AI Collab Base 是**本地优先（local-first）**的 AI 协作控制面：

```
Chrome Extension ←→ VSCode ←→ FastAPI（本地）←→ SQLite（单文件 data/packs.db）
```

零云依赖、零配置、数据全部留在本机。后端默认跑在 `http://127.0.0.1:18080`，状态存在单个 SQLite 文件里。详见 [`ARCHITECTURE.md`](ARCHITECTURE.md) 与 [`README.md`](README.md)。

本仓库的前身是 `ai-collab-system`，2026-05-11 拆仓而来；两个仓库**零共有提交**，不要指望历史能互相追溯。

## 环境准备

| 依赖 | 版本 | 说明 |
|---|---|---|
| Python | ≥ 3.10 | `pyproject.toml` 的 `requires-python`；CI 矩阵为 3.10 / 3.11 / 3.12 |
| Node.js | 20+ | 扩展构建与测试 |
| Git | 任意近期版本 | |
| make | 任意 | 可选；没有 make 时直接跑 `python3 scripts/bootstrap.py` 等价 |

> 注意标准库 `tomllib` 是 3.11+ 才有的，3.10 上相关代码路径需要单独留意。

依赖安装：

```bash
python3 -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -e ".[dev]"
```

`dev` 额外依赖里 **ruff 锁死在 0.17.5**（锁死原因见 `pyproject.toml` 注释：不锁时 CI 装最新、本地装旧，报出的条数会不一致）。改 ruff 版本必须与「全库 `ruff format` + `ruff check` 通过」放在同一个提交里。

## 一键初始化

新环境第一条命令：

```bash
make bootstrap            # 装两个 pre-commit 门禁块 + 同步 memory 镜像（幂等）
make bootstrap-all        # 同上，再装 Python 依赖、构建 Chrome 扩展
```

没有 make 时等价于：

```bash
python3 scripts/bootstrap.py                # 幂等初始化
python3 scripts/bootstrap.py --with-deps --with-extension
python3 scripts/bootstrap.py --check         # 只检查不动文件；未就绪退出码非零
```

`bootstrap` 是幂等的，重复跑安全。

## 本地运行

```bash
# 后端（工作目录 local-backend/）
cd local-backend
PORT=18080 uvicorn app.main:app --reload --port 18080
# API 文档：http://127.0.0.1:18080/docs

# Chrome 扩展
cd chrome-extension
npm install && npm run build     # 产物在 chrome-extension/dist/
```

CLI 入口统一是 `python3 -m ai_collab.cli`：

```bash
python3 -m ai_collab.cli status --verbose
python3 -m ai_collab.cli orchestration cold-start      # 首次使用：绑定角色
python3 -m ai_collab.cli orchestration status
python3 -m ai_collab.cli orchestration roles activate --role-id AGENT_EXEC --provider claude_code
python3 -m ai_collab.cli orchestration snapshot create --note "备份"
```

角色绑定由 `config/agent-orchestration.json` 编排，但**运行时实际读取的是 `.vscode/ai-collab.json`**——改配置要改运行时读的那份，别改错。

## 分支与提交约定

- 分支名用 `feat/` `fix/` `docs/` `chore/` `test/` 前缀 + 日期，如 `fix/overlay-unknown-reason-20261222`。
- 提交信息用 [Conventional Commits](https://www.conventionalcommits.org/) 格式，**正文用中文**：`feat(scope): 一句话说清改了什么`。
- 不在 `main` 上直接改代码；走分支 + PR。`main` 的合并方式允许 squash / merge commit / rebase 三种。
- 合并后删不删源分支由维护者决定，仓库当前默认**不自动删除**。

## 提交门禁

`pre-commit` 装了两个块（由 `make bootstrap` 装上）：

1. **结果契约门禁（阻断）**：`python3 -m ai_collab.result_gate --staged --quiet`，不通过则中止提交。
2. **memory 镜像检查（告警）**：`python3 scripts/sync_agent_memory.py --check --quiet`，镜像过期只提示，不阻断。

`memory/` 是**只读镜像**，由 `scripts/sync_agent_memory.py` 从 CodeArts 侧记忆单向生成——**不要手工编辑镜像**。改了记忆源之后跑同步脚本。

## 测试与质量门禁

```bash
make test          # 全量 pytest
make test-unit     # 只跑单元测试
make test-e2e      # 只跑 e2e
make lint          # ruff check + ruff format --check
make check-gaps    # 只校验 known_gaps.json 格式（0.2 秒，改完台账就顺手跑）
```

pytest 配置（`pyproject.toml`）：`testpaths = ["tests"]`、`asyncio_mode = "auto"`、标记含 `slow` / `integration` / `live`（`live` 会消耗真实配额、用真实 HOME）。

扩展侧的门禁脚本在 `chrome-extension/package.json` 的 `scripts` 里，常用的有 `npm test`、`npm run lint`、`npm run test:all`、`npm run audit:a11y`、`npm run audit:geometry` 等。

CI（`.github/workflows/`）的 `lint.yml` **只在 push 到 `main` 或对 `main` 提 PR 时运行**；推 feature 分支不触发 CI。

## 改动代码前先看测试在守护什么

改 `ai_collab/` 下任何 `.py` 之前，先 `grep` 相关测试文件确认守护范围；改完**先跑相关测试再跑全套**。

这条不是形式主义：历史上有过一次在单文件里同时发现三处同类字段名错配（属性不存在），其中一处是**静默失效**——程序照跑、功能是错的，运行时不会报错。Python 动态属性把这类错误从「崩溃」降级成「悄悄算错」，所以只有靠测试和明确的字段声明来兜。

发现一次字段名错配后，做**系统性排查**而不是只修那一处：同文件所有属性访问、同模块其它文件、用 dataclass / TypedDict 把字段定死。

## 文件放置约定

| 内容 | 落点 | 禁止 |
|---|---|---|
| 工单 | `collaboration/tasks/TASK_*.md` | 放仓库根目录 |
| 结果报告 | `collaboration/results/RESULT_*.md` | 放仓库根目录 |
| 开发日志 | `logs/claude-code/YYYY-MM/*.md` | 不写日志 |
| 记忆镜像 | `memory/`（只读） | 手工编辑 |

## 结果报告的四段契约

结果报告必须含 PROTOCOL §7.4 的四段：**执行命令 / 验证结果 / 测试结论 / 风险与回滚**，并带可解析的状态行。权威实现在 `ai_collab/result_file_contract.py`。

写之前先自检，别等收口时被拦：

```bash
python3 -m ai_collab.cli tasks check-result --file <path>
```

预检失败就按输出补标题，**不要改判据**。

## OpenSpec 变更流程

`openspec/config.yaml` 是权威来源，含项目上下文与各工件的书写规则。要点：

- 工件落点 `openspec/changes/<change-id>/`，四件套：`proposal.md` / `specs/<capability>/spec.md` / `design.md` / `tasks.md`。
- 每条 requirement 至少一个 `#### Scenario`，WHEN/THEN 格式；新能力（ADDED）必须带 `## Purpose`。
- spec 只写**可观测行为**（输入、输出、错误条件、对外可见的约束），不写类名、函数名、框架选型、实现步骤。
- 场景要写**真实可复现**的触发条件，不要写「系统应当正常工作」这类空话。

```bash
openspec validate <change-id> --strict
openspec status --change <change-id>
```

`openspec update` 刷新技能文件，不改动约定本身。

## 事实源与变更记录

产品现状的**单一事实源**是 [`docs/SOURCE-OF-TRUTH.md`](docs/SOURCE-OF-TRUTH.md)。`README.md` / `CLAUDE.md` 的状态字段一律引用它，不各写一份。

改动状态后在该文件 **§7 变更记录**留一行（日期 / 改了什么 / 依据），依据要写清取证方式与关键命令输出，不写「已更新」了事。

## 隐私红线

- **仓库内不得出现外部试用者的姓名、代号、邮箱**。提到这类参与者一律写「外部试用者」，不要另起代号。
- 提交历史里不引入个人邮箱；作者字段用 `AI-Collab Auditor` 之类的项目内标识。
- 已经发生的泄漏只能靠**重写历史**清除，不能靠「以后不再写」——重写后旧哈希仍可按地址访问，直到远端那份对象消失。
- 交付给外部的包（`collaboration/results/external-user/` 下的 zip）必须先实测不含姓名、代号、邮箱再发。

## 硬性禁止

- 仓库内不得存放外部项目副本——2026-09-26 的事故根因就是 pytest 收集到副本里的测试。
- **不得为了让门禁变绿而修改测试断言或反向改造产品。**
- 不得用「改判据」的方式消掉告警；门禁判据要测**覆盖**（coverage / parsed / collected）而不是测**结果**（findings 这类会随修复而变化的数字）。
- 不得把外部项目代码、密钥或凭据写进仓库。

## 许可证

MIT，见 [`LICENSE`](LICENSE)。
