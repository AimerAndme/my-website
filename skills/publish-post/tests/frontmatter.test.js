import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFrontmatter, generateFrontmatter, needsQuote, yamlPlainType,
} from '../lib/frontmatter.js';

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
  // date 一律带双引号：不带引号的 2026-01-31 会被 YAML 当成日期对象，网站构建会失败
  assert.ok(out.includes('date: "2026-01-31"'));
  assert.ok(out.includes('summary: 普通简介'));
  assert.ok(out.includes('- agent'));
  assert.ok(out.includes('draft: true'));
  // 生成结果能被自己的解析器读回来
  const { data, errors } = parseFrontmatter(out);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '标题: 副标题');
  assert.equal(data.draft, true);
});

test('事故：不带引号的 date 被解析器拦下，报错带行号、原因和改法', () => {
  const text = [
    '---',
    'title: "文章标题"',
    'date: 2026-12-10', // 2026-12-10 的事故里就是这样写的
    'summary: "十个字以上的简介内容"',
    'topics: [agent]',
    '---',
    '',
    '正文。',
  ].join('\n');
  const { data, errors } = parseFrontmatter(text);
  assert.equal(data, null);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 3);
  assert.match(errors[0].message, /网站构建时会被 YAML 当成日期时间而不是文本/);
  assert.match(errors[0].message, /整站构建会失败/);
  assert.equal(errors[0].fix, '写成 date: "2026-12-10"（加双引号）。');
  // 改法里的写法确实能通过
  const fixed = parseFrontmatter(text.replace('date: 2026-12-10', 'date: "2026-12-10"'));
  assert.deepEqual(fixed.errors, []);
  assert.equal(fixed.data.date, '2026-12-10');
});

test('解析：YAML 会解析成非字符串的不带引号的写法都被拦下，改法是加双引号', () => {
  const kinds = [
    ['空值', ['~', 'null', 'Null', 'NULL'], /空值（null）而不是文本/],
    ['布尔', ['true', 'True', 'TRUE', 'false', 'False', 'FALSE'], /布尔值而不是文本/],
    ['数字', ['2026', '0', '-1', '+1', '007', '0x1F', '0o17', '1e5', '1E5', '1.5', '.5', '5.', '-1.5e3', '.inf', '-.inf', '.NaN'], /数字而不是文本/],
    ['日期时间', ['2026-12-10', '2026-1-5', '2026-12-10T00:00:00Z', '2026-12-10T23:30:00+08:00', '2026-12-10 23:30:00'], /日期时间而不是文本/],
  ];
  for (const [name, spellings, re] of kinds) {
    for (const s of spellings) {
      // 同一个写法出现在 title、summary、块列表项、行内列表项里，都要拦下
      const texts = [
        `---\ntitle: ${s}\n---\n`,
        `---\nsummary: ${s}\n---\n`,
        `---\ntopics:\n  - ${s}\n---\n`,
        `---\ntopics: [${s}]\n---\n`,
      ];
      for (const text of texts) {
        const { data, errors } = parseFrontmatter(text);
        // 读出来不能是这个字符串本身：要么报错，要么是 YAML 解析出的那个类型（由校验去拦）
        assert.ok(data === null || data.title !== s, `${name} ${JSON.stringify(s)} 应该被拦下：${JSON.stringify(text)}`);
        assert.ok(errors.length > 0 || typeof data.title !== 'string', `${name} ${JSON.stringify(s)}：${JSON.stringify(text)}`);
        if (errors.length > 0) {
          assert.match(errors[0].message, re);
          assert.ok(errors[0].fix.includes(JSON.stringify(s)), errors[0].fix); // 改法里给出了加引号的写法
          assert.match(errors[0].fix, /加双引号/);
        }
      }
      // 加上双引号就是文本，内容不变
      const quoted = parseFrontmatter(`---\ntitle: ${JSON.stringify(s)}\n---\n`);
      assert.deepEqual(quoted.errors, []);
      assert.equal(quoted.data.title, s);
      assert.equal(yamlPlainType(s) !== null, true);
    }
  }
});

test('解析：值为空（null）被拦下', () => {
  const { data, errors } = parseFrontmatter('---\ntitle:\ndate: "2026-01-31"\n---\n');
  assert.equal(data, null);
  assert.ok(errors.some((e) => e.message.includes('没有值')));
  assert.equal(yamlPlainType(''), 'null');
});

test('解析：像别的类型、其实是字符串的写法不用加引号', () => {
  // YAML 1.1 的写法，Astro 用的解析器（YAML 1.2 core schema）当成字符串
  const spellings = ['1_000', 'yes', 'no', 'on', 'off', 'y', 'n', '0b1010', '1:30', 'Inf', 'NaN', 'tRue', 'fALSE', 'nUll', '2026-12-10T10:00', '2026/12/10', '2026-01-31 周记'];
  for (const s of spellings) {
    assert.equal(yamlPlainType(s), null, s);
    assert.equal(needsQuote(s), false, s);
    const { data, errors } = parseFrontmatter(`---\ntitle: ${s}\ntopics: [${s}]\n---\n`);
    assert.deepEqual(errors, [], s);
    assert.equal(data.title, s);
    assert.deepEqual(data.topics, [s]);
  }
});

