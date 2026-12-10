// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
///         (Same interface the starter kit's Checkout uses.)
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title Tagih — payment requests & invoices in tUSD8 on Aevum
/// @notice A merchant creates a payment request (a quote) on chain: an exact amount, an
///         optional designated payer, and an optional expiry. The request can only be
///         settled by paying that exact amount — never more, never less, never by the
///         wrong account. That is the fix for the starter kit Checkout's known flaw
///         ("anyone can pay any order, with any amount", so `pay(orderId, 1)` could mark
///         an order as paid for a dust amount): here the quote lives in the contract,
///         not in the app, so the contract itself enforces it.
///
/// @dev Two ways to pay, like the kit's Checkout:
///      1. `pay`: the payer approves this contract, then calls `pay` (two transactions,
///         payer pays gas).
///      2. `payWithAuthorization`: the payer signs an EIP-3009 message off-chain and
///         anyone (a relayer, the merchant) submits it. The payer needs no native gas.
///      The signed nonce must be `authorizationNonce(requestId)`, which ties the
///      signature to this one request, and `receiveWithAuthorization` means only this
///      contract can pull the funds, so the signature can't be front-run into a plain
///      transfer.
///
///      A merchant can cancel an open request, and refund a paid one (the merchant
///      approves this contract for the refund amount first, like any ERC-20 pull).
contract Tagih {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open,
        Paid,
        Cancelled,
        Refunded
    }

    struct Request {
        address merchant;
        /// @notice Who must pay. address(0) means anyone may pay.
        address payer;
        uint256 amount;
        uint64 createdAt;
        /// @notice Last second the request can be paid. 0 means it never expires.
        uint64 expiresAt;
        Status status;
        address paidBy;
        uint64 paidAt;
        /// @notice Short label the merchant chose ("Invoice #1042 — logo design").
        string memo;
    }

    uint256 internal constant MAX_MEMO_BYTES = 128;

    IERC20 public immutable token;

    mapping(bytes32 id => Request) private _requests;

    event RequestCreated(
        bytes32 indexed id, address indexed merchant, address indexed payer, uint256 amount, uint64 expiresAt, string memo
    );
    event RequestPaid(bytes32 indexed id, address indexed payer, uint256 amount);
    event RequestCancelled(bytes32 indexed id);
    event RequestRefunded(bytes32 indexed id, address indexed payer, uint256 amount);

    error RequestExists(bytes32 id);
    error RequestNotFound(bytes32 id);
    error NotMerchant(bytes32 id);
    error NotOpen(bytes32 id);
    error NotPaid(bytes32 id);
    error WrongPayer(bytes32 id, address expected, address actual);
    error WrongAmount(bytes32 id, uint256 expected, uint256 actual);
    error RequestExpired(bytes32 id);
    error InvalidExpiry(uint64 expiresAt);
    error MemoTooLong(uint256 length);
    error ZeroAmount();
    error ZeroAddress();

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Create a payment request. `msg.sender` becomes the merchant who gets paid.
    /// @param id Unguessable request id (the app uses random 32 bytes, like the kit's order ids).
    /// @param payer Who must pay, or address(0) to let anyone pay.
    /// @param expiresAt Unix time after which payment reverts, or 0 for no expiry.
    function createRequest(bytes32 id, address payer, uint256 amount, uint64 expiresAt, string calldata memo)
        external
        returns (bytes32)
    {
        if (amount == 0) revert ZeroAmount();
        if (_requests[id].status != Status.None) revert RequestExists(id);
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvalidExpiry(expiresAt);
        if (bytes(memo).length > MAX_MEMO_BYTES) revert MemoTooLong(bytes(memo).length);

        _requests[id] = Request({
            merchant: msg.sender,
            payer: payer,
            amount: amount,
            createdAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            status: Status.Open,
            paidBy: address(0),
            paidAt: 0,
            memo: memo
        });
        emit RequestCreated(id, msg.sender, payer, amount, expiresAt, memo);
        return id;
    }

    /// @notice Pay request `id` with tokens you have approved to this contract.
    /// @dev `amount` must equal the quoted amount exactly. It is a parameter (rather than
    ///      read from storage) so the payer's wallet shows and signs the exact figure,
    ///      and a stale app quote fails loudly with WrongAmount instead of paying wrong.
    function pay(bytes32 id, uint256 amount) external {
        address merchant = _checkPayable(id, msg.sender, amount);
        _settle(id, msg.sender);
        token.safeTransferFrom(msg.sender, merchant, amount);
    }

    /// @notice Pay request `id` with an EIP-3009 `ReceiveWithAuthorization` signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(id)`. `to` in the signed message
    ///      must be this contract.
    function payWithAuthorization(
        bytes32 id,
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        address merchant = _checkPayable(id, from, amount);
        _settle(id, from);
        bytes32 nonce = authorizationNonce(id);
        IERC3009(address(token)).receiveWithAuthorization(from, address(this), amount, validAfter, validBefore, nonce, v, r, s);
        token.safeTransfer(merchant, amount);
    }

    /// @notice Cancel an open request. Only its merchant, only while it is open.
    function cancel(bytes32 id) external {
        Request storage req = _mustExist(id);
        if (msg.sender != req.merchant) revert NotMerchant(id);
        if (req.status != Status.Open) revert NotOpen(id);
        req.status = Status.Cancelled;
        emit RequestCancelled(id);
    }

    /// @notice Refund a paid request: the full amount goes back to whoever paid it.
    /// @dev Only the merchant, only while Paid. The merchant must first `approve` this
    ///      contract for the request amount on the token, like any ERC-20 pull payment.
    function refund(bytes32 id) external {
        Request storage req = _mustExist(id);
        if (msg.sender != req.merchant) revert NotMerchant(id);
        if (req.status != Status.Paid) revert NotPaid(id);
        req.status = Status.Refunded;
        emit RequestRefunded(id, req.paidBy, req.amount);
        token.safeTransferFrom(req.merchant, req.paidBy, req.amount);
    }

    /// @notice The EIP-3009 nonce a payer must sign to pay `id` through this contract.
    function authorizationNonce(bytes32 id) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), id));
    }

    function getRequest(bytes32 id) external view returns (Request memory) {
        return _requests[id];
    }

    function statusOf(bytes32 id) external view returns (Status) {
        return _requests[id].status;
    }

    /// @notice True if `payer` could settle `id` right now (open, unexpired, right payer).
    function isPayableBy(bytes32 id, address payer) external view returns (bool) {
        Request storage req = _requests[id];
        if (req.status != Status.Open) return false;
        if (req.expiresAt != 0 && block.timestamp > req.expiresAt) return false;
        if (req.payer != address(0) && req.payer != payer) return false;
        return true;
    }

    function _mustExist(bytes32 id) internal view returns (Request storage req) {
        req = _requests[id];
        if (req.status == Status.None) revert RequestNotFound(id);
    }

    /// @dev Every rule a payment must pass, in one place, shared by both payment modes:
    ///      the request exists, is open, has not expired, the payer is the designated
    ///      payer (if any), and the amount is the quoted amount — exactly.
    ///      Returns the merchant to pay (read out of storage so callers don't have to
    ///      hold a storage pointer across the token calls).
    function _checkPayable(bytes32 id, address payer, uint256 amount) internal view returns (address merchant) {
        Request storage req = _mustExist(id);
        if (req.status != Status.Open) revert NotOpen(id);
        if (req.expiresAt != 0 && block.timestamp > req.expiresAt) revert RequestExpired(id);
        if (req.payer != address(0) && req.payer != payer) revert WrongPayer(id, req.payer, payer);
        if (amount != req.amount) revert WrongAmount(id, req.amount, amount);
        return req.merchant;
    }

    function _settle(bytes32 id, address payer) internal {
        Request storage req = _requests[id];
        req.status = Status.Paid;
        req.paidBy = payer;
        req.paidAt = uint64(block.timestamp);
        emit RequestPaid(id, payer, req.amount);
    }
}
