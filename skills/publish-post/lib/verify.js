// 上线确认：轮询文章页直到返回 200 且包含标题；同时盯部署工作流的构建结果。
// 草稿文章不走这里（生产构建不输出它），改用 waitForDeployRun 等部署工作流结束。

const DEFAULT_INTERVAL_MS = 15_000;

// 只有部署工作流的失败才算“这篇没上线”：CI 失败不影响已部署的页面；
// cancelled 是并发部署被新一次取代（cancel-in-progress），内容会随新部署上线，不算失败。
export const DEPLOY_WORKFLOW_NAME = 'Deploy to GitHub Pages';
const FAILED_CONCLUSIONS = ['failure', 'timed_out'];
// 连续这么多次查询都因 403/404 失败，就认定令牌没有 Actions 读权限
export const NO_PERMISSION_ROUNDS = 2;

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findFailedDeployRun(runs) {
  return runs.find((r) => r.name === DEPLOY_WORKFLOW_NAME && r.status === 'completed' && FAILED_CONCLUSIONS.includes(r.conclusion));
}

/**
 * 等这次提交的部署工作流结束。用于草稿文章（线上看不到页面，只能等构建）。
 * 令牌没有 Actions 读权限（查询连续 NO_PERMISSION_ROUNDS 次返回 403/404）时不等超时，直接返回 unknown。
 * @returns {Promise<
 *   { kind: 'success', run?: object, elapsedMs: number } |
 *   { kind: 'failure', failedRun: object, reason: string, elapsedMs: number } |
 *   { kind: 'unknown', reason: string, elapsedMs: number }
 * >}
 */
export async function waitForDeployRun(input) {
  const {
    client, commitSha, timeoutMs, intervalMs = DEFAULT_INTERVAL_MS, sleep = defaultSleep, onTick = () => {},
  } = input;
  const start = Date.now();
  // 最近一次查询是不是因为没权限而失败；连续几次都是就认定没有权限，不再等到超时。
  // 不只看一次：403 也可能是限流这类临时错误，下一次查询成功就照常继续。
  let lastCallPermissionError = false;
  let consecutivePermissionErrors = 0;
  let sawRun = false;

  while (true) {
    let runs = [];
    lastCallPermissionError = false;
    try {
      runs = await client.getRunsForHead(commitSha);
      consecutivePermissionErrors = 0;
    } catch (e) {
      // 403/404：令牌没有 Actions 读权限，查不到工作流。其他错误（网络、5xx）下一轮再查。
      if (e && (e.status === 403 || e.status === 404)) {
        lastCallPermissionError = true;
        if (++consecutivePermissionErrors >= NO_PERMISSION_ROUNDS) {
          return { kind: 'unknown', reason: 'no-actions-permission', elapsedMs: Date.now() - start };
        }
      }
    }
    if (!lastCallPermissionError) {
      const failed = findFailedDeployRun(runs);
      if (failed) {
        return { kind: 'failure', failedRun: failed, reason: `部署工作流失败（${failed.name}）`, elapsedMs: Date.now() - start };
      }
      const done = runs.find((r) => r.name === DEPLOY_WORKFLOW_NAME && r.status === 'completed');
      if (done) {
        // success 正常；cancelled 是被更新的部署取代（内容随新部署上线）。
        return { kind: 'success', run: done, superseded: done.conclusion === 'cancelled', elapsedMs: Date.now() - start };
      }
      if (runs.some((r) => r.name === DEPLOY_WORKFLOW_NAME)) sawRun = true;
    }
    onTick({ elapsed: Date.now() - start });

    if (Date.now() - start >= timeoutMs) {
      if (lastCallPermissionError) return { kind: 'unknown', reason: 'no-actions-permission', elapsedMs: Date.now() - start };
      return { kind: 'unknown', reason: sawRun ? 'run-not-finished' : 'no-run-found', elapsedMs: Date.now() - start };
    }
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - (Date.now() - start))));
  }
}

/**
 * @param {object} input
 * @param {string} input.url 文章页地址（不含 ?v=，函数自己加）
 * @param {string} input.title 文章标题（页面里要能找到；& < > " 会按转义后的形式比对）
 * @param {string} input.homeUrl 整站首页，用于提示 Pages 未启用
 * @param {string} input.commitSha 提交 sha
 * @param {object} input.client GitHubClient（可为 null，跳过 Actions 检查）
 * @param {Function} input.fetchImpl 可注入的 fetch
 * @param {number} input.timeoutMs 最长等待
 * @param {number} [input.intervalMs]
 * @param {Function} [input.sleep] 可注入的等待函数（测试用）
 * @param {Function} [input.onTick]
 * @returns {Promise<{ok:boolean, kind?:string, reason?:string, failedRun?:object, pagesHint?:boolean, elapsedMs:number}>}
 */
export async function waitForLive(input) {
  const {
    url, title, homeUrl, commitSha, client, fetchImpl,
    timeoutMs, intervalMs = DEFAULT_INTERVAL_MS, sleep = defaultSleep, onTick = () => {},
    homeProbeAfterMs = 60_000,
  } = input;
  const fetchF = fetchImpl || globalThis.fetch.bind(globalThis);
  const escapedTitle = escapeHtml(title);
  const start = Date.now();
  let homeProbed = false;
  let pagesHint = false;

  while (true) {
    const elapsed = Date.now() - start;

    // 部署工作流失败才立刻停止等待；cancelled（被新部署取代）继续等线上地址。
    if (client && commitSha) {
      try {
        const failedRun = findFailedDeployRun(await client.getRunsForHead(commitSha));
        if (failedRun) {
          return { ok: false, kind: 'build', reason: `部署工作流失败（${failedRun.name}）`, failedRun, pagesHint, elapsedMs: elapsed };
        }
      } catch { /* Actions 查询失败不影响等待 */ }
    }

    let ok = false;
    try {
      const res = await fetchF(`${url}?v=${commitSha || elapsed}`, { redirect: 'follow' });
      if (res.ok) {
        const body = await res.text();
        // 页面 HTML 会转义 & < > "，两种形式都比一下
        ok = body.includes(title) || body.includes(escapedTitle);
      } else if (res.status === 404 && !homeProbed && elapsed > homeProbeAfterMs) {
        homeProbed = true;
        try {
          const home = await fetchF(homeUrl);
          if (home.status === 404) pagesHint = true;
        } catch { /* 忽略 */ }
      }
    } catch { /* 网络抖动，下一轮再试 */ }

    if (ok) return { ok: true, elapsedMs: Date.now() - start, pagesHint };
    onTick({ elapsed });

    if (Date.now() - start >= timeoutMs) {
      return { ok: false, kind: 'timeout', reason: `等待 ${Math.round(timeoutMs / 1000)} 秒后文章页仍未上线`, pagesHint, elapsedMs: Date.now() - start };
    }
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - (Date.now() - start))));
  }
}
