// 文章的 date、updated 字段在站点这一侧的规则。和发布 skill 的校验是同一套规则、同样的措辞
// （skills/publish-post/lib/validate.js 里的 dateErrors、calendarDateProblem），改一边要改另一边。
// 这里只依赖 astro/zod，不依赖 astro:content，tests/site-dates.test.js 可以直接导入来测。
import { z } from 'astro/zod';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// YYYY-MM-DD 格式的字符串是不是真实存在的日历日期。是就返回 null，否则返回原因。
// 闰年：能被 4 整除且不能被 100 整除，或者能被 400 整除。
export function calendarDateProblem(s: string): string | null {
  const [y, m, d] = s.split('-').map(Number);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = m === 2 && leap ? 29 : DAYS_IN_MONTH[m - 1];
  if (days === undefined) return `${s} 的月份不在 1 到 12 之间`;
  if (d < 1 || d > days) return `${y} 年 ${m} 月只有 ${days} 天`;
  return null;
}

// 源文件里的值到了这里只剩两种类型：
//   - 带引号的字符串（规范写法），按 YYYY-MM-DD 校验；
//   - 不带引号，被 YAML 解析成 Date 对象。
//     纯日期（date: 2026-12-10）解析出来正好是 UTC 零点，转回 "YYYY-MM-DD" 再校验：手写时漏了引号，也不会让整站构建失败。
//     带了时刻（date: 2026-12-10T00:30:00+08:00、date: 2026-12-10 23:30:00）就不是 UTC 零点，直接拒绝：
//     它换算成 UTC 可能是另一天，替作者取 UTC 那一天，页面上的日期会和写的不一样。
export function dateField(name: string) {
  return z.unknown().transform((value, ctx): string => {
    let text: unknown = value;
    if (value instanceof Date) {
      if (value.getTime() % MS_PER_DAY !== 0) {
        ctx.addIssue({ code: 'custom', message: `${name} 只能写 YYYY-MM-DD，不要带时刻` });
        return z.NEVER;
      }
      text = value.toISOString().slice(0, 10);
    }
    if (typeof text !== 'string' || !dateRe.test(text)) {
      ctx.addIssue({ code: 'custom', message: `${name} 必须是 YYYY-MM-DD 格式的字符串（加引号）` });
      return z.NEVER;
    }
    const problem = calendarDateProblem(text);
    if (problem) {
      ctx.addIssue({ code: 'custom', message: `${name} 必须是真实存在的日期：${problem}` });
      return z.NEVER;
    }
    return text;
  });
}
