#!/usr/bin/env node
// 契约测试：发布 skill 和网站构建（Astro）对 frontmatter 的理解必须一致。
//
// 背景：2026-12-10 的线上事故。skill 的生成器输出 date: 2026-12-10（不带引号），skill 的 validate 放行，
// 网站构建时 YAML 把它当成日期对象，整站构建失败。两边的解析器不是同一个，“什么算字符串”各说各话。
//
// 这个测试从三个层面把两边钉在一起：
//   A. 解析器对账。同一批写法分别交给 skill 的解析器和 Astro 真正用的那个解析器：
//      skill 放行的，Astro 必须不报错、并且解析出同样的值，值里只能有字符串。
//      固定一批有代表性的写法，再用固定种子的随机写法扫一遍；生成器的输出也按同样的标准对账。
//   B. 反向断言。事故里的写法（date 不带引号）现在会被 skill 的 validate 拒绝，报错带行号、原因和改法。
//   C. 构建对账。用 frontmatter 子命令生成、validate 放行的文章，放进内容目录跑生产构建，页面要能生成；
//      站点对不带引号纯日期的兜底在几个时区下各跑一次；再用三个反例确认构建确实会失败：
//      不带引号的数字标题、带时刻的 date、不存在的日期。
//
// 要用到 node_modules 里的 Astro，所以不进 npm test（skill 自己的测试零依赖），在 CI 里单独跑：
//   npm run test:contract
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateFrontmatter, parseFrontmatter as skillParse } from '../skills/publish-post/lib/frontmatter.js';
import { validateArticle } from '../skills/publish-post/lib/validate.js';
import { escapeHtml } from '../skills/publish-post/lib/verify.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const POSTS_DIR = join(ROOT, 'src/content/posts');
const DIST_DIR = join(ROOT, 'dist');
// validateArticle 只用文件名推 slug，不会读这个文件
const ARTICLE_PATH = join(tmpdir(), 'contract-article.md');
const TOPICS = JSON.parse(readFileSync(join(ROOT, 'src/data/topics.json'), 'utf8')).map((t) => t.slug);

// Astro 解析 frontmatter 用的函数。从 Astro 自己的位置去找它依赖的那个包，拿到的就是 Astro 实际用的那一份。
const astroRequire = createRequire(import.meta.resolve('astro'));
const { parseFrontmatter: astroParse } = await import(
  pathToFileURL(astroRequire.resolve('@astrojs/internal-helpers/frontmatter')).href
);

