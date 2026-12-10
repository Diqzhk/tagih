# Solidity libraries — fetched, not committed

The Foundry project in `contracts/` depends on the two libraries below. Their
contents are **not committed** to this repository (this README is the only file
tracked under `contracts/lib/`). Fetch them at the exact pinned versions before
running `forge build` or `make check`.

| Library | Version | Commit | Source |
|---|---|---|---|
| forge-std | v1.9.6 | `3b20d60d14b343ee4f908cb8079495c07f5e8981` | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.1.0 | `69c8def5f222ff96f2b5beff05dfba996368aa79` | https://github.com/OpenZeppelin/openzeppelin-contracts |

## Fetch with git

From the repository root:

```bash
git clone https://github.com/foundry-rs/forge-std contracts/lib/forge-std
git -C contracts/lib/forge-std checkout v1.9.6
# → commit 3b20d60d14b343ee4f908cb8079495c07f5e8981

git clone https://github.com/OpenZeppelin/openzeppelin-contracts contracts/lib/openzeppelin-contracts
git -C contracts/lib/openzeppelin-contracts checkout v5.1.0
# → commit 69c8def5f222ff96f2b5beff05dfba996368aa79
```

## Or fetch with Foundry

From the `contracts/` directory:

```bash
forge install foundry-rs/forge-std@v1.9.6
forge install OpenZeppelin/openzeppelin-contracts@v5.1.0
```

The remappings in `contracts/foundry.toml` expect the libraries at
`lib/forge-std/` and `lib/openzeppelin-contracts/` relative to `contracts/`,
which is where both methods put them.
