const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");

const app = express();
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data.json");
const SETTINGS_FILE = path.join(ROOT, "settings.json");
const UPLOAD_DIR = path.join(ROOT, "public", "uploads");
const PORT = process.env.PORT || 3000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(ROOT, "public")));

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return fallback; }
}
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function getPosts() { return readJson(DATA_FILE, []); }
function getSettings() { return readJson(SETTINGS_FILE, { token: "", chatId: "" }); }

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter(req, file, callback) {
    const accepted = file.mimetype.startsWith("image/") || /\.gif$/i.test(file.originalname);
    callback(accepted ? null : new Error("Please upload an image or GIF file."), accepted);
  }
});

app.get("/api/posts", (req, res) => res.json(getPosts()));
app.get("/api/status", (req, res) => {
  const settings = getSettings();
  res.json({ configured: Boolean(settings.token && settings.chatId) });
});

app.post("/api/settings", (req, res) => {
  const { token = "", chatId = "" } = req.body || {};
  if (!token.trim() || !chatId.trim()) {
    return res.status(400).json({ error: "Enter both Bot Token and Channel ID." });
  }
  writeJson(SETTINGS_FILE, { token: token.trim(), chatId: chatId.trim() });
  return res.json({ ok: true });
});

app.post("/api/upload", upload.single("media"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose an image or GIF." });
  const extension = path.extname(req.file.originalname) || ".jpg";
  const filename = req.file.filename + extension;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, filename));
  return res.json({ media: "/uploads/" + filename });
});

function savePost(req, res, id) {
  const all = getPosts();
  const { message = "", media = "", mediaType = "none", scheduledAt = "" } = req.body || {};
  const date = new Date(scheduledAt);

  if (!message.trim() && !media) return res.status(400).json({ error: "Add a message or media." });
  if (!scheduledAt || Number.isNaN(date.getTime())) return res.status(400).json({ error: "Choose a valid date and time." });

  const index = id ? all.findIndex(post => post.id === id) : -1;
  if (id && (index < 0 || all[index].status !== "scheduled")) {
    return res.status(400).json({ error: "This post cannot be edited." });
  }

  const post = {
    ...(index >= 0 ? all[index] : {}),
    id: id || (Date.now().toString() + Math.random().toString(16).slice(2, 6)),
    message,
    media,
    mediaType,
    scheduledAt: date.toISOString(),
    status: "scheduled"
  };

  if (index >= 0) all[index] = post;
  else all.push(post);

  writeJson(DATA_FILE, all);
  return res.json(post);
}

app.post("/api/posts", (req, res) => savePost(req, res));
app.put("/api/posts/:id", (req, res) => savePost(req, res, req.params.id));

app.delete("/api/posts/:id", (req, res) => {
  const all = getPosts();
  const post = all.find(item => item.id === req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });
  writeJson(DATA_FILE, all.filter(item => item.id !== post.id));
  return res.json({ ok: true });
});

async function sendTelegramPost(post) {
  const settings = getSettings();
  if (!settings.token || !settings.chatId) throw new Error("Bot Token and Channel ID are not configured.");

  const api = `https://api.telegram.org/bot${settings.token}/`;

  if (post.media) {
    const relativePath = post.media.replace(/^\/+/, "");
    const filePath = path.join(ROOT, "public", relativePath);
    const form = new FormData();
    form.append("chat_id", settings.chatId);
    if (post.message) form.append("caption", post.message);

    const isGif = post.mediaType === "gif";
    const fieldName = isGif ? "animation" : "photo";
    form.append(fieldName, new Blob([fs.readFileSync(filePath)]), path.basename(filePath));

    const method = isGif ? "sendAnimation" : "sendPhoto";
    const response = await fetch(api + method, { method: "POST", body: form });
    const result = await response.json();
    if (!result.ok) throw new Error(result.description || "Telegram send failed.");
    return;
  }

  const response = await fetch(api + "sendMessage", {
    method: "POST",
    body: new URLSearchParams({ chat_id: settings.chatId, text: post.message })
  });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram send failed.");
}

let processing = false;
async function checkDuePosts() {
  if (processing) return;
  processing = true;
  try {
    const all = getPosts();
    const now = Date.now();

    for (const post of all) {
      if (post.status !== "scheduled" || new Date(post.scheduledAt).getTime() > now) continue;
      try {
        await sendTelegramPost(post);
        // Remove successfully delivered posts from the active schedule.
        const mediaPath = post.media
          ? path.join(ROOT, "public", post.media.replace(/^\\/+/, ""))
          : null;
        if (mediaPath) {
          try { fs.unlinkSync(mediaPath); } catch (_) {}
        }
        const remaining = getPosts().filter(item => item.id !== post.id);
        writeJson(DATA_FILE, remaining);
        continue;
      } catch (error) {
        post.status = "failed";
        post.error = error.message;
        post.failedAt = new Date().toISOString();
      }
      writeJson(DATA_FILE, all);
    }
  } finally {
    processing = false;
  }
}

setInterval(checkDuePosts, 5000);
app.listen(PORT, () => console.log(`Telegram Daily Scheduler running on port ${PORT}`));
