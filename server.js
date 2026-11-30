const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");

const app = express();
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const UPLOAD_DIR = path.join(PUBLIC_DIR, "uploads");
const DATA_FILE = path.join(ROOT, "data.json");
const SETTINGS_FILE = path.join(ROOT, "settings.json");
const PORT = process.env.PORT || 3000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, "[]");
if (!fs.existsSync(SETTINGS_FILE)) fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ token: "", chatId: "" }, null, 2));

app.use(express.json({ limit: "2mb" }));
app.use(express.static(PUBLIC_DIR));
app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return fallback; }
}
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function getPosts() { return readJson(DATA_FILE, []); }
function getSettings() { return readJson(SETTINGS_FILE, { token: "", chatId: "" }); }
function apiUrl(token, method) { return `https://api.telegram.org/bot${token}/${method}`; }

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter(req, file, callback) {
    const ext = path.extname(file.originalname).toLowerCase();
    const accepted = file.mimetype.startsWith("image/") ||
      file.mimetype.startsWith("video/") ||
      [".gif", ".mp4", ".mov", ".webm"].includes(ext);
    callback(accepted ? null : new Error("Only photo, GIF and video files are allowed."), accepted);
  }
});

app.get("/api/posts", (req, res) => res.json(getPosts()));
app.get("/api/status", (req, res) => {
  const s = getSettings();
  res.json({
    configured: Boolean(s.token && s.chatId),
    reactionEnabled: Boolean(s.reactionEnabled),
    reactionEmojis: s.reactionEmojis || ["👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"]
  });
});

// Verify the bot token and remove any webhook so getUpdates polling can work.
app.post("/api/settings", async (req, res) => {
  const { token = "", chatId = "" } = req.body || {};
  if (!String(token).trim() || !String(chatId).trim()) {
    return res.status(400).json({ error: "Enter both Bot Token and Channel ID." });
  }
  try {
    const cleanToken = String(token).trim();
    const meResponse = await fetch(apiUrl(cleanToken, "getMe"));
    const me = await meResponse.json();
    if (!me.ok) return res.status(400).json({ error: me.description || "Bot token is invalid." });
    const deleteResponse = await fetch(apiUrl(cleanToken, "deleteWebhook"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ drop_pending_updates: false })
    });
    const deleted = await deleteResponse.json();
    if (!deleted.ok) return res.status(400).json({ error: deleted.description || "Could not disable webhook for polling." });
    const old = getSettings();
    writeJson(SETTINGS_FILE, {
      ...old,
      token: cleanToken,
      chatId: String(chatId).trim(),
      updateOffset: 0
    });
    return res.json({ ok: true, bot: me.result.username });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Could not connect to Telegram." });
  }
});

app.post("/api/reactions", (req, res) => {
  const settings = getSettings();
  if (!settings.token || !settings.chatId) return res.status(400).json({ error: "Save the bot connection first." });
  const enabled = Boolean(req.body?.enabled);
  const raw = String(req.body?.emojis || "");
  const emojis = [...new Set(raw.split(/[\s,]+/).map(x => x.trim()).filter(Boolean))].slice(0, 20);
  if (enabled && !emojis.length) return res.status(400).json({ error: "Enter at least one emoji." });
  settings.reactionEnabled = enabled;
  settings.reactionEmojis = emojis.length ? emojis : ["👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"];
  writeJson(SETTINGS_FILE, settings);
  res.json({ ok: true, enabled, emojis: settings.reactionEmojis });
});

app.post("/api/upload", upload.single("media"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a photo, GIF or video." });
  const ext = path.extname(req.file.originalname).toLowerCase();
  const mime = req.file.mimetype || "";
  let mediaType = "photo";
  if (mime === "image/gif" || ext === ".gif") mediaType = "gif";
  else if (mime.startsWith("video/") || [".mp4", ".mov", ".webm"].includes(ext)) mediaType = "video";
  const extension = ext || (mediaType === "video" ? ".mp4" : mediaType === "gif" ? ".gif" : ".jpg");
  const filename = req.file.filename + extension;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, filename));
  res.json({ media: "/uploads/" + filename, mediaType, originalName: req.file.originalname });
});

