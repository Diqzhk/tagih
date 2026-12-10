import { isAddress, keccak256, toHex, type Address, type Hex } from "viem";

/**
 * Tagih payment requests.
 *
 * The quote itself — amount, designated payer, expiry, merchant — lives in the Tagih
 * contract, not here. This module only keeps the *link*: a request is shared as
 * `/pay/<id>?chain=<chainId>` (plus the merchant's local list of ids they created, so
 * the Requests page can find them again). Anyone with the link can open the pay page;
 * the page reads every term of the quote from the chain, so a tampered link can change
 * nothing that matters.
 */

export function newRequestId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

/** Short, human-friendly label for a bytes32 request id. */
export function requestLabel(id: Hex): string {
  return `#${id.slice(2, 6).toUpperCase()}-${id.slice(-4).toUpperCase()}`;
}

export function isRequestId(value: string): value is Hex {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** The shareable payment link for a request. `origin` is window.location.origin in the browser. */
export function paymentLink(origin: string, id: Hex, chainId: number): string {
  return `${origin}/pay/${id}?chain=${chainId}`;
}

// ---- the merchant's local list (ids only; all data is re-read from the chain) ----

const STORAGE_PREFIX = "tagih:requests:";

function storageKey(chainId: number, merchant: Address): string {
  return `${STORAGE_PREFIX}${chainId}:${merchant.toLowerCase()}`;
}

/** Ids of requests this browser created for `merchant` on `chainId`, newest first. */
export function loadMyRequestIds(chainId: number, merchant: Address): Hex[] {
  try {
    const raw = localStorage.getItem(storageKey(chainId, merchant));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is Hex => typeof v === "string" && isRequestId(v));
  } catch {
    return [];
  }
}

export function rememberRequestId(chainId: number, merchant: Address, id: Hex): void {
  try {
    const ids = loadMyRequestIds(chainId, merchant).filter((x) => x.toLowerCase() !== id.toLowerCase());
    ids.unshift(id);
    localStorage.setItem(storageKey(chainId, merchant), JSON.stringify(ids.slice(0, 100)));
  } catch {
    // Storage can be blocked (private mode). The link still works; the list just won't persist.
  }
}

/** Parse a payer address the merchant typed. Empty means "anyone can pay". */
export function parsePayerInput(value: string): { payer: Address | null } | { error: string } {
  const v = value.trim();
  if (!v) return { payer: null };
  if (!isAddress(v)) return { error: "That doesn't look like an address. Leave it empty to let anyone pay." };
  return { payer: v as Address };
}
