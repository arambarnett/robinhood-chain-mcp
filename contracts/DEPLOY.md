# Deploying BuildReceipt to Robinhood Chain mainnet

Toolchain validated 2026-07-10: forge build ✓, cast chain-id → 4663 ✓,
live feed reads via cast ✓. The only missing input is gas money.

Burner deployer (keystore at ~/.foundry/rhc-deployer.json, local only, never committed):

    0xbb2b880A9ccFf8AF408E33E0b82d0e24Fb972027

1. Send ~0.0005 ETH on Robinhood Chain to that address (bridge per
   docs.robinhood.com/chain/bridging — gas at 0.12 gwei makes the deploy ~$0.05).
2. Deploy:

    forge create src/BuildReceipt.sol:BuildReceipt \
      --rpc-url robinhood \
      --private-key $(python3 -c "import json;print(json.load(open('$HOME/.foundry/rhc-deployer.json'))[0]['private_key'])") \
      --broadcast

3. Put the tx hash in the site's receipts footer and the grant application.

## DEPLOYED — testnet, 2026-07-10

- Network: Robinhood Chain testnet (chain id 46630), faucet-funded
- Contract: `0x09B7764F47C682225d641c7144Ec82BFF436C934` (source-verified on Blockscout)
- Tx: `0xd937d344fef823a424ebeef03e55b5657660b58b7d830385825f69d3215b2a4f`
- Onchain: https://explorer.testnet.chain.robinhood.com/address/0x09b7764f47c682225d641c7144ec82bff436c934
- `cast call <contract> "MESSAGE()(string)"` returns the receipt line.

Mainnet (4663): same runbook above, pending funding of the burner.
