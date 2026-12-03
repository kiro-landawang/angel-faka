// Cloudflare 缓存清理：后台改动后让边缘缓存立即失效。
// CF_PURGE_TOKEN / CF_ZONE_ID 未配置时静默跳过（本地开发/未部署时安全）。
const CF_API = "https://api.cloudflare.com/client/v4";

export async function purgeCfCache(files?: string[]): Promise<void> {
  const token = process.env.CF_PURGE_TOKEN;
  const zoneId = process.env.CF_ZONE_ID;
  if (!token || !zoneId) return;
  try {
    await fetch(`${CF_API}/zones/${zoneId}/purge_cache`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(files && files.length > 0 ? { files } : { purge_everything: true }),
      signal: AbortSignal.timeout(6000),
    });
  } catch (e) {
    console.warn("[cf-purge] purge failed:", e instanceof Error ? e.message : e);
  }
}

// 商品/价格/上下架变更 → 清整站 HTML 缓存（页面 10 分钟缓存，重建成本低，全清最可靠）
export function purgeSiteCache(): Promise<void> {
  return purgeCfCache();
}

const SITE_ORIGIN = process.env.NEXT_PUBLIC_SITE_URL || "https://kiro.pdan.top";

// 单张商品图变更 → 只清该图 URL + 首页
export function purgeProductImage(productId: string): Promise<void> {
  return purgeCfCache([`${SITE_ORIGIN}/api/products/${productId}/image`, `${SITE_ORIGIN}/`]);
}
