//! Random share movements, freezes and listings, each checked against a model of the token's rules.

extern crate std;

use std::{vec, vec::Vec};

use proptest::prelude::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short, testutils::Address as _, Address, ConversionError, Env,
    Error, InvokeError, String,
};
use stellar_access::access_control::AccessControlError;
use stellar_contract_utils::pausable::PausableError;
use stellar_tokens::{fungible::FungibleTokenError, rwa::RWAError};
use strata_timelock::{Clock, MIN_DELAY};

use crate::{ShareToken, ShareTokenClient, ShareTokenError};
use allowlist_verifier::{IdentityVerifier, IdentityVerifierClient};
use compliance::{Compliance, ComplianceClient};

/// The vault's address, then three listed holders and one never listed.
const ACCOUNTS: usize = 5;
const VAULT: usize = 0;

/// Plays the vault: the token binds only to an address that reports a clock.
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

/// Who calls a `manager` entrypoint.
#[derive(Clone, Copy, Debug)]
enum Operator {
    Vault,
    Admin,
    Compliance,
    Holder,
}

/// An amount fixed, or one unit around a balance, free or frozen amount at call time.
#[derive(Clone, Copy, Debug)]
enum Amount {
    Fixed(i128),
    Balance(i8),
    Free(i8),
    Frozen(i8),
}

#[derive(Clone, Debug)]
enum Op {
    Mint {
        to: usize,
        amount: Amount,
        by: Operator,
    },
    Burn {
        from: usize,
        amount: Amount,
        by: Operator,
    },
    Forced {
        from: usize,
        to: usize,
        amount: Amount,
        by: Operator,
    },
    Transfer {
        from: usize,
        to: usize,
        amount: Amount,
    },
    BatchTransfer {
        from: usize,
        to: [usize; 2],
        amounts: [Amount; 2],
    },
    TransferFrom {
        spender: usize,
        from: usize,
        to: usize,
        amount: Amount,
    },
    Approve {
        owner: usize,
        spender: usize,
        amount: Amount,
    },
    Freeze {
        who: usize,
        frozen: bool,
    },
    FreezePartial {
        who: usize,
        amount: Amount,
    },
    UnfreezePartial {
        who: usize,
        amount: Amount,
    },
    List {
        who: usize,
        listed: bool,
    },
    Pause(bool),
}

fn account() -> impl Strategy<Value = usize> {
    0..ACCOUNTS
}

fn amount() -> impl Strategy<Value = Amount> {
    let near = -1i8..=1;
    prop_oneof![
        (0i128..=1_000).prop_map(Amount::Fixed),
        near.clone().prop_map(Amount::Balance),
        near.clone().prop_map(Amount::Free),
        near.prop_map(Amount::Frozen),
    ]
}

fn operator() -> impl Strategy<Value = Operator> {
    prop_oneof![
        5 => Just(Operator::Vault),
        1 => Just(Operator::Admin),
        1 => Just(Operator::Compliance),
        1 => Just(Operator::Holder),
    ]
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (account(), amount(), operator())
            .prop_map(|(to, amount, by)| Op::Mint { to, amount, by }),
        2 => (account(), amount(), operator())
            .prop_map(|(from, amount, by)| Op::Burn { from, amount, by }),
        2 => (account(), account(), amount(), operator())
            .prop_map(|(from, to, amount, by)| Op::Forced { from, to, amount, by }),
        4 => (account(), account(), amount())
            .prop_map(|(from, to, amount)| Op::Transfer { from, to, amount }),
        1 => (account(), [account(), account()], [amount(), amount()])
            .prop_map(|(from, to, amounts)| Op::BatchTransfer { from, to, amounts }),
        3 => (account(), account(), account(), amount())
            .prop_map(|(spender, from, to, amount)| Op::TransferFrom { spender, from, to, amount }),
        2 => (account(), account(), amount())
            .prop_map(|(owner, spender, amount)| Op::Approve { owner, spender, amount }),
        2 => (account(), any::<bool>()).prop_map(|(who, frozen)| Op::Freeze { who, frozen }),
        2 => (account(), amount()).prop_map(|(who, amount)| Op::FreezePartial { who, amount }),
        2 => (account(), amount()).prop_map(|(who, amount)| Op::UnfreezePartial { who, amount }),
        1 => (account(), any::<bool>()).prop_map(|(who, listed)| Op::List { who, listed }),
        1 => Just(Op::Pause(true)),
        2 => Just(Op::Pause(false)),
    ]
}

