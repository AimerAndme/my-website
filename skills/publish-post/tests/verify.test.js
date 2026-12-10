import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitForLive, waitForDeployRun, escapeHtml } from '../lib/verify.js';

function seqFetch(steps) {
  let i = 0;
  const fetchImpl = async (url) => {
    const step = steps[Math.min(i, steps.length - 1)];
    i++;
    if (typeof step === 'function') return step(url);
    return step;
  };
  fetchImpl.count = () => i;
  return fetchImpl;
}

const html = (t) => new Response(`<html><body><h1>${t}</h1></body></html>`, { status: 200 });

test('轮询：先 404 后 200 且包含标题 → 成功', async () => {
  const f = seqFetch([new Response('nope', { status: 404 }), new Response('nope', { status: 404 }), html('我的标题')]);
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: null,
    fetchImpl: f,
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, true);
  assert.ok(r.elapsedMs >= 0);
});

test('轮询：200 但标题不在页面里 → 继续轮询直到超时', async () => {
  const f = seqFetch([html('别的内容')]);
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: null,
    fetchImpl: f,
    timeoutMs: 1_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'timeout');
});

test('轮询：部署工作流失败 → 立刻停止并带回运行链接', async () => {
  const failedClient = {
    getRunsForHead: async () => [{ id: 9, name: 'Deploy to GitHub Pages', status: 'completed', conclusion: 'failure', htmlUrl: 'https://github.com/o/r/actions/runs/9' }],
  };
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: failedClient,
    fetchImpl: seqFetch([new Response('nope', { status: 404 })]),
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'build');
  assert.equal(r.failedRun.htmlUrl, 'https://github.com/o/r/actions/runs/9');
});

test('R5：部署工作流 cancelled 不算失败，继续等线上地址直到成功', async () => {
  let n = 0;
  const cancelledClient = {
    getRunsForHead: async () => [{ id: 8, name: 'Deploy to GitHub Pages', status: 'completed', conclusion: 'cancelled' }],
  };
  const f = async () => {
    n++;
    return n < 3 ? new Response('nope', { status: 404 }) : html('我的标题');
  };
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: cancelledClient,
    fetchImpl: f,
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, true);
});

test('R5：CI 工作流失败不算这篇文章的构建失败', async () => {
  let n = 0;
  const ciFailed = {
    getRunsForHead: async () => [{ id: 5, name: 'CI', status: 'completed', conclusion: 'failure', htmlUrl: 'u' }],
  };
  const f = async () => {
    n++;
    return n < 2 ? new Response('nope', { status: 404 }) : html('我的标题');
  };
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: ciFailed,
    fetchImpl: f,
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, true);
});

test('S1：标题含 & 和双引号时按转义形式比对', async () => {
  const title = 'A & B "引号"';
  const escaped = escapeHtml(title);
  assert.ok(escaped.includes('&amp;') && escaped.includes('&quot;'));
  const f = async () => new Response(`<h1>${escaped}</h1>`, { status: 200 });
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title,
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: null,
    fetchImpl: f,
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.equal(r.ok, true);
});

test('R4 草稿：waitForDeployRun 等部署工作流成功', async () => {
  const client = {
    getRunsForHead: async () => [{ id: 3, name: 'Deploy to GitHub Pages', status: 'completed', conclusion: 'success', htmlUrl: 'u' }],
  };
  const r = await waitForDeployRun({ client, commitSha: 'SHA', timeoutMs: 60_000, sleep: async () => {} });
  assert.equal(r.kind, 'success');
  assert.equal(r.superseded, false);
});

test('R4 草稿：部署工作流失败 → kind failure 带运行链接', async () => {
  const client = {
    getRunsForHead: async () => [{ id: 4, name: 'Deploy to GitHub Pages', status: 'completed', conclusion: 'failure', htmlUrl: 'u4' }],
  };
  const r = await waitForDeployRun({ client, commitSha: 'SHA', timeoutMs: 60_000, sleep: async () => {} });
  assert.equal(r.kind, 'failure');
  assert.equal(r.failedRun.htmlUrl, 'u4');
});

test('R4 草稿：部署被取消（并发）→ 成功且 superseded', async () => {
  const client = {
    getRunsForHead: async () => [{ id: 4, name: 'Deploy to GitHub Pages', status: 'completed', conclusion: 'cancelled' }],
  };
  const r = await waitForDeployRun({ client, commitSha: 'SHA', timeoutMs: 60_000, sleep: async () => {} });
  assert.equal(r.kind, 'success');
  assert.equal(r.superseded, true);
});

test('R4 草稿：没有 Actions 读权限（403）→ kind unknown', async () => {
  const err = new Error('forbidden');
  err.status = 403;
  const client = { getRunsForHead: async () => { throw err; } };
  const r = await waitForDeployRun({ client, commitSha: 'SHA', timeoutMs: 500, sleep: async () => {} });
  assert.equal(r.kind, 'unknown');
  assert.equal(r.reason, 'no-actions-permission');
});

test('R4 草稿：一直查不到运行 → 超时后 kind unknown', async () => {
  const client = { getRunsForHead: async () => [] };
  const r = await waitForDeployRun({ client, commitSha: 'SHA', timeoutMs: 500, sleep: async () => {} });
  assert.equal(r.kind, 'unknown');
  assert.equal(r.reason, 'no-run-found');
});

test('轮询：文章 404 且首页也 404 → 提示 Pages 可能没启用', async () => {
  const notFound = () => new Response('404', { status: 404 });
  const r = await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'SHA',
    client: null,
    fetchImpl: seqFetch([notFound, notFound, notFound, notFound]),
    timeoutMs: 1_000,
    homeProbeAfterMs: 0,
    sleep: async () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.pagesHint, true);
});

test('轮询：请求带 ?v=commitSha 的缓存穿透参数', async () => {
  const seen = [];
  const f = async (url) => {
    seen.push(url);
    return html('我的标题');
  };
  await waitForLive({
    url: 'https://x.example/posts/a/',
    title: '我的标题',
    homeUrl: 'https://x.example/',
    commitSha: 'DEADBEEF',
    client: null,
    fetchImpl: f,
    timeoutMs: 60_000,
    sleep: async () => {},
  });
  assert.ok(seen[0].includes('?v=DEADBEEF'));
});
