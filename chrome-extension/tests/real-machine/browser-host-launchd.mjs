/**
 * 把常驻浏览器挂到 launchd 下，让它活过交互回合。
 *
 * ## 为什么需要这一步
 * 常驻实例必须能跨回合活着，否则「登录一次、后续复用」根本成立不了：
 *   - `spawn({detached:true}).unref()`：实测活不过调用它的 shell；
 *   - WorkBuddy 后台任务：跑到第 4 分钟被 SIGTERM 掐掉；
 *   - `open -na`：在本环境里下发后连进程都没有。
 * launchd 是 macOS 上唯一能真正"托管长活进程"的机制——它不属于任何会话，
 * 会话结束它照活。
 *
 * ## 关键约束（不能省）
 * 必须**由 Playwright 启动**（带 `--password-store=basic` / `--use-mock-keychain`）。
 * 裸起一个 Chrome 去开同一份 profile，它会用真钥匙串解 mock 密文，解不开就
 * **整罐删掉加密 cookie**——localStorage 明文无伤，正好制造"cookie 型站点全掉、
 * 明文型站点全活"那种假象。见 browser-host.mjs 文件头。
 *
 * ## 用法
 *   node tests/real-machine/browser-host.mjs install   # 装 launchd 作业并启动
 *   node tests/real-machine/browser-host.mjs status
 *   node tests/real-machine/browser-host.mjs uninstall # 停并卸载
 */

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
const RUNTIME_DIR = fileURLToPath(new URL("../../.runtime", import.meta.url));
const LABEL = "com.rmqianwen.browserhost";
const PLIST_PATH = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const PLIST_BODY = join(RUNTIME_DIR, `${LABEL}.plist`);
const LOG_FILE = join(RUNTIME_DIR, "browser-host.log");
const ERR_FILE = join(RUNTIME_DIR, "browser-host.err");

const NODE = process.execPath;

function launchctl(args, { quiet = true } = {}) {
  return execSync(`launchctl ${args}`, { encoding: "utf8", stdio: quiet ? "pipe" : "inherit" });
}

function plistXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE}</string>
    <string>${HERE}</string>
    <string>serve</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${LOG_FILE}</string>
  <key>StandardErrorPath</key><string>${ERR_FILE}</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>${homedir()}</string>
    <key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>
`;
}

export function install() {
  mkdirSync(RUNTIME_DIR, { recursive: true });
  mkdirSync(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(PLIST_BODY, plistXml());
  writeFileSync(PLIST_PATH, plistXml());
  // 已有旧作业先卸干净，避免 KeepAlive 拉起两个实例抢同一个 profile。
  try {
    launchctl(`bootout gui/${process.getuid()}/${LABEL} 2>/dev/null || true`);
  } catch {}
  launchctl(`bootstrap gui/${process.getuid()} ${PLIST_PATH}`);
  launchctl(`kickstart -k gui/${process.getuid()}/${LABEL}`);
  return { label: LABEL, plist: PLIST_PATH, log: LOG_FILE, err: ERR_FILE };
}

export function uninstall() {
  try {
    launchctl(`bootout gui/${process.getuid()}/${LABEL} 2>/dev/null || true`);
  } catch {}
  if (existsSync(PLIST_PATH)) rmSync(PLIST_PATH, { force: true });
  return { label: LABEL, removed: !existsSync(PLIST_PATH) };
}

export function launchdStatus() {
  let state = "unknown";
  try {
    const out = launchctl(`print gui/${process.getuid()}/${LABEL} 2>/dev/null`);
    const m = out.match(/state\s*=\s*(\S+)/);
    const pid = out.match(/pid\s*=\s*(\d+)/);
    if (m) state = m[1];
    return { state, pid: pid ? Number(pid[1]) : null, plist: PLIST_PATH };
  } catch {
    return { state: "未安装", pid: null, plist: PLIST_PATH };
  }
}
