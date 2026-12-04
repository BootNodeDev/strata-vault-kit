//! Random sequences of the oracle's own calls, each checked against a model of its rules.

extern crate std;

use std::{vec, vec::Vec};

use proptest::prelude::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Ledger as _},
    Address, BytesN, ConversionError, Env, Error, InvokeError, String,
};
use strata_bindings::PRICE_SCALE;
use strata_timelock::{Clock, MAX_DELAY, MAX_PENDING, MIN_DELAY};

use crate::{
    NavInput, NavOracleContract, NavOracleContractClient, OracleChange, OracleConfig, OracleError,
    OracleState, MAX_ANSWER, MAX_FRESHNESS_SECS, MIN_ANSWER, MIN_COOLDOWN_SECS,
};

const BPS: i128 = 10_000;

/// Plays the vault: the oracle's timelock reads whatever clock the run sets.
#[contract]
struct VaultClock;

#[contractimpl]
impl VaultClock {
    pub fn set(e: Env, clock: Clock) {
        e.storage().instance().set(&symbol_short!("clock"), &clock);
    }
}

#[contractimpl(contracttrait)]
impl strata_timelock::ClockSource for VaultClock {
    fn timelock_clock(e: &Env) -> Clock {
        e.storage().instance().get(&symbol_short!("clock")).unwrap()
    }
}

/// An attested price, relative to the stored or cleared price when there is one.
#[derive(Clone, Debug)]
enum Price {
    /// A move of this many basis points.
    Step(i32),
    /// Exactly at the cap from that price, or one unit past it.
    Cap {
        up: bool,
        past: bool,
    },
    Absolute(i128),
}

/// A moment a rule turns on, reached exactly or one second either side.
#[derive(Clone, Debug)]
enum Mark {
    Cooldown,
    ClearDelay,
    Expiry,
    OldestEta,
}

#[derive(Clone, Debug)]
enum Op {
    Attest {
        price: Price,
        expires_in: Option<u64>,
    },
    PauseNav,
    LiftNavPause,
    Clear,
    /// Pauses the NAV, clears the report and lifts the pause.
    ClearAndResume,
    SetConfig(OracleConfig),
    SetFreshness(u64),
    ProposeConfig(OracleConfig),
    ApplyOldest,
    FinishSetup,
    SetDelay(u64),
    PauseVault(bool),
    Wait(u64),
    WaitFor(Mark, i8),
}

fn deployable() -> impl Strategy<Value = OracleConfig> {
    let freshness = prop_oneof![1u64..=10, 10u64..=3_600, Just(MAX_FRESHNESS_SECS)];
    let bps = prop_oneof![Just(1u32), Just(10_000u32), 1u32..=2_000];
    let min = prop_oneof![
        Just(MIN_ANSWER),
        Just(PRICE_SCALE / 2),
        Just(PRICE_SCALE * 9 / 10)
    ];
    let max = prop_oneof![
        Just(PRICE_SCALE * 11 / 10),
        Just(PRICE_SCALE * 2),
        Just(MAX_ANSWER)
    ];
    (freshness, any::<u64>(), bps.clone(), bps, min, max).prop_map(
        |(freshness, cooldown, up, down, min, max)| OracleConfig {
            freshness_duration: freshness,
            cooldown_secs: MIN_COOLDOWN_SECS + cooldown % freshness,
            max_up_bps: up,
            max_down_bps: down,
            min_answer: min,
            max_answer: max,
        },
    )
}

/// A config that breaks one bound about a quarter of the time.
fn config() -> impl Strategy<Value = OracleConfig> {
    (deployable(), 0u8..24).prop_map(|(cfg, stray)| match stray {
        0 => OracleConfig {
            freshness_duration: MAX_FRESHNESS_SECS + 1,
            ..cfg
        },
        1 => OracleConfig {
            cooldown_secs: cfg.freshness_duration + 1,
            ..cfg
        },
        2 => OracleConfig {
            max_up_bps: 10_001,
            ..cfg
        },
        3 => OracleConfig {
            max_down_bps: 0,
            ..cfg
        },
        4 => OracleConfig {
            min_answer: MIN_ANSWER - 1,
            ..cfg
        },
        5 => OracleConfig {
            max_answer: MAX_ANSWER + 1,
            ..cfg
        },
        _ => cfg,
    })
}

