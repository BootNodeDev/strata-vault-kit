const BPS_DENOM: i128 = 10_000;
fn code(up: u32, down: u32, last: i128, nav: i128) -> bool {
    let bps = if nav >= last { up } else { down };
    last.checked_mul(bps as i128)
        .and_then(|scaled| u128::try_from(scaled / BPS_DENOM).ok())
        .is_some_and(|bound| nav.abs_diff(last) <= bound)
}
fn spec(up: u32, down: u32, last: i128, nav: i128) -> bool {
    let bps = if nav >= last { up } else { down } as u128;
    let room = if last > 0 { (last as u128).saturating_mul(bps) } else { 0 };
    nav.abs_diff(last).saturating_mul(BPS_DENOM as u128) <= room
}
fn main() {
    let mut x: u64 = 88172645463325252;
    let mut rnd = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; x };
    let edges: [i128; 12] = [i128::MIN, i128::MIN + 1, -10001, -1, 0, 1, 9999, 10000, 10001, i128::MAX / 10000, i128::MAX - 1, i128::MAX];
    let mut bad = 0;
    for i in 0..20_000_000u64 {
        let up = (rnd() % 10000 + 1) as u32; let down = (rnd() % 10000 + 1) as u32;
        let pick = |r: u64, r2: u64| -> i128 { match r % 4 { 0 => edges[(r2 % 12) as usize], 1 => (r2 as i128) - (1 << 63), 2 => ((r2 as i128) << 64) | r as i128, _ => (r2 % 100000) as i128 - 50000 } };
        let (a, b, c, d) = (rnd(), rnd(), rnd(), rnd());
        let last = pick(a, b);
        let nav = if i % 3 == 0 { last.wrapping_add((d % 2000) as i128 - 1000) } else { pick(c, d) };
        if code(up, down, last, nav) && !spec(up, down, last, nav) { bad += 1; if bad < 5 { println!("last={last} nav={nav} up={up} down={down}"); } }
    }
    println!("bad={bad}");
}
