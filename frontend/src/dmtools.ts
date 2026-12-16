// The DM's toolkit: aids for running the game, aimed at a first-time DM. All of
// it runs in the DM's browser. Nothing here is sent to the server or shown to
// players; notes and initiative are kept in localStorage, per campaign.

import type { StateView } from './api'
import { abilityMod, esc, signed } from './util'

const d = (sides: number) => {
  // Rejection sampling keeps the die fair.
  const limit = Math.floor(2 ** 32 / sides) * sides
  const buf = new Uint32Array(1)
  do crypto.getRandomValues(buf)
  while (buf[0] >= limit)
  return (buf[0] % sides) + 1
}
const pick = <T>(list: T[]): T => list[d(list.length) - 1]

const TABS = [
  ['start', '🧭 Start here'],
  ['init', '⚔ Initiative'],
  ['encounter', '🐉 Encounter'],
  ['secret', '🎲 Secret dice'],
  ['rules', '📖 Rules'],
  ['conditions', '💫 Conditions'],
  ['improv', '✨ Improvise'],
  ['notes', '📝 Notes'],
] as const

// --- reference text -------------------------------------------------------

const GUIDE: [string, string[]][] = [
  ['Before the session', [
    'Add each player under The Party, then use Stats to enter their HP, AC and ability scores.',
    'Upload your maps and use Reveal areas to cover anything the party hasn’t seen.',
    'Open the board or spectate window on the projector.',
    'Know three things: where they start, what goes wrong, and one person who wants something.',
  ]],
  ['The basic loop', [
    'Describe the scene in two or three sentences. Mention something to see, hear or smell.',
    'Ask “What do you do?”',
    'If the outcome is certain, just say what happens. Only roll when failure is possible and interesting.',
    'Set a DC, call for the roll, then describe the result. Pass or fail, something should change.',
  ]],
  ['When you don’t know a rule', [
    'Make a quick ruling, say you’ll look it up later, and keep playing.',
    'Good default: an ability check against DC 15.',
    'If circumstances help, give advantage. If they hurt, give disadvantage.',
  ]],
  ['When the table stalls', [
    'Recap what they know and list two or three obvious options.',
    'Have someone arrive, or something break.',
    'Ask a quiet player directly what their character is doing.',
    'Let a failed roll succeed at a cost, so the story still moves.',
  ]],
]

const RULES: [string, string[]][] = [
  ['Rolling', [
    'Roll d20 + ability modifier + proficiency (if proficient). Meeting the DC succeeds.',
    'Attack: meet or beat the target’s AC. A natural 20 always hits and doubles the damage dice; a natural 1 always misses.',
    'Advantage: roll two d20s and keep the higher. Disadvantage: keep the lower. Having both cancels out.',
    'Check: the character tries something. Saving throw: something happens to the character.',
    'Passive Perception is 10 + the Perception modifier. Use it when nobody is actively looking.',
  ]],
  ['On your turn', [
    'Move up to your speed, take one action, and take one bonus action if a feature gives you one.',
    'Reaction: one per round, such as an opportunity attack when an enemy leaves your reach.',
    'Actions: Attack, cast a spell, Dash, Disengage, Dodge, Help, Hide, Ready, Search, use an object.',
  ]],
  ['Cover', [
    'Half cover: +2 to AC and Dexterity saves.',
    'Three-quarters cover: +5 to AC and Dexterity saves.',
    'Total cover: can’t be targeted directly.',
  ]],
  ['At 0 hit points', [
    'A character falls unconscious and makes a death save at the start of each turn: d20, 10 or higher succeeds.',
    'Three successes: stable. Three failures: dead. A natural 20 restores 1 HP; a natural 1 counts as two failures.',
    'Damage at 0 HP is one failure, or two from a critical hit. Any healing brings them back.',
  ]],
  ['Spells', [
    'A character can concentrate on only one spell at a time.',
    'Taking damage while concentrating: Constitution save against DC 10 or half the damage, whichever is higher.',
    'Spell save DC is 8 + proficiency + spellcasting modifier.',
  ]],
  ['Resting', [
    'Short rest (1 hour): spend hit dice to heal, adding the Constitution modifier to each.',
    'Long rest (8 hours): regain all HP and most abilities. One per 24 hours.',
  ]],
  ['Falling', ['1d6 damage for every 10 feet, up to 20d6. The character lands prone.']],
]

