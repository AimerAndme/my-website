import { getCollection, type CollectionEntry } from 'astro:content';
import topicsData from '../data/topics.json';

export type Post = CollectionEntry<'posts'>;

export interface Topic {
  slug: string;
  name: string;
  description: string;
}

export const allTopics: Topic[] = topicsData;

export function topicOf(slug: string): Topic | undefined {
  return allTopics.find((t) => t.slug === slug);
}

export function topicName(slug: string): string {
  return topicOf(slug)?.name ?? slug;
}

// SHOW_DRAFTS=true 或 astro dev 时输出草稿，供本地预览和截图。
export const showDrafts =
  process.env.SHOW_DRAFTS === 'true' || import.meta.env.DEV === true;

const slugRe = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function validateEntries(posts: Post[]): void {
  const problems: string[] = [];
  for (const post of posts) {
    if (!slugRe.test(post.id) || post.id.length < 3 || post.id.length > 64) {
      problems.push(`${post.id}: 文件名（slug）必须是 3 到 64 位的小写字母、数字和中划线组合`);
    }
    if (!post.body || post.body.trim().length === 0) {
      problems.push(`${post.id}: 正文至少要有一段非空内容`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`内容校验失败：\n${problems.join('\n')}`);
  }
}

export async function getPosts(): Promise<Post[]> {
  const all = await getCollection('posts');
  validateEntries(all);
  return all
    .filter((p) => showDrafts || p.data.draft !== true)
    .sort((a, b) => {
      if (a.data.date !== b.data.date) return a.data.date < b.data.date ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
}

// 阅读时长：按汉字数除以每分钟 400 字估算，最少 1 分钟。
export function readingMinutes(post: Post): number {
  const han = (post.body || '').match(/[一-鿿]/g)?.length ?? 0;
  return Math.max(1, Math.ceil(han / 400));
}

export function groupByYear(posts: Post[]): Array<[string, Post[]]> {
  const map = new Map<string, Post[]>();
  for (const post of posts) {
    const year = post.data.date.slice(0, 4);
    if (!map.has(year)) map.set(year, []);
    map.get(year)!.push(post);
  }
  return [...map.entries()];
}

// 列表里日期显示为 月-日
export function monthDay(date: string): string {
  return date.slice(5);
}

// 上一篇（更旧）/下一篇（更新），按日期相邻
export function neighbors(posts: Post[], id: string): { prev?: Post; next?: Post } {
  const i = posts.findIndex((p) => p.id === id);
  if (i === -1) return {};
  return { prev: posts[i + 1], next: posts[i - 1] };
}

export function postsOfTopic(posts: Post[], slug: string): Post[] {
  return posts.filter((p) => p.data.topics.includes(slug));
}

export function topicsWithPosts(posts: Post[]): Array<Topic & { count: number }> {
  return allTopics
    .map((t) => ({ ...t, count: postsOfTopic(posts, t.slug).length }))
    .filter((t) => t.count > 0);
}
