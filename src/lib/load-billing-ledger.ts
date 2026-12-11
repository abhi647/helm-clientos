import 'server-only'
import type { BillingLedger } from '@/lib/billing-ledger'
import { createClient } from '@/lib/supabase/server'

/** Reads the reporting ledger under the signed-in user's RLS permissions. */
export async function loadBillingLedger(customerId?: string): Promise<BillingLedger> {
  const supabase = await createClient()
  let statementsQuery = supabase.from('billing_statements')
    .select('id, customer_id, project_id, period_start, period_end, status, projects(name), customers(name), rate_cards(currency), statement_lines(amount)')
    .order('period_end', { ascending: false })
  let invoicesQuery = supabase.from('invoices')
    .select('id, customer_id, project_id, number, status, issued_on, due_on, total, balance, currency, customers(name), projects(name)')
    .order('issued_on', { ascending: false })
  if (customerId) {
    statementsQuery = statementsQuery.eq('customer_id', customerId)
    invoicesQuery = invoicesQuery.eq('customer_id', customerId)
  }
  const [{ data: statements }, { data: invoices }] = await Promise.all([statementsQuery, invoicesQuery])
  return {
    statements: (statements ?? []).map((s) => ({
      id: s.id, customerId: s.customer_id, customer: s.customers?.name ?? '', projectId: s.project_id,
      project: s.projects?.name ?? '', currency: s.rate_cards?.currency ?? 'INR', periodStart: s.period_start,
      periodEnd: s.period_end, status: s.status, amount: s.statement_lines.reduce((sum, l) => sum + Number(l.amount), 0),
    })),
    invoices: (invoices ?? []).map((i) => ({
      id: i.id, customerId: i.customer_id, customer: i.customers?.name ?? '', projectId: i.project_id,
      project: i.projects?.name ?? null, currency: i.currency, number: i.number, status: i.status,
      issuedOn: i.issued_on, dueOn: i.due_on, total: Number(i.total), balance: Number(i.balance),
    })),
  }
}
