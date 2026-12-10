// 严格的 frontmatter YAML 子集：解析与生成。
// 只支持「键: 值」；字符串可以是纯文本或 JSON 风格双引号串；
// 数组支持块列表（- 项）或行内列表（[a, b]）；布尔值 true / false。
// 值后面可以带 # 注释（井号前要有空白），整行注释也支持。
// 子集之外的写法一律报错并给出改法，不做猜测。
//
// 和站点保持一致：网站构建时 Astro 按 YAML 解析 frontmatter，用的是另一个解析器。
// 这边放行的写法，那边必须解析出同样的值，否则整站构建失败。
// 2026-12-10 的事故就是这么来的：date: 2026-12-10 这边当成字符串，YAML 当成日期对象。
// 所以不带引号的纯文本除了原有的限制（不含冒号加空格、井号、引号，首尾没有空格），
// 还要满足 plainScalarProblem 里的几条，主要两条：
//   1. YAML 不会把它解析成别的类型（数字、布尔、空值、日期时间）；
//   2. 它在 YAML 里就是一段纯文本（开头不是列表、锚点、标签这类结构符号，里面没有控制字符）。
// 生成器（generateFrontmatter / formatScalar）用的是同一个判断，生成的东西一定过得了自己的解析器。
// 两边有没有再漂移，由 scripts/contract-test.mjs 拿 Astro 真正的解析器核对。

// 冒号后面必须紧跟空格或制表符，或者这一行到此为止。
// 少了空格（title:x）YAML 会把整行当成一个键，和这边的理解不一样，所以这里不匹配，另行报错。
const KEY_RE = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t](.*))?$/;
const KEY_NO_SPACE_RE = /^([A-Za-z][A-Za-z0-9_-]*):(\S.*)$/;
const ITEM_RE = /^-[ \t]+(.*)$/;

