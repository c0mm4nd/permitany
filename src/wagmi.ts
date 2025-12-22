import { QueryClient } from '@tanstack/react-query'
import type { Chain } from 'viem'
import { createConfig, http } from 'wagmi'
import { injected } from 'wagmi/connectors'
import {
  arbitrum,
  avalanche,
  base,
  bsc,
  fantom,
  gnosis,
  linea,
  mainnet,
  optimism,
  polygon,
  scroll,
  sepolia,
} from 'wagmi/chains'

export const presetChains = [
  mainnet,
  sepolia,
  base,
  optimism,
  arbitrum,
  polygon,
  bsc,
  avalanche,
  gnosis,
  linea,
  scroll,
  fantom,
] as const satisfies readonly [Chain, ...Chain[]]

export const wagmiConfig = createConfig({
  chains: presetChains,
  transports: presetChains.reduce(
    (acc, chain) => {
      const rpc = chain.rpcUrls.default.http[0]
      if (rpc) {
        acc[chain.id] = http(rpc)
      }
      return acc
    },
    {} as Record<number, ReturnType<typeof http>>,
  ),
  connectors: [injected({ shimDisconnect: true })],
  ssr: false,
})

export const queryClient = new QueryClient()
