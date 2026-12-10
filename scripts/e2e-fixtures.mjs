#!/usr/bin/env node
// 对指定分支做一次真实的接口联调（不是打桩）：
// 新建一篇文章和一张图片 → 读回来 → 更新它 → 验证无变化检测 → 通过接口删除。
// 输出贴进 PR 用；任何情况下不打印令牌。
// 用法：node scripts/e2e-fixtures.mjs --branch <工作分支>
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubClient } from '../skills/publish-post/lib/github.js';
import { runPublish, EXIT } from '../skills/publish-post/lib/publish.js';

const args = process.argv.slice(2);
const branch = args[args.indexOf('--branch') + 1];
if (!branch || !args.includes('--branch')) {
  console.error('用法：node scripts/e2e-fixtures.mjs --branch <工作分支>（不要用 main）');
  process.exit(2);
}
if (branch === 'main') {
  console.error('不要对 main 做联调；用你自己的工作分支。');
  process.exit(2);
}

const SLUG = `e2e-fixture-${Date.now().toString(36)}`;
const tmp = mkdtempSync(join(tmpdir(), 'pp-e2e-'));
const articlePath = join(tmp, `${SLUG}.md`);
const imgPath = join(tmp, 'tiny.png');
// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
writeFileSync(imgPath, PNG);

const ARTICLE_V1 = [
  '---',
  `title: "E2E 联调：${SLUG}"`,
  'date: "2026-12-10"',
  'summary: "发布 skill 真实接口联调用的临时文章，稍后会删除。"',
  'topics: [agent]',
  '---',
  '',
  '这是联调文章第一版。',
  '',
  '![tiny](./tiny.png)',
  '',
].join('\n');
const ARTICLE_V2 = ARTICLE_V1.replace('第一版', '第二版（已更新）');

let step = 0;
const stepLog = (name, obj) => {
  step++;
  console.log(`\n[${step}] ${name}`);
  if (obj !== undefined) console.log(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
};
const summary = { pass: [], fail: [] };
const expect = (name, cond, detail) => {
  if (cond) { summary.pass.push(name); console.log(`    ✓ ${name}`); }
  else { summary.fail.push(name); console.log(`    ✗ ${name}${detail ? '：' + detail : ''}`); }
};

let client;
try {
  client = await GitHubClient.detect({ owner: 'AimerAndme', repo: 'my-website' });
  stepLog('认证探测', `mode=${client.mode}`);
  expect('拿到可用认证', true);
} catch (e) {
  stepLog('认证探测', '失败：' + e.message);
  process.exit(3);
}

const POST_REPO_PATH = `src/content/posts/${SLUG}.md`;
const IMG_REPO_PATH = `src/assets/posts/${SLUG}/tiny.png`;
const cleanupShas = {};

try {
  // 1. 新建（发布第一版）
  writeFileSync(articlePath, ARTICLE_V1);
  stepLog(`publish 新建（--branch ${branch} --no-verify）`);
  let r = await runPublish({ filePath: articlePath, branch, noVerify: true });
  console.log(r.report);
  expect('新建退出码 0', r.exitCode === EXIT.OK, `exit=${r.exitCode}`);

  // 2. 读回来
  stepLog('读回文章与图片');
  const post = await client.getContent(POST_REPO_PATH, branch);
  const img = await client.getContent(IMG_REPO_PATH, branch);
  expect('文章已存在', post.exists);
  expect('文章内容与本地一致（图片引用已改写为仓库内相对路径）',
    post.exists && post.content.includes('../../assets/posts/') && post.content.includes('第一版'),
    post.exists ? post.content.split('\n').slice(-3).join('|') : '');
  expect('图片已上传到文章自己的目录', img.exists, IMG_REPO_PATH);
  if (post.exists) cleanupShas.post = post.sha;
  if (img.exists) cleanupShas.img = img.sha;

  // 3. 无变化检测（内容相同 → 退出码 0，报告“已发布，无变化”）
  stepLog('publish 同内容再发（无变化检测）');
  r = await runPublish({ filePath: articlePath, branch, noVerify: true });
  console.log(r.report);
  expect('无变化退出码 0', r.exitCode === EXIT.OK);
  expect('报告写明无变化', r.report.includes('无变化'));

  // 4. 内容不同且不带 --update → 退出码 4
  writeFileSync(articlePath, ARTICLE_V2);
  stepLog('publish 内容变化但不带 --update（应拒绝）');
  r = await runPublish({ filePath: articlePath, branch, noVerify: true });
  console.log(r.report);
  expect('已存在被拒：退出码 4', r.exitCode === EXIT.NEEDS_UPDATE, `exit=${r.exitCode}`);

  // 5. --update 更新
  stepLog('publish --update（应更新成功）');
  r = await runPublish({ filePath: articlePath, branch, update: true, noVerify: true });
  console.log(r.report);
  expect('更新退出码 0', r.exitCode === EXIT.OK);
  const post2 = await client.getContent(POST_REPO_PATH, branch);
  expect('更新后的内容读回一致', post2.exists && post2.content.includes('第二版'));
  if (post2.exists) cleanupShas.post = post2.sha;
} finally {
  // 6. 删除（通过接口）
  stepLog('清理：通过接口删除联调文件');
  try {
    if (cleanupShas.img) {
      await client.deleteContent(IMG_REPO_PATH, { message: `test: remove ${SLUG} fixture image`, branch, sha: cleanupShas.img });
      console.log(`    已删除 ${IMG_REPO_PATH}`);
    }
    if (cleanupShas.post) {
      await client.deleteContent(POST_REPO_PATH, { message: `test: remove ${SLUG} fixture post`, branch, sha: cleanupShas.post });
      console.log(`    已删除 ${POST_REPO_PATH}`);
    }
    const postAfter = await client.getContent(POST_REPO_PATH, branch);
    const imgAfter = await client.getContent(IMG_REPO_PATH, branch);
    expect('文章已删除', !postAfter.exists);
    expect('图片已删除', !imgAfter.exists);
  } catch (e) {
    console.log('    清理失败：', e.message);
    summary.fail.push('清理失败');
  }
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n===== 联调结果：${summary.pass.length} 项通过，${summary.fail.length} 项失败 =====`);
if (summary.fail.length) {
  console.log('失败项：' + summary.fail.join('、'));
  process.exit(1);
}
