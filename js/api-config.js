/**
 * 方案 A：Cloudflare Workers + D1 自定义域名后端配置（推荐 · 永不休眠 · 国内微信秒开）
 *
 * 买完域名并在 Cloudflare 部署完 Worker 后，把你的 API 域名填到下面这一行即可：
 *   例如：'https://api.remrc.top'
 *
 * 留空时：若配置了 js/supabase-config.js 则走 Supabase；都留空则以本地独立模式运行。
 */
export const CLOUDFLARE_CONFIG = {
  apiUrl: '' // 例如: 'https://api.remrc.top'
};
