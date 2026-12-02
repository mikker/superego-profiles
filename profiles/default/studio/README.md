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
  the payload (JSON), then one message: the words in the user's bubble, the picture attached (each marked frame's
  snapshot with its marks drawn on and numbered, `marks-round-N.png`), and the payload given to the agent after the
  words (`beforeSend`), shown under the bubble as a chip. The message asks for a new round with `studio_add` and each
  mark resolved with `studio_resolve`.
- **Agent tools**: `studio_add` (a title, the brief, a new round with its card and what it builds on, a card for the
  latest round, frames by URL and viewport, frames chosen or dropped; it answers once the frames are captured),
  `studio_resolve` (a mark, with a line of what became of it, shown under the mark), `studio_read` (the canvas in
  words). A prompt section says when to use them.

## Where things are

The canvas is the thread's (`superego.state`, so it persists, forks and archives with it), published as the scoped live
value `studio.canvas`. Snapshots are PNGs in the extension's folder (`~/.superego/extensions/studio/snapshots/<thread>/`),
read by the pane through `studio.snapshot`. Layout isn't stored: `layout.ts` works it out from the canvas (and the
cards' measured heights), so the pane, the minimap and the picture agree.

**Capture** is headless Chrome (or Chromium, Brave, Edge; `STUDIO_CHROME` names another) run once per frame with
`--screenshot` at the frame's viewport, `--force-dark-mode` for a dark one, in a throwaway profile folder, three at a
time. An http(s) URL that nothing answers is said so, rather than captured as Chrome's error page.

**The picture** is drawn in the window (a 2D canvas): the daemon has none. Where the window can't draw one, the message
goes without it and says nothing of one.

## Actions and methods

| | |
|---|---|
| `studio.mark` | `{ thread, frame, shape, text? }` → `{ id }`: a pending mark. `shape`: `{ kind: 'ellipse', x, y, w, h }`, `{ kind: 'pen', points }` or `{ kind: 'note', x, y }`, in fractions of the frame |
| `studio.editMark`, `studio.unmark` | change a mark's text or shape; remove a pending one |
| `studio.send` | `{ thread, picture? }`: send the pending marks (`picture`: an id `studio.stage` gave) |
| `studio.recapture` | `{ thread, frame }`: capture a frame again |
| `studio.open` | open the pane beside the thread |
| `studio.outbox` | method: what a send would say (`{ marks, text, payload }`), or null |
| `studio.stage` | method: keep a picture (base64 PNG) for the next send, out of the action log |
| `studio.snapshot` | method: a frame's snapshot, base64 |

## Files

`daemon.ts` (state, capture queue, tools, actions), `capture.ts` (headless Chrome), `shared.ts` (the canvas's shape,
and the words a send says), `layout.ts` (where everything goes), `compose.ts` (the picture), `ui.tsx` (the pane and the
payload chip). Tests: `studio.test.ts` (the words; the daemon with a stand-in browser: the agent's rounds, marks, the
send with its picture and payload, the agent's answer, a page that doesn't answer) and `ui.test.tsx` (the pane drawn
over a real daemon, the send dialog's preview, the message and its chip).

The `chief-of-staff` profile has studio too, as it has run and tickets: `../default/studio/daemon.ts`, and its UI
through `chief-of-staff/studio`, a symlink to this folder.

## Not yet

Synthesis and Prototype tabs; a Light/Dark switch of the canvas's own (it follows the app's); moving or resizing marks;
a note on an ellipse; marks on a live frame; comparing two frames; recapturing a round at once; pruning snapshots of
archived threads.
