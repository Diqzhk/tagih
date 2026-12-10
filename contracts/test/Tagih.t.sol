// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Tagih} from "../src/Tagih.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract TagihTest is Test {
    MockUSD8 token;
    Tagih tagih;
    address merchant = makeAddr("merchant");
    address otherMerchant = makeAddr("otherMerchant");
    address payer;
    uint256 payerKey;
    address stranger = makeAddr("stranger");
    address relayer = makeAddr("relayer");

    bytes32 constant REQ = keccak256("invoice-1042");
    uint256 constant AMOUNT = 25e6; // 25 tUSD8
    string constant MEMO = "Invoice #1042 - logo design";

    function setUp() public {
        (payer, payerKey) = makeAddrAndKey("payer");
        token = new MockUSD8();
        tagih = new Tagih(IERC20(address(token)));
        token.mint(payer, 1_000e6);
        token.mint(stranger, 1_000e6);
        token.mint(merchant, 100e6);
    }

    function _create(address forPayer, uint256 amount, uint64 expiresAt) internal returns (bytes32) {
        vm.prank(merchant);
        return tagih.createRequest(REQ, forPayer, amount, expiresAt, MEMO);
    }

    function _sign(bytes32 id, address from, uint256 pk, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: address(tagih),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: tagih.authorizationNonce(id)
        });
        return Signing.signReceive(vm, pk, token.DOMAIN_SEPARATOR(), a);
    }

    // ---------- createRequest ----------

    function test_create_storesQuoteAndEmits() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.expectEmit(true, true, true, true, address(tagih));
        emit Tagih.RequestCreated(REQ, merchant, payer, AMOUNT, expiry, MEMO);
        _create(payer, AMOUNT, expiry);

        Tagih.Request memory r = tagih.getRequest(REQ);
        assertEq(r.merchant, merchant);
        assertEq(r.payer, payer);
        assertEq(r.amount, AMOUNT);
        assertEq(r.createdAt, uint64(block.timestamp));
        assertEq(r.expiresAt, expiry);
        assertEq(uint256(r.status), uint256(Tagih.Status.Open));
        assertEq(r.memo, MEMO);
        assertTrue(tagih.isPayableBy(REQ, payer));
        assertFalse(tagih.isPayableBy(REQ, stranger));
    }

    function test_create_openRequest_anyoneCanPay() public {
        _create(address(0), AMOUNT, 0);
        assertTrue(tagih.isPayableBy(REQ, stranger));
        assertTrue(tagih.isPayableBy(REQ, payer));
    }

    function test_create_revertsOnDuplicateId() public {
        _create(payer, AMOUNT, 0);
        vm.prank(otherMerchant);
        vm.expectRevert(abi.encodeWithSelector(Tagih.RequestExists.selector, REQ));
        tagih.createRequest(REQ, payer, AMOUNT, 0, MEMO);
    }

    function test_create_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(Tagih.ZeroAmount.selector);
        tagih.createRequest(REQ, payer, 0, 0, MEMO);
    }

    function test_create_revertsOnPastExpiry() public {
        vm.warp(1_000);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Tagih.InvalidExpiry.selector, uint64(999)));
        tagih.createRequest(REQ, payer, AMOUNT, 999, MEMO);
    }

    function test_create_revertsOnLongMemo() public {
        string memory longMemo = new string(129);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Tagih.MemoTooLong.selector, uint256(129)));
        tagih.createRequest(REQ, payer, AMOUNT, 0, longMemo);
    }

    function test_constructor_revertsOnZeroToken() public {
        vm.expectRevert(Tagih.ZeroAddress.selector);
        new Tagih(IERC20(address(0)));
    }

    // ---------- pay (approve + call) ----------

    function test_pay_exactAmount_settlesAndPaysMerchant() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        vm.expectEmit(true, true, false, true, address(tagih));
        emit Tagih.RequestPaid(REQ, payer, AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), 100e6 + AMOUNT);
        assertEq(token.balanceOf(address(tagih)), 0);
        Tagih.Request memory r = tagih.getRequest(REQ);
        assertEq(uint256(r.status), uint256(Tagih.Status.Paid));
        assertEq(r.paidBy, payer);
        assertEq(r.paidAt, uint64(block.timestamp));
        assertFalse(tagih.isPayableBy(REQ, payer));
    }

    /// The kit flaw, fixed: a dust payment must not settle the request.
    function test_pay_revertsOnDustAmount() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), 1);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongAmount.selector, REQ, AMOUNT, uint256(1)));
        tagih.pay(REQ, 1);
        vm.stopPrank();
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Open));
    }

    function test_pay_revertsOnOverpayment() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT + 1);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongAmount.selector, REQ, AMOUNT, AMOUNT + 1));
        tagih.pay(REQ, AMOUNT + 1);
        vm.stopPrank();
    }

    function test_pay_revertsForWrongPayer() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(stranger);
        token.approve(address(tagih), AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongPayer.selector, REQ, payer, stranger));
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
    }

    function test_pay_openRequest_strangerCanPay() public {
        _create(address(0), AMOUNT, 0);
        vm.startPrank(stranger);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        assertEq(tagih.getRequest(REQ).paidBy, stranger);
    }

    function test_pay_revertsAfterExpiry() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        _create(payer, AMOUNT, expiry);
        vm.warp(expiry + 1);
        assertFalse(tagih.isPayableBy(REQ, payer));
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(Tagih.RequestExpired.selector, REQ));
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
    }

    function test_pay_atExpirySecond_stillWorks() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        _create(payer, AMOUNT, expiry);
        vm.warp(expiry);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Paid));
    }

    function test_pay_revertsOnUnknownRequest() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(Tagih.RequestNotFound.selector, REQ));
        tagih.pay(REQ, AMOUNT);
    }

    function test_pay_revertsOnSecondPayment() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), 2 * AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotOpen.selector, REQ));
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
    }

    function test_pay_revertsWithoutApproval() public {
        _create(payer, AMOUNT, 0);
        vm.prank(payer);
        vm.expectRevert();
        tagih.pay(REQ, AMOUNT);
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Open));
    }

    // ---------- payWithAuthorization (EIP-3009, gasless for the payer) ----------

    function test_payWithAuthorization_relayerSubmits() public {
        _create(payer, AMOUNT, 0);
        uint256 validBefore = block.timestamp + 600;
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, payer, payerKey, AMOUNT, validBefore);
        uint256 payerBefore = token.balanceOf(payer);

        vm.prank(relayer);
        tagih.payWithAuthorization(REQ, payer, AMOUNT, 0, validBefore, v, r, s);

        assertEq(token.balanceOf(merchant), 100e6 + AMOUNT);
        assertEq(token.balanceOf(payer), payerBefore - AMOUNT);
        assertEq(token.balanceOf(address(tagih)), 0);
        assertEq(tagih.getRequest(REQ).paidBy, payer);
    }

    function test_payWithAuthorization_revertsOnWrongAmount() public {
        _create(payer, AMOUNT, 0);
        // Payer signs for the full amount, but the submitter tries to settle for less.
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, payer, payerKey, AMOUNT, block.timestamp + 600);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongAmount.selector, REQ, AMOUNT, AMOUNT - 1));
        tagih.payWithAuthorization(REQ, payer, AMOUNT - 1, 0, block.timestamp + 600, v, r, s);
    }

    function test_payWithAuthorization_signatureIsBoundToRequest() public {
        _create(payer, AMOUNT, 0);
        bytes32 other = keccak256("invoice-9999");
        vm.prank(merchant);
        tagih.createRequest(other, payer, AMOUNT, 0, MEMO);
        // Signature made for REQ (its nonce) must not settle `other`.
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, payer, payerKey, AMOUNT, block.timestamp + 600);
        vm.prank(relayer);
        vm.expectRevert();
        tagih.payWithAuthorization(other, payer, AMOUNT, 0, block.timestamp + 600, v, r, s);
    }

    function test_payWithAuthorization_revertsForWrongPayer() public {
        _create(payer, AMOUNT, 0);
        // Stranger signs a perfectly valid authorization for themselves; the request
        // is bound to `payer`, so the contract must refuse it before touching the token.
        (, uint256 strangerKey) = makeAddrAndKey("stranger");
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, stranger, strangerKey, AMOUNT, block.timestamp + 600);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongPayer.selector, REQ, payer, stranger));
        tagih.payWithAuthorization(REQ, stranger, AMOUNT, 0, block.timestamp + 600, v, r, s);
    }

    function test_payWithAuthorization_revertsWhenExpired() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        _create(payer, AMOUNT, expiry);
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, payer, payerKey, AMOUNT, block.timestamp + 2 hours);
        vm.warp(expiry + 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Tagih.RequestExpired.selector, REQ));
        tagih.payWithAuthorization(REQ, payer, AMOUNT, 0, block.timestamp + 2 hours, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        _create(payer, AMOUNT, 0);
        (uint8 v, bytes32 r, bytes32 s) = _sign(REQ, payer, payerKey, AMOUNT, block.timestamp + 600);
        vm.startPrank(relayer);
        tagih.payWithAuthorization(REQ, payer, AMOUNT, 0, block.timestamp + 600, v, r, s);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotOpen.selector, REQ));
        tagih.payWithAuthorization(REQ, payer, AMOUNT, 0, block.timestamp + 600, v, r, s);
        vm.stopPrank();
    }

    // ---------- cancel ----------

    function test_cancel_byMerchant_thenPayReverts() public {
        _create(payer, AMOUNT, 0);
        vm.expectEmit(true, false, false, true, address(tagih));
        emit Tagih.RequestCancelled(REQ);
        vm.prank(merchant);
        tagih.cancel(REQ);
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Cancelled));

        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotOpen.selector, REQ));
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
    }

    function test_cancel_revertsForNonMerchant() public {
        _create(payer, AMOUNT, 0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotMerchant.selector, REQ));
        tagih.cancel(REQ);
    }

    function test_cancel_revertsAfterPaid() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotOpen.selector, REQ));
        tagih.cancel(REQ);
    }

    // ---------- refund ----------

    function test_refund_returnsFundsToPayer() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        uint256 payerBefore = token.balanceOf(payer);

        vm.startPrank(merchant);
        token.approve(address(tagih), AMOUNT);
        vm.expectEmit(true, true, false, true, address(tagih));
        emit Tagih.RequestRefunded(REQ, payer, AMOUNT);
        tagih.refund(REQ);
        vm.stopPrank();

        assertEq(token.balanceOf(payer), payerBefore + AMOUNT);
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Refunded));
    }

    function test_refund_revertsForNonMerchant() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotMerchant.selector, REQ));
        tagih.refund(REQ);
    }

    function test_refund_revertsWhenNotPaid() public {
        _create(payer, AMOUNT, 0);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Tagih.NotPaid.selector, REQ));
        tagih.refund(REQ);
    }

    function test_refund_revertsWithoutMerchantApproval() public {
        _create(payer, AMOUNT, 0);
        vm.startPrank(payer);
        token.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();
        vm.prank(merchant);
        vm.expectRevert();
        tagih.refund(REQ);
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Paid));
    }

    // ---------- fuzz ----------

    function testFuzz_pay_exactAmount(uint256 amount) public {
        amount = bound(amount, 1, 1_000e6); // payer is minted 1,000 tUSD8 in setUp
        bytes32 id = keccak256(abi.encode("fuzz", amount));
        vm.prank(merchant);
        tagih.createRequest(id, payer, amount, 0, MEMO);
        vm.startPrank(payer);
        token.approve(address(tagih), amount);
        tagih.pay(id, amount);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), 100e6 + amount);
    }
}
