#!/usr/bin/env bash

set -euo pipefail

contracts_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$contracts_dir"

# HyperEVM-specific read precompiles are not implemented by local revm. The deployment
# doubles preserve their checked ABI and the test fixes chain ID 998 without using a fork.
forge test \
  --chain 998 \
  --match-contract LocalDeploymentSmokeTest \
  --match-test testLocalDeterministicDryRunAndFullPostDeploySmoke \
  -vv
