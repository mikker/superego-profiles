// My Lead: Superego's own (`app:lead`: lanes, the board, merging) with my tools on top. Run (the folder's dev command),
// tickets (the folder's tk tickets) and studio (the iteration canvas: each round of a design's directions, its lanes'
// pages among them) come from the default profile, their daemon halves shared with its threads; tickets' and studio's
// UI through ./tickets and ./studio, symlinks into ../default (the window loads UI from a profile's own folder or the
// one it extends).
import { defineProfile } from 'superego'

export default defineProfile({
  extends: 'app:lead',
  description: 'Lead, with my tools',
  prompt: `For Paraframe frames, first fetch the guide, HTML and screenshot from http://127.0.0.1:35890 into /tmp.`,
  extensions: ['../default/run/daemon.ts', '../default/tickets/daemon.ts', '../default/studio/daemon.ts'],
  ui: ['./tickets/ui.tsx', './studio/ui.tsx'],
  mcpServers: ['sentry'],
})
