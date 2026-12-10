import { parseAbi, type Address } from "viem";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2) with 6 decimals, EIP-2612 and EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** EIP-712 domain of tUSD8. MockUSD8 (local) uses the same name and version. */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

/** ABI of contracts/src/Checkout.sol. */
export const checkoutAbi = parseAbi([
  "function token() view returns (address)",
  "function merchant() view returns (address)",
  "function pay(bytes32 orderId, uint256 amount)",
  "function payWithAuthorization(bytes32 orderId, address from, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 orderId) view returns (bytes32)",
  "function isPaid(bytes32 orderId) view returns (bool)",
  "function paymentOf(bytes32 orderId) view returns ((address payer, uint64 paidAt, uint256 amount))",
  "event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount)",
  "error AlreadyPaid(bytes32 orderId)",
  "error ZeroAmount()",
  "error ZeroAddress()",
]);

/**
 * ABI of contracts/src/Tagih.sol — the payment-request product built on this kit.
 * A merchant issues a quote on chain (exact amount, optional designated payer, optional
 * expiry); the contract itself refuses any payment that doesn't match it exactly.
 */
export const tagihAbi = parseAbi([
  "function token() view returns (address)",
  "function createRequest(bytes32 id, address payer, uint256 amount, uint64 expiresAt, string memo) returns (bytes32)",
  "function pay(bytes32 id, uint256 amount)",
  "function payWithAuthorization(bytes32 id, address from, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function cancel(bytes32 id)",
  "function refund(bytes32 id)",
  "function authorizationNonce(bytes32 id) view returns (bytes32)",
  "function getRequest(bytes32 id) view returns ((address merchant, address payer, uint256 amount, uint64 createdAt, uint64 expiresAt, uint8 status, address paidBy, uint64 paidAt, string memo))",
  "function statusOf(bytes32 id) view returns (uint8)",
  "function isPayableBy(bytes32 id, address payer) view returns (bool)",
  "event RequestCreated(bytes32 indexed id, address indexed merchant, address indexed payer, uint256 amount, uint64 expiresAt, string memo)",
  "event RequestPaid(bytes32 indexed id, address indexed payer, uint256 amount)",
  "event RequestCancelled(bytes32 indexed id)",
  "event RequestRefunded(bytes32 indexed id, address indexed payer, uint256 amount)",
  "error RequestExists(bytes32 id)",
  "error RequestNotFound(bytes32 id)",
  "error NotMerchant(bytes32 id)",
  "error NotOpen(bytes32 id)",
  "error NotPaid(bytes32 id)",
  "error WrongPayer(bytes32 id, address expected, address actual)",
  "error WrongAmount(bytes32 id, uint256 expected, uint256 actual)",
  "error RequestExpired(bytes32 id)",
  "error InvalidExpiry(uint64 expiresAt)",
  "error MemoTooLong(uint256 length)",
  "error ZeroAmount()",
  "error ZeroAddress()",
]);

/** Tagih request lifecycle, mirroring the contract's Status enum. */
export const TagihStatus = {
  None: 0,
  Open: 1,
  Paid: 2,
  Cancelled: 3,
  Refunded: 4,
} as const;

export const TAGIH_STATUS_LABELS = ["Unknown", "Open", "Paid", "Cancelled", "Refunded"] as const;
