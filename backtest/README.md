# Real-trade backtest

Runs completed NBA trades, and known-illegal ones, through the emulator's salary rules.

```bash
python -m backtest.run --verbose
```

It needs the git history: each season's salaries are read from the commit named in `trades.json`.

## Result (22 December 2026)

**Legal trades.** 70 completed trades with at least one player, 6 July 2025 to 16 December 2026.

| Accepted | Salary matching only | With cap room and exceptions |
|---|---|---|
| Two-team trades (57) | 28 (49%) | 52 (91%) |
| Trades with 3+ teams (13) | 4 | 8 |
| Teams receiving a player (132) | 92 | 122 |

The app gives the same salary answer as this table on all 70 trades, including the 13 larger ones, when it is given the same salaries, cap room and exceptions (checked 26 December 2026). Teams that moved only picks, cash or draft rights are left out of that check.

**The second column is not a blind accuracy figure.** Each team's cap room and exceptions were looked up afterwards (`team_inputs` in `trades.json`) and entered. It shows the app can represent how these trades were really done. A user who enters nothing gets the first column.

Nine teams are still rejected because no source confirmed how they took the salary on: Charlotte (Dieng, Tyus Jones, Tillman), the Clippers (Broome, Strus, Gordon), Chicago (Šarić), Washington (Davis) and Dallas (Risacher). One is undecided because Gary Harris's salary was not found.

**Illegal trades (rerun 26 December 2026).** 22 hand-built examples in `illegal.json`, each breaking one rule. This is a checklist of rules, not a sample, so it is not an error rate.

| Rule broken | Caught |
|---|---|
| Salary matching | 4 of 7, and 1 undecided |
| Cap room and exceptions | 7 of 7 |
| No-trade clause, recent signing, roster over 15, back-to-back firsts | 4 of 4 |
| Same player on both sides, wrong team, a third team dealing with only one other | 3 of 3 |
| Recombining a player too soon | 0 of 1 |

The rules in the third and fourth rows were added with these examples in mind, and most of the examples now use 2026-27 players, because the lists behind the rules cover that season only. For a no-trade clause or a full roster, "caught" means the app says what must happen first.

The two salary misses are a team left on the default tier and a sign-and-trade salary that should count half. The undecided one involves a player with no salary on file, which the app reports as unknown.

## Limits

- Two league years only. The repo has no salaries for earlier seasons, and `cba_rules.py` has no allowance figure for them either.
- Every team was run as "below first apron", the app's default. For most accepted teams that needed that tier, a source lists the team as hard-capped at the first apron. The rest are Brooklyn (mostly using cap room), Denver (Valančiūnas) and Minnesota (Dosunmu). Minnesota was [reported below the apron](https://x.com/DaneMooreNBA/status/2019483736644243857).
- The real trades test salary rules only. The veto, signing and roster lists describe late December 2026, after these trades, so they cannot show how often those rules would wrongly block a real one.
- Cap room figures are published estimates near the trade date.
- The app now starts from a cap sheet (`cap_sheet.py`), but that sheet describes 25 December 2026, after these trades. It cannot be tested on them, and these runs do not check hard caps.
- Deals with only picks, draft rights or cash are left out, because the salary rule has nothing to check.
- `players.csv` holds end-of-season salaries, which are wrong for some players on their trade date. `salary_at_trade` corrects the ones found, with sources.
- With its own uncorrected salaries, the app accepts 23 of the 57 two-team trades, leaves 3 undecided because a salary is unknown, and 6 stop with "Player not found". Of the 13 larger trades it accepts 3, leaves 3 undecided and stops on 4.

## Sources

Trades through September 2026 are from Wikipedia ([2025–26](https://en.wikipedia.org/wiki/List_of_2025–26_NBA_season_transactions), [2026–27](https://en.wikipedia.org/wiki/List_of_2026–27_NBA_season_transactions)), used under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and compared with Hoops Rumors. Later ones are from Hoops Rumors only. No new Basketball-Reference or NBA.com data was collected. Salaries come from data already in this repository's history.
