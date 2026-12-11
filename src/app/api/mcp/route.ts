import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { verifyToken } from '@/lib/mcp/context'
import { registerHelmTools } from '@/lib/mcp/tools'

/**
 * Helm's MCP server: https://<site>/api/mcp. Add it as a connector in Claude, ChatGPT, Cursor or any MCP client.
 * The client signs the person in through Supabase's OAuth server (consent at /oauth/consent); every tool call
 * then runs as that person under Row Level Security.
 */
export const runtime = 'nodejs'
export const maxDuration = 300

const handler = createMcpHandler((server) => registerHelmTools(server), {
  serverInfo: { name: 'Helm by Seven Billion', version: '1.3.0' },
  instructions: 'Helm is Seven Billion\'s client delivery workspace. Call whoami first. Use get_pricing before changing pricing. For reports, dashboards, extracts or other quantity-based prices, use set_unit_pricing. If pricing is pending, ask before recall_pricing. Writes act as the signed-in person immediately; destructive and customer-facing tools require their exact confirmation phrase.',
})

const authed = withMcpAuth(handler, verifyToken, { required: true, resourceMetadataPath: '/.well-known/oauth-protected-resource/api/mcp' })

export { authed as GET, authed as POST, authed as DELETE }
