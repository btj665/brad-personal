// Measures the Pot of Gold side bet at the Free Bet table.
//
// The side bet pays on how many free-bet buttons the player collects in a round,
// so all it needs is the distribution of that count under the strategy the table
// actually plays. This deals real rounds of the Free Bet preset with perfect
// basic strategy, tallies the buttons, and turns the distribution into the bet's
// exact return — the same "measured, not copied" approach as `npm run edge`.
//
//   npm run pog:edge
//   npm run pog:edge -- 4000000

import { BOT_ROSTER } from '../src/content/bots'
import { presetById } from '../src/content/presets'
import { POT_OF_GOLD_PAYS } from '../src/engine/rules'
import { Game } from '../src/engine/table'

const ROUNDS = Number(process.argv[2] ?? 2_000_000)
const BASIC = BOT_ROSTER[0].profile

const game = new Game({
  rules: presetById('free-bet').rules,
  seed: 20261202,
  humanSeat: 0,
  humanBankroll: 1e12,
  humanBot: BASIC,
  bots: [],
})
const seat = game.human
const top = POT_OF_GOLD_PAYS.length - 1
const counts = new Array<number>(top + 1).fill(0)

for (let i = 0; i < ROUNDS; i++) {
  game.playRound()
  // playRound stops on the settled table, so this round's count is still there.
  counts[Math.min(seat.freeBets, top)]++
}

// Return per unit staked, and its standard error, from the per-round payout.
let mean = 0
let meanSq = 0
for (let k = 0; k <= top; k++) {
  const p = counts[k] / ROUNDS
  const paid = POT_OF_GOLD_PAYS[k] > 0 ? POT_OF_GOLD_PAYS[k] + 1 : 0
  mean += p * paid
  meanSq += p * paid * paid
}
const stderr = Math.sqrt((meanSq - mean * mean) / ROUNDS)
const edge = 1 - mean

const pct = (x: number) => `${(x * 100).toFixed(3)}%`
console.log(`\nPot of Gold — ${ROUNDS.toLocaleString()} rounds of Free Bet, basic strategy\n`)
console.log('buttons'.padEnd(9) + 'pays'.padStart(8) + 'rounds'.padStart(12) + 'probability'.padStart(14) + 'return'.padStart(10))
console.log('-'.repeat(53))
for (let k = 0; k <= top; k++) {
  const p = counts[k] / ROUNDS
  const paid = POT_OF_GOLD_PAYS[k] > 0 ? POT_OF_GOLD_PAYS[k] + 1 : 0
  console.log(
    `${k}${k === top ? '+' : ''}`.padEnd(9) +
      (POT_OF_GOLD_PAYS[k] > 0 ? `${POT_OF_GOLD_PAYS[k]}:1` : 'lose').padStart(8) +
      counts[k].toLocaleString().padStart(12) +
      p.toExponential(3).padStart(14) +
      pct(p * paid).padStart(10),
  )
}
console.log('-'.repeat(53))
console.log(`return ${pct(mean)}   house edge ${pct(edge)} ± ${pct(2 * stderr)} (2σ)\n`)
