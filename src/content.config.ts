import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import topics from './data/topics.json';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const topicSlugs = topics.map((t) => t.slug);

// frontmatter 只允许这些字段：未知字段、缺字段、类型错、主题不在清单里，都会让构建失败。
const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z
    .object({
      title: z.string().min(1, 'title 不能为空').max(60, 'title 最多 60 个字符'),
      date: z.string().regex(dateRe, 'date 必须是 YYYY-MM-DD 格式的字符串（加引号）'),
      updated: z.string().regex(dateRe, 'updated 必须是 YYYY-MM-DD 格式的字符串（加引号）').optional(),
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
