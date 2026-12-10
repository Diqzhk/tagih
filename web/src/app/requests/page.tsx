"use client";

import { addressUrl, erc20Abi, tagihAbi, TAGIH_STATUS_LABELS, TagihStatus } from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUnits, parseUnits, type Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { readContract, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { short } from "@/lib/order";
import { loadMyRequestIds, newRequestId, parsePayerInput, paymentLink, rememberRequestId, requestLabel } from "@/lib/requests";

type Phase = "idle" | "working" | "done" | "error";

interface RequestRow {
  id: Hex;
  merchant: string;
  payer: string;
  amount: bigint;
  expiresAt: bigint;
  status: number;
  paidBy: string;
  memo: string;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const EXPIRY_OPTIONS = [
  { label: "No expiry", hours: 0 },
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 24 * 7 },
  { label: "30 days", hours: 24 * 30 },
] as const;

export default function RequestsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const tagihAddress = net.tagih;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [amount, setAmount] = useState("25.00");
  const [memo, setMemo] = useState("");
  const [payerInput, setPayerInput] = useState("");
  const [expiryHours, setExpiryHours] = useState(24 * 7);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: Hex; link: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [rows, setRows] = useState<RequestRow[] | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<Hex | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  async function loadRows() {
    if (!address || !tagihAddress) return;
    const ids = loadMyRequestIds(appChain.id, address);
    if (!ids.length) {
      setRows([]);
      return;
    }
    try {
      const data = await Promise.all(
        ids.map(async (id) => {
          const r = await readContract(config, { address: tagihAddress, abi: tagihAbi, functionName: "getRequest", args: [id], chainId: appChain.id });
          return {
            id,
            merchant: r.merchant,
            payer: r.payer,
            amount: r.amount,
            expiresAt: r.expiresAt,
            status: Number(r.status),
            paidBy: r.paidBy,
            memo: r.memo,
          } satisfies RequestRow;
        }),
      );
      setRows(data.filter((r) => r.status !== TagihStatus.None));
      setRowsError(null);
    } catch (e) {
      setRowsError(explain(e));
    }
  }

  useEffect(() => {
    setRows(null);
    void loadRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, tagihAddress, appChain.id]);

  async function onCreate() {
    if (!address || !tagihAddress) return;
    setError(null);
    setCreated(null);
    setCopied(false);

    let amountUnits: bigint;
    try {
      amountUnits = parseUnits(amount.trim() || "0", token.decimals);
    } catch {
      setError("Enter the amount as a number, for example 25.00.");
      setPhase("error");
      return;
    }
    if (amountUnits <= 0n) {
      setError("The amount must be more than zero.");
      setPhase("error");
      return;
    }
    if (memo.length > 128) {
      setError("The memo is limited to 128 characters (the contract stores it on chain).");
      setPhase("error");
      return;
    }
    const parsed = parsePayerInput(payerInput);
    if ("error" in parsed) {
      setError(parsed.error);
      setPhase("error");
      return;
    }

    setPhase("working");
    try {
      const id = newRequestId();
      const expiresAt = expiryHours === 0 ? 0n : BigInt(Math.floor(Date.now() / 1000) + expiryHours * 3600);
      const { request } = await simulateContract(config, {
        account: address,
        address: tagihAddress,
        abi: tagihAbi,
        functionName: "createRequest",
        args: [id, parsed.payer ?? ZERO, amountUnits, expiresAt, memo.trim()],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. The request wasn't created.");
      rememberRequestId(appChain.id, address, id);
      setCreated({ id, link: paymentLink(window.location.origin, id, appChain.id) });
      setPhase("done");
      void loadRows();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onCancel(row: RequestRow) {
    if (!address || !tagihAddress) return;
    setRowError(null);
    setBusyId(row.id);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: tagihAddress,
        abi: tagihAbi,
        functionName: "cancel",
        args: [row.id],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      void loadRows();
    } catch (e) {
      setRowError(explain(e));
    } finally {
      setBusyId(null);
    }
  }

  async function onRefund(row: RequestRow) {
    if (!address || !tagihAddress || !token.address) return;
    setRowError(null);
    setBusyId(row.id);
    try {
      // Refund pulls the money back out of the merchant's wallet, so Tagih needs an
      // allowance for exactly the request amount first (same pattern as paying).
      const allowance = await readContract(config, {
        address: token.address,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, tagihAddress],
        chainId: appChain.id,
      });
      if (allowance < row.amount) {
        const approveHash = await writeContract(config, {
          address: token.address,
          abi: erc20Abi,
          functionName: "approve",
          args: [tagihAddress, row.amount],
          chainId: appChain.id,
        });
        await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
      }
      const { request } = await simulateContract(config, {
        account: address,
        address: tagihAddress,
        abi: tagihAbi,
        functionName: "refund",
        args: [row.id],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      void loadRows();
    } catch (e) {
      setRowError(explain(e));
    } finally {
      setBusyId(null);
    }
  }

  const busy = phase === "working";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Tagih · payment requests</p>
          <h1>Request a payment</h1>
          <p className="lede">
            Create a payment request and share the link. The amount, the payer and the expiry are written into the Tagih
            contract itself — a request can only ever be settled for exactly what you quoted, by the account you named.
          </p>
        </div>
      </div>

      {!tagihAddress ? (
        <div className="card empty">
          No Tagih contract is configured for {net.label}. Set <code>NEXT_PUBLIC_TAGIH_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code> after deploying it.
        </div>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="New request" style={{ flex: "1 1 380px" }}>
            <h2>New request</h2>
            <div>
              <label className="field-label" htmlFor="amount">Amount ({token.symbol})</label>
              <input id="amount" className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
            </div>
            <div>
              <label className="field-label" htmlFor="memo">Memo (stored on chain)</label>
              <input id="memo" className="field" placeholder="Invoice #1042 — logo design" maxLength={140} value={memo} onChange={(e) => setMemo(e.target.value)} disabled={busy} />
              <p className="field-hint">Keep it short: at most 128 characters, and it is public on chain.</p>
            </div>
            <div>
              <label className="field-label" htmlFor="payer">Payer address (optional)</label>
              <input id="payer" className="field" placeholder="0x… — empty means anyone can pay" value={payerInput} onChange={(e) => setPayerInput(e.target.value)} disabled={busy} />
              <p className="field-hint">Name the payer and nobody else can settle this request — not even for the right amount.</p>
            </div>
            <div>
              <label className="field-label" htmlFor="expiry">Expires</label>
              <select id="expiry" className="field" value={expiryHours} onChange={(e) => setExpiryHours(Number(e.target.value))} disabled={busy}>
                {EXPIRY_OPTIONS.map((o) => (
                  <option key={o.label} value={o.hours}>{o.label}</option>
                ))}
              </select>
            </div>

            {error && (
              <div className="notice bad" role="alert">
                <strong>Request wasn&apos;t created</strong>
                <span>{error}</span>
              </div>
            )}
            {created && (
              <div className="notice good" role="status">
                <strong>Request {requestLabel(created.id)} created</strong>
                <span style={{ overflowWrap: "anywhere" }}>{created.link}</span>
                <span style={{ display: "flex", gap: 16 }}>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      void navigator.clipboard.writeText(created.link).then(() => setCopied(true));
                    }}
                  >
                    {copied ? "Copied" : "Copy payment link"}
                  </button>
                  <Link href={`/pay/${created.id}?chain=${appChain.id}`}>Open pay page</Link>
                </span>
              </div>
            )}

            <button type="button" className="btn big block" disabled={!onChain || busy} onClick={onCreate}>
              {!isConnected ? "Connect a wallet to create" : !onChain ? "Switch network to create" : busy ? "Creating… check your wallet" : "Create request"}
            </button>
            <p className="fine">Creating a request is one transaction and costs a little tQDAY gas. Paying it costs the payer, not you.</p>
          </section>

          <section className="card flush" aria-label="My requests" style={{ flex: "1.4 1 460px" }}>
            <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
              <h2>My requests</h2>
              <p className="sub" style={{ margin: 0 }}>Created in this browser, read back from the chain.</p>
            </div>
            {!isConnected ? (
              <p className="empty">Connect the merchant wallet to see its requests.</p>
            ) : rowsError ? (
              <p className="empty">Couldn&apos;t read your requests: {rowsError}</p>
            ) : rows === null ? (
              <p className="empty">Reading from the chain…</p>
            ) : rows.length === 0 ? (
              <p className="empty">No requests yet. Create the first one on the left.</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Request</th>
                      <th className="right">Amount</th>
                      <th>Status</th>
                      <th>Links</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const expired = row.status === TagihStatus.Open && row.expiresAt !== 0n && BigInt(Math.floor(Date.now() / 1000)) > row.expiresAt;
                      return (
                        <tr key={row.id}>
                          <td>
                            <span className="mono">{requestLabel(row.id)}</span>
                            {row.memo && <div style={{ color: "var(--text-muted)", fontSize: 13 }}>{row.memo}</div>}
                            <div style={{ color: "var(--text-faint)", fontSize: 12 }}>
                              {row.payer !== ZERO ? `Payer ${short(row.payer)}` : "Anyone can pay"}
                              {row.expiresAt !== 0n ? ` · until ${new Date(Number(row.expiresAt) * 1000).toLocaleDateString()}` : ""}
                            </div>
                          </td>
                          <td className="right num">{formatUnits(row.amount, token.decimals)} {token.symbol}</td>
                          <td>
                            <span className={`status-pill ${row.status === TagihStatus.Paid ? "good" : "warn"}`}>
                              {expired ? "Expired" : TAGIH_STATUS_LABELS[row.status] ?? "Unknown"}
                            </span>
                          </td>
                          <td>
                            <span style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                              <Link href={`/pay/${row.id}?chain=${appChain.id}`}>Pay page</Link>
                              {row.status === TagihStatus.Paid && <Link href={`/receipts/${row.id}?chain=${appChain.id}`}>Receipt</Link>}
                              {row.status === TagihStatus.Open && !expired && (
                                <button type="button" className="btn small ghost" disabled={busyId === row.id} onClick={() => onCancel(row)}>
                                  Cancel
                                </button>
                              )}
                              {row.status === TagihStatus.Paid && (
                                <button type="button" className="btn small ghost" disabled={busyId === row.id} onClick={() => onRefund(row)}>
                                  Refund
                                </button>
                              )}
                              {hasExplorer && (
                                <a href={addressUrl(tagihAddress)} target="_blank" rel="noreferrer">Contract</a>
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {rowError && (
              <div style={{ padding: "0 20px 16px" }}>
                <div className="notice bad" role="alert"><span>{rowError}</span></div>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
