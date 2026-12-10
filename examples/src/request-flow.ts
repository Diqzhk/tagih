/**
 * Tagih payment requests, end to end, the way the app uses them:
 *   1. MERCHANT creates a payer-bound request on chain (the quote).
 *   2. PAYER settles it the standard way (approve + pay, exact amount).
 *   3. MERCHANT creates a second, open request.
 *   4. PAYER signs an EIP-3009 authorization; a RELAYER submits it (gasless) —
 *      directly, or through the web app's /api/relay when RELAY_URL is set.
 * Every step is verified by reading the request back from the contract.
 *
 *   pnpm example request-flow
 *   RELAY_URL=http://localhost:3000 pnpm example request-flow   # gasless leg via the app backend
 *
 * Env: TAGIH_ADDRESS, MERCHANT_KEY, PAYER_KEY, RELAYER_KEY (defaults to MERCHANT_KEY),
 *      RPC_URL (defaults to Aevum), AMOUNT (default 2.5), AMOUNT2 (default 1.25).
 * On a local anvil chain the payer is topped up with MockUSD8.mint if short (local only:
 * the real tUSD8 has no public mint, so the script fails loudly there instead).
 */
import {
  createWalletClient,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  parseSignature,
  toHex,
  type Address,
  type Hash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumTestnet, authorizationWindow, checkoutTypedData, erc20Abi, tagihAbi, txUrl } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const tagih = requiredAddress("TAGIH_ADDRESS");
const merchant = privateKeyToAccount(requiredKey("MERCHANT_KEY"));
const payer = privateKeyToAccount(requiredKey("PAYER_KEY"));
const relayerKey = process.env.RELAYER_KEY ? requiredKey("RELAYER_KEY") : requiredKey("MERCHANT_KEY");
const relayUrl = process.env.RELAY_URL?.trim().replace(/\/$/, "");

const wallet = (account: ReturnType<typeof privateKeyToAccount>) =>
  createWalletClient({ account, chain, transport: http(rpcUrl) });
const merchantWallet = wallet(merchant);
const payerWallet = wallet(payer);
const relayerWallet = wallet(privateKeyToAccount(relayerKey));

