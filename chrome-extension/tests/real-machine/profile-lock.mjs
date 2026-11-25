/**
 * 共享 Chrome profile 的**单实例锁**（N71 ①）
 *
 * ## 为什么需要它
 *
 * N71 的审计结论第 2、3 条：
 *
 * > **cookie 是罐级被重写，不是各自过期。**
 * > `Default/Cookies` 的 `creation_utc` 显示 chatglm.cn(22:49:12-13)、
 * > .baidu.com(22:49:17)、.www.kimi.com(22:49:22)、chat.deepseek.com(22:49:26)
 * > 在**同一瞬间**重建；`.baidu.com` 的 `BDUSS`（一年期持久 cookie）**直接消失**。
 *
 * 而「并发共用 profile 的物理通路已证」：
 *
 * > 两个实例同时 `launchPersistentContext` 同一目录，**两个都能起来**
 * > （ProcessSingleton 未拦住）。
 *
 * ⇒ 两个实例同时开同一 profile ⇒ 各自写 `Default/Cookies` ⇒
 * **后写的覆盖先写的** ⇒ 登录态被无声抹掉。
 *
 * 2026-11-20 当天又复现了一次：后台跑 L2 的同时前台跑探针，
 * 两边都起得来（我亲眼见过「Chrome 起不来 / kill EPERM」的报错，
 * 就是两个实例抢同一 profile）。
 *
 * ## 为什么不能用 Chromium 自带的 SingletonLock
 *
 * N71 已实测：两个实例同时打开同一目录**都能起来** —— 它拦不住。
 * （Chromium 的 SingletonLock 是给「同一个 Chrome 用户手动开两个窗口」用的，
 * 而 `launchPersistentContext` 走的是自动化路径，行为不同。）
 *
 * ## 锁的实现：mkdir 的原子性
 *
 * `mkdir` 在 POSIX 上是**原子的**：并发创建同一目录，**有且只有一个**成功。
 * 实测（20 并发）⇒ 成功 1 / 失败 19。
 *
 * ⇒ 用「创建一个锁目录」当锁：
 * - 拿到锁 ⇒ 目录里的 `owner.json` 写上自己的 pid/时间/用途；
 * - 拿不到 ⇒ 读 `owner.json`，**如实报出「谁占着」**（不是只说「被占用」）。
 *
 * ## 锁会「留下」怎么办
 *
 * 进程被强杀（WorkBuddy 回收后台任务）时锁目录会留下。
 * ⇒ 锁里存 pid + 心跳时间；`forceAcquire` 判定「pid 已不存在」或
 * 「心跳超时」⇒ 视为**陈旧锁**，可以接管（并留痕）。
 *
 * ⚠️ **不静默接管**：接管会把「上一任是谁、什么时候」写进 `stolen.json`，
 * 事后可查。N71 要的正是「把两个实例重叠变成可读的事件」。
 *
 * ## 用法
 *
 * ```js
 * const lock = acquireProfileLock(PROFILE, { purpose: "l2-platform-auto" });
 * if (!lock.acquired) {
 *   console.error(`[profile-lock] ${PROFILE} 正被 ${lock.holder} 占用，拒绝并发`);
 *   process.exit(3);
 * }
 * try {
 *   // ... 用 profile ...
 * } finally {
 *   lock.release();
 * }
 * ```
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** 锁目录名（放在 profile 里，与 Chromium 自己的锁并存但不冲突） */
export const LOCK_DIR_NAME = ".ai-collab-profile-lock";

/** 心跳超时：超过这个时间没更新心跳 ⇒ 视为陈旧锁（进程被强杀了） */
export const STALE_MS = 5 * 60 * 1000;

/**
 * 事件日志的文件名（放在 profile 根目录，**不在**锁目录里 ——
 * 锁目录会被删掉，事件必须活得更久）。
 */
export const EVENTS_FILE_NAME = ".ai-collab-profile-events.jsonl";

