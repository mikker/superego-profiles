// My Lead: Superego's own (`app:lead`: lanes, the board, merging) with my tools on top. Run (the folder's dev command)
// and tickets (the folder's tk tickets) come from the default profile, their daemon halves shared with its threads;
// tickets' UI through ./tickets, a symlink to ../default/tickets (the window loads UI from a profile's own folder or
// the one it extends).
import { defineProfile } from 'superego'

export default defineProfile({
  extends: 'app:lead',
  description: 'Lead, with my tools',
  prompt: `For Paraframe frames, first fetch the guide, HTML and screenshot from http://127.0.0.1:35890 into /tmp.`,
  extensions: ['../default/run/daemon.ts', '../default/tickets/daemon.ts'],
  ui: ['./tickets/ui.tsx'],
  mcpServers: ['sentry'],
})
