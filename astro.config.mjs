// 站点域名与路径前缀只在 skills/publish-post/config.json 里定义一次，
// 这里（和 robots.txt、文章页的 GitHub 链接）都读它，不要另抄一份。
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const skillConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL('./skills/publish-post/config.json', import.meta.url)), 'utf8'),
);

export default defineConfig({
  site: skillConfig.site.domain,
  base: skillConfig.site.basePath,
  trailingSlash: 'always',
  integrations: [sitemap()],
  build: {
    format: 'directory',
    // 首页样式很小，直接内联，省一个请求，也不引站外资源。
    inlineStylesheets: 'always',
  },
  markdown: {
    // 代码块不做语法高亮：着色会往产物里写行内色值，违背"颜色只在 tokens.css 定义一次"，
    // 而且这个极简系统里代码块本来就是纸色底上的同色文字。
    syntaxHighlight: false,
  },
  vite: {
    build: {
      // 关闭 CSS 压缩，保留 tokens.css 顶部的 Hallmark 注释（sloplint 依赖它）。
      cssMinify: false,
    },
  },
});
