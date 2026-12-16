// My Lead: Superego's own (`app:lead`), with the MCP servers I use. Nothing else: as close to stock as it gets.
import { defineProfile } from 'superego'

export default defineProfile({
  extends: 'app:lead',
  description: 'Lead, with my MCP servers',
  // Until the running build has stock app:lead keeping thread-tools (superego main 518bc15c): drop then.
  without: [],
  mcpServers: ['sentry', 'stripe'],
})
