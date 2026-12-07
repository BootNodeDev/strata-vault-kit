import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import App from "./App"
import type * as UseAdminAuthority from "./hooks/useAdminAuthority"
import { type AdminAuthority } from "./hooks/useAdminAuthority"
import { NotificationProvider } from "./providers/NotificationProvider"
import {
	WalletContext,
	type WalletContextType,
} from "./providers/WalletProvider"

const { useAdminAuthorityMock } = vi.hoisted(() => ({
	useAdminAuthorityMock: vi.fn(),
}))

vi.mock("./hooks/useAdminAuthority", async (importOriginal) => {
	const actual = await importOriginal<typeof UseAdminAuthority>()
	return { ...actual, useAdminAuthority: useAdminAuthorityMock }
})

const disconnectedWallet: WalletContextType = {
	address: undefined,
	networkPassphrase: undefined,
	balances: {},
	isPending: false,
	updateBalances: async () => {},
	signTransaction: vi.fn() as WalletContextType["signTransaction"],
	signAuthEntry: vi.fn() as WalletContextType["signAuthEntry"],
}

const disconnectedAuthority: AdminAuthority = {
	status: "disconnected",
	surfaces: new Set(),
	grantedBy: {
		cycle: [],
		compliance: [],
		emergency: [],
		configuration: [],
		governance: [],
	},
	grants: [],
	signersUnknown: false,
	signersLoading: false,
	registryComplianceUnknown: false,
	addresses: { oracle: null, shareToken: null, identityVerifier: null },
	holders: {
		"vault governance": [],
		"vault manager": [],
		"vault treasury": [],
		"vault guardian": [],
		"oracle attester": [],
		"oracle guardian": [],
		"oracle admin": [],
		"share-token compliance": [],
		"identity-registry compliance": [],
		"share-token manager": [],
		"share-token admin": [],
		"vault pending admin": [],
		"oracle pending admin": [],
		"share-token pending admin": [],
	},
}

const renderAt = (path: string) => {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	})
	return render(
		<QueryClientProvider client={queryClient}>
			<WalletContext value={disconnectedWallet}>
				<NotificationProvider>
					<MemoryRouter initialEntries={[path]}>
						<App />
					</MemoryRouter>
				</NotificationProvider>
			</WalletContext>
		</QueryClientProvider>,
	)
}

describe("App", () => {
	it("renders the admin panel inside the app layout at /admin", () => {
		useAdminAuthorityMock.mockReturnValue(disconnectedAuthority)
		renderAt("/admin")

		expect(screen.getByText("Strata Vault Kit")).toBeTruthy()
		expect(
			screen.getByText("Connect a wallet to operate this vault."),
		).toBeTruthy()
		expect(
			screen.getByText(
				"Reference deployment — not audited, takes no outside investor funds.",
			),
		).toBeTruthy()
		expect(screen.getByText("GitHub")).toBeTruthy()
	})

	it("serves the public signing page inside the app layout", () => {
		useAdminAuthorityMock.mockReturnValue(disconnectedAuthority)
		renderAt("/sign")

		expect(screen.getByText("Strata Vault Kit")).toBeTruthy()
		expect(
			screen.getByText("This link does not carry a valid transaction."),
		).toBeTruthy()
	})

	it("serves the admin panel at a surface path too", () => {
		useAdminAuthorityMock.mockReturnValue(disconnectedAuthority)
		renderAt("/admin/cycle")

		expect(
			screen.getByText("Connect a wallet to operate this vault."),
		).toBeTruthy()
	})
})
