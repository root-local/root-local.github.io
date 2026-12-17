import { describe, expect, it } from 'vitest'
import { addDays, addMonths, daysBetween, isIso, isMonthDay, onYear } from './dates'
import { deadlineFor, nextEnd, sortKey, statusOf, totalYearly } from './deadlines'
import { buildIcs, fold, icsText } from './ics'
import { handoffFor } from './letter'
import { newContract, parseBackup, parseContract } from '../store'
import { BACKUP_FORMAT } from '../store'
import type { Contract } from '../types'

const S = { leadDays: 30, mailDays: 5 }
const c = (over: Partial<Contract>): Contract => ({ ...newContract(), name: 'Test', ...over })

describe('scadenze: dates', () => {
  it('keeps the last day of the month when moving by months', () => {
    expect(addMonths('2026-09-30', -3)).toBe('2026-06-30')
    expect(addMonths('2026-12-31', -1)).toBe('2026-11-30')
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28')
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15')
    expect(addMonths('2026-01-30', 1)).toBe('2026-02-28')
    expect(addMonths('2026-11-30', 1)).toBe('2026-12-31')
  })
  it('adds days and counts them', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
    expect(daysBetween('2026-12-11', '2027-01-01')).toBe(21)
  })
  it('validates dates', () => {
    expect(isIso('2026-02-29')).toBe(false)
    expect(isIso('2028-02-29')).toBe(true)
    expect(isMonthDay('02-29')).toBe(true)
    expect(isMonthDay('13-01')).toBe(false)
    expect(onYear('02-29', 2027)).toBe('2027-02-28')
  })
})

describe('scadenze: next possible end', () => {
  it('LaMal: notice must arrive by 30 November', () => {
    const lamal = c({ category: 'lamal', rule: 'dates', dates: ['12-31'], noticeMonths: 1 })
    expect(nextEnd(lamal, '2026-11-02', 5)).toEqual({ end: '2026-12-31', deadline: '2026-11-30', sendBy: '2026-11-25', daysLeft: 28 })
    // On the deadline day itself it is still possible.
    expect(nextEnd(lamal, '2026-11-30', 5)?.end).toBe('2026-12-31')
    // Too late for this year: next year.
    expect(nextEnd(lamal, '2026-12-11', 5)?.deadline).toBe('2027-11-30')
  })

  it('rent with fixed dates picks the first date still reachable', () => {
    const rent = c({ category: 'rent', rule: 'dates', dates: ['09-30', '03-31', '06-30'], noticeMonths: 3 })
    expect(nextEnd(rent, '2026-12-11', 5)).toMatchObject({ end: '2027-03-31', deadline: '2026-12-31' })
    expect(nextEnd(rent, '2027-01-05', 5)).toMatchObject({ end: '2027-06-30', deadline: '2027-03-31' })
    expect(nextEnd(rent, '2027-10-01', 5)).toMatchObject({ end: '2028-03-31', deadline: '2027-12-31' })
  })

  it('term contracts renew until the deadline is reachable', () => {
    const ins = c({ rule: 'term', termEnd: '2025-12-31', renewMonths: 12, noticeMonths: 3 })
    expect(nextEnd(ins, '2026-09-30', 5)).toMatchObject({ end: '2026-12-31', deadline: '2026-09-30', daysLeft: 0 })
    expect(nextEnd(ins, '2026-10-01', 5)).toMatchObject({ end: '2027-12-31', deadline: '2027-09-30' })
    const gym = c({ rule: 'term', termEnd: '2027-03-14', renewMonths: 12, noticeMonths: 1 })
    expect(nextEnd(gym, '2026-12-11', 5)).toMatchObject({ end: '2027-03-14', deadline: '2027-02-14' })
  })

  it('open-ended contracts end at the end of a month', () => {
    const tel = c({ rule: 'monthly', noticeMonths: 2 })
    expect(nextEnd(tel, '2026-12-11', 5)).toMatchObject({ end: '2027-02-28', deadline: '2026-12-31' })
    expect(nextEnd(c({ rule: 'monthly', noticeMonths: 0 }), '2026-12-11', 5)).toMatchObject({ end: '2026-12-31', deadline: '2026-12-31' })
  })

  it('needs dates or a term end', () => {
    expect(nextEnd(c({ rule: 'term', termEnd: '' }), '2026-12-11', 5)).toBeNull()
    expect(nextEnd(c({ rule: 'dates', dates: [] }), '2026-12-11', 5)).toBeNull()
    expect(statusOf(c({ rule: 'dates', dates: [] }), '2026-12-11', S)).toEqual({ kind: 'unknown' })
  })

  it('deadline is the end minus the notice', () => {
    expect(deadlineFor('2027-06-30', 3)).toBe('2027-03-31')
    expect(deadlineFor('2027-06-15', 0)).toBe('2027-06-15')
  })
})