/**
 * 往 profile 的事件日志里追加一行（**append-only**）。
 *
 * ## 它回答什么问题（N71 ⑥）
 *
 * 台账 N71 的第 6 条：「审计里唯一待取证的一环（21:50 前后**谁重写了 cookie 库**）」。
 *
 * ⇒ 每次有人**打开这个 profile**（也就是可能改写 `Default/Cookies`），
 *   都得留下「**什么时候、哪个 pid、干什么用**」的记录。
 *
 * ⇒ 而 N71① 已经保证「**所有**开浏览器的脚本都必须走 `launchGuardedContext`」
 *   ⇒ **这份日志的覆盖面是完整的**（不是"大部分脚本都记了"）。
 *
 * ## 为什么是 JSONL（不是 JSON）
 *
 * append-only 才是**证据**：每次追加写一行 ⇒ 中途崩溃不会损坏已有记录
 * ⇒ 也不会「重写文件时把别的进程的行抹掉」。
 *
 * @param {string} profilePath
 * @param {object} event
 */
export function appendProfileEvent(profilePath, event) {
  const file = join(profilePath, EVENTS_FILE_NAME);
  const line =
    JSON.stringify({
      at: new Date().toISOString(),
      pid: process.pid,
      ...event,
    }) +
    "\n";
  try {
    appendFileSync(file, line, "utf8");
  } catch {
    // 记不下来**不能**影响主流程（锁是主流程，证据是副产物）
  }
}

/**
 * 读 profile 的事件日志（事后取证用）。
 *
 * @param {string} profilePath
 * @returns {object[]}
 */
export function readProfileEvents(profilePath) {
  const file = join(profilePath, EVENTS_FILE_NAME);
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null; // 半行（崩溃时）⇒ 跳过，不猜
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 判断一个 pid 是否还活着。
 *
 * ⚠️ `process.kill(pid, 0)` 在 EPERM 时说明**进程存在但权限不足**（不是不存在）
 * ⇒ 必须把 EPERM 当作「还活着」，只有 ESRCH 才算死了。
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM ⇒ 进程存在（只是我们没权限发信号）
    return err?.code === "EPERM";
  }
}

/**
 * 取共享 profile 的单实例锁。
 *
 * @param {string} profilePath - profile 目录
 * @param {object} [opts]
 * @param {string} [opts.purpose] - 用途（写进 owner.json，便于事后追责）
 * @param {boolean} [opts.force] - 遇到陈旧锁时是否接管
 * @param {number} [opts.staleMs]
 * @returns {{
 *   acquired: boolean,
 *   lockDir: string,
 *   holder: string|null,
 *   holderInfo: object|null,
 *   stolen: boolean,
 *   reason: string|null,
 *   heartbeat: () => void,
 *   release: () => void,
 * }}
 */
