import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateArticle, dateErrors, calendarDateProblem, assertSafeRepoPath, SLUG_RE } from '../lib/validate.js';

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

// 2026-12-10 的事故：frontmatter 子命令生成的 date 不带引号，validate 放行，
// 网站构建时 YAML 把它当成日期对象，整站构建失败。
test('事故：date 不带引号被拒绝，报错带行号、原因和改法', () => {
  const text = ok.replace('date: "2026-01-31"', 'date: 2026-01-31');
  const { file } = writeTemp('my-post.md', text);
  const { errors, data } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.equal(data, null);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 3);
  assert.match(errors[0].message, /网站构建时会被 YAML 当成日期时间而不是文本/);
  assert.match(errors[0].message, /整站构建会失败/);
  assert.equal(errors[0].fix, '写成 date: "2026-01-31"（加双引号）。');
  // 改成带引号就通过
  assert.deepEqual(validateArticle({ filePath: file, text: ok, topicSlugs: TOPICS }).errors, []);
});

test('updated 不带引号同样被拒绝', () => {
  const text = ok.replace('topics: [agent]', 'updated: 2026-02-10\ntopics: [agent]');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 5);
  assert.match(errors[0].message, /updated：不带引号的「2026-02-10」/);
  assert.equal(errors[0].fix, '写成 updated: "2026-02-10"（加双引号）。');
});

test('date、updated 的第二道检查：只看源文件里有没有双引号', () => {
  // 解析器已经拦下 YAML 会当成别的类型的写法；万一它放行了一个不带引号的 date，这一层也不认
  const meta = { date: { line: 3, quoted: false }, updated: { line: 4, quoted: true } };
  const errs = dateErrors({ date: '2026-01-31', updated: '2026-02-10' }, meta);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].line, 3);
  assert.match(errs[0].message, /date 没有加双引号：网站构建时 YAML 会把 2026-01-31 当成日期而不是文本/);
  assert.equal(errs[0].fix, '写成 date: "2026-01-31"（date、updated 必须是带双引号的文本）。');
  // 两个都带双引号：没有问题
  assert.deepEqual(dateErrors({ date: '2026-01-31', updated: '2026-02-10' }, { date: { line: 3, quoted: true }, updated: { line: 4, quoted: true } }), []);
  // 没有记录到源文件写法的，按不带引号处理
  assert.equal(dateErrors({ date: '2026-01-31' }, {}).length, 1);
  // 格式不对仍然报格式问题
  assert.match(dateErrors({ date: '2026-1-31' }, { date: { line: 3, quoted: true } })[0].message, /YYYY-MM-DD/);
});

// 措辞和站点那一侧（src/utils/dates.ts）一致，tests/site-dates.test.js 会拿两边对比。
test('date、updated 必须是真实存在的日历日期，报错说明原因', () => {
  const cases = [
    ['2026-13-40', '2026-13-40 的月份不在 1 到 12 之间'],
    ['2026-00-10', '2026-00-10 的月份不在 1 到 12 之间'],
    ['2026-02-30', '2026 年 2 月只有 28 天'],
    ['2026-04-31', '2026 年 4 月只有 30 天'],
    ['2026-11-31', '2026 年 11 月只有 30 天'],
    ['2026-05-00', '2026 年 5 月只有 31 天'],
  ];
  for (const [value, reason] of cases) {
    assert.equal(calendarDateProblem(value), reason, value);

    const asDate = ok.replace('date: "2026-01-31"', `date: "${value}"`);
    const { file } = writeTemp('my-post.md', asDate);
    const { errors } = validateArticle({ filePath: file, text: asDate, topicSlugs: TOPICS });
    assert.equal(errors.length, 1, value);
    assert.equal(errors[0].line, 3, value);
    assert.equal(errors[0].message, `date 必须是真实存在的日期：${reason}`, value);
    assert.equal(errors[0].fix, '改成真实存在的日期，写成 date: "YYYY-MM-DD"。', value);

    const asUpdated = ok.replace('topics: [agent]', `updated: "${value}"\ntopics: [agent]`);
    const { file: file2 } = writeTemp('my-post.md', asUpdated);
    const r2 = validateArticle({ filePath: file2, text: asUpdated, topicSlugs: TOPICS });
    assert.equal(r2.errors.length, 1, value);
    assert.equal(r2.errors[0].line, 5, value);
    assert.equal(r2.errors[0].message, `updated 必须是真实存在的日期：${reason}`, value);
  }
});

