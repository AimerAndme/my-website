import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, generateFrontmatter, needsQuote } from '../lib/frontmatter.js';

test('解析：纯文本、双引号串、布尔、行内列表、块列表', () => {
  const text = [
    '---',
    'title: 一个普通标题',
    'date: "2026-01-31"',
    'draft: false',
    'topics: [agent, rag]',
    'summary: "含冒号: 的简介"',
    'extra:',
    '  - a',
    '  - "b"',
    '---',
    '',
    '正文',
  ].join('\n');
  const { data, errors } = parseFrontmatter(text);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '一个普通标题');
  assert.equal(data.date, '2026-01-31');
  assert.equal(data.draft, false);
  assert.deepEqual(data.topics, ['agent', 'rag']);
  assert.equal(data.summary, '含冒号: 的简介');
  assert.deepEqual(data.extra, ['a', 'b']);
});

test('解析：行内列表里的双引号项含逗号', () => {
  const { data, errors } = parseFrontmatter('---\nx: ["a, b", c]\n---\n');
  assert.deepEqual(errors, []);
  assert.deepEqual(data.x, ['a, b', 'c']);
});

test('解析失败：缺 --- 开头', () => {
  const { data, errors } = parseFrontmatter('title: x\n');
  assert.equal(data, null);
  assert.ok(errors[0].message.includes('---'));
  assert.ok(errors[0].fix);
});

test('解析失败：缺 --- 结尾', () => {
  const { errors } = parseFrontmatter('---\ntitle: x\n');
  assert.ok(errors[0].message.includes('结束'));
});

test('解析失败：纯文本里含冒号加空格', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: 标题: 副标题\n---\n');
  assert.equal(data, null);
  assert.ok(errors.some((e) => e.message.includes('冒号')));
  assert.ok(errors.every((e) => e.fix));
});

test('解析失败：以井号开头（井号前有空白算注释，剩下的是空值）', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: #注释\nsummary: x\n---\n');
  assert.equal(data, null);
  assert.ok(errors.some((e) => e.message.includes('没有值')));
  assert.ok(errors.every((e) => e.fix));
});

test('注释：值后面的 # 注释被剥掉，值本身不受影响', () => {
  const text = [
    '---',
    'title: 普通标题        # 1 到 60 个字符',
    'date: "2026-01-31"     # 必须带引号',
    'summary: "一句话简介"   # 10 到 120 个字符',
    'topics:                # 1 到 3 项',
    '  - agent              # 主题',
    'draft: false           # 可选',
    '---',
    '',
    '正文。',
  ].join('\n');
  const { data, errors } = parseFrontmatter(text);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '普通标题');
  assert.equal(data.date, '2026-01-31');
  assert.equal(data.summary, '一句话简介');
  assert.deepEqual(data.topics, ['agent']);
  assert.equal(data.draft, false);
});

test('注释：井号紧贴内容不算注释（a#b 仍要加引号），整行注释被跳过', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: a#b\n---\n');
  assert.ok(errors.some((e) => e.message.includes('#')));
  const ok = parseFrontmatter('---\n# 一整行注释\ntitle: x\n---\n');
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.data.title, 'x');
});

test('注释：双引号串里的井号不触发注释', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: "含 # 号的标题"  # 真注释\n---\n');
  assert.deepEqual(errors, []);
  assert.equal(data.title, '含 # 号的标题');
});

test('解析失败：首尾空格', () => {
  const { errors } = parseFrontmatter('---\ntitle: 标题 \n---\n');
  assert.ok(errors.some((e) => e.message.includes('空格')));
});

test('解析失败：单引号串', () => {
  const { errors } = parseFrontmatter('---\ntitle: \'xx\'\n---\n');
  assert.ok(errors.some((e) => e.message.includes('单引号')));
});

test('解析失败：双引号串没闭合', () => {
  const { errors } = parseFrontmatter('---\ntitle: "xx\n---\n');
  assert.ok(errors.some((e) => e.message.includes('闭合')));
});

test('解析失败：重复键', () => {
  const { errors } = parseFrontmatter('---\ntitle: a\ntitle: b\n---\n');
  assert.ok(errors.some((e) => e.message.includes('两次')));
});

test('解析失败：嵌套结构', () => {
  const { errors } = parseFrontmatter('---\nauthor:\n  name: x\n---\n');
  assert.ok(errors.length > 0);
  assert.ok(errors.every((e) => e.fix));
});

test('解析失败：孤立的列表项', () => {
  const { errors } = parseFrontmatter('---\n- a\n---\n');
  assert.ok(errors.some((e) => e.message.includes('列表项')));
});

test('解析失败：值为空', () => {
  const { errors } = parseFrontmatter('---\ntitle:\nsummary: x\n---\n');
  assert.ok(errors.some((e) => e.message.includes('没有值')));
});

test('生成：普通值不加引号，特殊值加引号', () => {
  const out = generateFrontmatter({
    title: '标题: 副标题',
    date: '2026-01-31',
    summary: '普通简介',
    topics: ['agent'],
    draft: true,
  });
  assert.ok(out.includes('title: "标题: 副标题"'));
  assert.ok(out.includes('date: 2026-01-31'));
  assert.ok(out.includes('summary: 普通简介'));
  assert.ok(out.includes('- agent'));
  assert.ok(out.includes('draft: true'));
  // 生成结果能被自己的解析器读回来
  const { data, errors } = parseFrontmatter(out);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '标题: 副标题');
  assert.equal(data.draft, true);
});

test('生成：井号、引号、首尾空格都触发加引号', () => {
  assert.equal(needsQuote('a#b'), true);
  assert.equal(needsQuote('a"b'), true);
  assert.equal(needsQuote(' x'), true);
  assert.equal(needsQuote('x '), true);
  assert.equal(needsQuote('普通'), false);
  assert.equal(needsQuote('2026-01-31'), false);
  const out = generateFrontmatter({ title: ' #1 ' });
  assert.ok(out.includes('" #1 "'));
});

test('生成：字段顺序稳定，undefined 字段跳过', () => {
  const out = generateFrontmatter({ summary: 's', title: 't', date: '2026-01-01', updated: undefined });
  const titleIdx = out.indexOf('title:');
  const dateIdx = out.indexOf('date:');
  const summaryIdx = out.indexOf('summary:');
  assert.ok(titleIdx < dateIdx && dateIdx < summaryIdx);
  assert.ok(!out.includes('updated'));
});
