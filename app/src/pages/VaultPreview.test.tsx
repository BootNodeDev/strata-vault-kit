import { Buffer } from "buffer"
import { AssembledTransaction } from "@stellar/stellar-sdk/contract"
import {
	formatDate,
	formatScaled,
	networkPassphrase,
	PRICE_DECIMALS,
	type Price,
	PRICE_SCALE,
	shortAddress,
} from "@stellar-scaffold/app-lib"
import type * as AppLib from "@stellar-scaffold/app-lib"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VaultError } from "../../../app-lib/clients/async_vault/src/index"
import { type AddressRow } from "../components/vault/AboutVault"
import { IDENTITY_VERIFICATION_FAILED, refusedWith } from "../hooks/testSupport"
import {
	WalletContext,
	type WalletContextType,
} from "../providers/WalletProvider"
import { simulationError } from "../test/contractErrorCode"
import {
	fakeAsset,
	fakeAsyncVault,
	fakeIdentityVerifier,
	fakeNavOracle,
	fakeShareToken,
} from "../test/fakeClients"
import VaultPreview from "./VaultPreview"

const {
	mockVaultId,
	mockGovernanceAddress,
	mockShares,
	mockDeposit,
	mockSymbols,
	mockRequests,
	mockVault,
	mockFigures,
	mockIdentity,
	readEpochRequestsMock,
} = vi.hoisted(() => ({
	mockVaultId: "CMOCKVAULTADDRESS1234567890",
	mockGovernanceAddress: "GGOVERNANCEADDRESS1234567890",
	mockShares: { balance: 500_0000000n },
	mockDeposit: { balance: 3200_0000000n },
	mockVault: {
		paused: false,
		windingDown: false,
		windDownClaimable: 0n,
	},
	mockFigures: { uncovered: 0n as bigint | null },
	mockIdentity: { allowed: true, frozen: false },
	mockSymbols: {
		token: "USDC",
		shareToken: "vUSDC",
		vaultName: "Strata Vault",
	},
	mockRequests: {
		readable: true,
		currentEpoch: 2n,
		epochs: new Map<
			bigint,
			{
				status: { tag: string }
				share_price: bigint
				priceable_at: bigint
				closed_at?: bigint
			}
		>([
			[
				1n,
				{
					status: { tag: "Fulfilled" },
					share_price: 1_00000000000000n,
					priceable_at: 1_700_003_600n,
				},
			],
			[2n, { status: { tag: "Open" }, share_price: 0n, priceable_at: 0n }],
		]),
		deposits: new Map<
			bigint,
			{ amount: bigint; claimed: boolean } | undefined
		>(),
		redeems: new Map<
			bigint,
			{ shares: bigint; claimed: boolean } | undefined
		>(),
	},
	readEpochRequestsMock: vi.fn(),
}))

vi.mock("@stellar-scaffold/app-lib", async (importOriginal) => ({
	...(await importOriginal<typeof AppLib>()),
	readEpochRequests: readEpochRequestsMock,
}))

const defaultCancelDepositImpl = async ({ epoch_id }: { epoch_id: bigint }) => {
	const request = mockRequests.deposits.get(epoch_id)
	const refunded = request?.amount ?? 0n
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			mockRequests.deposits.delete(epoch_id)
			return {
				getTransactionResponse: { status: "SUCCESS" },
				result: refunded,
			}
		},
	}
}

const defaultRequestDepositImpl = async ({ amount }: { amount: bigint }) => {
	const epochId = mockRequests.currentEpoch
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			mockRequests.deposits.set(epochId, { amount, claimed: false })
			return { getTransactionResponse: { status: "SUCCESS" }, result: epochId }
		},
	}
}

const defaultRequestRedeemImpl = async ({ shares }: { shares: bigint }) => {
	const epochId = mockRequests.currentEpoch
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			mockRequests.redeems.set(epochId, { shares, claimed: false })
			return { getTransactionResponse: { status: "SUCCESS" }, result: epochId }
		},
	}
}

const defaultCancelRedeemImpl = async ({ epoch_id }: { epoch_id: bigint }) => {
	const request = mockRequests.redeems.get(epoch_id)
	const returnedShares = request?.shares ?? 0n
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			mockRequests.redeems.delete(epoch_id)
			return {
				getTransactionResponse: { status: "SUCCESS" },
				result: returnedShares,
			}
		},
	}
}

const defaultClaimDepositImpl = async ({ epoch_id }: { epoch_id: bigint }) => {
	const request = mockRequests.deposits.get(epoch_id)
	const sharePrice = mockRequests.epochs.get(epoch_id)?.share_price ?? 0n
	const shares =
		request !== undefined && sharePrice > 0n
			? (request.amount * PRICE_SCALE) / sharePrice
			: 0n
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			if (request !== undefined) {
				mockRequests.deposits.set(epoch_id, { ...request, claimed: true })
			}
			mockShares.balance += shares
			return { getTransactionResponse: { status: "SUCCESS" }, result: shares }
		},
	}
}

const defaultClaimRedeemImpl = async ({ epoch_id }: { epoch_id: bigint }) => {
	const request = mockRequests.redeems.get(epoch_id)
	const sharePrice = mockRequests.epochs.get(epoch_id)?.share_price ?? 0n
	const assets =
		request !== undefined ? (request.shares * sharePrice) / PRICE_SCALE : 0n
	return {
		simulation: undefined,
		signAndSend: async ({
			watcher,
		}: {
			watcher: { onSubmitted: () => void }
		}) => {
			watcher.onSubmitted()
			if (request !== undefined) {
				mockRequests.redeems.set(epoch_id, { ...request, claimed: true })
			}
			mockDeposit.balance += assets
			return { getTransactionResponse: { status: "SUCCESS" }, result: assets }
		},
	}
}

