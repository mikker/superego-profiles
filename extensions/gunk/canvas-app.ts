// Self-contained multiplayer Canvas review board HTML app, pushed to Gunk as `index.html` by `gunk.shareCanvas`.
// Uses relative image paths (`./frames/<id>.<ext>`) and `/_sdk.js` (`gunk.data` + `gunk.presence`).
// Guests can click any frame to drop a numbered pin note, drag to draw an ellipse, vote/pick on frames, see live
// cursors/presence, and submit feedback — which writes to `/guestMarks` and `/submitted` so Superego's daemon can
// sync marks back into the local Canvas (`canvas.mark`) and wake the agent.

export const CANVAS_BOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Gunk Canvas</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: light-dark(#f4f3ee, #131312);
      --dot: light-dark(rgba(0,0,0,0.08), rgba(255,255,255,0.08));
      --surface: light-dark(#ffffff, #1d1d1b);
      --border: light-dark(#dfddd5, #2f2f2b);
      --text: light-dark(#1a1a18, #f2f1ec);
      --muted: light-dark(#6c6a63, #9c9a92);
      --accent: light-dark(#2563eb, #60a5fa);
      --pin: light-dark(#dc2626, #f87171);
      --ok: light-dark(#15803d, #4ade80);
      --warn: light-dark(#b45309, #fbbf24);
      --shadow: light-dark(0 6px 24px rgba(0,0,0,0.08), 0 8px 28px rgba(0,0,0,0.45));
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; font: 13.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: var(--text); background: var(--bg); }
    body { display: flex; flex-direction: column; overflow: hidden; }

    .topbar {
      flex: none;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 8px 14px;
      background: var(--surface); border-bottom: 1px solid var(--border);
      z-index: 20;
    }
    .topbar__left, .topbar__right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .title { font-weight: 600; font-size: 14px; }
    .pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border);
      font-size: 11.5px; color: var(--muted); background: var(--bg);
    }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
    .dot.connected { background: var(--ok); }
    .dot.connecting, .dot.reconnecting { background: var(--warn); }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
    .seg button {
      border: 0; border-right: 1px solid var(--border); border-radius: 0; padding: 5px 10px;
      background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    }
    .seg button:last-child { border-right: 0; }
    .seg button.active { background: var(--accent); color: #fff; font-weight: 500; }
    .name-input {
      width: 120px; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border);
      background: var(--bg); color: var(--text); font: inherit; font-size: 12px;
    }
    .btn {
      padding: 5px 11px; border-radius: 7px; border: 1px solid var(--border);
      background: var(--surface); color: var(--text); font: inherit; font-size: 12px; cursor: pointer;
    }
    .btn:hover { border-color: var(--accent); }
    .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
    .btn:disabled { opacity: 0.45; cursor: default; }

    .workspace {
      flex: 1 1 auto; min-height: 0; overflow: auto;
      background-image: radial-gradient(var(--dot) 1px, transparent 1px);
      background-size: 20px 20px;
      padding: 24px 28px 80px;
    }
    .rounds { display: flex; flex-direction: column; gap: 32px; max-width: 1600px; margin: 0 auto; }
    .round { display: flex; flex-direction: column; gap: 12px; }
    .round__head { display: flex; align-items: baseline; gap: 10px; }
    .round__label { font-weight: 600; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .round__kind { font-size: 13px; color: var(--text); }
    .ask-card, .note-card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      padding: 12px 14px; max-width: 720px; box-shadow: var(--shadow); white-space: pre-wrap;
    }
    .ask-card { border-left: 3px solid var(--accent); }

    .frames { display: flex; flex-wrap: wrap; gap: 20px; align-items: flex-start; }
    .frame {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      box-shadow: var(--shadow); overflow: hidden;
      width: min(560px, 100%);
      display: flex; flex-direction: column;
    }
    .frame.is-chosen { border-color: var(--ok); }
    .frame__head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 11px; border-bottom: 1px solid var(--border); font-size: 12.5px;
    }
    .frame__title { display: flex; align-items: center; gap: 7px; font-weight: 600; min-width: 0; }
    .frame__letter {
      display: inline-flex; align-items: center; justify-content: center;
      width: 20px; height: 20px; border-radius: 5px; background: var(--bg); border: 1px solid var(--border);
      font-size: 11px; font-weight: 700; flex: none;
    }
    .frame__actions { display: flex; align-items: center; gap: 6px; }
    .vote-btn {
      padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--bg); color: var(--muted); font: inherit; font-size: 11.5px; cursor: pointer;
    }
    .vote-btn.active { border-color: var(--accent); color: var(--accent); font-weight: 600; }

    .stage {
      position: relative; width: 100%; background: var(--bg);
      user-select: none; touch-action: none;
    }
    .stage.mode-pin, .stage.mode-ellipse { cursor: crosshair; }
    .stage img { display: block; width: 100%; height: auto; pointer-events: none; }
    .stage__empty { padding: 48px 16px; text-align: center; color: var(--muted); font-size: 12.5px; }
    .overlay {
      position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none;
    }
    .pin {
      position: absolute; transform: translate(-50%, -50%);
      width: 22px; height: 22px; border-radius: 50%;
      background: var(--pin); color: #fff; font-size: 11px; font-weight: 700;
      display: flex; align-items: center; justify-content: center;
      border: 2px solid #fff; box-shadow: 0 2px 6px rgba(0,0,0,0.35);
      cursor: pointer; z-index: 5;
    }
    .pin.is-guest { background: var(--accent); }
    .pin.is-resolved { opacity: 0.45; }

    .marks-list {
      border-top: 1px solid var(--border); padding: 8px 11px;
      display: flex; flex-direction: column; gap: 6px; font-size: 12.5px;
      background: color-mix(in srgb, var(--bg) 55%, var(--surface));
    }
    .mark-row { display: flex; align-items: flex-start; gap: 8px; }
    .mark-row__num {
      flex: none; width: 18px; height: 18px; border-radius: 50%;
      background: var(--pin); color: #fff; font-size: 10.5px; font-weight: 700;
      display: inline-flex; align-items: center; justify-content: center; margin-top: 1px;
    }
    .mark-row__num.is-guest { background: var(--accent); }
    .mark-row__body { flex: 1 1 auto; min-width: 0; }
    .mark-row__author { font-weight: 600; margin-right: 5px; }
    .mark-row__del {
      border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 12px; padding: 0 4px;
    }
    .mark-row__del:hover { color: var(--pin); }

    .popover {
      position: fixed; z-index: 50; width: 260px;
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      box-shadow: var(--shadow); padding: 10px; display: flex; flex-direction: column; gap: 8px;
    }
    .popover textarea {
      width: 100%; min-height: 64px; padding: 7px 8px; border-radius: 6px;
      border: 1px solid var(--border); background: var(--bg); color: var(--text); font: inherit; font-size: 12.5px;
    }
    .popover__actions { display: flex; justify-content: flex-end; gap: 6px; }

    .readonly-banner {
      background: color-mix(in srgb, var(--warn) 12%, var(--surface));
      border-bottom: 1px solid var(--border); padding: 6px 14px; font-size: 12px; color: var(--muted);
    }
    .toast {
      position: fixed; bottom: 16px; right: 16px; z-index: 60;
      background: var(--surface); border: 1px solid var(--accent); border-radius: 8px;
      padding: 8px 12px; box-shadow: var(--shadow); font-size: 12.5px;
    }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar__left">
      <span class="title" id="board-title">Canvas Review</span>
      <span class="pill"><span id="dot" class="dot"></span><span id="status">connecting…</span></span>
      <span class="pill" id="peers-pill">1 here</span>
    </div>
    <div class="topbar__right">
      <input id="author-name" class="name-input" placeholder="Your name…" />
      <div class="seg" role="group" aria-label="Tool">
        <button id="tool-pin" class="active" type="button">Pin note</button>
        <button id="tool-ellipse" type="button">Circle</button>
        <button id="tool-view" type="button">View</button>
      </div>
      <button id="send-btn" class="btn primary" type="button">Send feedback</button>
    </div>
  </div>
  <div id="ro-banner" class="readonly-banner" style="display:none">
    Read-only link: you can view all frames and marks. Ask for the edit link to add notes or vote.
  </div>

  <div class="workspace">
    <div id="rounds" class="rounds"></div>
  </div>

  <div id="popover" class="popover" style="display:none">
    <textarea id="pop-text" placeholder="Leave a note on this spot…"></textarea>
    <div class="popover__actions">
      <button id="pop-cancel" class="btn" type="button">Cancel</button>
      <button id="pop-save" class="btn primary" type="button">Add mark</button>
    </div>
  </div>
  <div id="toast" class="toast" style="display:none"></div>

  <script src="/_sdk.js"></script>
  <script>
    const titleEl = document.getElementById('board-title');
    const dotEl = document.getElementById('dot');
    const statusEl = document.getElementById('status');
    const peersEl = document.getElementById('peers-pill');
    const nameEl = document.getElementById('author-name');
    const roEl = document.getElementById('ro-banner');
    const roundsEl = document.getElementById('rounds');
    const sendBtn = document.getElementById('send-btn');
    const popEl = document.getElementById('popover');
    const popText = document.getElementById('pop-text');
    const popCancel = document.getElementById('pop-cancel');
    const popSave = document.getElementById('pop-save');
    const toastEl = document.getElementById('toast');

    const toolBtns = {
      pin: document.getElementById('tool-pin'),
      ellipse: document.getElementById('tool-ellipse'),
      view: document.getElementById('tool-view'),
    };

    let tool = 'pin';
    let state = { title: 'Canvas Review', rounds: [], baseMarks: [], guestMarks: {}, votes: {}, submitted: null };
    let pendingDraft = null; // { frameId, shape }
    let drag = null; // { frameId, stage, svg, x0, y0, x1, y1 }
    let toastTimer = null;

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.style.display = 'block';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 2400);
    }

    function canWrite() {
      return gunk.role === 'owner' || gunk.role === 'edit';
    }

    function setTool(next) {
      tool = next;
      for (const [k, btn] of Object.entries(toolBtns)) btn.classList.toggle('active', k === next);
      render();
    }
    toolBtns.pin.onclick = () => setTool('pin');
    toolBtns.ellipse.onclick = () => setTool('ellipse');
    toolBtns.view.onclick = () => setTool('view');

    function authorName() {
      return nameEl.value.trim() || (gunk.role === 'owner' ? 'Owner' : 'Guest');
    }

    nameEl.addEventListener('change', () => {
      if (canWrite()) gunk.presence.set({ name: authorName() }).catch(() => {});
    });

    function openPopover(clientX, clientY, draft) {
      pendingDraft = draft;
      popText.value = '';
      const x = Math.min(window.innerWidth - 276, Math.max(12, clientX + 10));
      const y = Math.min(window.innerHeight - 150, Math.max(54, clientY + 10));
      popEl.style.left = x + 'px';
      popEl.style.top = y + 'px';
      popEl.style.display = 'flex';
      popText.focus();
    }

    function closePopover() {
      pendingDraft = null;
      popEl.style.display = 'none';
    }

    popCancel.onclick = closePopover;
    popSave.onclick = async () => {
      if (!pendingDraft) return;
      const draft = pendingDraft;
      const text = popText.value.trim();
      closePopover();
      const id = 'gm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      const entry = {
        id,
        on: draft.frameId,
        shape: draft.shape,
        text,
        author: authorName(),
        at: new Date().toISOString(),
      };
      try {
        await gunk.data.set('/guestMarks/' + id, entry);
        showToast('Mark added');
      } catch (e) {
        showToast('Could not save mark: ' + (e.message || e.code));
      }
    };

    popText.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') popSave.click();
      if (e.key === 'Escape') closePopover();
    });

    sendBtn.onclick = async () => {
      if (!canWrite()) return;
      sendBtn.disabled = true;
      try {
        const marks = Object.values(state.guestMarks || {});
        await gunk.data.set('/submitted', {
          at: new Date().toISOString(),
          by: authorName(),
          markCount: marks.length,
        });
        showToast('Sent feedback to agent');
      } catch (e) {
        showToast('Submit failed: ' + (e.message || e.code));
      } finally {
        sendBtn.disabled = false;
      }
    };

    function allMarksFor(frameId) {
      const base = (state.baseMarks || []).filter((m) => m.on === frameId).map((m) => ({ ...m, isGuest: false }));
      const guest = Object.values(state.guestMarks || {})
        .filter((m) => m && m.on === frameId)
        .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
        .map((m) => ({ ...m, isGuest: true }));
      return [...base, ...guest];
    }

    function render() {
      titleEl.textContent = state.title || 'Canvas Review';
      document.title = state.title || 'Canvas Review';
      const writable = canWrite();
      roEl.style.display = gunk.role === 'view' ? 'block' : 'none';
      sendBtn.disabled = !writable;

      roundsEl.innerHTML = '';
      const rounds = Array.isArray(state.rounds) ? state.rounds : [];
      if (!rounds.length) {
        roundsEl.innerHTML = '<div class="ask-card">No rounds exported yet.</div>';
        return;
      }

      for (const round of rounds) {
        const sec = document.createElement('section');
        sec.className = 'round';
        const head = document.createElement('div');
        head.className = 'round__head';
        head.innerHTML = '<span class="round__label">' + (round.n === 0 ? 'Brief' : 'Round ' + round.n) + '</span>' +
          '<span class="round__kind"></span>';
        head.querySelector('.round__kind').textContent = round.kind || '';
        sec.appendChild(head);

        if (round.ask) {
          const ask = document.createElement('div');
          ask.className = 'ask-card';
          ask.textContent = round.ask;
          sec.appendChild(ask);
        }

        for (const card of round.cards || []) {
          const el = document.createElement('div');
          el.className = 'note-card';
          el.textContent = card.text || '';
          sec.appendChild(el);
        }

        if ((round.frames || []).length) {
          const grid = document.createElement('div');
          grid.className = 'frames';
          for (const frame of round.frames) {
            grid.appendChild(renderFrame(frame, writable));
          }
          sec.appendChild(grid);
        }
        roundsEl.appendChild(sec);
      }
    }

    function renderFrame(frame, writable) {
      const card = document.createElement('article');
      card.className = 'frame' + (frame.pick === 'chosen' ? ' is-chosen' : '');

      const head = document.createElement('div');
      head.className = 'frame__head';

      const title = document.createElement('div');
      title.className = 'frame__title';
      const letter = document.createElement('span');
      letter.className = 'frame__letter';
      letter.textContent = frame.letter || frame.id;
      const name = document.createElement('span');
      name.textContent = frame.label || frame.id;
      title.append(letter, name);

      const actions = document.createElement('div');
      actions.className = 'frame__actions';
      const frameVotes = (state.votes && state.votes[frame.id]) || {};
      const voters = Object.keys(frameVotes).filter((k) => frameVotes[k]);
      const me = authorName();
      const voted = Boolean(frameVotes[me]);
      const voteBtn = document.createElement('button');
      voteBtn.type = 'button';
      voteBtn.className = 'vote-btn' + (voted ? ' active' : '');
      voteBtn.textContent = '★ ' + voters.length;
      voteBtn.title = voters.length ? 'Voted by: ' + voters.join(', ') : 'Vote for this frame';
      voteBtn.disabled = !writable;
      voteBtn.onclick = () => {
        if (!writable) return;
        gunk.data.merge('/votes/' + frame.id, { [me]: voted ? null : true });
      };
      actions.appendChild(voteBtn);
      head.append(title, actions);
      card.appendChild(head);

      const stage = document.createElement('div');
      stage.className = 'stage' + (writable && tool !== 'view' ? ' mode-' + tool : '');

      if (frame.file) {
        const img = document.createElement('img');
        img.src = './' + frame.file;
        img.alt = frame.label || frame.id;
        stage.appendChild(img);
      } else {
        const empty = document.createElement('div');
        empty.className = 'stage__empty';
        empty.textContent = frame.error || 'No snapshot';
        stage.appendChild(empty);
      }

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'overlay');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('preserveAspectRatio', 'none');
      stage.appendChild(svg);

      const marks = allMarksFor(frame.id);
      marks.forEach((m, idx) => {
        const num = idx + 1;
        const shape = m.shape || { kind: 'note', x: 0.5, y: 0.5 };
        if (shape.kind === 'ellipse') {
          const el = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
          el.setAttribute('cx', String((shape.x + shape.w / 2) * 100));
          el.setAttribute('cy', String((shape.y + shape.h / 2) * 100));
          el.setAttribute('rx', String(Math.max(1, (shape.w / 2) * 100)));
          el.setAttribute('ry', String(Math.max(1, (shape.h / 2) * 100)));
          el.setAttribute('fill', 'none');
          el.setAttribute('stroke', m.isGuest ? '#2563eb' : '#dc2626');
          el.setAttribute('stroke-width', '0.8');
          svg.appendChild(el);
        }
        const px = shape.kind === 'ellipse' ? shape.x : (shape.x ?? 0.5);
        const py = shape.kind === 'ellipse' ? shape.y : (shape.y ?? 0.5);
        const pin = document.createElement('div');
        pin.className = 'pin' + (m.isGuest ? ' is-guest' : '') + (m.status === 'resolved' ? ' is-resolved' : '');
        pin.style.left = (px * 100) + '%';
        pin.style.top = (py * 100) + '%';
        pin.textContent = String(num);
        pin.title = (m.author ? m.author + ': ' : '') + (m.text || '(no note)');
        stage.appendChild(pin);
      });

      if (writable && tool === 'pin') {
        stage.onclick = (ev) => {
          if (ev.target.classList && ev.target.classList.contains('pin')) return;
          const rect = stage.getBoundingClientRect();
          const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
          openPopover(ev.clientX, ev.clientY, { frameId: frame.id, shape: { kind: 'note', x, y } });
        };
      } else if (writable && tool === 'ellipse') {
        stage.onpointerdown = (ev) => {
          const rect = stage.getBoundingClientRect();
          const x0 = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const y0 = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
          const preview = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
          preview.setAttribute('fill', 'rgba(37,99,235,0.12)');
          preview.setAttribute('stroke', '#2563eb');
          preview.setAttribute('stroke-width', '0.8');
          svg.appendChild(preview);
          drag = { frameId: frame.id, rect, x0, y0, x1: x0, y1: y0, preview };
          stage.setPointerCapture(ev.pointerId);
        };
        stage.onpointermove = (ev) => {
          if (!drag || drag.frameId !== frame.id) return;
          drag.x1 = Math.max(0, Math.min(1, (ev.clientX - drag.rect.left) / drag.rect.width));
          drag.y1 = Math.max(0, Math.min(1, (ev.clientY - drag.rect.top) / drag.rect.height));
          const x = Math.min(drag.x0, drag.x1), y = Math.min(drag.y0, drag.y1);
          const w = Math.abs(drag.x1 - drag.x0), h = Math.abs(drag.y1 - drag.y0);
          drag.preview.setAttribute('cx', String((x + w / 2) * 100));
          drag.preview.setAttribute('cy', String((y + h / 2) * 100));
          drag.preview.setAttribute('rx', String((w / 2) * 100));
          drag.preview.setAttribute('ry', String((h / 2) * 100));
        };
        stage.onpointerup = (ev) => {
          if (!drag || drag.frameId !== frame.id) return;
          const d = drag;
          drag = null;
          d.preview.remove();
          const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
          const w = Math.max(0.03, Math.abs(d.x1 - d.x0)), h = Math.max(0.03, Math.abs(d.y1 - d.y0));
          openPopover(ev.clientX, ev.clientY, { frameId: frame.id, shape: { kind: 'ellipse', x, y, w, h } });
        };
      }

      card.appendChild(stage);

      if (marks.length) {
        const list = document.createElement('div');
        list.className = 'marks-list';
        marks.forEach((m, idx) => {
          const row = document.createElement('div');
          row.className = 'mark-row';
          const badge = document.createElement('span');
          badge.className = 'mark-row__num' + (m.isGuest ? ' is-guest' : '');
          badge.textContent = String(idx + 1);
          const body = document.createElement('div');
          body.className = 'mark-row__body';
          const author = document.createElement('span');
          author.className = 'mark-row__author';
          author.textContent = m.author || (m.isGuest ? 'Guest' : 'Local');
          const txt = document.createElement('span');
          txt.textContent = m.text || (m.shape && m.shape.kind === 'ellipse' ? '(circled area)' : '(pin)');
          body.append(author, txt);
          row.append(badge, body);
          if (writable && m.isGuest) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'mark-row__del';
            del.textContent = '×';
            del.title = 'Remove mark';
            del.onclick = () => gunk.data.del('/guestMarks/' + m.id);
            row.appendChild(del);
          }
          list.appendChild(row);
        });
        card.appendChild(list);
      }

      return card;
    }

    function updateStatus(s) {
      statusEl.textContent = s || 'connecting…';
      dotEl.className = 'dot ' + (s || '');
    }

    gunk.on('status', (s) => {
      updateStatus(s);
      if (s === 'connected' && canWrite()) {
        gunk.presence.set({ name: authorName() }).catch(() => {});
      }
      render();
    });
    updateStatus(gunk.status);

    gunk.presence.subscribe((peers) => {
      const list = Array.isArray(peers) ? peers : [];
      const names = list.map((p) => (p.state && p.state.name) || p.actor).filter(Boolean);
      peersEl.textContent = list.length + ' here';
      peersEl.title = names.join(', ');
    });

    gunk.data.subscribe((data) => {
      if (data && typeof data === 'object') {
        state = Object.assign({ title: 'Canvas Review', rounds: [], baseMarks: [], guestMarks: {}, votes: {}, submitted: null }, data);
      }
      render();
    });
  </script>
</body>
</html>
`
