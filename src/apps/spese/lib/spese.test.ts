import { describe, expect, it } from 'vitest'
import { chf, parseCents } from './money'
import { parseDate, shiftMonth } from './dates'
import { parseXml } from './xml'
import { applyMapping, detectDelimiter, guessMapping, parseCamt, parseCsv } from './importers'
import { categorize, mergeImport, ruleWord } from './categorize'
import { summarizeMonth, txCsv, yearRows } from './summary'
import type { Tx } from '../types'

describe('spese: amounts and dates', () => {
  it('reads Swiss amounts', () => {
    expect(parseCents("1'234.50")).toBe(123450)
    expect(parseCents('1 234,50')).toBe(123450)
    expect(parseCents('1.234,50')).toBe(123450)
    expect(parseCents('1,234.50')).toBe(123450)
    expect(parseCents('-12.00')).toBe(-1200)
    expect(parseCents('12.00-')).toBe(-1200)
    expect(parseCents('−7,5')).toBe(-750)
    expect(parseCents('CHF 40')).toBe(4000)
    expect(parseCents('abc')).toBeNull()
    expect(parseCents('')).toBeNull()
    expect(parseCents('1.2.3,4.5')).toBeNull()
  })
  it('formats CHF', () => {
    expect(chf(123450)).toBe('1’234.50')
    expect(chf(-5)).toBe('−0.05')
    expect(chf(0)).toBe('0.00')
  })
  it('reads bank dates', () => {
    expect(parseDate('31.12.2026')).toBe('2026-12-31')
    expect(parseDate('1.2.26')).toBe('2026-02-01')
    expect(parseDate('2026-12-31T00:00:00')).toBe('2026-12-31')
    expect(parseDate('31/12/2026 10:15')).toBe('2026-12-31')
    expect(parseDate('31.02.2026')).toBeNull()
    expect(parseDate('Saldo')).toBeNull()
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
  })
})

describe('spese: XML', () => {
  it('parses elements, attributes, entities and CDATA, dropping prefixes', () => {
    const d = parseXml('<?xml version="1.0"?><!-- x --><a:Doc xmlns:a="u"><a:B c="1 &amp; 2">x &lt; y<![CDATA[<z>]]></a:B><E/></a:Doc>')
    const doc = d.children[0]!
    expect(doc.name).toBe('Doc')
    expect(doc.children[0]).toMatchObject({ name: 'B', attrs: { c: '1 & 2' }, text: 'x < y<z>' })
    expect(doc.children[1]!.name).toBe('E')
  })
  it('refuses DOCTYPE and broken files', () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY e "boom">]><x>&e;</x>')).toThrow()
    expect(() => parseXml('<a><b></a>')).toThrow()
    expect(() => parseXml('<a>')).toThrow()
  })
})

const CAMT = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.04">
 <BkToCstmrStmt><GrpHdr><MsgId>1</MsgId></GrpHdr>
  <Stmt><Id>S1</Id>
   <Ntry><Amt Ccy="CHF">87.35</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-03</Dt></BookgDt>
    <NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Migros Lugano</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Acquisto carta</Ustrd></RmtInf></TxDtls></NtryDtls>
    <AddtlNtryInf>Pagamento con carta</AddtlNtryInf></Ntry>
   <Ntry><Amt Ccy="CHF">5200.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><DtTm>2026-11-25T08:00:00</DtTm></BookgDt>
    <NtryDtls><TxDtls><RltdPties><Dbtr><Pty><Nm>Datore Esempio SA</Nm></Pty></Dbtr></RltdPties><RmtInf><Ustrd>Stipendio novembre</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
   <Ntry><Amt Ccy="EUR">10.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-04</Dt></BookgDt></Ntry>
   <Ntry><Amt Ccy="CHF">10.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>PDNG</Sts><BookgDt><Dt>2026-11-05</Dt></BookgDt></Ntry>
  </Stmt>
 </BkToCstmrStmt>
