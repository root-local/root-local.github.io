import type { Category, Rule, Tx } from '../types'
import type { RawEntry } from './importers'

/**
 * Built-in hints for Swiss shops, transport, insurers and telecoms. Rules the person
 * makes ("always put X in Y") come first. Matching is on whole words (accented letters included), case-insensitive.
 */
const HINTS: [Category, RegExp][] = [
  ['salute', /(?<![\p{L}\p{N}])(css|helsana|swica|sanitas|visana|assura|groupe mutuel|concordia|kpt|atupri|ökk|oekk|sympany|egk|agrisano|cassa malati|krankenkasse|caisse[- ]maladie|farmacia|apotheke|pharmacie|amavita|sun ?store|coop vitality|dr\.? med)(?![\p{L}\p{N}])/iu],
  ['assicurazioni', /(?<![\p{L}\p{N}])(axa|mobiliar|mobiliare|zurich versicherung|zurich assicurazioni|generali|allianz|baloise|helvetia|vaudoise|smile\.direct|tcs)(?![\p{L}\p{N}])/iu],
  ['spesa', /(?<![\p{L}\p{N}])(migros|coop|denner|lidl|aldi|volg|spar|manor food|aligro|globus delicatessa|otto'?s|landi)(?![\p{L}\p{N}])/iu],
  ['trasporti', /(?<![\p{L}\p{N}])(sbb|cff|ffs|tpl|fart|autopostale|postauto|arcobaleno|ztv|zvv|tpg|bls|shell|avia|bp|eni|agrola|tamoil|socar|migrol|parking|parcheggio|parkhaus|mobility|uber)(?![\p{L}\p{N}])/iu],
  ['comunicazioni', /(?<![\p{L}\p{N}])(swisscom|sunrise|salt|wingo|yallo|quickline|upc|serafe|m-budget mobile|coop mobile|init7)(?![\p{L}\p{N}])/iu],
  ['casa', /(?<![\p{L}\p{N}])(affitto|miete|loyer|pigione|ses|aet|aim|ewz|ckw|bkw|romande energie|elettricità|strom|energie|nebenkosten|spese accessorie|charges)(?![\p{L}\p{N}])/iu],
  ['tasse', /(?<![\p{L}\p{N}])(imposte|steuern|steueramt|impôts|ufficio circondariale di tassazione|amministrazione federale delle contribuzioni|estv|tassa|gebühr)(?![\p{L}\p{N}])/iu],
  ['svago', /(?<![\p{L}\p{N}])(netflix|spotify|disney|cinema|kino|ristorante|restaurant|pizzeria|bar|starbucks|mcdonald|burger king|ticketcorner|steam|playstation)(?![\p{L}\p{N}])/iu],
  ['acquisti', /(?<![\p{L}\p{N}])(zalando|galaxus|digitec|ikea|interdiscount|media ?markt|fust|h&m|zara|manor|decathlon|ochsner|amazon|aliexpress|brack)(?![\p{L}\p{N}])/iu],
  ['bambini', /(?<![\p{L}\p{N}])(asilo|nido|kita|scuola|schule|école|doposcuola|smallable|babywalz|kinderzimmer)(?![\p{L}\p{N}])/iu],
  ['risparmio', /(?<![\p{L}\p{N}])(3a|pilastro 3a|säule 3a|pilier 3a|viac|frankly|finpension|risparmio|sparkonto|épargne)(?![\p{L}\p{N}])/iu],
  ['stipendio', /(?<![\p{L}\p{N}])(stipendio|salario|lohn|gehalt|salaire|paga)(?![\p{L}\p{N}])/iu],
]

export function categorize(text: string, cents: number, rules: Rule[]): Category {
  const low = text.toLowerCase()
  for (const r of rules) if (r.match && low.includes(r.match.toLowerCase())) return r.category
  for (const [cat, re] of HINTS) {
    if (!re.test(text)) continue
    // A salary is money in; refunds from an insurer are still "salute".
    if (cat === 'stipendio' && cents < 0) continue
    return cat
  }
  return cents > 0 ? 'entrate' : 'altro'
}

/** The words that best describe who was paid: used to suggest a rule. */
export function ruleWord(text: string): string {
  const first = text.split(' · ')[0] ?? text
  return first
    .replace(/\b\d[\d.,:/'-]*\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 3)
    .join(' ')
    .slice(0, 40)
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)

/**
 * Turns statement lines into transactions, skipping those already imported.
 * Two identical lines on the same day (two coffees) are both kept: the n-th
 * occurrence of a line gets its own fingerprint.
 */
export function mergeImport(existing: Tx[], entries: RawEntry[], rules: Rule[], newId: () => string): { added: Tx[]; duplicates: number } {
  const known = new Set(existing.map((t) => t.hash).filter(Boolean))
  const seen = new Map<string, number>()
  const added: Tx[] = []
  let duplicates = 0
  for (const e of entries) {
    const base = `${e.date}|${e.cents}|${norm(e.text)}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const hash = `${base}#${n}`
    if (known.has(hash)) {
      duplicates++
      continue
    }
    added.push({ id: newId(), date: e.date, cents: e.cents, text: e.text, category: categorize(e.text, e.cents, rules), note: '', hash })
  }
  return { added, duplicates }
}