const DC_ROWS = [
  ['5', 'Very easy', 'Climb a knotted rope'],
  ['10', 'Easy', 'Hear an approaching patrol'],
  ['15', 'Medium', 'Pick an ordinary lock'],
  ['20', 'Hard', 'Swim in a storm'],
  ['25', 'Very hard', 'Pick a master-made lock'],
  ['30', 'Nearly impossible', 'Leap a 30-foot chasm'],
]
const DAMAGE_ROWS = [
  ['1–4', '1d10', '2d10', '4d10'],
  ['5–10', '2d10', '4d10', '10d10'],
  ['11–16', '4d10', '10d10', '18d10'],
  ['17–20', '10d10', '18d10', '24d10'],
]

const CONDITIONS: [string, string][] = [
  ['Blinded', 'Can’t see; fails checks that need sight. Its attacks have disadvantage, attacks against it have advantage.'],
  ['Charmed', 'Can’t attack the charmer. The charmer has advantage on social checks against it.'],
  ['Deafened', 'Can’t hear; fails checks that need hearing.'],
  ['Frightened', 'Disadvantage on checks and attacks while it can see the source. Can’t willingly move closer to it.'],
  ['Grappled', 'Speed is 0. Ends if the grappler is incapacitated or they are moved apart.'],
  ['Incapacitated', 'Can’t take actions or reactions.'],
  ['Invisible', 'Can’t be seen without magic. Its attacks have advantage, attacks against it have disadvantage.'],
  ['Paralyzed', 'Incapacitated, can’t move or speak. Fails Strength and Dexterity saves. Attacks have advantage; hits from within 5 feet are critical.'],
  ['Petrified', 'Turned to stone and incapacitated. Resists all damage. Fails Strength and Dexterity saves; attacks have advantage.'],
  ['Poisoned', 'Disadvantage on attacks and ability checks.'],
  ['Prone', 'Can only crawl; its attacks have disadvantage. Attacks from within 5 feet have advantage, from farther away disadvantage. Standing costs half its speed.'],
  ['Restrained', 'Speed is 0. Its attacks and Dexterity saves have disadvantage; attacks against it have advantage.'],
  ['Stunned', 'Incapacitated, can’t move. Fails Strength and Dexterity saves; attacks against it have advantage.'],
  ['Unconscious', 'Incapacitated, prone, unaware, drops what it holds. Fails Strength and Dexterity saves. Attacks have advantage; hits from within 5 feet are critical.'],
]

// --- improvisation tables -------------------------------------------------

const IMPROV: Record<string, () => string> = {
  'Someone they meet': () =>
    `${pick(['Maren', 'Tobin', 'Isolde', 'Garrick', 'Wren', 'Osric', 'Petra', 'Dunstan', 'Yara', 'Corvin', 'Hesta', 'Bram'])} ${pick(['Ashdown', 'Thistlewick', 'Blackwater', 'Copperpot', 'Vane', 'Hollis', 'Underhill', 'Marsh'])}, a ${pick(['ferry keeper', 'retired soldier', 'travelling herbalist', 'nervous clerk', 'gravedigger', 'smuggler', 'junior priest', 'map seller', 'innkeeper', 'hunter'])} who ${pick(['never makes eye contact', 'laughs at the wrong moments', 'whispers everything', 'is always eating', 'quotes a dead grandmother', 'counts coins while talking', 'distrusts magic', 'is far too friendly'])}. They want ${pick(['a letter delivered quietly', 'a debt forgotten', 'news of a missing sibling', 'protection until morning', 'to leave town tonight', 'a family heirloom back', 'someone to blame'])}.`,
  'Tavern': () =>
    `The ${pick(['Drowned', 'Gilded', 'Crooked', 'Laughing', 'Last', 'Sleeping', 'Broken'])} ${pick(['Griffin', 'Lantern', 'Kettle', 'Saint', 'Boar', 'Anchor', 'Crown'])}: ${pick(['half empty and too quiet', 'packed for a wedding', 'smelling of smoke and cider', 'run by feuding twins', 'built inside an old chapel'])}. Tonight, ${pick(['someone is buying every round', 'a stranger is asking about the party', 'a card game is turning ugly', 'the cellar door is nailed shut', 'a bard is singing about something that hasn’t happened yet'])}.`,
  'Rumour': () =>
    `“${pick(['The old mill', 'The north road', 'The mayor’s cellar', 'That shrine on the hill', 'The dry well'])} ${pick(['has lights in it after midnight', 'is where the missing goats ended up', 'was sealed for a reason', 'belongs to someone who died years ago', 'is worth more than it looks'])}.” It is ${pick(['true', 'true, but out of date', 'half true', 'a lie someone is spreading on purpose'])}.`,
  'Complication': () =>
    pick(['Reinforcements arrive, but they’re after someone else.', 'The floor starts to give way.', 'Someone recognises a party member.', 'A light source goes out.', 'The thing they came for is already gone.', 'An innocent bystander wanders in.', 'The weather turns, badly.', 'An enemy offers to surrender, for a price.', 'A bell begins to ring.', 'The way back is blocked.']),
  'Something in the room': () =>
    pick(['A half-finished meal, still warm.', 'A locked box that rattles when no one touches it.', 'Scratches on the inside of the door.', 'A portrait with its eyes painted over.', 'A map with one road crossed out.', 'A child’s toy, spotless in the dust.', 'A journal whose last page is torn out.', 'Candles burning with no smoke.']),
  'Small treasure': () =>
    `${d(6) + d(6)} gp and ${pick(['a silver ring with someone’s initials', 'a potion of healing (2d4 + 2)', 'a key with no obvious lock', 'a finely made dagger worth 10 gp', 'a sealed letter to a noble', 'a small garnet worth 25 gp', 'a compass that points to something other than north', 'a scroll of a first-level spell'])}.`,
  'Why a fight stops': () =>
    pick(['Their leader falls and the rest run.', 'They grab what they came for and leave.', 'They offer information in exchange for their lives.', 'Something bigger arrives and everyone scatters.', 'They realise they’ve attacked the wrong people.', 'The building is on fire now.']),
}

