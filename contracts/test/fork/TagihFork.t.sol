// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Tagih} from "../../src/Tagih.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs Tagih against the REAL tUSD8 on a local fork of Aevum testnet. No funds needed:
///         `deal` writes a balance into the fork only.
///         Run with: make test-fork   (or: forge test --match-path 'test/fork/*' --fork-url aevum)
contract TagihForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    bytes32 constant REQ = keccak256("fork-invoice-1042");
    uint256 constant AMOUNT = 25e6; // 25 tUSD8

    function test_realTusd8_createAndPay() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        address merchant = makeAddr("merchant");
        address buyer = makeAddr("buyer");
        Tagih tagih = new Tagih(TUSD8);
        deal(address(TUSD8), buyer, 100e6);

        vm.prank(merchant);
        tagih.createRequest(REQ, buyer, AMOUNT, 0, "Invoice #1042 - logo design");

        vm.startPrank(buyer);
        TUSD8.approve(address(tagih), AMOUNT);
        tagih.pay(REQ, AMOUNT);
        vm.stopPrank();

        assertEq(TUSD8.balanceOf(merchant), AMOUNT);
        assertEq(TUSD8.balanceOf(buyer), 100e6 - AMOUNT);
        assertEq(uint256(tagih.statusOf(REQ)), uint256(Tagih.Status.Paid));
    }

    function test_realTusd8_dustPaymentReverts() public {
        address merchant = makeAddr("merchant");
        address buyer = makeAddr("buyer");
        Tagih tagih = new Tagih(TUSD8);
        deal(address(TUSD8), buyer, 100e6);

        vm.prank(merchant);
        tagih.createRequest(REQ, buyer, AMOUNT, 0, "Invoice #1042");

        vm.startPrank(buyer);
        TUSD8.approve(address(tagih), 1);
        vm.expectRevert(abi.encodeWithSelector(Tagih.WrongAmount.selector, REQ, AMOUNT, uint256(1)));
        tagih.pay(REQ, 1);
        vm.stopPrank();
    }

    function test_realTusd8_payWithAuthorization() public {
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        Tagih tagih = new Tagih(TUSD8);
        deal(address(TUSD8), buyer, 100e6);

        vm.prank(merchant);
        tagih.createRequest(REQ, buyer, AMOUNT, 0, "Invoice #1042 - logo design");

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(tagih),
            value: AMOUNT,
            validAfter: 0,
            validBefore: deadline,
            nonce: tagih.authorizationNonce(REQ)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        tagih.payWithAuthorization(REQ, buyer, AMOUNT, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), AMOUNT);
        assertTrue(TUSD8.authorizationState(buyer, tagih.authorizationNonce(REQ)));
        assertEq(tagih.getRequest(REQ).paidBy, buyer);
    }
}
