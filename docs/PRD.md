# Texas Hold 'Em Poker — Product Requirements

## Concept

A Texas Hold 'Em Poker website that charges a flat monthly fee instead of taking a rake per hand, so players are never punished for playing more.

## Front Page

- Display the rake savings statistic prominently:
  - Formula: `(0.05 * 10) / 8 * 60 = $3.75/hr` lost to rake at traditional sites
  - Players recover the subscription cost after ~3 hours of play per month
  - Fine print explaining assumptions: 5% average online rake, average pot $5–$20, 1 hand/min, 8 players (player wins 1/8 of hands on average)
- Public game browser: list of open games showing:
  - Small/big blind sizes (default: $0.10 / $0.20)
  - Current players at table (out of 8)
  - Min/max buy-in ($10 – $40)
- Button to create a new game (public or private)
- Access to player profile (view/edit)
- Deposit funds / purchase monthly subscription

## Player Profiles

- Unique nickname + profile picture (select from preset options)
- Balance shown on hover over profile
- Stats tracked:
  - VPIP — % of hands player voluntarily puts chips in (excluding forced blinds)
  - PFR — % of hands player opens with a raise preflop
  - Flop C-Bet — % of time preflop raiser bets the flop
  - WTSD — % of times player reaches showdown after seeing the flop
  - Total hands played, hands participated in, hands won

## Transactions

- All deposits/withdrawals handled via cryptocurrency
- In-site currency:
  - **Tokens** — balance held in account
  - **Chips** — tokens actively in play at a table
  - 1:1 exchange rate with crypto (both directions)
- Subscription tiers:
  - Monthly: first month free (auto-enrolls in recurring; canceling before trial ends terminates trial immediately)
  - Yearly: $100/year
  - After free trial: pay via account balance or auto-pay
- Token deposits: recommended amounts + custom amount option
- Backend updates token balances in real time throughout each hand — no funds lost on disconnect

## Game Logic

- Standard Texas Hold 'Em rules (no special variants like bomb pots)
- Clean, fast gameplay loop
- Hand evaluation must handle all edge cases: chopped pots, all-in side pots, split pots
- Player action buttons (fold, call, raise, check, check/fold, etc.) visible at all times; pre-selected actions execute silently until it is the player's turn — opponents cannot see pending actions
- UI/UX modeled after established poker sites; differentiation is the business model, not novel gameplay mechanics

## Development Constraint

- Run on localhost only (no public deployment planned at this stage)
