import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../lib/frontmatter.js';
import { validateArticle } from '../lib/validate.js';

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOPICS = ['agent', 'rag', 'product-method', 'reading-notes', 'retrospectives'];

// SKILL.md 里的 frontmatter 模板：只换值、保留行内注释，必须能通过自己的解析器和校验
test('SKILL.md 的模板填上值后能通过校验（R6）', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const m = /(?:^|\n)[ \t]*```[a-z]*\n([ \t]*---\n[\s\S]*?)```/.exec(skill);
  assert.ok(m, 'SKILL.md 里找不到 frontmatter 模板');
  // 代码块里 --- 到 --- 之间才是 frontmatter（后面还有一行正文说明）
  const start = m[1].indexOf('---');
  const end = m[1].lastIndexOf('---\n');
  const block = m[1].slice(start, end + 4);
  // 去掉模板的统一缩进（它在列表项里）
  const lines = block.split('\n');
  const indent = lines.length > 1 ? lines[1].match(/^[ \t]*/)[0] : '';
  const template = lines.map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
  const filled = template
    .replace('"文章标题"', '"一篇用来验证模板的文章"')
    .replace('"一句话简介"', '"这是模板测试用的简介，超过十个字。"');
  const text = `${filled}\n正文第一段。\n`;
  const { data, errors } = parseFrontmatter(text);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '一篇用来验证模板的文章');
  const r = validateArticle({ filePath: '/tmp/my-post.md', text, topicSlugs: TOPICS });
  assert.deepEqual(r.errors, []);
});

// date、updated 必须带双引号：不带引号时 YAML 把它当成日期对象，网站构建会失败（2026-12-10 的事故）。
// 模板是手写 frontmatter 的人照抄的样子，这两行必须带着双引号。
test('SKILL.md 模板里的 date、updated 带双引号', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const m = /(?:^|\n)[ \t]*```[a-z]*\n([ \t]*---\n[\s\S]*?)```/.exec(skill);
  assert.ok(m, 'SKILL.md 里找不到 frontmatter 模板');
  assert.match(m[1], /^[ \t]*date: "\d{4}-\d{2}-\d{2}"[ \t]*#.*$/m);
  assert.match(m[1], /^[ \t]*updated: "\d{4}-\d{2}-\d{2}"[ \t]*#.*$/m);
  assert.ok(!/^[ \t]*(?:date|updated): \d/m.test(m[1]), '模板里的 date、updated 不能不带引号');
});