export function acquireProfileLock(profilePath, opts = {}) {
  const { purpose = "unknown", force = false, staleMs = STALE_MS } = opts;
  const lockDir = join(profilePath, LOCK_DIR_NAME);
  const ownerFile = join(lockDir, "owner.json");
  const stolenFile = join(lockDir, "stolen.json");

  const heartbeat = () => {
    try {
      writeFileSync(
        ownerFile,
        JSON.stringify({ pid: process.pid, purpose, at: new Date().toISOString() }, null, 2),
      );
    } catch {
      // 心跳写不进去不影响持锁（锁目录本身还在）
    }
  };

  const release = () => {
    // ★ 记事件（N71 ⑥）：**释放**的时刻同样重要 ——
    //   「cookie 库是在浏览器还开着的时候被改的，还是在关的时候被 flush 的」
    //   ⇒ 这两个时刻对得上，才能判断改写发生在哪个阶段。
    appendProfileEvent(profilePath, {
      event: "release",
      purpose,
      profile: profilePath,
    });
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch {
      // 释放失败就留着 —— 下次会被判为陈旧锁并接管
    }
  };

  // ① 尝试原子地创建锁目录
  //
  // 先预建 profile 目录本身。它可能**还不存在**：Playwright 是启动时才创建 profile，
  // 而 `/tmp` 会被系统定期清理。实测 2026-11-25：`/tmp` 清过一次之后，`gate:ax`
  // 与 `gate:a11y` 全都报
  //   `[profile-lock] 拒绝并发开 /tmp/ai-collab-ax-profile  持有者：null`
  // —— 把「父目录不存在（ENOENT）」说成了「另一个实例在跑」，而照着这句话去开
  // `PROFILE_LOCK_FORCE=1` 恰恰是最危险的动作：万一真是并发，强制接管会把两份
  // profile 的 cookie 互抹（正是 N71 要防的事）。
  //
  // 单独 try：预建失败不能吞掉后面的错误语义，更不能让 EEXIST 混进「锁已被持有」
  // 这条分支（那是「有人占着」的意思，不是「目录建不出来」）。
  try {
    mkdirSync(profilePath, { recursive: true });
  } catch {
    // 建不出来就算了，交给下面的 mkdirSync(lockDir) 报真实原因
  }

  try {
    mkdirSync(lockDir);
    heartbeat();
    // ★ 记事件（N71 ⑥）：谁在什么时候动了这份 profile。
    //   开门 ⇒ 可能改写 Default/Cookies ⇒ 这就是「谁重写了 cookie 库」的线索。
    appendProfileEvent(profilePath, {
      event: "acquire",
      purpose,
      profile: profilePath,
    });
    return {
      acquired: true,
      lockDir,
      holder: null,
      holderInfo: null,
      stolen: false,
      reason: null,
      heartbeat,
      release,
    };
  } catch (err) {
    if (err?.code !== "EEXIST") {
      return {
        acquired: false,
        lockDir,
        holder: null,
        holderInfo: null,
        stolen: false,
        reason: `创建锁目录失败：${err?.message || String(err)}`,
        heartbeat: () => {},
        release: () => {},
      };
    }
  }

  // ② 锁已存在 ⇒ 读出持有者信息
  let info = null;
  try {
    info = JSON.parse(readFileSync(ownerFile, "utf8"));
  } catch {
    info = null;
  }

  // ③ 判断是不是陈旧锁
  const pidAlive = info?.pid ? isPidAlive(info.pid) : false;
  const ageMs = info?.at ? Date.now() - Date.parse(info.at) : Infinity;
  const stale = !pidAlive || ageMs > staleMs;

  // ★ 默认**自动接管**陈旧锁（2026-11-20 实测后调整）：
  //
  // 原设计是「陈旧锁也要 force 才接管」—— 实测发现这很难用：
  // 进程被 SIGKILL 后锁必然留下 ⇒ 每个后续实例都得手动加
  // `PROFILE_LOCK_FORCE=1` ⇒ 实际上等于「锁经常把 workflow 挡住」。
  //
  // ⇒ 改成：**持有进程确实已死 ⇒ 自动接管，但大声留痕**：
  //   - 打印「接管了陈旧锁，上一任是谁」；
  //   - 写 `stolen.json`（可事后查）。
  //
  //   只有「持有进程**还活着**」才拒绝 —— 那才是真正的并发，必须挡。
  //
  // ⚠️ 「心跳超时但进程还活着」算**真并发**（进程卡死了但没退）⇒ 拒绝接管。
  //   那种情况要人工确认（force=true）。
  // 「可以自动接管」= **锁已陈旧** 且 **持有进程不活着**。
  //   ⚠️ `pidAlive` 为 false 时包含两种情况：
  //     ① 有 pid 且进程已死 ⇒ 明确的陈旧锁
  //     ② **没有 pid**（持有者信息缺失/损坏）⇒ 也当陈旧处理 ——
  //        否则一个写坏 owner.json 的锁会**永久卡住**这份 profile。
  //   ⇒ 只有「进程还活着」才算真并发。
  const canAutoTakeover = stale && !pidAlive;
  if (canAutoTakeover || (stale && force)) {
    // 接管 —— 但**留痕**
    //
    // ⚠️ **顺序要紧：先删锁目录，再写留痕**（2026-11-20 实测踩到）：
    //   先写 `stolen.json` 再 `rmSync(lockDir, {recursive:true})`
    //   ⇒ 整个锁目录被删掉 ⇒ **留痕自己把自己删了**（ENOENT）。
    const staleWhy = !pidAlive
      ? "持有进程已不存在"
      : `心跳超时 ${Math.round(ageMs / 1000)}s`;
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch {
      // 删不掉就直接再试一次创建
    }
    // ★ 顺序：**先建目录，再写留痕**（2026-11-20 实测踩到两次）：
    //   ① 先写 stolen.json 再删目录 ⇒ 留痕被自己删掉；
    //   ② 先写 stolen.json 再建目录 ⇒ 目录还不存在 ⇒ 写失败被 catch 吞掉 ⇒ 留痕丢失。
    try {
      mkdirSync(lockDir);
    } catch {
      // 建不出来就靠下面的 mkdirSync 再试
    }
    try {
      writeFileSync(
        stolenFile,
        JSON.stringify(
          {
            stolenAt: new Date().toISOString(),
            previous: info,
            by: { pid: process.pid, purpose },
            why: staleWhy,
          },
          null,
          2,
        ),
      );
    } catch {
      // 留痕失败也要继续接管（否则锁会永久卡住）
    }
    try {
      heartbeat();
      appendProfileEvent(profilePath, {
        event: "stolen",
        purpose,
        profile: profilePath,
        previousPid: info?.pid ?? null,
        previousPurpose: info?.purpose ?? null,
        why: staleWhy,
      });
      return {
        acquired: true,
        lockDir,
        holder: info?.pid ? `pid ${info.pid}（${info.purpose || "?"}）` : null,
        holderInfo: info,
        stolen: true,
        reason: !pidAlive ? "持有进程已不存在（陈旧锁）" : `心跳超时（陈旧锁）`,
        heartbeat,
        release,
      };
    } catch (err2) {
      return {
        acquired: false,
        lockDir,
        holder: info?.pid ? `pid ${info.pid}（${info.purpose || "?"}）` : null,
        holderInfo: info,
        stolen: false,
        reason: `陈旧锁接管失败：${err2?.message || String(err2)}`,
        heartbeat: () => {},
        release: () => {},
      };
    }
  }

  // ④ 锁是活的（或心跳超时的活进程）⇒ 拒绝
  //    ★ 也记一笔：**「谁被拒了」+「当时占着的是谁」** ——
  //    这两条信息一起，就是「两个实例重叠」的可读证据（N71 ⑥）。
  appendProfileEvent(profilePath, {
    event: "rejected",
    purpose,
    profile: profilePath,
    holderPid: info?.pid ?? null,
    holderPurpose: info?.purpose ?? null,
    holderAlive: pidAlive,
  });
  return {
    acquired: false,
    lockDir,
    holder: info?.pid
      ? `pid ${info.pid}（${info.purpose || "?"}）${pidAlive ? " 仍在运行" : ""}`
      : "（持有者信息缺失）",
    holderInfo: info,
    stolen: false,
    reason: pidAlive
      ? `锁被活跃进程持有（pid ${info.pid}）—— 这是真并发，必须挡`
      : "锁被活跃进程持有",
    heartbeat: () => {},
    release: () => {},
  };
}