// 不带引号的值，YAML 会把它当成什么类型（null 表示字符串）。
// 规则照抄站点所用解析器里的判断（yaml 包的 core schema，外加 timestamp 标签）。
// 下划线分隔的数字、yes/no/on/off、0b 二进制、时分秒这些是 YAML 1.1 的写法，这里是字符串。
const YAML_TIMESTAMP_RE = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:t|T|[ \t]+)[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:\.[0-9]+)?(?:[ \t]*(?:Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?$/;
const YAML_NULL_RE = /^(?:~|[Nn]ull|NULL)?$/;
const YAML_BOOL_RE = /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/;
const YAML_NUMBER_RES = [
  /^[-+]?[0-9]+$/, // 十进制整数
  /^0x[0-9a-fA-F]+$/, // 十六进制
  /^0o[0-7]+$/, // 八进制
  /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/, // 小数
  /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/, // 科学计数法
  /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/, // 无穷大、非数
];
const YAML_TYPE_NAMES = { date: '日期时间', null: '空值（null）', bool: '布尔值', number: '数字' };

// 开头不能是这些：YAML 把它们当映射、列表、锚点、别名、标签、块标量，% @ ` 则直接报错。
// - ? : 只有后面跟着空白（或者它自己就是值的全部）时才是结构符号，所以单独判断。
const YAML_INDICATOR_START_RE = /^[[\]{},&*!|>%@`]/;
const YAML_INDICATOR_WITH_SPACE_RE = /^[-?:](?:\s|$)/;

// 值里有没有控制字符（C0、DEL、C1）或 YAML 当成换行的 U+2028、U+2029。
// 制表符在纯文本里是安全的，allowTab 时不算。
function hasControlChars(s, { allowTab = false } = {}) {
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (allowTab && c === 0x09) continue;
    if (c < 0x20 || (c >= 0x7f && c < 0xa0) || c === 0x2028 || c === 0x2029) return true;
  }
  return false;
}

export function yamlPlainType(s) {
  if (YAML_TIMESTAMP_RE.test(s)) return 'date';
  if (YAML_NULL_RE.test(s)) return 'null';
  if (YAML_BOOL_RE.test(s)) return 'bool';
  if (YAML_NUMBER_RES.some((re) => re.test(s))) return 'number';
  return null;
}

// 按双引号串的写法输出。JSON 的转义 YAML 双引号串都认；
// 只有 U+2028、U+2029 在 YAML 里算换行，要写成转义形式才不会被折成空格。
export function quoteScalar(s) {
  return JSON.stringify(String(s)).replace(/[\u{2028}\u{2029}]/gu, (c) => `\\u${c.codePointAt(0).toString(16)}`);
}

/**
 * 不带引号的纯文本值能不能原样写。能就返回 null，不能返回 { message, fix }。
 * fix 里的 {写法} 由调用方换成带前缀的双引号写法，例如 date: "2026-12-10"。
 * @param {string} s
 * @param {{flow?: boolean}} [opts] flow：这个值在行内列表 [ ] 里（YAML 的规则更严）
 */
export function plainScalarProblem(s, { flow = false } = {}) {
  if (s === '') return { message: '值为空', fix: '填上值，或这一行删掉。' };
  if (s.startsWith("'")) {
    return { message: '以单引号开头，YAML 会把它当成单引号字符串，本 skill 只支持双引号', fix: '改用双引号：写成 {写法}。' };
  }
  if (hasControlChars(s, { allowTab: true })) {
    return { message: '纯文本值里有控制字符，YAML 解析出来的内容和写的不一样', fix: '写成 {写法}（加双引号，控制字符写成转义形式）。' };
  }
  const yamlType = yamlPlainType(s);
  if (yamlType) {
    return {
      message: `不带引号的「${s}」在网站构建时会被 YAML 当成${YAML_TYPE_NAMES[yamlType]}而不是文本，整站构建会失败`,
      fix: '写成 {写法}（加双引号）。',
    };
  }
  if (YAML_INDICATOR_START_RE.test(s) || YAML_INDICATOR_WITH_SPACE_RE.test(s)) {
    return {
      message: `以「${s[0]}」开头在 YAML 里是特殊语法（列表、锚点、标签、注释等），不带引号会解析成别的东西或直接报错，网站构建会失败`,
      fix: '写成 {写法}（加双引号）。',
    };
  }
  if (flow && /[[\]{}]/.test(s)) {
    return {
      message: '行内列表的项里出现「[」「]」「{」「}」会被 YAML 当成嵌套的列表或映射，网站构建会失败',
      fix: '把这一项写成 {写法}（加双引号）。',
    };
  }
  if (/:\s/.test(s) || /:\s*$/.test(s)) {
    return { message: '纯文本值里含「冒号+空格」或以冒号结尾', fix: '含冒号的值必须用双引号：写成 {写法}。' };
  }
  if (s.includes('#')) {
    return { message: '纯文本值含 #', fix: '含 # 的值必须用双引号：写成 {写法}。' };
  }
  if (s.includes('"')) {
    return { message: '纯文本值里含引号', fix: '含引号的值必须用双引号串（内部的引号写成 \\"）：写成 {写法}。' };
  }
  if (s !== s.trim()) {
    return { message: '首尾有空格', fix: '去掉首尾空格；要保留就写成 {写法}。' };
  }
  return null;
}

// 解析一个值（纯文本或双引号串）。返回 { value, quoted } 或 { error }。
// quoted：源文件里是不是带双引号。
function parseScalar(raw, lineNo, what, { flow = false, fixPrefix = '' } = {}) {
  const s = raw;
  const fail = (problem) => ({ error: { line: lineNo, message: `${what}：${problem.message}`, fix: problem.fix.replace('{写法}', `${fixPrefix}${quoteScalar(s)}`) } });

  if (s.startsWith('"')) {
    try {
      const value = JSON.parse(s);
      if (typeof value !== 'string') return fail({ message: '双引号串里必须是字符串', fix: '写成 "文本" 的形式。' });
      return { value, quoted: true };
    } catch {
      return fail({ message: '双引号串没有正确闭合或包含非法转义', fix: '用 JSON 风格的双引号串，内部的引号写成 \\"。' });
    }
  }
  if (s.startsWith('#')) return fail({ message: '以 # 开头会被当成注释，本 skill 不支持注释', fix: '删掉 #，或整体用双引号包起来：{写法}。' });
  const problem = plainScalarProblem(s, { flow });
  if (problem) return fail(problem);
  return { value: s, quoted: false };
}

// 只去掉首尾的空格和制表符，不动别的空白字符（全角空格这类 YAML 不当空白，是值的一部分）
const trimSpaces = (s) => s.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
const isBlank = (line) => trimSpaces(line) === '';

// 去掉行内注释：双引号串外面的「空白+#」到行尾。未闭合的引号不在此处报错，交给 parseScalar。
export function stripComment(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (!inStr && ch === '#' && (i === 0 || /[ \t]/.test(line[i - 1]))) {
      return line.slice(0, i).replace(/[ \t]+$/, '');
    }
  }
  return line;
}

// 解析 frontmatter。返回 { data, errors, meta }。
// meta 记录每个值在源文件里的位置和写法：meta.键 = { line, quoted }；
// 列表是 { line, items: [{ line, quoted }] }。有错误时 data 为 null。
export function parseFrontmatter(text) {
  const errors = [];
  const meta = {};
  const lines = text.split(/\r?\n/);

  if (lines[0] === '') lines.shift();
  if (lines[0] !== '---') {
    return { data: null, errors: [{ line: 1, message: '文件必须以 --- 开头', fix: '第一行写 ---，然后是 frontmatter，再一行 --- 结束。' }], meta };
  }
  const end = lines.indexOf('---', 1);
  if (end === -1) {
    return { data: null, errors: [{ line: 1, message: 'frontmatter 没有结束标记', fix: '在 frontmatter 末尾加一行 ---。' }], meta };
  }

  const data = {};
  let currentKey = null; // 正在收集块列表的键
  for (let i = 1; i < end; i++) {
    const lineNo = i + 1;
    const raw = stripComment(lines[i]);
    // 只认空格和制表符：全角空格这类字符 YAML 不当空白，留着当值的一部分
    if (isBlank(raw)) { currentKey = null; continue; }

    // YAML 不允许用制表符缩进，带了会直接报错
    if (/^[ \t]*\t/.test(raw)) {
      errors.push({ line: lineNo, message: '这一行用制表符（Tab）缩进，YAML 不允许，网站构建会失败', fix: '把行首的制表符换成空格。' });
      currentKey = null;
      continue;
    }

    const item = ITEM_RE.exec(raw.replace(/^[ \t]+/, ''));
    if (item) {
      if (!currentKey) {
        errors.push({ line: lineNo, message: `列表项「${raw.trim()}」前面没有待填列表的键`, fix: '块列表要紧跟在某个键的下一行，例如：\ntopics:\n  - agent\n（本 skill 约定缩进可以省略，写成「- agent」即可）' });
        continue;
      }
      const parsed = parseScalar(item[1], lineNo, `${currentKey} 列表项`, { fixPrefix: '- ' });
      if (parsed.error) { errors.push(parsed.error); continue; }
      data[currentKey].push(parsed.value);
      meta[currentKey].items.push({ line: lineNo, quoted: parsed.quoted });
      continue;
    }

    const m = KEY_RE.exec(raw);
    if (!m) {
      const noSpace = KEY_NO_SPACE_RE.exec(raw);
      if (noSpace) {
        errors.push({
          line: lineNo,
          message: `键 ${noSpace[1]} 的冒号后面没有空格：YAML 会把「${raw.trim()}」整个当成一个键，网站构建会失败`,
          fix: `写成 ${noSpace[1]}: 值（冒号后面加一个空格；值里有特殊字符时用双引号）。`,
        });
      } else {
        errors.push({ line: lineNo, message: `无法解析这一行：「${raw.trim()}」`, fix: '只支持「键: 值」这一种写法，不支持嵌套、多行字符串等。' });
      }
      currentKey = null;
      continue;
    }
    const key = m[1];
    const rest = m[2] ?? '';
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      errors.push({ line: lineNo, message: `键 ${key} 出现了两次`, fix: `删掉其中一个 ${key}。` });
      continue;
    }
    if (rest === '') {
      // 值为空：必须是块列表
      const nextNonEmpty = lines.slice(i + 1, end).find((l) => !isBlank(l));
      if (!nextNonEmpty || !ITEM_RE.test(nextNonEmpty.replace(/^[ \t]+/, ''))) {
        errors.push({ line: lineNo, message: `键 ${key} 没有值`, fix: `写成「${key}: 值」，或用块列表：\n${key}:\n  - 项` });
        currentKey = null;
        continue;
      }
      data[key] = [];
      meta[key] = { line: lineNo, items: [] };
      currentKey = key;
      continue;
    }
    if (rest.startsWith('[')) {
      const parsedList = parseInlineList(rest, lineNo);
      if (parsedList.error) { errors.push(parsedList.error); currentKey = null; continue; }
      data[key] = parsedList.value;
      meta[key] = { line: lineNo, items: parsedList.items };
      currentKey = null;
      continue;
    }
    // 布尔值按 YAML 的写法认：true/True/TRUE、false/False/FALSE
    if (YAML_BOOL_RE.test(rest)) {
      data[key] = rest.toLowerCase() === 'true';
      meta[key] = { line: lineNo, quoted: false };
      currentKey = null;
      continue;
    }
    const parsed = parseScalar(rest, lineNo, key, { fixPrefix: `${key}: ` });
    if (parsed.error) { errors.push(parsed.error); currentKey = null; continue; }
    data[key] = parsed.value;
    meta[key] = { line: lineNo, quoted: parsed.quoted };
    currentKey = null;
  }

  return { data: errors.length ? null : data, errors, meta };
}

// 行内列表 [a, b]。返回 { value, items } 或 { error }。
function parseInlineList(raw, lineNo) {
  if (!raw.endsWith(']')) {
    return { error: { line: lineNo, message: '行内列表没有以 ] 结尾', fix: '写成 [a, b] 的形式。' } };
  }
  const inner = raw.slice(1, -1);
  if (trimSpaces(inner) === '') return { value: [], items: [] };
  // 顶层逗号切分（双引号串里的逗号不算）
  const parts = [];
  let depth = 0;
  let inStr = false;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\') { cur += inner[++i] ?? ''; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; cur += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  const value = [];
  const items = [];
  for (const part of parts) {
    const p = trimSpaces(part);
    if (p === '') {
      return { error: { line: lineNo, message: '行内列表里有空项', fix: '写成 [a, b]，不要有多余的逗号。' } };
    }
    const parsed = parseScalar(p, lineNo, '行内列表项', { flow: true });
    if (parsed.error) return { error: parsed.error };
    value.push(parsed.value);
    items.push({ line: lineNo, quoted: parsed.quoted });
  }
  return { value, items };
}

// 值不加引号能不能原样写。不能就必须用双引号（formatScalar 会处理）。
// 除了解析器那几条，换行、制表符这类控制字符也要加引号才保得住原样（解析器按行读，见不到它们）。
export function needsQuote(s) {
  if (typeof s !== 'string') return false;
  if (hasControlChars(s)) return true;
  return plainScalarProblem(s) !== null;
}

export function formatScalar(s) {
  return needsQuote(s) ? quoteScalar(s) : s;
}

// 从一个 JSON 对象生成合法的 frontmatter 文本
export function generateFrontmatter(obj) {
  const order = ['title', 'date', 'updated', 'summary', 'topics', 'draft'];
  const keys = Object.keys(obj).sort((a, b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const lines = ['---'];
  for (const key of keys) {
    const v = obj[key];
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) { lines.push(`${key}: []`); continue; }
      lines.push(`${key}:`);
      for (const item of v) lines.push(`  - ${formatScalar(String(item))}`);
      continue;
    }
    if (typeof v === 'boolean') { lines.push(`${key}: ${v}`); continue; }
    // date、updated 一律带双引号：不带引号的日期会被 YAML 当成日期对象，网站构建会失败
    const text = String(v);
    const alwaysQuote = key === 'date' || key === 'updated';
    lines.push(`${key}: ${alwaysQuote ? quoteScalar(text) : formatScalar(text)}`);
  }
  lines.push('---');
  return lines.join('\n') + '\n';
}