</Document>`

describe('spese: camt.053', () => {
  it('reads booked CHF entries with sign, date and text', () => {
    const r = parseCamt(CAMT)
    expect(r.skipped).toBe(2)
    expect(r.entries).toEqual([
      { date: '2026-11-03', cents: -8735, text: 'Migros Lugano · Acquisto carta · Pagamento con carta' },
      { date: '2026-11-25', cents: 520000, text: 'Datore Esempio SA · Stipendio novembre' },
    ])
  })
  it('rejects files that are not statements', () => {
    expect(() => parseCamt('<html><body/></html>')).toThrow('bad-file')
    expect(() => parseCamt('not xml <')).toThrow('bad-file')
  })
})

describe('spese: CSV', () => {
  it('finds the header below account details (PostFinance style)', () => {
    const text = [
      'Data dal:;01.11.2026',
      'Conto:;CH00 0000 0000 0000 0000 0',
      '',
      'Data;Testo di avviso;Accredito in CHF;Addebito in CHF;Valuta;Saldo in CHF',
      '03.11.2026;"Acquisto COOP-1234 Bellinzona";;-45.20;03.11.2026;1000.00',
      '25.11.2026;"Stipendio; novembre";5200.00;;25.11.2026;6154.80',
      'Totale;;;;;',
    ].join('\r\n')
    const d = detectDelimiter(text)
    expect(d).toBe(';')
    const rows = parseCsv(text, d)
    const m = guessMapping(rows)!
    expect(m).toMatchObject({ header: 2, date: 0, text: 1, amount: -1, credit: 2, debit: 3 })
    const r = applyMapping(rows, m)
    expect(r.entries).toEqual([
      { date: '2026-11-03', cents: -4520, text: 'Acquisto COOP-1234 Bellinzona' },
      { date: '2026-11-25', cents: 520000, text: 'Stipendio; novembre' },
    ])
    expect(r.skipped).toBe(1)
  })
  it('reads a single signed amount column', () => {
    const rows = parseCsv('Booked At,Text,Credit/Debit Amount\n2026-11-02,"Swisscom ""Mobile""",-59.00\n', ',')
    const m = guessMapping(rows)!
    expect(m.amount).toBe(2)
    expect(applyMapping(rows, m).entries[0]).toEqual({ date: '2026-11-02', cents: -5900, text: 'Swisscom "Mobile"' })
  })
  it('gives up when there is no date column', () => {
    expect(guessMapping(parseCsv('a;b\n1;2', ';'))).toBeNull()
  })
})

const tx = (over: Partial<Tx>): Tx => ({ id: Math.random().toString(36), date: '2026-11-10', cents: -1000, text: '', category: 'altro', note: '', hash: '', ...over })

describe('spese: categories and import', () => {
  it('uses rules first, then built-in hints', () => {
    expect(categorize('Migros Lugano', -1000, [])).toBe('spesa')
    expect(categorize('SBB CFF FFS Billett', -1000, [])).toBe('trasporti')
    expect(categorize('Helsana Versicherungen AG', -40000, [])).toBe('salute')
    expect(categorize('Stipendio novembre', 520000, [])).toBe('stipendio')
    expect(categorize('Rimborso', 2000, [])).toBe('entrate')
    expect(categorize('Bancomat', -2000, [])).toBe('altro')
    expect(categorize('Migros Lugano', -1000, [{ id: 'r', match: 'migros lugano', category: 'svago' }])).toBe('svago')
  })
  it('suggests a rule from the counterparty', () => {
    expect(ruleWord('Migros Lugano 1234 · Acquisto carta')).toBe('Migros Lugano')
  })
  it('skips lines already imported but keeps real repeats', () => {
    const entries = [
      { date: '2026-11-03', cents: -450, text: 'Caffè Bar' },
      { date: '2026-11-03', cents: -450, text: 'Caffè Bar' },
    ]
    let n = 0
    const id = () => `id${n++}`
    const first = mergeImport([], entries, [], id)
    expect(first.added).toHaveLength(2)
    const again = mergeImport(first.added, [...entries, { date: '2026-11-04', cents: -100, text: 'x' }], [], id)
    expect(again).toMatchObject({ duplicates: 2 })
    expect(again.added).toHaveLength(1)
  })
})

describe('spese: summaries', () => {
  it('totals a month with budgets, refunds and savings', () => {
    const txs = [
      tx({ cents: 520000, category: 'stipendio' }),
      tx({ cents: -165000, category: 'casa' }),
      tx({ cents: -30000, category: 'spesa' }),
      tx({ cents: 5000, category: 'spesa' }), // refund
      tx({ cents: -50000, category: 'risparmio' }),
      tx({ date: '2026-12-01', cents: -99900, category: 'acquisti' }),
    ]
    const s = summarizeMonth(txs, '2026-11', { spesa: 20000, trasporti: 10000 })
    expect(s).toMatchObject({ income: 520000, expenses: 190000, saved: 50000, left: 280000 })
    expect(s.byCategory.map((c) => [c.category, c.spent, c.budget])).toEqual([
      ['casa', 165000, null],
      ['spesa', 25000, 20000],
      ['trasporti', 0, 10000],
    ])
    expect(yearRows(txs, '2026')[11]).toMatchObject({ ym: '2026-12', expenses: 99900, left: -99900 })
  })
  it('exports CSV safe for spreadsheets', () => {
    const csv = txCsv([tx({ text: '=HYPERLINK("x")', cents: -1234 })], { date: 'D', text: 'T', amount: 'A', category: 'C', note: 'N' }, (c) => c)
    expect(csv).toContain(`2026-11-10;"'=HYPERLINK(""x"")";-12.34;altro;`)
  })
})

describe('categorize with accented words', () => {
  it('matches words that start or end with an accented letter', () => {
    expect(categorize('ÖKK Kranken- und Unfallversicherungen', -30000, [])).toBe('salute')
    expect(categorize('Fattura elettricità novembre', -9000, [])).toBe('casa')
    expect(categorize('École de musique', -12000, [])).toBe('bambini')
    expect(categorize('Virement épargne', -50000, [])).toBe('risparmio')
  })
  it('still needs whole words', () => {
    expect(categorize('Sparkasse Zürich', -1000, [])).not.toBe('spesa')
    expect(categorize('Barbara Muster', -1000, [])).toBe('altro')
  })
})
