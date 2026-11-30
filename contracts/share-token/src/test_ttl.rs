//! A new balance, supply, freeze or role entry gets its full TTL in the call that creates it.

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short,
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    Address, Env, IntoVal, String, Symbol, Val,
};
use stellar_access::access_control::{AccessControlStorageKey, ROLE_EXTEND_AMOUNT};
use stellar_tokens::{
    fungible::{
        total_supply::TotalSupplyStorageKey, FungibleStorageKey, BALANCE_EXTEND_AMOUNT,
        TOTAL_SUPPLY_EXTEND_AMOUNT,
    },
    rwa::{identity_verification, RWAError, RWAStorageKey, FROZEN_EXTEND_AMOUNT},
};
use strata_timelock::{Clock, MIN_DELAY};

use crate::{ShareToken, ShareTokenClient, TokenChange};
use compliance::{Compliance, ComplianceClient};

/// Testnet's minimum lifetime of a new persistent entry, in ledgers.
const TESTNET_MIN_PERSISTENT_TTL: u32 = 120_960;
/// Mainnet's, in ledgers: longer than any extend target.
const MAINNET_MIN_PERSISTENT_TTL: u32 = 2_073_600;
const DAY_IN_LEDGERS: u32 = 17_280;

/// Accepts every account and names the recovery target a test sets.
#[contract]
struct OpenVerifier;

#[contractimpl]
impl OpenVerifier {
    pub fn set_recovery_target(e: Env, target: Address) {
        e.storage()
            .instance()
            .set(&symbol_short!("target"), &target);
    }
}

#[contractimpl(contracttrait)]
impl identity_verification::IdentityVerifier for OpenVerifier {
    fn verify_identity(_e: &Env, _account: &Address) {}

    fn recovery_target(e: &Env, _old_account: &Address) -> Option<Address> {
        e.storage().instance().get(&symbol_short!("target"))
    }

    fn set_claim_topics_and_issuers(
        _e: &Env,
        _claim_topics_and_issuers: Address,
        _operator: Address,
    ) {
    }
}

/// Plays the vault: its clock lets a timelocked change land.
#[contract]
struct VaultStub;

#[contractimpl(contracttrait)]
impl strata_timelock::ClockSource for VaultStub {
    fn timelock_clock(_e: &Env) -> Clock {
        Clock {
            delay: MIN_DELAY,
            exit_window: 0,
            paused_secs: 0,
            paused: false,
            winding_down: false,
        }
    }
}

/// Mirrors OpenZeppelin's private member-list key: same variant and fields, same encoding.
#[contracttype]
struct RoleAccountKey {
    role: Symbol,
    index: u32,
}

#[contracttype]
enum RoleMemberKey {
    RoleAccounts(RoleAccountKey),
}

struct Fixture<'a> {
    e: Env,
    token: ShareTokenClient<'a>,
    verifier: OpenVerifierClient<'a>,
    admin: Address,
    compliance_authority: Address,
}

impl Fixture<'_> {
    fn persistent_ttl<K: IntoVal<Env, Val>>(&self, key: &K) -> u32 {
        self.e.as_contract(&self.token.address, || {
            self.e.storage().persistent().get_ttl(key)
        })
    }

    /// Read before an advance: reading an archived entry restores it.
    fn live_until<K: IntoVal<Env, Val>>(&self, key: &K) -> u32 {
        self.e.ledger().sequence() + self.persistent_ttl(key)
    }

    fn balance_ttl(&self, account: &Address) -> u32 {
        self.persistent_ttl(&FungibleStorageKey::Balance(account.clone()))
    }

    /// Every entry a grant writes: the role, its member-list slot, the member count, the role list.
    fn role_entry_ttls(&self, account: &Address, role: &Symbol) -> [u32; 4] {
        let has_role = AccessControlStorageKey::HasRole(account.clone(), role.clone());
        let index: u32 = self.e.as_contract(&self.token.address, || {
            self.e.storage().persistent().get(&has_role).unwrap()
        });
        [
            self.persistent_ttl(&has_role),
            self.persistent_ttl(&RoleMemberKey::RoleAccounts(RoleAccountKey {
                role: role.clone(),
                index,
            })),
            self.persistent_ttl(&AccessControlStorageKey::RoleAccountsCount(role.clone())),
            self.persistent_ttl(&AccessControlStorageKey::ExistingRoles),
        ]
    }

    /// A manager to mint with, and a holder of `shares`.
    fn holder(&self, shares: i128) -> (Address, Address) {
        let manager = Address::generate(&self.e);
        self.token
            .grant_role(&manager, &manager_role(), &self.admin);
        let holder = Address::generate(&self.e);
        self.token.mint(&holder, &shares, &manager);
        (manager, holder)
    }

    fn order(&self) -> String {
        String::from_str(&self.e, "court-order-2026-117")
    }

    fn age_days(&self, days: u32) {
        self.e
            .ledger()
            .with_mut(|l| l.sequence_number += days * DAY_IN_LEDGERS);
    }
}

fn manager_role() -> Symbol {
    symbol_short!("manager")
}

