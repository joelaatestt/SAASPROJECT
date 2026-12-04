const express = require("express");
const http    = require("http");
const { WebSocketServer } = require("ws");
const { v4: uuidv4 }      = require("uuid");

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });

app.use(express.static("public"));

// userId → { ws, meta: { page, title, ip, joined } }
const users   = new Map();
const admins  = new Set();
// userId → [{ sender, message, ts }]
const history = new Map();

function getIP(req) {
  return (
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown"
  );
}

wss.on("connection", (ws, req) => {
  const url    = new URL(req.url, `http://${req.headers.host}`);
  const role   = url.searchParams.get("role");
  const paramId = url.searchParams.get("userId");
  const userId  = paramId || uuidv4();
  ws.id   = userId;
  ws.role = role || "user";

  console.log(`[${role || "user"}] connected:`, userId);

  // ══════════════════════════════════════ ADMIN ═══════════════════════════════
  if (role === "admin") {
    admins.add(ws);
    ws.send(JSON.stringify({ type: "admin_ready" }));

    // Send current user list immediately
    broadcastUsers();

    ws.on("message", (raw) => {
      let data;
      try { data = JSON.parse(raw); } catch { return; }

      // ── Plain chat message ─────────────────────────────────────────────────
      if (data.type === "admin_message") {
        const user = users.get(data.roomId);
        if (!user) { ws.send(JSON.stringify({ type: "error", msg: "user_not_found" })); return; }

        if (user.ws.readyState === 1) {
          user.ws.send(JSON.stringify({ type: "admin_message", message: data.message }));
        }

        if (!history.has(data.roomId)) history.set(data.roomId, []);
        history.get(data.roomId).push({ sender: "admin", message: data.message, ts: Date.now() });

        // Echo back to ALL admins so other admin tabs stay in sync
        admins.forEach(a => {
          if (a !== ws && a.readyState === 1) {
            a.send(JSON.stringify({ type: "admin_echo", roomId: data.roomId, message: data.message }));
          }
        });
      }

      // ── Structured command ─────────────────────────────────────────────────
      if (data.type === "admin_command") {
        const user = users.get(data.roomId);
        if (!user) { ws.send(JSON.stringify({ type: "error", msg: "user_not_found" })); return; }

        if (user.ws.readyState === 1) {
          user.ws.send(JSON.stringify({
            type:    "admin_command",
            action:  data.action,
            payload: data.payload || {}
          }));
        }
        console.log(`[CMD] ${data.action} → ${data.roomId}`);
      }

      // ── Admin requests chat history for a room ─────────────────────────────
      if (data.type === "admin_get_history") {
        const msgs = history.get(data.roomId) || [];
        ws.send(JSON.stringify({ type: "room_history", roomId: data.roomId, messages: msgs }));
      }
    });

    ws.on("close", () => admins.delete(ws));
    return;
  }

  // ══════════════════════════════════════ USER ════════════════════════════════
  users.set(userId, {
    ws,
    meta: {
      page:   "—",
      title:  "—",
      ip:     getIP(req),
      joined: Date.now()
    }
  });

  ws.send(JSON.stringify({ type: "init", userId }));
  broadcastUsers();

  ws.on("message", (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    // ── User sends page metadata ───────────────────────────────────────────
    if (data.type === "user_info") {
      const entry = users.get(userId);
      if (entry) {
        entry.meta.page  = data.page  || "—";
        entry.meta.title = data.title || "—";
      }
      broadcastUsers();
      return;
    }

    // ── User requests their own history ───────────────────────────────────
    if (data.type === "load_history") {
      const msgs = history.get(userId) || [];
      ws.send(JSON.stringify({ type: "history", messages: msgs }));
      return;
    }

    // ── User sends chat message ────────────────────────────────────────────
    if (data.type === "user_message") {
      admins.forEach(a => {
        if (a.readyState === 1) {
          a.send(JSON.stringify({
            type:    "new_message",
            roomId:  userId,
            message: data.message,
            ts:      Date.now()
          }));
        }
      });

      if (!history.has(userId)) history.set(userId, []);
      history.get(userId).push({ sender: "user", message: data.message, ts: Date.now() });
    }
  });

  ws.on("close", () => {
    users.delete(userId);
    broadcastUsers();
  });
});

function broadcastUsers() {
  const list = Array.from(users.entries()).map(([id, u]) => ({
    id,
    page:   u.meta.page,
    title:  u.meta.title,
    ip:     u.meta.ip,
    joined: u.meta.joined
  }));

  admins.forEach(a => {
    if (a.readyState === 1) {
      a.send(JSON.stringify({ type: "users", users: list }));
    }
  });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Server running on port ${PORT}`);
});