test('解析：开头是 YAML 结构符号的不带引号的值被拦下', () => {
  // 这些写法 YAML 会当成列表、映射、锚点、标签、块标量，或者直接报错
  for (const s of ['- a', '-', '? abc', '?', ': abc', ',a', ']a', '}a', '{a}', '&a text', '*a', '!x', '!!str 2026', '|', '> x', '%x', '@x', '`x']) {
    for (const text of [`---\ntitle: ${s}\n---\n`, `---\ntopics:\n  - ${s}\n---\n`, `---\ntopics: [${s}]\n---\n`]) {
      const { data, errors } = parseFrontmatter(text);
      assert.equal(data, null, `${JSON.stringify(s)} 应该被拦下：${JSON.stringify(text)}`);
      assert.match(errors[0].message, /YAML 里是特殊语法|行内列表/);
      assert.equal(needsQuote(s), true, s);
    }
  }
  // 短横线、问号、冒号后面紧跟别的字符时是普通文本
  for (const s of ['-abc', '?abc', ':abc', 'a-b', 'a?b', 'a:b', 'a|b', 'a&b', 'a*b', '=x', '<<', 'a[b]c', 'a{b', 'a}']) {
    const { data, errors } = parseFrontmatter(`---\ntitle: ${s}\n---\n`);
    assert.deepEqual(errors, [], s);
    assert.equal(data.title, s);
    assert.equal(needsQuote(s), false, s);
  }
});

test('解析：行内列表的项里不能出现方括号和花括号', () => {
  // 在 [ ] 里这些是嵌套的列表、映射的符号，Astro 的解析器会报错或解析成别的结构
  for (const s of ['a[b]c', 'a[', 'a]', 'a{b', 'a}', '[a]', 'a:[b]']) {
    const { data, errors } = parseFrontmatter(`---\ntopics: [${s}]\n---\n`);
    assert.equal(data, null, s);
    assert.match(errors[0].message, /行内列表的项里出现|YAML 里是特殊语法/); // 以括号开头的走的是上一条规则
    assert.ok(errors[0].fix.includes(JSON.stringify(s)), errors[0].fix);
  }
  // 块列表的项里可以有
  const block = parseFrontmatter('---\ntopics:\n  - a[b]c\n---\n');
  assert.deepEqual(block.errors, []);
  assert.deepEqual(block.data.topics, ['a[b]c']);
});

test('解析：控制字符、Unicode 空白不会被悄悄改掉', () => {
  // 纯文本里的控制字符：YAML 解析出来的内容和写的不一样，必须加引号
  const ctrl = parseFrontmatter(`---\ntitle: a${String.fromCharCode(0x1f)}b\n---\n`);
  assert.ok(ctrl.errors.some((e) => e.message.includes('控制字符')));
  assert.equal(needsQuote(`a${String.fromCharCode(0x1f)}b`), true);
  // 行内列表项首尾的全角空格是值的一部分，不能像普通空格那样被去掉；这里直接要求加引号
  const wide = parseFrontmatter(`---\ntopics: [agent${String.fromCharCode(0x3000)}]\n---\n`);
  assert.ok(wide.errors.some((e) => e.message.includes('空格')));
  const quoted = parseFrontmatter(`---\ntopics: ["agent${String.fromCharCode(0x3000)}"]\n---\n`);
  assert.deepEqual(quoted.errors, []);
  assert.equal(quoted.data.topics[0], `agent${String.fromCharCode(0x3000)}`);
});

test('解析：冒号后面没有空格、用制表符缩进都被拦下', () => {
  const noSpace = parseFrontmatter('---\ntitle:x\n---\n');
  assert.equal(noSpace.data, null);
  assert.match(noSpace.errors[0].message, /冒号后面没有空格/);
  assert.match(noSpace.errors[0].fix, /冒号后面加一个空格/);

  const tabIndent = parseFrontmatter('---\ntopics:\n\t- agent\n---\n');
  assert.equal(tabIndent.data, null);
  assert.match(tabIndent.errors[0].message, /制表符（Tab）缩进/);
  assert.equal(tabIndent.errors[0].line, 3);

  // 冒号后面是制表符可以；短横线后面是制表符也可以（YAML 把它们当空白）
  assert.deepEqual(parseFrontmatter('---\ntitle:\tx\n---\n').errors, []);
  assert.deepEqual(parseFrontmatter('---\ntopics:\n  -\tagent\n---\n').errors, []);
});

