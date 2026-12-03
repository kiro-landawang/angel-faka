/** @type {import('next').NextConfig} */
const nextConfig = {
  // 不使用 standalone 输出：Vercel/Netlify 各自的 Next.js Runtime 会自行处理动态路由。
  // standalone 仅在自托管 Docker 时需要，启用它会导致 Vercel 上的客户端动态页面（如 /orders/[orderNo]）返回 404。
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // HSTS: 浏览器记住该域名 1 年内强制 https，http 输入由浏览器本地 307 兜转，
          // 省 http→https 的一次网络往返（对冷启动延迟有感）。不含 includeSubDomains，不影响 pdan.top 其它子域。
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
          { key: "Content-Security-Policy", value: "default-src 'self'; img-src 'self' data: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://client.crisp.chat; style-src 'self' 'unsafe-inline'; connect-src 'self' https://client.crisp.chat; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;