import 'server-only'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Enums } from '@/lib/database.types'
import { HelmError, helm, type Helm } from '@/lib/mcp/context'
import { removeDocumentFiles } from '@/lib/customer-data'

/**
 * The tools an AI gets when someone connects Helm. Reads cover what the person can see in the app; writes are the
 * everyday edits plus explicitly confirmed project, pricing and billing administration.
 * Every call runs as the signed-in person, so the database's Row Level Security still decides what is allowed.
 */

type Args = Record<string, unknown>
type Ctx = { http?: { authInfo?: Parameters<typeof helm>[0] } }
type Tool<A extends Args> = (h: Helm, args: A) => Promise<unknown>

const TASK_STATUS = ['todo', 'in_progress', 'in_review', 'waiting_customer', 'blocked', 'done'] as const
const REQUEST_STATUS = ['submitted', 'under_review', 'clarification', 'estimated', 'approved', 'scheduled', 'in_development', 'uat', 'delivered', 'cancelled'] as const
const REQUEST_TYPES = ['requirement', 'enhancement', 'change_request', 'bug', 'new_report', 'data_request', 'access_request', 'support', 'other'] as const
const PRIORITIES = ['low', 'normal', 'high', 'critical'] as const
const BILLING_MODELS = ['time_materials', 'fixed_price', 'retainer', 'dedicated'] as const
const id = z.string().uuid()
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const today = () => new Date().toISOString().slice(0, 10)
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] })
const problem = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true })
const dbProblem = (error: { message: string } | null) =>
  problem(error?.message?.includes('row-level security') ? 'Helm does not allow this for your account.' : `Helm could not do that: ${error?.message ?? 'unknown error'}`)
const staffOnly = (h: Helm) => { if (!h.staff) throw new HelmError('Only the Seven Billion team can do this. Use add_comment or create_request instead.') }
const managerOnly = (h: Helm) => { if (!h.manager) throw new HelmError('Only a PM, the CEO or an admin can do this.') }
const adminOnly = (h: Helm) => { if (!h.staff || !['admin', 'ceo'].includes(h.me.internal_role ?? '')) throw new HelmError('Only the CEO or an admin can do this.') }
const billingOnly = (h: Helm) => { if (!h.staff || !['admin', 'ceo', 'finance'].includes(h.me.internal_role ?? '')) throw new HelmError('Only finance, the CEO or an admin can do this.') }

/** One Helm tool: what it does, its input, whether it changes data, and the code that runs as the signed-in person. */
export type HelmTool = { name: string; title: string; description: string; input: z.ZodObject; write: boolean; destructive: boolean; run: Tool<Args> }
const DEFS: HelmTool[] = []

function tool<S extends z.ZodObject>(name: string, config: { title: string; description: string; input: S; write?: boolean; destructive?: boolean }, run: Tool<z.infer<S>>) {
  DEFS.push({ name, title: config.title, description: config.description, input: config.input, write: !!config.write, destructive: !!config.destructive, run: run as Tool<Args> })
}

/**
 * Runs a tool as the person: validates the input, then turns any failure into a message the AI (or the person) can
 * act on. Shared by the MCP connector and the in-app assistant, so both behave the same.
 */
export async function runHelmTool(h: Helm | (() => Promise<Helm>), name: string, args: unknown): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const def = DEFS.find((d) => d.name === name)
  if (!def) return { ok: false, error: `Helm has no tool called ${name}.` }
  const parsed = def.input.safeParse(args ?? {})
  if (!parsed.success) return { ok: false, error: `The input for ${name} is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}` }
  try {
    const out = await def.run(typeof h === 'function' ? await h() : h, parsed.data as Args)
    if (out && typeof out === 'object' && 'isError' in out && (out as { isError?: boolean }).isError) {
      const content = (out as { content?: { text?: string }[] }).content
      return { ok: false, error: content?.[0]?.text ?? 'Helm could not do that.' }
    }
    if (out && typeof out === 'object' && 'content' in out) return { ok: true, data: (out as { content?: { text?: string }[] }).content?.[0]?.text ?? '' }
    return { ok: true, data: out }
  } catch (err) {
    return { ok: false, error: err instanceof HelmError ? err.message : `Something went wrong in Helm: ${err instanceof Error ? err.message : 'unknown error'}` }
  }
}

/** Every Helm tool, in a fixed order (the assistant's prompt cache depends on it). */
export const helmTools = (): readonly HelmTool[] => DEFS

/** Registers the tools on an MCP server (the Helm connector for Claude, ChatGPT, Cursor…). */
export function registerHelmTools(server: McpServer) {
  for (const def of DEFS) {
    server.registerTool(def.name, {
      title: def.title, description: def.description, inputSchema: def.input,
      annotations: { readOnlyHint: !def.write, destructiveHint: def.destructive, idempotentHint: !def.write, openWorldHint: false },
    }, (async (args: Args, ctx: Ctx) => {
      const res = await runHelmTool(() => helm(ctx.http?.authInfo), def.name, args)
      return res.ok ? text(res.data) : problem(res.error)
    }) as never)
  }
}

const person = (p: { id: string; full_name: string; kind?: string } | null | undefined) => (p ? { id: p.id, name: p.full_name, ...(p.kind ? { side: p.kind === 'customer' ? 'customer' : 'seven_billion' } : {}) } : null)
const TASK_FIELDS = 'id, title, status, start_date, due_date, visibility, owner_side, project_id, phase_id, parent_id, description, spotlight, assignee:profiles!tasks_assignee_id_fkey(id, full_name, kind), projects(name, customers(name)), phases(name), task_estimates(estimate, unit)'
type TaskRow = {
  id: string; title: string; status: Enums<'task_status'>; start_date: string | null; due_date: string | null; visibility: string; owner_side: string
  project_id: string; phase_id: string | null; parent_id: string | null; description?: string | null; spotlight?: boolean
  assignee: { id: string; full_name: string; kind: string } | null; projects: { name: string; customers: { name: string } | null } | null
  phases: { name: string } | null; task_estimates: { estimate: number; unit: string } | null
}
const taskOut = (t: TaskRow, staff: boolean) => ({
  id: t.id, title: t.title, status: t.status, overdue: t.status !== 'done' && !!t.due_date && t.due_date < today(),
  project: { id: t.project_id, name: t.projects?.name, customer: t.projects?.customers?.name }, phase: t.phases?.name ?? null,
  parent_task_id: t.parent_id, owner: person(t.assignee), start_date: t.start_date, due_date: t.due_date,
  ...(staff ? { visibility: t.visibility, estimate: t.task_estimates ? `${t.task_estimates.estimate} ${t.task_estimates.unit}` : null } : {}),
  link: `${process.env.NEXT_PUBLIC_SITE_URL}/${staff ? '' : 'portal/'}projects/${t.project_id}?task=${t.id}`,
})