test('解析：布尔值按 YAML 的写法认', () => {
  for (const [text, expected] of [['draft: true', true], ['draft: True', true], ['draft: TRUE', true], ['draft: false', false], ['draft: False', false], ['draft: FALSE', false]]) {
    const { data, errors } = parseFrontmatter(`---\n${text}\n---\n`);
    assert.deepEqual(errors, [], text);
    assert.equal(data.draft, expected, text);
  }
  // 加了引号就是字符串
  const { data } = parseFrontmatter('---\ndraft: "true"\n---\n');
  assert.equal(data.draft, 'true');
});

test('解析：记录每个值在源文件里是否带双引号、在第几行', () => {
  const text = [
    '---',
    'title: 不带引号的标题',
    'date: "2026-01-31"',
    'topics:',
    '  - agent',
    '  - "rag"',
    'draft: false',
    '---',
  ].join('\n');
  const { data, meta } = parseFrontmatter(text);
  assert.equal(data.date, '2026-01-31'); // 两种写法读出来都是字符串
  assert.equal(data.title, '不带引号的标题');
  assert.deepEqual(meta.title, { line: 2, quoted: false });
  assert.deepEqual(meta.date, { line: 3, quoted: true });
  assert.deepEqual(meta.topics, { line: 4, items: [{ line: 5, quoted: false }, { line: 6, quoted: true }] });
  assert.deepEqual(meta.draft, { line: 7, quoted: false });
  const inline = parseFrontmatter('---\ntopics: [agent, "rag"]   # 主题\n---\n');
  assert.deepEqual(inline.meta.topics, { line: 2, items: [{ line: 2, quoted: false }, { line: 2, quoted: true }] });
});

test('生成：date、updated 一律带双引号', () => {
  const out = generateFrontmatter({ title: 't', date: '2026-01-31', updated: '2026-02-10', summary: 's', topics: ['agent'] });
  assert.match(out, /^date: "2026-01-31"$/m);
  assert.match(out, /^updated: "2026-02-10"$/m);
  // 不是日期格式的值也照样加引号（校验会另外报格式问题）
  const odd = generateFrontmatter({ title: 't', date: '2026', updated: '1e5', summary: 's', topics: ['agent'] });
  assert.match(odd, /^date: "2026"$/m);
  assert.match(odd, /^updated: "1e5"$/m);
});

test('生成：YAML 会解析成非字符串的值自动加引号', () => {
  const out = generateFrontmatter({
    title: '2026',
    date: '2026-01-31',
    summary: 'true',
    topics: ['agent', '1e5', '0x1F', '~', '2026-12-10', '- a', '{a}'],
    draft: true,
  });
  assert.match(out, /^title: "2026"$/m);
  assert.match(out, /^summary: "true"$/m);
  assert.match(out, /^  - agent$/m);
  for (const s of ['1e5', '0x1F', '~', '2026-12-10', '- a', '{a}']) {
    assert.ok(out.includes(`  - ${JSON.stringify(s)}\n`), s);
  }
  assert.match(out, /^draft: true$/m); // 布尔值不能加引号
  // 生成结果能被自己的解析器读回来，值和输入一致
  const { data, errors } = parseFrontmatter(out);
  assert.deepEqual(errors, []);
  assert.equal(data.title, '2026');
  assert.equal(data.summary, 'true');
  assert.deepEqual(data.topics, ['agent', '1e5', '0x1F', '~', '2026-12-10', '- a', '{a}']);
  assert.equal(data.draft, true);
});

test('生成：单引号开头、换行、控制字符的值加引号，并且过得了自己的解析器', () => {
  const LS = String.fromCharCode(0x2028);
  const values = ["'单引号'", '第一行\n第二行', 'a\rb', 'a\tb', `换行符 a${LS}b`, `控制字符 a${String.fromCharCode(0x1f)}b`, '', '单个引号"'];
  for (const v of values) {
    assert.equal(needsQuote(v), true, JSON.stringify(v));
    const out = generateFrontmatter({ title: v, date: '2026-01-31', summary: '十个字以上的简介内容', topics: ['agent'] });
    const { data, errors } = parseFrontmatter(out);
    assert.deepEqual(errors, [], JSON.stringify(v));
    assert.equal(data.title, v);
  }
  assert.equal(needsQuote("it's fine"), false); // 单引号在中间是普通文本
});

test('生成：井号、引号、首尾空格都触发加引号', () => {
  assert.equal(needsQuote('a#b'), true);
  assert.equal(needsQuote('a"b'), true);
  assert.equal(needsQuote(' x'), true);
  assert.equal(needsQuote('x '), true);
  assert.equal(needsQuote('普通'), false);
  assert.equal(needsQuote('2026-01-31'), true); // 不带引号的日期会被 YAML 当成日期对象
  assert.equal(needsQuote('2026'), true);
  assert.equal(needsQuote('true'), true);
  assert.equal(needsQuote('~'), true);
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