// --- encounter maths ------------------------------------------------------

// XP thresholds per character by level: easy, medium, hard, deadly (2014 rules).
const THRESHOLDS = [
  [25, 50, 75, 100], [50, 100, 150, 200], [75, 150, 225, 400], [125, 250, 375, 500],
  [250, 500, 750, 1100], [300, 600, 900, 1400], [350, 750, 1100, 1700], [450, 900, 1400, 2100],
  [550, 1100, 1600, 2400], [600, 1200, 1900, 2800], [800, 1600, 2400, 3600], [1000, 2000, 3000, 4500],
  [1100, 2200, 3400, 5100], [1250, 2500, 3800, 5700], [1400, 2800, 4300, 6400], [1600, 3200, 4800, 7200],
  [2000, 3900, 5900, 8800], [2100, 4200, 6300, 9500], [2400, 4900, 7300, 10900], [2800, 5700, 8500, 12700],
]
const CR_XP: [string, number][] = [
  ['0', 10], ['1/8', 25], ['1/4', 50], ['1/2', 100], ['1', 200], ['2', 450], ['3', 700], ['4', 1100],
  ['5', 1800], ['6', 2300], ['7', 2900], ['8', 3900], ['9', 5000], ['10', 5900], ['11', 7200],
  ['12', 8400], ['13', 10000], ['14', 11500], ['15', 13000], ['16', 15000], ['17', 18000],
  ['18', 20000], ['19', 22000], ['20', 25000],
]
const MULTIPLIERS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5]

/** Adjusted XP and difficulty for `count` monsters worth `xp` each. */
export function rateEncounter(levels: number[], count: number, xp: number) {
  let step = count >= 15 ? 6 : count >= 11 ? 5 : count >= 7 ? 4 : count >= 3 ? 3 : count === 2 ? 2 : 1
  if (levels.length < 3) step++
  else if (levels.length >= 6) step--
  const adjusted = count * xp * MULTIPLIERS[step]
  const limits = [0, 1, 2, 3].map((i) =>
    levels.reduce((sum, l) => sum + THRESHOLDS[Math.min(20, Math.max(1, l)) - 1][i], 0),
  )
  const rank = limits.filter((l) => adjusted >= l).length
  return { adjusted, limits, label: ['Trivial', 'Easy', 'Medium', 'Hard', 'Deadly'][rank], rank }
}

const ENCOUNTER_ADVICE = [
  'Hardly a fight. Good for showing off.',
  'They should win with little lost.',
  'A scare or two, but casualties are unlikely.',
  'Someone may go down. Give them a chance to prepare.',
  'Characters could die. Make sure there’s a way to escape.',
]

// --- markup ---------------------------------------------------------------

