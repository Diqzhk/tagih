"use client";

import { addressUrl, checkoutAbi, tagihAbi, TAGIH_STATUS_LABELS, TagihStatus, txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { formatUnits, isHash, isHex, parseEventLogs, parseUnits, type Hex } from "viem";
import { useReadContract, useTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { networkByChainId, type Network } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { orderLabel, priceOf } from "@/lib/order";
import { requestLabel } from "@/lib/requests";

const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * Receipts trust nothing but the chain. When Tagih is configured the id is a payment
 * request and the receipt reads Tagih.getRequest — the amount it checks against is the
 * quote the merchant wrote into the contract, not a price the app made up. Otherwise
 * the id is a Checkout order and the original kit receipt below is used.
 */
export default function ReceiptPage() {
  const { net: appNet } = useNetwork();
  const search = useSearchParams();
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  return net.tagih ? <TagihReceipt net={net} /> : <CheckoutReceipt net={net} />;
}

function useTx(search: ReturnType<typeof useSearchParams>) {
  const rawTx = search.get("tx");
  // Anything else in ?tx= is ignored, never shown: a receipt must not display text from the URL.
  return rawTx && isHash(rawTx) ? rawTx : undefined;
}

function TagihReceipt({ net }: { net: Network }) {
  const params = useParams<{ orderId: string }>();
  const search = useSearchParams();
  const appChain = net.chain;
  const tagihAddress = net.tagih!;
  const hasExplorer = net.hasExplorer;
  const id = params.orderId;
  const tx = useTx(search);
  const validId = isHex(id) && id.length === 66;
  const token = useToken();

  const request = useReadContract({
    address: tagihAddress,
    abi: tagihAbi,
    functionName: "getRequest",
    args: validId ? [id as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });

  if (!validId) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That request id isn&apos;t valid. Request ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const r = request.data;
  const status = r ? Number(r.status) : TagihStatus.None;
  const settled = status === TagihStatus.Paid || status === TagihStatus.Refunded;
  // Only show transaction details if that transaction really emitted RequestPaid for this request.
  const paidLog =
    receipt.data && tx
      ? parseEventLogs({ abi: tagihAbi, logs: receipt.data.logs, eventName: "RequestPaid" }).find(
          (l) => l.address.toLowerCase() === tagihAddress.toLowerCase() && l.args.id.toLowerCase() === id.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Receipt · read from {appChain.name}</p>
        <h1>Request {requestLabel(id as Hex)}</h1>
      </div>

      <section className="card stack">
        {request.isLoading ? (
          <p className="empty">Reading Tagih.getRequest…</p>
        ) : request.isError ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>
              Couldn&apos;t read the request from {appChain.name}. The RPC may be busy.{" "}
              <button type="button" className="btn small" onClick={() => request.refetch()}>
                Try again
              </button>
            </p>
          </div>
        ) : !r || status === TagihStatus.None ? (
          <div className="stack">
            <span className="status-pill warn">Not found</span>
            <p style={{ color: "var(--text-muted)" }}>No request with this id exists on the Tagih contract on {appChain.name}.</p>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className={`status-pill ${status === TagihStatus.Paid ? "good" : "warn"}`}>{TAGIH_STATUS_LABELS[status]}</span>
              {settled && <span className="fine">{new Date(Number(r.paidAt) * 1000).toLocaleString()}</span>}
            </div>
            <div className="receipt-amount">
              {formatUnits(r.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            {r.memo && <p style={{ color: "var(--text-2)" }}>{r.memo}</p>}
            <dl className="kv">
              <dt>Request id</dt>
              <dd>{id}</dd>
              <dt>Merchant</dt>
              <dd>{hasExplorer ? <a href={addressUrl(r.merchant)} target="_blank" rel="noreferrer">{r.merchant}</a> : r.merchant}</dd>
              <dt>Designated payer</dt>
              <dd>{r.payer === ZERO ? "Anyone" : r.payer}</dd>
              {settled && (
                <>
                  <dt>Paid by</dt>
                  <dd>{hasExplorer ? <a href={addressUrl(r.paidBy)} target="_blank" rel="noreferrer">{r.paidBy}</a> : r.paidBy}</dd>
                </>
              )}
              <dt>Tagih contract</dt>
              <dd>{tagihAddress}</dd>
              {txMatches && receipt.data && (
                <>
                  <dt>Block</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas used</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Submitted by</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaction</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">The transaction in this link isn&apos;t the payment for this request, so it isn&apos;t shown.</p>
            )}
            {txMatches && receipt.data && settled && receipt.data.from.toLowerCase() !== r.paidBy.toLowerCase() && (
              <p className="fine">The payer didn&apos;t send this transaction: a relayer submitted the payer&apos;s signature (gasless mode).</p>
            )}
            {status === TagihStatus.Refunded && (
              <p className="fine">This request was paid and later refunded in full to the payer by the merchant.</p>
            )}
          </>
        )}
      </section>

      <p className="fine">
        This page trusts nothing but the chain: it calls <code>Tagih.getRequest(id)</code>, whose amount is the quote the
        merchant wrote into the contract. A settled request always settled for exactly that amount.{" "}
        <Link href={`/pay/${id}?chain=${appChain.id}`}>Open the pay page</Link>
      </p>
    </main>
  );
}

function CheckoutReceipt({ net }: { net: Network }) {
  const params = useParams<{ orderId: string }>();
  const search = useSearchParams();
  const appChain = net.chain;
  const checkoutAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const orderId = params.orderId;
  const tx = useTx(search);
  const validOrder = isHex(orderId) && orderId.length === 66;
  const token = useToken();

  const payment = useReadContract({
    address: checkoutAddress,
    abi: checkoutAbi,
    functionName: "paymentOf",
    args: validOrder ? [orderId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validOrder && Boolean(checkoutAddress) },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });

  if (!validOrder) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That order id isn&apos;t valid. Order ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const p = payment.data;
  const paid = Boolean(p && p.payer !== ZERO);
  // Anyone can call pay(orderId, amount) with any amount, so "paid" alone proves nothing.
  // Check the amount against what the order costs before you treat it as settled.
  const expected = parseUnits(priceOf(orderId as Hex), token.decimals);
  const fullyPaid = paid && p!.amount === expected;
  // Only show transaction details if that transaction really emitted Paid for this order.
  const paidLog =
    receipt.data && checkoutAddress
      ? parseEventLogs({ abi: checkoutAbi, logs: receipt.data.logs, eventName: "Paid" }).find(
          (l) => l.address.toLowerCase() === checkoutAddress.toLowerCase() && l.args.orderId.toLowerCase() === orderId.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Receipt · read from {appChain.name}</p>
        <h1>Order {orderLabel(orderId as Hex)}</h1>
      </div>

      <section className="card stack">
        {!checkoutAddress ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>No Checkout is configured for {appChain.name} in this app.</p>
          </div>
        ) : payment.isLoading ? (
          <p className="empty">Reading Checkout.paymentOf…</p>
        ) : payment.isError ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>
              Couldn&apos;t read the payment from {appChain.name}. The RPC may be busy.{" "}
              <button type="button" className="btn small" onClick={() => payment.refetch()}>
                Try again
              </button>
            </p>
          </div>
        ) : !paid ? (
          <div className="stack">
            <span className="status-pill warn">Not paid</span>
            <p style={{ color: "var(--text-muted)" }}>
              No payment is recorded for this order on {appChain.name}. If you just paid, wait a few seconds and refresh.
            </p>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className={`status-pill ${fullyPaid ? "good" : "warn"}`}>{fullyPaid ? "Paid" : "Wrong amount"}</span>
              <span className="fine">{new Date(Number(p!.paidAt) * 1000).toLocaleString()}</span>
            </div>
            <div className="receipt-amount">
              {formatUnits(p!.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            {!fullyPaid && (
              <p className="fine">
                This order costs {formatUnits(expected, token.decimals)} {token.symbol}, but {formatUnits(p!.amount, token.decimals)} was
                paid. Don&apos;t treat it as settled.
              </p>
            )}
            <dl className="kv">
              <dt>Order id</dt>
              <dd>{orderId}</dd>
              <dt>Payer</dt>
              <dd>{hasExplorer ? <a href={addressUrl(p!.payer)} target="_blank" rel="noreferrer">{p!.payer}</a> : p!.payer}</dd>
              <dt>Checkout</dt>
              <dd>{checkoutAddress}</dd>
              {txMatches && receipt.data && (
                <>
                  <dt>Block</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas used</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Submitted by</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaction</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">The transaction in this link isn&apos;t the payment for this order, so it isn&apos;t shown.</p>
            )}
            {txMatches && receipt.data && p && receipt.data.from.toLowerCase() !== p.payer.toLowerCase() && (
              <p className="fine">The payer didn&apos;t send this transaction: a relayer submitted the payer&apos;s signature (gasless mode).</p>
            )}
          </>
        )}
      </section>

      <p className="fine">
        This page trusts nothing but the chain: it calls <code>Checkout.paymentOf(orderId)</code> and checks the amount. Your backend should
        do the same before it ships an order. <Link href="/checkout">New order</Link>
      </p>
    </main>
  );
}
