import { useEffect, useMemo, useState } from 'react'
import { useAccount, useConnect, useDisconnect, useWalletClient } from 'wagmi'
import type { Address, Chain, Hex } from 'viem'
import { createPublicClient, encodeFunctionData, http as viemHttp, isAddress, parseSignature, parseUnits } from 'viem'
import { presetChains } from './wagmi'

type PermitType = 'erc2612' | 'dai'

type FormState = {
  tokenName: string
  tokenVersion: string
  verifyingContract: string
  owner: string
  spender: string
  amount: string
  decimals: number
  valueRaw: string
  nonce: string
  deadline: string
  expiry: string
  allowed: boolean
  chainId: number
  chainName: string
  rpcUrl: string
  humanReadable: boolean
}

type ChainOption = {
  chainId: number
  name: string
  rpcUrls: string[]
}

const nameAbi = [
  {
    name: 'name',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
] as const

const erc2612Abi = [
  {
    name: 'permit',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const

const daiPermitAbi = [
  {
    name: 'permit',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'holder', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'nonce', type: 'uint256' },
      { name: 'expiry', type: 'uint256' },
      { name: 'allowed', type: 'bool' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const

const noncesAbi = [
  {
    name: 'nonces',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: 'result', type: 'uint256' }],
  },
] as const

const initialState: FormState = {
  tokenName: 'MyToken',
  tokenVersion: '1',
  verifyingContract: '',
  owner: '',
  spender: '',
  amount: '1',
  decimals: 18,
  valueRaw: '',
  nonce: '0',
  deadline: Math.round(Date.now() / 1000 + 3600).toString(),
  expiry: Math.round(Date.now() / 1000 + 3600).toString(),
  allowed: true,
  chainId: 1,
  chainName: 'Ethereum',
  rpcUrl: '',
  humanReadable: true,
}

const shorten = (value: string) => (value.length > 10 ? `${value.slice(0, 6)}...${value.slice(-4)}` : value)

const toBigIntSafe = (value: string) => {
  try {
    return BigInt(value || 0)
  } catch {
    return 0n
  }
}

const toUnitsSafe = (value: string, decimals: number) => {
  try {
    return parseUnits(value === '' ? '0' : value, decimals || 18)
  } catch {
    return 0n
  }
}

const Label = ({ title, hint }: { title: string; hint?: string }) => (
  <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
    <span>{title}</span>
    {hint ? <span className="text-xs text-slate-400">{hint}</span> : null}
  </div>
)

function PermitBuilder() {
  const { address, isConnected } = useAccount()
  const { connect, connectors, isPending: isConnecting } = useConnect()
  const { disconnect } = useDisconnect()
  const { data: walletClient } = useWalletClient()

  const [permitType, setPermitType] = useState<PermitType>('erc2612')
  const [form, setForm] = useState<FormState>(initialState)
  const [signature, setSignature] = useState<Hex | null>(null)
  const [calldata, setCalldata] = useState<Hex | null>(null)
  const [signatureParts, setSignatureParts] = useState<{ r: Hex; s: Hex; v: number } | null>(null)
  const [status, setStatus] = useState<string>('')
  const [isSigning, setIsSigning] = useState(false)
  const [isFetchingNonce, setIsFetchingNonce] = useState(false)
  const [isFetchingName, setIsFetchingName] = useState(false)
  const [chainOptions, setChainOptions] = useState<ChainOption[]>(() =>
    presetChains.map((chain) => ({ chainId: chain.id, name: chain.name, rpcUrls: [...chain.rpcUrls.default.http] })),
  )

  useEffect(() => {
    if (address) {
      setForm((prev) => ({ ...prev, owner: prev.owner || address }))
    }
  }, [address])

  useEffect(() => {
    const loadChainOptions = async () => {
      try {
        const response = await fetch('https://chainlist.org/rpcs.json')
        const jsonData: unknown = await response.json()
        const source = Array.isArray(jsonData)
          ? jsonData
          : Array.isArray((jsonData as { rpcs?: unknown }).rpcs)
            ? ((jsonData as { rpcs?: unknown[] }).rpcs ?? [])
            : []
        const nextOptions: ChainOption[] = []
        const seen = new Set<number>()
        source.forEach((item) => {
          const entry = item as { chainId?: number | string; name?: string; rpc?: unknown }
          const id = Number(entry.chainId)
          if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return
          const rpcField = Array.isArray(entry.rpc) ? entry.rpc : []
          const rpcUrls = rpcField
            .map((rpcItem) => {
              if (typeof rpcItem === 'string') return rpcItem
              if (
                rpcItem &&
                typeof rpcItem === 'object' &&
                'url' in rpcItem &&
                typeof (rpcItem as { url?: unknown }).url === 'string'
              ) {
                return (rpcItem as { url?: string }).url
              }
              return null
            })
            .filter((url): url is string => typeof url === 'string' && url.startsWith('http'))
          if (!rpcUrls.length) return
          seen.add(id)
          nextOptions.push({ chainId: id, name: entry.name || `Chain ${id}`, rpcUrls })
        })
        if (nextOptions.length) {
          nextOptions.sort((a, b) => a.chainId - b.chainId)
          setChainOptions(nextOptions)
        }
      } catch (error) {
        console.error('Failed to load chainlist RPCs', error)
      }
    }
    loadChainOptions()
  }, [])

  const selectedChain = useMemo(() => presetChains.find((c) => c.id === form.chainId), [form.chainId])
  const selectedChainOption = useMemo(
    () => chainOptions.find((chain) => chain.chainId === form.chainId),
    [chainOptions, form.chainId],
  )

  const chainConfig: Chain = useMemo(() => {
    if (selectedChain) {
      return selectedChain
    }
    return {
      id: form.chainId,
      name: form.chainName || `Chain ${form.chainId}`,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: form.rpcUrl ? [form.rpcUrl] : [] }, public: { http: form.rpcUrl ? [form.rpcUrl] : [] } },
    }
  }, [form.chainId, form.chainName, form.rpcUrl, selectedChain])

  useEffect(() => {
    if (!selectedChainOption) return
    if (form.rpcUrl && form.chainName) return
    setForm((prev) => ({
      ...prev,
      chainName: prev.chainName || selectedChainOption.name,
      rpcUrl: prev.rpcUrl || selectedChainOption.rpcUrls[0] || '',
    }))
  }, [form.chainName, form.rpcUrl, selectedChainOption])

  const rpcEndpoint = useMemo(() => {
    if (form.rpcUrl) return form.rpcUrl
    if (selectedChain?.rpcUrls.default.http[0]) return selectedChain.rpcUrls.default.http[0]
    if (selectedChainOption?.rpcUrls[0]) return selectedChainOption.rpcUrls[0]
    return ''
  }, [form.rpcUrl, selectedChain, selectedChainOption])

  const chainSelectValue = chainOptions.some((chain) => chain.chainId === form.chainId) ? form.chainId : 'custom'

  const amounts = useMemo(() => {
    const value = form.humanReadable ? toUnitsSafe(form.amount, form.decimals) : toBigIntSafe(form.valueRaw)
    return {
      value,
      nonce: toBigIntSafe(form.nonce),
      deadline: toBigIntSafe(form.deadline),
      expiry: toBigIntSafe(form.expiry || form.deadline),
    }
  }, [form.amount, form.deadline, form.decimals, form.expiry, form.humanReadable, form.nonce, form.valueRaw])

  const typedData = useMemo(() => {
    const domain = {
      name: form.tokenName || 'Token',
      version: form.tokenVersion || '1',
      chainId: chainConfig.id,
      verifyingContract: form.verifyingContract as Address,
    }

    if (permitType === 'erc2612') {
      return {
        domain,
        types: {
          Permit: [
            { name: 'owner', type: 'address' },
            { name: 'spender', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'nonce', type: 'uint256' },
            { name: 'deadline', type: 'uint256' },
          ],
        },
        primaryType: 'Permit' as const,
        message: {
          owner: (form.owner || address || '') as Address,
          spender: form.spender as Address,
          value: amounts.value,
          nonce: amounts.nonce,
          deadline: amounts.deadline,
        },
      }
    }

    return {
      domain,
      types: {
        Permit: [
          { name: 'holder', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'expiry', type: 'uint256' },
          { name: 'allowed', type: 'bool' },
        ],
      },
      primaryType: 'Permit' as const,
      message: {
        holder: (form.owner || address || '') as Address,
        spender: form.spender as Address,
        nonce: amounts.nonce,
        expiry: amounts.expiry,
        allowed: form.allowed,
      },
    }
  }, [address, amounts.deadline, amounts.expiry, amounts.nonce, amounts.value, chainConfig.id, form.allowed, form.owner, form.spender, form.tokenName, form.tokenVersion, form.verifyingContract, permitType])

  const handleSign = async () => {
    setStatus('')
    setSignature(null)
    setSignatureParts(null)
    setCalldata(null)

    if (!isConnected || !address) {
      setStatus('Please connect wallet first')
      return
    }

    if (!walletClient) {
      setStatus('Waiting for wallet client to load...')
      return
    }

    if (!isAddress(form.verifyingContract) || !isAddress(form.spender)) {
      setStatus('Please provide valid contract address and spender')
      return
    }

    if (!isAddress(form.owner || address)) {
      setStatus('Invalid owner address')
      return
    }

    setIsSigning(true)
    try {
      const signed = await walletClient.signTypedData({
        account: address,
        domain: typedData.domain,
        message: typedData.message,
        primaryType: 'Permit',
        types: typedData.types,
      })
      const parsed = parseSignature(signed)
      const v = parsed.v !== undefined ? Number(parsed.v) : 0
      const ownerAddress = (form.owner || address) as Address
      const spenderAddress = form.spender as Address
      const callData =
        permitType === 'erc2612'
          ? encodeFunctionData({
              abi: erc2612Abi,
              functionName: 'permit',
              args: [ownerAddress, spenderAddress, amounts.value, amounts.deadline, v, parsed.r, parsed.s],
            })
          : encodeFunctionData({
              abi: daiPermitAbi,
              functionName: 'permit',
              args: [ownerAddress, spenderAddress, amounts.nonce, amounts.expiry, form.allowed, v, parsed.r, parsed.s],
            })

      setSignature(signed)
      setSignatureParts({ r: parsed.r, s: parsed.s, v })
      setCalldata(callData)
      setStatus('Signature successful, permitData bytecode generated')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Signature failed')
    } finally {
      setIsSigning(false)
    }
  }

  const fetchNonce = async () => {
    if (!rpcEndpoint) {
      setStatus('RPC endpoint required to fetch nonce')
      return
    }
    if (!isAddress(form.verifyingContract)) {
      setStatus('Please provide valid contract address')
      return
    }
    const ownerAddress = (form.owner || address) as Address
    if (!isAddress(ownerAddress || '')) {
      setStatus('Please provide valid owner address')
      return
    }

    setIsFetchingNonce(true)
    try {
      const client = createPublicClient({ chain: chainConfig, transport: viemHttp(rpcEndpoint) })
      const value = await client.readContract({
        abi: noncesAbi,
        address: form.verifyingContract as Address,
        functionName: 'nonces',
        args: [ownerAddress],
      })
      setForm((prev) => ({ ...prev, nonce: value.toString() }))
      setStatus('Nonce fetched from chain')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Failed to fetch nonce')
    } finally {
      setIsFetchingNonce(false)
    }
  }

  const fetchTokenName = async () => {
    if (!rpcEndpoint) {
      setStatus('RPC endpoint required to fetch token name')
      return
    }
    if (!isAddress(form.verifyingContract)) {
      setStatus('Please provide valid contract address')
      return
    }

    setIsFetchingName(true)
    try {
      const client = createPublicClient({ chain: chainConfig, transport: viemHttp(rpcEndpoint) })
      const name = await client.readContract({
        abi: nameAbi,
        address: form.verifyingContract as Address,
        functionName: 'name',
      })
      setForm((prev) => ({ ...prev, tokenName: name }))
      setStatus('Token name fetched from contract')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Failed to fetch name')
    } finally {
      setIsFetchingName(false)
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-10">
      <header className="flex flex-col gap-4 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-2xl shadow-blue-900/30 md:flex-row md:items-center md:justify-between">
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-blue-300/80">Permit Composer</p>
            <a
              href="https://github.com/c0mm4nd/permitany"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-lg bg-slate-800/60 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-700/80 hover:text-slate-100"
            >
              <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path fillRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" clipRule="evenodd" />
              </svg>
              GitHub
            </a>
          </div>
          <h1 className="text-3xl font-bold text-slate-50">Universal Permit Generator for Any Chain & Contract</h1>
          <p className="text-sm text-slate-300">
            A fallback solution when official DApp frontends are unavailable or inaccessible. Generate ERC-2612/DAI-style permit signatures for any chain and contract.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {isConnected ? (
            <>
              <div className="rounded-full bg-slate-800 px-4 py-2 text-sm text-slate-100">
                Connected {shorten(address || '')}
              </div>
              <button
                onClick={() => disconnect()}
                className="rounded-lg bg-slate-700 px-3 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-600"
              >
                Disconnect
              </button>
            </>
          ) : (
            <button
              onClick={() => connectors[0] && connect({ connector: connectors[0] })}
              disabled={!connectors.length}
              className="rounded-lg bg-gradient-to-r from-blue-500 to-cyan-400 px-4 py-2 text-sm font-semibold text-slate-900 shadow-lg transition hover:from-blue-400 hover:to-cyan-300"
            >
              {isConnecting ? 'Connecting...' : connectors.length ? 'Connect Wallet' : 'No Wallet Detected'}
            </button>
          )}
        </div>
      </header>

      <div className="grid gap-6 md:grid-cols-3">
        <div className="space-y-6 md:col-span-2">
          <section className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-xl shadow-slate-900/40">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label title="ERC Version" />
                <select
                  value={permitType}
                  onChange={(e) => setPermitType(e.target.value as PermitType)}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 shadow-inner outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                >
                  <option value="erc2612">ERC-2612 Standard Permit</option>
                  <option value="dai">DAI-style Permit (allowed)</option>
                </select>
              </div>

              <div className="space-y-2">
                <Label title="Preset Chain" hint="Select any chain or custom" />
                <select
                  value={chainSelectValue}
                  onChange={(e) => {
                    const value = e.target.value
                    if (value === 'custom') {
                      setForm((prev) => ({ ...prev, chainId: 0, chainName: '', rpcUrl: '' }))
                      return
                    }
                    const nextId = Number(value)
                    const next = chainOptions.find((chain) => chain.chainId === nextId)
                    setForm((prev) => ({
                      ...prev,
                      chainId: nextId,
                      chainName: next?.name || prev.chainName,
                      rpcUrl: next?.rpcUrls[0] || prev.rpcUrl,
                    }))
                  }}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 shadow-inner outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                >
                  {chainOptions.map((chain) => (
                    <option key={chain.chainId} value={chain.chainId}>
                      {chain.name} (chainId {chain.chainId})
                    </option>
                  ))}
                  <option value="custom">Custom Chain</option>
                </select>
              </div>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label title="Chain ID" />
                <input
                  type="number"
                  value={form.chainId}
                  onChange={(e) => setForm((prev) => ({ ...prev, chainId: Number(e.target.value) }))}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
              <div className="space-y-2">
                <Label title="Chain Name (Custom)" />
                <input
                  value={form.chainName}
                  onChange={(e) => setForm((prev) => ({ ...prev, chainName: e.target.value }))}
                  placeholder="e.g. Base / Custom"
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
              <div className="space-y-2">
                <Label title="RPC URL" hint="For reading nonce" />
                <input
                  value={form.rpcUrl}
                  onChange={(e) => setForm((prev) => ({ ...prev, rpcUrl: e.target.value }))}
                  placeholder="https://..."
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-xl shadow-slate-900/40">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label title="Token / Contract Name (domain.name)" />
                <div className="flex gap-3">
                  <input
                    value={form.tokenName}
                    onChange={(e) => setForm((prev) => ({ ...prev, tokenName: e.target.value }))}
                    className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                  />
                  <button
                    onClick={fetchTokenName}
                    disabled={isFetchingName}
                    className="whitespace-nowrap rounded-lg bg-slate-700 px-3 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-600 disabled:opacity-50"
                  >
                    {isFetchingName ? 'Fetching...' : 'Fetch On-Chain'}
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                <Label title="Domain version" hint="Default: 1" />
                <input
                  value={form.tokenVersion}
                  onChange={(e) => setForm((prev) => ({ ...prev, tokenVersion: e.target.value }))}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label title="Contract Address (verifyingContract)" />
                <input
                  value={form.verifyingContract}
                  onChange={(e) => setForm((prev) => ({ ...prev, verifyingContract: e.target.value }))}
                  placeholder="0x..."
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
              <div className="space-y-2">
                <Label title="Spender Address" />
                <input
                  value={form.spender}
                  onChange={(e) => setForm((prev) => ({ ...prev, spender: e.target.value }))}
                  placeholder="0x..."
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label title="Owner Address" hint="Defaults to current wallet" />
                <input
                  value={form.owner}
                  onChange={(e) => setForm((prev) => ({ ...prev, owner: e.target.value }))}
                  placeholder={address || '0x...'}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
              <div className="space-y-2">
                <Label title="Nonce" />
                <div className="flex gap-3">
                  <input
                    value={form.nonce}
                    onChange={(e) => setForm((prev) => ({ ...prev, nonce: e.target.value }))}
                    className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                  />
                  <button
                    onClick={fetchNonce}
                    disabled={isFetchingNonce}
                    className="whitespace-nowrap rounded-lg bg-slate-700 px-3 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-600 disabled:opacity-50"
                  >
                    {isFetchingNonce ? 'Fetching...' : 'Fetch On-Chain'}
                  </button>
                </div>
              </div>
            </div>

            {permitType === 'erc2612' ? (
              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <div className="space-y-2 md:col-span-2">
                  <Label title="Approval Amount (value)" hint={form.humanReadable ? 'Human readable, auto-converted by decimals' : 'Direct uint256 input'} />
                  <div className="flex gap-3">
                    <input
                      value={form.humanReadable ? form.amount : form.valueRaw}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev.humanReadable ? { ...prev, amount: e.target.value } : { ...prev, valueRaw: e.target.value },
                        )
                      }
                      placeholder={form.humanReadable ? '1.5' : '1000000000000000000'}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                    />
                    <button
                      onClick={() => setForm((prev) => ({ ...prev, humanReadable: !prev.humanReadable }))}
                      className="whitespace-nowrap rounded-lg bg-slate-700 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-600"
                    >
                      {form.humanReadable ? 'Switch to Raw' : 'Switch to Readable'}
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label title="Decimals" />
                  <input
                    type="number"
                    value={form.decimals}
                    onChange={(e) => setForm((prev) => ({ ...prev, decimals: Number(e.target.value) }))}
                    className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                  />
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-2">
                <Label title="Allowed Status" hint="DAI Permit uses allowed boolean" />
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setForm((prev) => ({ ...prev, allowed: true }))}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold ${
                      form.allowed ? 'bg-green-500/90 text-slate-900' : 'bg-slate-700 text-slate-100'
                    }`}
                  >
                    Allow
                  </button>
                  <button
                    onClick={() => setForm((prev) => ({ ...prev, allowed: false }))}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold ${
                      !form.allowed ? 'bg-rose-500/90 text-slate-900' : 'bg-slate-700 text-slate-100'
                    }`}
                  >
                    Revoke
                  </button>
                </div>
              </div>
            )}

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label title="Deadline / Expiry (Unix timestamp)" />
                <input
                  value={permitType === 'erc2612' ? form.deadline : form.expiry}
                  onChange={(e) =>
                    setForm((prev) =>
                      permitType === 'erc2612' ? { ...prev, deadline: e.target.value } : { ...prev, expiry: e.target.value },
                    )
                  }
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-slate-100 outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                />
              </div>
              <div className="space-y-2">
                <Label title="Current chainId" />
                <div className="flex items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-800/40 px-3 py-2 text-sm text-slate-200">
                  <span>{chainConfig.name}</span>
                  <span className="text-slate-500">/</span>
                  <span>#{chainConfig.id}</span>
                </div>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-xl shadow-slate-900/40">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-slate-100">EIP-712 Typed Data</h3>
                <p className="text-sm text-slate-400">Verify signature input at any time, ensure domain and message are complete.</p>
              </div>
              <button
                onClick={handleSign}
                disabled={isSigning || !isConnected}
                className="rounded-lg bg-gradient-to-r from-blue-500 to-cyan-400 px-4 py-2 text-sm font-semibold text-slate-900 shadow-lg transition hover:from-blue-400 hover:to-cyan-300 disabled:opacity-60"
              >
                {isSigning ? 'Signing...' : isConnected ? 'Sign' : 'Connect Wallet First'}
              </button>
            </div>

            <pre className="mt-4 max-h-80 overflow-auto rounded-xl border border-slate-800/80 bg-slate-950/70 p-4 text-xs text-blue-100">
              {JSON.stringify(
                {
                  domain: typedData.domain,
                  types: typedData.types,
                  primaryType: 'Permit',
                  message: typedData.message,
                },
                (_, value) => (typeof value === 'bigint' ? value.toString() : value),
                2,
              )}
            </pre>
          </section>
        </div>

        <aside className="space-y-6">
          <section className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 shadow-xl shadow-slate-900/40">
            <h3 className="text-lg font-semibold text-slate-100">Output & Debug</h3>
            <div className="mt-4 space-y-3 text-sm text-slate-200">
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
                <p className="text-xs uppercase tracking-wide text-slate-400">Status</p>
                <p className="mt-1 text-sm text-blue-200">{status || 'Fill in info and sign to get results'}</p>
              </div>
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
                <p className="text-xs uppercase tracking-wide text-slate-400">Signature</p>
                <p className="mt-1 break-words text-xs text-emerald-200">{signature || 'Not signed yet'}</p>
              </div>
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
                <p className="text-xs uppercase tracking-wide text-slate-400">v / r / s</p>
                <p className="mt-1 text-xs text-amber-200">
                  {signatureParts ? `v=${signatureParts.v}, r=${signatureParts.r}, s=${signatureParts.s}` : 'Awaiting signature'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
                <p className="text-xs uppercase tracking-wide text-slate-400">permitData calldata</p>
                <p className="mt-1 break-words text-[11px] text-cyan-200">{calldata || 'Auto-generated after signing'} </p>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 shadow-xl shadow-slate-900/40">
            <h3 className="text-lg font-semibold text-slate-100">Usage Tips</h3>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-300">
              <li>Ensure chainId, domain.name, and version match the target contract, or signature will be rejected.</li>
              <li>DAI-style Permit uses allowed(bool) + expiry, please align with contract ABI.</li>
              <li>If contract decimals is not 18, modify decimals or switch to raw input.</li>
              <li>"Fetch On-Chain" requires valid RPC, supports any custom chain.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  )
}

export default function App() {
  return <PermitBuilder />
}
