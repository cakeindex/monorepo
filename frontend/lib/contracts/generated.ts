import { createReadContract } from 'wagmi/codegen'

import { createUseReadContract } from 'wagmi/codegen'

//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
// CakeGovernor
//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

export const cakeGovernorAbi = [
  {
    type: 'function',
    inputs: [],
    name: 'clock',
    outputs: [{ name: '', type: 'uint48' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [
      { name: 'account', type: 'address' },
      { name: 'timepoint', type: 'uint256' },
    ],
    name: 'getVotes',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'proposalId', type: 'uint256' }],
    name: 'proposalVotes',
    outputs: [
      { name: 'againstVotes', type: 'uint256' },
      { name: 'forVotes', type: 'uint256' },
      { name: 'abstainVotes', type: 'uint256' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'proposalId', type: 'uint256' }],
    name: 'state',
    outputs: [{ name: '', type: 'uint8' }],
    stateMutability: 'view',
  },
] as const

//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
// CakeRewards
//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

export const cakeRewardsAbi = [
  {
    type: 'function',
    inputs: [{ name: 'account', type: 'address' }],
    name: 'balanceOf',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'account', type: 'address' }],
    name: 'earned',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'rewardRate',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'rewardsToken',
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'totalSupply',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
] as const

//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
// CakeVault
//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