/// A token in setup on a ledger with testnet's minimum lifetime; its verifier accepts everyone.
fn setup<'a>() -> Fixture<'a> {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger()
        .set_min_persistent_entry_ttl(TESTNET_MIN_PERSISTENT_TTL);
    let admin = Address::generate(&e);
    let compliance_authority = Address::generate(&e);
    let rules = ComplianceClient::new(&e, &e.register(Compliance, (admin.clone(),)));
    let verifier = OpenVerifierClient::new(&e, &e.register(OpenVerifier, ()));
    let token = ShareTokenClient::new(
        &e,
        &e.register(
            ShareToken,
            (
                String::from_str(&e, "Strata Vault USDC"),
                String::from_str(&e, "bvUSDC"),
                admin.clone(),
                compliance_authority.clone(),
                rules.address.clone(),
                verifier.address.clone(),
            ),
        ),
    );
    rules.bind_token(&token.address, &admin);
    Fixture {
        e,
        token,
        verifier,
        admin,
        compliance_authority,
    }
}

#[test]
fn a_mint_writes_the_new_balance_with_the_full_ttl() {
    let f = setup();

    let (_, holder) = f.holder(100);

    assert_eq!(f.balance_ttl(&holder), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn the_first_mint_writes_the_supply_with_the_full_ttl() {
    let f = setup();

    f.holder(100);

    assert_eq!(
        f.persistent_ttl(&TotalSupplyStorageKey::TotalSupply),
        TOTAL_SUPPLY_EXTEND_AMOUNT
    );
}

#[test]
fn a_transfer_writes_the_new_balance_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    let to = Address::generate(&f.e);

    f.token.transfer(&holder, &to, &40);

    assert_eq!(f.balance_ttl(&to), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn a_transfer_from_writes_the_new_balance_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    let spender = Address::generate(&f.e);
    let to = Address::generate(&f.e);
    f.token
        .approve(&holder, &spender, &40, &(f.e.ledger().sequence() + 100));

    f.token.transfer_from(&spender, &holder, &to, &40);

    assert_eq!(f.balance_ttl(&to), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn an_escrow_writes_the_receiving_balance_with_the_full_ttl() {
    let f = setup();
    let (manager, holder) = f.holder(100);
    let vault = Address::generate(&f.e);

    f.token.forced_transfer(&holder, &vault, &40, &manager);

    assert_eq!(f.balance_ttl(&vault), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn a_legal_transfer_writes_the_new_balance_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    let to = Address::generate(&f.e);

    f.token
        .legal_transfer(&holder, &to, &40, &f.order(), &f.compliance_authority);

    assert_eq!(f.balance_ttl(&to), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn a_recovery_writes_the_new_balance_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    let new_account = Address::generate(&f.e);
    f.verifier.set_recovery_target(&new_account);

    assert!(f
        .token
        .recover_balance(&holder, &new_account, &f.compliance_authority));

    assert_eq!(f.balance_ttl(&new_account), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn a_recovery_writes_the_freezes_it_carries_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    f.token
        .freeze_partial_tokens(&holder, &30, &f.compliance_authority);
    f.token
        .set_address_frozen(&holder, &true, &f.compliance_authority);
    let new_account = Address::generate(&f.e);
    f.verifier.set_recovery_target(&new_account);

    assert!(f
        .token
        .recover_balance(&holder, &new_account, &f.compliance_authority));

    assert_eq!(
        f.persistent_ttl(&RWAStorageKey::FrozenTokens(new_account.clone())),
        FROZEN_EXTEND_AMOUNT
    );
    assert_eq!(
        f.persistent_ttl(&RWAStorageKey::AddressFrozen(new_account)),
        FROZEN_EXTEND_AMOUNT
    );
}

/// OpenZeppelin writes a zero balance for an empty account that sends nothing.
#[test]
fn sending_nothing_from_an_empty_account_writes_its_balance_with_the_full_ttl() {
    let f = setup();
    let (manager, _) = f.holder(100);
    let to = Address::generate(&f.e);
    let empty = || Address::generate(&f.e);
    let (by_transfer, by_transfer_from, by_escrow, by_order, by_burn) =
        (empty(), empty(), empty(), empty(), empty());

    f.token.transfer(&by_transfer, &to, &0);
    f.token.transfer_from(&to, &by_transfer_from, &to, &0);
    f.token.forced_transfer(&by_escrow, &to, &0, &manager);
    f.token
        .legal_transfer(&by_order, &to, &0, &f.order(), &f.compliance_authority);
    f.token.burn(&by_burn, &0, &manager);

    for account in [by_transfer, by_transfer_from, by_escrow, by_order, by_burn] {
        assert_eq!(f.balance_ttl(&account), BALANCE_EXTEND_AMOUNT);
    }
}

#[test]
fn a_freeze_writes_its_entry_with_the_full_ttl() {
    let f = setup();
    let account = Address::generate(&f.e);

    f.token
        .set_address_frozen(&account, &true, &f.compliance_authority);

    assert_eq!(
        f.persistent_ttl(&RWAStorageKey::AddressFrozen(account)),
        FROZEN_EXTEND_AMOUNT
    );
}

#[test]
fn a_partial_freeze_writes_its_entry_with_the_full_ttl() {
    let f = setup();
    let (_, holder) = f.holder(100);
    let empty = Address::generate(&f.e);

    f.token
        .freeze_partial_tokens(&holder, &30, &f.compliance_authority);
    f.token
        .unfreeze_partial_tokens(&empty, &0, &f.compliance_authority);

    for account in [holder, empty] {
        assert_eq!(
            f.persistent_ttl(&RWAStorageKey::FrozenTokens(account)),
            FROZEN_EXTEND_AMOUNT
        );
    }
}

#[test]
fn a_freeze_still_holds_after_its_entry_expires() {
    let f = setup();
    let (_, holder) = f.holder(100);
    f.token
        .set_address_frozen(&holder, &true, &f.compliance_authority);
    let frozen_until = f.live_until(&RWAStorageKey::AddressFrozen(holder.clone()));

    f.age_days(60);
    assert!(frozen_until < f.e.ledger().sequence());

    assert_eq!(
        f.token
            .try_transfer(&holder, Address::generate(&f.e), &40)
            .err(),
        Some(Ok(RWAError::AddressFrozen.into()))
    );
}

#[test]
fn a_partial_freeze_still_holds_after_its_entry_expires() {
    let f = setup();
    let (_, holder) = f.holder(100);
    f.token
        .freeze_partial_tokens(&holder, &60, &f.compliance_authority);
    let frozen_until = f.live_until(&RWAStorageKey::FrozenTokens(holder.clone()));
    let to = Address::generate(&f.e);

    f.age_days(60);
    assert!(frozen_until < f.e.ledger().sequence());

    assert_eq!(
        f.token.try_transfer(&holder, &to, &41).err(),
        Some(Ok(RWAError::InsufficientFreeTokens.into()))
    );
    f.token.transfer(&holder, &to, &40);
    assert_eq!(f.token.balance(&to), 40);
}

#[test]
fn the_constructor_writes_the_compliance_role_with_the_full_ttl() {
    let f = setup();

    assert_eq!(
        f.role_entry_ttls(&f.compliance_authority, &Symbol::new(&f.e, "compliance")),
        [ROLE_EXTEND_AMOUNT; 4]
    );
}

#[test]
fn a_grant_during_setup_writes_the_role_with_the_full_ttl() {
    let f = setup();
    let vault = Address::generate(&f.e);

    f.token.grant_role(&vault, &manager_role(), &f.admin);

    assert_eq!(
        f.role_entry_ttls(&vault, &manager_role()),
        [ROLE_EXTEND_AMOUNT; 4]
    );
}

#[test]
fn a_grant_through_the_timelock_writes_the_role_with_the_full_ttl() {
    let f = setup();
    f.token.bind_vault(&f.e.register(VaultStub, ()));
    f.token.finish_setup();
    let next = Address::generate(&f.e);
    let id = f
        .token
        .propose_change(&TokenChange::GrantRole(manager_role(), next.clone()));
    f.e.ledger().with_mut(|l| {
        l.timestamp += MIN_DELAY;
        l.sequence_number += (MIN_DELAY / 5) as u32;
    });

    f.token.apply_change(&id);

    assert_eq!(
        f.role_entry_ttls(&next, &manager_role()),
        [ROLE_EXTEND_AMOUNT; 4]
    );
}

#[test]
fn under_mainnets_minimum_a_new_balance_is_first_renewed_on_day_91() {
    let f = setup();
    f.e.ledger()
        .set_min_persistent_entry_ttl(MAINNET_MIN_PERSISTENT_TTL);
    let (_, holder) = f.holder(100);
    assert_eq!(f.balance_ttl(&holder), MAINNET_MIN_PERSISTENT_TTL - 1);

    f.age_days(90);
    f.token.balance(&holder);
    assert_eq!(
        f.balance_ttl(&holder),
        MAINNET_MIN_PERSISTENT_TTL - 1 - 90 * DAY_IN_LEDGERS
    );

    f.age_days(1);
    f.token.balance(&holder);
    assert_eq!(f.balance_ttl(&holder), BALANCE_EXTEND_AMOUNT);
}

#[test]
fn under_mainnets_minimum_a_new_role_is_first_renewed_on_day_31() {
    let f = setup();
    f.e.ledger()
        .set_min_persistent_entry_ttl(MAINNET_MIN_PERSISTENT_TTL);
    let vault = Address::generate(&f.e);
    f.token.grant_role(&vault, &manager_role(), &f.admin);
    let has_role = AccessControlStorageKey::HasRole(vault.clone(), manager_role());
    assert_eq!(f.persistent_ttl(&has_role), MAINNET_MIN_PERSISTENT_TTL - 1);

    f.age_days(30);
    f.token.has_role(&vault, &manager_role());
    assert_eq!(
        f.persistent_ttl(&has_role),
        MAINNET_MIN_PERSISTENT_TTL - 1 - 30 * DAY_IN_LEDGERS
    );

    f.age_days(1);
    f.token.has_role(&vault, &manager_role());
    assert_eq!(f.persistent_ttl(&has_role), ROLE_EXTEND_AMOUNT);
}
