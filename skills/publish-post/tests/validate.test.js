import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateArticle, assertSafeRepoPath, SLUG_RE } from '../lib/validate.js';

const TOPICS = ['agent', 'rag', 'product-method', 'reading-notes', 'retrospectives'];

function writeTemp(name, text) {
  const dir = join(tmpdir(), `pp-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, text);
  return { dir, file };
}

const ok = [
  '---',
  'title: 正常标题',
  'date: "2026-01-31"',
  'summary: "一句十个字以上的简介内容"',
  'topics: [agent]',
  '---',
  '',
  '正文内容。',
].join('\n');

test('合法文章通过', () => {
  const { file } = writeTemp('my-post.md', ok);
  const { errors } = validateArticle({ filePath: file, text: ok, topicSlugs: TOPICS });
  assert.deepEqual(errors, []);
});

test('缺 title 报错', () => {
  const text = ok.replace('title: 正常标题\n', '');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('title')));
});

test('未知字段 summry 报错并提示允许的字段', () => {
  const text = ok.replace('topics: [agent]', 'topics: [agent]\nsummry: "x"');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  const hit = errors.find((e) => e.message.includes('summry'));
  assert.ok(hit, JSON.stringify(errors));
  assert.ok(hit.fix.includes('title'));
});

test('主题不在清单里报错并列出可用主题', () => {
  const text = ok.replace('topics: [agent]', 'topics: [nope]');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('nope') && e.message.includes('主题清单')));
});

test('updated 早于 date 报错', () => {
  const text = ok.replace('topics: [agent]', 'topics: [agent]\nupdated: "2025-01-01"');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('不早于') || e.message.includes('早于')));
});

test('topics 超过 3 项、重复都报错', () => {
  const text = ok.replace('topics: [agent]', 'topics: [agent, rag, product-method, reading-notes]');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('最多 3')));

  const dup = ok.replace('topics: [agent]', 'topics: [agent, agent]');
  const { file: f2 } = writeTemp('my-post.md', dup);
  const r2 = validateArticle({ filePath: f2, text: dup, topicSlugs: TOPICS });
  assert.ok(r2.errors.some((e) => e.message.includes('重复')));
});

test('summary 长度不符报错', () => {
  const short = ok.replace('summary: "一句十个字以上的简介内容"', 'summary: "太短"');
  const { file } = writeTemp('my-post.md', short);
  const { errors } = validateArticle({ filePath: file, text: short, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('summary') && e.message.includes('10')));
});

test('draft 非布尔报错', () => {
  const text = ok.replace('topics: [agent]', 'topics: [agent]\ndraft: "true"');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('draft') && e.message.includes('布尔')));
});

test('slug 不合法报错：大写、太短、下划线', () => {
  for (const name of ['MyPost.md', 'ab.md', 'my_post.md']) {
    const { file } = writeTemp(name, ok);
    const { errors } = validateArticle({ filePath: file, text: ok, topicSlugs: TOPICS });
    assert.ok(errors.some((e) => e.message.includes('slug')), name);
  }
  assert.equal(SLUG_RE.test('my-first-post'), true);
  assert.equal(SLUG_RE.test('my--post'), false);
});

test('正文为空报错', () => {
  const text = '---\ntitle: t\ndate: "2026-01-31"\nsummary: "一句十个字以上的简介内容"\ntopics: [agent]\n---\n\n  \n';
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('正文')));
});

test('红线：链接目标是站内绝对地址才报错（R3）', () => {
  // 根相对路径带前缀 → 拦
  const rootRel = ok + '\n[链接](/my-website/posts/xx/)\n';
  const { file: f1 } = writeTemp('my-post.md', rootRel);
  assert.ok(validateArticle({ filePath: f1, text: rootRel, topicSlugs: TOPICS }).errors.some((e) => e.message.includes('站内绝对地址')));

  // 完整站内地址（域名+前缀）→ 拦
  const abs = ok + '\n[链接](https://aimerandme.github.io/my-website/posts/xx/)\n';
  const { file: f2 } = writeTemp('my-post.md', abs);
  assert.ok(validateArticle({ filePath: f2, text: abs, topicSlugs: TOPICS }).errors.some((e) => e.message.includes('站内绝对地址')));

  // 图片目标是站内绝对地址 → 拦
  const img = ok + '\n![x](/my-website/_astro/a.webp)\n';
  const { file: f3 } = writeTemp('my-post.md', img);
  assert.ok(validateArticle({ filePath: f3, text: img, topicSlugs: TOPICS }).errors.some((e) => e.message.includes('站内绝对地址')));
});

test('红线放行：仓库地址、别的项目、正文文字都不拦（R3）', () => {
  const text = ok + [
    '',
    '仓库在 [GitHub](https://github.com/AimerAndme/my-website) 上。',
    '旧项目在 [这里](https://aimerandme.github.io/some-other-project/)。',
    '正文里顺带写到 https://aimerandme.github.io/my-website 这个地址只是文字。',
    '仓库名 my-website 也只是文字。',
    '<a href="https://github.com/AimerAndme/my-website/blob/main/x.md">HTML 链接</a>',
    '',
  ].join('\n');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.deepEqual(errors, []);
});

test('两张本地图片同名报错（S2）', () => {
  const { dir, file } = writeTemp('my-post.md', ok + '\n![a](./a/shot.png)\n![b](./b/shot.png)\n');
  mkdirSync(join(dir, 'a'), { recursive: true });
  mkdirSync(join(dir, 'b'), { recursive: true });
  writeFileSync(join(dir, 'a', 'shot.png'), Buffer.from('x'));
  writeFileSync(join(dir, 'b', 'shot.png'), Buffer.from('y'));
  const { errors } = validateArticle({ filePath: file, text: ok + '\n![a](./a/shot.png)\n![b](./b/shot.png)\n', topicSlugs: TOPICS });
  const hit = errors.find((e) => e.message.includes('同名'));
  assert.ok(hit, JSON.stringify(errors));
  assert.ok(hit.message.includes('shot.png'));
});

test('图片校验：不存在、格式不支持、超数量', () => {
  const missing = ok + '\n![x](./nope.png)\n';
  const { file } = writeTemp('my-post.md', missing);
  const { errors } = validateArticle({ filePath: file, text: missing, topicSlugs: TOPICS });
  assert.ok(errors.some((e) => e.message.includes('不存在')));

  const badExt = ok + '\n![x](./pic.bmp)\n';
  const { file: f2 } = writeTemp('my-post.md', badExt);
  const r2 = validateArticle({ filePath: f2, text: badExt, topicSlugs: TOPICS });
  assert.ok(r2.errors.some((e) => e.message.includes('格式不支持')));

  let many = ok;
  for (let i = 0; i < 21; i++) many += `\n![x](./p${i}.png)\n`;
  const { file: f3 } = writeTemp('my-post.md', many);
  const r3 = validateArticle({ filePath: f3, text: many, topicSlugs: TOPICS });
  assert.ok(r3.errors.some((e) => e.message.includes('21 张')));
});

test('图片校验：存在的本地图片通过并返回清单', () => {
  const { dir, file } = writeTemp('my-post.md', ok + '\n![说明](./pic.svg)\n');
  writeFileSync(join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const { errors, images } = validateArticle({ filePath: file, text: ok + '\n![说明](./pic.svg)\n', topicSlugs: TOPICS });
  assert.deepEqual(errors, []);
  assert.equal(images.length, 1);
  assert.equal(images[0].name, 'pic.svg');
});

test('远程图片不校验、不收集', () => {
  const text = ok + '\n![x](https://example.com/a.png)\n';
  const { file } = writeTemp('my-post.md', text);
  const { errors, images } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.deepEqual(errors, []);
  assert.equal(images.length, 0);
});

test('路径安全：文章目录和图片目录之内放行，之外拒绝', () => {
  const cfg = { paths: { postsDir: 'src/content/posts', assetsDir: 'src/assets/posts' } };
  assert.doesNotThrow(() => assertSafeRepoPath('src/content/posts/x.md', cfg));
  assert.doesNotThrow(() => assertSafeRepoPath('src/assets/posts/x/a.png', cfg));
  assert.throws(() => assertSafeRepoPath('src/content/posts/../evil.md', cfg));
  assert.throws(() => assertSafeRepoPath('/etc/passwd', cfg));
  assert.throws(() => assertSafeRepoPath('.github/workflows/x.yml', cfg));
  assert.throws(() => assertSafeRepoPath('README.md', cfg));
});