function savePost(req, res, id) {
  const all = getPosts();
  const { message = "", media = "", mediaType = "none", scheduledAt = "", repeatDaily = false } = req.body || {};
  const date = new Date(scheduledAt);
  if (!String(message).trim() && !media) return res.status(400).json({ error: "Add a message or media." });
  if (!scheduledAt || Number.isNaN(date.getTime())) return res.status(400).json({ error: "Choose a valid date and time." });
  const index = id ? all.findIndex(post => post.id === id) : -1;
  if (id && index < 0) return res.status(404).json({ error: "Post not found." });
  const ist = new Date(date.getTime() + 330 * 60000);
  const baseTime = String(ist.getUTCHours()).padStart(2, "0") + ":" + String(ist.getUTCMinutes()).padStart(2, "0");
  const post = {
    ...(index >= 0 ? all[index] : {}),
    id: id || (Date.now().toString() + Math.random().toString(16).slice(2, 6)),
    message: String(message), media, mediaType,
    scheduledAt: date.toISOString(), status: "scheduled",
    repeatDaily: Boolean(repeatDaily), baseTime,
    skipDates: index >= 0 ? (all[index].skipDates || []) : []
  };
  if (index >= 0) all[index] = post; else all.push(post);
  writeJson(DATA_FILE, all);
  res.json(post);
}
app.post("/api/posts", (req, res) => savePost(req, res));
app.put("/api/posts/:id", (req, res) => savePost(req, res, req.params.id));

app.post("/api/posts/:id/override", (req, res) => {
  const all = getPosts(), post = all.find(p => p.id === req.params.id);
  const { date = "", time = "" } = req.body || {};
  if (!post || !post.repeatDaily) return res.status(404).json({ error: "Daily repeat post not found." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: "Choose a valid date and time." });
  post.scheduledAt = new Date(`${date}T${time}:00+05:30`).toISOString();
  post.overrideDate = date;
  post.status = "scheduled";
  writeJson(DATA_FILE, all);
  res.json(post);
});
app.post("/api/posts/:id/skip", (req, res) => {
  const all = getPosts(), post = all.find(p => p.id === req.params.id);
  const { date = "" } = req.body || {};
  if (!post || !post.repeatDaily) return res.status(404).json({ error: "Daily repeat post not found." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Choose a valid date." });
  post.skipDates = [...new Set([...(post.skipDates || []), date])];
  writeJson(DATA_FILE, all);
  res.json({ ok: true });
});
app.delete("/api/posts/:id", (req, res) => {
  const all = getPosts();
  const post = all.find(item => item.id === req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });
  writeJson(DATA_FILE, all.filter(item => item.id !== post.id));
  res.json({ ok: true });
});

const reactedIds = new Set();
async function addRandomReaction(message) {
  const settings = getSettings();
  if (!settings.reactionEnabled || !settings.token || !settings.chatId || !message) return;
  if (String(message.chat?.id) !== String(settings.chatId)) return;
  const key = `${message.chat.id}:${message.message_id}`;
  if (reactedIds.has(key)) return;
  reactedIds.add(key);
  const pool = settings.reactionEmojis || ["👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"];
  const emoji = pool[Math.floor(Math.random() * pool.length)];
  try {
    const response = await fetch(apiUrl(settings.token, "setMessageReaction"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: settings.chatId,
        message_id: message.message_id,
        reaction: [{ type: "emoji", emoji }],
        is_big: false
      })
    });
    const result = await response.json();
    if (!result.ok) console.error("Auto reaction failed:", result.description);
    else console.log(`Auto reaction ${emoji} added to message ${message.message_id}`);
  } catch (error) {
    console.error("Auto reaction failed:", error.message);
  }
}