const defaultReadEpochRequestsImpl = async (
	contractId: string,
	controller: string,
	epochIds: bigint[],
) => {
	const reads = new Map<bigint, unknown>()
	for (const epochId of epochIds) {
		reads.set(epochId, {
			epoch: { kind: "value", value: mockRequests.epochs.get(epochId) ?? null },
			deposit: {
				kind: "value",
				value: mockRequests.deposits.get(epochId) ?? null,
			},
			redeem: {
				kind: "value",
				value: mockRequests.redeems.get(epochId) ?? null,
			},
		})
	}
	return reads
}

const resetMockRequests = () => {
	mockRequests.readable = true
	mockRequests.currentEpoch = 2n
	mockRequests.deposits.clear()
	mockRequests.redeems.clear()
	requestDepositMock.mockReset()
	requestDepositMock.mockImplementation(defaultRequestDepositImpl)
	cancelDepositMock.mockReset()
	cancelDepositMock.mockImplementation(defaultCancelDepositImpl)
	claimDepositMock.mockReset()
	claimDepositMock.mockImplementation(defaultClaimDepositImpl)
	requestRedeemMock.mockReset()
	requestRedeemMock.mockImplementation(defaultRequestRedeemImpl)
	cancelRedeemMock.mockReset()
	cancelRedeemMock.mockImplementation(defaultCancelRedeemImpl)
	claimRedeemMock.mockReset()
	claimRedeemMock.mockImplementation(defaultClaimRedeemImpl)
	readEpochRequestsMock.mockReset()
	readEpochRequestsMock.mockImplementation(defaultReadEpochRequestsImpl)
}

beforeEach(() => {
	mockShares.balance = 500_0000000n
	mockDeposit.balance = 3200_0000000n
	mockVault.paused = false
	mockVault.windingDown = false
	mockVault.windDownClaimable = 0n
	mockFigures.uncovered = 0n
	mockIdentity.allowed = true
	mockIdentity.frozen = false
	resetMockRequests()
})

afterEach(() => {
	mockShares.balance = 500_0000000n
	mockDeposit.balance = 3200_0000000n
	mockVault.paused = false
	mockVault.windingDown = false
	mockVault.windDownClaimable = 0n
	mockFigures.uncovered = 0n
	mockIdentity.allowed = true
	mockIdentity.frozen = false
	resetMockRequests()
})

const price = 150000000000000n as Price
const attestedAt = 1757900000n

vi.mock("../config/contracts", () => {
	const contractRows: AddressRow[] = [{ label: "Vault", address: mockVaultId }]
	return { vaultContractId: mockVaultId, contractRows }
})

vi.mock("../config/clients", () => import("../test/fakeClients"))

const figure = (result: bigint) => async () => ({ result })
const address = (result: string | null) => async () => ({ result })

const vault = fakeAsyncVault(
	"liquid_reserve",
	"committed",
	"uncovered",
	"total_economic_supply",
	"net_deployed",
	"governance",
	"manager",
	"treasury",
	"guardian",
	"custodian",
	"current_epoch",
	"paused",
	"wind_down",
	"wind_down_claimable",
	"claim_wind_down",
	"request_deposit",
	"cancel_deposit",
	"claim_deposit",
	"request_redeem",
	"cancel_redeem",
	"claim_redeem",
)
vault.liquid_reserve.mockImplementation(figure(184000000000n))
vault.committed.mockImplementation(figure(62000000000n))
vault.uncovered.mockImplementation(async () => {
	if (mockFigures.uncovered === null) throw new Error("boom")
	return { result: mockFigures.uncovered }
})
vault.total_economic_supply.mockImplementation(figure(100000000000000n))
vault.net_deployed.mockImplementation(figure(50000000000n))
vault.governance.mockImplementation(address(mockGovernanceAddress))
vault.manager.mockImplementation(address(null))
vault.treasury.mockImplementation(address(null))
vault.guardian.mockImplementation(address(null))
vault.custodian.mockImplementation(address(null))
vault.current_epoch.mockImplementation(async () => {
	if (!mockRequests.readable) throw new Error("boom")
	return { result: mockRequests.currentEpoch }
})
vault.paused.mockImplementation(async () => ({ result: mockVault.paused }))
vault.wind_down.mockImplementation(async () => ({
	result: mockVault.windingDown
		? {
				active_at: 1_700_000_000n,
				round: 0,
				status: { tag: "Active" as const, values: undefined },
			}
		: null,
}))
vault.wind_down_claimable.mockImplementation(async () => ({
	result: mockVault.windDownClaimable,
}))

const claimWindDownMock = vault.claim_wind_down
const requestDepositMock = vault.request_deposit
const cancelDepositMock = vault.cancel_deposit
const claimDepositMock = vault.claim_deposit
const requestRedeemMock = vault.request_redeem
const cancelRedeemMock = vault.cancel_redeem
const claimRedeemMock = vault.claim_redeem

const oracle = fakeNavOracle("state", "latest")
oracle.state.mockImplementation(async () => ({
	result: { tag: "Valid" as const, values: undefined },
}))
oracle.latest.mockImplementation(async () => ({
	result: {
		nav_per_share: 150000000000000n,
		expires_at: 1800000000n,
		accepted_at: 1757900000n,
		proof_hash: Buffer.alloc(32, 0xab),
		proof_uri: "",
	},
}))

const identity = fakeIdentityVerifier("verify_identity")
identity.verify_identity.mockImplementation(async () =>
	mockIdentity.allowed
		? { result: undefined }
		: refusedWith(IDENTITY_VERIFICATION_FAILED),
)

const shares = fakeShareToken(
	"balance",
	"symbol",
	"name",
	"identity_verifier",
	"is_frozen",
)
shares.balance.mockImplementation(async () => ({ result: mockShares.balance }))
shares.symbol.mockImplementation(async () => ({
	result: mockSymbols.shareToken,
}))
shares.name.mockImplementation(async () => ({ result: mockSymbols.vaultName }))
shares.identity_verifier.mockImplementation(async () => ({
	result: "CVERIFIER",
}))
shares.is_frozen.mockImplementation(async () => ({
	result: mockIdentity.frozen,
}))

const depositAsset = fakeAsset("symbol", "balance")
depositAsset.symbol.mockImplementation(async () => ({
	result: mockSymbols.token,
}))
depositAsset.balance.mockImplementation(async () => ({
	result: mockDeposit.balance,
}))

