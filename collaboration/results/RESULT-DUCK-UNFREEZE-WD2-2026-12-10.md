# RESULT — duck.ai 解冻执行（W-D2，2026-12-10）

> **授权来源**：2026-12-10 19:25 GMT+8，WorkBuddy 就「千问已冻结，W-D2 下一步走哪个平台？」提问，
> 用户在自由输入项裁定：**「使用 duck.ai」**。选项本身即裁定。
>
> **授权范围**：仅 W-D2 这一场所需打开 duck.ai 的动作——本人登录、L1 预检、L2 只读观测、把 L2 登记进
> `RMR-2026-12-05-01`。按项目规则用**逐命令 `ALLOW_FROZEN=1`** 放行，运行时 `unfrozenBy=ALLOW_FROZEN=1`。
>
> **未授权、未执行**：不改 `ACTIVE_PLATFORM_IDS` 常量；不碰 qianwen / stepfun / kimi / longcat 等其他冻结站；
> 不绕验证码或风控；不替用户或外部试用者登录；不在本回执里宣称 L2 已过。
>
> 🔧 **2026-12-17 修正（W-D2-1 判定改为「duck.ai 匿名可用即可」）**：用户裁定 duck.ai **Free 档匿名可用即可**，
> 不需要登录态。实测 duck.ai 首页在匿名临时 profile 可正常打开并显示输入框；站点无普通账号登录入口，
> 「设置与更多功能 → 升级 → 我有一个订阅」只指向 DuckDuckGo Pro 订阅登录页。
> ⇒ 上文授权范围中的「本人登录」、下方步骤 1 的 `login-window.mjs` 命令，以及
> `l2-send-observer` 的 `--wait-for-login` 参数均作废（该参数只认 cookie/flag 登录信号，duck 匿名态会等到超时）。
> 事实源 `docs/SOURCE-OF-TRUTH.md` §5 已关闭 W-D2-1，runbook 与 onboarding 已同步；原文保留不改。

## 执行命令

已执行（冻结策略验证，2026-12-10）：

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension

# 不带开关：拦截
node -e 'import("./tests/real-machine/freeze-guard.mjs").then(m=>{try{m.guardPlatforms({platform:"duck"})}catch(e){console.log("BLOCKED")}})'

# 带开关：显式放行，unfrozenBy=ALLOW_FROZEN=1
ALLOW_FROZEN=1 node -e 'import("./tests/real-machine/freeze-guard.mjs").then(m=>console.log(JSON.stringify(m.guardPlatforms({platform:"duck"}))))'
```

后续按此顺序执行（登录由**你本人**完成）：

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension

# 1) 本人登录 duck.ai；脚本不做登录判定，只开窗等待
ALLOW_FROZEN=1 \
PROFILE="/Users/raymondna/Library/Application Support/rm-wd2-external-profile" \
URL=https://duck.ai/ WAIT_MIN=20 \
node tests/real-machine/login-window.mjs

# 2) L1 只读预检；只有 outcome=pass 才继续
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=duck \
  --profile-dir="/Users/raymondna/Library/Application Support/rm-wd2-external-profile" \
  --out=../collaboration/results/real-machine-runs/evidence/L1-precheck-duck-2026-12-10.json

# 3) 真人会话时并行启动；--i-will-send 是硬闸门，脚本不注入、不点发送
ALLOW_FROZEN=1 node tests/real-machine/l2-send-observer.mjs --i-will-send \
  --platform=duck \
  --profile-dir="/Users/raymondna/Library/Application Support/rm-wd2-external-profile" \
  --wait-for-login \
  --out=../collaboration/results/real-machine-runs/evidence/L2-wd2-duck-2026-12-10.json
```

## 验证结果

| 项 | 结果 | 证据 |
|---|---|---|
| 用户裁定 | 明确点名 `duck.ai` | 2026-12-10 交互自由输入 |
| 无开关 | `BLOCKED: 平台 duck 已冻结…需用户明确解冻` | 上面命令 1 |
| 有开关 | `allowed=true, active=false, unfrozenBy=ALLOW_FROZEN=1, reason=frozen-but-explicitly-unfrozen` | 上面命令 2 |
| RMR 基线 | `RMR-2026-12-05-01` 中 duck 有 L1 `pass` + L2 `not-run`，`errors 0` | 该 JSON 记录 |
| adapter 存在 | `tests/platforms.mjs:48-55` 注册 `duck`；观测器 `guardPlatforms` 接受 `--platform=duck` | 源码 |
| profile | `~/Library/Application Support/rm-wd2-external-profile`，权限 700，仓库外；`login-window` 空跑起落正常，锁 acquire/release 干净 | 本机磁盘 |
| 未完成 | 本人未登录；L1 预检未跑；L2 未跑；未登记任何新证据 | 本回执不宣称通过 |

## 风险

1. duck.ai 自 2026-11-22 起不在活跃白名单。本次是**按用户点名的一次性放行**，不代表它回到活跃站。
2. 站点可能有反自动化机制。脚本不绕验证码、不伪造登录态；撞 `bot_check` / `login_wall` 就如实记为环境限制，不判 adapter 缺陷。
3. `ALLOW_FROZEN=1` 只作用于单条命令。严禁写进 shell profile、CI 默认值或封装脚本。
4. 新 profile 会保存本人登录 cookie。不进 git、不同步、不外发；会话结束后是否保留由用户决定。
5. 本回执不是 L2 证据。L2 只认真人会话 + 观测器 JSON + 登记进 `RMR-2026-12-05-01`。

## 回滚

- 不做任何常量回滚：本次**没有改** `ACTIVE_PLATFORM_IDS`，冻结态原样保留。
- 停止使用 `ALLOW_FROZEN=1` 即回滚到默认拦截；验证命令 1 应再次输出 `BLOCKED`。
- 不删除任何证据文件。profile 目录如需清理，由用户确认后自行处理；本回执不执行删除。
