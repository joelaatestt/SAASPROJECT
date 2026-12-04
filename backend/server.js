const express = require("express");
const http    = require("http");
const { WebSocketServer } = require("ws");
const { v4: uuidv4 }      = require("uuid");

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });

app.use(express.static("public"));

const users    = new Map();   // userId → ws
const admins   = new Set();   // admin ws connections
const history  = new Map();   // userId → [{ sender, message }]

wss.on("connection", (ws, req) => {
    const url  = new URL(req.url, `http://${req.headers.host}`);
    const role = url.searchParams.get("role");

    const paramUserId = url.searchParams.get("userId");
    const userId      = paramUserId || uuidv4();
    ws.id   = userId;
    ws.role = role || "user";

    console.log("Connected:", role, userId);

    // ═══════════════════════════════ ADMIN ═══════════════════════════════════
    if (role === "admin") {
        admins.add(ws);
        ws.send(JSON.stringify({ type: "admin_ready" }));

        ws.on("message", (raw) => {
            let data;
            try { data = JSON.parse(raw); } catch { return; }

            // ── Plain chat message ────────────────────────────────────────────
            if (data.type === "admin_message") {
                console.log("ADMIN → USER:", data.roomId, data.message);

                const user = users.get(data.roomId);
                if (!user) { console.log("❌ USER NOT FOUND:", data.roomId); return; }

                if (user.readyState === 1) {
                    user.send(JSON.stringify({
                        type: "admin_message",
                        message: data.message
                    }));
                }

                // Store in memory
                if (!history.has(data.roomId)) history.set(data.roomId, []);
                history.get(data.roomId).push({ sender: "admin", message: data.message });
            }

            // ── Structured command (balance, overlay, etc.) ───────────────────
            if (data.type === "admin_command") {
                console.log("ADMIN CMD → USER:", data.roomId, data.action);

                const user = users.get(data.roomId);
                if (!user) { console.log("❌ USER NOT FOUND:", data.roomId); return; }

                if (user.readyState === 1) {
                    user.send(JSON.stringify({
                        type:    "admin_command",
                        action:  data.action,
                        payload: data.payload || {}
                    }));
                }
            }
        });

        ws.on("close", () => admins.delete(ws));
        return;
    }

    // ═══════════════════════════════ USER ════════════════════════════════════
    users.set(userId, ws);
    console.log("USER STORED:", userId);

    ws.send(JSON.stringify({ type: "init", userId }));
    broadcastUsers();

    ws.on("message", (raw) => {
        let data;
        try { data = JSON.parse(raw); } catch { return; }

        if (data.type === "load_history") {
            const msgs = history.get(userId) || [];
            ws.send(JSON.stringify({ type: "history", messages: msgs }));
            return;
        }

        if (data.type === "user_message") {
            console.log("USER → ADMIN:", userId, data.message);

            admins.forEach(a => {
                if (a.readyState === 1) {
                    a.send(JSON.stringify({
                        type:    "new_message",
                        roomId:  userId,
                        message: data.message
                    }));
                }
            });

            // Store in memory
            if (!history.has(userId)) history.set(userId, []);
            history.get(userId).push({ sender: "user", message: data.message });
        }
    });

    ws.on("close", () => {
        users.delete(userId);
        broadcastUsers();
    });
});

function broadcastUsers() {
    const list = Array.from(users.keys());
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