const summary = { pass: 0, fail: 0, failures: [] };
function check(name, cond, detail) {
  if (cond) {
    summary.pass++;
    console.log(`  ✓ ${name}`);
  } else {
    summary.fail++;
    summary.failures.push(`${name}${detail ? `：${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}
function section(title) {
  console.log(`\n[${title}]`);
}

// —— 对账用的工具 ——

function normalize(v) {
  return JSON.stringify(v, (_k, x) => {
    if (x instanceof Date) return { $$date: x.toISOString() };
    if (typeof x === 'number' && !Number.isFinite(x)) return { $$number: String(x) };
    return x;
  });
}
const astroType = (v) => (v instanceof Date ? 'date' : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const onlyStrings = (v) => typeof v === 'string' || (Array.isArray(v) && v.every(onlyStrings));
// 字符串字段（除 draft 以外的全部字段）里只能有字符串
const stringFieldsOnly = (d) => Object.entries(d).every(([k, v]) => k === 'draft' || onlyStrings(v));
const firstLine = (e) => String(e.message).split('\n')[0];
const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : normalize(v));

function astroFrontmatter(text) {
  try {
    return { ok: true, data: astroParse(text).frontmatter };
  } catch (e) {
    return { ok: false, error: e };
  }
}

// 解析器这一层的标准：skill 的解析器放行了，Astro 就必须不报错，并且解析出同样的值。
// skill 拦下的不算问题（允许比 YAML 严）。
// 返回 { accepted, problem }：accepted 是 skill 放没放行，problem 是不一致的说明（没有就是 null）。
function compare(text, what, pick) {
  const skill = skillParse(text);
  if (skill.errors.length) return { accepted: false, problem: null };
  const from = `${what}：${JSON.stringify(text.slice(4, -5))}`;
  const astro = astroFrontmatter(text);
  if (!astro.ok) return { accepted: true, problem: `${from} —— Astro 解析报错，skill 却放行了：${firstLine(astro.error)}` };
  const a = pick(astro.data);
  const k = pick(skill.data);
  if (normalize(a) !== normalize(k)) return { accepted: true, problem: `${from} —— 两边解析出的值不同：Astro=${show(a)}，skill=${show(k)}` };
  return { accepted: true, problem: null };
}

// 校验这一层的标准：validate 放行的文章，Astro 必须不报错，frontmatter 和 skill 读到的一样，
// 字符串字段里只能有字符串（date: 2026-12-10 就是放行了之后 Astro 读到日期对象的例子）。
function validateAgrees(text, what) {
  const v = validateArticle({ filePath: ARTICLE_PATH, text, topicSlugs: TOPICS });
  if (v.errors.length) return { accepted: false, problem: null };
  const end = text.indexOf('\n---\n', 4);
  const from = `${what}：${JSON.stringify(text.slice(4, end))}`;
  const astro = astroFrontmatter(text);
  if (!astro.ok) return { accepted: true, problem: `${from} —— validate 放行了，Astro 解析却报错：${firstLine(astro.error)}` };
  if (!stringFieldsOnly(astro.data)) return { accepted: true, problem: `${from} —— validate 放行了，Astro 却解析出非字符串：${show(astro.data)}` };
  if (normalize(astro.data) !== normalize(v.data)) return { accepted: true, problem: `${from} —— validate 放行了，两边读到的不一样：Astro=${show(astro.data)}，skill=${show(v.data)}` };
  return { accepted: true, problem: null };
}

// 固定种子的随机数（mulberry32），每次跑的是同一批写法
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randomStrings = (seed, count, alphabet, maxLen) => {
  const rand = seededRandom(seed);
  const out = [];
  for (let i = 0; i < count; i++) {
    let s = '';
    const len = 1 + Math.floor(rand() * maxLen);
    for (let j = 0; j < len; j++) s += alphabet[Math.floor(rand() * alphabet.length)];
    out.push(s);
  }
  return out;
};

// —— A. 解析器对账 ——

// 不带引号的写法，以及 Astro 的解析器把它当成什么（实测结果，Astro 7.4.14）。
// 类型对不上说明 Astro 换了解析器或者规则，skill 的规则要重新对一遍。
const PLAIN_SPELLINGS = [
  // 普通文本：字符串
  ['hello', 'string'], ['agent', 'string'], ['2026-01-31 周记', 'string'], ['v1.2.3', 'string'], ['a-b-c', 'string'],
  ['a,b', 'string'], ['a:b', 'string'], ['a[b]c', 'string'], ["it's fine", 'string'], ['a\tb', 'string'], ['-abc', 'string'], ['?abc', 'string'],
  [':abc', 'string'], ['=x', 'string'], ['<<', 'string'],
  // 像别的类型、其实是字符串的写法（YAML 1.2 core schema 不认这些）
  ['1_000', 'string'], ['yes', 'string'], ['no', 'string'], ['on', 'string'], ['off', 'string'], ['y', 'string'], ['n', 'string'],
  ['0b1010', 'string'], ['1:30', 'string'], ['Inf', 'string'], ['NaN', 'string'], ['tRue', 'string'], ['fALSE', 'string'],
  ['nUll', 'string'], ['2026-12-10T10:00', 'string'], ['2026/12/10', 'string'], ['2026-12', 'string'],
  // 空值
  ['', 'null'], ['~', 'null'], ['null', 'null'], ['Null', 'null'], ['NULL', 'null'],
  // 布尔
  ['true', 'boolean'], ['True', 'boolean'], ['TRUE', 'boolean'], ['false', 'boolean'], ['False', 'boolean'], ['FALSE', 'boolean'],
  // 数字：整数、进制、小数、科学计数法、无穷大、非数
  ['2026', 'number'], ['20261210', 'number'], ['0', 'number'], ['-1', 'number'], ['+1', 'number'], ['007', 'number'],
  ['0x1F', 'number'], ['0o17', 'number'], ['1e5', 'number'], ['1E5', 'number'], ['1e+5', 'number'], ['1e-5', 'number'],
  ['-1.5e3', 'number'], ['1.5', 'number'], ['.5', 'number'], ['5.', 'number'], ['-5.', 'number'], ['+.5', 'number'],
  ['1.', 'number'], ['2026.', 'number'], ['.inf', 'number'], ['-.inf', 'number'], ['+.inf', 'number'], ['.Inf', 'number'],
  ['.INF', 'number'], ['.NaN', 'number'], ['.NAN', 'number'], ['.nan', 'number'],
  // 日期时间：月日不补零也算；不带时区按 UTC；月日超出了会顺延成别的日期
  ['2026-12-10', 'date'], ['2026-1-5', 'date'], ['2026-13-40', 'date'], ['2026-12-10T00:00:00Z', 'date'],
  ['2026-12-10T23:30:00+08:00', 'date'], ['2026-12-10T23:30:00-08:00', 'date'], ['2026-12-10 23:30:00', 'date'],
  ['2026-12-10t10:00:00', 'date'], ['2026-12-10T10:00:00.5', 'date'], ['2026-12-10T10:00:00+8', 'date'],
  ['2026-12-10T10:00:00-03:30', 'date'],
  // 开头是 YAML 的结构符号：被当成别的语法，或者直接报错
  ['- a', 'error'], ['-', 'error'], ['? abc', 'error'], ['?', 'error'], [': abc', 'error'], [',a', 'error'],
  [']a', 'error'], ['}a', 'error'], ['{a}', 'object'], ['*a', 'error'], ['> x', 'error'], ['%x', 'error'],
  ['@x', 'error'], ['`x', 'error'], ['!!int 5', 'number'],
  // 开头是结构符号：Astro 不报错，但得到的不是写的那个字符串
  ['&a text', 'string'], ['!x', 'string'], ['!!str 2026', 'string'], ['|', 'string'],
];

// 和上下文有关的整段写法。第三项是 Astro 单独解析这一段得到的数据（实测结果），'error' 表示报错
const SNIPPETS = [
  // 单独一行时 YAML 把「title:x」整个当成一个键，不是 title 字段（Astro 只认对象，所以得到空对象）
  ['冒号后没有空格', 'title:x', {}],
  ['冒号后有两个空格', 'title:  x', { title: 'x' }],
  ['冒号后是制表符', 'title:\tx', { title: 'x' }],
  ['列表项用制表符缩进', 'topics:\n\t- agent', 'error'],
  ['列表项的短横线后是制表符', 'topics:\n  -\tagent', { topics: ['agent'] }],
  ['锚点', 'title: &a 1', { title: 1 }],
  ['布尔值的其他大小写', 'draft: True', { draft: true }],
  ['行内列表后多一个右括号', 'topics: [agent]]', 'error'],
  ['行内列表里嵌套', 'topics: [[agent]]', { topics: [['agent']] }],
  ['行内列表项里是映射', 'topics: [a: b]', { topics: [{ a: 'b' }] }],
  ['行内列表项里有方括号', 'topics: [a[b]c]', 'error'],
  ['块列表项里有方括号', 'topics:\n  - a[b]c', { topics: ['a[b]c'] }],
  ['重复的键', 'title: a\ntitle: b', 'error'],
  ['合并键', 'title: x\n<<: *a', 'error'],
];

// 这些普通写法必须能不带引号直接写，生成器也不能给它们加引号（防止规则收得太紧）
const MUST_STAY_PLAIN = ['hello', '一个普通标题', '2026-01-31 周记', 'v1.2.3', 'a-b-c', 'yes', 'no', '1_000', '1:30', '0b1010'];

// 随机写法用的字符：YAML 的结构符号、数字和布尔的字母、空白、控制字符都要出现
const CHAR = String.fromCharCode;
const RANDOM_ALPHABET = [
  'a', 'b', 'c', 'x', '0', '1', '2', '9', '-', '+', '.', ':', ' ', ' ', '#', '"', "'", '[', ']', '{', '}', ',', '&', '*', '!',
  '|', '>', '%', '@', '`', '~', '=', '?', '/', '\\', '_', 'e', 'E', 'T', 'Z', 't', 'n', 'N', 'o', 'O', 'f', '文', '字', 'é', '—',
  '\t', CHAR(0), CHAR(0x1f), CHAR(0x7f), CHAR(0x85), CHAR(0xa0), CHAR(0x200b), CHAR(0x2028), CHAR(0x2029), CHAR(0x3000),
  '\n', 'true', 'false', 'null', 'True', 'FALSE', 'NULL', '~', 'inf', 'nan', '2026', '12-10', '0x', '0o', '1e5', '<<', '!!', '---',
];
const RANDOM_SEED = 20261210;
const RANDOM_COUNT = 6000;

const formsFor = (s) => [
  ['title: X', `---\ntitle: ${s}\n---\n`, (d) => d.title],
  ['块列表项 - X', `---\ntopics:\n  - ${s}\n---\n`, (d) => d.topics],
  ['行内列表项 [X]', `---\ntopics: [${s}]\n---\n`, (d) => d.topics],
  ['双引号 "X"', `---\ntitle: ${JSON.stringify(s)}\n---\n`, (d) => d.title],
];

function parserChecks() {
  section('A. 解析器对账：skill 放行的写法，Astro 必须解析出同样的字符串');
  let compared = 0;
  let accepted = 0;
  const problems = [];
  // 把写法放进一篇完整的文章：解析器放行的，整份数据要一样；validate 放行的，见 validateAgrees
  const articleFor = (s) => `---\ntitle: ${s}\ndate: "2026-12-10"\nsummary: "十个字以上的简介内容，用来做契约测试。"\ntopics: [agent]\n---\n正文。\n`;
  const record = (r) => {
    compared++;
    if (r.accepted) accepted++;
    if (r.problem) problems.push(r.problem);
  };
  const scan = (s) => {
    for (const [name, text, pick] of formsFor(s)) record(compare(text, name, pick));
    const article = articleFor(s);
    record(compare(article, '整篇文章（写法在 title 里），解析器', (d) => d));
    record(validateAgrees(article, '整篇文章（写法在 title 里），validate'));
  };

  // 1. 固定写法：Astro 的类型要和实测表一致
  const typeMismatch = [];
  for (const [s, expected] of PLAIN_SPELLINGS) {
    const astro = astroFrontmatter(`---\ntitle: ${s}\n---\n`);
    const actual = astro.ok ? astroType(astro.data.title) : 'error';
    if (actual !== expected) typeMismatch.push(`${JSON.stringify(s)}：表里写的是 ${expected}，现在是 ${actual}`);
    scan(s);
  }
  check(
    `固定写法 ${PLAIN_SPELLINGS.length} 种：Astro 的解析类型和实测表一致`,
    typeMismatch.length === 0,
    typeMismatch.join('\n      '),
  );

  // 2. 整段写法：类型和实测表一致；skill 接受的，整份数据要和 Astro 的相同
  const snippetProblems = [];
  for (const [name, snippet, expected] of SNIPPETS) {
    const probe = astroFrontmatter(`---\n${snippet}\n---\n`);
    const actual = probe.ok ? normalize(probe.data) : 'error';
    const wanted = expected === 'error' ? 'error' : normalize(expected);
    if (actual !== wanted) snippetProblems.push(`${name}：表里写的是 ${wanted}，现在是 ${actual}`);
    const text = `---\ntitle: "标题"\ndate: "2026-12-10"\nsummary: "十个字以上的简介内容，用来做契约测试。"\n${snippet}\n---\n`;
    record(compare(text, name, (d) => d));
    record(validateAgrees(text, name));
  }
  check(
    `整段写法 ${SNIPPETS.length} 种：Astro 的解析结果和实测表一致，skill 接受的与 Astro 解析结果相同`,
    snippetProblems.length === 0,
    snippetProblems.join('\n      '),
  );

  // 3. 普通写法不能被误伤
  const overStrict = [];
  for (const s of MUST_STAY_PLAIN) {
    for (const [name, text] of [
      ['title', `---\ntitle: ${s}\n---\n`],
      ['块列表项', `---\ntopics:\n  - ${s}\n---\n`],
      ['行内列表项', `---\ntopics: [${s}]\n---\n`],
    ]) {
      const r = skillParse(text);
      if (r.errors.length) overStrict.push(`${name}: ${JSON.stringify(s)} 被拒绝：${r.errors[0].message}`);
    }
    const line = generateFrontmatter({ title: s }).split('\n')[1];
    if (line !== `title: ${s}`) overStrict.push(`生成器给 title ${JSON.stringify(s)} 加了引号：${line}`);
  }
  check(`普通写法 ${MUST_STAY_PLAIN.length} 种不用加引号，生成器也不加`, overStrict.length === 0, overStrict.join('\n      '));

  // 4. 随机写法
  const fixedProblems = problems.length;
  for (const s of randomStrings(RANDOM_SEED, RANDOM_COUNT, RANDOM_ALPHABET, 6)) scan(s);
  check(
    `随机写法 ${RANDOM_COUNT} 个（种子 ${RANDOM_SEED}）：固定写法和随机写法都没有不一致`,
    problems.length === 0,
    `${problems.length} 处，前 10 处：\n      ${problems.slice(0, 10).join('\n      ')}`,
  );
  if (fixedProblems) console.log(`    （其中固定写法 ${fixedProblems} 处）`);
  console.log(`    解析器对账共比较 ${compared} 处，skill 放行 ${accepted} 处，全部和 Astro 一致。`);
  return problems.length === 0;
}

function generatorChecks() {
  section('A. 生成器对账：generateFrontmatter 的输出，两边必须解析出同样的值');
  const problems = [];
  const checkOne = (s, label) => {
    const text = generateFrontmatter({ title: s, date: s, updated: s, summary: s, topics: [s], draft: true });
    const name = `${label} ${JSON.stringify(s)}`;
    const skill = skillParse(text);
    if (skill.errors.length) {
      problems.push(`${name}：生成器的输出过不了自己的解析器：${skill.errors[0].message}`);
      return;
    }
    // 读回来的必须就是输进去的那个值
    const back = skill.data;
    if (back.title !== s || back.date !== s || back.updated !== s || back.summary !== s
      || back.topics.length !== 1 || back.topics[0] !== s) {
      problems.push(`${name}：生成器的输出读回来和输进去的不一样：${show(back)}`);
      return;
    }
    const astro = astroFrontmatter(text);
    if (!astro.ok) problems.push(`${name}：生成器的输出 Astro 解析报错：${firstLine(astro.error)}`);
    else if (normalize(astro.data) !== normalize(skill.data)) {
      problems.push(`${name}：生成器的输出两边解析不同：Astro=${show(astro.data)}，skill=${show(skill.data)}`);
    }
  };
  for (const [s] of PLAIN_SPELLINGS) checkOne(s, '固定写法');
  const special = [
    '第一行\n第二行', 'a\rb', `换行符 a${CHAR(0x2028)}b`, `段落符 a${CHAR(0x2029)}b`, '制表\t符', '引号"和反斜杠\\',
    '  两头空格  ', `孤立代理项 ${CHAR(0xd800)}`, `控制字符 ${CHAR(0)} ${CHAR(0x1f)} ${CHAR(0x7f)}`,
  ];
  for (const s of special) checkOne(s, '特殊字符');
  const alphabet = ['a', '0', '-', ':', ' ', '#', '"', "'", '[', ']', '{', ',', '&', '*', '!', '|', '>', '%', '@', '`', '~', '\\', '/', '文',
    '\n', '\t', CHAR(0x2028), CHAR(0x2029), CHAR(0), CHAR(0x7f), CHAR(0x85), CHAR(0xd800), 'true', 'null', '2026', '12-10', '1e5'];
  for (const s of randomStrings(7, 2000, alphabet, 7)) checkOne(s, '随机写法');
  check(
    `固定写法 ${PLAIN_SPELLINGS.length} 种、特殊字符 ${special.length} 种、随机写法 2000 个（种子 7）：生成器的输出两边解析一致`,
    problems.length === 0,
    `${problems.length} 处，前 10 处：\n      ${problems.slice(0, 10).join('\n      ')}`,
  );
  return problems.length === 0;
}

// —— B / C 共用：跑 skill 的命令行 ——

function runCli(args, input) {
  const r = spawnSync(process.execPath, [join(ROOT, 'skills/publish-post/scripts/publish.mjs'), ...args], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, output: stripAnsi(`${r.stdout}${r.stderr}`) };
}

// —— B. 反向断言 ——

function incidentChecks(workDir) {
  section('B. 反向断言：事故里的写法（date 不带引号）现在会被 skill 的 validate 拒绝');
  // 按 SKILL.md 的推荐流程走：JSON → frontmatter 子命令 → 追加正文
  const generated = runCli(['frontmatter'], JSON.stringify({
    title: '契约测试：事故写法',
    date: '2026-12-10',
    summary: '这是契约测试用的简介，用来复现日期不带引号的事故。',
    topics: ['agent'],
    draft: false,
  }));
  check('frontmatter 子命令生成的 date 带双引号', generated.status === 0 && generated.output.includes('date: "2026-12-10"'), generated.output.trim());

  // 事故里的写法：生成结果去掉 date 的引号
  const incident = generated.output.replace('date: "2026-12-10"', 'date: 2026-12-10');
  check('测试文件确实是不带引号的写法', incident !== generated.output);
  const file = join(workDir, 'incident.md');
  writeFileSync(file, `${incident}\n正文。\n`);
  const v = runCli(['validate', '--file', file]);
  rmSync(file, { force: true });

  check('validate 退出码 2', v.status === 2, `退出码 ${v.status}，输出：${v.output.trim()}`);
  check('报错带行号（第 3 行）', /第 3 行/.test(v.output), v.output.trim());
  check('说明原因：网站构建时 YAML 把它当成日期而不是文本', /YAML/.test(v.output) && /日期/.test(v.output), v.output.trim());
  check('给出改法（加双引号）', /加双引号/.test(v.output) && /date: "2026-12-10"/.test(v.output), v.output.trim());
  console.log('    validate 的输出：');
  for (const line of v.output.trim().split('\n')) console.log(`      ${line}`);

  // 同一类写法一并拦下：不带引号的数字、布尔、空值、日期时间，出现在哪个字段都一样
  const valid = [
    '---',
    'title: "标题"',
    'date: "2026-12-10"',
    'summary: "十个字以上的简介内容，用来做契约测试。"',
    'topics: [agent]',
    '---',
    '',
    '正文。',
    '',
  ].join('\n');
  const cases = [
    ['数字标题', 'title: "标题"', 'title: 2026'],
    ['布尔标题', 'title: "标题"', 'title: true'],
    ['空值简介', 'summary: "十个字以上的简介内容，用来做契约测试。"', 'summary: ~'],
    ['科学计数法', 'title: "标题"', 'title: 1e5'],
    ['十六进制', 'title: "标题"', 'title: 0x1F'],
    ['带时刻的日期', 'date: "2026-12-10"', 'date: 2026-12-10T10:00:00+08:00'],
    ['带引号但带时刻的日期', 'date: "2026-12-10"', 'date: "2026-12-10T00:30:00+08:00"'],
    ['不存在的日期', 'date: "2026-12-10"', 'date: "2026-13-40"'],
    ['不存在的 updated', 'topics: [agent]', 'updated: "2026-02-30"\ntopics: [agent]'],
    ['不带引号的 updated', 'topics: [agent]', 'updated: 2026-12-11\ntopics: [agent]'],
    ['块列表项是数字', 'topics: [agent]', 'topics:\n  - 2026'],
    ['行内列表项是布尔', 'topics: [agent]', 'topics: [true]'],
  ];
  const notRejected = [];
  for (const [name, from, to] of cases) {
    if (!valid.includes(from)) throw new Error(`测试本身写错了：找不到 ${from}`);
    const text = valid.replace(from, to);
    const r = validateArticle({ filePath: join(workDir, 'case.md'), text, topicSlugs: TOPICS });
    if (!r.errors.length) notRejected.push(name);
  }
  check(
    `同一类写法 ${cases.length} 种（数字、布尔、空值、带时刻的日期、不存在的日期，出现在 title、summary、date、updated、列表项里）都被拦下`,
    notRejected.length === 0,
    `没拦下：${notRejected.join('、')}`,
  );

  // 日期还必须是真实存在的日历日期。date: "2026-13-40" 格式是对的，以前 skill 的 validate 和站点都放行，页面显示 2026-13-40。
  const impossible = '---\ntitle: "契约测试：不存在的日期"\ndate: "2026-13-40"\nsummary: "这是契约测试用的简介，日期是不存在的。"\ntopics: [agent]\n---\n正文。\n';
  const impossibleFile = join(workDir, 'impossible-date.md');
  writeFileSync(impossibleFile, impossible);
  const v2 = runCli(['validate', '--file', impossibleFile]);
  rmSync(impossibleFile, { force: true });
  check('不存在的日期（date: "2026-13-40"）：validate 退出码 2', v2.status === 2, `退出码 ${v2.status}，输出：${v2.output.trim()}`);
  check(
    '不存在的日期：报错在第 3 行，说明不是真实存在的日期，并给出改法',
    /第 3 行/.test(v2.output) && /date 必须是真实存在的日期：2026-13-40 的月份不在 1 到 12 之间/.test(v2.output) && /改成真实存在的日期/.test(v2.output),
    v2.output.trim(),
  );
  console.log('    validate 的输出：');
  for (const line of v2.output.trim().split('\n')) console.log(`      ${line}`);
  return v.status === 2 && v2.status === 2;
}

// —— C. 构建对账 ——

// 临时文章的文件名。真文章不会叫这个名字；跑之前就存在说明上次没清理干净，直接停下，不动它们。
const SUMMARY = '"十个字以上的简介内容，用来做契约测试。"';
// 反例：这几种文章都必须让生产构建失败。它们证明规则真的作用在构建这条路上，
// 也证明这个测试能发现构建失败。Astro 遇到第一篇不合法的文章就停，所以每个反例单独构建一次。
const NEGATIVES = [
  {
    slug: 'contract-test-numeric-title',
    what: 'title: 2026 不带引号',
    // YAML 把它当成数字，站点要求字符串
    text: `---\ntitle: 2026\ndate: "2026-12-10"\nsummary: ${SUMMARY}\ntopics: [agent]\n---\n\n正文。\n`,
    skillMessage: /数字/,
    line: 2,
    buildError: /title.*Expected type .*string.*received .*number/,
  },
  {
    slug: 'contract-test-date-with-time',
    what: 'date 带时刻（date: 2026-12-10T00:30:00+08:00）',
    // 它是 UTC 的 2026-12-09 16:30。以前站点会把它悄悄显示成 2026-12-09，和写的差了一天。
    text: `---\ntitle: "契约测试：date 带时刻"\ndate: 2026-12-10T00:30:00+08:00\nsummary: ${SUMMARY}\ntopics: [agent]\n---\n\n正文。\n`,
    skillMessage: /日期时间而不是文本/,
    line: 3,
    buildError: /date 只能写 YYYY-MM-DD，不要带时刻/,
  },
  {
    slug: 'contract-test-impossible-date',
    what: 'date 是不存在的日期（date: "2026-13-40"）',
    // 格式是对的，但 13 月不存在。以前 skill 和站点都放行，页面显示 2026-13-40。
    text: `---\ntitle: "契约测试：不存在的日期"\ndate: "2026-13-40"\nsummary: ${SUMMARY}\ntopics: [agent]\n---\n\n正文。\n`,
    skillMessage: /date 必须是真实存在的日期：2026-13-40 的月份不在 1 到 12 之间/,
    line: 3,
    buildError: /date 必须是真实存在的日期：2026-13-40 的月份不在 1 到 12 之间/,
  },
];
const UNQUOTED_SLUG = 'contract-test-unquoted-date';
const GENERATED = {
  'contract-test-generated-plain': {
    json: { title: '契约测试：普通文章', date: '2026-12-10', summary: '这是契约测试生成的普通文章，验证发布 skill 和网站构建一致。', topics: ['agent'], draft: false },
    title: '契约测试：普通文章',
    dates: ['2026-12-10'],
  },
  // 值本身像数字、像日期时间：生成器必须加引号，否则站点会把它们当成别的类型
  'contract-test-generated-tricky': {
    json: { title: '2026', date: '2026-12-10', updated: '2026-12-11', summary: '2026-12-10T10:00:00Z', topics: ['rag'], draft: false },
    title: '2026',
    dates: ['2026-12-10', '2026-12-11'],
  },
  // 值里有冒号、井号、引号、首尾空格：一直都要加引号
  'contract-test-generated-special': {
    json: { title: '标题: 副标题 #1', date: '2026-12-10', summary: '他说："带引号的简介要转义"，两头留空格也行。 ', topics: ['reading-notes', 'retrospectives'], draft: false },
    title: '标题: 副标题 #1',
    dates: ['2026-12-10'],
  },
};
const fixturePath = (slug) => join(POSTS_DIR, `${slug}.md`);
const ALL_FIXTURE_PATHS = [...NEGATIVES.map((n) => n.slug), UNQUOTED_SLUG, ...Object.keys(GENERATED)].map(fixturePath);
const removeFixtures = () => {
  for (const p of ALL_FIXTURE_PATHS) rmSync(p, { force: true });
};

// 去掉终端颜色码。Astro 的日志在 CI 里（环境变量里有 CI 或 FORCE_COLOR 时）带颜色码，
// 不去掉的话报错行是「<颜色码>date<颜色码>: …」，按字段名开头去找会找不到。
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

function runBuild(label, env) {
  const started = Date.now();
  const r = spawnSync('npm', ['run', 'build'], {
    cwd: ROOT,
    encoding: 'utf8',
    // 固定打开颜色：让本地和 CI 看到的是同一种输出，读报错的那段代码在本地也走带颜色码的路径
    env: { ...process.env, FORCE_COLOR: '1', ...env },
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  const output = stripAnsi(`${r.stdout}${r.stderr}`);
  console.log(`  · ${label}（TZ=${env.TZ || '构建机器的默认时区'}，${((Date.now() - started) / 1000).toFixed(1)} 秒）：${r.status === 0 ? '构建通过' : `构建失败，退出码 ${r.status}`}`);
  return { ok: r.status === 0, output };
}
// Astro 的报错行是「字段名: 报错」（终端里字段名带加粗记号），只留 InvalidContentEntryDataError 那一行和这些字段行
const errorLines = (output) => output.split('\n')
  .map((l) => l.trim().replace(/^(\S+)\*\*: \*\*/, '$1: '))
  .filter((l) => /InvalidContentEntryDataError|^(title|date|updated|summary|topics|draft):/.test(l)).slice(0, 6);
const pageOf = (slug) => {
  const file = join(DIST_DIR, 'posts', slug, 'index.html');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

function buildChecks() {
  section('C. 构建对账：skill 生成并放行的文章，生产构建能通过；不带引号的纯日期不再弄坏整站构建');

  for (const { slug, what, text, skillMessage, line, buildError } of NEGATIVES) {
    const skill = validateArticle({ filePath: fixturePath(slug), text, topicSlugs: TOPICS });
    check(`反例（${what}）：skill 的 validate 拒绝，报在第 ${line} 行`, skill.errors.some((e) => e.line === line && skillMessage.test(e.message)), JSON.stringify(skill.errors));
    writeFileSync(fixturePath(slug), text);
    const r = runBuild(`反例「${what}」，预期失败`, {});
    rmSync(fixturePath(slug), { force: true });
    check(`反例（${what}）：生产构建确实失败`, !r.ok, '构建通过了，这个测试发现不了构建失败');
    const lines = errorLines(r.output);
    const hit = lines.find((l) => buildError.test(l)) || '';
    check(`反例（${what}）：失败信息写明原因`, r.output.includes(slug) && hit !== '', lines.join(' / ') || '（没有错误信息）');
    console.log(`    构建的报错：${hit}`);
  }

  // 正例：走 SKILL.md 的推荐流程，JSON → frontmatter 子命令 → 追加正文 → validate
  const notValidated = [];
  for (const [slug, { json }] of Object.entries(GENERATED)) {
    const fm = runCli(['frontmatter'], JSON.stringify(json));
    writeFileSync(fixturePath(slug), `${fm.output}\n这是契约测试生成的文章正文。\n`);
    const v = runCli(['validate', '--file', fixturePath(slug)]);
    if (fm.status !== 0 || v.status !== 0) notValidated.push(`${slug}：frontmatter 退出码 ${fm.status}，validate 退出码 ${v.status}\n${v.output.trim()}`);
  }
  check(`生成器生成的 ${Object.keys(GENERATED).length} 篇文章都通过了 skill 的 validate`, notValidated.length === 0, notValidated.join('\n      '));
  console.log(`    ${Object.keys(GENERATED)[1]} 的 frontmatter：`);
  for (const line of readFileSync(fixturePath(Object.keys(GENERATED)[1]), 'utf8').split('\n').slice(0, 7)) console.log(`      ${line}`);

  // 站点的兜底：手写时漏了引号。skill 不认这种写法，站点不应该因此整站构建失败（只认纯日期，见上面的反例）。
  const unquoted = `---\ntitle: "契约测试：date 不带引号"\ndate: 2026-12-10\nupdated: 2026-12-11\nsummary: "这是手写时忘了加引号的文章，验证站点不会因此构建失败。"\ntopics: [agent]\n---\n\n正文。\n`;
  writeFileSync(fixturePath(UNQUOTED_SLUG), unquoted);
  const skillOnUnquoted = validateArticle({ filePath: fixturePath(UNQUOTED_SLUG), text: unquoted, topicSlugs: TOPICS });
  check('不带引号的纯日期（date: 2026-12-10）：skill 的 validate 拒绝，报在第 3 行并给出加引号的改法', skillOnUnquoted.errors.some((e) => e.line === 3 && /加双引号/.test(e.fix)), JSON.stringify(skillOnUnquoted.errors));

  // 纯日期解析出来是 UTC 零点。在 UTC+14 和 UTC-11 两个极端时区下各构建一次，页面上还应该是写的那一天。
  let ok = true;
  for (const [label, env] of [['默认时区', {}], ['UTC+14', { TZ: 'Pacific/Kiritimati' }], ['UTC-11', { TZ: 'Pacific/Pago_Pago' }]]) {
    const r = runBuild(label, env);
    const bad = [];
    if (!r.ok) {
      bad.push(`构建失败：${errorLines(r.output).join(' / ')}`);
    } else {
      for (const [slug, { title, dates }] of Object.entries(GENERATED)) {
        const html = pageOf(slug);
        if (!html) { bad.push(`${slug}：页面没有生成`); continue; }
        if (!html.includes(`<h1 class="post-title">${escapeHtml(title)}</h1>`)) bad.push(`${slug}：页面上的标题不对`);
        for (const d of dates) {
          if (!html.includes(`<time datetime="${d}">${d}</time>`)) bad.push(`${slug}：页面上没有日期 ${d}`);
        }
      }
      const html = pageOf(UNQUOTED_SLUG);
      if (!html) bad.push(`${UNQUOTED_SLUG}：页面没有生成`);
      else {
        for (const d of ['2026-12-10', '2026-12-11']) {
          if (!html.includes(`<time datetime="${d}">${d}</time>`)) bad.push(`${UNQUOTED_SLUG}：页面上没有 ${d}，和写的那一天差了一天`);
        }
      }
    }
    check(`${label}：${Object.keys(GENERATED).length + 1} 篇文章的生产构建通过，页面都生成了，不带引号的纯日期显示的也是写的那一天`, bad.length === 0, bad.join('；'));
    ok = ok && bad.length === 0;
  }
  return ok;
}

// —— 主流程 ——

const stale = ALL_FIXTURE_PATHS.filter((p) => existsSync(p));
if (stale.length) {
  console.error('内容目录里有这个测试上次没清理掉的文章，先确认后删掉再跑：');
  for (const p of stale) console.error(`  ${p}`);
  process.exit(1);
}
// 被中断时也把测试文章删掉（上面的检查过了才注册，不会删到跑之前就在的文件）
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));
process.on('exit', removeFixtures);

const workDir = mkdtempSync(join(tmpdir(), 'pp-contract-'));
let ok = true;
try {
  ok = parserChecks() && ok;
  ok = generatorChecks() && ok;
  ok = incidentChecks(workDir) && ok;
  ok = buildChecks() && ok;
} finally {
  removeFixtures();
  rmSync(workDir, { recursive: true, force: true });
}

section('清理');
check('内容目录里的测试文章都已删除', !ALL_FIXTURE_PATHS.some((p) => existsSync(p)));

console.log(`\n===== 契约测试：${summary.pass} 项通过，${summary.fail} 项失败 =====`);
if (summary.fail) {
  console.log('失败项：');
  for (const f of summary.failures) console.log(`  - ${f}`);
}
process.exit(ok && summary.fail === 0 ? 0 : 1);
