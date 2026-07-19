#!/usr/bin/env bash

set -euo pipefail

contracts_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$contracts_dir"

usage() {
  echo "usage: CAKE_DEPLOYER=0x... CAKE_ADMIN=0x... CAKE_MANAGER=0x... CAKE_KEEPER=0x... CAKE_PAUSER=0x... CAKE_FEE_RECIPIENT=0x... FOUNDRY_ACCOUNT=name $0 <mainnet|testnet>" >&2
  exit 64
}

[[ $# -eq 1 ]] || usage
network="$1"
case "$network" in
  mainnet|hyperevm-mainnet|999)
    network="hyperevm-mainnet"
    rpc_alias="hyperevm_mainnet"
    checked_rpc_url="https://rpc.hyperliquid.xyz/evm"
    ;;
  testnet|hyperevm-testnet|998)
    network="hyperevm-testnet"
    rpc_alias="hyperevm_testnet"
    checked_rpc_url="https://rpc.hyperliquid-testnet.xyz/evm"
    ;;
  *) usage ;;
esac

# Raw secrets never belong in a deployment process invocation. This workflow uses a named,
# encrypted Foundry keystore and lets Foundry prompt for its password without echoing it.
for forbidden_name in \
  PRIVATE_KEY \
  ETH_PRIVATE_KEY \
  FOUNDRY_PRIVATE_KEY \
  MNEMONIC \
  MNEMONICS \
  MNEMONIC_PASSPHRASE \
  SEED_PHRASE \
  ETH_PASSWORD \
  KEYSTORE_PASSWORD \
  CAST_UNSAFE_PASSWORD \
  PRIVY_SECRET \
  PRIVY_APP_SECRET; do
  if [[ -n "${!forbidden_name-}" ]]; then
    echo "deployment refused: raw secret environment variable $forbidden_name is set" >&2
    exit 65
  fi
done
if [[ -n "${CAKE_RPC_URL-}" ]]; then
  echo "deployment refused: scripts/deploy.sh uses the checked public RPC alias; do not put an RPC secret in the command" >&2
  exit 65
fi

: "${CAKE_DEPLOYER:?CAKE_DEPLOYER is required}"
: "${CAKE_ADMIN:?CAKE_ADMIN is required}"
: "${CAKE_MANAGER:?CAKE_MANAGER is required}"
: "${CAKE_KEEPER:?CAKE_KEEPER is required}"
: "${CAKE_PAUSER:?CAKE_PAUSER is required}"
: "${CAKE_FEE_RECIPIENT:?CAKE_FEE_RECIPIENT is required}"
: "${FOUNDRY_ACCOUNT:?FOUNDRY_ACCOUNT must name an encrypted Foundry keystore}"

if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "deployment refused: git worktree must be clean so the source commit is reproducible" >&2
  exit 66
fi

mkdir -p deployments/attestations deployments/staging
run_id="$(date -u +%Y%m%dT%H%M%SZ)-$$"
attestation="deployments/attestations/${network}-preflight-${run_id}.json"
plan="deployments/staging/${network}-plan-${run_id}.json"
bun run scripts/preflight.ts --network "$network" --out "$attestation"

big_block_gas_price_hex="$(cast rpc --rpc-url "$checked_rpc_url" eth_bigBlockGasPrice | tr -d '\"[:space:]')"
if [[ ! "$big_block_gas_price_hex" =~ ^0x[0-9a-fA-F]+$ ]]; then
  echo "deployment refused: eth_bigBlockGasPrice returned a non-quantity response" >&2
  exit 67
fi
big_block_gas_price="$(cast to-dec "$big_block_gas_price_hex")"
if [[ ! "$big_block_gas_price" =~ ^[0-9]+$ ]] || [[ "$big_block_gas_price" == "0" ]]; then
  echo "deployment refused: eth_bigBlockGasPrice must be a positive wei quantity" >&2
  exit 67
fi

CAKE_PREFLIGHT_ATTESTATION="$attestation" CAKE_DEPLOYMENT_PLAN="$plan" forge script \
  script/deploy/DeployCake.s.sol:DeployCake \
  --rpc-url "$rpc_alias" \
  --sender "$CAKE_DEPLOYER" \
  --account "$FOUNDRY_ACCOUNT" \
  --block-gas-limit 30000000 \
  --gas-estimate-multiplier 110 \
  --with-gas-price "$big_block_gas_price" \
  --broadcast \
  --slow

echo "deployment plan: $plan"
