import type { APIRoute } from 'astro';
import skillConfig from '../../skills/publish-post/config.json';

export const GET: APIRoute = () => {
  const { domain, basePath } = skillConfig.site;
  const body = `User-agent: *\nAllow: /\nSitemap: ${domain}${basePath}/sitemap-index.xml\n`;
  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