const link = (hash: Hash) => (chain.id === aevumTestnet.id ? txUrl(hash) : hash);
const token = await client.readContract({ address: tagih, abi: tagihAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
const amount1 = parseUnits(process.env.AMOUNT ?? "2.5", decimals);
const amount2 = parseUnits(process.env.AMOUNT2 ?? "1.25", decimals);

async function balanceOf(who: Address) {
  return client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
}

async function send(label: string, w: ReturnType<typeof wallet>, call: Parameters<typeof w.writeContract>[0]) {
  const hash = await w.writeContract({ ...call, type: "legacy" } as typeof call);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted on chain (${hash})`);
  console.log(`  ${label}: ${link(hash)}`);
  return hash;
}

// The payer needs amount1 + amount2. On local chains MockUSD8 lets anyone mint; on
// Aevum the faucet is the only source, so a short balance there is a hard stop.
const payerBalance = await balanceOf(payer.address);
if (payerBalance < amount1 + amount2) {
  try {
    const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);
    const hash = await payerWallet.writeContract({
      address: token,
      abi: mintAbi,
      functionName: "mint",
      args: [payer.address, amount1 + amount2 - payerBalance],
      type: "legacy",
    });
    await client.waitForTransactionReceipt({ hash });
    console.log(`Topped the payer up with MockUSD8 (local chain only): ${link(hash)}`);
  } catch {
    throw new Error(
      `Payer ${payer.address} holds ${formatUnits(payerBalance, decimals)} tUSD8 but needs ${formatUnits(amount1 + amount2, decimals)}. Fund it from the faucet first.`,
    );
  }
}

const merchantBefore = await balanceOf(merchant.address);
console.log(`Tagih ${tagih} on chain ${chain.id}. Merchant ${merchant.address}, payer ${payer.address}.`);

// ---- 1 + 2: payer-bound request, standard payment ----
const id1 = keccak256(toHex(`tagih-e2e-std-${Date.now()}-${Math.random()}`));
const expiry = BigInt(Math.floor(Date.now() / 1000) + 24 * 3600);
console.log(`\nRequest 1 ${id1} — payer-bound, ${formatUnits(amount1, decimals)} tUSD8`);
await send("create", merchantWallet, {
  address: tagih,
  abi: tagihAbi,
  functionName: "createRequest",
  args: [id1, payer.address, amount1, expiry, "E2E invoice — standard payment"],
});
const allowance = await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [payer.address, tagih] });
if (allowance < amount1) {
  await send("approve", payerWallet, { address: token, abi: erc20Abi, functionName: "approve", args: [tagih, amount1] });
}
const payHash = await send("pay", payerWallet, { address: tagih, abi: tagihAbi, functionName: "pay", args: [id1, amount1] });
const after1 = await client.readContract({ address: tagih, abi: tagihAbi, functionName: "getRequest", args: [id1] });
if (Number(after1.status) !== 2 || after1.paidBy.toLowerCase() !== payer.address.toLowerCase()) {
  throw new Error(`Request 1 did not settle as expected (status ${after1.status}, paidBy ${after1.paidBy})`);
}
console.log(`  settled: status Paid, paidBy is the designated payer ✓`);

// ---- 3 + 4: open request, gasless payment ----
const id2 = keccak256(toHex(`tagih-e2e-gasless-${Date.now()}-${Math.random()}`));
console.log(`\nRequest 2 ${id2} — open, ${formatUnits(amount2, decimals)} tUSD8, gasless`);
await send("create", merchantWallet, {
  address: tagih,
  abi: tagihAbi,
  functionName: "createRequest",
  args: [id2, "0x0000000000000000000000000000000000000000", amount2, 0n, "E2E invoice — gasless payment"],
});
const nonce = await client.readContract({ address: tagih, abi: tagihAbi, functionName: "authorizationNonce", args: [id2] });
const { validAfter, validBefore } = authorizationWindow(600);
const signature = await payer.signTypedData(
  checkoutTypedData(chain.id, token, { from: payer.address, to: tagih, value: amount2, validAfter, validBefore, nonce }),
);
let gaslessHash: Hash;
if (relayUrl) {
  const res = await fetch(`${relayUrl}/api/relay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "request",
      chainId: chain.id,
      requestId: id2,
      from: payer.address,
      amount: amount2.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      signature,
    }),
  });
  const data = (await res.json()) as { hash?: Hash; error?: string };
  if (!res.ok || !data.hash) throw new Error(`The app relayer refused the payment: ${data.error ?? res.status}`);
  gaslessHash = data.hash;
  const receipt = await client.waitForTransactionReceipt({ hash: gaslessHash });
  if (receipt.status !== "success") throw new Error(`Relayer transaction reverted (${gaslessHash})`);
  console.log(`  payWithAuthorization (via ${relayUrl}/api/relay): ${link(gaslessHash)}`);
} else {
  const { v, r, s, yParity } = parseSignature(signature);
  gaslessHash = await send("payWithAuthorization", relayerWallet, {
    address: tagih,
    abi: tagihAbi,
    functionName: "payWithAuthorization",
    args: [id2, payer.address, amount2, validAfter, validBefore, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
  });
}
const after2 = await client.readContract({ address: tagih, abi: tagihAbi, functionName: "getRequest", args: [id2] });
if (Number(after2.status) !== 2 || after2.paidBy.toLowerCase() !== payer.address.toLowerCase()) {
  throw new Error(`Request 2 did not settle as expected (status ${after2.status}, paidBy ${after2.paidBy})`);
}
console.log(`  settled: status Paid, paidBy is the signer (who never sent a transaction) ✓`);

const merchantAfter = await balanceOf(merchant.address);
const gained = merchantAfter - merchantBefore;
if (gained !== amount1 + amount2) {
  throw new Error(`Merchant gained ${formatUnits(gained, decimals)}, expected ${formatUnits(amount1 + amount2, decimals)}`);
}
console.log(`\nMerchant received exactly ${formatUnits(gained, decimals)} tUSD8 across both requests ✓`);
console.log(`Request 1: ${id1} (pay tx ${payHash})`);
console.log(`Request 2: ${id2} (pay tx ${gaslessHash})`);
