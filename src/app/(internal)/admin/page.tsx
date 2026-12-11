import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createCustomer, inviteStaff, syncZohoNow } from '@/app/_actions/admin'
import { DataGrid } from '@/components/data-grid'
import { ActionButton, ActionForm } from '@/components/forms'
import { AccountOwnerSelect, AutomationToggle, ConsultantScopeToggle, RoleSelect } from '@/components/admin-controls'
import { Avatar, btn, Card, Chip, PageHeader } from '@/components/ui'
import { avatarUrl } from '@/lib/avatar'
import { env } from '@/lib/env'
import { label, relativeTime } from '@/lib/format'
import { isMethod, METHOD_LABEL, type SignInMethod } from '@/lib/last-sign-in'
import { requireStaff } from '@/lib/session'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import type { CustomerInternalRow, DirectoryRow } from '@/lib/views'
import { NativeSelect } from '@/components/ui/native-select'
import { Input } from '@/components/ui/input'

export const metadata: Metadata = { title: 'Admin' }
// A release query gives connector clients a fresh cache key when Helm's tool catalogue changes.
const MCP_URL = `${process.env.NEXT_PUBLIC_SITE_URL ?? 'https://helm.sevenbillion.co'}/api/mcp?release=2026-12`

const RULES = [
  { key: 'kickoff_data_access', when: 'Kickoff form submitted', then: 'Send the customer the data access form' },
  { key: 'uat_start_action', when: 'First task in a UAT phase starts', then: 'Ask the customer lead for UAT feedback' },
  { key: 'uat_done_approval', when: 'UAT tasks complete, or customer accepts UAT', then: 'Request UAT sign-off from the customer lead' },
  { key: 'at_risk_alert', when: 'Project health turns At Risk', then: 'Notify the PM and the CEO' },
  { key: 'critical_request_alert', when: 'A request is raised as critical', then: 'Notify the PM and the account owner' },
  { key: 'closure_form', when: 'Project is marked Completed', then: 'Send the customer the closure form' },
  { key: 'csat_request', when: 'A request is delivered', then: 'Ask the requester for a CSAT rating' },
  { key: 'csat_pulse', when: 'Once a month (daily job)', then: 'Ask each customer user for a CSAT check-in' },
  { key: 'csat_low_followup', when: 'A CSAT score of 1 or 2', then: 'Open a follow-up for the account owner and PM' },
] as const

