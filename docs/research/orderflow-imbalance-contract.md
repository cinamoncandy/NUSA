# Event-based order-flow imbalance contract

## Scope

This document defines a research-only feature contract. It creates no signal
promotion, TradePermission, order, PAPER, or LIVE authority. Synthetic fixtures may
exercise the arithmetic; actual market data require a separately approved source,
market, UTC period, retention and preregistration before read or aggregation.

## Required observation

Each observation must carry one market and source identity, a source event timestamp,
a local received/availability timestamp, a strictly increasing contiguous source
sequence, and the best bid/ask prices and displayed sizes after that event. The first
observation is the initial state and contributes no flow. Each later observation must
be a valid sequential update. A gap, duplicate, timestamp regression, source change,
crossed/locked book or missing sequence invalidates the segment; do not fill it with
zero flow. Begin a new segment only from a separately identified valid snapshot and
record the reset boundary.

For event `n`, let best bid price/size be `b_n, B_n` and best ask price/size be
`a_n, A_n`. The bid contribution is `B_n` when the bid price rises, `B_n - B_(n-1)`
when unchanged, and `-B_(n-1)` when it falls. The ask contribution is `A_n` when the
ask price falls, `A_n - A_(n-1)` when unchanged, and `-A_(n-1)` when it rises.
Event OFI is bid contribution minus ask contribution. Report both the event series and
sum over a preregistered interval; do not aggregate across gaps or markets.

The feature becomes available no earlier than the local received time of the last
event used. Predictive evaluation must use only outcomes strictly after that time and
must separately test prediction and execution after declared latency, costs, spread,
slippage, partial fills and capacity.

## Current NUSA data limitation

`UpbitOrderBook` currently exposes full book snapshots without a source sequence or
local received timestamp. Those snapshots cannot establish event continuity and are
not eligible input for full event-based OFI. The new calculator therefore requires
explicit sequence and received-time fields; current Upbit snapshot records fail closed
at this boundary. Existing top-depth snapshot imbalance studies are a distinct feature
and must not be relabeled as event-based OFI. No real order-book data was fetched or
aggregated for this implementation.
