//! A link or a veto gets its full TTL when it is written and again when it is
//! read.

use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    Address, Vec,
};
use strata_storage::PERSISTENT_EXTEND_AMOUNT;

use super::{age, bound, refused, Fixture};
use crate::registry::DataKey;
use crate::IdentityRegistryError;

/// Testnet's minimum lifetime of a new persistent entry, in ledgers.
const TESTNET_MIN_PERSISTENT_TTL: u32 = 120_960;
const DAY_IN_LEDGERS: u32 = 17_280;

impl Fixture<'_> {
    fn ttl_of(&self, key: &DataKey) -> u32 {
        self.e.as_contract(&self.registry.address, || {
            self.e.storage().persistent().get_ttl(key)
        })
    }

    /// Read before an advance: reading an archived entry restores it.
    fn live_until(&self, key: &DataKey) -> u32 {
        self.e.ledger().sequence() + self.ttl_of(key)
    }

    fn age_days(&self, days: u32) {
        self.e
            .ledger()
            .with_mut(|l| l.sequence_number += days * DAY_IN_LEDGERS);
    }

    fn link_ttl(&self, account: &Address) -> u32 {
        self.ttl_of(&DataKey::Link(account.clone()))
    }

    fn veto_ttl(&self, account: &Address) -> u32 {
        self.ttl_of(&DataKey::Veto(account.clone()))
    }
}

/// A registry in setup on a ledger with testnet's minimum lifetime.
fn setup<'a>() -> Fixture<'a> {
    let f = bound();
    f.e.ledger()
        .set_min_persistent_entry_ttl(TESTNET_MIN_PERSISTENT_TTL);
    f
}

#[test]
fn a_link_is_written_with_the_full_ttl() {
    let f = setup();

    let (account, _) = f.onboarded();

    assert_eq!(f.link_ttl(&account), PERSISTENT_EXTEND_AMOUNT);
}

#[test]
fn reading_a_link_restores_the_full_ttl() {
    let f = setup();
    let (account, _) = f.onboarded();
    age(&f.e);
    assert!(f.link_ttl(&account) < PERSISTENT_EXTEND_AMOUNT);

    f.registry.stored_identity(&account);

    assert_eq!(f.link_ttl(&account), PERSISTENT_EXTEND_AMOUNT);
}

#[test]
fn a_link_whose_ttl_ran_out_still_answers() {
    let f = setup();
    let (account, identity) = f.onboarded();
    let link_until = f.live_until(&DataKey::Link(account.clone()));

    f.age_days(31);
    assert!(link_until < f.e.ledger().sequence());

    assert_eq!(f.registry.stored_identity(&account), identity);
}

#[test]
fn a_veto_is_written_with_the_full_ttl() {
    let f = setup();
    let account = Address::generate(&f.e);

    f.registry.remove_identity(&account, &f.compliance);

    assert_eq!(f.veto_ttl(&account), PERSISTENT_EXTEND_AMOUNT);
}

#[test]
fn reading_a_veto_restores_the_full_ttl() {
    let f = setup();
    let account = Address::generate(&f.e);
    f.registry.remove_identity(&account, &f.compliance);
    age(&f.e);
    assert!(f.veto_ttl(&account) < PERSISTENT_EXTEND_AMOUNT);

    assert!(f.registry.is_vetoed(&account));

    assert_eq!(f.veto_ttl(&account), PERSISTENT_EXTEND_AMOUNT);
}

#[test]
fn a_veto_whose_ttl_ran_out_still_refuses_onboarding() {
    let f = setup();
    let account = Address::generate(&f.e);
    let identity = f.own_identity(&account);
    f.registry.remove_identity(&account, &f.compliance);
    let veto_until = f.live_until(&DataKey::Veto(account.clone()));

    f.age_days(31);
    assert!(veto_until < f.e.ledger().sequence());

    refused(
        f.registry
            .try_add_identity(&account, &identity, &Vec::new(&f.e), &f.compliance),
        IdentityRegistryError::Vetoed,
    );
}