function defineHelmTools() {
  // ------------------------------------------------------------------ who and what
  tool('whoami', {
    title: 'Who am I in Helm', input: z.object({}),
    description: 'The signed-in Helm user: name, side (Seven Billion team or customer), role and company. Call this first to know what you can do.',
  }, async ({ me, staff }) => ({
    id: me.id, name: me.full_name, email: me.email, side: staff ? 'seven_billion' : 'customer',
    role: staff ? me.internal_role : me.customer_role, customer_id: me.customer_id,
    can: staff ? 'read everything you can see in Helm; manage work, projects, pricing and billing according to your Helm role, with confirmation required for destructive or customer-facing actions'
      : 'read your company\'s projects, tasks, requests and updates; comment; create requests',
  }))

  tool('list_projects', {
    title: 'List projects', input: z.object({ search: z.string().max(100).optional(), status: z.enum(['active', 'on_hold', 'completed']).optional() }),
    description: 'Projects you can see, with customer, status, health, PM and dates. Filter by name or status (active, on_hold, completed).',
  }, async ({ db }, { search, status }) => {
    let q = db.from('projects').select('id, name, status, health, start_date, end_date, customers(name), pm:profiles!projects_pm_id_fkey(id, full_name)').order('name').limit(200)
    if (status) q = q.eq('status', status)
    if (search) q = q.ilike('name', `%${search}%`)
    const { data, error } = await q
    if (error) return dbProblem(error)
    return (data ?? []).map((p) => ({ id: p.id, name: p.name, customer: p.customers?.name, status: p.status, health: p.health, pm: person(p.pm), start_date: p.start_date, end_date: p.end_date }))
  })

  tool('list_customers', {
    title: 'List customers', input: z.object({ search: z.string().max(100).optional() }),
    description: 'Customers you can see, with ids used when creating projects or customer requests. Optionally filter by company name.',
  }, async ({ db }, { search }) => {
    let q = db.from('customers').select('id, name').order('name').limit(500)
    if (search) q = q.ilike('name', `%${search}%`)
    const { data, error } = await q
    return error ? dbProblem(error) : data ?? []
  })

  tool('get_project', {
    title: 'Project overview', input: z.object({ project_id: id }),
    description: 'One project: phases with progress, task counts by status, overdue tasks, open requests and the latest published weekly update.',
  }, async ({ db, staff }, { project_id }) => {
    const [{ data: p, error }, { data: phases }, { data: tasks }, { data: requests }, { data: update }] = await Promise.all([
      db.from('projects').select('id, name, status, health, start_date, end_date, customers(name), pm:profiles!projects_pm_id_fkey(id, full_name)').eq('id', project_id).maybeSingle(),
      db.from('phases').select('id, name, position').eq('project_id', project_id).order('position'),
      db.from('tasks').select('id, title, status, due_date, phase_id, parent_id').eq('project_id', project_id),
      db.from('requests').select('id, number, title, status, priority').eq('project_id', project_id).not('status', 'in', '(delivered,cancelled)'),
      db.from('updates').select('week_of, health, completed, in_progress, next_week, waiting_on_customer').eq('project_id', project_id).eq('status', 'published').order('week_of', { ascending: false }).limit(1).maybeSingle(),
    ])
    if (error) return dbProblem(error)
    if (!p) return problem('No such project, or you cannot see it.')
    const top = (tasks ?? []).filter((t) => !t.parent_id)
    const byStatus = Object.fromEntries(TASK_STATUS.map((s) => [s, top.filter((t) => t.status === s).length]))
    return {
      id: p.id, name: p.name, customer: p.customers?.name, status: p.status, health: p.health, pm: person(p.pm), start_date: p.start_date, end_date: p.end_date,
      tasks: { total: top.length, by_status: byStatus },
      phases: (phases ?? []).map((ph) => { const ts = top.filter((t) => t.phase_id === ph.id); return { id: ph.id, name: ph.name, tasks: ts.length, done: ts.filter((t) => t.status === 'done').length } }),
      overdue: (tasks ?? []).filter((t) => t.status !== 'done' && t.due_date && t.due_date < today()).map((t) => ({ id: t.id, title: t.title, due_date: t.due_date })),
      open_requests: requests ?? [], latest_update: update ?? null,
      link: `${process.env.NEXT_PUBLIC_SITE_URL}/${staff ? '' : 'portal/'}projects/${p.id}`,
    }
  })

  tool('create_project', {
    title: 'Create a project', write: true,
    input: z.object({
      customer_id: id, name: z.string().trim().min(2).max(160), start_date: date,
      end_date: date.nullable().optional(), pm_id: id.optional(), first_phase: z.string().trim().min(2).max(120).default('Delivery'),
    }).refine((x) => !x.end_date || x.end_date >= x.start_date, { message: 'The end date must be on or after the start date.' }),
    description: 'Creates a blank Helm project and its first phase. PM, CEO or admin only. Use list_people for a PM id and list_customers for a customer id.',
  }, async (h, a) => {
    managerOnly(h)
    const { db, me } = h
    const pm = a.pm_id ?? me.id
    const [{ data: customer }, { data: person }] = await Promise.all([
      db.from('customers').select('id, name').eq('id', a.customer_id).maybeSingle(),
      db.from('profiles').select('id, kind').eq('id', pm).maybeSingle(),
    ])
    if (!customer) return problem('No such customer, or you cannot see it.')
    if (!person || person.kind !== 'internal') return problem('The project manager must be a Seven Billion team member.')
    const { data: project, error } = await db.from('projects').insert({ customer_id: a.customer_id, name: a.name, start_date: a.start_date, end_date: a.end_date ?? null, pm_id: pm }).select('id, name').single()
    if (error || !project) return dbProblem(error)
    const { error: phaseError } = await db.from('phases').insert({ project_id: project.id, customer_id: a.customer_id, name: a.first_phase, position: 0 })
    if (phaseError) return dbProblem(phaseError)
    return { created: { ...project, customer: customer.name, link: `${process.env.NEXT_PUBLIC_SITE_URL}/projects/${project.id}` } }
  })

  tool('delete_project', {
    title: 'Delete a project', write: true, destructive: true,
    input: z.object({ project_id: id, confirm_project_name: z.string().trim().min(2).max(160) }),
    description: 'Permanently deletes a project only when it has no protected billing history. CEO or admin only. Pass the exact current project name to confirm.',
  }, async (h, a) => {
    adminOnly(h)
    const { data: project } = await h.db.from('projects').select('name, customer_id').eq('id', a.project_id).maybeSingle()
    if (!project) return problem('No such project, or you cannot see it.')
    if (project.name !== a.confirm_project_name) return problem(`The project is called "${project.name}". Pass that exact name to confirm deletion.`)
    const { data: documents, error } = await h.db.rpc('delete_project', { p_project: a.project_id, p_confirm: a.confirm_project_name })
    if (error) return dbProblem(error)
    await removeDocumentFiles(project.customer_id, documents ?? [])
    return `Deleted project ${project.name}.`
  })

  tool('delete_task', {
    title: 'Delete a task', write: true, destructive: true,
    input: z.object({ task_id: id, confirm_task_title: z.string().trim().min(2).max(200) }),
    description: 'Permanently deletes a task if it has no approved or billed time. PM, CEO or admin only. Pass the exact current task title to confirm.',
  }, async (h, a) => {
    managerOnly(h)
    const { data: task } = await h.db.from('tasks').select('title').eq('id', a.task_id).maybeSingle()
    if (!task) return problem('No such task, or you cannot see it.')
    if (task.title !== a.confirm_task_title) return problem(`The task is called "${task.title}". Pass that exact title to confirm deletion.`)
    const { error } = await h.db.rpc('delete_task', { p_task: a.task_id })
    return error ? dbProblem(error) : `Deleted task ${task.title}.`
  })

  tool('get_pricing', {
    title: 'Get project pricing', input: z.object({ project_id: id }),
    description: 'Gets every rate-card version and line for a project, including rates, units, status, currency, PO and monthly cap. Seven Billion team only.',
  }, async (h, { project_id }) => {
    staffOnly(h)
    const { data, error } = await h.db.from('rate_cards').select('id, version, status, currency, po_number, notes, monthly_cap, created_at, rate_card_lines(id, kind, label, unit, rate, planned_quantity, bill_on, position, rate_line_people(profile_id, profiles(full_name)))').eq('project_id', project_id).order('version', { ascending: false })
    return error ? dbProblem(error) : data ?? []
  })

  tool('set_pricing', {
    title: 'Set project pricing', write: true,
    input: z.object({
      project_id: id, model: z.enum(BILLING_MODELS), unit: z.enum(['hour', 'day', 'month']), currency: z.string().regex(/^[A-Z]{3}$/),
      po_number: z.string().max(100).optional(), notes: z.string().max(5000).default(''), monthly_cap: z.number().nonnegative().nullable().optional(),
      people: z.array(z.object({ profile_id: id, rate: z.number().nonnegative() })).default([]),
      milestones: z.array(z.object({ label: z.string().trim().min(1).max(160), amount: z.number().nonnegative(), phase_id: id.optional(), bill_on: date.optional() })).default([]),
      units: z.array(z.object({ label: z.string().trim().min(1).max(160), unit: z.string().trim().min(1).max(60), rate: z.number().nonnegative(), planned_quantity: z.number().nonnegative().nullable().optional() })).default([])
        .describe('Per-unit pricing such as reports, dashboards or extracts. For example two report lines at EUR 26 and EUR 104.'),
      retainer: z.object({ fee: z.number().nonnegative(), hours: z.number().nonnegative().default(0), rollover: z.number().nonnegative().nullable().optional(), overage_rate: z.number().nonnegative().nullable().optional() }).nullable().optional(),
    }).refine((x) => !x.units.length || (x.model === 'fixed_price' && !x.milestones.length), { message: 'Per-unit pricing uses model fixed_price and cannot be mixed with milestones.' }),
    description: 'Creates or replaces the editable pricing draft for a project. CEO or admin only. Supports T&M, dedicated people, fixed-price milestones, per-unit/report lines and retainers; it does not submit for customer approval.',
  }, async (h, a) => {
    adminOnly(h)
    const { data, error } = a.units.length
      ? await h.db.rpc('setup_unit_pricing', { p_project: a.project_id, p_currency: a.currency, p_po: a.po_number ?? '', p_notes: a.notes, p_units: a.units })
      : await h.db.rpc('setup_billing', {
        p_project: a.project_id, p_model: a.model, p_unit: a.unit, p_currency: a.currency, p_po: a.po_number ?? '', p_notes: a.notes,
        p_people: a.people, p_milestones: a.milestones, p_retainer: a.retainer ?? null, p_cap: a.monthly_cap ?? undefined,
      })
    return error ? dbProblem(error) : { rate_card_id: data, status: 'draft' }
  })

  tool('set_unit_pricing', {
    title: 'Set per-unit or per-report pricing', write: true,
    input: z.object({
      project_id: id, currency: z.string().regex(/^[A-Z]{3}$/), po_number: z.string().max(100).optional(), notes: z.string().max(5000).default(''),
      lines: z.array(z.object({
        label: z.string().trim().min(1).max(160).describe('What is delivered, such as Standard report or Extended report'),
        unit: z.string().trim().min(1).max(60).describe('The billing unit, such as report, dashboard, extract or file'),
        price_per_unit: z.number().nonnegative().describe('Price for one unit in the selected currency'),
        planned_quantity: z.number().nonnegative().nullable().optional(),
      })).min(1),
    }),
    description: 'Creates or replaces a fixed-price draft with per-unit lines. Use this—not set_pricing—for per-report, per-dashboard, per-extract or other quantity-based pricing. Example: Standard report at EUR 26/report and Extended report at EUR 104/report. CEO or admin only.',
  }, async (h, a) => {
    adminOnly(h)
    const { data, error } = await h.db.rpc('setup_unit_pricing', {
      p_project: a.project_id, p_currency: a.currency, p_po: a.po_number ?? '', p_notes: a.notes,
      p_units: a.lines.map((line) => ({ label: line.label, unit: line.unit, rate: line.price_per_unit, planned_quantity: line.planned_quantity ?? null })),
    })
    return error ? dbProblem(error) : { rate_card_id: data, status: 'draft', billing_model: 'fixed_price', pricing_type: 'per_unit' }
  })

  tool('recall_pricing', {
    title: 'Recall pending pricing', write: true,
    input: z.object({ rate_card_id: id, confirm: z.literal('RECALL PRICING') }),
    description: 'Recalls pricing that is currently with the customer, returning it to changes requested so its rates or billing model can be changed. CEO or admin only and requires the exact confirmation phrase.',
  }, async (h, a) => {
    adminOnly(h)
    const { error } = await h.db.rpc('recall_rate_card', { p_card: a.rate_card_id })
    return error ? dbProblem(error) : 'Pricing recalled. Use set_pricing to change its billing model or rates, then submit_pricing when it is ready.'
  })

  tool('submit_pricing', {
    title: 'Submit pricing for approval', write: true,
    input: z.object({ rate_card_id: id, confirm: z.literal('SUBMIT PRICING') }),
    description: 'Sends a draft rate card to the customer for approval. CEO or admin only. This is a consequential customer-facing action and requires the exact confirmation phrase.',
  }, async (h, a) => {
    adminOnly(h)
    const { error } = await h.db.rpc('submit_rate_card', { p_card: a.rate_card_id })
    return error ? dbProblem(error) : 'Pricing sent to the customer for approval.'
  })

  tool('list_billing_statements', {
    title: 'List billing statements', input: z.object({ project_id: id.optional(), status: z.enum(['draft', 'pending', 'approved', 'changes_requested', 'invoiced']).optional() }),
    description: 'Lists billing statements with their priced lines, quantities and totals. Limited by the signed-in person’s normal Helm permissions.',
  }, async ({ db }, a) => {
    let q = db.from('billing_statements').select('id, project_id, period_start, period_end, status, note, zoho_invoice_number, projects(name), statement_lines(id, label, kind, unit, rate, quantity, note, position)').order('period_end', { ascending: false }).limit(200)
    if (a.project_id) q = q.eq('project_id', a.project_id)
    if (a.status) q = q.eq('status', a.status)
    const { data, error } = await q
    if (error) return dbProblem(error)
    return (data ?? []).map((s) => ({ ...s, total: s.statement_lines.reduce((sum, line) => sum + Number(line.rate) * Number(line.quantity), 0) }))
  })

  tool('create_billing_statement', {
    title: 'Create billing statement', write: true,
    input: z.object({ project_id: id, period_start: date, period_end: date }).refine((x) => x.period_end >= x.period_start, { message: 'The period end must be on or after its start.' }),
    description: 'Creates a draft billing statement from the project’s approved pricing and delivered work. Finance, CEO or admin only.',
  }, async (h, a) => {
    billingOnly(h)
    const { data, error } = await h.db.rpc('create_statement', { p_project: a.project_id, p_start: a.period_start, p_end: a.period_end })
    return error ? dbProblem(error) : { statement_id: data, status: 'draft' }
  })

  tool('update_billing_statement', {
    title: 'Update billing statement', write: true,
    input: z.object({ statement_id: id, period_start: date.optional(), period_end: date.optional(), note: z.string().max(5000).optional(), lines: z.array(z.object({ line_id: id, quantity: z.number().nonnegative().optional(), note: z.string().max(2000).optional() })).default([]) }),
    description: 'Updates dates, note and line quantities on a draft billing statement. Finance, CEO or admin only; approved or invoiced statements remain locked.',
  }, async (h, a) => {
    billingOnly(h)
    const header = { ...(a.period_start ? { period_start: a.period_start } : {}), ...(a.period_end ? { period_end: a.period_end } : {}), ...(a.note !== undefined ? { note: a.note } : {}) }
    if (Object.keys(header).length) {
      const { error } = await h.db.from('billing_statements').update(header).eq('id', a.statement_id)
      if (error) return dbProblem(error)
    }
    for (const line of a.lines) {
      const changes = { ...(line.quantity !== undefined ? { quantity: line.quantity } : {}), ...(line.note !== undefined ? { note: line.note } : {}) }
      if (!Object.keys(changes).length) continue
      const { error } = await h.db.from('statement_lines').update(changes).eq('id', line.line_id).eq('statement_id', a.statement_id)
      if (error) return dbProblem(error)
    }
    return 'Billing statement updated.'
  })

  tool('delete_billing_statement', {
    title: 'Delete billing statement', write: true, destructive: true,
    input: z.object({ statement_id: id, confirm: z.literal('DELETE DRAFT STATEMENT') }),
    description: 'Permanently deletes a draft billing statement. Finance, CEO or admin only; pending, approved and invoiced statements cannot be deleted.',
  }, async (h, a) => {
    billingOnly(h)
    const { data: statement } = await h.db.from('billing_statements').select('status').eq('id', a.statement_id).maybeSingle()
    if (!statement) return problem('No such billing statement, or you cannot see it.')
    if (statement.status !== 'draft') return problem('Only a draft billing statement can be deleted.')
    const { error } = await h.db.from('billing_statements').delete().eq('id', a.statement_id)
    return error ? dbProblem(error) : 'Draft billing statement deleted.'
  })

  tool('submit_billing_statement', {
    title: 'Submit billing statement', write: true,
    input: z.object({ statement_id: id, confirm: z.literal('SUBMIT STATEMENT') }),
    description: 'Sends a draft billing statement to the customer for approval. Finance, CEO or admin only and requires the exact confirmation phrase.',
  }, async (h, a) => {
    billingOnly(h)
    const { error } = await h.db.rpc('submit_statement', { p_statement: a.statement_id })
    return error ? dbProblem(error) : 'Billing statement sent to the customer for approval.'
  })

  // ------------------------------------------------------------------ tasks
  tool('list_tasks', {
    title: 'List tasks',
    input: z.object({
      project_id: id.optional(), assignee: z.string().optional().describe('"me", "unassigned", or a person id from list_people'),
      status: z.array(z.enum(TASK_STATUS)).optional(), include_done: z.boolean().default(false),
      due_within_days: z.number().int().min(0).max(365).optional().describe('only tasks due within this many days (overdue included)'),
      search: z.string().max(100).optional(), limit: z.number().int().min(1).max(500).default(100),
    }),
    description: 'Tasks and subtasks you can see, newest due first. Filter by project, owner, status, due window or title. Done tasks are left out unless include_done is true.',
  }, async ({ db, me, staff }, a) => {
    let q = db.from('tasks').select(TASK_FIELDS).order('due_date', { ascending: true, nullsFirst: false }).limit(a.limit)
    if (a.project_id) q = q.eq('project_id', a.project_id)
    if (a.assignee === 'me') q = q.eq('assignee_id', me.id)
    else if (a.assignee === 'unassigned') q = q.is('assignee_id', null)
    else if (a.assignee) q = q.eq('assignee_id', a.assignee)
    if (a.status?.length) q = q.in('status', a.status)
    else if (!a.include_done) q = q.neq('status', 'done')
    if (a.due_within_days != null) q = q.lte('due_date', plusDays(a.due_within_days))
    if (a.search) q = q.ilike('title', `%${a.search}%`)
    const { data, error } = await q
    if (error) return dbProblem(error)
    return (data as unknown as TaskRow[]).map((t) => taskOut(t, staff))
  })

  tool('my_work', {
    title: 'My work', input: z.object({}),
    description: 'Your open tasks, grouped: overdue, due today, this week, waiting on the customer, later. The same as the My Work page.',
  }, async ({ db, me, staff }) => {
    const { data, error } = await db.from('tasks').select(TASK_FIELDS).eq('assignee_id', me.id).neq('status', 'done').order('due_date', { ascending: true, nullsFirst: false }).limit(500)
    if (error) return dbProblem(error)
    const groups: Record<string, unknown[]> = { overdue: [], today: [], this_week: [], waiting_on_customer: [], later: [] }
    for (const t of data as unknown as TaskRow[]) {
      const g = t.status === 'waiting_customer' ? 'waiting_on_customer' : !t.due_date ? 'later' : t.due_date < today() ? 'overdue' : t.due_date === today() ? 'today' : t.due_date <= plusDays(7) ? 'this_week' : 'later'
      groups[g]!.push(taskOut(t, staff))
    }
    return groups
  })

  tool('get_task', {
    title: 'Task details', input: z.object({ task_id: id }),
    description: 'One task: description, owner, dates, subtasks, the discussion you can see and (for the team) hours logged.',
  }, async ({ db, staff }, { task_id }) => {
    const { data: t, error } = await db.from('tasks').select(TASK_FIELDS).eq('id', task_id).maybeSingle()
    if (error) return dbProblem(error)
    if (!t) return problem('No such task, or you cannot see it.')
    const [{ data: subs }, { data: comments }, { data: time }] = await Promise.all([
      db.from('tasks').select(TASK_FIELDS).eq('parent_id', task_id).order('position'),
      db.from('comments').select('body, created_at, visibility, author:profiles!comments_author_id_fkey(full_name)').eq('entity_type', 'task').eq('entity_id', task_id).order('created_at'),
      staff ? db.from('time_entries').select('hours').eq('task_id', task_id) : Promise.resolve({ data: [] as { hours: number }[] }),
    ])
    return {
      ...taskOut(t as unknown as TaskRow, staff), description: (t as unknown as TaskRow).description ?? null,
      subtasks: ((subs ?? []) as unknown as TaskRow[]).map((s) => taskOut(s, staff)),
      discussion: (comments ?? []).map((c) => ({ by: (c.author as { full_name: string } | null)?.full_name, at: c.created_at, ...(staff ? { visibility: c.visibility } : {}), body: c.body })),
      ...(staff ? { hours_logged: (time ?? []).reduce((s, e) => s + Number(e.hours), 0) } : {}),
    }
  })

  tool('create_task', {
    title: 'Create a task', write: true,
    input: z.object({
      project_id: id, title: z.string().trim().min(2).max(200), description: z.string().max(10_000).optional(),
      phase_name: z.string().trim().max(120).optional().describe('an existing phase name; a new phase is started if none matches. Default: the first phase'),
      parent_task_id: id.optional().describe('makes this a subtask of that task'),
      assignee_id: id.optional(), start_date: date.optional(), due_date: date.optional(),
      visibility: z.enum(['shared', 'internal']).default('shared').describe('shared: the customer sees it; internal: team only'),
      status: z.enum(TASK_STATUS).optional().describe('default todo'),
      billing_line_id: id.optional().describe('what the task is billed as: a line id from list_billing_lines. Default: its phase\'s line'),
      billed_as: z.string().trim().max(120).optional().describe('the name of that billing line, exactly as list_billing_lines gives it (shown to the person confirming)'),
    }).refine((x) => !x.billing_line_id === !x.billed_as, { message: 'Pass billing_line_id and billed_as together.' }),
    description: 'Adds a task (or a subtask) to a project plan, optionally with its status and what it is billed as. Seven Billion team only. Find people ids with list_people and billing lines with list_billing_lines.',
  }, async (h, a) => {
    staffOnly(h)
    const { db, me } = h
    const { data: project } = await db.from('projects').select('customer_id').eq('id', a.project_id).maybeSingle()
    if (!project) return problem('No such project, or you cannot see it.')
    if (a.billing_line_id) {
      if (a.parent_task_id) return problem('A subtask is billed through its task: set the billing line on the task instead.')
      const bad = await billingLine(db, a.project_id, a.billing_line_id, a.billed_as!)
      if (bad) return problem(bad)
    }
    let phase_id: string | null = null
    if (a.parent_task_id) {
      const { data: parent } = await db.from('tasks').select('phase_id, project_id').eq('id', a.parent_task_id).maybeSingle()
      if (!parent || parent.project_id !== a.project_id) return problem('The parent task is not in this project.')
      phase_id = parent.phase_id
    } else {
      // the plan shows tasks under their phase, so every task gets one (as in the app)
      const { data: phases } = await db.from('phases').select('id, name, position').eq('project_id', a.project_id).order('position')
      const match = a.phase_name ? phases?.find((p) => p.name.toLowerCase() === a.phase_name!.toLowerCase()) : phases?.[0]
      if (match) phase_id = match.id
      else {
        const { data: ph, error } = await db.from('phases')
          .insert({ project_id: a.project_id, customer_id: project.customer_id, name: a.phase_name || 'Delivery', position: (phases?.at(-1)?.position ?? -1) + 1 }).select('id').single()
        if (error || !ph) return dbProblem(error)
        phase_id = ph.id
      }
    }
    let owner_side: 'seven_billion' | 'customer' = 'seven_billion'
    if (a.assignee_id) {
      const { data: who } = await db.from('profiles').select('kind').eq('id', a.assignee_id).maybeSingle()
      if (!who) return problem('No such person. Use list_people to find their id.')
      if (who.kind === 'customer') owner_side = 'customer'
    }
    const { data: task, error } = await db.from('tasks').insert({
      project_id: a.project_id, customer_id: project.customer_id, phase_id, parent_id: a.parent_task_id ?? null, title: a.title,
      description: a.description, assignee_id: a.assignee_id ?? null, owner_side, start_date: a.start_date ?? null, due_date: a.due_date ?? null,
      visibility: a.visibility, created_by: me.id, position: 999,
      ...(a.status ? { status: a.status, completed_at: a.status === 'done' ? new Date().toISOString() : null } : {}),
    }).select(TASK_FIELDS).single()
    if (error || !task) return dbProblem(error)
    if (a.billing_line_id) {
      const { error: be } = await db.rpc('set_billed_as', { p_task: task.id, p_phase: null, p_line: a.billing_line_id } as never)
      if (be) return { created: taskOut(task as unknown as TaskRow, true), billing: `Not set: ${be.message}` }
    }
    return { created: taskOut(task as unknown as TaskRow, true) }
  })

  tool('update_task', {
    title: 'Update a task', write: true,
    input: z.object({
      task_id: id, title: z.string().trim().min(2).max(200).optional(), description: z.string().max(10_000).optional(),
      status: z.enum(TASK_STATUS).optional(), assignee_id: id.nullable().optional().describe('null unassigns'),
      start_date: date.nullable().optional(), due_date: date.nullable().optional(),
    }),
    description: 'Changes a task: title, description, status (todo, in_progress, in_review, waiting_customer, blocked, done), owner or dates. Only the fields you pass change. Seven Billion team only.',
  }, async (h, a) => {
    staffOnly(h)
    const { db } = h
    const patch: Record<string, unknown> = {}
    if (a.title !== undefined) patch.title = a.title
    if (a.description !== undefined) patch.description = a.description
    if (a.start_date !== undefined) patch.start_date = a.start_date
    if (a.due_date !== undefined) patch.due_date = a.due_date
    if (a.status) { patch.status = a.status; patch.completed_at = a.status === 'done' ? new Date().toISOString() : null }
    if (a.assignee_id !== undefined) {
      patch.assignee_id = a.assignee_id
      patch.owner_side = 'seven_billion'
      if (a.assignee_id) {
        const { data: who } = await db.from('profiles').select('kind').eq('id', a.assignee_id).maybeSingle()
        if (!who) return problem('No such person. Use list_people to find their id.')
        if (who.kind === 'customer') patch.owner_side = 'customer'
      }
    }
    if (!Object.keys(patch).length) return problem('Nothing to change: pass at least one field.')
    const { data, error } = await db.from('tasks').update(patch as never).eq('id', a.task_id).select(TASK_FIELDS).maybeSingle()
    if (error) return dbProblem(error)
    if (!data) return problem('No such task, or you cannot change it.')
    return { updated: taskOut(data as unknown as TaskRow, true) }
  })

  // a billing line, checked against the name shown on the confirm card, so the card never says one thing and does another
  const billingLine = async (db: Helm['db'], projectId: string, lineId: string, name: string) => {
    const { data } = await db.rpc('billing_lines', { p_project: projectId })
    const line = ((data ?? []) as { id: string; label: string }[]).find((l) => l.id === lineId)
    if (!line) return 'That billing line is not on this project\'s rate card. Use list_billing_lines.'
    if (line.label.trim().toLowerCase() !== name.trim().toLowerCase()) return `That line is called "${line.label}", not "${name}".`
    return null
  }

  tool('list_billing_lines', {
    title: 'List billing lines', input: z.object({ project_id: id }),
    description: 'What work on a project can be billed as: the lines of its rate card, by name (no rates), e.g. "Weekly Report". Use the ids with set_billed_as or create_task. Seven Billion team only.',
  }, async (h, a) => {
    staffOnly(h)
    const { data, error } = await h.db.rpc('billing_lines', { p_project: a.project_id })
    if (error) return dbProblem(error)
    return ((data ?? []) as { id: string; label: string; current: boolean }[]).map((l) => ({ id: l.id, name: l.label, current: l.current }))
  })

  tool('set_billed_as', {
    title: 'Set what a task is billed as', write: true,
    input: z.object({
      task_id: id.optional(), phase_id: id.optional(),
      name: z.string().trim().min(1).max(200).describe('the task title or phase name, exactly as it is in Helm (shown to the person confirming)'),
      billing_line_id: id.nullable().describe('a line id from list_billing_lines; null: not billed separately (a task then follows its phase)'),
      billed_as: z.string().trim().max(120).describe('the name of that billing line as list_billing_lines gives it, or "Not billed separately"'),
    }).refine((x) => !!x.task_id !== !!x.phase_id, { message: 'Pass either task_id or phase_id.' }),
    description: 'Sets the rate card line a task or a whole phase is billed as, e.g. Weekly Report or Monthly Report. It only labels the work; it never creates a statement or invoice. Subtasks are billed through their task. Seven Billion team only.',
  }, async (h, a) => {
    staffOnly(h)
    const { db } = h
    // what it is, checked against the name on the card
    const { data: target } = a.task_id
      ? await db.from('tasks').select('project_id, title, parent_id').eq('id', a.task_id).maybeSingle()
      : await db.from('phases').select('project_id, title:name, parent_id:id').eq('id', a.phase_id!).maybeSingle()
    if (!target) return problem(`No such ${a.task_id ? 'task' : 'phase'}, or you cannot see it.`)
    if (target.title.trim() !== a.name.trim()) return problem(`That ${a.task_id ? 'task' : 'phase'} is called "${target.title}", not "${a.name}".`)
    if (a.task_id && target.parent_id) return problem('A subtask is billed through its task: set the billing line on the task instead.')
    if (a.billing_line_id) {
      const bad = await billingLine(db, target.project_id, a.billing_line_id, a.billed_as)
      if (bad) return problem(bad)
    }
    const { error } = await db.rpc('set_billed_as', { p_task: a.task_id ?? null, p_phase: a.phase_id ?? null, p_line: a.billing_line_id } as never)
    return error ? dbProblem(error) : `"${a.name}" is now billed as ${a.billing_line_id ? a.billed_as : 'its phase (not billed separately)'}.`
  })

  tool('log_time', {
    title: 'Log time on a task', write: true,
    input: z.object({
      task_id: id, hours: z.number().positive().max(24).multipleOf(0.25).describe('in quarters of an hour: 0.25, 0.5, 1.75…'),
      worked_on: date.optional().describe('default today'), billable: z.boolean().default(true), note: z.string().max(500).optional(),
    }),
    description: 'Logs your hours on a task for a day. Your PM approves them weekly. Seven Billion team only.',
  }, async (h, a) => {
    staffOnly(h)
    const { data: task } = await h.db.from('tasks').select('customer_id, title').eq('id', a.task_id).maybeSingle()
    if (!task) return problem('No such task, or you cannot see it.')
    const { error } = await h.db.from('time_entries').insert({
      task_id: a.task_id, customer_id: task.customer_id, user_id: h.me.id, hours: a.hours, worked_on: a.worked_on ?? today(), billable: a.billable, note: a.note || null,
    })
    return error ? dbProblem(error) : `Logged ${a.hours} h on "${task.title}" for ${a.worked_on ?? today()}. It waits for your PM's approval.`
  })

  // ------------------------------------------------------------------ requests
  tool('list_requests', {
    title: 'List requests',
    input: z.object({ project_id: id.optional(), status: z.array(z.enum(REQUEST_STATUS)).optional(), open_only: z.boolean().default(true), search: z.string().max(100).optional() }),
    description: 'Customer requests (requirements, changes, bugs, data or access requests) you can see. Open ones only unless open_only is false.',
  }, async ({ db, staff }, a) => {
    let q = db.from('requests').select('id, number, title, type, priority, status, desired_date, created_at, project_id, projects(name), customers(name), owner:profiles!requests_owner_id_fkey(id, full_name)').order('created_at', { ascending: false }).limit(200)
    if (a.project_id) q = q.eq('project_id', a.project_id)
    if (a.status?.length) q = q.in('status', a.status)
    else if (a.open_only) q = q.not('status', 'in', '(delivered,cancelled)')
    if (a.search) q = q.ilike('title', `%${a.search}%`)
    const { data, error } = await q
    if (error) return dbProblem(error)
    return (data ?? []).map((r) => ({
      id: r.id, number: r.number, title: r.title, type: r.type, priority: r.priority, status: r.status, desired_date: r.desired_date, created_at: r.created_at,
      customer: r.customers?.name, project: r.projects?.name ?? null, owner: person(r.owner), link: `${process.env.NEXT_PUBLIC_SITE_URL}/${staff ? '' : 'portal/'}requests/${r.id}`,
    }))
  })

  tool('get_request', {
    title: 'Request details', input: z.object({ request_id: id }),
    description: 'One request: what is needed and why, stage, owner, and the discussion you can see.',
  }, async ({ db, staff }, { request_id }) => {
    const { data: r, error } = await db.from('requests').select('id, number, title, what, why, type, priority, status, desired_date, created_at, customer_id, project_id, projects(name), customers(name), owner:profiles!requests_owner_id_fkey(id, full_name)').eq('id', request_id).maybeSingle()
    if (error) return dbProblem(error)
    if (!r) return problem('No such request, or you cannot see it.')
    const { data: comments } = await db.from('comments').select('body, created_at, visibility, author:profiles!comments_author_id_fkey(full_name)').eq('entity_type', 'request').eq('entity_id', request_id).order('created_at')
    return {
      id: r.id, number: r.number, title: r.title, what: r.what, why: r.why, type: r.type, priority: r.priority, status: r.status, desired_date: r.desired_date,
      customer: r.customers?.name, project: r.projects?.name ?? null, owner: person(r.owner),
      discussion: (comments ?? []).map((c) => ({ by: (c.author as { full_name: string } | null)?.full_name, at: c.created_at, ...(staff ? { visibility: c.visibility } : {}), body: c.body })),
      link: `${process.env.NEXT_PUBLIC_SITE_URL}/${staff ? '' : 'portal/'}requests/${r.id}`,
    }
  })

  tool('create_request', {
    title: 'Create a request', write: true,
    input: z.object({
      title: z.string().trim().min(3).max(200), what: z.string().trim().min(3).max(5000).describe('what is needed'), why: z.string().max(5000).default(''),
      type: z.enum(REQUEST_TYPES).default('requirement'), priority: z.enum(PRIORITIES).default('normal'),
      project_id: id.optional(), desired_date: date.optional(),
      customer_id: id.optional().describe('team only: the customer the request is for (customers always raise for their own company)'),
    }),
    description: 'Raises a request: a requirement, enhancement, change, bug, report, data or access request. Customers raise for their own company; the team logs one on a customer\'s behalf.',
  }, async ({ db, me, staff }, a) => {
    const customer_id = staff ? a.customer_id : me.customer_id
    if (!customer_id) return problem(staff ? 'Pass customer_id: which customer is this request for?' : 'Your account is not linked to a company.')
    const people = staff ? { raised_by: me.id, owner_id: me.id } : { requested_by: me.id }
    const { data, error } = await db.from('requests').insert({
      title: a.title, what: a.what, why: a.why, type: a.type, priority: a.priority, project_id: a.project_id ?? null, desired_date: a.desired_date ?? null, customer_id, ...people,
    }).select('id, number').single()
    if (error || !data) return dbProblem(error)
    return { created: { id: data.id, number: data.number, link: `${process.env.NEXT_PUBLIC_SITE_URL}/${staff ? '' : 'portal/'}requests/${data.id}` } }
  })

  tool('set_request_stage', {
    title: 'Move a request to a stage', write: true,
    input: z.object({ request_id: id, status: z.enum(REQUEST_STATUS), note: z.string().max(500).optional() }),
    description: 'Moves a request along: submitted, under_review, clarification, estimated, approved, scheduled, in_development, uat, delivered, cancelled. Seven Billion team only.',
  }, async (h, a) => {
    staffOnly(h)
    const { error } = await h.db.rpc('set_request_status', { p_request: a.request_id, p_status: a.status, p_note: a.note || undefined })
    return error ? dbProblem(error) : `Request moved to ${a.status}.`
  })

  // ------------------------------------------------------------------ discussion, people, approvals
  tool('add_comment', {
    title: 'Comment on a task or request', write: true,
    input: z.object({
      on: z.enum(['task', 'request']), id, body: z.string().trim().min(1).max(10_000),
      shared: z.boolean().default(false).describe('team only: true shows the comment to the customer. Customer comments are always shared'),
    }),
    description: 'Posts a comment in the discussion of a task or request, as you.',
  }, async ({ db, me, staff }, a) => {
    const { data: item } = await db.from(a.on === 'task' ? 'tasks' : 'requests').select('customer_id').eq('id', a.id).maybeSingle()
    if (!item) return problem(`No such ${a.on}, or you cannot see it.`)
    const { error } = await db.from('comments').insert({
      entity_type: a.on, entity_id: a.id, customer_id: item.customer_id, body: a.body, author_id: me.id, mentions: [],
      visibility: !staff || a.shared ? 'shared' : 'internal',
    })
    return error ? dbProblem(error) : `Comment posted${staff ? (a.shared ? ' (the customer can see it)' : ' (team only)') : ''}.`
  })

  tool('list_people', {
    title: 'List people', input: z.object({ project_id: id.optional().describe('include the people at this project\'s customer') }),
    description: 'People you can assign or mention: the Seven Billion team, plus the customer\'s people for a project. Use the ids with create_task or update_task.',
  }, async ({ db }, { project_id }) => {
    let customer: string | null = null
    if (project_id) customer = (await db.from('projects').select('customer_id').eq('id', project_id).maybeSingle()).data?.customer_id ?? null
    let q = db.from('profiles').select('id, full_name, kind').order('kind').order('full_name').limit(500)
    q = customer ? q.or(`kind.eq.internal,customer_id.eq.${customer}`) : q
    const { data, error } = await q
    return error ? dbProblem(error) : (data ?? []).map((p) => person(p))
  })

  tool('list_approvals', {
    title: 'List approvals', input: z.object({ status: z.enum(['pending', 'approved', 'changes_requested', 'cancelled']).default('pending'), mine: z.boolean().default(false).describe('only approvals waiting on you') }),
    description: 'Approvals (estimates, sign-offs) and where they stand. Read only: deciding an approval is done in Helm itself.',
  }, async ({ db, me }, a) => {
    let q = db.from('approvals').select('id, title, kind, status, summary, due_date, effort, effort_unit, created_at, projects(name), customers(name), approver:profiles!approvals_approver_id_fkey(id, full_name)').eq('status', a.status).order('created_at', { ascending: false }).limit(200)
    if (a.mine) q = q.eq('approver_id', me.id)
    const { data, error } = await q
    if (error) return dbProblem(error)
    return (data ?? []).map((x) => ({ id: x.id, title: x.title, kind: x.kind, status: x.status, summary: x.summary, due_date: x.due_date, effort: x.effort ? `${x.effort} ${x.effort_unit}` : null, customer: x.customers?.name, project: x.projects?.name ?? null, approver: person(x.approver) }))
  })

  tool('list_updates', {
    title: 'Weekly updates', input: z.object({ project_id: id, limit: z.number().int().min(1).max(52).default(4) }),
    description: 'The published weekly status updates of a project, newest first: done, in progress, next week, waiting on the customer, health.',
  }, async ({ db }, a) => {
    const { data, error } = await db.from('updates').select('week_of, health, completed, in_progress, next_week, waiting_on_customer, published_at').eq('project_id', a.project_id).eq('status', 'published').order('week_of', { ascending: false }).limit(a.limit)
    return error ? dbProblem(error) : data ?? []
  })

  tool('search', {
    title: 'Search Helm', input: z.object({ query: z.string().trim().min(2).max(100) }),
    description: 'Finds projects, tasks and requests whose name or title contains the words. Use it to get ids for the other tools.',
  }, async ({ db, staff }, { query }) => {
    const like = `%${query}%`
    const [p, t, r] = await Promise.all([
      db.from('projects').select('id, name, customers(name)').ilike('name', like).limit(20),
      db.from('tasks').select(TASK_FIELDS).ilike('title', like).limit(30),
      db.from('requests').select('id, number, title, status').or(`title.ilike.${like},number.ilike.${like}`).limit(20),
    ])
    return {
      projects: (p.data ?? []).map((x) => ({ id: x.id, name: x.name, customer: x.customers?.name })),
      tasks: ((t.data ?? []) as unknown as TaskRow[]).map((x) => taskOut(x, staff)),
      requests: r.data ?? [],
    }
  })
}
defineHelmTools()