/// `PROPTEST_CASES` when set, else `default`.
fn cases(default: u32) -> u32 {
    std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(default)
}

type CallResult<T> = Result<Result<T, ConversionError>, Result<Error, InvokeError>>;

/// A call's outcome: success, or the contract error that refused it.
fn outcome<T>(result: CallResult<T>) -> Result<(), Error> {
    match result {
        Ok(Ok(_)) => Ok(()),
        Err(Ok(error)) => Err(error),
        Ok(Err(_)) => panic!("the call's result did not convert"),
        Err(Err(error)) => panic!("the call aborted: {error:?}"),
    }
}

/// What the rules say each account holds.
#[derive(Clone, Debug, Default)]
struct Holding {
    balance: i128,
    frozen: i128,
    address_frozen: bool,
    listed: bool,
}

#[derive(Clone, Debug)]
struct Model {
    holdings: [Holding; ACCOUNTS],
    allowances: [[i128; ACCOUNTS]; ACCOUNTS],
    supply: i128,
    paused: bool,
}

impl Model {
    fn free(&self, who: usize) -> i128 {
        self.holdings[who].balance - self.holdings[who].frozen
    }

    fn resolve(&self, who: usize, amount: Amount) -> i128 {
        let near = |base: i128, delta: i8| (base + i128::from(delta)).max(0);
        match amount {
            Amount::Fixed(n) => n,
            Amount::Balance(d) => near(self.holdings[who].balance, d),
            Amount::Free(d) => near(self.free(who), d),
            Amount::Frozen(d) => near(self.holdings[who].frozen, d),
        }
    }

    fn manager(by: Operator) -> Result<(), Error> {
        match by {
            Operator::Vault => Ok(()),
            _ => Err(AccessControlError::Unauthorized.into()),
        }
    }

    fn listed(&self, who: usize) -> Result<(), Error> {
        if self.holdings[who].listed {
            Ok(())
        } else {
            Err(RWAError::IdentityVerificationFailed.into())
        }
    }

    /// A burn's or forced move's debit, which unfreezes what free shares do not cover.
    fn take_through_freezes(&mut self, from: usize, amount: i128) {
        let short = amount - self.free(from);
        if short > 0 {
            self.holdings[from].frozen -= short;
        }
        self.holdings[from].balance -= amount;
    }

    /// The checks of a holder-signed move; a batch checks the sender's identity once, first.
    fn movable(
        &self,
        from: usize,
        to: usize,
        amount: i128,
        sender_checked: bool,
    ) -> Result<(), Error> {
        if self.holdings[from].address_frozen || self.holdings[to].address_frozen {
            return Err(RWAError::AddressFrozen.into());
        }
        if self.free(from) < amount {
            return Err(RWAError::InsufficientFreeTokens.into());
        }
        if !sender_checked {
            self.listed(from)?;
        }
        self.listed(to)
    }

    fn unpaused(&self) -> Result<(), Error> {
        if self.paused {
            Err(PausableError::EnforcedPause.into())
        } else {
            Ok(())
        }
    }

    fn not_vault(who: usize) -> Result<(), Error> {
        if who == VAULT {
            Err(ShareTokenError::VaultAddress.into())
        } else {
            Ok(())
        }
    }

    fn shift(&mut self, from: usize, to: usize, amount: i128) {
        self.holdings[from].balance -= amount;
        self.holdings[to].balance += amount;
    }

