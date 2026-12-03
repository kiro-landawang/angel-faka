import type { Metadata } from "next";
import { Rajdhani } from "next/font/google";
import "./globals.css";
import { prisma } from "@/lib/prisma";
import { CustomerService } from "@/components/customer-service";
import { BgmPlayer } from "@/components/bgm-player";

/**
 * 站内默认背景音乐池：每次进站随机抽一首。
 * 后台「背景音乐 → 音乐地址」可覆盖（支持多行，同样随机抽），清空则关闭。
 *
 * 注意：随机发生在客户端（components/bgm-player.tsx），这里只负责把候选池传下去。
 * 原因是首页 HTML 会被 Vercel CDN 缓存，服务端 Math.random() 的结果会被缓存固化，
 * 实测缓存有效期内所有访客听到的都是同一首。
 */
const DEFAULT_BGM_LIST = ["/music/bgm.mp3", "/music/bgm2.mp3"];

// 方舟风几何字体（Bender 平替）：仅用于价格/编号等展示元素，构建时自托管
const arkFont = Rajdhani({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-ark",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ANGEL旗舰 - 自动发货平台",
  description: "ANGEL旗舰数字商品自动发货平台",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  let crispId = undefined;
  let bgmSrcs: string[] = [];
  let bgmVolume = 20;

  try {
    const settings = await prisma.systemSetting.findMany({
      where: { key: { in: ["crisp_id", "bgm_url", "bgm_volume"] } },
    });
    const map = Object.fromEntries(settings.map((s) => [s.key, s.value]));
    crispId = map["crisp_id"];

    // 语义：后台没配过 bgm_url → 用站内默认音乐池；配了空值 → 明确关闭；
    // 配了值 → 用配置值（多行/逗号分隔视为候选池，客户端随机抽一首）
    // 注意：不能用 existsSync 检测 public/ 下的文件 —— Vercel 的 Serverless 函数里
    // 没有 public 目录（静态资源由 CDN 直出），检测会永远为 false，导致音乐不生效。
    const hasKey = Object.prototype.hasOwnProperty.call(map, "bgm_url");
    bgmSrcs = hasKey
      ? String(map["bgm_url"] ?? "")
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : DEFAULT_BGM_LIST;

    const vol = Number(map["bgm_volume"]);
    if (map["bgm_volume"] !== undefined && Number.isFinite(vol) && vol >= 0 && vol <= 100) {
      bgmVolume = vol;
    }
  } catch (error) {
    console.warn("Failed to fetch site settings (likely during build):", error);
    bgmSrcs = DEFAULT_BGM_LIST;
  }

  return (
    <html lang="zh-CN" className={arkFont.variable}>
      <body className="bg-background text-foreground" style={{ fontFamily: 'Inter, system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif' }}>
        {/*
          水合前交互兜底：手机首开时 JS 下载+解析需要 1~3s，这期间 React 还没接管，
          点「立即购买」等交互按钮会毫无反应。这段原生脚本在 HTML 解析时就生效：
          水合完成前（window.__HYDRATED 仍为 false）点击标记了 data-prehydrated 的按钮，
          立即弹出原生 toast 提示；React 水合完成后自动放行。
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){var w=window;w.__HYDRATED=false;var t=null;function toast(m){var old=document.getElementById('pre-hydration-toast');if(old)old.remove();var d=document.createElement('div');d.id='pre-hydration-toast';d.style.cssText='position:fixed;left:50%;bottom:15%;transform:translateX(-50%);z-index:99999;background:rgba(15,23,42,.92);color:#fff;padding:10px 18px;border-radius:10px;font-size:14px;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.25);pointer-events:none;max-width:80vw;text-align:center;';d.textContent=m;document.body.appendChild(d);setTimeout(function(){d.remove()},1800)}document.addEventListener('click',function(e){if(w.__HYDRATED)return;var el=e.target&&e.target.closest?e.target.closest('[data-prehydrated]'):null;if(!el)return;e.preventDefault();e.stopPropagation();toast('页面功能加载中，请稍候 1~2 秒再试')},true)})();`,
          }}
        />
        {children}
        <CustomerService crispId={crispId} />
        <BgmPlayer srcs={bgmSrcs} volume={bgmVolume} />
      </body>
    </html>
  );
}
