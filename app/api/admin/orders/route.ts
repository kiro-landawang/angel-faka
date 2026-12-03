import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isAuthenticated } from "@/lib/auth";
import { purgeExpiredRecords } from "@/lib/retention";
import { logger } from "@/lib/logger";

// 一键清空全部订单：仅允许 ?confirm=ALL 时执行（防误触的直接调用）。
// License.orderId 为可选关系，Prisma 默认 onDelete: SetNull —— 已售卡密保留，
// 只解除与订单的关联；商品 / 用户 / 积分体系均不受影响。
export async function DELETE(req: Request) {
  if (!await isAuthenticated()) return new NextResponse("Unauthorized", { status: 401 });

  const { searchParams } = new URL(req.url);
  if (searchParams.get("confirm") !== "ALL") {
    return NextResponse.json({ error: "缺少确认参数" }, { status: 400 });
  }

  try {
    const deleted = await prisma.$transaction(async (tx) => {
      // 抽奖记录 / 积分流水引用订单号存于 ref 字符串，无外键，无需处理。
      const count = await tx.order.deleteMany({});
      return count.count;
    });
    logger.warn({ deleted, clientIp: req.headers.get("x-forwarded-for") ?? "unknown" }, "Admin wiped ALL orders");
    return NextResponse.json({ success: true, deleted });
  } catch (error) {
    console.error("wipe orders failed:", error);
    return NextResponse.json({ error: "清空订单失败，请重试" }, { status: 500 });
  }
}

// 清理类维护任务节流：此前每次打开订单列表都会执行 retention 全表扫描 + 惰性过期
// 写操作，在 2C2G + SQLite 上拖慢每次翻页/筛选。改为内存时间戳 10 分钟内最多跑一次。
const MAINTENANCE_INTERVAL_MS = 10 * 60 * 1000;
const g = globalThis as any;
g.__ordersMaintenanceAt = g.__ordersMaintenanceAt || 0;

async function runMaintenanceIfDue() {
  const now = Date.now();
  if (now - g.__ordersMaintenanceAt < MAINTENANCE_INTERVAL_MS) return;
  g.__ordersMaintenanceAt = now;
  try {
    // Run retention on admin access as a fallback; production should also use cron.
    await purgeExpiredRecords();

    // Auto-expire old pending orders (Lazy cleanup)
    const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
    await prisma.order.updateMany({
      where: {
        status: "PENDING",
        createdAt: { lt: thirtyMinutesAgo }
      },
      data: { status: "EXPIRED" }
    });
  } catch (error) {
    logger.error({ error }, "orders maintenance failed");
  }
}

export async function GET(req: Request) {
  if (!await isAuthenticated()) return new NextResponse("Unauthorized", { status: 401 });

  const { searchParams } = new URL(req.url);
  const search = searchParams.get("search");
  const status = searchParams.get("status");
  const productId = searchParams.get("productId");

  const page = parseInt(searchParams.get("page") || "1");
  const pageSize = parseInt(searchParams.get("pageSize") || "20");
  const skip = (page - 1) * pageSize;

  const where: any = {};

  if (search) {
    where.OR = [
      { orderNo: { contains: search } },
      { email: { contains: search } }
    ];
  }

  if (status && status !== "ALL") {
    where.status = status;
  }

  if (productId && productId !== "ALL") {
    where.productId = productId;
  }

  await runMaintenanceIfDue();

  const [total, orders] = await prisma.$transaction([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      include: {
        product: true
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: pageSize
    })
  ]);

  return NextResponse.json({
    orders,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize)
  });
}
