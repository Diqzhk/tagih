// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Tagih} from "../src/Tagih.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys Tagih (payment requests).
///   - Aevum testnet and `make fork`: uses the real tUSD8.
///   - `make anvil` (chain 31337) only: deploys MockUSD8 first and mints 1,000 to the deployer.
///   - The deployer key comes from the DEPLOYER_KEY env var, so it never appears in
///     shell history or the process list. Use a TEST wallet only.
///   - TOKEN_ADDRESS (optional env) forces an existing token instead of tUSD8/MockUSD8 —
///     handy on a local chain where Checkout already deployed a MockUSD8 to share.
///
///   DEPLOYER_KEY=0x... forge script script/DeployTagih.s.sol --rpc-url aevum --broadcast --legacy
contract DeployTagih is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;

    function run() external returns (Tagih tagih, address token) {
        uint256 deployerKey = vm.envUint("DEPLOYER_KEY");
        vm.startBroadcast(deployerKey);
        address deployer = vm.addr(deployerKey);

        address forcedToken = vm.envOr("TOKEN_ADDRESS", address(0));
        if (forcedToken != address(0)) {
            require(forcedToken.code.length > 0, "TOKEN_ADDRESS has no code on this chain.");
            token = forcedToken;
        } else if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(block.chainid == ANVIL_CHAIN, "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005).");
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        tagih = new Tagih(IERC20(token));
        vm.stopBroadcast();

        console.log("chainId  ", block.chainid);
        console.log("token    ", token);
        console.log("deployer ", deployer);
        console.log("Tagih    ", address(tagih));
    }
}
