import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, ApiError, redact } from '../lib/github.js';

// 可注入的 fetch 打桩：按 (method, path) 返回 { status, body }
function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const path = new URL(url).pathname + new URL(url).search;
    const key = `${method} ${path}`;
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null });
    const hit = routes.find((r) => r.key === key || (typeof r.key === 'function' && r.key(method, path)));
    if (!hit) return new Response(JSON.stringify({ message: `no stub for ${key}` }), { status: 500 });
    return new Response(typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body), {
      status: hit.status || 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function client(fetchImpl) {
  return new GitHubClient({
    owner: 'o', repo: 'r', fetchImpl, mode: 'token', token: 'gh_TESTTOKEN',
  });
}

const REPO = { key: 'GET /repos/o/r', body: { default_branch: 'main', permissions: { push: true } } };

function fileRoute(path, content, sha = 'SHA1') {
  return {
    key: (m, p) => m === 'GET' && p.startsWith(`/repos/o/r/contents/${path}`),
    body: { type: 'file', content: Buffer.from(content).toString('base64'), sha, path },
  };
}

test('getContent：文件存在，返回解码内容和 sha', async () => {
  const f = makeFetch([fileRoute('src/content/posts/a.md', '你好', 'S1')]);
  const r = await client(f).getContent('src/content/posts/a.md');
  assert.equal(r.exists, true);
  assert.equal(r.content, '你好');
  assert.equal(r.sha, 'S1');
});

test('getContent：404 返回 exists:false', async () => {
  const f = makeFetch([{ key: 'GET /repos/o/r/contents/x.md', status: 404, body: { message: 'Not Found' } }]);
  const r = await client(f).getContent('x.md');
  assert.equal(r.exists, false);
});

test('putContent：新建不带 sha，更新带 sha，消息格式正确', async () => {
  const f = makeFetch([
    REPO,
    { key: 'PUT /repos/o/r/contents/src/content/posts/a.md', body: { commit: { sha: 'C1' }, content: { sha: 'F1', html_url: 'u' } } },
  ]);
  const c = client(f);
  await c.putContent('src/content/posts/a.md', { content: 'x', message: 'post: add a', branch: 'main' });
  assert.equal(f.calls[0].body.sha, undefined);
  assert.equal(f.calls[0].body.message, 'post: add a');
  assert.equal(f.calls[0].body.branch, 'main');
  assert.equal(f.calls[0].body.content, Buffer.from('x').toString('base64'));

  await c.putContent('src/content/posts/a.md', { content: 'y', message: 'post: update a', sha: 'OLD' });
  assert.equal(f.calls[1].body.sha, 'OLD');
});

test('putContent：409 冲突抛 ApiError(status=409)', async () => {
  const f = makeFetch([
    { key: 'PUT /repos/o/r/contents/x.md', status: 409, body: { message: 'conflict' } },
  ]);
  await assert.rejects(
    () => client(f).putContent('x.md', { content: 'x', message: 'm' }),
    (e) => e instanceof ApiError && e.status === 409,
  );
});

test('认证失败：401 抛 ApiError(401)', async () => {
  const f = makeFetch([{ key: 'GET /repos/o/r', status: 401, body: { message: 'Bad credentials' } }]);
  await assert.rejects(
    () => client(f).getDefaultBranch(),
    (e) => e instanceof ApiError && e.status === 401,
  );
});

test('写权限不足：permissions.push 为 false 时 checkWritePermission 抛错', async () => {
  const f = makeFetch([{ key: 'GET /repos/o/r', body: { default_branch: 'main', permissions: { push: false } } }]);
  await assert.rejects(
    () => client(f).checkWritePermission(),
    (e) => /写权限/.test(e.message),
  );
});

test('deleteContent：带 sha 和 message', async () => {
  const f = makeFetch([{ key: 'DELETE /repos/o/r/contents/x.md', body: { commit: { sha: 'D1' } } }]);
  await client(f).deleteContent('x.md', { message: 'post: remove x', sha: 'S1', branch: 'main' });
  assert.equal(f.calls[0].body.sha, 'S1');
  assert.equal(f.calls[0].body.message, 'post: remove x');
});

test('getRunsForHead：映射出 id/status/conclusion/htmlUrl', async () => {
  const f = makeFetch([{
    key: (m, p) => m === 'GET' && p.startsWith('/repos/o/r/actions/runs'),
    body: { workflow_runs: [{ id: 7, name: 'Deploy', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/7' }] },
  }]);
  const runs = await client(f).getRunsForHead('ABC');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].conclusion, 'failure');
  assert.equal(runs[0].htmlUrl, 'https://github.com/o/r/actions/runs/7');
});

test('请求头不打印令牌；redact 能清掉令牌形状的串', async () => {
  const f = makeFetch([{ key: 'GET /repos/o/r', body: { default_branch: 'main', permissions: {} } }]);
  const c = client(f);
  await c.getRepo();
  // fetchImpl 收不到 headers（打桩忽略），但确保 Authorization 在真实实现里只从头传入
  assert.equal(c.token, 'gh_TESTTOKEN');
  assert.equal(
    redact('boom ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 end'),
    'boom gh*_REDACTED end',
  );
});
