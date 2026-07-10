// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BuildReceipt — toolchain validation for Robinhood Chain (4663).
/// @notice One immutable line, stamped onchain: proof the deploy path works.
contract BuildReceipt {
    string public constant MESSAGE =
        "Barnett Labs was here. Agent-queryable intelligence for this chain: github.com/arambarnett/robinhood-chain-mcp";
    address public immutable deployer;
    uint256 public immutable stampedAt;

    constructor() {
        deployer = msg.sender;
        stampedAt = block.timestamp;
    }
}