/** Organisation settings: who has access, customers, playbook automations and integrations. Admin and CEO only. */
export default async function Admin() {
  const me = await requireStaff()
  if (!['admin', 'ceo'].includes(me.internal_role ?? '')) notFound()
  const supabase = await createClient()
  const [{ data: staff }, { data: customers }, { data: rules }, { data: lastInvoice }, { data: setups }, { data: org }] = await Promise.all([
    supabase.from('directory').select('id, full_name, email, internal_role, access_revoked_at, avatar_path, avatar_color, job_title').eq('kind', 'internal').eq('org_id', me.org_id!).order('full_name')
      .overrideTypes<Pick<DirectoryRow, 'id' | 'full_name' | 'email' | 'internal_role' | 'access_revoked_at' | 'avatar_path' | 'avatar_color' | 'job_title'>[], { merge: false }>(),
    supabase.from('customers_internal').select('id, name, hubspot_company_id, zoho_customer_id, account_owner_id').order('name')
      .overrideTypes<Pick<CustomerInternalRow, 'id' | 'name' | 'hubspot_company_id' | 'zoho_customer_id' | 'account_owner_id'>[], { merge: false }>(),
    supabase.from('automation_rules').select('key, enabled'),
    supabase.from('invoices').select('synced_at').order('synced_at', { ascending: false }).limit(1),
    supabase.from('engagement_setups').select('id').eq('status', 'pending'),
    supabase.from('orgs').select('consultants_see_own_customers').eq('id', me.org_id!).maybeSingle(),
  ])
  const { data: activeProjects } = await supabase.from('projects').select('customer_id').eq('status', 'active')
  // last sign-in comes from Auth; this page is admin-only and server-rendered
  const { data: auth } = await createAdminClient().auth.admin.listUsers({ perPage: 1000 })
  const removed = new Set((staff ?? []).filter((p) => p.access_revoked_at).map((p) => p.id))
  const lastSeen = new Map((auth?.users ?? []).map((u) => [u.id, u.last_sign_in_at]))
  // how each person last signed in: not readable by other users, so through the admin client here too
  const { data: vias } = await createAdminClient().from('profiles').select('id, last_sign_in_via').in('id', (staff ?? []).map((p) => p.id))
  const lastVia = new Map((vias ?? []).filter((v) => isMethod(v.last_sign_in_via)).map((v) => [v.id, METHOD_LABEL[v.last_sign_in_via as SignInMethod]]))
  const { count: blocked } = await supabase.from('documents').select('id', { count: 'exact', head: true }).in('scan_status', ['infected', 'rejected'])
  const { count: unscanned } = await supabase.from('documents').select('id', { count: 'exact', head: true }).in('scan_status', ['pending', 'not_scanned'])
  const enabled = new Map((rules ?? []).map((r) => [r.key, r.enabled]))
  const e = env()
  const zoho = !!(e.ZOHO_CLIENT_ID && e.ZOHO_REFRESH_TOKEN && e.ZOHO_ORGANIZATION_ID)
  const integrations = [
    { name: 'Resend (email)', ok: !!e.RESEND_API_KEY, note: e.RESEND_API_KEY ? `Sending as ${e.EMAIL_FROM}` : 'No key: emails are logged, not sent' },
    { name: 'HubSpot', ok: !!(e.HUBSPOT_ACCESS_TOKEN && e.HUBSPOT_WEBHOOK_SECRET), note: setups?.length ? `${setups.length} Closed Won deals waiting to be set up` : 'Closed Won deals become engagements' },
    { name: 'Zoho Books', ok: zoho, note: !zoho ? 'Add the ZOHO_* settings to sync invoices' : lastInvoice?.[0] ? `Last sync ${relativeTime(lastInvoice[0].synced_at)}` : 'Not synced yet' },
  ]

  return (
    <>
      <PageHeader title="Admin" meta={<span className="text-xs text-muted-foreground">Seven Billion organisation settings</span>}
        actions={<Link href="/admin/health" className={btn('outline')}>System health</Link>} />
      <div className="flex flex-wrap items-start gap-3 p-4">
        <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-3">
          <Card flush title="Team" extra={`${staff?.length ?? 0} people`}>
            <DataGrid label="Team" search searchLabel="Search people"
              columns={[
                { key: 'name', label: 'Name', sortable: true },
                { key: 'email', label: 'Email', sortable: true },
                { key: 'seen', label: 'Last sign-in', sortable: true, className: 'w-[120px]' },
                { key: 'role', label: 'Role', sortable: true, className: 'w-[170px]' },
              ]}
              rows={(staff ?? []).map((p) => ({
                id: p.id,
                values: { name: p.full_name, email: p.email, seen: lastSeen.get(p.id) ? -Date.parse(lastSeen.get(p.id)!) : null, role: removed.has(p.id) ? 'zz' : p.internal_role },
                cells: {
                  name: <span className="flex min-w-0 items-center gap-2"><Avatar name={p.full_name} src={avatarUrl(p.avatar_path)} color={p.avatar_color} size={24} /><span className="flex min-w-0 flex-col leading-tight"><span className="truncate font-medium">{p.full_name}</span>{p.job_title ? <span className="truncate text-[11px] text-muted-foreground">{p.job_title}</span> : null}</span>{p.id === me.id ? <Chip>You</Chip> : null}</span>,
                  email: <span className="block truncate text-xs text-muted-foreground">{p.email}</span>,
                  seen: <span className="flex flex-col text-xs leading-tight text-muted-foreground">{lastSeen.get(p.id) ? relativeTime(lastSeen.get(p.id)!) : 'Never'}{lastSeen.get(p.id) && lastVia.get(p.id) ? <span className="text-[11px]">with {lastVia.get(p.id)}</span> : null}</span>,
                  role: p.id === me.id ? <span className="text-xs">{label(p.internal_role ?? '')}</span> : <RoleSelect userId={p.id} role={removed.has(p.id) ? 'remove' : p.internal_role!} />,
                },
              }))} />
          </Card>

          <Card flush title="Customers" extra={`${customers?.length ?? 0} customers`}>
            <DataGrid label="Customers" search searchLabel="Search customers"
              columns={[
                { key: 'name', label: 'Customer', sortable: true },
                { key: 'active', label: 'Active', sortable: true, align: 'right', className: 'w-[80px]' },
                { key: 'hubspot', label: 'HubSpot', sortable: true, className: 'w-[130px]' },
                { key: 'zoho', label: 'Zoho', sortable: true, className: 'w-[170px]' },
                { key: 'owner', label: 'Account owner', className: 'w-[180px]' },
              ]}
              rows={(customers ?? []).map((c) => {
                const active = (activeProjects ?? []).filter((p) => p.customer_id === c.id).length
                return {
                  id: c.id,
                  values: { name: c.name, active, hubspot: c.hubspot_company_id, zoho: c.zoho_customer_id },
                  cells: {
                    name: <Link href={`/customers/${c.id}`} className="block truncate font-medium">{c.name}</Link>,
                    active: <span className="tabular font-mono text-xs">{active}</span>,
                    hubspot: <span className="block truncate font-mono text-xs text-muted-foreground">{c.hubspot_company_id ?? '–'}</span>,
                    zoho: <span className="block truncate font-mono text-xs text-muted-foreground">{c.zoho_customer_id ?? '–'}</span>,
                    owner: <AccountOwnerSelect customerId={c.id} value={c.account_owner_id ?? ''} people={(staff ?? []).map((s) => ({ id: s.id, name: s.full_name }))} />,
                  },
                }
              })} />
          </Card>

          <Card flush title="Playbook automations" extra="Run in the database, so they never miss an event">
            <DataGrid label="Playbook automations"
              columns={[{ key: 'when', label: 'When' }, { key: 'then', label: 'Then' }, { key: 'on', label: 'On', align: 'right', className: 'w-[90px]' }]}
              rows={RULES.map((r) => ({
                id: r.key,
                cells: {
                  when: <span className="whitespace-normal">{r.when}</span>,
                  then: <span className="whitespace-normal text-muted-foreground">{r.then}</span>,
                  on: <span className="flex justify-end"><AutomationToggle ruleKey={r.key} enabled={enabled.get(r.key) ?? true} /></span>,
                },
              }))} />
          </Card>
        </div>

        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-3">
          <Card title="Invite a team member">
            <ActionForm action={inviteStaff} submit="Send invitation">
              <Input name="full_name" required aria-label="Full name" placeholder="Full name" className="w-auto" />
              <Input name="email" type="email" required aria-label="Work email" placeholder="name@sevenbillion.co" className="w-auto" />
              <NativeSelect size="sm" name="internal_role" aria-label="Role" defaultValue="consultant">
                <option value="pm">PM / Account manager</option><option value="consultant">Developer / Consultant</option>
                <option value="finance">Finance</option><option value="ceo">CEO</option><option value="admin">Admin</option>
              </NativeSelect>
              <p className="m-0 text-xs text-muted-foreground">They get an email link. Sign-in is by email link or Google, never by password.</p>
            </ActionForm>
          </Card>
          <Card title="Add a customer">
            <ActionForm action={createCustomer} submit="Add customer">
              <Input name="name" required aria-label="Customer name" placeholder="Company name" className="w-auto" />
              <NativeSelect size="sm" name="account_owner_id" aria-label="Account owner" defaultValue="">
                <option value="">Account owner…</option>{(staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
              </NativeSelect>
              <Input name="hubspot_company_id" aria-label="HubSpot company id" placeholder="HubSpot company id (optional)" className="w-auto" />
              <Input name="zoho_customer_id" aria-label="Zoho customer id" placeholder="Zoho customer id (optional)" className="w-auto" />
            </ActionForm>
          </Card>
          <Card flush title="Security">
            <div className="row grid-cols-[minmax(0,1fr)_96px] py-1.5">
              <span className="flex min-w-0 flex-col"><span className="font-medium">Sign-in</span>
                <span className="text-xs text-muted-foreground">Email link or code{process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === 'true' ? ', Google' : ''}{process.env.NEXT_PUBLIC_MICROSOFT_SIGNIN === 'true' ? ', Microsoft' : ''}. Invite-only: only people invited here can sign in, whichever way they choose.</span></span>
              <span className="text-right"><Chip tone="good">Invite-only</Chip></span>
            </div>
            <div className="row grid-cols-[minmax(0,1fr)_96px] py-1.5">
              <span className="flex min-w-0 flex-col"><span className="font-medium">Virus scanning</span>
                <span className="text-xs text-muted-foreground">{e.CLAMAV_HOST ? `ClamAV at ${e.CLAMAV_HOST}` : 'No scanner set: files get a type check only (set CLAMAV_HOST)'}{blocked ? ` · ${blocked} blocked` : ''}{unscanned ? ` · ${unscanned} not scanned` : ''}</span></span>
              <span className="text-right">{e.CLAMAV_HOST ? <Chip tone="good">On</Chip> : <Chip tone="warn">Not set up</Chip>}</span>
            </div>
            <div className="row grid-cols-[minmax(0,1fr)_96px] py-1.5">
              <span className="flex min-w-0 flex-col"><span className="font-medium">Removing access</span>
                <span className="text-xs text-muted-foreground">Takes effect on the next click; all sessions end.</span></span>
              <span className="text-right"><Chip tone="good">Instant</Chip></span>
            </div>
            <div className="row grid-cols-[minmax(0,1fr)_96px] py-1.5">
              <span className="flex min-w-0 flex-col"><span className="font-medium">Consultants see only their customers</span>
                <span className="text-xs text-muted-foreground">When on, a consultant sees a customer only if they are on its account team, run one of its projects or own one of its tasks. Admins, the CEO, PMs and finance see every customer.</span></span>
              <span className="flex justify-end"><ConsultantScopeToggle enabled={!!org?.consultants_see_own_customers} /></span>
            </div>
          </Card>
          <Card title="AI assistants (MCP)" extra={<Chip tone="good">Ready</Chip>}>
            <p className="mt-0 text-xs text-muted-foreground">Connect an assistant as yourself. Helm uses OAuth and its normal role permissions on every tool call.</p>
            <dl className="m-0 grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
              <dt className="text-muted-foreground">Transport</dt><dd className="m-0">Streamable HTTP</dd>
              <dt className="text-muted-foreground">Server URL</dt><dd className="m-0 break-all font-mono select-all">{MCP_URL}</dd>
              <dt className="text-muted-foreground">Auth</dt><dd className="m-0">OAuth 2.1 (sign in to Helm when prompted)</dd>
              <dt className="text-muted-foreground">Claude</dt><dd className="m-0">Settings → Connectors → Add custom connector</dd>
              <dt className="text-muted-foreground">ChatGPT</dt><dd className="m-0">Settings → Connectors → Add custom connector</dd>
              <dt className="text-muted-foreground">Grok</dt><dd className="m-0">Settings → Connected apps / Tools → Custom MCP</dd>
            </dl>
            <div className="mt-3 rounded-md border border-line-soft bg-head p-2 font-mono text-[11px] leading-5 select-all">{`{"mcpServers":{"helm":{"url":"${MCP_URL}"}}}`}</div>
            <div className="mt-3 flex flex-wrap gap-2"><Link href="/connect" className={btn('outline')}>Full setup and tool list</Link></div>
          </Card>
          <Card flush title="Integrations">
            {integrations.map((i) => (
              <div key={i.name} className="row grid-cols-[minmax(0,1fr)_96px] py-1.5">
                <span className="flex min-w-0 flex-col"><span className="font-medium">{i.name}</span><span className="truncate text-xs text-muted-foreground">{i.note}</span></span>
                <span className="text-right">{i.ok ? <Chip tone="good">Connected</Chip> : <Chip tone="warn">Not set up</Chip>}</span>
              </div>
            ))}
            <div className="flex flex-wrap gap-2 border-t border-line-soft p-3">
              {zoho ? <ActionButton run={syncZohoNow}>Sync Zoho now</ActionButton> : null}
              <Link href="/admin/import" className={btn('outline')}>Import from HubSpot &amp; Zoho</Link>
            </div>
          </Card>
        </div>
      </div>
    </>
  )
}
