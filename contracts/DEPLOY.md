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