const sections = (list: [string, string[]][]) =>
  `<div class="tool-cols">${list
    .map(([h, items]) => `<div class="tool-ref"><h3>${h}</h3><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul></div>`)
    .join('')}</div>`
const table = (head: string[], rows: string[][]) =>
  `<table class="tool-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`

export function toolkitHtml(): string {
  const panel: Record<(typeof TABS)[number][0], string> = {
    start: sections(GUIDE),
    init: `
      <div class="tool-row">
        <button class="btn btn--sm" type="button" data-init-party>＋ Party</button>
        <button class="btn btn--sm" type="button" data-init-enemies>＋ Enemies on the board</button>
        <span class="tool-gap"></span>
        <strong data-round></strong>
        <button class="btn btn--gold btn--sm" type="button" data-init-next>Next turn</button>
        <button class="btn btn--ghost btn--sm" type="button" data-init-clear>Clear</button>
      </div>
      <form class="tool-row" data-init-add>
        <input name="who" placeholder="Name, e.g. Goblin 1" aria-label="Name" required />
        <input name="mod" type="number" placeholder="Init. bonus" aria-label="Initiative bonus" />
        <input name="hp" type="number" min="0" placeholder="HP" aria-label="Hit points" />
        <button class="btn btn--sm" type="submit">Add &amp; roll</button>
      </form>
      <p class="muted tool-note">Initiative is rolled for you using the Dexterity modifier. If players roll their own, type over the number.</p>
      <div data-init-list></div>`,
    encounter: `
      <p class="muted tool-note" data-enc-party></p>
      <div class="tool-row">
        <label>How many<input type="number" min="1" max="50" value="4" data-enc-count /></label>
        <label>Challenge rating<select data-enc-cr>${CR_XP.map(
          ([cr, xp]) => `<option value="${xp}"${cr === '1/4' ? ' selected' : ''}>CR ${cr} (${xp} XP)</option>`,
        ).join('')}</select></label>
        <label>Level if not set<input type="number" min="1" max="20" value="1" data-enc-level /></label>
      </div>
      <div class="enc-out" data-enc-out></div>`,
    secret: `
      <p class="muted tool-note">Only you see these. Rolls from the Dice card go in the Chronicle, where players can read them.</p>
      <div class="tool-row">
        <label>Bonus<input type="number" value="0" data-sec-mod /></label>
        <button class="btn btn--gold" type="button" data-sec="normal">d20</button>
        <button class="btn" type="button" data-sec="adv">Advantage</button>
        <button class="btn" type="button" data-sec="dis">Disadvantage</button>
      </div>
      <div class="tool-row">
        <label>Dice<input type="number" min="1" max="40" value="2" data-sec-n /></label>
        ${[4, 6, 8, 10, 12, 100].map((s) => `<button class="btn btn--sm" type="button" data-sec-die="${s}">d${s}</button>`).join('')}
      </div>
      <ol class="sec-log" data-sec-log reversed></ol>`,
    rules: `
      <h3>How hard is it?</h3>${table(['DC', 'Difficulty', 'Example'], DC_ROWS)}
      <h3>Damage you make up on the spot</h3>${table(['Party level', 'Painful', 'Dangerous', 'Deadly'], DAMAGE_ROWS)}
      ${sections(RULES)}`,
    conditions: `<dl class="tool-cond">${CONDITIONS.map(([n, t]) => `<div><dt>${n}</dt><dd>${t}</dd></div>`).join('')}</dl>`,
    improv: `
      <p class="muted tool-note">Stuck? Click one and say it as if you’d planned it.</p>
      <div class="tool-row">${Object.keys(IMPROV).map((k) => `<button class="btn btn--sm" type="button" data-improv="${k}">${k}</button>`).join('')}</div>
      <p class="improv-out" data-improv-out aria-live="polite"></p>
      <button class="btn btn--ghost btn--sm" type="button" data-improv-keep hidden>Save to notes</button>`,
    notes: `
      <p class="muted tool-note">Private, and saved in this browser as you type.</p>
      <textarea rows="10" data-notes aria-label="Private notes" placeholder="Names you invented, promises made, what to prepare next…"></textarea>`,
  }
  return `
    <section class="card" id="toolkit">
      <h2><span class="rune">🧰</span> DM Toolkit</h2>
      <div class="pick-row">${TABS.map(
        ([id, label]) => `<button class="pick" type="button" data-tab="${id}">${label}</button>`,
      ).join('')}</div>
      ${TABS.map(([id]) => `<div class="tool-panel" data-panel="${id}" hidden>${panel[id]}</div>`).join('')}
    </section>`
}

