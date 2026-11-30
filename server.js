
const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");

const app = express();
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data.json");
const SETTINGS_FILE = path.join(ROOT, "settings.json");
const PUBLIC_DIR = path.join(ROOT, "public");
const UPLOAD_DIR = path.join(PUBLIC_DIR, "uploads");
const PORT = process.env.PORT || 3000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(express.json({ limit: "2mb" }));
app.use(express.static(PUBLIC_DIR));

// Homepage
app.get("/", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

// JSON helpers
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function getPosts() {
  return readJson(DATA_FILE, []);
}

function getSettings() {
  return readJson(SETTINGS_FILE, {
    token: "",
    chatId: ""
  });
}

// Upload settings
const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter(req, file, callback) {
    const accepted =
      file.mimetype.startsWith("image/") ||
      /\.gif$/i.test(file.originalname);

    callback(
      accepted ? null : new Error("Please upload an image or GIF file."),
      accepted
    );
  }
});

// Status
app.get("/api/status", (req, res) => {
  const settings = getSettings();

  res.json({
    configured: Boolean(settings.token && settings.chatId),
    reactionEnabled: Boolean(settings.reactionEnabled),
    reactionEmojis: settings.reactionEmojis || [
      "👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"
    ]
  });
});

// Save Telegram connection
app.post("/api/settings", (req, res) => {
  const { token = "", chatId = "" } = req.body || {};

  if (!token.trim() || !chatId.trim()) {
    return res.status(400).json({
      error: "Enter both Bot Token and Channel ID."
    });
  }

  const old = getSettings();

  writeJson(SETTINGS_FILE, {
    ...old,
    token: token.trim(),
    chatId: chatId.trim()
  });

  res.json({ ok: true });
});

// Save automatic reaction settings
app.post("/api/reactions", (req, res) => {
  const settings = getSettings();

  if (!settings.token || !settings.chatId) {
    return res.status(400).json({
      error: "Save the bot connection first."
    });
  }

  const enabled = Boolean(req.body?.enabled);
  const raw = String(req.body?.emojis || "");

  const emojis = [
    ...new Set(
      raw.split(/[\s,]+/).map(x => x.trim()).filter(Boolean)
    )
  ].slice(0, 20);

  if (enabled && emojis.length < 1) {
    return res.status(400).json({
      error: "Enter at least one emoji."
    });
  }

  settings.reactionEnabled = enabled;
  settings.reactionEmojis = emojis.length
    ? emojis
    : ["👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"];

  writeJson(SETTINGS_FILE, settings);

  res.json({
    ok: true,
    enabled,
    emojis: settings.reactionEmojis
  });
});

// Upload image or GIF
app.post("/api/upload", upload.single("media"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      error: "Choose an image or GIF."
    });
  }

  const originalExt = path.extname(req.file.originalname).toLowerCase();

  const isGif =
    req.file.mimetype === "image/gif" ||
    originalExt === ".gif";

  const extension = originalExt || (isGif ? ".gif" : ".jpg");
  const filename = req.file.filename + extension;
  const destination = path.join(UPLOAD_DIR, filename);

  fs.renameSync(req.file.path, destination);

  res.json({
    media: "/uploads/" + filename,
    mediaType: isGif ? "gif" : "photo"
  });
});

// Get scheduled posts
app.get("/api/posts", (req, res) => {
  res.json(getPosts());
});

// Add or update a post
function savePost(req, res, id) {
  const all = getPosts();

  const {
    message = "",
    media = "",
    mediaType = "none",
    scheduledAt = "",
    repeatDaily = false
  } = req.body || {};

  const date = new Date(scheduledAt);

  if (!String(message).trim() && !media) {
    return res.status(400).json({
      error: "Add a message or media."
    });
  }

  if (!scheduledAt || Number.isNaN(date.getTime())) {
    return res.status(400).json({
      error: "Choose a valid date and time."
    });
  }

  const index = id
    ? all.findIndex(post => post.id === id)
    : -1;

  if (id && index < 0) {
    return res.status(404).json({
      error: "Post not found."
    });
  }

  const ist = new Date(date.getTime() + 330 * 60000);

  const baseTime =
    String(ist.getUTCHours()).padStart(2, "0") +
    ":" +
    String(ist.getUTCMinutes()).padStart(2, "0");

  const post = {
    ...(index >= 0 ? all[index] : {}),
    id: id || (
      Date.now().toString() +
      Math.random().toString(16).slice(2, 6)
    ),
    message: String(message),
    media,
    mediaType,
    scheduledAt: date.toISOString(),
    status: "scheduled",
    repeatDaily: Boolean(repeatDaily),
    baseTime,
    skipDates: index >= 0
      ? (all[index].skipDates || [])
      : []
  };

  if (index >= 0) {
    all[index] = post;
  } else {
    all.push(post);
  }

  writeJson(DATA_FILE, all);

  res.json(post);
}

