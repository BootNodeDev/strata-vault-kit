import { readFileSync } from "node:fs"

import { expect, test, type Locator, type Page } from "@playwright/test"

import { Client as VaultClient } from "../../app-lib/clients/async_vault/dist/index.js"
import { Client as OracleClient } from "../../app-lib/clients/nav_oracle/dist/index.js"

// The harness's deployment record: the app under test must be built against these ids.
const record = JSON.parse(
	readFileSync(process.env.E2E_DEPLOYMENT ?? "", "utf8"),
) as {
	configuration?: string
	contracts: Record<string, string>
	asset: { contract: string }
}

const network = {
	rpcUrl: "http://localhost:8000/rpc",
	networkPassphrase: "Standalone Network ; February 2017",
	allowHttp: true,
}
const vault = new VaultClient({
	...network,
	contractId: record.contracts.async_vault ?? "",
})
const oracle = new OracleClient({
	...network,
	contractId: record.contracts.nav_oracle ?? "",
})

// The app's own rendering: the integer part grouped, the fraction truncated.
function scaled(value: bigint, decimals: number, digits: number): string {
	const negative = value < 0n
	const magnitude = negative ? -value : value
	const divisor = 10n ** BigInt(decimals)
	const fraction = (magnitude % divisor)
		.toString()
		.padStart(decimals, "0")
		.slice(0, digits)
	const integer = (magnitude / divisor).toLocaleString("en-US")
	return `${negative ? "-" : ""}${integer}.${fraction}`
}
const amount = (value: bigint) => scaled(value, 7, 2)
const short = (address: string) =>
	`${address.slice(0, 4)}...${address.slice(-4)}`

// A label's row or cell reads the label, then its value.
const shows = (scope: Page | Locator, label: string, value: string) =>
	expect(
		scope.getByText(label, { exact: true }).first().locator(".."),
	).toContainText(label + value)

// A record from before configurations has none: it used the default.
test.describe(`a deployment under the ${record.configuration ?? "default"} configuration`, () => {
	test("the investor page shows the price and the reserve the chain holds", async ({
		page,
	}) => {
		const [state, latest, liquid, committed, uncovered, supply, deployed] =
			await Promise.all([
				oracle.state().then((tx) => tx.result.tag),
				oracle.latest().then((tx) => tx.result),
				vault.liquid_reserve().then((tx) => tx.result),
				vault.committed().then((tx) => tx.result),
				vault.uncovered().then((tx) => tx.result),
				vault.total_economic_supply().then((tx) => tx.result),
				vault.net_deployed().then((tx) => tx.result),
			])
		await page.goto("/")

		// The app shows no price both for an expired report and for a failed read.
		expect(
			state,
			"CI runs this after test:sep40, which leaves a valid report",
		).toBe("Valid")
		await shows(
			page,
			"Share price",
			`${scaled(latest.nav_per_share, 14, 4)}Attested`,
		)
		await shows(page, "Withdrawable", amount(liquid))
		await shows(page, "Committed", amount(committed))
		await shows(page, "Uncovered · vault", amount(uncovered))
		const about = page.locator("#about")
		await shows(about, "Economic supply", amount(supply))
		await shows(about, "Net deployed", amount(deployed))
	})

	test("the investor page names the authorities the vault reports", async ({
		page,
	}) => {
		const roles = {
			Governance: (await vault.governance()).result,
			Manager: (await vault.manager()).result,
			Treasury: (await vault.treasury()).result,
			Guardian: (await vault.guardian()).result,
			Custodian: (await vault.custodian()).result,
		}
		await page.goto("/")

		const about = page.locator("#about")
		for (const [label, address] of Object.entries(roles)) {
			expect(address, label).toBeTruthy()
			await shows(about, label, short(address ?? ""))
		}
	})

	test("the investor page lists the contracts of the deployment", async ({
		page,
	}) => {
		const contracts = {
			Vault: record.contracts.async_vault,
			"Share token": record.contracts.share_token,
			"NAV oracle": record.contracts.nav_oracle,
			"Identity verifier": record.contracts.identity_verifier,
			Compliance: record.contracts.compliance,
			"Deposit asset": record.asset.contract,
		}
		await page.goto("/")

		const about = page.locator("#about")
		for (const [label, id] of Object.entries(contracts)) {
			await shows(about, label, short(id ?? ""))
		}
	})
})