// --- behaviour ------------------------------------------------------------

interface Combatant {
  key: string
  name: string
  init: number
  mod: number
  hp: number | null
  ally: boolean
}
interface Fight {
  round: number
  turn: string | null
  list: Combatant[]
}

/**
 * Wire the toolkit up. `getState` returns the latest table state, and
 * `getBoardMapId` the map on the board. Returns a function to call after each
 * state update, to refresh the parts that depend on the party.
 */
export function mountToolkit(
  root: ParentNode,
  getState: () => StateView | null,
  getBoardMapId: () => number | null,
): () => void {
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(`#toolkit ${sel}`)!
  const all = (sel: string) => root.querySelectorAll<HTMLElement>(`#toolkit ${sel}`)
  const box = root.querySelector<HTMLElement>('#toolkit')!
  const keyFor = (what: string) => `dnd_dm_${what}:${getState()?.game_name ?? ''}`
  const party = () => getState()?.players.filter((p) => !p.is_dm) ?? []

  const showTab = (id: string) => {
    all('[data-tab]').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === id))
    all('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== id))
    localStorage.setItem('dnd_dm_tab', id)
  }
  const savedTab = localStorage.getItem('dnd_dm_tab')
  showTab(TABS.some(([id]) => id === savedTab) ? savedTab! : 'start')

  // Initiative
  let fight: Fight = { round: 1, turn: null, list: [] }
  const ordered = () => fight.list.sort((a, b) => b.init - a.init || b.mod - a.mod)
  const drawFight = () => {
    localStorage.setItem(keyFor('fight'), JSON.stringify(fight))
    q('[data-round]').textContent = fight.turn ? `Round ${fight.round}` : ''
    q('[data-init-list]').innerHTML =
      ordered()
        .map(
          (c) => `<div class="init-row${c.key === fight.turn ? ' is-turn' : ''}" data-key="${esc(c.key)}">
            <input type="number" value="${c.init}" data-set="init" aria-label="Initiative for ${esc(c.name)}" />
            <span class="init-name">${c.ally ? '🛡' : '☠'} ${esc(c.name)}</span>
            ${c.ally ? '' : `<label>HP<input type="number" min="0" value="${c.hp ?? ''}" data-set="hp" /></label>`}
            <button class="btn btn--ghost btn--sm" type="button" data-init-del aria-label="Remove ${esc(c.name)}">✕</button>
          </div>`,
        )
        .join('') || '<p class="muted">Nobody yet. Add the party and the enemies, then press Next turn.</p>'
  }
  const enlist = (key: string, name: string, mod: number, hp: number | null, ally: boolean) => {
    if (!fight.list.some((c) => c.key === key)) {
      fight.list.push({ key, name, mod, init: d(20) + mod, hp, ally })
    }
  }
  q('[data-init-add]').addEventListener('submit', (e) => {
    e.preventDefault()
    const form = e.target as HTMLFormElement
    const f = new FormData(form)
    const hp = String(f.get('hp'))
    enlist(`x${Date.now()}`, String(f.get('who')).trim(), Number(f.get('mod')) || 0, hp ? Number(hp) : null, false)
    form.reset()
    drawFight()
  })
  q('[data-init-list]').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    const c = fight.list.find((x) => x.key === input.closest<HTMLElement>('[data-key]')?.dataset.key)
    if (!c) return
    if (input.dataset.set === 'hp') c.hp = input.value === '' ? null : Number(input.value)
    else c.init = Number(input.value) || 0
    drawFight()
  })
  const nextTurn = () => {
    const list = ordered()
    if (!list.length) return
    const at = list.findIndex((c) => c.key === fight.turn)
    if (at === list.length - 1) fight.round++
    fight.turn = list[(at + 1) % list.length].key
  }

  // Encounter
  const drawEncounter = () => {
    const fallback = Number(q<HTMLInputElement>('[data-enc-level]').value) || 1
    const levels = party().map((p) => p.stats?.level || fallback)
    q('[data-enc-party]').textContent = levels.length
      ? `Party: ${party().map((p, i) => `${p.name} (level ${levels[i]})`).join(', ')}.`
      : 'Add players to the party first.'
    const count = Math.max(1, Number(q<HTMLInputElement>('[data-enc-count]').value) || 1)
    const r = rateEncounter(levels, count, Number(q<HTMLSelectElement>('[data-enc-cr]').value))
    q('[data-enc-out]').innerHTML = levels.length
      ? `<strong class="enc-label enc-${r.rank}">${r.label}</strong><span>${ENCOUNTER_ADVICE[r.rank]}</span>
         <small class="muted">${r.adjusted} XP after adjusting for numbers. Easy ${r.limits[0]}, medium ${r.limits[1]}, hard ${r.limits[2]}, deadly ${r.limits[3]} (2014 rules).</small>`
      : ''
  }
  box.addEventListener('input', (e) => {
    const t = e.target as HTMLElement
    if (t.closest('[data-panel="encounter"]')) drawEncounter()
    if (t.matches('[data-notes]')) localStorage.setItem(keyFor('notes'), (t as HTMLTextAreaElement).value)
  })

  // Secret dice
  const logRoll = (total: number, how: string) => {
    const li = document.createElement('li')
    li.innerHTML = `<strong>${total}</strong> <span class="muted">${how}</span>`
    q('[data-sec-log]').prepend(li)
    while (q('[data-sec-log]').children.length > 8) q('[data-sec-log]').lastElementChild!.remove()
  }

  box.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button')
    if (!b) return
    const data = b.dataset
    if (data.tab) showTab(data.tab)
    else if ('initParty' in data) {
      for (const p of party()) enlist(`p${p.id}`, p.name, p.stats ? abilityMod(p.stats.abilities[1]) : 0, null, true)
      drawFight()
    } else if ('initEnemies' in data) {
      const map = getState()?.maps.find((m) => m.id === getBoardMapId())
      for (const en of map?.enemies ?? []) enlist(`e${map!.id}-${en.id}`, en.label || 'Enemy', 0, null, false)
      drawFight()
      if (!map?.enemies.length) {
        q('[data-init-list]').insertAdjacentHTML('afterbegin', '<p class="muted">The map on the board has no enemies. Show a map that does, or add them by name.</p>')
      }
    } else if ('initNext' in data) {
      nextTurn()
      drawFight()
    } else if ('initClear' in data) {
      fight = { round: 1, turn: null, list: [] }
      drawFight()
    } else if ('initDel' in data) {
      const key = b.closest<HTMLElement>('[data-key]')!.dataset.key!
      if (fight.turn === key) nextTurn() // don't lose the place in the order
      fight.list = fight.list.filter((c) => c.key !== key)
      if (!fight.list.some((c) => c.key === fight.turn)) fight.turn = null
      drawFight()
    } else if (data.sec) {
      const mod = Number(q<HTMLInputElement>('[data-sec-mod]').value) || 0
      const rolls = data.sec === 'normal' ? [d(20)] : [d(20), d(20)]
      const kept = data.sec === 'dis' ? Math.min(...rolls) : Math.max(...rolls)
      const crit = kept === 20 ? ', natural 20!' : kept === 1 ? ', natural 1' : ''
      const how = { normal: 'd20', adv: 'advantage', dis: 'disadvantage' }[data.sec]
      logRoll(kept + mod, `${how} [${rolls.join(', ')}] ${signed(mod)}${crit}`)
    } else if (data.secDie) {
      const n = Math.min(40, Math.max(1, Number(q<HTMLInputElement>('[data-sec-n]').value) || 1))
      const rolls = Array.from({ length: n }, () => d(Number(data.secDie)))
      logRoll(rolls.reduce((a, x) => a + x, 0), `${n}d${data.secDie} [${rolls.join(', ')}]`)
    } else if (data.improv) {
      q('[data-improv-out]').textContent = IMPROV[data.improv]()
      q('[data-improv-keep]').hidden = false
    } else if ('improvKeep' in data) {
      const notes = q<HTMLTextAreaElement>('[data-notes]')
      notes.value = `${notes.value.trimEnd()}\n- ${q('[data-improv-out]').textContent}`.trimStart()
      localStorage.setItem(keyFor('notes'), notes.value)
      b.hidden = true
    }
  })

  // Saved work is stored per campaign, whose name arrives with the first state.
  let loaded = false
  return () => {
    if (!loaded) {
      loaded = true
      q<HTMLTextAreaElement>('[data-notes]').value = localStorage.getItem(keyFor('notes')) ?? ''
      try {
        fight = JSON.parse(localStorage.getItem(keyFor('fight')) ?? '') as Fight
      } catch {
        // Nothing saved for this campaign yet.
      }
      drawFight()
    }
    drawEncounter()
  }
}
