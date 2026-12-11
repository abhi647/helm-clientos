import { describe, expect, it } from 'vitest'
import { billingTotals, filterBillingLedger, type BillingLedger } from '@/lib/billing-ledger'

const ledger: BillingLedger = {
  statements: [
    { id: 's1', customerId: 'a', customer: 'A', projectId: 'p1', project: 'One', currency: 'INR', periodStart: '2026-01-01', periodEnd: '2026-01-31', status: 'approved', amount: 100 },
    { id: 's2', customerId: 'b', customer: 'B', projectId: 'p2', project: 'Two', currency: 'USD', periodStart: '2026-02-01', periodEnd: '2026-02-28', status: 'draft', amount: 50 },
  ],
  invoices: [{ id: 'i1', customerId: 'a', customer: 'A', projectId: 'p1', project: 'One', currency: 'INR', number: '1', status: 'partially_paid', issuedOn: '2026-02-02', dueOn: null, total: 100, balance: 40 }],
}

describe('billing ledger', () => {
  it('reconciles stages without mixing currencies', () => {
    expect(billingTotals(ledger)).toEqual([
      { currency: 'INR', delivered: 100, approved: 100, invoiced: 100, collected: 60, outstanding: 40 },
      { currency: 'USD', delivered: 50, approved: 0, invoiced: 0, collected: 0, outstanding: 0 },
    ])
  })
  it('filters both sources by customer and their relevant dates', () => {
    expect(filterBillingLedger(ledger, { customerId: 'a', from: '2026-02-01' })).toEqual({ statements: [], invoices: ledger.invoices })
  })
})
