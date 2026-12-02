# studio

A spike of an iteration canvas: the agent puts a design's story on it, round by round, and the user marks it up and
sends the marks back as one message.

- **Pane** (*Iteration canvas*, in the pane menu; opened by the agent's first `studio_add`): an infinite canvas. Drag
  the background or use the wheel to pan; pinch or ⌘-wheel to zoom about the pointer; Fit, −, + and a minimap in the
  corner; a round navigator at the right edge. The story runs top to bottom: the **brief** (the ask as a sticky note,
  the agent's read beside it), then each **round** (its number, kind and time, the agent's cards, and a row of
  **frames**). Curves run from what a round builds on (the frames it names, else the round before's chosen frames, else
  its card) to its frames. A chosen frame has an orange edge; a dropped one fades.
- **Frames** show their snapshot. Over a frame: Snapshot, Live (the page itself, in a web view laid out at the frame's
  viewport and scaled down; one frame at a time), Open in web pane, and capture again.
- **Marks**: the toolbar (V select, H hand, N sticky note, P pen, O ellipse; space pans). An ellipse or a stroke goes
  on the frame it's drawn over (or the nearest); a note goes on a frame or beside one. Each is kept in fractions of its
  frame. Pending marks are numbered as the message will number them; Delete removes a selected one; double-click a
  pending note to edit it.
- **Send to thread** (the pill at the top left, "N to send"): a preview of exactly what the agent reads, as words and as
  the payload (JSON), then one message from Studio (`threads.send`): the words, the picture attached (each marked
  frame's snapshot with its marks drawn on and numbered, `marks-round-N.png`), and the payload as what the agent alone
  is told (`context`: not shown in the message). The message asks for a new round with `studio_add` and each mark
  resolved with `studio_resolve`.
- **Agent tools**: `studio_add` (a title, the brief, a new round with its card and what it builds on, a card for the
  latest round, frames by URL and viewport, frames chosen or dropped; it answers once the frames are captured),
  `studio_resolve` (a mark, with a line of what became of it, shown under the mark), `studio_read` (the canvas in
  words). A prompt section says when to use them.

## Where things are

The canvas is the thread's (`superego.state`, so it persists, forks and archives with it), published as the scoped live
value `studio.canvas`. Snapshots are PNGs in the extension's folder (`~/.superego/extensions/studio/snapshots/<thread>/`),
read by the pane through `studio.snapshot`. Layout isn't stored: `layout.ts` works it out from the canvas (and the
cards' measured heights), so the pane, the minimap and the picture agree.

**Capture** is Superego's (`superego.pages.capture`, extension API 5.49): the user's app loads each frame's URL on a page
of its own at the frame's viewport and scheme, under the thread's page rules (local pages, and sites the user let the
agent use), and gives back a PNG. With no app open, a frame says so ("No Superego app is open…") and can be captured
again from the canvas.

**Colours** are the theme's: the canvas is a well (`--superego-surface`), cards and frames are raised off it, marks and chosen frames take the accent, and sticky notes take the hue of the theme's yellow (`--superego-machine-7`). The picture a send attaches keeps fixed colours, as it's for the agent.

**The picture** is drawn in the window (a 2D canvas): the daemon has none. Where the window can't draw one, the message
goes without it and says nothing of one.

## Actions and methods

| | |
|---|---|
| `studio.mark` | `{ thread, frame, shape, text? }` → `{ id }`: a pending mark. `shape`: `{ kind: 'ellipse', x, y, w, h }`, `{ kind: 'pen', points }` or `{ kind: 'note', x, y }`, in fractions of the frame |
| `studio.editMark`, `studio.unmark` | change a mark's text or shape; remove a pending one |
| `studio.send` | `{ thread, attachments? }`: send the pending marks, with the picture the pane drew (a PNG) |
| `studio.recapture` | `{ thread, frame }`: capture a frame again |
| `studio.open` | open the pane beside the thread |
| `studio.outbox` | method: what a send would say (`{ marks, text, payload }`), or null |
| `studio.snapshot` | method: a frame's snapshot, base64 |

## Files

`daemon.ts` (state, capturing, tools, actions), `shared.ts` (the canvas's shape,
and the words a send says), `layout.ts` (where everything goes), `compose.ts` (the picture), `ui.tsx` (the pane). Tests: `studio.test.ts` (the words; the daemon with an app taking stills, `testDaemon({ pages })`: the agent's
rounds, marks, the send with its picture and payload, the agent's answer, a page that doesn't load) and `ui.test.tsx` (the pane drawn
over a real daemon, the send dialog's preview, the message as Studio's, its payload unshown).

The `chief-of-staff` profile has studio too, as it has run and tickets: `../default/studio/daemon.ts`, and its UI
through `chief-of-staff/studio`, a symlink to this folder.

## Not yet

Synthesis and Prototype tabs; a Light/Dark switch of the canvas's own (it follows the app's); moving or resizing marks;
a note on an ellipse; marks on a live frame; comparing two frames; recapturing a round at once; pruning snapshots of
archived threads.