    /// The model after `op`, or the error the rules refuse it with.
    fn apply(&self, op: &Op, amounts: &[i128]) -> Result<Model, Error> {
        let mut next = self.clone();
        match *op {
            Op::Mint { to, by, .. } => {
                Self::manager(by)?;
                if self.holdings[to].address_frozen {
                    return Err(RWAError::AddressFrozen.into());
                }
                self.listed(to)?;
                next.supply += amounts[0];
                next.holdings[to].balance += amounts[0];
            }
            Op::Burn { from, by, .. } => {
                Self::manager(by)?;
                if amounts[0] > self.holdings[from].balance {
                    return Err(RWAError::InsufficientBalance.into());
                }
                next.take_through_freezes(from, amounts[0]);
                next.supply -= amounts[0];
            }
            Op::Forced { from, to, by, .. } => {
                Self::manager(by)?;
                self.listed(to)?;
                if amounts[0] > self.holdings[from].balance {
                    return Err(RWAError::InsufficientBalance.into());
                }
                next.take_through_freezes(from, amounts[0]);
                next.holdings[to].balance += amounts[0];
            }
            Op::Transfer { from, to, .. } => {
                Self::not_vault(to)?;
                self.unpaused()?;
                self.movable(from, to, amounts[0], false)?;
                next.shift(from, to, amounts[0]);
            }
            Op::BatchTransfer { from, to, .. } => {
                Self::not_vault(to[0])?;
                Self::not_vault(to[1])?;
                self.unpaused()?;
                self.listed(from)?;
                for (to, amount) in to.iter().zip(amounts) {
                    next.movable(from, *to, *amount, true)?;
                    next.shift(from, *to, *amount);
                }
            }
            Op::TransferFrom {
                spender, from, to, ..
            } => {
                if self.holdings[spender].address_frozen {
                    return Err(RWAError::AddressFrozen.into());
                }
                Self::not_vault(to)?;
                self.unpaused()?;
                self.movable(from, to, amounts[0], false)?;
                if self.allowances[from][spender] < amounts[0] {
                    return Err(FungibleTokenError::InsufficientAllowance.into());
                }
                next.allowances[from][spender] -= amounts[0];
                next.shift(from, to, amounts[0]);
            }
            Op::Approve { owner, spender, .. } => next.allowances[owner][spender] = amounts[0],
            Op::Freeze { who, frozen } => {
                if frozen {
                    Self::not_vault(who)?;
                }
                next.holdings[who].address_frozen = frozen;
            }
            Op::FreezePartial { who, .. } => {
                Self::not_vault(who)?;
                if self.holdings[who].frozen + amounts[0] > self.holdings[who].balance {
                    return Err(RWAError::InsufficientBalance.into());
                }
                next.holdings[who].frozen += amounts[0];
            }
            Op::UnfreezePartial { who, .. } => {
                if self.holdings[who].frozen < amounts[0] {
                    return Err(RWAError::InsufficientFreeTokens.into());
                }
                next.holdings[who].frozen -= amounts[0];
            }
            Op::List { who, listed } => next.holdings[who].listed = listed,
            Op::Pause(paused) => {
                match (self.paused, paused) {
                    (true, true) => return Err(PausableError::EnforcedPause.into()),
                    (false, false) => return Err(PausableError::ExpectedPause.into()),
                    _ => {}
                }
                next.paused = paused;
            }
        }
        Ok(next)
    }
}

struct Run<'a> {
    e: Env,
    token: ShareTokenClient<'a>,
    identity: IdentityVerifierClient<'a>,
    accounts: Vec<Address>,
    admin: Address,
    compliance_authority: Address,
    model: Model,
}

