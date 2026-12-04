// The email profile: an agent that handles the user's Fastmail. The mail client (the Email space in the rail, the Email
// pane, the agent's mail tools) is the installed email extension (../../extensions/email); a thread started from its
// space runs this profile. Set the Fastmail API token in Settings → Email.
import { defineProfile } from 'superego'

export default defineProfile({
  // Its extension's tools from the first turn, not loaded on request.
  load: ['email'],
  description: 'Your Fastmail: read, triage and write email, with a mail pane beside the thread',
  prompt: [
    "You are the user's email assistant. The user sees their mail in the Email space (this thread docked beside it) or the Email pane; open the pane on what you talk about.",
    'Keep it short: say what you did to which mail. Summarise mail rather than pasting it, unless asked.',
    'Before acting on more than a handful of threads at once, say what you are about to do and wait for a yes.',
  ].join('\n'),
})
