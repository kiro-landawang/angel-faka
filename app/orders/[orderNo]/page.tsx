"use client"

import { useState, useEffect, Suspense } from "react"
import { Copy, Loader2, Check, Send, MessageSquare } from "lucide-react"
import { Navbar } from "@/components/navbar"
import { StoreFooter } from "@/components/store-footer"
import { Button } from "@/components/ui/button"
import { useSearchParams } from "next/navigation"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import React from "react"

interface Order {
  id: string
  orderNo: string
  email: string | null
  totalAmount: any
  status: string
  quantity: number
  paidAt: any
  paymentMethod: string
  product: {
    name: string
    deliveryFormat: string
  }
  licenses: {
    id: string
    code: string
  }[]
  createdAt: any
}

function CopyableField({ label, value }: { label: string, value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex gap-2">
        <Input
          readOnly
          value={value}
          className="h-11 rounded-xl border-none bg-background font-mono text-sm shadow-none"
        />
        <Button variant="secondary" size="icon" className="h-11 w-11 shrink-0 rounded-xl" onClick={handleCopy}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </div>
  );
}

function LicenseItem({ code, index, format }: { code: string, index: number, format: string }) {
  const [fullCopied, setFullCopied] = useState(false);

  const handleCopyFull = () => {
    navigator.clipboard.writeText(code);
    setFullCopied(true);
    setTimeout(() => setFullCopied(false), 2000);
  };

  if (format === "SINGLE" || !format) {
    return (
      <div className="rounded-2xl bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-xs text-muted-foreground">卡密 {index + 1}</span>
          <button type="button" className="rounded-full bg-secondary px-3 py-1 text-xs" onClick={handleCopyFull}>
            {fullCopied ? "已复制" : "复制"}
          </button>
        </div>
        <p className="break-all font-mono text-[15px] font-medium">{code}</p>
      </div>
    );
  }

  if (format.startsWith("ACCOUNT_")) {
    const parts = code.split("----");
    const labels = format === "ACCOUNT_FULL"
      ? ["账号", "密码", "辅助邮箱", "2FA 密钥"]
      : ["账号", "密码"];

    return (
      <div className="space-y-4 rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">账号信息 {index + 1}</span>
          <button type="button" className="rounded-full bg-secondary px-3 py-1 text-xs" onClick={handleCopyFull}>
            {fullCopied ? "已复制" : "复制全部"}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3">
          {labels.map((label, i) => parts[i] && (
            <CopyableField key={label} label={label} value={parts[i]} />
          ))}
        </div>
      </div>
    );
  }

  if (format === "VIRTUAL_CARD") {
    const parts = code.split("|");
    const labels = ["卡号", "有效期 (月/年)", "CVV 安全码"];

    return (
      <div className="space-y-4 rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">虚拟卡 {index + 1}</span>
          <button type="button" className="rounded-full bg-secondary px-3 py-1 text-xs" onClick={handleCopyFull}>
            {fullCopied ? "已复制" : "复制全部"}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3">
          {labels.map((label, i) => parts[i] && (
            <CopyableField key={label} label={label} value={parts[i]} />
          ))}
        </div>
      </div>
    );
  }

  if (format === "PROXY_IP") {
    const parts = code.split(":");
    const labels = ["主机 (Host)", "端口 (Port)", "用户 (User)", "密码 (Pass)"];

    return (
      <div className="space-y-4 rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">代理信息 {index + 1}</span>
          <button type="button" className="rounded-full bg-secondary px-3 py-1 text-xs" onClick={handleCopyFull}>
            {fullCopied ? "已复制" : "复制全部"}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {labels.map((label, i) => parts[i] && (
            <CopyableField key={label} label={label} value={parts[i]} />
          ))}
        </div>
      </div>
    );
  }

  return null;
}

