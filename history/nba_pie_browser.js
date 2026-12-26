// Fallback for history/nba_pie.py when NBA.com refuses the script. Read the terms note there.
// Open https://www.nba.com, paste this into the browser console, and wait about two minutes.
// Accept the save dialog for pie_seasons.json; then run: python -m history.nba_pie --import-json <that file>
(async () => {
  const base = {
    "College": "",
    "Conference": "",
    "Country": "",
    "DateFrom": "",
    "DateTo": "",
    "Division": "",
    "DraftPick": "",
    "DraftYear": "",
    "GameScope": "",
    "GameSegment": "",
    "Height": "",
    "Location": "",
    "Outcome": "",
    "PlayerExperience": "",
    "PlayerPosition": "",
    "SeasonSegment": "",
    "ShotClockRange": "",
    "StarterBench": "",
    "VsConference": "",
    "VsDivision": "",
    "Weight": "",
    "LastNGames": "0",
    "LeagueID": "00",
    "MeasureType": "Advanced",
    "Month": "0",
    "OpponentTeamID": "0",
    "PORound": "0",
    "PaceAdjust": "N",
    "PerMode": "PerGame",
    "Period": "0",
    "PlusMinus": "N",
    "Rank": "N",
    "SeasonType": "Regular Season",
    "TeamID": "0",
    "TwoWay": "0"
  };
  const out = {};
  for (let end = 1997; end <= 2026; end++) {
    const Season = `${end - 1}-${String(end % 100).padStart(2, "0")}`;
    const query = new URLSearchParams({ ...base, Season });
    const reply = await fetch(`https://stats.nba.com/stats/leaguedashplayerstats?${query}`);
    if (!reply.ok) throw new Error(`${Season}: HTTP ${reply.status}`);
    const { resultSets } = await reply.json();
    out[end] = { resultSets };
    console.log(Season, resultSets[0].rowSet.length);
    await new Promise((done) => setTimeout(done, 3000));
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" }));
  link.download = "pie_seasons.json";
  link.click();
})();
