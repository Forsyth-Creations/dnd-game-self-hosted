// What the DM can ask the table to roll, with plain-language guidance on when
// each one fits. Follows the fifth-edition skill list.

export const ABILITIES = ['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma']
export const ABILITY_SHORT = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA']

export type RollKind = 'save' | 'skill' | 'ability'
export interface RollOption {
  kind: RollKind
  name: string
  /** Index into `ABILITIES`. */
  ability: number
  when: string
  /** Word stems that suggest this roll. */
  words: string
}

const save = (ability: number, when: string, words: string): RollOption => ({
  kind: 'save', name: `${ABILITIES[ability]} save`, ability, when, words,
})
const skill = (name: string, ability: number, when: string, words: string): RollOption => ({
  kind: 'skill', name, ability, when, words,
})
const check = (ability: number, when: string, words: string): RollOption => ({
  kind: 'ability', name: `${ABILITIES[ability]} check`, ability, when, words,
})

export const ROLLS: RollOption[] = [
  save(0, 'Something tries to shove, pin or drag them', 'shove push pushed pin web restrain knocked wind crush drag'),
  save(1, 'They must get out of the way in time', 'dodg fireball lightning trap explosion breath falling rocks avoid dart collapse'),
  save(2, 'Their body has to endure it', 'poison disease cold heat drown exhaust concentrat alcohol drunk venom endure gas'),
  save(3, 'Their mind is attacked with logic or illusion', 'psychic mindblast maze'),
  save(4, 'Their willpower is tested', 'charm fear frighten scare hypnot domina command sleep possess madness resist'),
  save(5, 'Their very self is being displaced', 'banish banished soul polymorph'),

  skill('Athletics', 0, 'Climb, jump, swim, grapple', 'climb jump swim grapple wrestle leap shove tackle hold'),
  skill('Acrobatics', 1, 'Balance, tumble, land on their feet', 'balanc tumbl flip roll tightrope ledge escape slip swing land ice'),
  skill('Sleight of Hand', 1, 'Pick a pocket, palm or plant something', 'steal pocket pickpocket palm plant conceal swap trick cheat cards'),
  skill('Stealth', 1, 'Move unseen or unheard', 'sneak hide hiding stealth quiet silent unseen shadow tail follow creep ambush past'),
  skill('Arcana', 3, 'Know about magic, spells, planes', 'magic spell rune arcane wizard enchant ritual planes portal magical scroll'),
  skill('History', 3, 'Recall past events, people, kingdoms', 'history recall legend war kingdom remember ancient noble heraldry lore'),
  skill('Investigation', 3, 'Search for clues and reason it out', 'search clue investigat deduc examin desk room secret door trap mechanism book figure'),
  skill('Nature', 3, 'Know plants, animals, terrain, weather', 'plant animal nature weather herb mushroom terrain beast identify'),
  skill('Religion', 3, 'Know gods, rites, undead, cults', 'god religion holy temple cult undead prayer rite symbol demon devil'),
  skill('Animal Handling', 4, 'Calm, control or read an animal', 'horse animal calm ride dog wolf mount tame beast'),
  skill('Insight', 4, 'Tell if someone is lying or uneasy', 'lying lie truth insight trust motive intention sincere read honest bluffing'),
  skill('Medicine', 4, 'Stabilise the dying, diagnose an illness', 'heal stabilise stabilize wound medicine diagnose illness dying sick bandage corpse'),
  skill('Perception', 4, 'Spot, hear or smell something', 'notic spot hear listen look see smell perception watch lookout ambush'),
  skill('Survival', 4, 'Track, forage, navigate the wild', 'track forag hunt navigat camp wilderness survive lost footprints trail food'),
  skill('Deception', 5, 'Lie convincingly or mislead', 'lie lying bluff deceiv disguis mislead pretend fake con trick impersonate'),
  skill('Intimidation', 5, 'Threaten or frighten someone', 'threaten intimidat scare interrogate menace bully frighten'),
  skill('Performance', 5, 'Entertain an audience', 'sing danc perform play music story act entertain song crowd'),
  skill('Persuasion', 5, 'Win someone over in good faith', 'persuad convinc negotiat haggl bargain charm ask diplomacy flirt price request plead'),

  check(0, 'Raw force: break, lift, bend', 'break door lift bend bars force smash kick pull heavy chain'),
  check(1, 'Fine control with no skill that fits. Lockpicking adds thieves’ tools', 'lock lockpick unlock tie knot disarm tools initiative'),
  check(2, 'Sheer stamina: hold breath, march all night', 'breath march stamina awake drinking contest'),
  check(3, 'Puzzles, codes, memory', 'puzzle riddle code cipher decode memory estimate calculate forge'),
  check(4, 'A gut feeling no skill covers', 'gut feeling sense instinct'),
  check(5, 'First impressions, finding the right person', 'impression rumour rumor gossip contact crowd find'),
]

/** The wording shown to the players. */
export function rollTitle(r: RollOption): string {
  if (r.kind === 'save') return `Make a ${ABILITIES[r.ability]} saving throw`
  const article = /^[AEIOU]/.test(r.name) ? 'an' : 'a'
  return r.kind === 'ability' ? `Make ${article} ${r.name}` : `Make ${article} ${r.name} check`
}

/** Best-matching rolls for a plain description such as "sneak past the guard". */
export function suggestRolls(text: string): RollOption[] {
  const words = text.toLowerCase().match(/[a-z]{3,}/g) ?? []
  const match = (word: string, stem: string) =>
    word === stem || (stem.length >= 4 && word.startsWith(stem))
  return ROLLS.map((r) => {
    const stems = `${r.words} ${r.name.toLowerCase()}`.split(' ').filter((s) => s !== 'check')
    return { r, score: words.filter((w) => stems.some((s) => match(w, s))).length }
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.r)
}

export const DIFFICULTIES = [
  { dc: 5, label: 'Very easy' },
  { dc: 10, label: 'Easy' },
  { dc: 15, label: 'Medium' },
  { dc: 20, label: 'Hard' },
  { dc: 25, label: 'Very hard' },
]
