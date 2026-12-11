import Link from 'next/link'
import { StatementStatus, period } from '@/components/billing'
import { DataGrid } from '@/components/data-grid'
import { Card, Chip, Empty, Stat } from '@/components/ui'
import { billingTotals, type BillingLedger } from '@/lib/billing-ledger'
import { label, money, shortDate } from '@/lib/format'

export function BillingDashboard({ ledger, showCustomer = false, showInvoices = false }: {
  ledger: BillingLedger; showCustomer?: boolean; showInvoices?: boolean
}) {
  const totals = billingTotals(ledger)
  return (
    <div className="flex flex-col gap-3">
      {totals.map((t) => (
        <div key={t.currency} className="grid grid-cols-2 gap-2 xl:grid-cols-5">
          <Stat label="Delivered" value={money(t.delivered, t.currency)} sub="on statements" tone="info" />
          <Stat label="Customer-approved" value={money(t.approved, t.currency)} sub="approved or invoiced" tone="good" />
          <Stat label="Invoiced" value={money(t.invoiced, t.currency)} sub="issued in Zoho" />
          <Stat label="Collected" value={money(t.collected, t.currency)} sub="total less balance" tone="good" />
          <Stat label="Outstanding" value={money(t.outstanding, t.currency)} sub={t.outstanding ? 'still to collect' : 'all clear'} tone={t.outstanding ? 'warn' : 'good'} />
        </div>
      ))}
      {!totals.length ? <Card><Empty title="No billing activity for these filters" /></Card> : null}
      <Card flush title="Delivery to invoice" description="Delivered value by statement, through customer approval and invoicing">
        <DataGrid label="Delivery statements" pageSize={10} initialSort={{ key: 'period', direction: -1 }}
          empty={<Empty title="No delivery statements" />}
          columns={[
            ...(showCustomer ? [{ key: 'customer', label: 'Customer', sortable: true }] : []),
            { key: 'project', label: 'Project', sortable: true },
            { key: 'period', label: 'Delivery period', sortable: true, className: 'w-[190px]' },
            { key: 'status', label: 'Status', sortable: true, className: 'w-[140px]' },
            { key: 'value', label: 'Value', sortable: true, align: 'right' as const, className: 'w-[140px]' },
          ]}
          rows={ledger.statements.map((s) => ({
            id: s.id, href: `/projects/${s.projectId}/billing/${s.id}`,
            values: { customer: s.customer, project: s.project, period: s.periodEnd, status: s.status, value: s.amount },
            cells: {
              ...(showCustomer ? { customer: <span className="block truncate text-muted-foreground">{s.customer}</span> } : {}),
              project: <Link href={`/projects/${s.projectId}/billing/${s.id}`} className="block truncate font-medium text-foreground no-underline hover:underline">{s.project}</Link>,
              period: <span className="tabular text-xs text-muted-foreground">{period(s.periodStart, s.periodEnd)}</span>,
              status: <StatementStatus status={s.status} />,
              value: <span className="tabular text-xs font-medium">{money(s.amount, s.currency)}</span>,
            },
          }))} />
      </Card>
      {showInvoices ? (
        <Card flush title="Invoices and collections" description="Issued invoices and the balance still to collect">
          <DataGrid label="Customer invoices" pageSize={10} initialSort={{ key: 'issued', direction: -1 }}
            empty={<Empty title="No invoices yet" />}
            columns={[
              { key: 'number', label: 'Invoice', sortable: true, className: 'w-[130px]' },
              { key: 'project', label: 'Project', sortable: true },
              { key: 'issued', label: 'Issued', sortable: true, className: 'w-[100px]' },
              { key: 'total', label: 'Total', sortable: true, align: 'right', className: 'w-[130px]' },
              { key: 'balance', label: 'Balance', sortable: true, align: 'right', className: 'w-[150px]' },
            ]}
            rows={ledger.invoices.map((i) => ({ id: i.id,
              values: { number: i.number, project: i.project, issued: i.issuedOn, total: i.total, balance: i.balance },
              cells: {
                number: <span className="font-mono text-xs">{i.number}</span>, project: <span className="block truncate">{i.project ?? '–'}</span>,
                issued: <span className="tabular text-xs text-muted-foreground">{shortDate(i.issuedOn)}</span>,
                total: <span className="tabular text-xs">{money(i.total, i.currency)}</span>,
                balance: <span className="flex items-center justify-end gap-2 tabular text-xs">{money(i.balance, i.currency)} <Chip tone={i.balance ? 'warn' : 'good'}>{label(i.status)}</Chip></span>,
              },
            }))} />
        </Card>
      ) : null}
    </div>
  )
}