export const cakeVaultAbi = [
  {
    type: 'function',
    inputs: [],
    name: 'asset',
    outputs: [{ name: 'assetTokenAddress', type: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'account', type: 'address' }],
    name: 'balanceOf',
    outputs: [{ name: 'shares', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'shares', type: 'uint256' }],
    name: 'convertToAssets',
    outputs: [{ name: 'assets', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'decimals',
    outputs: [{ name: '', type: 'uint8' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [{ name: 'owner', type: 'address' }],
    name: 'maxWithdraw',
    outputs: [{ name: 'maxAssets', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'name',
    outputs: [{ name: '', type: 'string' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'paused',
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'symbol',
    outputs: [{ name: '', type: 'string' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'totalAssets',
    outputs: [{ name: 'totalManagedAssets', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    inputs: [],
    name: 'totalSupply',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
] as const

//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
// Action
//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeGovernorAbi}__
 */
export const readCakeGovernor = /*#__PURE__*/ createReadContract({
  abi: cakeGovernorAbi,
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"clock"`
 */
export const readCakeGovernorClock = /*#__PURE__*/ createReadContract({
  abi: cakeGovernorAbi,
  functionName: 'clock',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"getVotes"`
 */
export const readCakeGovernorGetVotes = /*#__PURE__*/ createReadContract({
  abi: cakeGovernorAbi,
  functionName: 'getVotes',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"proposalVotes"`
 */
export const readCakeGovernorProposalVotes = /*#__PURE__*/ createReadContract({
  abi: cakeGovernorAbi,
  functionName: 'proposalVotes',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"state"`
 */
export const readCakeGovernorState = /*#__PURE__*/ createReadContract({
  abi: cakeGovernorAbi,
  functionName: 'state',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__
 */
export const readCakeRewards = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"balanceOf"`
 */
export const readCakeRewardsBalanceOf = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
  functionName: 'balanceOf',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"earned"`
 */
export const readCakeRewardsEarned = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
  functionName: 'earned',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"rewardRate"`
 */
export const readCakeRewardsRewardRate = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
  functionName: 'rewardRate',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"rewardsToken"`
 */
export const readCakeRewardsRewardsToken = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
  functionName: 'rewardsToken',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"totalSupply"`
 */
export const readCakeRewardsTotalSupply = /*#__PURE__*/ createReadContract({
  abi: cakeRewardsAbi,
  functionName: 'totalSupply',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__
 */
export const readCakeVault = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"asset"`
 */
export const readCakeVaultAsset = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'asset',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"balanceOf"`
 */
export const readCakeVaultBalanceOf = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'balanceOf',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"convertToAssets"`
 */
export const readCakeVaultConvertToAssets = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'convertToAssets',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"decimals"`
 */
export const readCakeVaultDecimals = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'decimals',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"maxWithdraw"`
 */
export const readCakeVaultMaxWithdraw = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'maxWithdraw',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"name"`
 */
export const readCakeVaultName = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'name',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"paused"`
 */
export const readCakeVaultPaused = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'paused',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"symbol"`
 */
export const readCakeVaultSymbol = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'symbol',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"totalAssets"`
 */
export const readCakeVaultTotalAssets = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'totalAssets',
})

/**
 * Wraps __{@link readContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"totalSupply"`
 */
export const readCakeVaultTotalSupply = /*#__PURE__*/ createReadContract({
  abi: cakeVaultAbi,
  functionName: 'totalSupply',
})

//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
// React
//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeGovernorAbi}__
 */
export const useReadCakeGovernor = /*#__PURE__*/ createUseReadContract({
  abi: cakeGovernorAbi,
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"clock"`
 */
export const useReadCakeGovernorClock = /*#__PURE__*/ createUseReadContract({
  abi: cakeGovernorAbi,
  functionName: 'clock',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"getVotes"`
 */
export const useReadCakeGovernorGetVotes = /*#__PURE__*/ createUseReadContract({
  abi: cakeGovernorAbi,
  functionName: 'getVotes',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"proposalVotes"`
 */
export const useReadCakeGovernorProposalVotes =
  /*#__PURE__*/ createUseReadContract({
    abi: cakeGovernorAbi,
    functionName: 'proposalVotes',
  })

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeGovernorAbi}__ and `functionName` set to `"state"`
 */
export const useReadCakeGovernorState = /*#__PURE__*/ createUseReadContract({
  abi: cakeGovernorAbi,
  functionName: 'state',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__
 */
export const useReadCakeRewards = /*#__PURE__*/ createUseReadContract({
  abi: cakeRewardsAbi,
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"balanceOf"`
 */
export const useReadCakeRewardsBalanceOf = /*#__PURE__*/ createUseReadContract({
  abi: cakeRewardsAbi,
  functionName: 'balanceOf',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"earned"`
 */
export const useReadCakeRewardsEarned = /*#__PURE__*/ createUseReadContract({
  abi: cakeRewardsAbi,
  functionName: 'earned',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"rewardRate"`
 */
export const useReadCakeRewardsRewardRate = /*#__PURE__*/ createUseReadContract(
  { abi: cakeRewardsAbi, functionName: 'rewardRate' },
)

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"rewardsToken"`
 */
export const useReadCakeRewardsRewardsToken =
  /*#__PURE__*/ createUseReadContract({
    abi: cakeRewardsAbi,
    functionName: 'rewardsToken',
  })

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeRewardsAbi}__ and `functionName` set to `"totalSupply"`
 */
export const useReadCakeRewardsTotalSupply =
  /*#__PURE__*/ createUseReadContract({
    abi: cakeRewardsAbi,
    functionName: 'totalSupply',
  })

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__
 */
export const useReadCakeVault = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"asset"`
 */
export const useReadCakeVaultAsset = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'asset',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"balanceOf"`
 */
export const useReadCakeVaultBalanceOf = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'balanceOf',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"convertToAssets"`
 */
export const useReadCakeVaultConvertToAssets =
  /*#__PURE__*/ createUseReadContract({
    abi: cakeVaultAbi,
    functionName: 'convertToAssets',
  })

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"decimals"`
 */
export const useReadCakeVaultDecimals = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'decimals',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"maxWithdraw"`
 */
export const useReadCakeVaultMaxWithdraw = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'maxWithdraw',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"name"`
 */
export const useReadCakeVaultName = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'name',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"paused"`
 */
export const useReadCakeVaultPaused = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'paused',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"symbol"`
 */
export const useReadCakeVaultSymbol = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'symbol',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"totalAssets"`
 */
export const useReadCakeVaultTotalAssets = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'totalAssets',
})

/**
 * Wraps __{@link useReadContract}__ with `abi` set to __{@link cakeVaultAbi}__ and `functionName` set to `"totalSupply"`
 */
export const useReadCakeVaultTotalSupply = /*#__PURE__*/ createUseReadContract({
  abi: cakeVaultAbi,
  functionName: 'totalSupply',
})