const investorAddress = "GINVESTORADDRESS1234567890"

const connectedWallet: WalletContextType = {
	address: investorAddress,
	networkPassphrase,
	balances: {},
	isPending: false,
	updateBalances: async () => {},
	signTransaction: vi.fn() as WalletContextType["signTransaction"],
	signAuthEntry: vi.fn() as WalletContextType["signAuthEntry"],
}

const wrongNetworkWallet: WalletContextType = {
	...connectedWallet,
	networkPassphrase: "different-passphrase",
}

const renderVaultPreview = (
	wallet?: WalletContextType,
): ReturnType<typeof render> => {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	})
	const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) =>
		wallet ? (
			<QueryClientProvider client={queryClient}>
				<WalletContext value={wallet}>{children}</WalletContext>
			</QueryClientProvider>
		) : (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		)
	return render(<VaultPreview />, { wrapper })
}

const settlePreparation = () =>
	act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)))

// Types and presses in one turn, so the delayed preparation cannot run first.
const pressSubscribeWith = async (amount: string) => {
	const input = await screen.findByRole("textbox", {
		name: "Amount to subscribe",
	})
	const subscribe = await screen.findByRole("button", { name: "Subscribe" })
	fireEvent.change(input, { target: { value: amount } })
	fireEvent.click(subscribe)
}

