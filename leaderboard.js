const { log } = require("./logger");

// Nur noch die wöchentliche Jackpot-Ziehung (Coin-Leaderboard & Belohnungen entfernt)

let lastRewardDate = null;

// Läuft täglich um 08:00 UTC. Nur montags: Belohnungen auszahlen + Jackpot ziehen.
async function runWeeklyRewards(client) {
  const now = new Date();
  if (now.getUTCDay() !== 1) return;

  const today = now.toISOString().split("T")[0];
  if (lastRewardDate === today) return;
  lastRewardDate = today;

  console.log("🏆 Montag: Jackpot-Ziehung");

  const { drawWeeklyJackpot } = require("./jackpot");
  await drawWeeklyJackpot(client);

  log(client, "SUCCESS", "Weekly Rewards", `Jackpot gezogen`);
}

function startLeaderboardSystem(client) {
  console.log("🏆 Weekly-Rewards-System gestartet");

  function scheduleNext() {
    const now = new Date();
    const next = new Date(now);
    // 08:00:05 UTC (5 Sek. Puffer, damit der Timer nie zu früh feuert)
    next.setUTCHours(8, 0, 5, 0);
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);

    setTimeout(async () => {
      try {
        await runWeeklyRewards(client);
      } catch (e) {
        console.error("Weekly Rewards Fehler:", e);
      }
      scheduleNext();
    }, next - now);
  }

  scheduleNext();
}

module.exports = { startLeaderboardSystem };
