"use client";

import { authorizationWindow, checkoutTypedData, erc20Abi, tagihAbi, TAGIH_STATUS_LABELS, TagihStatus, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatUnits, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { short } from "@/lib/order";
import { isRequestId, requestLabel } from "@/lib/requests";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

const ZERO = "0x0000000000000000000000000000000000000000";

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Sign payment authorization", who: "EIP-3009 · your wallet signs, no gas" },
    { title: "Relayer submits transaction", who: "payWithAuthorization · the relayer pays gas" },
    { title: "Confirmed on Aevum", who: "The RequestPaid event is the receipt" },
  ],
  standard: [
    { title: "Approve tUSD8", who: "approve(Tagih, exact amount) · you pay gas" },
    { title: "Pay request", who: "Tagih.pay(id, amount) · you pay gas" },
    { title: "Confirmed on Aevum", who: "The RequestPaid event is the receipt" },
  ],
};

export default function PayPage() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  // Payment links carry their chain, so they work even before the visitor switches networks.
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const tagihAddress = net.tagih;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const id = params.id;
  const validId = isRequestId(id);
  const requestId = validId ? (id as Hex) : null;

  const [mode, setMode] = useState<Mode>("standard");
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(t);
  }, []);

  const request = useReadContract({
    address: tagihAddress,
    abi: tagihAbi,
    functionName: "getRequest",
    args: requestId ? [requestId] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(requestId && tagihAddress) },
  });
  const req = request.data;
  const status = req ? Number(req.status) : TagihStatus.None;
  const expired = Boolean(req && req.expiresAt !== 0n && BigInt(now) > req.expiresAt);
  const open = status === TagihStatus.Open && !expired;

  const relay = useQuery({
    queryKey: ["relay-status", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; requests: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = Boolean(relay.data?.requests);
  useEffect(() => {
    if (relay.data) setMode(relay.data.requests ? "gasless" : "standard");
  }, [relay.data]);

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });

  const amount = req?.amount ?? 0n;
  const designatedPayer = req && req.payer !== ZERO ? req.payer : null;
  const wrongPayer = Boolean(designatedPayer && address && designatedPayer.toLowerCase() !== address.toLowerCase());
  const enoughBalance = balance.data === undefined || balance.data >= amount;
  const busy = phase === "working";

  async function payGasless() {
    if (!address || !tagihAddress || !token.address || !requestId || !req) return;
    const nonce = await readContract(config, { address: tagihAddress, abi: tagihAbi, functionName: "authorizationNonce", args: [requestId], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...checkoutTypedData(appChain.id, token.address, { from: address, to: tagihAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "request",
        chainId: appChain.id,
        requestId,
        from: address,
        amount: amount.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    setTxHash(data.hash);
    setStep(2);
    return data.hash;
  }

  async function payStandard() {
    if (!address || !tagihAddress || !token.address || !requestId) return;
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, tagihAddress], chainId: appChain.id });
    if (allowance < amount) {
      const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [tagihAddress, amount], chainId: appChain.id });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    const { request: simRequest } = await simulateContract(config, { account: address, address: tagihAddress, abi: tagihAbi, functionName: "pay", args: [requestId, amount], chainId: appChain.id });
    const hash = await writeContract(config, simRequest);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onPay() {
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = mode === "gasless" ? await payGasless() : await payStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setBlock(receipt.blockNumber);
      setStep(3);
      setPhase("done");
      balance.refetch();
      request.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  if (!validId) {
    return (
      <main className="shell">
        <h1>Request not found</h1>
        <p className="lede">That payment link isn&apos;t valid. Request ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const cta = (() => {
    if (!tagihAddress) return "Tagih isn't deployed on this network";
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (phase === "done") return "Paid";
    if (busy) return ["Check your wallet…", mode === "gasless" ? "Waiting for relayer…" : "Check your wallet…", "Confirming…"][step] ?? "Working…";
    if (phase === "error") return mode === "gasless" ? "Sign again" : "Try again";
    return mode === "gasless" ? `Sign & pay ${formatUnits(amount, token.decimals)} ${token.symbol}` : `Approve & pay ${formatUnits(amount, token.decimals)} ${token.symbol}`;
  })();
  const ctaDisabled = !tagihAddress || !open || !onChain || busy || wrongPayer || !enoughBalance || phase === "done";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Tagih · payment request</p>
          <h1>Pay request {requestLabel(requestId!)}</h1>
          <p className="lede">
            Every term of this request — the amount, who must pay, when it expires — is read from the Tagih contract on{" "}
            {appChain.name}. The link can&apos;t change them.
          </p>
        </div>
      </div>

      {!tagihAddress ? (
        <div className="card empty">
          No Tagih contract is configured for {net.label}. Set <code>NEXT_PUBLIC_TAGIH_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : request.isLoading ? (
        <div className="card empty">Reading the request from the chain…</div>
      ) : request.isError || !req || status === TagihStatus.None ? (
        <div className="card empty">
          <p>No request with this id exists on {appChain.name}. Check the link, or ask the merchant for a new one.</p>
        </div>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="Request" style={{ flex: "1 1 340px" }}>
            <div className="check-top" style={{ alignItems: "center" }}>
              <h2>{req.memo || "Payment request"}</h2>
              <span className={`status-pill ${status === TagihStatus.Paid ? "good" : "warn"}`}>
                {expired && status === TagihStatus.Open ? "Expired" : TAGIH_STATUS_LABELS[status]}
              </span>
            </div>
            <div className="line" style={{ alignItems: "baseline" }}>
              <span style={{ fontWeight: 600 }}>Amount due</span>
              <span className="total">
                {formatUnits(req.amount, token.decimals)} <small>{token.symbol}</small>
              </span>
            </div>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Merchant</dt>
              <dd>{short(req.merchant, 10, 8)}</dd>
              <dt>Payer</dt>
              <dd>{designatedPayer ? short(designatedPayer, 10, 8) : "Anyone with this link"}</dd>
              <dt>Expires</dt>
              <dd>{req.expiresAt === 0n ? "Never" : new Date(Number(req.expiresAt) * 1000).toLocaleString()}</dd>
              <dt>Request id</dt>
              <dd>{requestId}</dd>
              {status === TagihStatus.Paid && (
                <>
                  <dt>Paid by</dt>
                  <dd>{short(req.paidBy, 10, 8)}</dd>
                  <dt>Paid at</dt>
                  <dd>{new Date(Number(req.paidAt) * 1000).toLocaleString()}</dd>
                </>
              )}
            </dl>
            <p className="fine">
              The contract settles this request only for exactly {formatUnits(req.amount, token.decimals)} {token.symbol}
              {designatedPayer ? ", and only from the designated payer" : ""}. A dust payment, an overpayment or the wrong
              account all revert.
            </p>
          </section>

          <section className="card stack" aria-label="Payment" style={{ flex: "1.3 1 420px" }}>
            {status !== TagihStatus.Open ? (
              <div className="notice good" role="status">
                <strong>This request is {TAGIH_STATUS_LABELS[status].toLowerCase()}.</strong>
                <span>
                  Nothing more to do here.{" "}
                  {status === TagihStatus.Paid && <Link href={`/receipts/${requestId}?chain=${appChain.id}`}>View the receipt</Link>}
                </span>
              </div>
            ) : expired ? (
              <div className="notice warn" role="status">
                <strong>This request has expired.</strong>
                <span>The merchant can create a new one. Payments to an expired request revert on chain.</span>
              </div>
            ) : (
              <>
                <div className="modes" role="radiogroup" aria-label="Payment mode">
                  {(
                    [
                      { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: gaslessAvailable ? "Sign once. A relayer submits it. You need no tQDAY." : "Off: the relayer isn't enabled for payment requests." },
                      { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in tQDAY." },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      className="mode"
                      aria-checked={mode === m.id}
                      disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                      onClick={() => {
                        setMode(m.id);
                        setStep(0);
                        setPhase("idle");
                        setError(null);
                      }}
                    >
                      <span className="mode-top">
                        {m.title}
                        <span className="tag">{m.tag}</span>
                      </span>
                      <span className="mode-desc">{m.desc}</span>
                    </button>
                  ))}
                </div>

                <ol className="steps">
                  {STEPS[mode].map((s, i) => {
                    const done = step > i;
                    const active = busy && step === i;
                    return (
                      <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                        <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                        <div className="step-body">
                          <div className="step-top">
                            <span className="step-title">{s.title}</span>
                            <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                          </div>
                          <p className="step-who">{s.who}</p>
                        </div>
                      </li>
                    );
                  })}
                </ol>

                {wrongPayer && (
                  <div className="notice warn" role="status">
                    <strong>Wrong account connected</strong>
                    <span>This request names {short(designatedPayer!, 10, 8)} as the payer. Connect that wallet to pay.</span>
                  </div>
                )}
                {!enoughBalance && phase !== "done" && (
                  <div className="notice warn" role="status">
                    <strong>Not enough {token.symbol}</strong>
                    <span>
                      This request needs {formatUnits(amount, token.decimals)} {token.symbol}. See the <Link href="/">Setup</Link> page
                      for how to get test tokens.
                    </span>
                  </div>
                )}
                {error && (
                  <div className="notice bad" role="alert">
                    <strong>Payment didn&apos;t go through</strong>
                    <span>{error}</span>
                  </div>
                )}
                {phase === "done" && txHash && (
                  <div className="notice good" role="status">
                    <div className="row-between">
                      <strong>
                        Paid {formatUnits(amount, token.decimals)} {token.symbol}
                        {block !== null ? ` · confirmed in block ${block.toLocaleString("en-US")}` : ""}
                      </strong>
                      <span style={{ display: "flex", gap: 16 }}>
                        {hasExplorer && (
                          <a href={txUrl(txHash)} target="_blank" rel="noreferrer">Explorer</a>
                        )}
                        <Link href={`/receipts/${requestId}?tx=${txHash}&chain=${appChain.id}`}>View receipt</Link>
                      </span>
                    </div>
                  </div>
                )}

                <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay}>
                  {cta}
                </button>
                <p className="fine">
                  {mode === "gasless"
                    ? "The signature is valid for 10 minutes, for this exact amount, and only for this request."
                    : "The approval is for the exact request amount, never unlimited."}
                </p>
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
