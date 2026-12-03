import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isAuthenticated } from "@/lib/auth";
import { sendOrderEmail } from "@/lib/mail";
import { checkRateLimit } from "@/lib/rate-limit";

// 单条订单删除：解绑已售卡密（License.orderId 置空，SOLD 状态保留）后删除订单流水。
// 与「一键清空」语义一致：只抹掉订单记录，不影响商品 / 卡密 / 用户 / 积分。
export async function DELETE(
  req: Request,
  { params }: { params: { id: string } }
) {
  if (!await isAuthenticated()) {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
    console.warn(`[AUDIT] Unauthenticated DELETE on admin order ${params.id} from IP ${ip}`);
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (!(await checkRateLimit("admin_delorder:ip:" + clientIp, 30, 15 * 60)).allowed) {
    return new NextResponse("Too many requests", { status: 429 });
  }

  try {
    const { id } = params;
    const order = await prisma.order.findUnique({
      where: { id },
      select: { id: true, orderNo: true, status: true },
    });
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    const detached = await prisma.$transaction(async (tx) => {
      // 已售卡密保留，仅解除与订单的关联（与一键清空行为一致）
      const licenses = await tx.license.findMany({
        where: { orderId: order.id, status: "SOLD" },
        select: { id: true },
      });
      await tx.license.updateMany({
        where: { id: { in: licenses.map((license) => license.id) } },
        data: { orderId: null },
      });
      await tx.order.delete({ where: { id: order.id } });
      return licenses.length;
    });

    console.warn(`[AUDIT] Admin DELETE order ${order.orderNo} (id=${id}, status=${order.status}, detachedLicenses=${detached}) from IP ${clientIp}`);
    return NextResponse.json({ success: true, orderNo: order.orderNo, detached });
  } catch (error: any) {
    console.error("admin delete order failed:", error?.message || error);
    return NextResponse.json({ error: "删除失败，请重试" }, { status: 500 });
  }
}

// Manual Actions (e.g., Mark as Paid)
export async function PATCH(
  req: Request,
  { params }: { params: { id: string } }
) {
  if (!await isAuthenticated()) {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
    console.warn(`[AUDIT] Unauthenticated PATCH on admin order ${params.id} from IP ${ip}`);
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (!(await checkRateLimit("admin_markpaid:ip:" + clientIp, 30, 15 * 60)).allowed) {
    console.warn(`[AUDIT] MARK_PAID rate-limited for IP ${clientIp}`);
    return new NextResponse("Too many requests", { status: 429 });
  }

  try {
    const { action } = await req.json(); // "MARK_PAID"
    const { id } = params;

    const order = await prisma.order.findUnique({ 
      where: { id },
      include: { product: true, sourceProduct: true }
    });
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    if (action === "MARK_PAID") {
       if (order.status === "PAID") return NextResponse.json({ error: "Already paid" }, { status: 400 });

       // 审计日志：谁、从哪个 IP、哪个订单被手动标记为已支付
       console.warn(`[AUDIT] Manual MARK_PAID by admin from IP ${clientIp} for order ${order.orderNo} (id=${id})`);

       // Transactional manual fulfillment
       await prisma.$transaction(async (tx) => {
         
         // Use the source product for reseller orders; keep legacy orders compatible.
         const sourceProductId = order.sourceProductId || order.productId;
         const sourceMerchantId = order.sourceMerchantId || order.merchantId;
         const licenses = await tx.license.findMany({
           where: { productId: sourceProductId, merchantId: sourceMerchantId, status: "AVAILABLE" },
           orderBy: { createdAt: 'asc' }, // FIFO: Use oldest licenses first
           take: order.quantity
         });

         if (licenses.length < order.quantity) {
           throw new Error("Insufficient stock to fulfill manually");
         }

         const licenseIds = licenses.map(l => l.id);
         await tx.license.updateMany({
           where: { id: { in: licenseIds } },
           data: { status: "SOLD", orderId: order.id }
         });

         // Update Order
         await tx.order.update({
           where: { id },
           data: { 
             status: "PAID", 
             paidAt: new Date(),
             paymentMethod: "manual"
           }
         });
       });

       // Trigger email notification in background
       sendOrderEmail(order.orderNo).catch(console.error);

       return NextResponse.json({ success: true });
    }

    if (action === "CANCEL_AND_RESTORE_STOCK") {
      if (order.status !== "PAID") {
        return NextResponse.json({ error: "Only paid orders can be restored" }, { status: 400 });
      }
      if (!["manual", "mianqian"].includes(order.paymentMethod || "")) {
        return NextResponse.json({ error: "Only manual or mianqian orders can be restored" }, { status: 400 });
      }

      console.warn(`[AUDIT] CANCEL_AND_RESTORE_STOCK by admin from IP ${clientIp} for order ${order.orderNo} (id=${id}, paymentMethod=${order.paymentMethod})`);
      const restored = await prisma.$transaction(async (tx) => {
        const licenses = await tx.license.findMany({
          where: { orderId: order.id, status: "SOLD" },
          select: { id: true },
        });
        await tx.license.updateMany({
          where: { id: { in: licenses.map((license) => license.id) } },
          data: { status: "AVAILABLE", orderId: null },
        });
        await tx.order.update({
          where: { id },
          data: { status: "CANCELLED", paidAt: null },
        });
        return licenses.length;
      });

      return NextResponse.json({ success: true, restored, orderNo: order.orderNo });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });

  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Operation failed" }, { status: 500 });
  }
}
