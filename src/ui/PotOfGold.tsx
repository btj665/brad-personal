// The Pot of Gold: Free Bet Blackjack's side bet.
//
// It pays on how many free-bet buttons you collect in a round — one for every
// free double and every free split — whether those hands go on to win or not.
// Three pieces live here: the bet picker in the betting controls, the pay table,
// and the marker on your seat that fills in as the buttons land.

import {
  POT_OF_GOLD_EDGE,
  POT_OF_GOLD_MAX,
  POT_OF_GOLD_PAYS,
  potOfGoldPays,
} from '../engine/rules'
import type { Seat } from '../engine/types'
import { Chip } from './Chips'

const TOP = POT_OF_GOLD_PAYS.length - 1

/** The pay table as a strip of cells, 1 to 7 free bets. `lit` highlights the
 *  tier a round has reached, so you can watch it climb. */
export function PotOfGoldPaytable({ lit = 0 }: { lit?: number }) {
  return (
    <div className="pog-pays" role="table" aria-label="Pot of Gold pay table">
      {POT_OF_GOLD_PAYS.map((pays, n) =>
        n === 0 ? null : (
          <div key={n} className={`pog-pay${lit === n || (n === TOP && lit > TOP) ? ' pog-pay-lit' : ''}`} role="row">
            <span className="pog-pay-n" role="cell">
              {n}
              {n === TOP ? '+' : ''}
            </span>
            <span className="pog-pay-x" role="cell">
              {pays}:1
            </span>
          </div>
        ),
      )}
    </div>
  )
}

/** The side bet, picked with chips beside the main bet. */
export function PotOfGoldBet({
  side,
  onChange,
  room,
  chips,
}: {
  side: number
  onChange: (n: number) => void
  /** Chips left after the main bet — the side bet can't take more than this. */
  room: number
  chips: number[]
}) {
  const cap = Math.min(POT_OF_GOLD_MAX, room)
  const usable = chips.filter((c) => c <= POT_OF_GOLD_MAX)

  return (
    <div className="pog">
      <div className="pog-head">
        <span className="pog-title">
          <span className="pog-coin" aria-hidden="true" />
          Pot of Gold
        </span>
        <span className="pog-sub">
          Pays on the free bets you collect · up to {POT_OF_GOLD_PAYS[TOP]} to 1
        </span>
      </div>

      <div className="pog-row">
        <div className="pog-chips">
          {usable.map((value) => (
            <Chip
              key={value}
              value={value}
              size={32}
              onClick={() => onChange(Math.min(cap, side + value))}
              disabled={side + value > cap}
            />
          ))}
        </div>
        <div className="pog-stake">
          <span className={`pog-stake-amt${side > 0 ? ' pog-stake-on' : ''}`}>
            {side > 0 ? side.toLocaleString() : 'Off'}
          </span>
          {side > 0 && (
            <button className="btn btn-ghost pog-clear" onClick={() => onChange(0)}>
              Clear
            </button>
          )}
        </div>
      </div>

      <details className="pog-details">
        <summary>Pay table · house edge {POT_OF_GOLD_EDGE.toFixed(1)}%</summary>
        <PotOfGoldPaytable />
        <p className="pog-note">
          Every free double and every free split hands you a free-bet button. The Pot of Gold pays on
          how many you collect this round — win, lose or push. No free bets, and it loses. Maximum{' '}
          {POT_OF_GOLD_MAX}.
        </p>
      </details>
    </div>
  )
}

/** On your seat: the stake, a meter of the buttons collected so far, and the
 *  result once the round settles. */
export function PotOfGoldMarker({ seat }: { seat: Seat }) {
  const n = seat.freeBets
  const settled = seat.potOfGoldReturned !== undefined
  const won = settled && (seat.potOfGoldReturned ?? 0) > 0
  const pays = potOfGoldPays(n)

  return (
    <div className={`pog-marker${won ? ' pog-marker-won' : settled ? ' pog-marker-lost' : ''}`}>
      <span className="pog-marker-label">
        <span className="pog-coin pog-coin-sm" aria-hidden="true" />
        Pot of Gold {seat.potOfGold}
      </span>
      <span className="pog-meter" aria-label={`${n} free bet${n === 1 ? '' : 's'} collected`}>
        {Array.from({ length: TOP }, (_, i) => (
          <span key={i} className={`pog-pip${i < n ? ' pog-pip-on' : ''}`} />
        ))}
      </span>
      <span className="pog-marker-result">
        {settled
          ? won
            ? `+${((seat.potOfGoldReturned ?? 0) - seat.potOfGold).toLocaleString()}`
            : 'No free bets'
          : n > 0
            ? `pays ${pays}:1`
            : ''}
      </span>
    </div>
  )
}