function OrderPageInner({ params }: { params: { orderNo: string } }) {
  const { orderNo } = params
  const searchParams = useSearchParams()

  const [order, setOrder] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [checking, setChecking] = useState(false)
  const [qrCode, setQrCode] = useState<string>("")
  const [proof, setProof] = useState("")
  const [proofStatus, setProofStatus] = useState<"idle" | "submitting" | "submitted">("idle")
  const [proofMessage, setProofMessage] = useState("")
  const [showDrawsPrompt, setShowDrawsPrompt] = useState(false)
  const [drawsCopied, setDrawsCopied] = useState(false)

  const fetchOrder = async () => {
    try {
      const res = await fetch(`/api/orders/${orderNo}`)
      if (res.ok) {
        const data = await res.json()
        setOrder(data)
        // 免签（个人码）支付：拉取对应通道的收款码
        if (data.paymentMethod === "mianqian") {
          const ch = searchParams.get("ch") || "alipay"
          fetch(`/api/payments/mianqian/qr?ch=${ch}`)
            .then((r) => r.json())
            .then((j) => setQrCode(j.qrCode || ""))
            .catch(() => {})
        }
        // 赞赏码支付：拉取赞赏码收款码，并查看是否已提交付款凭证
        if (data.paymentMethod === "appreciation") {
          fetch("/api/payments/appreciation/qr")
            .then((r) => r.json())
            .then((j) => setQrCode(j.qrCode || ""))
            .catch(() => {})
          fetchProofStatus()
        }
      }
    } catch (error) {
      console.error(error)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const tradeStatus = searchParams.get("trade_status")

    const syncPayment = async () => {
      if (tradeStatus === "TRADE_SUCCESS") {
        setSyncing(true)
        try {
          const query = searchParams.toString()
          await fetch(`/api/payments/epay/notify?${query}`)
        } catch (e) {
          console.error("Sync failed", e)
        } finally {
          setSyncing(false)
          fetchOrder()
        }
      } else {
        fetchOrder()
      }
    }

    syncPayment()
  }, [orderNo, searchParams])

  const handleCheckPayment = async () => {
    setChecking(true)
    try {
      const res = await fetch(`/api/orders/${orderNo}/check`, { method: "POST" })
      const data = await res.json()
      if (data.status === "PAID") {
        fetchOrder()
      } else {
        alert("未查询到支付成功记录，请稍后再试或联系客服。")
      }
    } catch (e) {
      console.error(e)
    } finally {
      setChecking(false)
    }
  }

  const fetchProofStatus = async () => {
    try {
      const res = await fetch(`/api/orders/${orderNo}/proof`)
      if (res.ok) {
        const data = await res.json()
        if (data.proof?.proof) {
          setProofStatus("submitted")
          setProof(data.proof.proof)
        }
      }
    } catch (e) {
      console.error(e)
    }
  }

  const handleSubmitProof = async () => {
    const text = proof.trim()
    if (!text || text.length < 2) {
      setProofMessage("请输入付款凭证（例如微信昵称或转账单号）")
      return
    }
    setProofStatus("submitting")
    try {
      const res = await fetch(`/api/orders/${orderNo}/proof`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proof: text })
      })
      const data = await res.json()
      if (res.ok) {
        setProofStatus("submitted")
        setProofMessage("")
      } else {
        setProofMessage(data.error || "提交失败")
        setProofStatus("idle")
      }
    } catch (e) {
      console.error(e)
      setProofMessage("网络错误")
      setProofStatus("idle")
    }
  }

  // 卡密购买成功后弹窗：提示把订单号发给在线客服手动加抽奖次数（每个订单只弹一次）
  useEffect(() => {
    if (order?.status === "PAID") {
      try {
        if (!localStorage.getItem(`draws_prompt_${order.orderNo}`)) setShowDrawsPrompt(true)
      } catch {}
    }
  }, [order?.status, order?.orderNo])

  const dismissDrawsPrompt = () => {
    if (order?.orderNo) {
      try { localStorage.setItem(`draws_prompt_${order.orderNo}`, "1") } catch {}
    }
    setShowDrawsPrompt(false)
  }

  const copyOrderNo = () => {
    if (!order?.orderNo) return
    navigator.clipboard.writeText(order.orderNo)
    setDrawsCopied(true)
    setTimeout(() => setDrawsCopied(false), 2000)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <Navbar />
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
      </div>
    )
  }

  if (!order) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <Navbar />
        <div className="px-5 py-20 text-center">
          <h1 className="text-2xl font-medium tracking-tight">订单不存在</h1>
        </div>
      </div>
    )
  }

  const isExpired = order.status === "EXPIRED" || (order.status === "PENDING" && new Date(order.createdAt).getTime() + 30 * 60 * 1000 < Date.now());
  const statusText = order.status === "PAID" ? "已支付" : isExpired ? "已过期" : "待支付"
  const statusClass = order.status === "PAID" ? "text-[#3B6D11]" : isExpired ? "text-muted-foreground" : "text-[#854F0B]"

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <Navbar />
      <div className="mx-auto w-full max-w-3xl flex-1 px-5 py-10">
        {syncing && (
          <div className="mb-5 flex items-center justify-center gap-2 rounded-full bg-white px-4 py-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在同步支付状态
          </div>
        )}

        <p className={`text-xs ${statusClass}`}>{statusText}</p>
        <h1 className="mt-2 text-3xl font-medium tracking-tight">{order.product.name}</h1>
        <p className="mt-2 text-sm text-muted-foreground">订单 {order.orderNo} · ¥{Number(order.totalAmount).toFixed(2)}</p>

        <div className="mt-8 grid grid-cols-2 gap-4 text-sm">
          <div className="rounded-2xl bg-white px-4 py-4">
            <p className="text-xs text-muted-foreground">数量</p>
            <p className="mt-1 font-medium">{order.quantity} 份</p>
          </div>
          <div className="rounded-2xl bg-white px-4 py-4">
            <p className="text-xs text-muted-foreground">联系方式</p>
            <p className="mt-1 font-medium">{order.email || "-"}</p>
          </div>
        </div>

        {order.status === "PAID" && (
          <div className="mt-6 space-y-3">
            {order.licenses.map((license, index) => (
              <LicenseItem
                key={license.id}
                code={license.code}
                index={index}
                format={order.product.deliveryFormat}
              />
            ))}
          </div>
        )}

        {order.status === "PENDING" && !isExpired && (
          <div className="mt-6 rounded-2xl bg-white px-5 py-6 text-center">
            {order.paymentMethod === "mianqian" && qrCode ? (
              <div className="space-y-4">
                <p className="text-sm font-medium">请使用支付宝扫码付款</p>
                <div className="w-full max-w-md mx-auto rounded-2xl border border-border bg-white p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qrCode} alt="支付宝收款码" className="w-full max-w-[400px] mx-auto object-contain" />
                </div>
                <p className="text-xs text-muted-foreground">
                  应付金额 <span className="font-medium text-foreground">¥{Number(order.totalAmount).toFixed(2)}</span>
                  ，付款后系统自动到账发货。
                </p>
                <p className="text-xs text-muted-foreground">付款完成后可点击下方按钮刷新状态。</p>
              </div>
            ) : order.paymentMethod === "appreciation" && qrCode ? (
              <div className="space-y-4">
                <p className="text-sm font-medium">请使用微信扫一扫赞赏码付款</p>
                <div className="w-full max-w-sm mx-auto rounded-2xl border border-border bg-white p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qrCode} alt="微信赞赏码" className="w-full max-w-[300px] mx-auto object-contain" />
                </div>
                <p className="text-xs text-muted-foreground">
                  应付金额 <span className="font-medium text-foreground">¥{Number(order.totalAmount).toFixed(2)}</span>
                </p>
                <p className="text-xs text-amber-600 font-medium">
                  ⚠️ 请务必按上方显示的金额精确支付（金额含自动对账识别尾数），付错金额将无法自动确认发货。
                </p>
                <p className="text-xs text-muted-foreground">
                  按显示金额付款后系统自动核对到账并秒发货；如金额不符则需人工核对，发货会变慢。
                </p>
                <p className="text-xs text-muted-foreground">
                  付款后可填写你的微信昵称或转账单号作为凭证，便于人工核对兜底。
                </p>

                {proofStatus === "submitted" ? (
                  <div className="rounded-xl bg-emerald-50 p-3 text-emerald-700 text-sm">
                    <div className="flex items-center justify-center gap-2">
                      <Check className="h-4 w-4" />
                      已提交凭证：{proof}
                    </div>
                    <p className="mt-1 text-xs text-emerald-600">管理员核对通过后将自动发货，请勿重复提交。</p>
                  </div>
                ) : (
                  <div className="space-y-2 text-left">
                    <Label htmlFor="proof" className="text-xs text-muted-foreground">
                      付款凭证（微信昵称 / 转账单号 / 备注）
                    </Label>
                    <Input
                      id="proof"
                      value={proof}
                      onChange={(e) => setProof(e.target.value)}
                      placeholder="例如：微信昵称 ANGEL"
                      className="h-11 rounded-xl border-none bg-secondary/50 shadow-none"
                    />
                    {proofMessage && <p className="text-xs text-destructive">{proofMessage}</p>}
                    <Button
                      className="h-11 w-full rounded-full"
                      onClick={handleSubmitProof}
                      disabled={proofStatus === "submitting" || !proof.trim()}
                    >
                      {proofStatus === "submitting" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      <Send className="mr-2 h-4 w-4" />
                      提交凭证
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm font-medium">付款完成后请不要关闭此页面</p>
                <p className="text-xs text-muted-foreground">系统确认支付后会自动展示卡密。</p>
              </div>
            )}
            {order.paymentMethod !== "appreciation" && (
              <Button
                className="mt-5 h-11 w-full rounded-full"
                variant="secondary"
                onClick={handleCheckPayment}
                disabled={checking}
              >
                {checking && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                我已支付，刷新状态
              </Button>
            )}
          </div>
        )}

        {isExpired && (
          <div className="mt-6 rounded-2xl bg-white px-5 py-6 text-center text-sm text-muted-foreground">
            订单超时未支付，已自动关闭。请返回首页重新下单。
          </div>
        )}
      </div>

      <Dialog open={showDrawsPrompt} onOpenChange={(o) => { if (!o) dismissDrawsPrompt() }}>
        <DialogContent className="border border-gray-200 bg-white text-gray-900 sm:max-w-md sm:rounded-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">购买成功 · 领抽奖次数</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm text-gray-700">
            <p>
              加抽奖次数请把下方<strong>订单号</strong>发给
              <span className="font-medium text-primary">在线客服</span>，由管理员手动为你添加。
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all rounded-md border border-gray-200 bg-gray-50 px-3 py-2 font-mono text-xs text-gray-900">
                {order.orderNo}
              </code>
              <Button size="icon" variant="secondary" className="h-9 w-9 shrink-0 rounded-md" onClick={copyOrderNo}>
                {drawsCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
            <p className="text-xs text-gray-500">抽奖次数仅由管理员手动添加，系统不会自动发放。</p>
          </div>
          <Button className="mt-2 h-10 w-full rounded-md" onClick={dismissDrawsPrompt}>
            我知道了
          </Button>
        </DialogContent>
      </Dialog>

      <StoreFooter />
    </div>
  );
}

// Vercel/Next 15 要求使用 useSearchParams 的客户端页面必须包在 <Suspense> 内，
// 否则生产构建预渲染时会整体失败并返回 404（仅渲染导航栏、正文空白）。
export default function OrderPage(props: { params: { orderNo: string } }) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background text-foreground">
          <Navbar />
          <div className="flex justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
        </div>
      }
    >
      <OrderPageInner {...props} />
    </Suspense>
  );
}
