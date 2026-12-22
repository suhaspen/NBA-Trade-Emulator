# Real-trade backtest

Runs completed NBA trades, and known-illegal ones, through the emulator's salary rules.

```bash
python -m backtest.run --verbose
```

It needs the git history: each season's salaries are read from the commit named in `trades.json`.

## Result (22 December 2026)

**Legal trades.** 70 completed trades with at least one player, 6 July 2025 to 16 December 2026.

| | Trades | Accepted | Wrongly rejected |
|---|---|---|---|
| Two teams | 57 | 28 (49%) | 29 |
| Three or more teams | 13 | 4 | 9 |

The app only takes two teams, so for the 13 larger trades the salary rule was applied to each team directly.

Counted per team receiving a player: 132 checks, 90 accepted, 39 rejected, 3 undecided because a salary is unpublished.

| How the rejected team really took the salary on | Teams |
|---|---|
| Trade exception left over from an earlier deal | 11 |
| Cap room | 10 |
| Mid-level or bi-annual exception | 4 |
| Minimum-salary exception | 3 |
| Not confirmed by a source | 11 |

The app has no way to enter any of these. In 25 of the 39 the team sent no player at all.

The matching formula itself held up: 37 teams took back more than they sent, and the app accepted them all.

**Illegal trades.** 13 hand-built examples in `illegal.json`, each breaking one rule. The app caught 4 of the 7 salary examples and 0 of the 6 others. This is a checklist of rules, not a sample, so it is not an error rate.

## Limits

- Two league years only. The repo has no salaries for earlier seasons, and `cba_rules.py` has no allowance figure for them either.
- Every team was run as "below first apron", the app's default. For all but three of the accepted teams that needed that tier, a source lists the team as hard-capped at the first apron. The three are Denver (Valančiūnas), Minnesota (Dosunmu) and Brooklyn (Murphy). Minnesota was [reported below the apron](https://x.com/DaneMooreNBA/status/2019483736644243857).
- Deals with only picks, draft rights or cash are left out, because the salary rule has nothing to check.
- `players.csv` holds end-of-season salaries, which are wrong for some players on their trade date. `salary_at_trade` corrects the ones found, with sources.
- With its own uncorrected salaries, the app accepts 26 of the 57 two-team trades, and 6 stop with "Player not found".

## Sources

Trades through September 2026 are from Wikipedia ([2025–26](https://en.wikipedia.org/wiki/List_of_2025–26_NBA_season_transactions), [2026–27](https://en.wikipedia.org/wiki/List_of_2026–27_NBA_season_transactions)), used under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and compared with Hoops Rumors. Later ones are from Hoops Rumors only. No new Basketball-Reference or NBA.com data was collected. Salaries come from data already in this repository and in PR 4.
