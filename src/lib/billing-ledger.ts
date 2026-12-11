import type { Enums } from '@/lib/database.types'

export type LedgerStatement = {
  id: string; customerId: string; customer: string; projectId: string; project: string; currency: string
  periodStart: string; periodEnd: string; status: Enums<'statement_status'>; amount: number
}
export type LedgerInvoice = {
  id: string; customerId: string; customer: string; projectId: string | null; project: string | null; currency: string
  number: string; status: string; issuedOn: string; dueOn: string | null; total: number; balance: number
}
export type BillingLedger = { statements: LedgerStatement[]; invoices: LedgerInvoice[] }
export type BillingFilters = { customerId?: string; status?: string; from?: string; to?: string }
export type CurrencyTotals = { currency: string; delivered: number; approved: number; invoiced: number; collected: number; outstanding: number }

const inRange = (date: string, filters: BillingFilters) => (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to)

export function filterBillingLedger(ledger: BillingLedger, filters: BillingFilters): BillingLedger {
  return {
    statements: ledger.statements.filter((s) => (!filters.customerId || s.customerId === filters.customerId)
      && (!filters.status || s.status === filters.status) && inRange(s.periodEnd, filters)),
    invoices: ledger.invoices.filter((i) => (!filters.customerId || i.customerId === filters.customerId)
      && (!filters.status || i.status === filters.status) && inRange(i.issuedOn, filters)),
  }
}
/** Currencies stay separate: adding INR, USD and GBP would produce a meaningless total. */
export function billingTotals(ledger: BillingLedger): CurrencyTotals[] {
  const currencies = new Set([...ledger.statements.map((s) => s.currency), ...ledger.invoices.map((i) => i.currency)])
  return [...currencies].sort().map((currency) => {
    const statements = ledger.statements.filter((s) => s.currency === currency)
    const invoices = ledger.invoices.filter((i) => i.currency === currency)
    return {
      currency,
      delivered: statements.reduce((sum, s) => sum + s.amount, 0),
      approved: statements.filter((s) => ['approved', 'invoiced'].includes(s.status)).reduce((sum, s) => sum + s.amount, 0),
      invoiced: invoices.reduce((sum, i) => sum + i.total, 0),
      collected: invoices.reduce((sum, i) => sum + Math.max(0, i.total - i.balance), 0),
      outstanding: invoices.reduce((sum, i) => sum + i.balance, 0),
    }
  })
}
