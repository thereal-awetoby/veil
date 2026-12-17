/// 1.0 in 18-decimal fixed point.
pub const ONE: u256 = 1000000000000000000;

/// SY amount to asset value at `index` (asset per SY, 18 decimals). Rounds down.
pub fn sy_to_asset(index: u256, amount_sy: u256) -> u256 {
    amount_sy * index / ONE
}

/// Asset value to SY amount at `index`. Rounds down.
pub fn asset_to_sy(index: u256, amount_asset: u256) -> u256 {
    amount_asset * ONE / index
}

/// SY interest earned by `principal` YT while the index moved from `prev_index` to
/// `current_index`: principal * (current - prev) / (prev * current). Rounds down.
pub fn interest_from_index(principal: u256, prev_index: u256, current_index: u256) -> u256 {
    principal * (current_index - prev_index) * ONE / (prev_index * current_index)
}

/// `amount * rate` with an 18-decimal rate. Rounds down.
pub fn mul_down(amount: u256, rate: u256) -> u256 {
    amount * rate / ONE
}