/**
 * 便捷包装：拿不到锁就**直接退出**（非零码），并把持有者说清楚。
 *
 * 退出码 3 是刻意的：与「浏览器起不来」的其它退出码区分开，
 * 这样一眼能看出「是锁挡住了，不是环境坏了」。
 *
 * @param {string} profilePath
 * @param {object} [opts]
 * @returns {ReturnType<typeof acquireProfileLock>}
 */
export function requireProfileLock(profilePath, opts = {}) {
  const lock = acquireProfileLock(profilePath, opts);
  if (!lock.acquired) {
    console.error(
      `[profile-lock] 拒绝并发：${profilePath}\n` +
        `  持有者：${lock.holder}\n` +
        `  原因：${lock.reason}\n` +
        `  ⇒ 两个实例同时开同一 profile 会互相抹掉 cookie（N71）。` +
        `请先结束另一个实例；确认它已死可用 force=true 接管陈旧锁。`,
    );
    process.exit(3);
  }
  return lock;
}


/**
 * 在「**即将自己开浏览器**」的场景取锁；在「接常驻实例」的场景**不取**。
 *
 * ## 为什么要有这个区分
 *
 * - **常驻实例**（`browser-host.mjs`）**长期持有** profile ⇒ 它就是这份 profile 的
 *   「主人」。此时再取一把独占锁，等于**自己跟自己抢锁**。
 * - **自己开浏览器的脚本** ⇒ 必须互斥：两个实例同时开同一 profile，
 *   各自写 `Default/Cookies` ⇒ 后写的覆盖先写的 ⇒ 登录态被无声抹掉（N71 第 3 条）。
 *
 * ⇒ 判据是「**这次会不会自己开浏览器**」，不是「用不用 profile」。
 *
 * @param {string} profilePath
 * @param {object} opts
 * @param {boolean} opts.willLaunchOwn - 这次是否自己开浏览器
 * @param {string} [opts.purpose]
 * @param {boolean} [opts.force]
 * @returns {ReturnType<typeof acquireProfileLock>}
 */
