// The everyday agent. Its tools are installed extensions (../../extensions), in every thread whatever its profile: run,
// tickets, image-compression, email, gunk, firecrawl. This adds the MCP servers.
import { defineProfile } from 'superego'

export default defineProfile({
  description: 'default',
  mcpServers: ['sentry', 'paraframe', 'stripe'],
})
