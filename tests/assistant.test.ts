import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { Database } from '@/lib/database.types'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }))

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!
const PASSWORD = process.env.SEED_PASSWORD || 'local-dev-only-password'
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
async function as(email: string): Promise<SupabaseClient<Database>> {
  const c = createClient<Database>(url, anonKey, opts)
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD })
  if (error) throw error
  return c
}

describe('assistant tools', () => {
  it('gives Claude every Helm tool as a JSON schema object, in a fixed order', async () => {
    const { helmTools } = await import('@/lib/mcp/tools')
    const { z } = await import('zod')
    const tools = helmTools()
    expect(tools.length).toBeGreaterThan(10)
    for (const t of tools) {
      const schema = z.toJSONSchema(t.input, { io: 'input' }) as { type?: string; properties?: object }
      expect(schema.type, t.name).toBe('object')
      expect(t.description.length, t.name).toBeGreaterThan(20)
    }
    expect(helmTools().map((t) => t.name)).toEqual(tools.map((t) => t.name))
  })

  it('marks changing and destructive tools explicitly', async () => {
    const { helmTools } = await import('@/lib/mcp/tools')
    const writes = helmTools().filter((t) => t.write).map((t) => t.name).sort()
    expect(writes).toEqual(['add_comment', 'create_billing_statement', 'create_project', 'create_request', 'create_task', 'delete_billing_statement', 'delete_project', 'delete_task', 'log_time', 'recall_pricing', 'set_billed_as', 'set_pricing', 'set_request_stage', 'set_unit_pricing', 'submit_billing_statement', 'submit_pricing', 'update_billing_statement', 'update_task'])
    expect(helmTools().filter((t) => t.destructive).map((t) => t.name).sort()).toEqual(['delete_billing_statement', 'delete_project', 'delete_task'])
    expect(helmTools().some((t) => /approve|invoice|sales_?order|run_billing/.test(t.name))).toBe(false)
  })

  it('describes a proposal in plain words without ids', async () => {
    const { helmTools } = await import('@/lib/mcp/tools')
    const { summarise } = await import('@/lib/assistant/agent')
    const log = helmTools().find((t) => t.name === 'log_time')!
    const line = summarise(log, { task_id: '00000000-0000-0000-0000-000000000000', hours: 3, worked_on: '2026-11-09' })
    expect(line).toContain('hours: 3')
    expect(line).not.toContain('00000000')
  })

  it('set_billed_as only acts when the name on the confirm card is the real task', async () => {
    const { runHelmTool } = await import('@/lib/mcp/tools')
    const rahul = await as('rahul@example.com')
    const { data: { user } } = await rahul.auth.getUser()
    const { data: task } = await rahul.from('tasks').select('id, title').is('parent_id', null).limit(1).single()
    const helm = { db: rahul, me: { id: user!.id } as never, staff: true, manager: true }
    const wrong = await runHelmTool(helm as never, 'set_billed_as', { task_id: task!.id, name: 'Something else', billing_line_id: null, billed_as: 'Not billed separately' })
    expect(wrong.ok ? '' : wrong.error).toContain(`is called "${task!.title}"`)
    // a line that is not on the project's rate card is refused too
    const stray = await runHelmTool(helm as never, 'set_billed_as', { task_id: task!.id, name: task!.title, billing_line_id: '00000000-0000-4000-8000-000000000000', billed_as: 'Weekly Report' })
    expect(stray.ok ? '' : stray.error).toContain('not on this project')
  })

  it('rejects input that does not match a tool before anything runs', async () => {
    const { runHelmTool } = await import('@/lib/mcp/tools')
    const res = await runHelmTool(async () => { throw new Error('must not run') }, 'log_time', { hours: 'lots' })
    expect(res.ok).toBe(false)
  })

  it('requires exact confirmation phrases before financial or destructive writes', async () => {
    const { runHelmTool } = await import('@/lib/mcp/tools')
    const never = async () => { throw new Error('must not run') }
    const statement = await runHelmTool(never, 'submit_billing_statement', { statement_id: '00000000-0000-4000-8000-000000000000', confirm: 'yes' })
    const deletion = await runHelmTool(never, 'delete_billing_statement', { statement_id: '00000000-0000-4000-8000-000000000000', confirm: 'delete it' })
    const recall = await runHelmTool(never, 'recall_pricing', { rate_card_id: '00000000-0000-4000-8000-000000000000', confirm: 'yes' })
    expect(statement.ok).toBe(false)
    expect(deletion.ok).toBe(false)
    expect(recall.ok).toBe(false)
  })

  it('offers per-unit pricing for reports', async () => {
    const { helmTools } = await import('@/lib/mcp/tools')
    const pricing = helmTools().find((t) => t.name === 'set_pricing')!
    const parsed = pricing.input.safeParse({ project_id: '00000000-0000-4000-8000-000000000000', model: 'fixed_price', unit: 'day', currency: 'EUR', units: [
      { label: 'Standard report', unit: 'report', rate: 26 }, { label: 'Extended report', unit: 'report', rate: 104 },
    ] })
    expect(parsed.success).toBe(true)
    const unitPricing = helmTools().find((t) => t.name === 'set_unit_pricing')!
    expect(unitPricing.input.safeParse({ project_id: '00000000-0000-4000-8000-000000000000', currency: 'EUR', lines: [
      { label: 'Standard report', unit: 'report', price_per_unit: 26 }, { label: 'Extended report', unit: 'report', price_per_unit: 104 },
    ] }).success).toBe(true)
  })
})

describe('assistant chats are private to each team member', () => {
  it('a team member keeps chats and proposals to themselves; customers cannot use it', async () => {
    const rahul = await as('rahul@example.com')
    const sahil = await as('sahil@example.com')
    const michel = await as('michel@nesma.example.com')

    const { data: chat, error } = await rahul.from('ai_chats').insert({ title: 'test chat' }).select('id').single()
    expect(error).toBeNull()
    const { error: pe } = await rahul.from('ai_proposals').insert({ chat_id: chat!.id, tool: 'log_time', input: { hours: 1 }, summary: 'Log time' })
    expect(pe).toBeNull()

    expect((await sahil.from('ai_chats').select('id').eq('id', chat!.id)).data).toEqual([])
    expect((await sahil.from('ai_proposals').select('id').eq('chat_id', chat!.id)).data).toEqual([])
    // nobody can attach a proposal to someone else's chat
    expect((await sahil.from('ai_proposals').insert({ chat_id: chat!.id, tool: 'log_time', input: {}, summary: 'x' })).error).not.toBeNull()
    // customers have no assistant
    expect((await michel.from('ai_chats').insert({ title: 'nope' })).error).not.toBeNull()
    expect((await michel.from('ai_chats').select('id')).data).toEqual([])

    await rahul.from('ai_chats').delete().eq('id', chat!.id)
  })
})