export function lockIfLaunchingOwn(profilePath, { willLaunchOwn, purpose = "unknown", force = false } = {}) {
  if (!willLaunchOwn) {
    // 接常驻实例：不取锁（常驻实例就是持有者）
    return {
      acquired: true,
      lockDir: null,
      holder: null,
      holderInfo: null,
      stolen: false,
      reason: "接常驻实例，不取锁",
      heartbeat: () => {},
      release: () => {},
    };
  }
  return acquireProfileLock(profilePath, { purpose, force });
}


/**
 * **带锁**地开一个持久 context。
 *
 * ## 为什么要有这个包装
 *
 * 16 个真机脚本各自 `chromium.launchPersistentContext(...)` ——
 * 逐个手工加锁容易漏，而且**漏了没人知道**（N71 的教训：
 * 问题存在了很久才被发现）。
 *
 * ⇒ 提供**唯一入口**，让「开持久 context」这件事**必然**经过锁。
 *
 * ## 退出码
 *
 * 拿不到锁时 **exit 3**（刻意与其他退出码区分）：
 * 一眼能看出「是锁挡住了」，而不是「环境坏了」「页面变了」。
 *
 * @param {import("playwright").chromium} chromium
 * @param {string} profilePath
 * @param {object} launchOptions
 * @param {object} [opts]
 * @param {string} [opts.purpose]
 * @param {boolean} [opts.force]
 * @returns {Promise<object>} **context 本身**（与 launchPersistentContext 同形）
 */
export async function launchGuardedContext(chromium, profilePath, launchOptions, opts = {}) {
  const { purpose = "guarded-launch", force = process.env.PROFILE_LOCK_FORCE === "1" } = opts;
  const lock = acquireProfileLock(profilePath, { purpose, force });
  if (!lock.acquired) {
    console.error(
      `[profile-lock] 拒绝并发开 ${profilePath}\n` +
        `  持有者：${lock.holder}\n` +
        `  原因：${lock.reason}\n` +
        `  ⇒ 两个实例同时开同一 profile 会互相抹掉 cookie（N71）。` +
        `请先结束另一个实例；确认它已死可用 PROFILE_LOCK_FORCE=1 接管陈旧锁。`,
    );
    process.exit(3);
  }
  if (lock.stolen) {
    console.warn(
      `[profile-lock] 接管了陈旧锁（${lock.reason}）；上一任：${lock.holder}`,
    );
  }
  // ★ 先清 **Chromium 自己的** SingletonLock 残留（2026-11-20 实测踩到）：
  //   上一个实例被 SIGKILL ⇒ `SingletonLock` 残留 ⇒ 这次启动直接
  //   `Failed to create a ProcessSingleton` ⇒ exitCode=21 ⇒ profile 用不了。
  //
  //   ⚠️ 只在「持锁的那个 pid 已死」时才清（cleanSingletonLock 自己判）。
  const singleton = cleanSingletonLock(profilePath);
  if (singleton.removed.length) {
    console.warn(
      `[profile-lock] 清理了 Chromium 的 Singleton 残留：${singleton.removed.join(", ")}` +
        `（${singleton.reason}）`,
    );
  }

  // ⚠️ **启动失败也必须释放锁**（2026-11-20 实测踩到）：
  //   `launchPersistentContext` 失败时（最常见：Chromium 的 `SingletonLock` 残留
  //   ⇒ `Failed to create a ProcessSingleton` ⇒ exitCode=21），
  //   context **根本没建出来** ⇒ `context.on("close")` 永远不会触发
  //   ⇒ 锁目录留在磁盘上 ⇒ 下一个实例看到的是「陈旧锁」。
  //
  //   ⇒ 启动失败时显式释放。
  let context;
  try {
    context = await chromium.launchPersistentContext(profilePath, launchOptions);
  } catch (err) {
    lock.release();
    throw err;
  }

  // ★ 锁的释放挂在 **context 的 close 事件**上，而不是指望调用点记得调 release。
  //
  // 为什么：16 个脚本各有各的关闭路径（有的是 `finally { await context.close() }`，
  // 有的是 `await ctx.close()`，有的在异常分支里提前 return）——
  // 逐个改调用点**易漏**，漏一个就留下一个陈旧锁，把 profile 卡住。
  //
  // ⇒ 挂在 context 自己身上：无论怎么关，锁都会跟着释放。
  //
  // ⚠️ `context.close()` 不触发 `close` 事件（那是 browser 的事件），
  //   所以这里同时挂 `context.on("close")` **和** 提供显式 release。
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    lock.release();
  };
  context.on("close", releaseOnce);

  // ⚠️ 进程被 **kill** 时（SIGTERM/SIGKILL）context 的 close 事件不会触发
  //   ⇒ 锁留在磁盘上 ⇒ 下一个实例看到陈旧锁。
  //
  //   ⇒ 挂退出钩子：SIGTERM/SIGINT/exit 时尽力释放。
  //   ⚠️ SIGKILL（-9）**无法捕获** ⇒ 那一条只能靠「陈旧锁接管」兜底
  //   （持有进程已不存在 ⇒ 可 force 接管）。
  const onSignal = () => {
    releaseOnce();
    process.exit(0);
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  process.once("exit", releaseOnce);

  // ★ 直接返回 **context 本身**（不是 `{context, release}`）——
  //   这样它与 `chromium.launchPersistentContext(...)` **同形**，
  //   现有 16 个调用点不用改一行。
  //
  //   2026-11-20 实测踩到：早先返回 `{context, release}` ⇒
  //   调用方拿到的是包装对象 ⇒ `context.newPage is not a function`。
  //
  //   `release` 挂在 context 上（`context.__releaseProfileLock`），
  //   锁本身也挂在 `context.on("close")` 上 ⇒ 怎么关都会释放。
  context.__releaseProfileLock = async () => {
    await context.close().catch(() => {});
    releaseOnce();
  };
  return context;
}


