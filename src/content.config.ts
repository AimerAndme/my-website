import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import topics from './data/topics.json';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const topicSlugs = topics.map((t) => t.slug);

// 不带引号的日期（date: 2026-12-10）会被 YAML 解析成 Date 对象，而不是字符串。
// 这里按 UTC 取日历日期，转回 "YYYY-MM-DD" 再走下面的校验：手写时漏了引号，也不会让整站构建失败。
// 日期写法解析出来是 UTC 零点，所以取到的一天就是写的那一天，和构建机器的时区无关；
// 带了时刻和时区的写法取的是 UTC 那一天，可能和写的那一天不是同一天（发布 skill 不允许这种写法）。
// 规范写法仍然是带引号的字符串，发布 skill 的 validate 会拦下不带引号的日期。
function yamlDateToString(value: unknown): unknown {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return value;
  return value.toISOString().slice(0, 10);
}

const dateField = (name: string) =>
  z.preprocess(yamlDateToString, z.string().regex(dateRe, `${name} 必须是 YYYY-MM-DD 格式的字符串（加引号）`));

// frontmatter 只允许这些字段：未知字段、缺字段、类型错、主题不在清单里，都会让构建失败。
const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z
    .object({
      title: z.string().min(1, 'title 不能为空').max(60, 'title 最多 60 个字符'),
      date: dateField('date'),
      updated: dateField('updated').optional(),
      summary: z.string().min(10, 'summary 至少 10 个字符').max(120, 'summary 最多 120 个字符'),
      topics: z
        .array(z.string())
        .min(1, 'topics 至少 1 项')
        .max(3, 'topics 最多 3 项')
        .refine((arr) => new Set(arr).size === arr.length, { message: 'topics 不能重复' })
        .refine((arr) => arr.every((s) => topicSlugs.includes(s)), {
          message: `topics 里的每一项都必须是主题清单里的 slug：${topicSlugs.join('、')}`,
        }),
      draft: z.boolean().optional(),
    })
    .strict()
    .superRefine((val, ctx) => {
      if (val.updated && val.updated < val.date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'updated 必须不早于 date', path: ['updated'] });
      }
    }),
});

export const collections = { posts };
