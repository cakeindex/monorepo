#!/usr/bin/env bash

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
contracts_root="${repository_root}/contracts"
dependency_lock="${contracts_root}/dependencies.lock"
vendor_root="${contracts_root}/lib"
installed_lock="${vendor_root}/.cakeindex-dependencies.lock"

if [[ -f "${installed_lock}" ]] && cmp -s "${dependency_lock}" "${installed_lock}"; then
  echo "Foundry dependencies already match contracts/dependencies.lock."
  exit 0
fi

if [[ -d "${vendor_root}" ]] && [[ -n "$(find "${vendor_root}" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
  echo "contracts/lib contains dependencies that do not match contracts/dependencies.lock." >&2
  echo "Remove contracts/lib and rerun this command to install the pinned revisions." >&2
  exit 1
fi

while read -r scope directory repository revision; do
  if [[ -z "${scope}" ]] || [[ "${scope}" == \#* ]]; then
    continue
  fi

  install_root="${contracts_root}"
  if [[ "${scope}" != "root" ]]; then
    install_root="${vendor_root}/${scope}"
  fi

  target="${install_root}/lib/${directory}"
  if [[ -d "${target}" ]]; then
    continue
  fi

  forge install \
    --root "${install_root}" \
    --no-git \
    "${directory}=${repository}@rev=${revision}"
done < "${dependency_lock}"

cp "${dependency_lock}" "${installed_lock}"
echo "Installed the Foundry dependency revisions from contracts/dependencies.lock."