describe("VaultPreview", () => {
	it("renders the action panel in the side column", () => {
		renderVaultPreview()

		const side = screen.getByRole("complementary", { name: "Actions" })
		expect(
			screen.getByRole("heading", { name: "Request a subscription" }),
		).toBeTruthy()
		expect(side.childElementCount).toBeGreaterThan(0)
	})

	it("shows the action panel's pricing note, with no attestation language", () => {
		renderVaultPreview()

		expect(
			screen.getByText("Your request prices at the vault's next update."),
		).toBeTruthy()
		expect(screen.queryByText(/attestation/i)).toBeNull()
	})

	it("renders the header and the Vault row from the same configured address", () => {
		renderVaultPreview()

		expect(screen.getAllByText(shortAddress(mockVaultId))).toHaveLength(2)
	})

	it("does not render a placeholder ticker in the vault summary before the token symbols resolve", () => {
		renderVaultPreview()

		expect(screen.queryByText(/\bTOKEN\b/)).toBeNull()
	})

	it("names the deposit asset's ticker in the vault summary once it resolves", async () => {
		renderVaultPreview()

		expect(
			await screen.findByText(
				"A share claim is ready the moment it prices. A USDC claim waits until the vault's reserve can cover it in full. You may hold one open request per side, and subscribing needs an allowlisted address.",
			),
		).toBeTruthy()
	})

	it("shows no fabricated requests, position, or balance while disconnected", () => {
		renderVaultPreview()

		expect(screen.getByRole("tab", { name: "Ready to claim 0" })).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Waiting 0" })).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Blocked 0" })).toBeTruthy()
		expect(
			screen.getByText("Connect a wallet to see your position."),
		).toBeTruthy()
		expect(screen.queryByText("1,000.00 vTOKEN")).toBeNull()
		expect(screen.queryByText("Operator vault name")).toBeNull()
		expect(screen.getByRole("button", { name: "Connect Wallet" })).toBeTruthy()
	})

	it("shows a checking message before the investor's requests resolve", () => {
		renderVaultPreview(connectedWallet)

		expect(screen.getByText("Checking your requests.")).toBeTruthy()
	})

	it("shows the loaded empty message once a connected investor has no pending requests", async () => {
		renderVaultPreview(connectedWallet)

		expect(
			await screen.findByText(
				"Nothing to claim yet. A request appears here once it is priced, and for USDC, once the reserve covers it in full.",
			),
		).toBeTruthy()
	})

	it("renders a connected investor's live request under Waiting", async () => {
		mockRequests.redeems.set(2n, { shares: 1000_0000000n, claimed: false })
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))

		expect(await screen.findByText("Redemption")).toBeTruthy()
		expect(screen.getByText("1,000.00 vUSDC")).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Waiting 1" })).toBeTruthy()
	})

	it("shows a failed request read distinctly from a genuine empty one", async () => {
		mockRequests.readable = false
		renderVaultPreview(connectedWallet)

		expect(
			await screen.findByText(
				"Could not read your requests. Try again shortly.",
			),
		).toBeTruthy()
		expect(
			screen.queryByText(
				"Nothing to claim yet. A request appears here once it is priced, and for USDC, once the reserve covers it in full.",
			),
		).toBeNull()
	})

	it("clears an open tooltip when another tab is clicked", async () => {
		mockRequests.currentEpoch = 3n
		mockRequests.epochs.set(3n, {
			status: { tag: "Fulfilled" },
			share_price: 0n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.deposits.set(3n, { amount: 500_0000000n, claimed: false })
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Blocked 1" }))
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Why you cannot claim this yet",
			}),
		)
		expect(screen.getByRole("tooltip")).toBeTruthy()

		fireEvent.click(screen.getByRole("tab", { name: "Ready to claim 0" }))
		fireEvent.click(screen.getByRole("tab", { name: "Blocked 1" }))

		expect(screen.queryByRole("tooltip")).toBeNull()
	})

	it("clears an open tooltip when another tab is selected with the keyboard", async () => {
		mockRequests.currentEpoch = 3n
		mockRequests.epochs.set(3n, {
			status: { tag: "Fulfilled" },
			share_price: 0n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.deposits.set(3n, { amount: 500_0000000n, claimed: false })
		renderVaultPreview(connectedWallet)

		const blockedTab = await screen.findByRole("tab", {
			name: "Blocked 1",
		})
		fireEvent.click(blockedTab)
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Why you cannot claim this yet",
			}),
		)
		expect(screen.getByRole("tooltip")).toBeTruthy()

		fireEvent.keyDown(blockedTab, { key: "Home" })
		const readyTab = screen.getByRole("tab", { name: "Ready to claim 0" })
		fireEvent.keyDown(readyTab, { key: "End" })

		expect(screen.queryByRole("tooltip")).toBeNull()
	})

	it("renders the vault name read from the share token's own contract, not a fabricated one", async () => {
		renderVaultPreview()

		expect(
			await screen.findByRole("heading", { name: mockSymbols.vaultName }),
		).toBeTruthy()
	})

	it("reaches subscribe once connected, allowlisted, on the right network and priced", async () => {
		renderVaultPreview(connectedWallet)

		expect(
			await screen.findByRole("button", { name: "Subscribe" }),
		).toBeTruthy()
	})

	it("blocks subscribing before signing while the vault is paused", async () => {
		mockVault.paused = true
		renderVaultPreview(connectedWallet)

		expect(
			await screen.findByText(
				"The vault is not accepting new requests right now.",
			),
		).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull()
	})

	it("reaches the Redeem tab while the vault is paused", async () => {
		mockVault.paused = true
		renderVaultPreview(connectedWallet)

		await screen.findByText(
			"The vault is not accepting new requests right now.",
		)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))

		expect(await screen.findByRole("button", { name: "Redeem" })).toBeTruthy()
		expect(
			screen.queryByText("The vault is not accepting new requests right now."),
		).toBeNull()
	})

	it("blocks subscribing before signing with a subscription already open in the current batch", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 100_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		expect(
			await screen.findByText("You already have a subscription request open."),
		).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull()
	})

	it("reads and renders the connected address's share balance, using the share token's own reported symbol", async () => {
		renderVaultPreview(connectedWallet)

		expect(await screen.findByText("500.00 vUSDC")).toBeTruthy()
	})

	it("renders a genuine zero balance as a formatted zero, not the absence indicator", async () => {
		mockShares.balance = 0n
		renderVaultPreview(connectedWallet)

		expect(await screen.findByText("0.00 vUSDC")).toBeTruthy()
		expect(screen.queryByText("—")).toBeNull()
	})

	it("reads and renders the connected address's deposit asset balance for the subscribe side", async () => {
		renderVaultPreview(connectedWallet)

		expect(await screen.findByText("Balance 3,200.00")).toBeTruthy()
	})

	it("reads and renders the connected address's share balance for the redeem side", async () => {
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))

		expect(await screen.findByText("Balance 500.00")).toBeTruthy()
	})

	it("shows the same exact balance in the position card and the balance label", async () => {
		mockShares.balance = 952380952n
		renderVaultPreview(connectedWallet)

		expect(await screen.findByText("95.2380952 vUSDC")).toBeTruthy()

		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))

		expect(await screen.findByText("Balance 95.2380952")).toBeTruthy()
	})

	it("computes the subscribe estimate from the oracle's own attested price, not a fabricated one", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})

		fireEvent.change(input, { target: { value: "150" } })

		expect(await screen.findByText("≈ 100.00 vUSDC")).toBeTruthy()
	})

	it("reaches the vault with the shares the investor entered when Redeem is pressed", async () => {
		renderVaultPreview(connectedWallet)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const input = await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Redeem" }))

		await waitFor(() => expect(requestRedeemMock).toHaveBeenCalledTimes(1))
		expect(requestRedeemMock).toHaveBeenCalledWith({
			holder: investorAddress,
			shares: 150_0000000n,
		})
	})

	it("prepares the subscription only once the amount fits the balance", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})

		fireEvent.change(input, { target: { value: "5000" } })
		await settlePreparation()

		expect(requestDepositMock).not.toHaveBeenCalled()

		fireEvent.change(input, { target: { value: "100" } })

		await waitFor(() => expect(requestDepositMock).toHaveBeenCalledTimes(1), {
			timeout: 2000,
		})
		expect(requestDepositMock).toHaveBeenCalledWith({
			holder: investorAddress,
			amount: 100_0000000n,
		})
	})

	it("does not prepare while the wallet is on the wrong network", async () => {
		renderVaultPreview(wrongNetworkWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})

		fireEvent.change(input, { target: { value: "100" } })
		await settlePreparation()

		expect(requestDepositMock).not.toHaveBeenCalled()
	})

	it("prepares the hook of whichever side the investor switches to", async () => {
		renderVaultPreview(connectedWallet)
		const subscribe = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(subscribe, { target: { value: "100" } })

		await waitFor(() => expect(requestDepositMock).toHaveBeenCalledTimes(1), {
			timeout: 2000,
		})
		expect(requestRedeemMock).not.toHaveBeenCalled()

		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const redeem = await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})
		fireEvent.change(redeem, { target: { value: "100" } })

		await waitFor(() => expect(requestRedeemMock).toHaveBeenCalledTimes(1), {
			timeout: 2000,
		})
		expect(requestRedeemMock).toHaveBeenCalledWith({
			holder: investorAddress,
			shares: 100_0000000n,
		})
		expect(requestDepositMock).toHaveBeenCalledTimes(1)
	})

	it("reflects a confirmed redemption request in the request list without a manual refresh", async () => {
		renderVaultPreview(connectedWallet)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const input = await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Redeem" }))

		expect(
			await screen.findByRole("heading", {
				name: "Redemption request submitted",
			}),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		expect(await screen.findByText("Redemption")).toBeTruthy()
		expect(screen.getByText("150.00 vUSDC")).toBeTruthy()
	})

	it("clears the amount field once the redemption request confirms, so a second press cannot duplicate it", async () => {
		renderVaultPreview(connectedWallet)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const input = (await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})) as HTMLInputElement
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Redeem" }))

		expect(
			await screen.findByRole("heading", {
				name: "Redemption request submitted",
			}),
		).toBeTruthy()
		await waitFor(() => expect(input.value).toBe(""))
	})

	it("shows the exact amount it signed in the modal, not a rounded one", async () => {
		renderVaultPreview(connectedWallet)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const input = await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})
		fireEvent.change(input, { target: { value: "95.2380952" } })

		fireEvent.click(await screen.findByRole("button", { name: "Redeem" }))

		expect(
			await screen.findByRole("heading", {
				name: "Redemption request submitted",
			}),
		).toBeTruthy()
		expect(
			screen.getByText("95.2380952 vUSDC prices at the vault's next update."),
		).toBeTruthy()
		expect(screen.queryByText(/95\.24/)).toBeNull()
	})

	it("shows a switch-network control, distinct from connect, when the wallet is on the wrong network", async () => {
		renderVaultPreview(wrongNetworkWallet)

		expect(
			await screen.findByRole("button", { name: /Switch to/ }),
		).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Connect Wallet" })).toBeNull()
	})

	it("states the settlement rules in the vault explainer, with no batch language", () => {
		renderVaultPreview()

		expect(screen.getByText(/one open request per side/i)).toBeTruthy()
		expect(screen.queryByText(/batch/i)).toBeNull()
	})

	it("renders the liquidity figures the vault reports, scaled and grouped", async () => {
		renderVaultPreview()

		expect(await screen.findByText("18,400.00")).toBeTruthy()
		expect(screen.getByText("6,200.00")).toBeTruthy()
		expect(screen.getByText("0.00")).toBeTruthy()
	})

	it("renders the vault size figures in the explainer", async () => {
		renderVaultPreview()

		expect(await screen.findByText("10,000,000.00")).toBeTruthy()
		expect(screen.getByText("5,000.00")).toBeTruthy()
	})

	it("renders the authority addresses the vault reports, unavailable when unreadable and the custodian as not set", async () => {
		renderVaultPreview()

		expect(
			await screen.findByText(shortAddress(mockGovernanceAddress)),
		).toBeTruthy()
		expect(screen.getAllByText("Unavailable")).toHaveLength(3)
		expect(screen.getByText("Not set")).toBeTruthy()
	})

	it("renders the share price the oracle attests once the NAV classifies as valid", async () => {
		renderVaultPreview()

		expect(
			await screen.findByText(formatScaled(price, PRICE_DECIMALS, 4)),
		).toBeTruthy()
		expect(screen.getByText(`Attested ${formatDate(attestedAt)}`)).toBeTruthy()
	})

	it("reaches the vault with the amount the investor entered when Subscribe is pressed", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		await waitFor(() => expect(requestDepositMock).toHaveBeenCalledTimes(1))
		expect(requestDepositMock).toHaveBeenCalledWith({
			holder: investorAddress,
			amount: 150_0000000n,
		})
	})

	it("simulates the subscription in the background once a valid amount settles", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "1" } })
		fireEvent.change(input, { target: { value: "15" } })
		fireEvent.change(input, { target: { value: "150" } })

		await waitFor(() => expect(requestDepositMock).toHaveBeenCalledTimes(1))
		expect(requestDepositMock).toHaveBeenCalledWith({
			holder: investorAddress,
			amount: 150_0000000n,
		})
	})

	it("does not simulate an amount that cannot be submitted", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "0" } })

		await new Promise((resolve) => setTimeout(resolve, 600))

		expect(requestDepositMock).not.toHaveBeenCalled()
	})

	it("reflects a confirmed subscription in the request list without a manual refresh", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Request submitted" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		expect(await screen.findByText("Subscription")).toBeTruthy()
		expect(screen.getByText("150.00 USDC")).toBeTruthy()
	})

	it("opens the modal before the wallet is ever asked to sign, so the Subscribe button cannot be pressed again", async () => {
		requestDepositMock.mockImplementationOnce(() => new Promise(() => {}))
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })
		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Preparing your request" }),
		).toBeTruthy()
	})

	it("does not cancel anything when the modal is dismissed mid-flight, and the request still confirms", async () => {
		let resolveSend!: () => void
		const gate = new Promise<void>((resolve) => {
			resolveSend = resolve
		})
		// Later calls are the page simulating the amount still typed; none may be sent.
		const sendAgain = vi.fn()
		requestDepositMock.mockImplementation(async () => ({
			simulation: undefined,
			signAndSend: sendAgain,
		}))
		requestDepositMock.mockImplementationOnce(
			async ({ amount }: { amount: bigint }) => ({
				simulation: undefined,
				signAndSend: async ({
					watcher,
				}: {
					watcher: { onSubmitted: () => void }
				}) => {
					watcher.onSubmitted()
					await gate
					mockRequests.deposits.set(mockRequests.currentEpoch, {
						amount,
						claimed: false,
					})
					return {
						getTransactionResponse: { status: "SUCCESS" },
						result: mockRequests.currentEpoch,
					}
				},
			}),
		)
		renderVaultPreview(connectedWallet)
		await pressSubscribeWith("150")

		expect(
			await screen.findByRole("heading", { name: "Sending your request" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))
		expect(screen.queryByRole("dialog")).toBeNull()

		resolveSend()

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		expect(await screen.findByText("Subscription")).toBeTruthy()
		expect(screen.getByText("150.00 USDC")).toBeTruthy()
		expect(sendAgain).not.toHaveBeenCalled()
		expect(screen.queryByRole("dialog")).toBeNull()
	})

	it("reconnects to a still-settling submission instead of leaving Subscribe dead after a mid-flight dismissal", async () => {
		let resolveSend!: () => void
		const gate = new Promise<void>((resolve) => {
			resolveSend = resolve
		})
		requestDepositMock.mockImplementationOnce(
			async ({ amount }: { amount: bigint }) => ({
				simulation: undefined,
				signAndSend: async ({
					watcher,
				}: {
					watcher: { onSubmitted: () => void }
				}) => {
					watcher.onSubmitted()
					await gate
					mockRequests.deposits.set(mockRequests.currentEpoch, {
						amount,
						claimed: false,
					})
					return {
						getTransactionResponse: { status: "SUCCESS" },
						result: mockRequests.currentEpoch,
					}
				},
			}),
		)
		renderVaultPreview(connectedWallet)
		await pressSubscribeWith("150")

		expect(
			await screen.findByRole("heading", { name: "Sending your request" }),
		).toBeTruthy()
		fireEvent.click(screen.getByRole("button", { name: "Close" }))
		expect(screen.queryByRole("dialog")).toBeNull()

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Sending your request" }),
		).toBeTruthy()
		expect(requestDepositMock).toHaveBeenCalledTimes(1)

		resolveSend()

		expect(
			await screen.findByRole("heading", { name: "Request submitted" }),
		).toBeTruthy()
	})

	it("retries with the amount actually submitted, not a since-edited field", async () => {
		requestDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: vi
				.fn()
				.mockRejectedValue(
					new AssembledTransaction.Errors.UserRejected("User declined access"),
				),
		}))
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })
		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "You declined the request" }),
		).toBeTruthy()

		fireEvent.change(input, { target: { value: "999" } })
		fireEvent.click(screen.getByRole("button", { name: "Try again" }))

		await waitFor(() => expect(requestDepositMock).toHaveBeenCalledTimes(2))
		expect(requestDepositMock).toHaveBeenLastCalledWith({
			holder: investorAddress,
			amount: 150_0000000n,
		})
	})

	it("retries redemption with the shares actually submitted, not a since-edited field", async () => {
		requestRedeemMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: vi
				.fn()
				.mockRejectedValue(
					new AssembledTransaction.Errors.UserRejected("User declined access"),
				),
		}))
		renderVaultPreview(connectedWallet)
		fireEvent.click(await screen.findByRole("tab", { name: "Redeem" }))
		const input = await screen.findByRole("textbox", {
			name: "Amount to redeem",
		})
		fireEvent.change(input, { target: { value: "150" } })
		fireEvent.click(await screen.findByRole("button", { name: "Redeem" }))

		expect(
			await screen.findByRole("heading", { name: "You declined the request" }),
		).toBeTruthy()

		fireEvent.change(input, { target: { value: "999" } })
		fireEvent.click(screen.getByRole("button", { name: "Try again" }))

		await waitFor(() => expect(requestRedeemMock).toHaveBeenCalledTimes(2))
		expect(requestRedeemMock).toHaveBeenLastCalledWith({
			holder: investorAddress,
			shares: 150_0000000n,
		})
	})

	it("blocks a second subscription once the first confirms, so a second press cannot duplicate it", async () => {
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Request submitted" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(
			await screen.findByText("You already have a subscription request open."),
		).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull()
	})

	it("clears the amount field once the subscription confirms, so a second press cannot duplicate it", async () => {
		requestDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: async () => ({
				getTransactionResponse: { status: "SUCCESS" },
				result: mockRequests.currentEpoch,
			}),
		}))
		renderVaultPreview(connectedWallet)
		const input = (await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})) as HTMLInputElement
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Request submitted" }),
		).toBeTruthy()
		await waitFor(() => expect(input.value).toBe(""))
	})

	it("reads a declined signature as a choice and offers to try again", async () => {
		requestDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: vi
				.fn()
				.mockRejectedValue(
					new AssembledTransaction.Errors.UserRejected("User declined access"),
				),
		}))
		renderVaultPreview(connectedWallet)
		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })

		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", {
				name: "You declined the request",
			}),
		).toBeTruthy()
		expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy()
	})

	it("offers a Cancel action on a waiting subscription", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))

		expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy()
	})

	it("reaches cancel_deposit with the request's own batch when Cancel is pressed", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		await waitFor(() => expect(cancelDepositMock).toHaveBeenCalledTimes(1))
		expect(cancelDepositMock).toHaveBeenCalledWith({
			holder: investorAddress,
			epoch_id: mockRequests.currentEpoch,
		})
	})

	it("shows the cancellation modal with the request's own amount while it is in flight", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
		let resolveSend!: () => void
		const gate = new Promise<void>((resolve) => {
			resolveSend = resolve
		})
		cancelDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: async ({
				watcher,
			}: {
				watcher: { onSubmitted: () => void }
			}) => {
				watcher.onSubmitted()
				await gate
				return {
					getTransactionResponse: { status: "SUCCESS" },
					result: 150_0000000n,
				}
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(
			await screen.findByRole("heading", { name: "Sending your cancellation" }),
		).toBeTruthy()
		expect(screen.getByText(/150\.00 USDC/)).toBeTruthy()

		resolveSend()
		await screen.findByRole("heading", { name: "Request cancelled" })
	})

	it("never mounts more than one transaction dialog at once", async () => {
		mockRequests.epochs.set(1n, {
			status: { tag: "Pending" },
			share_price: 0n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.deposits.set(1n, { amount: 150_0000000n, claimed: false })
		requestDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: () => new Promise<never>(() => {}),
		}))
		renderVaultPreview(connectedWallet)

		const input = await screen.findByRole("textbox", {
			name: "Amount to subscribe",
		})
		fireEvent.change(input, { target: { value: "150" } })
		fireEvent.click(await screen.findByRole("button", { name: "Subscribe" }))

		expect(
			await screen.findByRole("heading", { name: "Confirm in your wallet" }),
		).toBeTruthy()

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(screen.getAllByRole("dialog")).toHaveLength(1)
	})

	it("removes a cancelled request from the list without a manual refresh", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(
			await screen.findByRole("heading", { name: "Request cancelled" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(await screen.findByRole("tab", { name: "Waiting 0" })).toBeTruthy()
	})

	const sealedEpoch = 9n

	const setSealedSubscription = (closedAt: bigint) => {
		mockRequests.currentEpoch = sealedEpoch + 1n
		mockRequests.epochs.set(sealedEpoch, {
			status: { tag: "Pending" },
			share_price: 0n,
			priceable_at: closedAt + 3600n,
			closed_at: closedAt,
		})
		mockRequests.epochs.set(sealedEpoch + 1n, {
			status: { tag: "Open" },
			share_price: 0n,
			priceable_at: 0n,
		})
		mockRequests.deposits.set(sealedEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
	}

	it("hides Cancel on a sealed subscription once a price attested after its close is readable", async () => {
		setSealedSubscription(attestedAt - 60n)
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Waiting 1" }))

		expect(await screen.findByText("Pending")).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()
	})

	it("offers Cancel on a sealed subscription while the vault is paused, since no price is readable", async () => {
		setSealedSubscription(attestedAt - 60n)
		mockVault.paused = true
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Waiting 1" }))

		expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy()
	})

	it("offers Cancel on a sealed subscription priced only before its close", async () => {
		setSealedSubscription(attestedAt + 60n)
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Waiting 1" }))

		expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy()
	})

	it("offers Cancel on a sealed subscription during a wind-down, even with a readable price", async () => {
		setSealedSubscription(attestedAt - 60n)
		mockVault.windingDown = true
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Waiting 1" }))

		expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy()
	})

	it("shows a frozen holder's open subscription as held, with no Cancel", async () => {
		mockRequests.deposits.set(mockRequests.currentEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
		mockIdentity.frozen = true
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Blocked 1" }))

		expect(await screen.findByText("Held")).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()
		fireEvent.click(
			screen.getByRole("button", { name: "Why this request is held" }),
		)
		expect(screen.getByText(/held until the freeze is lifted/)).toBeTruthy()
	})

	it("offers a Cancel action on a waiting redemption", async () => {
		mockRequests.redeems.set(mockRequests.currentEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))

		expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy()
	})

	it("reaches cancel_redeem with the request's own batch when Cancel is pressed on a redemption", async () => {
		mockRequests.redeems.set(mockRequests.currentEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		await waitFor(() => expect(cancelRedeemMock).toHaveBeenCalledTimes(1))
		expect(cancelRedeemMock).toHaveBeenCalledWith({
			holder: investorAddress,
			epoch_id: mockRequests.currentEpoch,
		})
	})

	it("shows the redemption cancellation modal with the request's own shares, in the share ticker, while it is in flight", async () => {
		mockRequests.redeems.set(mockRequests.currentEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
		let resolveSend!: () => void
		const gate = new Promise<void>((resolve) => {
			resolveSend = resolve
		})
		cancelRedeemMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: async ({
				watcher,
			}: {
				watcher: { onSubmitted: () => void }
			}) => {
				watcher.onSubmitted()
				await gate
				return {
					getTransactionResponse: { status: "SUCCESS" },
					result: 150_0000000n,
				}
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(
			await screen.findByRole("heading", { name: "Sending your cancellation" }),
		).toBeTruthy()
		expect(screen.getByText(/150\.00 vUSDC/)).toBeTruthy()

		resolveSend()
		await screen.findByRole("heading", { name: "Request cancelled" })
	})

	it("removes a cancelled redemption from the list without a manual refresh", async () => {
		mockRequests.redeems.set(mockRequests.currentEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: /^Waiting/ }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(
			await screen.findByRole("heading", { name: "Request cancelled" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(await screen.findByRole("tab", { name: "Waiting 0" })).toBeTruthy()
	})

	const readyDepositEpoch = 5n

	const setReadyDeposit = () => {
		mockRequests.currentEpoch = readyDepositEpoch
		mockRequests.epochs.set(readyDepositEpoch, {
			status: { tag: "Fulfilled" },
			share_price: 1_00000000000000n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.deposits.set(readyDepositEpoch, {
			amount: 150_0000000n,
			claimed: false,
		})
	}

	it("offers a Claim action on a ready, priced deposit", async () => {
		setReadyDeposit()
		renderVaultPreview(connectedWallet)

		expect(await screen.findByRole("button", { name: "Claim" })).toBeTruthy()
	})

	it("reaches claim_deposit with the request's own batch when Claim is pressed", async () => {
		setReadyDeposit()
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		await waitFor(() => expect(claimDepositMock).toHaveBeenCalledTimes(1))
		expect(claimDepositMock).toHaveBeenCalledWith({
			holder: investorAddress,
			epoch_id: readyDepositEpoch,
		})
	})

	it("shows the claim modal with the shares minted once confirmed", async () => {
		setReadyDeposit()
		let resolveSend!: () => void
		const gate = new Promise<void>((resolve) => {
			resolveSend = resolve
		})
		claimDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: async ({
				watcher,
			}: {
				watcher: { onSubmitted: () => void }
			}) => {
				watcher.onSubmitted()
				await gate
				mockRequests.deposits.set(readyDepositEpoch, {
					amount: 150_0000000n,
					claimed: true,
				})
				mockShares.balance += 150_0000000n
				return {
					getTransactionResponse: { status: "SUCCESS" },
					result: 150_0000000n,
				}
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "Sending your claim" }),
		).toBeTruthy()

		resolveSend()
		expect(
			await screen.findByRole("heading", { name: "Shares claimed" }),
		).toBeTruthy()
		expect(screen.getByText(/150\.00 vUSDC/)).toBeTruthy()
	})

	it("removes a claimed request from the ready list without a manual refresh", async () => {
		setReadyDeposit()
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "Shares claimed" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(
			await screen.findByRole("tab", { name: "Ready to claim 0" }),
		).toBeTruthy()
	})

	it("reflects the newly minted shares in the position without a manual refresh", async () => {
		setReadyDeposit()
		renderVaultPreview(connectedWallet)
		expect(await screen.findByText("500.00 vUSDC")).toBeTruthy()

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))
		expect(
			await screen.findByRole("heading", { name: "Shares claimed" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(await screen.findByText("650.00 vUSDC")).toBeTruthy()
	})

	it("tells the investor their deposit was returned instead of shares issued on a zero-share claim", async () => {
		mockRequests.currentEpoch = 4n
		mockRequests.epochs.set(4n, {
			status: { tag: "Fulfilled" },
			share_price: 1_00000000000000n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.deposits.set(4n, { amount: 150_0000000n, claimed: false })
		claimDepositMock.mockImplementationOnce(async () => ({
			simulation: undefined,
			signAndSend: async ({
				watcher,
			}: {
				watcher: { onSubmitted: () => void }
			}) => {
				watcher.onSubmitted()
				mockRequests.deposits.set(4n, { amount: 150_0000000n, claimed: true })
				return { getTransactionResponse: { status: "SUCCESS" }, result: 0n }
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "Deposit returned" }),
		).toBeTruthy()
		expect(screen.getByText(/150\.00 USDC/)).toBeTruthy()
	})

	it("lets a delisted investor claim a ready deposit, saying the shares queue as a redemption", async () => {
		setReadyDeposit()
		mockIdentity.allowed = false
		renderVaultPreview(connectedWallet)

		fireEvent.click(
			await screen.findByRole("tab", { name: "Ready to claim 1" }),
		)

		expect(await screen.findByRole("button", { name: "Claim" })).toBeTruthy()
		expect(screen.getByText(/queued as a redemption/)).toBeTruthy()
	})

	it("shows a frozen investor's ready deposit as held, with no Claim", async () => {
		setReadyDeposit()
		mockIdentity.frozen = true
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Blocked 1" }))

		expect(await screen.findByText("Held")).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Claim" })).toBeNull()
	})

	it("offers a wind-down claim under Ready to claim and pays it through claim_wind_down", async () => {
		mockVault.windingDown = true
		mockVault.windDownClaimable = 25_0000000n
		claimWindDownMock.mockImplementation(async () => ({
			simulation: undefined,
			signAndSend: async ({
				watcher,
			}: {
				watcher: { onSubmitted: () => void }
			}) => {
				watcher.onSubmitted()
				mockVault.windDownClaimable = 0n
				return {
					getTransactionResponse: { status: "SUCCESS" },
					result: 25_0000000n,
				}
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(
			await screen.findByRole("tab", { name: "Ready to claim 1" }),
		)
		expect(screen.getByText("Wind-down claim")).toBeTruthy()
		fireEvent.click(screen.getByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "USDC claimed" }),
		).toBeTruthy()
		expect(claimWindDownMock).toHaveBeenCalledWith({
			holder: investorAddress,
		})
		expect(
			await screen.findByRole("tab", { name: "Ready to claim 0" }),
		).toBeTruthy()
	})

	it("shows a frozen holder's wind-down claim as held at zero", async () => {
		mockVault.windingDown = true
		mockIdentity.frozen = true
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Blocked 1" }))

		expect(await screen.findByText("Wind-down claim")).toBeTruthy()
		expect(screen.getByText("Held")).toBeTruthy()
		expect(screen.getByText("0.00 USDC")).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Claim" })).toBeNull()
	})

	it("tells an investor cancelling a redemption in a wind-down that the shares move into the wind-down claim", async () => {
		mockVault.windingDown = true
		mockRequests.redeems.set(mockRequests.currentEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
		cancelRedeemMock.mockImplementation(async () => ({
			simulation: undefined,
			signAndSend: () => new Promise(() => {}),
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("tab", { name: "Waiting 1" }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

		expect(await screen.findByText(/into your wind-down claim/)).toBeTruthy()
	})

	const readyRedeemEpoch = 7n

	const setReadyRedeem = () => {
		mockRequests.currentEpoch = readyRedeemEpoch
		mockRequests.epochs.set(readyRedeemEpoch, {
			status: { tag: "Fulfilled" },
			share_price: 1_00000000000000n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.redeems.set(readyRedeemEpoch, {
			shares: 150_0000000n,
			claimed: false,
		})
	}

	it("offers a Claim action on a ready, priced redemption", async () => {
		setReadyRedeem()
		renderVaultPreview(connectedWallet)

		expect(await screen.findByRole("button", { name: "Claim" })).toBeTruthy()
	})

	it("reaches claim_redeem with the request's own epoch when Claim is pressed", async () => {
		setReadyRedeem()
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		await waitFor(() => expect(claimRedeemMock).toHaveBeenCalledTimes(1))
		expect(claimRedeemMock).toHaveBeenCalledWith({
			holder: investorAddress,
			epoch_id: readyRedeemEpoch,
		})
	})

	it("shows the claim-redeem modal with the asset amount and ticker once confirmed", async () => {
		setReadyRedeem()
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "USDC claimed" }),
		).toBeTruthy()
		expect(screen.getByText(/150\.00 USDC/)).toBeTruthy()
	})

	it("shows the exact amount owed in the claim-redeem modal, not rounded to two decimals", async () => {
		const epoch = 9n
		mockRequests.currentEpoch = epoch
		mockRequests.epochs.set(epoch, {
			status: { tag: "Fulfilled" },
			share_price: 1_00000000000000n,
			priceable_at: 1_700_003_600n,
		})
		mockRequests.redeems.set(epoch, { shares: 952380952n, claimed: false })
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(await screen.findByText(/95\.2380952 USDC/)).toBeTruthy()
	})

	it("removes a claimed redemption from the ready list without a manual refresh", async () => {
		setReadyRedeem()
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByRole("heading", { name: "USDC claimed" }),
		).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Close" }))

		expect(
			await screen.findByRole("tab", { name: "Ready to claim 0" }),
		).toBeTruthy()
	})

	it("names the vault's own shortfall on a ClaimNotCovered refusal when it can read it", async () => {
		setReadyRedeem()
		mockFigures.uncovered = 5000_0000000n
		claimRedeemMock.mockImplementationOnce(async () => ({
			simulation: { error: simulationError(VaultError, "ClaimNotCovered") },
			signAndSend: async () => {
				throw new Error("should not sign a refused simulation")
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByText(
				"The vault is 5,000.00 USDC short of covering every priced claim and, in a wind-down, the payouts holders have yet to collect. Try again once the reserve catches up.",
			),
		).toBeTruthy()
	})

	it("keeps the untickered ClaimNotCovered refusal when the vault's shortfall cannot be read", async () => {
		setReadyRedeem()
		mockFigures.uncovered = null
		claimRedeemMock.mockImplementationOnce(async () => ({
			simulation: { error: simulationError(VaultError, "ClaimNotCovered") },
			signAndSend: async () => {
				throw new Error("should not sign a refused simulation")
			},
		}))
		renderVaultPreview(connectedWallet)

		fireEvent.click(await screen.findByRole("button", { name: "Claim" }))

		expect(
			await screen.findByText(
				"The vault does not yet hold enough USDC in reserve to cover this claim. Try again shortly.",
			),
		).toBeTruthy()
	})
})
