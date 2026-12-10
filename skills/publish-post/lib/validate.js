// 文章校验：frontmatter schema、slug、主题、图片、路径前缀红线。
// 网站构建（Astro 内容集合 schema）和这里保持同一套规则。
import { readFileSync, statSync } from 'node:fs';
import { resolve, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './frontmatter.js';

export const SKILL_DIR = resolve(dirnameOf(import.meta.url), '..');

function dirnameOf(u) {
  return fileURLToPath(new URL('.', u)).slice(0, -1);
}

export function loadConfig() {
  // 配置随 skill 目录一起走：按脚本所在目录找，不依赖仓库的本地副本。
  return JSON.parse(readFileSync(resolve(SKILL_DIR, 'config.json'), 'utf8'));
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES = 20;

/**
 * 校验一篇文章。
 * @param {object} input
 * @param {string} input.filePath 本地文章文件路径
 * @param {string} input.text 文件内容
 * @param {string[]} input.topicSlugs 允许的主题 slug 清单（从仓库默认分支读到的）
 * @returns {{ errors: Array<{line?:number,message:string,fix:string}>, data: object|null, images: Array<{local:string, name:string}> }}
 */
// 收集文章里的链接/图片目标：Markdown 的 ](target) 和 HTML 的 href=/src=
export function extractLinkTargets(text) {
  const targets = [];
  for (const m of text.matchAll(/\]\(\s*<?([^)\s<>]+)>?(?:\s+"[^"]*")?\)/g)) targets.push(m[1]);
  for (const m of text.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) targets.push(m[1]);
  return targets;
}

// 红线：拦的只是真正的站内绝对地址——
// (a) 以 {domain}{basePath} 开头的网址；(b) 以 {basePath}/ 开头的根相对地址。
// 只看链接和图片目标。仓库地址（github.com/...）、同域名下的其他项目、
// 正文里顺带出现的文字，都放行：它们不是站内地址，改前缀后也不会跟着变。
export function findSiteAbsoluteRefs(text, cfgIn) {
  const cfg = cfgIn || loadConfig();
  const prefix = cfg.site.basePath.replace(/\/$/, '');
  const siteOrigin = `${cfg.site.domain}${prefix}`; // https://aimerandme.github.io/my-website
  const hits = [];
  for (const target of extractLinkTargets(text)) {
    let bad = false;
    if (/^https?:\/\//i.test(target)) {
      if (target === siteOrigin || target.startsWith(`${siteOrigin}/`)) bad = true;
    } else if (target === prefix || target.startsWith(`${prefix}/`)) {
      bad = true;
    }
    if (bad) hits.push(target);
  }
  return hits;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// YYYY-MM-DD 格式的字符串是不是真实存在的日历日期。是就返回 null，否则返回原因。
// 闰年：能被 4 整除且不能被 100 整除，或者能被 400 整除。
// 站点那边有同一份判断、同样的措辞（src/utils/dates.ts），改一边要改另一边。
export function calendarDateProblem(s) {
  const [y, m, d] = s.split('-').map(Number);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = m === 2 && leap ? 29 : DAYS_IN_MONTH[m - 1];
  if (days === undefined) return `${s} 的月份不在 1 到 12 之间`;
  if (d < 1 || d > days) return `${y} 年 ${m} 月只有 ${days} 天`;
  return null;
}

// date、updated 的规则：YYYY-MM-DD 格式的字符串，是真实存在的日历日期，而且源文件里必须带双引号。
// 解析器已经拦下 YAML 会解析成别的类型的写法（date: 2026-12-10）。这里不看写法长什么样，
// 只看源文件里有没有双引号：解析器的判断哪天和 YAML 对不上了，这一道还在。
// 2026-12-10 的事故就是不带引号的 date 通过了校验，网站构建时被 YAML 当成日期对象，整站构建失败。
// meta 是解析器记录的每个值在源文件里的样子（见 parseFrontmatter）；lineOf 是拿不到 meta 时找行号的办法。
export function dateErrors(data, meta, lineOf = () => null) {
  const errors = [];
  for (const key of ['date', 'updated']) {
    const v = data[key];
    if (v === undefined) continue;
    const src = meta?.[key];
    const line = src?.line ?? lineOf(key);
    if (typeof v !== 'string' || !DATE_RE.test(v)) {
      errors.push({ line, message: `${key} 必须是 YYYY-MM-DD 格式的字符串`, fix: `写成 ${key}: "2026-01-31"（注意加双引号，避免被当成其他类型）。` });
      continue;
    }
    if (!src?.quoted) {
      errors.push({
        line,
        message: `${key} 没有加双引号：网站构建时 YAML 会把 ${v} 当成日期而不是文本，整站构建会失败`,
        fix: `写成 ${key}: "${v}"（date、updated 必须是带双引号的文本）。`,
      });
      continue;
    }
    const problem = calendarDateProblem(v);
    if (problem) {
      errors.push({
        line,
        message: `${key} 必须是真实存在的日期：${problem}`,
        fix: `改成真实存在的日期，写成 ${key}: "YYYY-MM-DD"。`,
      });
    }
  }
  return errors;
}

export function validateArticle({ filePath, text, topicSlugs }) {
  const errors = [];
  const cfg = loadConfig();
  const slug = basename(filePath).replace(/\.[^.]+$/, '');

  // 红线：链接目标里不能出现站内绝对地址（见 findSiteAbsoluteRefs 的说明）
  for (const target of findSiteAbsoluteRefs(text, cfg)) {
    const idx = text.indexOf(target);
    const lineNo = idx === -1 ? null : text.slice(0, idx).split(/\r?\n/).length;
    errors.push({
      line: lineNo,
      message: `链接「${target}」是站内绝对地址（带域名或路径前缀）`,
      fix: '站内地址（包括图片引用）用相对路径或仓库内路径写，最终地址由站点构建时根据配置生成。',
    });
  }

  const { data, errors: fmErrors, meta } = parseFrontmatter(text);
  errors.push(...fmErrors);
  if (!data) return { errors, data: null, images: [] };

  // schema：未知字段
  const allowed = ['title', 'date', 'updated', 'summary', 'topics', 'draft'];
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) {
      errors.push({
        line: null,
        message: `未知字段「${key}」`,
        fix: `frontmatter 只允许这些字段：${allowed.join('、')}。是不是想写别的名字？检查拼写。`,
      });
    }
  }
  const fieldLine = (key) => {
    const idx = text.split(/\r?\n/).findIndex((l) => l.startsWith(key + ':'));
    return idx === -1 ? null : idx + 1;
  };

  // 必填
  for (const key of ['title', 'date', 'summary', 'topics']) {
    if (data[key] === undefined) {
      errors.push({ line: null, message: `缺少必填字段「${key}」`, fix: `在 frontmatter 里加上 ${key}。` });
    }
  }

  if (data.title !== undefined && typeof data.title !== 'string') {
    errors.push({ line: fieldLine('title'), message: 'title 必须是字符串', fix: '写成 title: "标题" 或 title: 标题。' });
  } else if (typeof data.title === 'string') {
    const len = [...data.title].length;
    if (len < 1 || len > 60) {
      errors.push({ line: fieldLine('title'), message: `title 长度是 ${len}，要求 1 到 60 个字符`, fix: '缩短标题。' });
    }
  }

  errors.push(...dateErrors(data, meta, fieldLine));
  // 两个日期都是真实存在的才比先后：不存在的日期上面已经报过，不再多报一条。
  if (typeof data.date === 'string' && typeof data.updated === 'string'
      && DATE_RE.test(data.date) && DATE_RE.test(data.updated)
      && !calendarDateProblem(data.date) && !calendarDateProblem(data.updated)
      && data.updated < data.date) {
    errors.push({ line: fieldLine('updated'), message: `updated（${data.updated}）早于 date（${data.date}）`, fix: 'updated 必须不早于发布日期。' });
  }

  if (data.summary !== undefined && typeof data.summary === 'string') {
    const len = [...data.summary].length;
    if (len < 10 || len > 120) {
      errors.push({ line: fieldLine('summary'), message: `summary 长度是 ${len}，要求 10 到 120 个字符`, fix: '简介用在首页和 meta description，一句话即可。' });
    }
  } else if (data.summary !== undefined) {
    errors.push({ line: fieldLine('summary'), message: 'summary 必须是字符串', fix: '写成 summary: "一句话简介"。' });
  }

  if (data.topics !== undefined) {
    if (!Array.isArray(data.topics) || data.topics.length === 0 || data.topics.some((t) => typeof t !== 'string')) {
      errors.push({ line: fieldLine('topics'), message: 'topics 必须是字符串数组（1 到 3 项）', fix: '写成：\ntopics:\n  - agent' });
    } else {
      if (data.topics.length > 3) {
        errors.push({ line: fieldLine('topics'), message: `topics 有 ${data.topics.length} 项，最多 3 项`, fix: '只保留最相关的 1 到 3 个主题。' });
      }
      if (new Set(data.topics).size !== data.topics.length) {
        errors.push({ line: fieldLine('topics'), message: 'topics 有重复项', fix: '去掉重复的主题。' });
      }
      if (topicSlugs) {
        for (const t of data.topics) {
          if (!topicSlugs.includes(t)) {
            errors.push({
              line: fieldLine('topics'),
              message: `主题「${t}」不在主题清单里`,
              fix: `可用的主题：${topicSlugs.join('、')}。要加新主题，先改仓库里的主题清单文件。`,
            });
          }
        }
      }
    }
  }

  if (data.draft !== undefined && typeof data.draft !== 'boolean') {
    errors.push({ line: fieldLine('draft'), message: 'draft 必须是布尔值', fix: '写成 draft: true 或 draft: false。' });
  }

  // slug
  if (!SLUG_RE.test(slug) || slug.length < 3 || slug.length > 64) {
    errors.push({
      line: null,
      message: `文件名「${basename(filePath)}」的 slug「${slug}」不合法`,
      fix: 'slug 必须是 3 到 64 位的小写字母、数字和中划线，例如 my-first-post。',
    });
  }

  // 正文
  const fmEnd = text.indexOf('\n---', text.indexOf('---') + 3);
  const body = fmEnd === -1 ? '' : text.slice(fmEnd + 4);
  if (body.trim().length === 0) {
    errors.push({ line: null, message: '正文为空', fix: '正文至少要有一段非空内容。' });
  }

  // 图片
  const images = [];
  const imgRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  let count = 0;
  while ((m = imgRe.exec(text))) {
    const ref = m[1];
    if (/^(https?:)?\/\//.test(ref)) continue; // 远程图片原样保留
    count++;
    const lineNo = text.slice(0, m.index).split(/\r?\n/).length;
    const ext = extname(ref).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      errors.push({
        line: lineNo,
        message: `图片「${ref}」的格式不支持`,
        fix: `只支持这些格式：${[...IMAGE_EXTS].join('、')}。`,
      });
      continue;
    }
    const local = resolve(resolve(filePath), '..', ref);
    let st = null;
    try { st = statSync(local); } catch { /* not found */ }
    if (!st || !st.isFile()) {
      errors.push({ line: lineNo, message: `图片文件不存在：${ref}`, fix: `检查路径，它是相对文章文件的：${local}` });
      continue;
    }
    if (st.size > MAX_IMAGE_BYTES) {
      errors.push({ line: lineNo, message: `图片「${ref}」有 ${(st.size / 1024 / 1024).toFixed(1)}MB，超过 5MB 上限`, fix: '压缩或缩小图片后再发布。' });
      continue;
    }
    const name = basename(ref);
    const dup = images.find((x) => x.name === name);
    if (dup) {
      errors.push({
        line: lineNo,
        message: `两张本地图片同名：「${dup.ref}」和「${ref}」都叫 ${name}`,
        fix: `上传后都会进这篇文章自己的图片目录，同名会互相覆盖。把其中一个重命名（文件和引用一起改）。`,
      });
      continue;
    }
    images.push({ local, name, ref });
  }
  if (count > MAX_IMAGES) {
    errors.push({ line: null, message: `文章引用了 ${count} 张本地图片，最多 ${MAX_IMAGES} 张`, fix: '减少图片数量。' });
  }

  return { errors, data, images };
}

// 安全校验：仓库内的提交路径必须在文章目录或图片目录之内
export function assertSafeRepoPath(repoPath, cfg) {
  const p = repoPath.replace(/\\/g, '/');
  const problems = [];
  if (p.includes('..')) problems.push('包含 ..');
  if (p.startsWith('/')) problems.push('是绝对路径');
  if (p.split('/').includes('.github') || p.split('/').includes('.git')) problems.push('进入了 .github 或 .git');
  const postsOk = p.startsWith(cfg.paths.postsDir + '/') && p.endsWith('.md');
  const assetsOk = p.startsWith(cfg.paths.assetsDir + '/');
  if (!postsOk && !assetsOk) problems.push(`不在文章目录（${cfg.paths.postsDir}）或图片目录（${cfg.paths.assetsDir}）之内`);
  if (problems.length) {
    throw new Error(`提交路径不安全：${repoPath}（${problems.join('；')}）`);
  }
}