fn price() -> impl Strategy<Value = Price> {
    prop_oneof![
        3 => (-1_500i32..=1_500).prop_map(Price::Step),
        3 => (any::<bool>(), any::<bool>()).prop_map(|(up, past)| Price::Cap { up, past }),
        1 => prop_oneof![
            Just(0),
            Just(-1),
            Just(MIN_ANSWER),
            Just(MIN_ANSWER - 1),
            Just(PRICE_SCALE),
            Just(MAX_ANSWER),
            Just(MAX_ANSWER + 1),
        ]
        .prop_map(Price::Absolute),
    ]
}

fn op() -> impl Strategy<Value = Op> {
    let mark = prop_oneof![
        Just(Mark::Cooldown),
        Just(Mark::ClearDelay),
        Just(Mark::Expiry),
        Just(Mark::OldestEta)
    ];
    prop_oneof![
        10 => (price(), proptest::option::of(0u64..=7_200))
            .prop_map(|(price, expires_in)| Op::Attest { price, expires_in }),
        1 => Just(Op::PauseNav),
        2 => Just(Op::LiftNavPause),
        1 => Just(Op::Clear),
        4 => Just(Op::ClearAndResume),
        1 => config().prop_map(Op::SetConfig),
        1 => (1u64..=7_200).prop_map(Op::SetFreshness),
        2 => config().prop_map(Op::ProposeConfig),
        2 => Just(Op::ApplyOldest),
        1 => Just(Op::FinishSetup),
        1 => prop_oneof![Just(MIN_DELAY), MIN_DELAY..=MAX_DELAY].prop_map(Op::SetDelay),
        1 => any::<bool>().prop_map(Op::PauseVault),
        3 => prop_oneof![0u64..=5, 0u64..=3_600, 0u64..=2 * MIN_DELAY].prop_map(Op::Wait),
        6 => (mark, -1i8..=1).prop_map(|(mark, offset)| Op::WaitFor(mark, offset)),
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

fn valid(cfg: &OracleConfig) -> bool {
    (1..=MAX_FRESHNESS_SECS).contains(&cfg.freshness_duration)
        && (MIN_COOLDOWN_SECS..=cfg.freshness_duration).contains(&cfg.cooldown_secs)
        && cfg.min_answer >= MIN_ANSWER
        && cfg.min_answer <= cfg.max_answer
        && cfg.max_answer <= MAX_ANSWER
        && (1..=10_000).contains(&cfg.max_up_bps)
        && (1..=10_000).contains(&cfg.max_down_bps)
}

fn in_band(cfg: &OracleConfig, nav: i128) -> bool {
    cfg.min_answer <= nav && nav <= cfg.max_answer
}

fn within_caps(cfg: &OracleConfig, earlier: i128, nav: i128) -> bool {
    if nav >= earlier {
        (nav - earlier) * BPS <= earlier * i128::from(cfg.max_up_bps)
    } else {
        (earlier - nav) * BPS <= earlier * i128::from(cfg.max_down_bps)
    }
}

#[derive(Clone, Debug)]
struct Stored {
    nav: i128,
    accepted_at: u64,
    expires_at: u64,
    /// The freshness window in force when the report was accepted.
    window: u64,
}

#[derive(Clone, Debug)]
struct Cleared {
    /// `None` when the cleared entry held no price the oracle could read.
    nav: Option<i128>,
    at: u64,
}

#[derive(Clone, Debug)]
struct Pending {
    id: u32,
    config: OracleConfig,
    proposed_at: u64,
    delay: u64,
    paused_secs: u64,
}

/// The oracle and the vault's clock, beside the model of what the oracle holds.
struct Run<'a> {
    e: Env,
    oracle: NavOracleContractClient<'a>,
    vault: VaultClockClient<'a>,
    attester: Address,
    guardian: Address,
    clock: Clock,
    config: OracleConfig,
    setup_open: bool,
    nav_paused: bool,
    latest: Option<Stored>,
    cleared: Option<Cleared>,
    pending: Vec<Pending>,
}

impl Run<'_> {
    fn new(config: OracleConfig) -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().set_timestamp(10_000);
        let admin = Address::generate(&e);
        let attester = Address::generate(&e);
        let guardian = Address::generate(&e);
        let oracle = NavOracleContractClient::new(
            &e,
            &e.register(
                NavOracleContract,
                (admin, attester.clone(), guardian.clone(), config.clone()),
            ),
        );
        let vault = VaultClockClient::new(&e, &e.register(VaultClock, ()));
        let clock = Clock {
            delay: MIN_DELAY,
            exit_window: 0,
            paused_secs: 0,
            paused: false,
            winding_down: false,
        };
        vault.set(&clock);
        oracle.bind_vault(&vault.address);
        Run {
            e,
            oracle,
            vault,
            attester,
            guardian,
            clock,
            config,
            setup_open: true,
            nav_paused: false,
            latest: None,
            cleared: None,
            pending: Vec::new(),
        }
    }

    fn now(&self) -> u64 {
        self.e.ledger().timestamp()
    }

    fn wait(&mut self, secs: u64) {
        self.e.ledger().with_mut(|l| {
            l.timestamp += secs;
            l.sequence_number += (secs / 5) as u32;
        });
        if self.clock.paused {
            self.clock.paused_secs += secs;
            self.vault.set(&self.clock);
        }
    }

    fn reference_price(&self) -> i128 {
        match (&self.latest, &self.cleared) {
            (Some(last), _) => last.nav,
            (None, Some(Cleared { nav: Some(nav), .. })) => *nav,
            _ => PRICE_SCALE,
        }
    }

    fn nav(&self, price: &Price) -> i128 {
        let reference = self.reference_price();
        match *price {
            Price::Step(bps) => reference + reference * i128::from(bps) / BPS,
            Price::Cap { up, past } => {
                let bps = if up {
                    self.config.max_up_bps
                } else {
                    self.config.max_down_bps
                };
                let reach = reference * i128::from(bps) / BPS + i128::from(past);
                if up {
                    reference + reach
                } else {
                    reference - reach
                }
            }
            Price::Absolute(nav) => nav,
        }
    }

    /// The rules' outcome for an attestation now, in the order the oracle checks them.
    fn attest_outcome(&self, nav: i128, expires_at: u64) -> Result<(), OracleError> {
        let cfg = &self.config;
        let now = self.now();
        if self.nav_paused {
            return Err(OracleError::NavPaused);
        }
        if !in_band(cfg, nav) {
            return Err(OracleError::NavOutOfBand);
        }
        if expires_at <= now {
            return Err(OracleError::ExpiresInPast);
        }
        if expires_at.min(now + cfg.freshness_duration) < now + cfg.cooldown_secs {
            return Err(OracleError::ExpiresBeforeCooldown);
        }
        match (&self.latest, &self.cleared) {
            (Some(last), _) => {
                if now < last.accepted_at + cfg.cooldown_secs {
                    return Err(OracleError::CooldownActive);
                }
                if !within_caps(cfg, last.nav, nav) {
                    return Err(OracleError::DeviationExceeded);
                }
            }
            (None, Some(cleared)) if !self.setup_open => {
                let capped = cleared
                    .nav
                    .is_some_and(|earlier| within_caps(cfg, earlier, nav));
                if capped {
                    if now < cleared.at + cfg.cooldown_secs {
                        return Err(OracleError::CooldownActive);
                    }
                } else if now < cleared.at + self.clock.delay {
                    return Err(OracleError::ClearDelayActive);
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// What an accepted report must satisfy, given what the oracle held before it.
    fn accepted_report_meets_the_rules(
        &self,
        nav: i128,
        expires_at: u64,
    ) -> Result<(), TestCaseError> {
        let cfg = &self.config;
        let now = self.now();
        prop_assert!(!self.nav_paused, "accepted while the NAV is paused");
        prop_assert!(
            in_band(cfg, nav) && (MIN_ANSWER..=MAX_ANSWER).contains(&nav),
            "accepted outside the answer band"
        );
        if let Some(last) = &self.latest {
            prop_assert!(
                now >= last.accepted_at + cfg.cooldown_secs,
                "accepted inside the cooldown"
            );
            prop_assert!(within_caps(cfg, last.nav, nav), "accepted beyond the caps");
        } else if let (Some(cleared), false) = (&self.cleared, self.setup_open) {
            let capped = cleared
                .nav
                .is_some_and(|earlier| within_caps(cfg, earlier, nav));
            let wait = if capped {
                cfg.cooldown_secs
            } else {
                self.clock.delay
            };
            prop_assert!(
                now >= cleared.at + wait,
                "accepted before its wait after a clear"
            );
        }
        let stored = self.oracle.latest();
        prop_assert_eq!(stored.nav_per_share, nav);
        prop_assert_eq!(stored.accepted_at, now);
        prop_assert_eq!(
            stored.expires_at,
            expires_at.min(now + cfg.freshness_duration)
        );
        prop_assert!(stored.expires_at <= now + cfg.freshness_duration);
        prop_assert!(stored.expires_at >= now + cfg.cooldown_secs);
        Ok(())
    }

    fn attest(&mut self, price: &Price, expires_in: Option<u64>) -> Result<(), TestCaseError> {
        prop_assert_eq!(self.oracle.config(), self.config.clone());
        let nav = self.nav(price);
        let now = self.now();
        let expires_at = expires_in.map_or(u64::MAX, |secs| now + secs);
        let input = NavInput {
            nav_per_share: nav,
            expires_at,
            proof_hash: BytesN::from_array(&self.e, &[7; 32]),
            proof_uri: String::from_str(&self.e, "ipfs://strata-proof"),
        };
        let expected = self.attest_outcome(nav, expires_at);
        let result = outcome(self.oracle.try_attest(&input, &self.attester));
        if result.is_ok() {
            self.accepted_report_meets_the_rules(nav, expires_at)?;
            self.latest = Some(Stored {
                nav,
                accepted_at: now,
                expires_at: expires_at.min(now + self.config.freshness_duration),
                window: self.config.freshness_duration,
            });
            self.cleared = None;
        }
        prop_assert_eq!(result, expected.map_err(Error::from));
        Ok(())
    }

    fn clear(&mut self) -> Result<(), TestCaseError> {
        let result = outcome(self.oracle.try_clear_latest());
        if !self.nav_paused {
            prop_assert_eq!(result, Err(OracleError::NavNotPaused.into()));
            return Ok(());
        }
        prop_assert_eq!(result, Ok(()));
        if let Some(last) = self.latest.take() {
            self.cleared = Some(Cleared {
                nav: Some(last.nav),
                at: self.now(),
            });
        }
        Ok(())
    }

    fn set_config(&mut self, config: OracleConfig) -> Result<(), TestCaseError> {
        let freshness_only = config
            == OracleConfig {
                freshness_duration: config.freshness_duration,
                ..self.config.clone()
            }
            && config.freshness_duration <= self.config.freshness_duration;
        let expected = if !valid(&config) {
            Err(OracleError::InvalidConfig)
        } else if !self.setup_open && !freshness_only {
            Err(OracleError::UseTimelock)
        } else {
            Ok(())
        };
        let result = outcome(self.oracle.try_set_config(&config));
        prop_assert_eq!(result, expected.map_err(Error::from));
        if result.is_ok() {
            self.config = config;
        }
        Ok(())
    }

    fn propose(&mut self, config: OracleConfig) -> Result<(), TestCaseError> {
        let expected = if !valid(&config) {
            Err(OracleError::InvalidConfig)
        } else if self.setup_open {
            Err(OracleError::SetupOpen)
        } else if self.pending.len() >= MAX_PENDING as usize {
            Err(OracleError::TooManyPendingChanges)
        } else {
            Ok(())
        };
        let result = self
            .oracle
            .try_propose_change(&OracleChange::Config(config.clone()));
        if let Ok(Ok(id)) = result {
            self.pending.push(Pending {
                id,
                config,
                proposed_at: self.now(),
                delay: self.clock.delay,
                paused_secs: self.clock.paused_secs,
            });
        }
        prop_assert_eq!(outcome(result), expected.map_err(Error::from));
        Ok(())
    }

    fn apply_oldest(&mut self) -> Result<(), TestCaseError> {
        let Some(next) = self.pending.first().cloned() else {
            return Ok(());
        };
        let eta = self.eta(&next);
        let expected = if self.clock.paused {
            Err(OracleError::VaultPaused)
        } else if self.now() < eta {
            Err(OracleError::ChangeNotReady)
        } else {
            Ok(())
        };
        let result = outcome(self.oracle.try_apply_change(&next.id));
        prop_assert_eq!(result, expected.map_err(Error::from));
        if result.is_ok() {
            self.pending.remove(0);
            self.config = next.config;
        }
        Ok(())
    }

    fn finish_setup(&mut self) -> Result<(), TestCaseError> {
        let expected = if self.setup_open {
            Ok(())
        } else {
            Err(OracleError::SetupClosed.into())
        };
        prop_assert_eq!(outcome(self.oracle.try_finish_setup()), expected);
        self.setup_open = false;
        Ok(())
    }

    fn eta(&self, change: &Pending) -> u64 {
        change.proposed_at + change.delay + (self.clock.paused_secs - change.paused_secs)
    }

    fn wait_for(&mut self, mark: &Mark, offset: i8) {
        let target = match mark {
            Mark::Cooldown => match (&self.latest, &self.cleared) {
                (Some(last), _) => Some(last.accepted_at + self.config.cooldown_secs),
                (None, Some(cleared)) => Some(cleared.at + self.config.cooldown_secs),
                _ => None,
            },
            Mark::ClearDelay => self
                .cleared
                .as_ref()
                .map(|cleared| cleared.at + self.clock.delay),
            Mark::Expiry => self.latest.as_ref().map(|last| last.expires_at),
            Mark::OldestEta => self.pending.first().map(|next| self.eta(next)),
        };
        if let Some(target) = target.and_then(|t| t.checked_add_signed(offset.into())) {
            if target > self.now() {
                self.wait(target - self.now());
            }
        }
    }

    fn step(&mut self, op: &Op) -> Result<(), TestCaseError> {
        match op {
            Op::Attest { price, expires_in } => self.attest(price, *expires_in)?,
            Op::PauseNav => {
                self.oracle.pause_nav(&self.guardian);
                self.nav_paused = true;
            }
            Op::LiftNavPause => {
                self.oracle.set_nav_paused(&false);
                self.nav_paused = false;
            }
            Op::Clear => self.clear()?,
            Op::ClearAndResume => {
                self.oracle.pause_nav(&self.guardian);
                self.nav_paused = true;
                self.clear()?;
                self.oracle.set_nav_paused(&false);
                self.nav_paused = false;
            }
            Op::SetConfig(config) => self.set_config(config.clone())?,
            Op::SetFreshness(freshness) => self.set_config(OracleConfig {
                freshness_duration: *freshness,
                ..self.config.clone()
            })?,
            Op::ProposeConfig(config) => self.propose(config.clone())?,
            Op::ApplyOldest => self.apply_oldest()?,
            Op::FinishSetup => self.finish_setup()?,
            Op::SetDelay(delay) => {
                self.clock.delay = *delay;
                self.vault.set(&self.clock);
            }
            Op::PauseVault(paused) => {
                self.clock.paused = *paused;
                self.vault.set(&self.clock);
            }
            Op::Wait(secs) => self.wait(*secs),
            Op::WaitFor(mark, offset) => self.wait_for(mark, *offset),
        }
        self.holds_after_every_step()
    }

    /// The stored report, the feed's state and the freshness window, against the model.
    fn holds_after_every_step(&self) -> Result<(), TestCaseError> {
        let now = self.now();
        match &self.latest {
            Some(model) => {
                let stored = self.oracle.latest();
                prop_assert_eq!(stored.nav_per_share, model.nav);
                prop_assert_eq!(stored.accepted_at, model.accepted_at);
                prop_assert_eq!(stored.expires_at, model.expires_at);
                prop_assert!(stored.expires_at <= stored.accepted_at + model.window);
            }
            None => prop_assert_eq!(
                outcome(self.oracle.try_latest()),
                Err(OracleError::NoRecord.into())
            ),
        }
        let readable = self
            .latest
            .as_ref()
            .is_some_and(|last| now <= last.expires_at && in_band(&self.config, last.nav));
        let expected = if self.nav_paused {
            OracleState::Paused
        } else if readable {
            OracleState::Valid
        } else {
            OracleState::Stale
        };
        prop_assert_eq!(self.oracle.state(), expected);
        prop_assert_eq!(self.oracle.is_stale(), !readable);
        if let (OracleState::Valid, Some(last)) = (expected, &self.latest) {
            prop_assert!(now <= last.accepted_at + last.window);
        }
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(cases(64)))]

    /// Any order of reports, NAV pauses, clears, config changes, vault clock changes and time.
    #[test]
    fn every_accepted_report_meets_the_rules(
        initial in deployable(),
        setup_steps in 0usize..8,
        ops in proptest::collection::vec(op(), 1..60),
    ) {
        let mut run = Run::new(initial);
        for (i, op) in ops.iter().enumerate() {
            if i == setup_steps && run.setup_open {
                run.finish_setup()?;
            }
            run.step(op)?;
        }
    }
}
