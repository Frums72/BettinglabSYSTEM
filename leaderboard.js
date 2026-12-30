// Wöchentliche Jackpot-Ziehung (Montag 08:00 Uhr deutsche Zeit)
const { drawIfDue } = require("./jackpot");

function startLeaderboardSystem(client) {
  async function check() {
    try { await drawIfDue(client); } catch (e) { console.error("Jackpot-Ziehung Fehler:", e.message); }
  }
  check();
  setInterval(check, 60 * 1000);
  console.log("🏆 Weekly-Jackpot aktiv");
}

module.exports = { startLeaderboardSystem };
