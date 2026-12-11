import type { Metadata } from 'next'
import { LegalPage } from '@/components/legal-page'

export const metadata: Metadata = {
  title: 'Use Helm from Claude and other AI tools',
  description: 'Connect Helm to Claude, ChatGPT, Grok, Cursor or any MCP client: setup, tools, permissions and data handling.',
}

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://helm.sevenbillion.co'
const MCP_URL = `${SITE}/api/mcp?release=2026-12`
const SUPPORT = 'abhijit@sevenbillion.co'

// keep in step with src/lib/mcp/tools.ts
const READS: [string, string][] = [
  ['whoami', 'Your name, side (Seven Billion team or customer) and role'],
  ['search', 'Find projects, tasks and requests by name'],
  ['list_projects / get_project', 'Projects, phases, progress, overdue work, open requests and the latest weekly update'],
  ['list_tasks / my_work / get_task', 'Tasks by project, owner, status or due date; your own work grouped by when it is due; one task with its discussion'],
  ['list_requests / get_request', 'Customer requests and where they stand, with their discussion'],
  ['list_approvals', 'Estimates and sign-offs waiting or decided'],
  ['list_updates', 'Published weekly status updates'],
  ['list_people', 'People you can assign or mention'],
]
const WRITES: [string, string, string][] = [
  ['create_project / delete_project', 'Create a blank project; permanently delete an unbilled project after exact-name confirmation', 'PM/CEO/admin to create; CEO/admin to delete'],
  ['create_task / update_task', 'Add a task or subtask; change its title, description, status, owner or dates', 'Seven Billion team'],
  ['delete_task', 'Permanently delete a task with no approved or billed time, after exact-title confirmation', 'PM, CEO or admin'],
  ['set_pricing / submit_pricing', 'Prepare T&M, dedicated, fixed-price milestone, per-unit/report or retainer pricing; explicitly submit it for customer approval', 'CEO or admin'],
  ['set_unit_pricing', 'Create explicit per-report, per-dashboard, per-extract or other quantity-based price lines', 'CEO or admin'],
  ['recall_pricing', 'Recall pricing from customer review before changing its rates or billing model', 'CEO or admin'],
  ['create / update / delete / submit billing statement', 'Prepare draft billing statements and explicitly send them for customer approval', 'Finance, CEO or admin'],
  ['log_time', 'Log your hours on a task (your PM still approves them)', 'Seven Billion team'],
  ['set_request_stage', 'Move a request along its stages', 'Seven Billion team'],
  ['add_comment', 'Comment on a task or request, as you', 'Everyone'],
  ['create_request', 'Raise a requirement, change, bug, data or access request', 'Everyone'],
]

/** Public documentation for the Helm MCP connector (linked from the Claude Connectors Directory listing). */
export default function Connect() {
  return (
    <LegalPage title="Use Helm from Claude and other AI tools" updated="11 December 2026">
      <p>Helm works with Claude, ChatGPT, Grok, Cursor and any other AI tool that supports the Model Context Protocol (MCP).
        Ask about your projects, tasks, requests and approvals in plain words, and have the AI update tasks, log time,
        comment or raise requests for you.</p>
      <p>You need a Helm account: Seven Billion invites its team and the people at its customers.</p>

      <h2>Connect</h2>
      <p>The connector address is <code>{MCP_URL}</code>. The release suffix makes AI clients refresh Helm&apos;s tool list.</p>
      <ul>
        <li><b>Claude</b> (web, desktop and mobile): Settings → Connectors → find <b>Helm</b>, or Add custom connector with the address above.</li>
        <li><b>Claude Code</b>: <code>claude mcp add --transport http helm {MCP_URL}</code></li>
        <li><b>ChatGPT</b>: Settings → Connectors → Add, with the address above.</li>
        <li><b>Grok</b>: Settings → Connected apps / Tools → Custom MCP, then use the address above (where custom MCP is available for your Grok plan).</li>
        <li><b>Cursor and other MCP clients</b>: add a remote (Streamable HTTP) MCP server with the address above. JSON configuration: <code>{`{"mcpServers":{"helm":{"url":"${MCP_URL}"}}}`}</code></li>
      </ul>
      <p>The AI tool sends you to Helm to sign in. Helm then asks whether to allow the tool to act as you; choose
        <b> Allow</b>. You can remove access at any time from the AI tool&apos;s connector settings.</p>

      <h2>What the AI can do</h2>
      <p>The AI acts as you, and Helm checks every request in its database exactly as it does in the app: it can only
        see and change what you can. Customers see only their own company&apos;s work, and never Seven Billion&apos;s
        internal notes, estimates or rates.</p>
      <p><b>Read</b> (everyone, limited to what you can see):</p>
      <ul>{READS.map(([n, d]) => <li key={n}><code>{n}</code>: {d}</li>)}</ul>
      <p><b>Change</b>:</p>
      <ul>{WRITES.map(([n, d, who]) => <li key={n}><code>{n}</code>: {d} <span className="text-muted-foreground">({who})</span></li>)}</ul>
      <p>Destructive tools require an exact name or confirmation phrase. Projects with billing history, tasks with approved
        or billed time, and non-draft statements remain protected. The connector cannot decide customer approvals or issue
        invoices: those remain customer actions and Zoho-controlled steps.</p>

      <h2>Things to ask</h2>
      <ul>
        <li>&ldquo;What&apos;s overdue on my plate this week, and what is waiting on the customer?&rdquo;</li>
        <li>&ldquo;Give me a status summary of the Acme data platform project: progress by phase, risks and open requests.&rdquo;</li>
        <li>&ldquo;Create tasks in the Delivery phase for the three action items from these meeting notes, assigned to Priya, due Friday.&rdquo;</li>
        <li>&ldquo;Log 2.5 hours today on the dashboard redesign task.&rdquo;</li>
        <li>&ldquo;Raise a change request to add a region filter to the sales report.&rdquo;</li>
      </ul>

      <h2>Your data</h2>
      <p>The connector reads and writes Helm data only when you ask your AI tool to, using your own sign-in. Helm does
        not send your data to the AI provider by itself and keeps no copy of your conversations; what the AI tool does
        with the answers it receives is covered by that tool&apos;s own terms and privacy policy. See Helm&apos;s
        <a href="/privacy"> privacy policy</a>.</p>

      <h2>Help</h2>
      <p>Write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a>, or ask the Seven Billion team you work with.</p>
    </LegalPage>
  )
}