/**
 * 清理 **Chromium 自己的** `SingletonLock` 残留。
 *
 * ## 为什么需要它
 *
 * Chromium 自己在 profile 根目录放三个符号链接：
 * `SingletonLock` / `SingletonCookie` / `SingletonSocket`，
 * 用来保证「同一个 profile 同时只有一个浏览器实例」。
 *
 * **进程被强杀（SIGKILL）时它们会留下** ⇒ 下一个实例启动时：
 *
 * ```
 * Failed to create /…/SingletonLock: File exists (17)
 * Failed to create a ProcessSingleton for your profile directory.
 * … Aborting now to avoid profile corruption.   ← exitCode=21
 * ```
 *
 * ⇒ profile **彻底用不了**，除非手动删掉这三个链接。
 *
 * ⚠️ **注意**：N71 已实测「两个实例同时开同一目录**都能起来**」——
 *   所以这个机制**不是**我们能依赖的并发保护（它有时拦得住、有时拦不住）。
 *   ⇒ 它只用来清理残留，真正的互斥靠本模块的锁。
 *
 * ## 安全前提
 *
 * **只有确认没有活着的浏览器在用这个 profile 时才删** ——
 * 否则会把「正在运行的实例」的锁删掉，让第二个实例真的并发起来。
 * 判据：`SingletonLock` 指向的 `host-pid` 里的 pid 是否还活着。
 *
 * @param {string} profilePath
 * @param {object} [opts]
 * @param {boolean} [opts.force] - 不检查 pid 存活就删（危险）
 * @returns {{removed: string[], skipped: string[], reason: string}}
 */
export function cleanSingletonLock(profilePath, opts = {}) {
  const { force = false } = opts;
  const removed = [];
  const skipped = [];
  const names = ["SingletonLock", "SingletonCookie", "SingletonSocket"];

  // 读 SingletonLock 指向的 pid：`hostname-PID`
  let lockPid = null;
  const lockPath = join(profilePath, "SingletonLock");
  try {
    const target = readFileSync(lockPath, "utf8").trim();
    const m = /-(\d+)$/.exec(target);
    if (m) lockPid = Number(m[1]);
  } catch {
    lockPid = null;
  }

  if (!force && lockPid && isPidAlive(lockPid)) {
    return {
      removed: [],
      skipped: names,
      reason: `pid ${lockPid} 还在用这个 profile，不动它的 Singleton 锁`,
    };
  }

  for (const name of names) {
    const p = join(profilePath, name);
    if (!existsSync(p)) continue;
    try {
      rmSync(p, { force: true });
      removed.push(name);
    } catch (err) {
      skipped.push(`${name}（${err?.code || err?.message}）`);
    }
  }

  return {
    removed,
    skipped,
    reason: lockPid
      ? `pid ${lockPid} 已不存在 ⇒ 锁是残留的`
      : "没有可读的 SingletonLock（本来就不存在或读不到）",
  };
}
