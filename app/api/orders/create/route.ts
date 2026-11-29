import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { getPaymentAdapter } from "@/lib/payments/registry";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rate-limit";
import { getCustomerId } from "@/lib/customer-auth";
import { ensureLotterySchema } from "@/lib/db-migrate";

const log = logger.child({ module: 'OrderCreate' });

// 全局(数据库级)限流：每个 IP 5 分钟内最多 10 次下单

function getClientIP(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  if (xf) return xf.split(",")[0].trim();
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  return "unknown";
}

const SUSPICIOUS_DOMAINS = new Set(["example.com", "test.com"]);

export async function POST(req: Request) {
  try {
    const clientIp = getClientIP(req);
    const body = await req.json();
    const { productId, quantity = 1, paymentMethod = "epay", couponCode, options } = body;

    // 从请求头推导当前站点真实域名，注入给支付适配器用于拼接回跳地址（payUrl）。
    // 这样在 Vercel / Netlify 等多部署环境下，payUrl 永远指向真正处理该请求的站点。
    const proto = req.headers.get("x-forwarded-proto") || "https";
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
    const baseUrl = host ? `${proto}://${host}` : "";

    log.info({ clientIp, productId, quantity, paymentMethod: paymentMethod || "none" }, "Order creation attempt");

    if (!(await checkRateLimit("order_create:ip:" + clientIp, 10, 5 * 60)).allowed) {
      log.warn({ clientIp }, "Order creation rate limit exceeded");
      return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
    }

    // 下单不强制登录：未登录按「游客」下单（customerId = null），只需提供收货邮箱；
    // 登录用户仍强制使用账户邮箱（防止绕过账户体系）。
    await ensureLotterySchema();
    const customerId = await getCustomerId();
    let resolvedCustomerId: string | null = null;
    let orderEmail = "";

    if (customerId) {
      const customer = await prisma.customer.findUnique({ where: { id: customerId } });
      if (!customer) {
        return NextResponse.json({ error: "账户不存在，请重新登录" }, { status: 401 });
      }
      resolvedCustomerId = customer.id;
      orderEmail = customer.email;
    } else {
      const guestEmail = typeof body.email === "string" ? body.email.trim() : "";
      if (!guestEmail || !guestEmail.includes("@") || guestEmail.length > 200) {
        return NextResponse.json({ error: "请填写正确的收货邮箱" }, { status: 400 });
      }
      orderEmail = guestEmail;
    }

    if (!productId) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    if (typeof orderEmail !== "string" || !orderEmail.includes("@")) {
      return NextResponse.json({ error: "邮箱格式不正确" }, { status: 400 });
    }

    const emailDomain = orderEmail.split("@")[1].toLowerCase();
    if (SUSPICIOUS_DOMAINS.has(emailDomain)) {
      log.warn({ clientIp, email: orderEmail }, "Blocked suspicious email domain");
      return NextResponse.json({ error: "该邮箱域名无法使用" }, { status: 400 });
    }

    // 1. Check Product & Stock
    const product = await prisma.product.findUnique({
      where: { id: productId },
      include: {
        merchant: { select: { id: true, status: true } },
        sourceProduct: {
          include: {
            merchant: { select: { id: true, status: true } },
            _count: { select: { licenses: { where: { status: "AVAILABLE" } } } }
          }
        },
        _count: {
          select: { licenses: { where: { status: "AVAILABLE" } } }
        }
      }
    });

    if (!product || product.merchant?.status !== "APPROVED") {
      log.warn({ productId }, "Product not found");
      return NextResponse.json({ error: "Product not found" }, { status: 404 });
    }

    const sourceProduct = product.sourceProduct;
    const sourceMerchantId = sourceProduct?.merchant?.id || product.merchant?.id || null;
    const availableStock = sourceProduct?._count.licenses ?? product._count.licenses;

    if (sourceProduct?.merchant?.status !== undefined && sourceProduct.merchant.status !== "APPROVED") {
      return NextResponse.json({ error: "货源商户已暂停经营" }, { status: 404 });
    }

    if (availableStock < quantity) {
      log.warn({ productId, requested: quantity, available: availableStock }, "Insufficient stock");
      return NextResponse.json({ error: "Insufficient stock" }, { status: 400 });
    }

    // 2. Handle Coupon
    let discountAmount = 0;
    let validCouponId = undefined;
    let coupon: any = null;

    if (couponCode) {
      coupon = await prisma.coupon.findUnique({
        where: { code: couponCode.trim().toUpperCase() }
      });

      if (!coupon) {
        return NextResponse.json({ error: "优惠码不存在" }, { status: 400 });
      }
      // usageLimit === 0 表示「无限使用」，这类券永不应被 isUsed 标记拦下（历史脏数据也一并忽略）
      if (coupon.isUsed && coupon.usageLimit !== 0) {
        return NextResponse.json({ error: "该优惠码已被使用" }, { status: 400 });
      }
      if (coupon.merchantId !== product.merchantId) {
        return NextResponse.json({ error: "该优惠码不适用于此商户的商品" }, { status: 400 });
      }

      // 使用次数上限检查：0 = 无限使用；已达上限则拒绝
      if (coupon.usageLimit !== 0 && (coupon.usedCount || 0) >= coupon.usageLimit) {
        return NextResponse.json({ error: "该优惠码已达到使用上限" }, { status: 400 });
      }

      // Check product binding
      if (coupon.productId && coupon.productId !== productId) {
        return NextResponse.json({ error: "该优惠码不适用于此商品" }, { status: 400 });
      }
      
      const subtotal = Number(product.price) * quantity;
      if (coupon.discountType === "PERCENTAGE") {
        discountAmount = subtotal * (Number(coupon.discountValue) / 100);
      } else {
        discountAmount = Number(coupon.discountValue);
      }
      
      validCouponId = coupon.id;

      // Order.couponId 带唯一约束（数据库层面一张券只能挂在一个订单上），
      // 但业务上「无限使用 / 多次使用」的券必须能被多个订单使用。
      // 因此每次新下单前，先把此前占用该券的订单解绑，再把券挂到本次订单上；
      // 只有占用方仍是「未支付(PENDING)」时，才回退使用计数（未支付不算真正核销）。
      const holderOrder = await prisma.order.findFirst({
        where: { couponId: validCouponId },
        select: { id: true, status: true },
      });

      if (holderOrder) {
        const holderUnpaid = holderOrder.status === "PENDING";
        const ops: any[] = [
          prisma.order.update({ where: { id: holderOrder.id }, data: { couponId: null } }),
        ];
        if (holderUnpaid) {
          const rolledBack = Math.max(0, (coupon.usedCount || 0) - 1);
          coupon.usedCount = rolledBack;
          ops.push(
            prisma.coupon.update({
              where: { id: validCouponId },
              data: {
                usedCount: rolledBack,
                isUsed: false,
                usedAt: null,
              },
            })
          );
        }
        await prisma.$transaction(ops);
        log.info(
          { couponId: validCouponId, releasedOrderId: holderOrder.id, holderUnpaid },
          "Released coupon held by previous order"
        );
      }
    }

    // 3. Calculate Amount
    const price = Number(product.price);
    const totalAmount = Math.max(0, (price * quantity) - discountAmount);

    // 赞赏码通道「金额指纹」：给总价加 0.01~0.99 的随机尾数，并保证与当前所有待付赞赏订单
    // 金额不重复 —— 到账通知里的金额即可与订单一比一精确对账（买家按收银台显示金额支付）。
    async function pickUniqueAppreciationCents(baseCents: number): Promise<number> {
      for (let i = 0; i < 60; i++) {
        const candidate = baseCents + 1 + Math.floor(Math.random() * 99); // +0.01 ~ +0.99
        const clash = await prisma.order.findFirst({
          where: {
            status: "PENDING",
            paymentMethod: "appreciation",
            totalAmount: { gte: candidate / 100 - 0.005, lte: candidate / 100 + 0.005 },
          },
          select: { id: true },
        });
        if (!clash) return candidate;
      }
      // 极小概率兜底：60 次都撞（待付同价订单挤满尾数空间）就放弃指纹，
      // 通知端有「同金额多笔拒绝自动确认」的兜底保护，转人工补单。
      return baseCents;
    }

    let finalAmount = totalAmount;
    if (paymentMethod === "appreciation" && totalAmount > 0) {
      const cents = await pickUniqueAppreciationCents(Math.round(totalAmount * 100));
      finalAmount = cents / 100;
    }

    // 4. Create Order
    // Generate a simple order number
    const orderNo = "HT-" + randomBytes(12).toString("hex");

    const order = await prisma.$transaction(async (tx) => {
      if (validCouponId) {
        const newUsedCount = (coupon.usedCount || 0) + 1;
        // usageLimit 为 0 表示无限使用，永不标记用完；否则达到上限时置为已使用
        const reachedLimit = coupon.usageLimit !== 0 && newUsedCount >= coupon.usageLimit;
        await tx.coupon.update({
          where: { id: validCouponId },
          data: {
            usedCount: newUsedCount,
            isUsed: reachedLimit,
            usedAt: reachedLimit ? new Date() : undefined
          }
        });
      }

      return await tx.order.create({
        data: {
          orderNo,
          email: orderEmail,
          customerId: resolvedCustomerId,
          productId,
          merchantId: product.merchantId,
          sourceMerchantId,
          resellerMerchantId: sourceProduct ? product.merchantId : null,
          sourceProductId: sourceProduct?.id || product.id,
          resellerProfit: sourceProduct
            ? Math.max(0, Number(product.price) - Number(sourceProduct.resalePrice ?? sourceProduct.price)) * quantity
            : 0,
          quantity,
          totalAmount: finalAmount,
          paymentMethod,
          status: "PENDING",
          couponId: validCouponId
        }
      });
    });
    
    log.info({ orderNo, totalAmount: finalAmount, fingerprinted: finalAmount !== totalAmount }, "Order created in DB");

    // 5. Initiate Payment
    try {
      const adapter = getPaymentAdapter(paymentMethod);
      const paymentIntent = await adapter.createPayment(
        orderNo,
        finalAmount,
        `${product.name} x${quantity}`,
        { ...(options || {}), baseUrl }
      );
      
      log.info({ orderNo }, "Payment initiated");

      return NextResponse.json({ 
        success: true, 
        orderNo, 
        payUrl: paymentIntent.payUrl,
        qrCode: paymentIntent.qrCode 
      });

    } catch (payError: any) {
      log.error({ err: payError instanceof Error ? payError.message : "unknown", orderNo }, "Payment initiation failed");
      return NextResponse.json({ error: "支付初始化失败，请稍后重试或联系客服" }, { status: 500 });
    }

  } catch (error: any) {
    log.error({ err: error instanceof Error ? error.message : "unknown", code: error?.code }, "Order create error");
    let message = "Internal Server Error";
    if (error?.code === "P2002") message = "该优惠券已被其他订单占用，请稍后重试或联系客服";
    else if (error?.code === "P2025") message = "相关数据不存在，请刷新页面后重试";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
