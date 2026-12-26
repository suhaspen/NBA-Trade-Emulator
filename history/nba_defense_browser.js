// Downloads the defensive stats history/nba_defense.py needs. Read the terms note there.
// Open https://www.nba.com, paste this into the browser console, and wait about four minutes.
// Accept the save dialog, then run: python -m history.nba_defense --import-json <that file>
(async () => {
  const LAST = 2027; // the season under way, by the year it ends in
  const blank = "College Conference Country DateFrom DateTo Division DraftPick DraftYear GameScope GameSegment Height Location Outcome PlayerExperience PlayerPosition SeasonSegment ShotClockRange StarterBench VsConference VsDivision Weight";
  const base = Object.fromEntries(blank.split(" ").map((k) => [k, ""]));
  Object.assign(base, {
    LastNGames: "0", LeagueID: "00", Month: "0", OpponentTeamID: "0", PORound: "0", PaceAdjust: "N", PerMode: "Totals",
    Period: "0", PlusMinus: "N", Rank: "N", SeasonType: "Regular Season", TeamID: "0", TwoWay: "0",
  });
  const tables = {
    defense: [1997, "leaguedashplayerstats", { MeasureType: "Defense" }, ["PLAYER_ID", "MIN", "DREB", "STL", "BLK"]],
    defend: [2014, "leaguedashptdefend", { DefenseCategory: "Overall" }, ["CLOSE_DEF_PERSON_ID", "D_FGM", "D_FGA", "NORMAL_FG_PCT"]],
    hustle: [2018, "leaguehustlestatsplayer", {}, ["PLAYER_ID", "CONTESTED_SHOTS_2PT", "CONTESTED_SHOTS_3PT", "DEFLECTIONS", "CHARGES_DRAWN", "SCREEN_ASSISTS", "DEF_LOOSE_BALLS_RECOVERED"]],
  };
  const out = {};
  for (const [name, [first, path, extra, columns]] of Object.entries(tables)) {
    out[name] = { columns, seasons: {} };
    for (let end = first; end <= LAST; end++) {
      const Season = `${end - 1}-${String(end % 100).padStart(2, "0")}`;
      const query = new URLSearchParams({ ...base, ...extra, Season });
      const reply = await fetch(`https://stats.nba.com/stats/${path}?${query}`);
      if (!reply.ok) throw new Error(`${name} ${Season}: HTTP ${reply.status}`);
      const { headers, rowSet } = (await reply.json()).resultSets[0];
      out[name].seasons[end] = rowSet.map((row) => columns.map((c) => row[headers.indexOf(c)]));
      console.log(name, Season, rowSet.length);
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" }));
  link.download = "nba_defense_seasons.json";
  link.click();
})();