describe('scadenze: status and order', () => {
  it('flags urgency by days left', () => {
    const lamal = c({ rule: 'dates', dates: ['12-31'], noticeMonths: 1 })
    expect(statusOf(lamal, '2026-11-27', S)).toMatchObject({ kind: 'open', urgency: 'now' })
    expect(statusOf(lamal, '2026-11-10', S)).toMatchObject({ kind: 'open', urgency: 'soon' })
    expect(statusOf(lamal, '2026-09-01', S)).toMatchObject({ kind: 'open', urgency: 'later' })
  })
  it('knows cancelled, ended and expiring contracts', () => {
    expect(statusOf(c({ cancelled: { sent: '2026-11-01', ends: '2026-12-31' } }), '2026-12-11', S)).toEqual({ kind: 'cancelled', ends: '2026-12-31' })
    expect(statusOf(c({ cancelled: { sent: '2026-01-01', ends: '2026-03-31' } }), '2026-12-11', S)).toEqual({ kind: 'ended', ends: '2026-03-31' })
    expect(statusOf(c({ rule: 'term', termEnd: '2027-05-31', renewMonths: 0 }), '2026-12-11', S)).toEqual({ kind: 'expires', end: '2027-05-31' })
  })
  it('sorts open contracts by deadline, cancelled last', () => {
    const keys = [
      sortKey({ kind: 'cancelled', ends: '2027-01-01' }),
      sortKey({ kind: 'open', next: { end: '2027-12-31', deadline: '2027-11-30', sendBy: '', daysLeft: 300 }, urgency: 'later' }),
      sortKey({ kind: 'open', next: { end: '2026-12-31', deadline: '2026-12-31', sendBy: '', daysLeft: 20 }, urgency: 'soon' }),
    ].sort()
    expect(keys[0]).toBe('02026-12-31')
    expect(keys[2]!.startsWith('3')).toBe(true)
  })
  it('sums yearly costs of active contracts', () => {
    const list = [c({ cost: 400, per: 'month' }), c({ cost: 120, per: 'year' }), c({ cost: 50, per: 'month', cancelled: { sent: '2026-01-01', ends: '2026-02-28' } })]
    expect(totalYearly(list, '2026-12-11')).toBe(4920)
  })
})

describe('scadenze: calendar file', () => {
  it('escapes text and folds long lines', () => {
    expect(icsText('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne')
    // A lone carriage return must not start a new property line.
    expect(icsText('a\rDTSTART:1\r\nb')).toBe('a\\nDTSTART:1\\nb')
    const long = 'SUMMARY:' + 'è'.repeat(60)
    const folded = fold(long).split('\r\n')
    expect(folded.length).toBeGreaterThan(1)
    for (const l of folded) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75)
    expect(folded.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(long)
  })
  it('writes all-day events with reminders', () => {
    const ics = buildIcs([{ uid: 'x1', date: '2026-11-30', summary: 'Disdetta: Cassa, LaMal', description: 'Entro il 30.11.2026' }], 'Disdetta', new Date('2026-12-11T10:00:00Z'))
    expect(ics).toContain('DTSTART;VALUE=DATE:20261130\r\n')
    expect(ics).toContain('DTEND;VALUE=DATE:20261201\r\n')
    expect(ics).toContain('SUMMARY:Disdetta: Cassa\\, LaMal\r\n')
    expect(ics).toContain('DTSTAMP:20261211T100000Z')
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(2)
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })
})

describe('scadenze: data in and out', () => {
  it('validates contracts field by field', () => {
    expect(parseContract({ name: '  ' })).toBeNull()
    const p = parseContract({
      id: 'a<b>', name: 'Swisscom', category: 'hack', rule: 'dates', dates: ['12-31', '02-30', 'x', '12-31'], noticeMonths: 99,
      cost: '49.90', per: 'week', termEnd: '2026-02-30', cancelled: { sent: '2026-01-01', ends: 'soon' }, recipient: { country: 'ch<' },
    })!
    expect(p).toMatchObject({ id: 'ab', category: 'other', rule: 'dates', dates: ['12-31'], noticeMonths: 24, cost: 49.9, per: 'year', termEnd: '', cancelled: null })
    expect(p.recipient.country).toBe('CH')
  })
  it('reads only its own backup format', () => {
    expect(parseBackup({ format: 'other', contracts: [] })).toBeNull()
    const b = parseBackup({ format: BACKUP_FORMAT, contracts: [{ name: 'A' }, null, 'x'], settings: { leadDays: 9999, mailDays: -3 } })!
    expect(b.contracts).toHaveLength(1)
    expect(b.settings).toEqual({ leadDays: 365, mailDays: 0 })
  })
  it('prepares the cancellation letter for root / lettere-ch', () => {
    const rent = c({ category: 'rent', number: '7', holder: 'Ana' })
    expect(handoffFor(rent, '2027-03-31', 'es', 1)).toMatchObject({ templateId: 'cancel-rent', lang: 'it', ends: '2027-03-31', number: '7', holder: 'Ana' })
    expect(handoffFor(c({ category: 'telecom' }), '2027-03-31', 'de').templateId).toBe('cancel-contract')
  })
})