impl Run<'_> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        let admin = Address::generate(&e);
        let compliance_authority = Address::generate(&e);
        let rules = ComplianceClient::new(&e, &e.register(Compliance, (admin.clone(),)));
        let identity =
            IdentityVerifierClient::new(&e, &e.register(IdentityVerifier, (admin.clone(),)));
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
                    identity.address.clone(),
                ),
            ),
        );
        rules.bind_token(&token.address, &admin);
        let vault = e.register(VaultStub, ());
        token.bind_vault(&vault);
        token.grant_role(&vault, &symbol_short!("manager"), &admin);
        let mut accounts = vec![vault];
        accounts.extend((1..ACCOUNTS).map(|_| Address::generate(&e)));
        let mut holdings: [Holding; ACCOUNTS] = Default::default();
        for (i, holding) in holdings.iter_mut().enumerate().take(ACCOUNTS - 1) {
            identity.allow(&accounts[i], &true);
            holding.listed = true;
        }
        Run {
            e,
            token,
            identity,
            accounts,
            admin,
            compliance_authority,
            model: Model {
                holdings,
                allowances: [[0; ACCOUNTS]; ACCOUNTS],
                supply: 0,
                paused: false,
            },
        }
    }

    fn operator(&self, by: Operator) -> &Address {
        match by {
            Operator::Vault => &self.accounts[VAULT],
            Operator::Admin => &self.admin,
            Operator::Compliance => &self.compliance_authority,
            Operator::Holder => &self.accounts[1],
        }
    }

    fn call(&self, op: &Op, amounts: &[i128]) -> Result<(), Error> {
        let a = &self.accounts;
        let t = &self.token;
        let authority = &self.compliance_authority;
        match *op {
            Op::Mint { to, by, .. } => outcome(t.try_mint(&a[to], &amounts[0], self.operator(by))),
            Op::Burn { from, by, .. } => {
                outcome(t.try_burn(&a[from], &amounts[0], self.operator(by)))
            }
            Op::Forced { from, to, by, .. } => {
                outcome(t.try_forced_transfer(&a[from], &a[to], &amounts[0], self.operator(by)))
            }
            Op::Transfer { from, to, .. } => outcome(t.try_transfer(&a[from], &a[to], &amounts[0])),
            Op::BatchTransfer { from, to, .. } => outcome(t.try_batch_transfer(
                &a[from],
                &soroban_sdk::vec![&self.e, a[to[0]].clone(), a[to[1]].clone()],
                &soroban_sdk::vec![&self.e, amounts[0], amounts[1]],
            )),
            Op::TransferFrom {
                spender, from, to, ..
            } => outcome(t.try_transfer_from(&a[spender], &a[from], &a[to], &amounts[0])),
            Op::Approve { owner, spender, .. } => {
                let live_until = self.e.ledger().sequence() + 1_000;
                outcome(t.try_approve(&a[owner], &a[spender], &amounts[0], &live_until))
            }
            Op::Freeze { who, frozen } => {
                outcome(t.try_set_address_frozen(&a[who], &frozen, authority))
            }
            Op::FreezePartial { who, .. } => {
                outcome(t.try_freeze_partial_tokens(&a[who], &amounts[0], authority))
            }
            Op::UnfreezePartial { who, .. } => {
                outcome(t.try_unfreeze_partial_tokens(&a[who], &amounts[0], authority))
            }
            Op::List { who, listed } => outcome(self.identity.try_allow(&a[who], &listed)),
            Op::Pause(true) => outcome(t.try_pause(&self.admin)),
            Op::Pause(false) => outcome(t.try_unpause(&self.admin)),
        }
    }

    /// The amounts `op` names, read against the model before the call.
    fn amounts(&self, op: &Op) -> Vec<i128> {
        let m = &self.model;
        match *op {
            Op::Mint { to, amount, .. } => vec![m.resolve(to, amount)],
            Op::Burn { from, amount, .. }
            | Op::Forced { from, amount, .. }
            | Op::Transfer { from, amount, .. }
            | Op::TransferFrom { from, amount, .. } => vec![m.resolve(from, amount)],
            Op::BatchTransfer { from, amounts, .. } => {
                vec![m.resolve(from, amounts[0]), m.resolve(from, amounts[1])]
            }
            Op::Approve { owner, amount, .. } => vec![m.resolve(owner, amount)],
            Op::FreezePartial { who, amount } | Op::UnfreezePartial { who, amount } => {
                vec![m.resolve(who, amount)]
            }
            Op::Freeze { .. } | Op::List { .. } | Op::Pause(_) => vec![],
        }
    }

    fn step(&mut self, op: &Op) -> Result<(), TestCaseError> {
        let amounts = self.amounts(op);
        let before = self.model.clone();
        let expected = before.apply(op, &amounts);
        let result = self.call(op, &amounts);
        prop_assert_eq!(&result, &expected.as_ref().map(|_| ()).map_err(|e| *e));
        if let Ok(next) = expected {
            self.model = next;
            self.a_move_leaves_frozen_shares_alone(op, &before, &amounts)?;
            self.only_the_vault_mints_or_burns(op, &before)?;
        }
        if let Op::Approve { owner, spender, .. }
        | Op::TransferFrom {
            from: owner,
            spender,
            ..
        } = *op
        {
            self.allowance_holds(owner, spender)?;
        }
        self.supply_balances_and_freezes_hold()
    }

    fn allowance_holds(&self, owner: usize, spender: usize) -> Result<(), TestCaseError> {
        prop_assert_eq!(
            self.token
                .allowance(&self.accounts[owner], &self.accounts[spender]),
            self.model.allowances[owner][spender]
        );
        Ok(())
    }

    /// A holder-signed move never takes frozen shares or involves a frozen address.
    fn a_move_leaves_frozen_shares_alone(
        &self,
        op: &Op,
        before: &Model,
        amounts: &[i128],
    ) -> Result<(), TestCaseError> {
        let (from, spender, legs): (usize, Option<usize>, Vec<(usize, i128)>) = match *op {
            Op::Transfer { from, to, .. } => (from, None, vec![(to, amounts[0])]),
            Op::BatchTransfer { from, to, .. } => {
                (from, None, vec![(to[0], amounts[0]), (to[1], amounts[1])])
            }
            Op::TransferFrom {
                spender, from, to, ..
            } => (from, Some(spender), vec![(to, amounts[0])]),
            _ => return Ok(()),
        };
        let parties = legs.iter().map(|(to, _)| *to).chain([from]).chain(spender);
        for who in parties {
            prop_assert!(
                !before.holdings[who].address_frozen,
                "a frozen address took part"
            );
        }
        // A leg back to the sender takes nothing from it.
        let sent: i128 = legs
            .iter()
            .filter(|(to, _)| *to != from)
            .map(|(_, amount)| amount)
            .sum();
        prop_assert!(sent <= before.free(from), "the move reached frozen shares");
        prop_assert_eq!(
            self.token.get_frozen_tokens(&self.accounts[from]),
            before.holdings[from].frozen
        );
        Ok(())
    }

    fn only_the_vault_mints_or_burns(&self, op: &Op, before: &Model) -> Result<(), TestCaseError> {
        if self.token.total_supply() != before.supply {
            prop_assert!(
                matches!(
                    op,
                    Op::Mint {
                        by: Operator::Vault,
                        ..
                    } | Op::Burn {
                        by: Operator::Vault,
                        ..
                    }
                ),
                "the supply moved without the vault"
            );
        }
        Ok(())
    }

    /// Supply, balances and freezes match the model, and no freeze exceeds its balance.
    fn supply_balances_and_freezes_hold(&self) -> Result<(), TestCaseError> {
        let mut sum = 0;
        for (account, model) in self.accounts.iter().zip(&self.model.holdings) {
            let balance = self.token.balance(account);
            let frozen = self.token.get_frozen_tokens(account);
            prop_assert!(frozen <= balance, "frozen beyond the balance");
            prop_assert_eq!(balance, model.balance);
            prop_assert_eq!(frozen, model.frozen);
            prop_assert_eq!(self.token.is_frozen(account), model.address_frozen);
            sum += balance;
        }
        prop_assert_eq!(self.token.total_supply(), sum);
        prop_assert_eq!(sum, self.model.supply);
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(cases(24)))]

    /// Any order of the token's calls, by any account or operator.
    #[test]
    fn supply_and_freezes_hold_over_any_sequence(
        ops in proptest::collection::vec(op(), 1..60),
    ) {
        let mut run = Run::new();
        for op in &ops {
            run.step(op)?;
        }
        for owner in 0..ACCOUNTS {
            for spender in 0..ACCOUNTS {
                run.allowance_holds(owner, spender)?;
            }
        }
    }
}