app.post("/api/posts", (req, res) => savePost(req, res));

app.put("/api/posts/:id", (req, res) => {
  savePost(req, res, req.params.id);
});

// Change today's time for a daily post
app.post("/api/posts/:id/override", (req, res) => {
  const all = getPosts();
  const post = all.find(p => p.id === req.params.id);

  const { date = "", time = "" } = req.body || {};

  if (!post || !post.repeatDaily) {
    return res.status(404).json({
      error: "Daily repeat post not found."
    });
  }

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^\d{2}:\d{2}$/.test(time)
  ) {
    return res.status(400).json({
      error: "Choose a valid date and time."
    });
  }

  post.scheduledAt = new Date(
    `${date}T${time}:00+05:30`
  ).toISOString();

  post.overrideDate = date;
  post.status = "scheduled";

  writeJson(DATA_FILE, all);
  res.json(post);
});

// Skip a particular date
app.post("/api/posts/:id/skip", (req, res) => {
  const all = getPosts();
  const post = all.find(p => p.id === req.params.id);

  const { date = "" } = req.body || {};

  if (!post || !post.repeatDaily) {
    return res.status(404).json({
      error: "Daily repeat post not found."
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({
      error: "Choose a valid date."
    });
  }

  post.skipDates = [
    ...new Set([...(post.skipDates || []), date])
  ];

  writeJson(DATA_FILE, all);
  res.json({ ok: true });
});

// Delete post
app.delete("/api/posts/:id", (req, res) => {
  const all = getPosts();
  const post = all.find(item => item.id === req.params.id);

  if (!post) {
    return res.status(404).json({
      error: "Post not found."
    });
  }

  writeJson(
    DATA_FILE,
    all.filter(item => item.id !== post.id)
  );

  res.json({ ok: true });
});

// Telegram API helper
function telegramApi(settings) {
  return `https://api.telegram.org/bot${settings.token}/`;
}

// Send a scheduled Telegram post
async function sendTelegramPost(post) {
  const settings = getSettings();

  if (!settings.token || !settings.chatId) {
    throw new Error("Bot Token and Channel ID are not configured.");
  }

  const api = telegramApi(settings);

  if (post.media) {
    const relativePath = post.media.replace(/^\/+/, "");
    const filePath = path.resolve(PUBLIC_DIR, relativePath);

    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      throw new Error("Invalid media path.");
    }

    if (!fs.existsSync(filePath)) {
      throw new Error("Uploaded media file not found.");
    }

    const isGif =
      post.mediaType === "gif" ||
      path.extname(filePath).toLowerCase() === ".gif";

    const form = new FormData();

    form.append("chat_id", settings.chatId);

    if (post.message) {
      form.append("caption", post.message);
    }

    const fieldName = isGif ? "animation" : "photo";
    const contentType = isGif ? "image/gif" : "image/jpeg";

    form.append(
      fieldName,
      new Blob(
        [fs.readFileSync(filePath)],
        { type: contentType }
      ),
      path.basename(filePath)
    );

    const method = isGif ? "sendAnimation" : "sendPhoto";

    const response = await fetch(api + method, {
      method: "POST",
      body: form
    });

    const result = await response.json();

    if (!result.ok) {
      throw new Error(result.description || "Telegram send failed.");
    }

    return;
  }

  const response = await fetch(api + "sendMessage", {
    method: "POST",
    body: new URLSearchParams({
      chat_id: settings.chatId,
      text: post.message
    })
  });

  const result = await response.json();

  if (!result.ok) {
    throw new Error(result.description || "Telegram send failed.");
  }
}

// India time helpers
function istDateString(date) {
  return new Date(
    date.getTime() + 330 * 60000
  ).toISOString().slice(0, 10);
}

function nextDailyDate(time, fromDate) {
  const [hh, mm] = time.split(":").map(Number);

  const shifted = new Date(
    fromDate.getTime() + 330 * 60000
  );

  shifted.setUTCHours(0, 0, 0, 0);
  shifted.setUTCDate(shifted.getUTCDate() + 1);
  shifted.setUTCHours(hh, mm, 0, 0);

  return new Date(
    shifted.getTime() - 330 * 60000
  ).toISOString();
}

// Process scheduled posts
let processing = false;

async function checkDuePosts() {
  if (processing) return;

  processing = true;

  try {
    let all = getPosts();
    const now = Date.now();

    for (const post of [...all]) {
      if (
        post.status !== "scheduled" ||
        new Date(post.scheduledAt).getTime() > now
      ) {
        continue;
      }

      const runDate = istDateString(
        new Date(post.scheduledAt)
      );

      if ((post.skipDates || []).includes(runDate)) {
        post.scheduledAt = nextDailyDate(
          post.baseTime,
          new Date(post.scheduledAt)
        );

        post.status = "scheduled";
        post.overrideDate = null;

        writeJson(DATA_FILE, all);
        continue;
      }

      try {
        await sendTelegramPost(post);

        if (post.repeatDaily) {
          post.scheduledAt = nextDailyDate(
            post.baseTime,
            new Date(post.scheduledAt)
          );

          post.status = "scheduled";
          post.overrideDate = null;
          delete post.error;
        } else {
          all = all.filter(item => item.id !== post.id);
        }

        writeJson(DATA_FILE, all);

      } catch (error) {
        post.status = "failed";
        post.error = error.message;
        post.failedAt = new Date().toISOString();

        writeJson(DATA_FILE, all);
      }
    }

  } finally {
    processing = false;
  }
}

setInterval(checkDuePosts, 5000);

// Automatic channel reactions
let updatePolling = false;

async function pollChannelPosts() {
  if (updatePolling) return;

  updatePolling = true;

  try {
    const settings = getSettings();

    if (
      !settings.token ||
      !settings.chatId ||
      !settings.reactionEnabled
    ) {
      return;
    }

    const api = telegramApi(settings);
    const offset = Number(settings.updateOffset || 0);

    const response = await fetch(api + "getUpdates", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        offset,
        timeout: 2,
        allowed_updates: ["channel_post"]
      })
    });

    const result = await response.json();

    if (!result.ok || !Array.isArray(result.result)) {
      return;
    }

    for (const update of result.result) {
      settings.updateOffset = update.update_id + 1;

      const post = update.channel_post;

      if (
        post &&
        String(post.chat.id) === String(settings.chatId)
      ) {
        const pool = settings.reactionEmojis || [
          "👍", "❤️", "🔥", "😍", "👏", "😂", "🙏"
        ];

        const emoji = pool[
          Math.floor(Math.random() * pool.length)
        ];

        try {
          const reactionResponse = await fetch(
            api + "setMessageReaction",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                chat_id: settings.chatId,
                message_id: post.message_id,
                reaction: [
                  { type: "emoji", emoji }
                ],
                is_big: false
              })
            }
          );

          const reactionResult = await reactionResponse.json();

          if (!reactionResult.ok) {
            console.error(
              "Auto reaction failed:",
              reactionResult.description
            );
          }

        } catch (error) {
          console.error(
            "Auto reaction failed:",
            error.message
          );
        }
      }

      writeJson(SETTINGS_FILE, settings);
    }

  } catch (error) {
    console.error(
      "Telegram update polling error:",
      error.message
    );
  } finally {
    updatePolling = false;
  }
}

setInterval(pollChannelPosts, 4000);

// Start server
app.listen(PORT, () => {
  console.log(
    `Telegram Daily Scheduler running on port ${PORT}`
  );
});