async function sendTelegramPost(post) {
  const settings = getSettings();
  if (!settings.token || !settings.chatId) throw new Error("Bot Token and Channel ID are not configured.");
  let method = "sendMessage";
  let options;
  if (post.media) {
    const relativePath = post.media.replace(/^\/+/, "");
    const filePath = path.resolve(PUBLIC_DIR, relativePath);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) throw new Error("Invalid media path.");
    if (!fs.existsSync(filePath)) throw new Error("Uploaded media file not found. Please upload it again.");
    const ext = path.extname(filePath).toLowerCase();
    const isGif = post.mediaType === "gif" || ext === ".gif";
    const isVideo = post.mediaType === "video" || [".mp4", ".mov", ".webm"].includes(ext);
    method = isGif ? "sendAnimation" : isVideo ? (ext === ".mp4" ? "sendVideo" : "sendDocument") : "sendPhoto";
    const field = isGif ? "animation" : isVideo && method === "sendVideo" ? "video" : isVideo ? "document" : "photo";
    const contentType = isGif ? "image/gif" : ext === ".mov" ? "video/quicktime" : ext === ".webm" ? "video/webm" : isVideo ? "video/mp4" : (ext === ".png" ? "image/png" : "image/jpeg");
    const form = new FormData();
    form.append("chat_id", settings.chatId);
    if (post.message) form.append("caption", post.message);
    form.append(field, new Blob([fs.readFileSync(filePath)], { type: contentType }), path.basename(filePath));
    options = { method: "POST", body: form };
  } else {
    method = "sendMessage";
    options = { method: "POST", body: new URLSearchParams({ chat_id: settings.chatId, text: post.message }) };
  }
  const response = await fetch(apiUrl(settings.token, method), options);
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram send failed.");
  // A bot may not receive its own channel_post through getUpdates, so react directly
  // to the message returned by Telegram when this scheduler sends it.
  if (result.result) await addRandomReaction(result.result);
}

function istDateString(date) { return new Date(date.getTime() + 330 * 60000).toISOString().slice(0, 10); }
function nextDailyDate(time, fromDate) {
  const [hh, mm] = time.split(":").map(Number);
  const shifted = new Date(fromDate.getTime() + 330 * 60000);
  shifted.setUTCHours(0, 0, 0, 0);
  shifted.setUTCDate(shifted.getUTCDate() + 1);
  shifted.setUTCHours(hh, mm, 0, 0);
  return new Date(shifted.getTime() - 330 * 60000).toISOString();
}
let processing = false;
async function checkDuePosts() {
  if (processing) return;
  processing = true;
  try {
    let all = getPosts();
    const now = Date.now();
    for (const post of [...all]) {
      if (post.status !== "scheduled" || new Date(post.scheduledAt).getTime() > now) continue;
      const runDate = istDateString(new Date(post.scheduledAt));
      if ((post.skipDates || []).includes(runDate)) {
        post.scheduledAt = nextDailyDate(post.baseTime, new Date(post.scheduledAt));
        post.status = "scheduled"; post.overrideDate = null;
        writeJson(DATA_FILE, all); continue;
      }
      try {
        await sendTelegramPost(post);
        if (post.repeatDaily) {
          post.scheduledAt = nextDailyDate(post.baseTime, new Date(post.scheduledAt));
          post.status = "scheduled"; post.overrideDate = null; delete post.error;
        } else {
          all = all.filter(item => item.id !== post.id);
        }
        writeJson(DATA_FILE, all);
      } catch (error) {
        post.status = "failed"; post.error = error.message; post.failedAt = new Date().toISOString();
        writeJson(DATA_FILE, all);
      }
    }
  } finally { processing = false; }
}
setInterval(checkDuePosts, 5000);

let updatePolling = false;
async function pollChannelPosts() {
  if (updatePolling) return;
  updatePolling = true;
  try {
    const settings = getSettings();
    if (!settings.token || !settings.chatId || !settings.reactionEnabled) return;
    const response = await fetch(apiUrl(settings.token, "getUpdates"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ offset: Number(settings.updateOffset || 0), timeout: 2, allowed_updates: ["channel_post"] })
    });
    const result = await response.json();
    if (!result.ok) {
      console.error("Telegram getUpdates error:", result.description);
      return;
    }
    for (const update of result.result || []) {
      settings.updateOffset = update.update_id + 1;
      if (update.channel_post) await addRandomReaction(update.channel_post);
      writeJson(SETTINGS_FILE, settings);
    }
  } catch (error) {
    console.error("Telegram update polling error:", error.message);
  } finally { updatePolling = false; }
}
setInterval(pollChannelPosts, 4000);

// Return useful errors for upload and other API requests.
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(400).json({ error: err.message || "Request failed." });
});

app.listen(PORT, () => console.log(`Telegram Daily Scheduler running on port ${PORT}`));