test('闰年按规则算：能被 4 整除且不被 100 整除，或者能被 400 整除', () => {
  for (const leapDay of ['2024-02-29', '1996-02-29', '2000-02-29', '2400-02-29']) {
    assert.equal(calendarDateProblem(leapDay), null, leapDay);
    const text = ok.replace('date: "2026-01-31"', `date: "${leapDay}"`);
    const { file } = writeTemp('my-post.md', text);
    assert.deepEqual(validateArticle({ filePath: file, text, topicSlugs: TOPICS }).errors, [], leapDay);
  }
  for (const [notLeapDay, year] of [['2023-02-29', '2023'], ['1900-02-29', '1900'], ['2100-02-29', '2100'], ['2026-02-29', '2026']]) {
    assert.equal(calendarDateProblem(notLeapDay), `${year} 年 2 月只有 28 天`, notLeapDay);
    const text = ok.replace('date: "2026-01-31"', `date: "${notLeapDay}"`);
    const { file } = writeTemp('my-post.md', text);
    assert.equal(validateArticle({ filePath: file, text, topicSlugs: TOPICS }).errors.length, 1, notLeapDay);
  }
  // 各月的最后一天都通过
  for (const last of ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31']) {
    const text = ok.replace('date: "2026-01-31"', `date: "${last}"`);
    const { file } = writeTemp('my-post.md', text);
    assert.deepEqual(validateArticle({ filePath: file, text, topicSlugs: TOPICS }).errors, [], last);
  }
});

test('日期不存在时只报日期本身，不再多报一条先后关系', () => {
  const text = ok.replace('date: "2026-01-31"', 'date: "2026-03-05"').replace('topics: [agent]', 'updated: "2026-02-30"\ntopics: [agent]');
  const { file } = writeTemp('my-post.md', text);
  const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /updated 必须是真实存在的日期/);
  // 两个日期都真实存在时，先后关系的检查照常生效
  const fine = ok.replace('date: "2026-01-31"', 'date: "2026-03-05"').replace('topics: [agent]', 'updated: "2026-03-10"\ntopics: [agent]');
  assert.deepEqual(validateArticle({ filePath: file, text: fine, topicSlugs: TOPICS }).errors, []);
  const early = fine.replace('2026-03-10', '2026-03-04');
  assert.match(validateArticle({ filePath: file, text: early, topicSlugs: TOPICS }).errors[0].message, /早于 date/);
});

test('date 不能带时刻：不带引号的被解析器拦下，带引号的过不了格式校验', () => {
  for (const line of ['date: 2026-12-10T00:30:00+08:00', 'date: 2026-12-10 23:30:00']) {
    const text = ok.replace('date: "2026-01-31"', line);
    const { file } = writeTemp('my-post.md', text);
    const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
    assert.equal(errors.length, 1, line);
    assert.equal(errors[0].line, 3, line);
    assert.match(errors[0].message, /日期时间而不是文本/, line);
  }
  const quoted = ok.replace('date: "2026-01-31"', 'date: "2026-12-10T00:30:00+08:00"');
  const { file } = writeTemp('my-post.md', quoted);
  const { errors } = validateArticle({ filePath: file, text: quoted, topicSlugs: TOPICS });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /date 必须是 YYYY-MM-DD 格式的字符串/);
});

test('不带引号的数字、布尔、空值标题被拒绝', () => {
  for (const [title, re] of [['2026', /数字/], ['true', /布尔值/], ['~', /空值/], ['2026-12-10', /日期时间/]]) {
    const text = ok.replace('title: 正常标题', `title: ${title}`);
    const { file } = writeTemp('my-post.md', text);
    const { errors } = validateArticle({ filePath: file, text, topicSlugs: TOPICS });
    assert.equal(errors.length, 1, title);
    assert.equal(errors[0].line, 2, title);
    // 不带引号的布尔值读出来是布尔值，报的是“必须是字符串”；其余的直接在解析器里报类型
    if (title === 'true') assert.match(errors[0].message, /title 必须是字符串/);
    else assert.match(errors[0].message, re);
    // 加上双引号就是普通文本，通过
    const quoted = ok.replace('title: 正常标题', `title: "${title}"`);
    assert.deepEqual(validateArticle({ filePath: file, text: quoted, topicSlugs: TOPICS }).errors, [], title);
  }
  const item = ok.replace('topics: [agent]', 'topics:\n  - 2026');
  const { file } = writeTemp('my-post.md', item);
  const r = validateArticle({ filePath: file, text: item, topicSlugs: TOPICS });
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].line, 6); // 列表项所在的行
  assert.match(r.errors[0].message, /数字/);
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
