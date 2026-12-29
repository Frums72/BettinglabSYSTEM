const { EmbedBuilder } = require("discord.js");

const LOG_CHANNEL_ID = "963870194172829696";
const SEND_EVERY_MS = 3000; // sammelt kurz, damit Discord bei vielen Logs nicht bremst
const MAX_QUEUE = 500;

const TYPES = {
  INFO:    ["#3498db", "ℹ️"],
  SUCCESS: ["#57F287", "✅"],
  WARN:    ["#FEE75C", "⚠️"],
  ERROR:   ["#ED4245", "❌"],
  MOD:     ["#E67E22", "🛡️"],
  TICKET:  ["#9B59B6", "🎫"],
  INVITE:  ["#5865F2", "📨"],
  JOIN:    ["#2ECC71", "📥"],
  LEAVE:   ["#95A5A6", "📤"],
  MESSAGE: ["#1ABC9C", "💬"],
  EMBED:   ["#E91E63", "🖼️"],
  STATS:   ["#00BCD4", "📊"],
  COINS:   ["#F1C40F", "🪙"],
  XP:      ["#F1C40F", "⭐"],
  VOICE:   ["#1F8B4C", "🔊"],
  SERVER:  ["#7289DA", "🏠"],
  COMMAND: ["#607D8B", "⌨️"]
};

const queue = [];
let timer = null;
let sending = false;

function cut(text, max) {
  text = String(text);
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

// Schreibt einen Eintrag in den Log-Kanal. Wirft nie einen Fehler.
async function log(client, type, action, details, user) {
  try {
    const t = TYPES[type] || TYPES.INFO;
    const embed = new EmbedBuilder()
      .setColor(t[0])
      .setTitle(cut(t[1] + " " + action, 250))
      .setDescription(cut(details || "-", 2500))
      .setFooter({ text: "BETLAB LOG · " + type })
      .setTimestamp();
    if (user) embed.addFields({ name: "User", value: cut("<@" + user.id + "> · " + user.tag + " (" + user.id + ")", 1000) });

    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(embed);
    if (!timer) timer = setTimeout(function() { flush(client); }, SEND_EVERY_MS);
  } catch (e) {
    console.error("LOG ERROR:", e && e.message ? e.message : e, type, action);
  }
}

// Verschickt gesammelte Einträge: höchstens 10 Embeds und 5500 Zeichen pro Nachricht (Discord-Limit 6000)
async function flush(client) {
  if (timer) { clearTimeout(timer); timer = null; }
  if (sending) return;
  sending = true;
  try {
    const ch = client.channels.cache.get(LOG_CHANNEL_ID) ||
      await client.channels.fetch(LOG_CHANNEL_ID).catch(function() { return null; });
    if (!ch) {
      console.error("LOG ERROR: Log-Channel nicht gefunden (" + LOG_CHANNEL_ID + ")");
      return;
    }
    while (queue.length) {
      const batch = [];
      let size = 0;
      while (queue.length && batch.length < 10) {
        const d = queue[0].data;
        const len = d.title.length + d.description.length + d.footer.text.length +
          (d.fields || []).reduce(function(s, f) { return s + f.name.length + f.value.length; }, 0);
        if (batch.length && size + len > 5500) break;
        size += len;
        batch.push(queue.shift());
      }
      await ch.send({ embeds: batch, allowedMentions: { parse: [] } }).catch(function(err) {
        console.error("LOG SEND FAILED:", err.message, batch.map(function(b) { return b.data.title; }).join(" | "));
      });
    }
  } finally {
    sending = false;
    if (queue.length && !timer) timer = setTimeout(function() { flush(client); }, SEND_EVERY_MS);
  }
}

module.exports = { log, flush, cut, LOG_CHANNEL_ID };
