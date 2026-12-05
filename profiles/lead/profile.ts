// My Lead: Superego's own (`app:lead`: lanes, the board, merging) with a line of mine and Sentry. Run, tickets and the
// rest are installed extensions (../../extensions), in its threads as in every other.
import { defineProfile } from 'superego'

export default defineProfile({
  extends: 'app:lead',
  description: 'Lead, with my tools',
  prompt: `For Paraframe frames, first fetch the guide, HTML and screenshot from http://127.0.0.1:35890 into /tmp.`,
  mcpServers: ['sentry', 'stripe'],
})
