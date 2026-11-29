import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { sendOrderEmail } from "@/lib/mail";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * 赞赏码到账自动确认接口（配合手机端 MacroDroid 监听微信赞赏通知调用）
 *
 * 精确对账机制：下单时赞赏订单金额已加随机尾数（0.01~0.99）并保证与待付订单唯一，
 * 通知金额可一比一精确匹配，正常情况下不存在歧义。
 *
 * 安全设计：
 * 1. 令牌校验：SystemSetting `appreciation_notify_token`，timingSafeEqual 防时序攻击；
 *    未配置令牌时接口整体禁用（不暴露存在性）。
 * 2. 金额精确匹配：统一换算为「分」做整数比较，杜绝浮点误差。
 * 3. 兜底串单保护：万一出现同金额多笔待付订单（如指纹兜底路径），拒绝自动确认转人工。
 * 4. 原子确认：事务内 updateMany 限定 status=PENDING 才允许置为 PAID，
 *    并发/重放通知不可能重复发货。
 * 5. 时间窗口：只匹配最近 24 小时内创建的订单（金额唯一后窗口可放宽）。
 * 6. 库存不足：事务回滚，订单保持 PENDING，返回明确错误。
 */

const MATCH_WINDOW_MINUTES = 24 * 60;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function toCents(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100000) return null;
  const cents = Math.round(n * 100);
  // 拒绝超过两位小数的金额（赞赏通知金额不可能出现）
  if (Math.abs(n * 100 - cents) > 1e-6) return null;
  return cents;
}

export async function POST(req: Request) {
  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";

  if (!(await checkRateLimit("appreciation_notify:ip:" + clientIp, 30, 10 * 60)).allowed) {
    console.warn(`[AUDIT] appreciation notify rate-limited from IP ${clientIp}`);
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  let body: { token?: unknown; amount?: unknown; note?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  // ── 1. 令牌校验 ──────────────────────────────────────────────
  const tokenSetting = await prisma.systemSetting.findUnique({
    where: { key: "appreciation_notify_token" },
  });
  const expected = tokenSetting?.value?.trim();
  const provided = typeof body.token === "string" ? body.token : "";
  if (!expected || !provided || !safeEqual(provided, expected)) {
    console.warn(`[AUDIT] appreciation notify auth failed from IP ${clientIp}`);
    return NextResponse.json({ error: "unauthorized" }, { status: 403 });
  }

  // ── 2. 金额解析（分为单位，整数比较）────────────────────────
  const cents = toCents(body.amount);
  if (cents === null) {
    return NextResponse.json({ error: "invalid_amount" }, { status: 400 });
  }
  const note =
    typeof body.note === "string" && body.note.trim().length > 0
      ? body.note.trim().slice(0, 200)
      : "";

  // ── 3. 候选订单：PENDING + 赞赏通道 + 时间窗口内 ─────────────
  const windowStart = new Date(Date.now() - MATCH_WINDOW_MINUTES * 60 * 1000);
  const candidates = await prisma.order.findMany({
    where: {
      status: "PENDING",
      paymentMethod: "appreciation",
      createdAt: { gte: windowStart },
      totalAmount: { gte: cents / 100 - 0.01, lte: cents / 100 + 0.01 },
    },
    orderBy: { createdAt: "asc" },
    take: 10,
  });

  // 分单位精确过滤（排除 ±0.01 区间内相邻金额的误匹配）
  const exact = candidates.filter((o) => Math.round(Number(o.totalAmount) * 100) === cents);

  if (exact.length === 0) {
    return NextResponse.json(
      { matched: false, reason: "no_pending_order", amount: cents / 100 },
      { status: 200 }
    );
  }

  if (exact.length > 1) {
    // 串单保护：同金额多笔待付订单，宁可交给人工
    console.warn(
      `[AUDIT] appreciation notify ambiguous: ${exact.length} orders share amount ${cents / 100}; skipping auto-confirm`
    );
    return NextResponse.json(
      { matched: false, reason: "ambiguous", count: exact.length, amount: cents / 100 },
      { status: 200 }
    );
  }

  const order = exact[0];

  // ── 4. 原子确认 + 发卡（与后台手动补单同一套事务逻辑）────────
  try {
    let fulfilled = false;
    await prisma.$transaction(async (tx) => {
      // 原子抢占：只有仍处于 PENDING 的订单才能被本次确认（防并发/重放）
      const claim = await tx.order.updateMany({
        where: { id: order.id, status: "PENDING" },
        data: { status: "PAID", paidAt: new Date() },
      });
      if (claim.count !== 1) return; // 已被并发请求确认，直接跳过

      const sourceProductId = order.sourceProductId || order.productId;
      const sourceMerchantId = order.sourceMerchantId || order.merchantId;
      const licenses = await tx.license.findMany({
        where: { productId: sourceProductId, merchantId: sourceMerchantId, status: "AVAILABLE" },
        orderBy: { createdAt: "asc" },
        take: order.quantity,
      });
      if (licenses.length < order.quantity) {
        // 抛错回滚整个事务，订单回到 PENDING，等待人工处理
        throw new Error("INSUFFICIENT_STOCK");
      }

      await tx.license.updateMany({
        where: { id: { in: licenses.map((l) => l.id) } },
        data: { status: "SOLD", orderId: order.id },
      });

      fulfilled = true;
    });

    if (!fulfilled) {
      // 并发场景：别的请求已经确认过了
      return NextResponse.json(
        { matched: true, orderNo: order.orderNo, alreadyConfirmed: true },
        { status: 200 }
      );
    }

    // 附带凭证备注（自动确认来源），便于事后审计
    if (note) {
      await prisma.systemSetting.upsert({
        where: { key: `payment_proof:${order.orderNo}` },
        update: { value: `[自动确认] ${note}` },
        create: { key: `payment_proof:${order.orderNo}`, value: `[自动确认] ${note}`, description: "支付凭证" },
      });
    }

    console.warn(
      `[AUDIT] appreciation auto-confirm: order ${order.orderNo} (id=${order.id}) amount=${cents / 100} from IP ${clientIp}`
    );
    sendOrderEmail(order.orderNo).catch(console.error);

    return NextResponse.json({ matched: true, orderNo: order.orderNo, amount: cents / 100 });
  } catch (err: any) {
    if (err?.message === "INSUFFICIENT_STOCK") {
      console.warn(`[AUDIT] appreciation auto-confirm stock insufficient for ${order.orderNo}`);
      return NextResponse.json(
        { matched: true, orderNo: order.orderNo, fulfilled: false, reason: "insufficient_stock" },
        { status: 200 }
      );
    }
    console.error("appreciation notify error:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
