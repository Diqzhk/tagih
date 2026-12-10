# Tagih — Payment Requests & Invoices on Aevum

**Tagih** (Indonesian: *"bill / collect"*) turns a payment link into an **on-chain quote**.
A merchant creates a payment request on chain — an exact amount, an optional designated
payer, an optional expiry, and a short memo — and the request can only be settled by paying
**exactly that amount**: never more, never less, never by the wrong account.

Built for the **Aevum Builder Challenge #1** (DoraHacks × QDay) on top of the official
[`qday-io/aevum-starter-kit`](https://github.com/qday-io/aevum-starter-kit) (MIT, © PQA Labs).
The starter kit's `Checkout.pay()` accepts *any amount from anyone* and marks an order paid —
the kit README itself flags this as the thing a production version must fix. Tagih fixes it
in the contract, not just in the UI.

## Why

Payment links are usually trusted-server state: the payer hopes the amount on screen is the
amount the merchant meant. Tagih moves the quote into the contract:

- `pay()` **reverts** unless the amount equals the quote exactly (`WrongAmount`) and the
  caller is the designated payer when one is set (`WrongPayer`). Dust and overpayments are
  rejected, not silently accepted.
- The **gasless EIP-3009 flow** is bound the same way: the authorization nonce is
  `keccak256(contract, requestId)`, and the relayer re-reads the request from the contract
  and refuses anything that doesn't match the on-chain quote (open, unexpired, right payer,
  exact amount) before simulating. The relayer cannot redirect or resize a payment.
- **Refunds are honest**: the contract never custodies funds (payments go straight to the
  merchant), so a refund pulls from the merchant with their explicit approval — no approval,
  no refund, and the test suite proves it.

## Features

- **On-chain payment requests** — exact amount, optional designated payer, optional expiry,
  memo (≤ 128 bytes). Anyone can issue requests; there is no fixed merchant.
- **Two payment modes** — Standard (approve exact amount → `pay`) and Gasless (sign an
  EIP-3009 authorization; a relayer submits `payWithAuthorization` and pays the gas).
- **Full lifecycle** — `createRequest → pay / payWithAuthorization → cancel` (merchant, while
  open) `→ refund` (merchant, after payment). Statuses: `None / Open / Paid / Cancelled /
  Refunded`. Events: `RequestCreated`, `RequestPaid`, `RequestCancelled`, `RequestRefunded`.
- **Merchant web app** — create requests, share payment links, manage "My requests" read
  from chain (with cancel / refund actions).
- **Payer page with guards** — shows the quote from the contract and blocks wrong payer,
  insufficient balance, expired or already-settled requests before any transaction is sent.
- **Verifiable receipts** — the receipt page checks the `?tx=` hash really emitted
  `RequestPaid` for that request before showing "settled".
- **Activity feed** — the full request lifecycle (Created / Paid / Cancelled / Refunded)
  read from chain logs.
- **CLI end-to-end** — `examples/src/request-flow.ts` runs the whole flow (create → standard
  pay → create → gasless pay) and verifies every step against chain state and exact balance
  deltas.

## Deployed contract (Aevum testnet)

| | |
|---|---|
| Contract | `0xD17646DB4A304CF53758D0e84DF4c105F1b539df` |
| Network | QDay Aevum testnet — chain ID **44005**, RPC `https://rpc-test.qday.info` (EVM Shanghai) |
| Explorer | https://explorer-test.qday.info/address/0xD17646DB4A304CF53758D0e84DF4c105F1b539df |
| Deploy tx | `0xe31625942217785fbdaa3ec953f82a68f522ec3cfa717dcd26033da1529ef664` (block 5172251) |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-2612 + EIP-3009) |

The request flow has run end-to-end on testnet multiple times — standard and gasless,
directly and through the web app's `/api/relay` — with all requests settling as Paid and the
merchant receiving the exact quoted amounts. (Explorer contract verification is unavailable
on this chain, so this repo is the source of record for the deployed contract.)

## Repository layout

```
contracts/   Foundry project — src/Tagih.sol, tests (unit + fork), deploy script
packages/    @aevum TypeScript package — ABIs (incl. tagihAbi), chain config, log reader
web/         Next.js app — /requests, /pay/[id], /receipts/[orderId], /activity, /api/relay
examples/    CLI examples — request-flow.ts runs the full Tagih flow end-to-end
tools/       Shanghai opcode checker used by `make check`
docs/        The original starter-kit README (starter-kit-readme.md)
```

`contracts/lib/` holds the Solidity libraries (forge-std, OpenZeppelin Contracts). They
are **not** committed to this repo — fetch them at the pinned versions before building;
see [`contracts/lib/README.md`](contracts/lib/README.md) for the exact versions and
commands.

## Run locally

Prerequisites: Node ≥ 22, [pnpm](https://pnpm.io) 10, [Foundry](https://book.getfoundry.sh).

```bash
pnpm install

# Fetch the pinned Solidity libraries into contracts/lib (not committed — see contracts/lib/README.md)
git clone https://github.com/foundry-rs/forge-std contracts/lib/forge-std
git -C contracts/lib/forge-std checkout v1.9.6
git clone https://github.com/OpenZeppelin/openzeppelin-contracts contracts/lib/openzeppelin-contracts
git -C contracts/lib/openzeppelin-contracts checkout v5.1.0

# Full test suite: forge build + Shanghai opcode check + unit + fork tests + typecheck
make check

# Local chain demo (no funding needed)
make anvil                 # terminal 1 — local chain (31337) with Aevum's EVM rules
make deploy-local          # Checkout + MockUSD8
cd contracts && DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  TOKEN_ADDRESS=<MockUSD8 from deploy-local> \
  forge script script/DeployTagih.s.sol --rpc-url http://127.0.0.1:8545 --broadcast

# Web app — copy web/.env.example to web/.env.local and fill in the addresses
# (NEXT_PUBLIC_NETWORKS=local, NEXT_PUBLIC_TAGIH_LOCAL, RELAYER_PRIVATE_KEY, …)
pnpm --filter web build && pnpm --filter web start   # http://localhost:3000
```

To run the app against the **live testnet deployment** instead, set in `web/.env.local`:

```
NEXT_PUBLIC_NETWORKS=aevum
NEXT_PUBLIC_TAGIH_AEVUM=0xD17646DB4A304CF53758D0e84DF4c105F1b539df
NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=5172251
RELAYER_PRIVATE_KEY=<a funded testnet relayer key>   # server-side only, for gasless relay
```

## Tests

Verified with `make check` (forge build + Shanghai opcode check + unit + fork + typecheck):

| Suite | Coverage |
|---|---|
| Tagih unit tests (`contracts/test/Tagih.t.sol`) | create/duplicate/zero-amount/past-expiry/long-memo guards; exact pay; dust + overpay revert `WrongAmount`; wrong payer reverts; open request payable by anyone; expiry boundary (at expiry OK, +1s reverts); unknown/double pay; gasless relay incl. amount-bound, request-bound (nonce), wrong-payer, expired, no-replay; cancel rules; refund incl. revert without merchant approval; fuzz exact-amount |
| Kit unit tests (Checkout) | The starter kit's original suite, unchanged |
| Tagih fork tests (`contracts/test/fork/TagihFork.t.sol`) | create + pay, dust reverts, gasless — against the real tUSD8 on a local fork of Aevum |
| Kit fork tests (Checkout) | Against the real tUSD8 |
| Typecheck + production build | web + examples typecheck; Next.js production build passes |

## License

MIT — same as the starter kit. See `LICENSE` and `NOTICE.md`. The Tagih additions are by
[@diqzhk](https://github.com/Diqzhk).
