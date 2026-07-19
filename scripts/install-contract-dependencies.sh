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

mkdir -p "${vendor_root}"

while read -r scope directory repository revision; do
  if [[ -z "${scope}" ]] || [[ "${scope}" == \#* ]]; then
    continue
  fi

  install_root="${contracts_root}"
  if [[ "${scope}" != "root" ]]; then
    install_root="${vendor_root}/${scope}"
  fi

  target="${install_root}/lib/${directory}"
  if [[ -d "${target}" ]] && [[ -z "$(find "${target}" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    rmdir "${target}"
  elif [[ -d "${target}" ]]; then
    installed_root="$(git -C "${target}" rev-parse --show-toplevel 2>/dev/null || true)"
    installed_revision=""
    if [[ "${installed_root}" == "${target}" ]]; then
      installed_revision="$(git -C "${target}" rev-parse HEAD 2>/dev/null || true)"
    fi
    if [[ "${installed_revision}" == "${revision}" ]]; then
      continue
    fi
    if [[ "${scope}" != "root" ]] && [[ -z "${installed_revision}" ]]; then
      # A pinned parent installed with --no-git already materialized this
      # nested dependency from its own locked submodule revision.
      continue
    fi
    echo "${target} does not match the revision pinned in contracts/dependencies.lock." >&2
    echo "Expected ${revision}; found ${installed_revision:-an unmanaged directory}." >&2
    exit 1
  fi

  forge install \
    --root "${install_root}" \
    --no-git \
    "${directory}=${repository}@rev=${revision}"
done < "${dependency_lock}"

cp "${dependency_lock}" "${installed_lock}"
echo "Installed the Foundry dependency revisions from contracts/dependencies.lock."
