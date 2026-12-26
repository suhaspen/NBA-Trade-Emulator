# NBA Trade Emulator

A hypothetical NBA trade explorer. Pick two to eight teams, choose each team's apron tier, add
players and draft picks, say where each one goes, and get back a salary-legality check, a heuristic trade value,
an optional offline ML value, and charts comparing the packages.

Educational only. The salary rules are a simplified version of the CBA, and the ML model
is a within-season regression, not a forecasting system. See [Limitations](#limitations).

- **Backend:** FastAPI + Pydantic, pandas, 10 routes, CSV player pool with an mtime-keyed cache.
- **Frontend:** React 18, TypeScript, Vite, Tailwind. Light by default, with a dark theme.
- **ML:** scikit-learn, trained offline; the API does no inference per request.

## Project layout

```
webapp.py                    FastAPI app: 10 routes, pool caching, dependency injection
trade_logic.py               Pool enrichment, player resolution, analyze_trade()
cba_rules.py                 Salary matching by apron tier
cash_rights.py               Cash limits and who holds the draft rights to unsigned players
cap_sheet.py                 Each team's apron room, hard cap, exceptions and roster size, for the trade form
trade_rules.py               Rules other than salary: right team, consent, recent signings, rosters, picks, deadline
picks.py                     Draft picks: who holds which first, expiry, future-year discount
season_utils.py              Calendar to NBA season id / league year
value_stats.py               NBA.com value stats and the small-sample adjustment
fetch_nba_league_stats.py    Build data/players.csv from the NBA Stats API
merge_bref_salaries.py       Merge contract dollars into that CSV
salary_data.py               Basketball-Reference contract parsing used by the above
data_update/                 One command that updates rosters, cap room, exceptions and trade restrictions
history/                     Free player history (RAPTOR, Wikidata) and data checks
DATA_GAPS.md                 Known problems in the data, with a solution for each
ml/aging_model.py            Offline experiment: forecast ratings 1 to 3 seasons ahead
ml/pie_bridge.py             Offline experiment: estimate RAPTOR from the app's stats
ml/forecast_current.py       Offline experiment: forecasts for current players
ml/train_predict_pie.py      Offline training; writes scores CSV, metrics JSON, joblib
tests/                       pytest suite
frontend/                    React + Vite UI (built to frontend/dist)
frontend/scripts/            Screenshots of the running app
CLAUDE.md                    Check commands and rules for Claude Code
data/                        players.csv, unknown_salaries.csv, season.json, ml_player_scores.csv,
                             player_forecasts.csv, player_impact.csv, absent_players.csv, team_caps.csv, trade_exceptions.csv,
                             trade_restrictions.csv, trade_salary_terms.csv, team_cash.csv, draft_rights.csv,
                             update_holds.csv
artifacts/                   ml_metrics.json, ml_pie_model.joblib
scripts/experimental/        Archived notebook exports; nothing imports them
.github/workflows/ci.yml     Three CI jobs: backend, frontend, docker
```

## Architecture

| Layer | Role |
|---|---|
| `webapp.py` | Routes under `/api/*`; serves the built React app at `GET /` and mounts `frontend/dist/assets`. `get_player_pool()` is a FastAPI dependency so tests can inject a synthetic pool. |
| `trade_logic.py` | Load CSV → `enrich_player_pool` (heuristic scores + merge `data/ml_player_scores.csv`) → `analyze_trade` (heuristic and ML package totals). |
| `ml/player_impact.py` | Offline only: impact ratings behind trade value, and the test against the old score. |
| `ml/train_predict_pie.py` | Offline only: 60/20/20 split, Ridge vs Random Forest, two baselines, cross-validation, coefficients, permutation importance. |
| `cba_rules.py` | Salary rules by apron tier, cap room and exceptions. Not a CBA simulator. |
| `trade_salary.py` | Trade bonuses, new rookie extensions and one-year minimum contracts. |
| `ml/pick_outlook.py` | Offline only: how good each team's first-round picks are likely to be. |
| `ml/growth_test.py` | Offline only: whether young players deserve more value than their rating. |
| `picks.py` | Generic pick presets, a table of which team holds which first, date-based expiry, a future-year discount, and the picks the balancing tips may suggest. |
| `season_utils.py` | Calendar-derived NBA season id and league year. |
| `value_stats.py` | Replacement levels and the minutes adjustment shared by the app and the training script. |
| `scripts/experimental/` | Archived notebook exports. Not imported by the app, not in the Docker image, not run by CI. See that directory's README. |

### How trade analysis works

1. Resolve each player: `player_id` if given, otherwise a name substring with optional
   team disambiguation, falling back to a Unicode-normalized match.
2. Salary for matching: `aggregation_salary_mm`, which defaults to the cap hit but can be
   overridden per player with `match_salary_mm`, for example for a base-year player. Trade bonuses and
   new rookie extensions change what the receiving team counts
   (see [Players who count differently for each team](#players-who-count-differently-for-each-team)).
3. Legality, per side: incoming salary must be within the limit set by outgoing salary
   (see [Salary matching](#salary-matching)).
   A salary that is not on file is unknown, not $0. The API returns `salary_mm: null`, and
   `trade_legal` is `null` (neither passed nor failed) with the players named in
   `team_a_unknown_salaries` / `team_b_unknown_salaries`. `match_salary_mm` settles it.
   Players on two-way contracts are the exception: they have no cap hit, so they count as $0.
4. Heuristic trade value: sum of `trade_value_score` (talent, adjusted for age and contract) plus pick values.
5. ML trade value, when `data/ml_player_scores.csv` exists: sum of per-player
   `ml_value_score`; picks still use the catalog. The API returns both verdicts.

### Fields for building an interface

All of these are additions. A value that is not known is `null`, never 0 or a guess.

| Route | Fields | Unknown when |
|---|---|---|
| `/api/players` | `age`, `contract_years_remaining` (this season included) | Not on file. Contract length is also unknown when the salary is |
| `/api/team-cap` | `first_apron_mm`, `second_apron_mm` | The season's aprons are not in `cba_rules.py` |
| `/api/team-cap` | `id` and `expires` on each exception | `expires`: always for mid-level, bi-annual and room exceptions, whose dates are not in the data |
| `/api/analyze` | `team_a_apron_before_mm`, `team_a_apron_after_mm` in `salary` | No `first_apron_room_mm` was sent, or no published apron. After: also when a salary is unknown |
| `/api/analyze` | `team_a_tier_assumed`: true if the tier was `auto` with no apron room to work from | |
| `/api/analyze` | `team_a_tier_chosen`: true if the tier sent was not `auto`, or was left out | |
| `/api/analyze` | `first_apron_mm`, `second_apron_mm` in `salary` | The season's aprons are not in `cba_rules.py` |
| `/api/analyze` | `team_a_hard_cap_before`: `first` or `second`, as sent | No hard cap was sent |
| `/api/analyze` | `team_a_hard_cap_after`: the strictest one if the trade happens, from the one sent, the salary rules used and sending cash | None is known. With an unknown salary, the salary rules are left out |
| `/api/team-cap` | `player` on each trade exception: whose trade made it | Absent for other kinds |
| `/api/analyze` | `team_a_exceptions` in `salary`: the `state` of each exception sent (`used`, `available` or `blocked`) and the `reason` it is blocked | `state`: a salary is unknown |
| `/api/analyze` | `exception_id` on each salary rule | It used no exception, or the exception was sent without its `id` |
| `/api/analyze` | `stepien` in `trade_rules`, by team: the `years`, `status` and `detail` of each pair of drafts its picks may leave without a first; `[]` if none | `null`: the team sends no picks, so the rule was not run |
| `/api/picks` | `drafts`: the drafts whose firsts are tracked for the team; `as_of`: the day ownership was checked | `drafts` is empty: ownership is not on file, which does not mean the team has no first |
| `/api/picks` | `year`, `round`, `original_teams`, `holder`, `status`, `status_reason` | Generic picks have no holder or original team; swaps have no round |

- The apron figures come from the calculation that sets the tier, so they leave out trade bonuses.
- To see which exception a rule used, send each exception to `/api/analyze` with the `id` from `/api/team-cap`.
- Send its `expires` too: an exception that expires before the trade date is not used. Without it, the exception never expires.
- A pick's `status` is `clear`, `swap`, `uncertain`, `frozen` or `generic`. Frozen picks are listed apart, under `frozen`,
  because the API refuses a trade that includes one.
- A balancing tip that names exact picks has an `action`: `{"kind": "add_picks", "from": "DET", "to": "OKC", "pick_ids": [...]}`.
- When one team's salary check fails, up to three suggestions have the category `salary_fix` and the action
  `{"kind": "add_players", "from": "CLE", "to": "DET", "players": [{"player_id": ..., "player_name": ...}]}`. They are
  alternatives: each one alone makes the trade allowed, or allowed on the condition its `detail` states.

### Trades with three or more teams

Use "Add another team" in the app and choose where each player and pick goes, when you send it or later in the deal map. In the API, teams three
to eight go in `more_teams`, and every player and pick needs `to`, the label of the team that gets it:

```json
{
  "league_year": 2027,
  "team_a": {"label": "ATL", "players": [{"query": "Onyeka Okongwu", "to": "CHI"}]},
  "team_b": {"label": "CHI", "players": [{"query": "Isaac Okoro", "to": "BOS"}],
             "picks": [{"id": "CHI_2028_1st", "to": "ATL"}]},
  "more_teams": [{"label": "BOS", "players": [{"query": "Sam Hauser", "to": "ATL"}]}]
}
```

With two teams `to` can be left out. The response lists the teams under `teams`, and each one's
fields start with its key: `team_a_ok`, `team_b_ok`, `team_c_ok` and so on.

- **Salary** is checked per team, on everything it sends against everything it gets, whoever it
  comes from. An unknown salary leaves only the two teams it moves between undecided.
- **Dealing with two others.** Each team must send something to, or get something from, at least two
  other teams ([rule](https://cbaguide.com/transactions/trades/traderules/)). Players and picks count.
  So do draft rights and $1.1M or more in cash. A swap does not, and a pick that may not convey is
  reported as undecided. If a team falls short, the app says what is missing.
- **Trade value** shows what each team gets minus what it sends (`team_a_net`).

### Cash and draft rights

Each team can send cash to any other team, and the draft rights to players it picked who never signed. In the API:

```json
{"label": "BOS", "cash": [{"amount_mm": 1.1, "to": "ATL"}],
 "draft_rights": [{"id": "rights_2021_2_15", "to": "CHI"}]}
```

`GET /api/cash-and-rights?team=BOS&league_year=2027` lists the draft rights a team holds and the cash it can still move.

- **Limit.** A team can send $8.495M in 2026-27 trades and, counted separately, receive $8.495M. The app counts what each
  team has already moved this season and fails a trade that goes over.
- **Second apron.** A team that ends the trade over it cannot send cash. Any other team that sends cash is hard-capped there.
- **Enough to count.** In a two-team trade each team must send something: a player, a pick, draft rights or $110,000. With
  three or more, cash counts as dealing with another team from $1.1M.
- **Older draft rights.** Rights count if the player was picked in the last three drafts. After that the league must think
  he may still sign in the NBA, so the app says "not decided" when a trade depends on it.
- **Salary and value.** Neither counts as salary or takes a roster spot. The app gives them no trade value and says so.

Cash moved is in `data/team_cash.csv` (22 December 2026, from
[Hoops Rumors](https://www.hoopsrumors.com/2026/08/cash-sent-received-in-nba-trades-for-2026-27.html)) and rights are in
`data/draft_rights.csv` (16 December 2026, from [RealGM](https://basketball.realgm.com/nba/draft/draft-rights)). Both are
kept by hand: update them after a trade that includes either, or when a player signs. Rules:
[The CBA Guide](https://cbaguide.com/transactions/trades/traderules/) and
[Hoops Rumors on hard caps](https://www.hoopsrumors.com/2026/07/nba-teams-with-hard-caps-for-2026-27.html).

### Sharing a trade

Below the verdict in each result:

- **Copy link** is for sending to other people. It opens a read-only page with the verdict, the rules behind it,
  salaries and trade value. The page is static, on GitHub Pages, and the report travels in the link after `#`, so no
  server stores or sees the trade.
- **Copy editable link** opens the trade in the app. It fills in the form and checks the trade again. The top of the
  page shows the answer in the link and says whether today's is the same. A blank trade date becomes the date the
  link was made. It opens only where the app is running, so a `localhost` link works on one computer.
- **Save as page** writes the read-only page as one HTML file, which opens in any browser.

**Saved versions**, below those buttons, keeps up to four trades in the browser and puts them side by side: the verdict,
and for each team what it gets, trade value, salary change and apron position. Lines that differ are bold. Each answer
is the one from the day it was saved, and is labelled so. "Open" fills in the form and checks the trade again, and says
whether the answer is still the same. The browser's Back button returns to the trade before it, even one that was not
checked yet. Versions are stored as
editable links plus their answer, without player statistics (`frontend/src/versions.ts`). If the browser blocks storage,
they last until the page is closed or reloaded, and the page says so.

The read-only page says when a salary is unknown and which team's apron position was assumed.
It leaves out player statistics, because NBA.com limits how they may be republished. Anyone can edit
a link, and the page says so. It shows edited text as plain text, and links only to the sites listed in `CITED`.

The page is in `frontend/viewer` (`npm run build:viewer`), and `.github/workflows/pages.yml` publishes it after each
frontend change on `main`. This needs Settings > Pages > Source set to "GitHub Actions" once. A fork must change
`VIEWER_URL` in `frontend/src/report.ts`. Links start with a version number (`#view=1.`, `#trade=1.`): links already
sent must keep working, so raise it, and still read the old one, when the format changes. A new optional field, such as
`cash`, does not need that.

### Value stats

The bundled data comes from NBA.com, which does not publish BPM, VORP or win shares.
Earlier versions of this repo stored net rating as `bpm` and PIE × 40 as `vorp`, and
described the model as predicting VORP. That was wrong. The columns now carry their real
names, and a CSV with the old names is rejected with an error.

| Column | What it is |
|---|---|
| `net_rating` | Team point margin per 100 possessions with the player on court. Depends heavily on teammates. |
| `pie` | Player Impact Estimate: the player's share of box-score events in his games, as a fraction. About 0.10 is average. |
| `off_rating`, `def_rating` | The two halves of net rating. Lower `def_rating` is better. |

Real BPM and VORP are published by Basketball-Reference, but Sports Reference's
[data use policy](https://www.sports-reference.com/data_use.html) rules out building tools
on data scraped from its sites. No licensed alternative was found.

**Small samples.** Both rates are unstable over few minutes: the raw data has a +80 net
rating from one 7-minute game. Each rate is averaged with a replacement-level value,
weighted by minutes:

`adjusted = (minutes × observed + K × replacement) / (minutes + K)`

| Stat | Replacement level | K (minutes) |
|---|---|---|
| `pie` | 0.077 | 100 |
| `net_rating` | −4.1 | 300 |

Replacement levels are the minutes-weighted averages of players under 500 minutes. K is a
rough fit of noise against between-player spread on the bundled data, not a published
constant. Scores use the adjusted values; the API returns the raw `net_rating` and `pie`.

### Trade value

`trade_value_score` is ((talent + scoring + growth) × age)^2.5 × contract, scaled so that the best player is 100. The power
makes value rise faster than talent: teams pay far more for one star than for several role players. Bench
players keep a small value.

- **Talent** is the player's impact: estimated RAPTOR (see [Aging model](#aging-model-experiment))
  over this season and the two before it. Each earlier season counts 0.5 times as much per minute
  as the next, and 600 minutes of low-minutes play are mixed in. `ml/player_impact.py` writes the ratings
  to `data/player_impact.csv`. Once a season is complete the 0.5 becomes 0.3.
  Half of the rating comes from an estimate that also uses defensive stats. Using it in full predicts
  slightly better still, but moved well-known players further from expert lists. Within that half, steals
  and deflections count half as much as RAPTOR would have them, which cost a little prediction (0.621
  against 0.629) and moved the ranking closer to those lists.
  A player missing from the ratings file gets a rough rating from PIE and net rating.
  Minutes per game count too: a player short of 36 is rated as if a minimum-contract player filled the rest.
- **Scoring** adds 0.1 points of impact for each point scored above the league average per 36 minutes, and
  takes off the same below it. It is a judgement call that narrows the gap to expert lists. It cannot be
  tested on past seasons, whose files have no points, and on real trades it made no clear difference.
- **Growth** adds 0.3 points of impact for each year a player is under 24, up to five years, because young
  players go on to do more than their rating says. On 5,107 player-seasons from 2010-11 on, which it was not
  chosen on, it raised the rank correlation with the next three seasons' production from 0.71 to 0.74
  (`python -m ml.growth_test`).
- **Age** runs from +15% at 22 or younger down to about -19% at 41.
- **Contract** adds up to 15% or takes off up to 25%. It rests on surplus: what the player's production
  is worth minus his salary, in $M, counted up to $50M either way. Worth is priced so that all production
  above a minimum-contract player costs what teams pay above the minimum. Pay below $2.3M counts as
  $2.3M. `contract_value_score` is 50 for a fair deal, plus or minus the surplus. Contract length is not used: it made no measurable difference on real trades.

A contract only scales talent, so a cheap deal cannot make a role player outrank a star.

On seasons 2017-18 onward, which it was not fitted on, last season's rating correlates with what
came next like this (`artifacts/player_impact_test.json`):

| | Old score, without points | Impact |
|---|---|---|
| Player's RAPTOR the next season | 0.56 | 0.62 |
| Team's net rating, ratings weighted by minutes | 0.76 | 0.81 |

The old score also used points, which the past-season files do not have. The dollar pricing, the
age scale and the contract limits are judgement calls. Counting minutes
raised the rank correlation with next-season production slightly (`counting_minutes` in
`artifacts/player_impact_test.json`). Role players on strong teams can still look too good.

**Check against real trades.** Both sides of an agreed trade should score about the same.
`python -m backtest.values` values the 57 two-team trades in `backtest/trades.json`, picks included, and
divides the average gap by the gap between random sides (0 is even, 1 is no better than chance). The power
and the pick values (35% of the numbers in `picks.py`) were chosen on these trades. In cross-validation they
moved the gap from 0.64 to 0.52, or from 0.74 to 0.59 on square roots, which stop star trades from
dominating. The smaller contract penalty also fit slightly better. Values still explain only part of what
teams pay. The model score (`ml_value_score`) is not curved.

### Salary matching

A team's outgoing salary limits what it can take back. The tier is the team's position
**after** the trade. The app works it out from the team's room under the first apron, or you can
choose it.

| Tier | Most it can take back |
|---|---|
| Below first apron | The larger of (a) 125% + $0.25M and (b) the smaller of 200% + $0.25M and outgoing + the seasonal allowance |
| Over first apron | 100% of outgoing |
| Over second apron | 100% of outgoing, and outgoing salaries cannot be combined: each incoming player must fit under one outgoing player's salary |

| Season | `league_year` | Allowance | First apron | Second apron |
|---|---|---|---|---|
| 2025-26 | 2026 | $8.527M | $195.945M | $207.824M |
| 2026-27 | 2027 | $9.096M | $209.015M | $221.686M |

Other league years use the nearest season's allowance.

A team can also take players on without matching their salary. Enter what it has available,
and the app looks for a way to fit every incoming player:

| Input | Covers | Tier |
|---|---|---|
| Cap room before the trade | Outgoing salary + room + $0.25M. Using it gives up every exception except the room and minimum ones | Below first apron |
| Existing trade exception | Its remaining amount, + $0.25M below the first apron | Any; below first apron if created in an earlier season |
| Non-taxpayer mid-level | $14.104M in 2025-26, $15.044M in 2026-27 | Below first apron |
| Bi-annual | $5.134M, $5.477M | Below first apron |
| Room | $8.781M, $9.366M | Below first apron |
| Minimum contract (ticked per player) | Any one- or two-year minimum deal | Any |

One-year minimum contracts are recognised from the salary, so the box under a sent player is only for two-year ones.

One player cannot be split across exceptions. Each team's verdict lists the rules it rests on
(`salary.team_a_rules`), with a source and any hard cap that using the rule triggers. 

**Cap sheet.** For 2026-27 the form starts with each team's apron room, hard cap, cap room and
exceptions, from `data/team_caps.csv` and `data/trade_exceptions.csv`. A
team that would end over its hard cap fails, whatever exception it uses. The figures are public
estimates by [jjnba.com](https://jjnba.com/), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); one row and one amount come from
elsewhere, as their `source` or `check` column says, and amounts were converted to $M.
[One command](#updating-the-data) updates them. Expired exceptions drop out by themselves, and
`check` marks rows where sources disagree.

**Apron ladder.** The Salary section draws every team on one scale against both aprons: hollow before the trade,
filled after it, with a hard cap as a solid bar. Each zone says what it means for a trade, and a sentence under each
team gives the same facts as text. The deal bar has a small version. All positions come from the `salary` fields of
`/api/analyze`. A team with an unknown salary has no marker after the trade, and an assumed tier or one set in the form
is hatched. There are no salary cap or tax lines, because the data has no totals for them.

**Exception wallet.** Each team lists its exceptions with the amount left, where each came from, when it expires and
what the last check said about it: used here, available, or blocked with the reason. An exception that expires before the
trade date is blocked. Nothing is said about a trade that has not been checked. "Edit figures" holds the amounts, apron room,
hard cap, cap room and roster size. An edited figure is marked, shows what the cap sheet says, and can be reset alone or
with the rest.

**Roster board.** Each team lists its players with age, salary, years left and trade value, plus tags for anything that
can hold up a trade: a veto, a recent signing or a salary that is not on file. Search ignores accents, and the list
sorts by salary, trade value or name. "Send to DEN" puts a player in the trade; with three or more teams, "Send" opens
a menu of them. He keeps his place in the list, marked "Going to DEN" with "Undo". Boxes for consent and for a two-year
minimum contract appear under him when they apply. "Can't find a player?" takes typed names. "Draft rights to unsigned
players" is a list with a checkbox for each player.

**Draft pick timeline.** Under the rosters, each team is a row and each draft a column; on a phone the picks are grouped by
year. A pick with conditions has a dashed outline and says why. A draft with no first left is outlined, and once a team sends
a pick, its row shows what the API found on the back-to-back (Stepien) rule. Second-rounders and swaps are in a list marked
"Generic", because the app does not track who holds them.

**Deal map.** With three or more teams, a map under the picks shows who sends what to whom. Teams keep fixed places, with
one line per pair and direction: solid for players, dashed for picks and draft rights, dotted for cash. A line that carries
several things is drawn as the first of those. Select anything to highlight its path and send it to another team, on the map
or in the list beside it, which is grouped by the team that gets it. On a phone there is only the list. Typed names and
draft rights go to the first other team until "Change" under them is used, which opens them in the map. Cash can't move to
a team that already gets cash from the same sender.

**Live check.** The app checks the trade 150 ms after the last change and shows the verdict in a bar at the bottom of
the page. A new change cancels any older check. The last verdict turns gray while it is out of date.
A check waits until every team's figures have loaded. If they fail to load, or the sheet does not cover a
team, the check assumes that team stays below the first apron. The verdict then says so, and the result offers to
load the figures again or to enter them. The trade date and season are under "Trade settings".

**Changing teams.** When a team is replaced, what was going to it goes to its replacement, and a player who agreed to the
old team has to agree again. When a team is removed, what was going to it leaves the trade, and the page names it. Picks that a new
season does not offer leave the same way.

#### Players who count differently for each team

`data/trade_salary_terms.csv` lists players whose salary is not the same for both teams in 2026-27:

- **Trade bonus** (29 players): the receiving team also counts the bonus, a share of the pay left on the
  contract, spread over its remaining seasons. The formula is within $0.02M of two bonuses paid on
  17 December 2026. The player can give up his bonus, so when only the bonus breaks a trade, the app says so.
- **New rookie extension** (7 players, the "poison pill"): the receiving team counts the average of this
  season and the extension. Victor Wembanyama is $16.9M for San Antonio and about $44.9M for anyone else.

`trade_salary.py` has the rules and sources. A salary passed as `match_salary_mm` is used as it is.
`data/salary_corrections.csv` lists the 34 salaries in `players.csv` corrected on 26 December 2026.

Sources: [NBA/NBPA CBA key points](https://s3.documentcloud.org/documents/23796130/nba-cba-keypoints.pdf),
[The CBA Guide on traded player exceptions](https://cbaguide.com/transactions/trades/tpe/),
[NBA.com 2026-27 cap figures](https://www.nba.com/news/2026-27-salary-cap), and Hoops Rumors for
[2025-26](https://www.hoopsrumors.com/2025/06/salary-cap-tax-line-set-for-2025-26-nba-season.html) and
[2026-27](https://www.hoopsrumors.com/2026/06/salary-cap-tax-line-set-for-2026-27-nba-season.html).

### Other trade rules

`trade_rules.py` checks these for the trade date you choose (today if blank). The result is in
`trade_rules`, and its `status` combines them with the salary verdict.

| Rule | Result when it applies |
|---|---|
| Player is on another team in `players.csv` | Not allowed. The app says which team, because the player data can be out of date |
| Same player or first-round pick listed twice, or sent by both teams | Refused with an error |
| No-trade clause, one-year veto or matched offer sheet | Allowed only if the player agrees, which you can tick. Never to the team whose offer sheet was matched |
| Signed or extended too recently | Not allowed before the date listed |
| Roster size | Over 15 standard contracts: must waive players first. Under 14: must sign players within two weeks |
| Two-way spots | Taking on more two-way players than are sent needs an open spot |
| No first-round pick in two drafts in a row (Stepien rule) | Not allowed, or undecided if it turns on a protected, swapped or forfeited pick |
| Cash | Not allowed over the season limit, or from a team over the second apron. See [Cash and draft rights](#cash-and-draft-rights) |
| A team sends nothing in a two-team trade | Allowed only if it adds something |
| Trade deadline | Not allowed from the day after it until the regular season ends |

A player traded in the last two months cannot have his salary combined with a teammate's. The app
says "not decided" when that might matter, and does not work out whether another match exists.

Who can veto a trade or signed too recently is in `data/trade_restrictions.csv`, and roster sizes are
the `standard_players` column of `data/team_caps.csv`. Both were collected on
26 December 2026, mostly from [jjnba.com](https://jjnba.com/cba/trade-restrictions/)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). [One command](#updating-the-data)
updates them. Without that first file, no trade that sends a player is called allowed: the app says "not decided".
Rules: [The CBA Guide](https://cbaguide.com/transactions/trades/traderules/).

### Heuristic vs offline ML

| | Heuristic `trade_value_score` | Offline ML `ml_value_score` |
|---|---|---|
| Where computed | Every `enrich_player_pool` call | Precomputed by `python -m ml.train_predict_pie` |
| What it is | Talent and contract blend, rule-based | Ridge regression on PIE, box/minutes/salary features |
| Live inference | Not a model | No — scores are merged from CSV |

`trade_value_hybrid` is 50% heuristic and 50% ML when an ML row exists.

## Draft picks

`GET /api/picks?league_year=2027&team=DEN` lists the firsts Denver actually holds, plus
generic second-round and swap presets. Without `team` it lists generic presets only.

- **Expiry is by date.** Once a draft is over its picks disappear from the list and
  `/api/analyze` returns 400 for them, whatever league year is requested. Draft dates live in
  `DRAFT_LAST_DAY` in `season_utils.py`; the 2027 date was not found when this was written,
  so June 26 is used as an estimate.
- **Ownership** of firsts for 2027 to 2033 is a hand-checked snapshot dated 2026-12-21, from
  RealGM, ESPN and MassiveBall (links in `picks.py`). It does not update itself: refresh
  `OWN_FIRSTS`, `ACQUIRED_FIRSTS` and `OWNERSHIP_AS_OF` after trades, and add a year after
  each draft.
- **A pick is worth more from a team expected to be bad.** `python -m ml.pick_outlook` predicts each team's
  net rating up to four seasons on from its net rating and age, plays out the
  [2027 draft lottery](https://pr.nba.com/nba-board-of-governors-approves-new-draft-lottery-system-to-address-tanking/),
  and weighs each slot by what players drafted there went on to do. The next first from Washington is worth
  about 2.7 times San Antonio's. Later firsts count as average, because today's teams say nothing
  about them. On seasons after 2011-12 the best third of picks a year ahead was said to be worth 1.23 times an average first
  and turned out at 1.20 (`artifacts/pick_outlook_test.json`). Rerun it after refreshing `players.csv`.
- **Uncertain picks are marked.** Picks with protections or swap rights, or on which sources
  conflict, are labelled "conditional" and valued at 70% of a clean first. That 70% is a
  judgment call. Some acquired conditional picks are not itemised. Frozen picks are not
  offered at all.
- **Balancing tips** suggest picks from the team that gains most. They name only clean firsts that the sending team holds and that are not
  already in the deal, and never leave the team without a sure first in two drafts in a row
  (the Stepien rule). If nothing fits, the tip says so.
- **One-click fixes** sit under a verdict that fails or favors one team. A button adds the picks a tip names, or a player who
  makes a failing salary check pass, then the trade is checked again and "Undo" takes the addition out. When exactly one team takes back
  too much, the app tries adding each of its players on at most $15M with a trade value of 5 or less, and offers up to three
  that pass a full check of the whole trade. Those limits are a judgment call. If no single player works, it offers none.

Not modeled: who owns second-round picks and swap rights, and how trades made after the stats
snapshot change a team's outlook. How the league treats years in which the Clippers and Bucks forfeited their
firsts was not confirmed; the tips treat those years as having no first, and a trade that turns on
one is reported as undecided.

## ML training

```bash
python -m ml.train_predict_pie
python -m ml.train_predict_pie --input data/players.csv --seed 42
```

Reads `data/players.csv`, keeps players with at least 500 minutes for
fitting and testing, and uses 11 features: age, pts, ast,
reb, stl, blk, ts_pct, games_played, min_per_game, salary_mm, contract_years_remaining.

**Net, offensive and defensive rating are deliberately excluded from the feature set.** The
target is PIE, so the model sees only box stats, minutes, age and contract.

Split is 60/20/20 (121/40/41 on the bundled data). Ridge and Random Forest are both fit
on train only; the model is chosen on **validation** MAE; test metrics are locked from the
train-only fits. The winner is then refit on train+val to generate the deployed scores.

Blank salaries count as unknown: the pipeline fills them with the training median, not $0.

All 500 players get a score, and so do the 14 in `data/absent_players.csv`, which are never used for training. Each prediction goes through the same minutes adjustment as
`pie`, so low-minute players end up near replacement level.

### Outputs

- `data/ml_player_scores.csv` — `player_id`, `ml_pie_predicted`, `ml_value_score`
  (0–100 min–max over the full prediction set, for display).
- `artifacts/ml_pie_model.joblib` — the fitted pipeline.
- `artifacts/ml_metrics.json` — see below.

### What is in `ml_metrics.json`

| Key | Contents |
|---|---|
| `n_rows_scored`, `n_rows_used`, `n_train`, `n_val`, `n_test` | Players scored, players over the minutes cutoff, and split sizes. |
| `target_units`, `min_training_minutes` | Units of the target and the minutes cutoff. |
| `ridge_validation`, `ridge_test`, `random_forest_validation`, `random_forest_test` | MAE, RMSE, R² for each model on each split. |
| `chosen_model` | Which model won on validation MAE. |
| `baseline_mean_test` | `DummyRegressor(strategy="mean")`, fit on train, scored on the same test set. |
| `baseline_single_feature_test` | Ridge on `min_per_game` alone, same protocol. Includes the `feature` used. |
| `selected_vs_mean_baseline_mae_reduction_pct` | How much the selected model beats the mean baseline. |
| `cross_validation` | 5-fold `cross_val_score` on the training split for the selected model: per-fold MAE, mean, std. |
| `ridge_coefficients` | Standardized Ridge coefficients with feature names, sorted by absolute magnitude. |
| `permutation_importance` | Per-feature MAE increase when that column is shuffled, measured on the test split over 10 repeats, with standard deviations. |

### Results on the bundled data

202 players with 500+ minutes, from the 2026-27 snapshot in `data/players.csv` (21 December
2026). Ridge chosen. Test **MAE 0.0068 PIE** (0.68 points on NBA.com's percentage scale),
**R² 0.93**.

| Model | Test MAE (PIE) |
|---|---|
| Mean baseline | 0.0266 |
| `min_per_game` only | 0.0238 |
| Random Forest | 0.0119 |
| **Ridge (selected)** | **0.0068** |

That is a **74.4% MAE reduction over the mean baseline**. Five-fold CV on the training
split gives **0.0069 ± 0.0011**. Over 20 different random splits, test R² averaged 0.91 and
ranged from 0.85 to 0.94, so the headline split is slightly on the lucky side.

**Do not read R² 0.93 as predictive skill.** PIE is calculated from the same box score the
features come from, so the model is mostly re-deriving a formula.

Top features by permutation importance (MAE increase when shuffled): `pts` 0.019,
`reb` 0.011, `min_per_game` 0.011, `ast` 0.009, `ts_pct` 0.005.

**Reading the coefficients.** `min_per_game` has a **negative** standardized Ridge
coefficient (−0.019) even though minutes correlate *positively* with PIE on their own
(r = +0.48). This is a units artifact, not a finding that minutes hurt: PIE is a rate,
while `pts`/`ast`/`reb` are per-game counting stats, roughly rate × minutes. At fixed
per-game production, needing more minutes to get there means lower per-minute output.

`min_per_game` also correlates 0.78 with `pts`, so individual coefficients are not stable
attributions, which is why permutation importance is reported alongside them.

`salary_mm` contributes almost nothing once box stats are present, and `stl` and `blk`
barely register, so the model is close to blind on defense.

## Aging model (experiment)

```bash
python -m history.sources     # download RAPTOR and birth dates into data/history/
python -m history.quality     # refresh the measured part of DATA_GAPS.md
python -m ml.aging_model      # train, test, write artifacts/aging_metrics.json
```

Forecasts a player's RAPTOR, an impact rating in points per 100 possessions, from his last
three seasons and his age. It learns from seasons up to 2016-17 and is tested on 2017-18 to
2021-22. Average test error, in RAPTOR points, weighted by minutes:

| Seasons ahead | Same as this season | Three-season average | Model without age | **Model** | Model R² |
|---|---|---|---|---|---|
| 1 | 1.82 | 1.63 | 1.57 | **1.55** | 0.54 |
| 2 | 2.00 | 1.76 | 1.68 | **1.65** | 0.47 |
| 3 | 2.15 | 1.87 | 1.76 | **1.72** | 0.45 |

The gain over the three-season average is 5% to 8%, and its 95% interval stays above zero at
each distance. Most of it comes from using the inputs better; age adds 1% to 3%. Only players
with 500+ minutes in both seasons are scored. `data/history/aging_curve.csv` has the average
yearly change by age: players improve until about 24 and decline from about 26.

The forecasts assume the player keeps his place, so the same script also gives the chance that he
plays 500+ minutes. On the test seasons:

| Chance given (one season ahead) | How often it happened |
|---|---|
| 32% | 30% |
| 51% | 48% |
| 71% | 73% |
| 86% | 84% |
| 95% | 94% |

### Estimating RAPTOR for today's players

RAPTOR stops in 2021-22. `ml/pie_bridge.py` learns to estimate it from stats the app already
has (PIE, offensive and defensive rating, true shooting, minutes and teammates' ratings), using
seasons that have both. On 2017-18 to 2021-22, which it did not train on:

| Estimate | Test error | R² |
|---|---|---|
| League average for everyone | 2.26 | 0.00 |
| PIE alone | 1.72 | 0.46 |
| **Full estimate** | **1.22** | **0.72** |

PIE and on-court ratings say little about one player's defense, so NBA.com's defensive stats are added
(`history/nba_defense.py`). Error on each season from 2017-18 to 2021-22, from models fitted on the others:

| Estimate | Whole rating | Defense only |
|---|---|---|
| Without defensive stats | 1.22 | 1.12 |
| + steals, blocks, defensive rebounds | 1.08 | 0.82 |
| + shots defended | 1.04 | 0.74 |
| **+ contested shots, deflections and other hustle stats** | **0.99** | **0.70** |

Feeding estimates instead of real ratings into the aging model costs accuracy:

| Seasons ahead | From real RAPTOR | From estimates | Three-season average of estimates |
|---|---|---|---|
| 1 | 1.55 | 1.67 | 1.73 |
| 2 | 1.64 | 1.73 | 1.82 |
| 3 | 1.71 | 1.79 | 1.93 |

### Forecasts for current players

`ml/forecast_current.py` forecasts 2027-28 and 2028-29 for the 433 current players with 250+
minutes this season or last, and writes `data/player_forecasts.csv`. The app shows them under
"Experimental forecast". **They are not part of any trade value or verdict.** They start from this
season so far, or from last season for players with under 250 minutes yet.

One-season forecasts against **estimated** ratings, in seasons the model never saw:

| Season | Players | Same as last season | **Model** |
|---|---|---|---|
| 2022-23 | 313 | 1.58 | **1.35** |
| 2023-24 | 307 | 1.53 | **1.39** |
| 2024-25 | 311 | 1.52 | **1.26** |
| 2025-26 | 319 | 1.72 | **1.46** |
| 2026-27, to 21 December | 183 | 1.79 | **1.76** |

Estimates are easier to predict than real RAPTOR, so expect a true error of about 1.7 points or
more. Known problems and their solutions are in [DATA_GAPS.md](DATA_GAPS.md).

```bash
python -m history.nba_pie     # from a home computer; NBA.com ignores cloud servers
python -m history.nba_defense --import-json nba_defense_seasons.json   # see history/nba_defense_browser.js
python -m ml.pie_bridge       # writes artifacts/pie_bridge_metrics.json
python -m ml.forecast_current # writes data/player_forecasts.csv
```

NBA.com limits its stats to news or private, non-commercial use, so the downloads go to
`data/nba_com/`, which git ignores. Do not commit them.

## Limitations

Data holes and inaccuracies are tracked in [DATA_GAPS.md](DATA_GAPS.md).


- The salary check relies on the apron room, cap room and exceptions entered. The cap sheet that
  fills them in holds public estimates from one day, so check it before relying on a close result.
  The app does not check contract length limits on exceptions, BYC or sign-and-trade restrictions.
- The lists behind the other trade rules are a snapshot, so a later signing, extension or trade is
  missed until the next [update](#updating-the-data). `backtest/README.md` measures what this gets right and wrong on real trades.
- The API does not use live NBA data. `data/players.csv` is a static snapshot.
  `data/season.json` records which season it covers, and the UI says so when that is not the
  current one. The bundled snapshot is 2026-27, taken on 21 December 2026.
- `data/absent_players.csv` adds 14 players who are under contract but have not played this
  season, such as Jimmy Butler. Their stats are from 2025-26 and the app labels them. Their games
  are cut to the share of the season played so far, so they compare fairly. Their value does not
  allow for the injury or other reason they are out. The file is kept by hand: a player drops out of
  it by himself once he is in `players.csv`.
- 82 of the 500 bundled players have no salary on file, listed with the
  reason in `data/unknown_salaries.csv`. The 75 on two-way deals have no cap hit, so they need no
  matching salary. The other 7 are marked `off roster` by hand and left out of the app, because
  they were waived or their deals ended. ML training fills all 82 with the median.
- The ML model behind the app is a single-season cross-section with a random split, so it
  measures within-season fit, not forecasting. The separate experimental forecast looks
  ahead, but it does not feed any trade value.
- PIE and net rating are not BPM or VORP. PIE gives little credit for defense, and net
  rating reflects teammates, so role players on strong teams score high.
- PIE is itself built from box-score stats, so the model partly reconstructs its target.
- Trade fairness is a linear sum of scores, not market pricing.

## Prerequisites

- Python 3.11+ — CI and the Docker image use 3.12.
- Node.js 18+ and npm — CI and the Docker image use 20.

## Local setup

### Backend

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn webapp:app --reload --host 127.0.0.1 --port 8000
```

This serves `/api/*` immediately.

**`GET /` returns 503 until you build the frontend.** The app serves `frontend/dist/index.html`
and there is no server-rendered fallback, so a fresh clone has nothing to serve at `/` until
`npm run build` has run at least once. The 503 body is plain text explaining how to build;
the `/api/*` routes are unaffected. Use the Vite dev server during development, or build
once for single-port mode.

### Frontend (dev server, proxies `/api` to :8000)

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

### Single-port mode

```bash
cd frontend && npm install && npm run build && cd ..
uvicorn webapp:app --host 127.0.0.1 --port 8000   # http://127.0.0.1:8000
```

### Environment variables

| Variable | Used by | Effect |
|---|---|---|
| `TRADE_EMULATOR_DATA` | `webapp.py` | Path to the player CSV. Defaults to `data/players.csv`. |
| `TRADE_EMULATOR_DATA_DIR` | `cap_sheet.py` and others | Folder with the player, cap sheet and restriction files. Defaults to `data/`. The tests use it. |
| `TRADE_EMULATOR_ML_SCORES` | `trade_logic.py` | Path to the ML scores CSV. Defaults to `data/ml_player_scores.csv`. |
| `PICK_FUTURE_DECAY` | `picks.py` | Per-year pick discount factor. Defaults to `0.94`. |
| `NBA_STATS_SEASON` | `fetch_nba_league_stats.py` | Season id, e.g. `2025-26`. Defaults to the current season. |
| `NBA_STATS_OUT` | `fetch_nba_league_stats.py` | Output CSV path. Defaults to `data/players.csv`. |

## Tests

```bash
pytest tests/ -q
```

[tests/README.md](tests/README.md) says which file tests what and lists the known bugs the tests found.

Tests that name real players use a fixed copy of the data in `tests/fixtures/data`, so updating `data/` cannot
break them. `tests/test_data_files.py` checks the real files instead.

The frontend has its own tests: `cd frontend && npm test`. `App.test.tsx` runs the whole app on a mocked API and
checks that a slow, failed or missing cap sheet never leads to a wrong verdict without a warning.

With the app running, `node scripts/screenshots.mjs` in `frontend/` saves its main states at 1440x900 and 390x844 in
both themes, and fails if one does not show what it should. It needs Playwright, which is not a project dependency:
`npm install --no-save playwright && npx playwright install chromium`.

`node --test scripts/browser-tests.mjs` there uses the running app and the read-only page like a person does: keyboard,
phone, both themes, old and hostile links, and failed answers. It needs both builds, and Playwright too.

The Python tests cover salary-matching limits for each apron tier, cap room and exceptions, pick ownership, expiry and
decay, season rollover, player resolution including duplicate names and Unicode fallback,
HTTP 400 paths, the ML CSV merge, and a full offline training run against
`tests/fixtures/ml_training_tiny.csv` with schema assertions on the baselines, the
cross-validation block, the coefficients, and permutation importance.

API tests inject a synthetic pool through `app.dependency_overrides[get_player_pool]`, so
they need no real data and touch no disk. `tests/test_value_stats.py` covers the column
names, the small-sample adjustment, and that no player under 250 minutes reaches the top 20
of any ranking in the bundled data.

### Coverage

```bash
pytest tests/ -q --cov=. --cov-report=term-missing --cov-config=.coveragerc
```

`.coveragerc` omits `.venv/`, `tests/`, and `scripts/experimental/`. Current numbers:

| Module | Coverage |
|---|---|
| `cba_rules.py` | 99% |
| `season_utils.py` | 100% |
| `picks.py` | 99% |
| `value_stats.py` | 100% |
| `trade_logic.py` | 96% |
| `ml/train_predict_pie.py` | 78% |
| `salary_data.py` | 85% |
| `fetch_nba_league_stats.py` | 72% |
| `webapp.py` | 99% |
| `merge_bref_salaries.py` | 100% |
| `data_update/` | 89% |
| **Repo total** | **82%** |

Contract parsing and name matching are tested on synthetic pages, and the stats fetch with
canned responses. Neither is tested against the live sites.

Known gaps, stated rather than papered over:

- `backtest/` and the offline model scripts in `ml/` are the least covered, at 27% to 81%. The app does not run them.
- Draft-pick valuation is covered end-to-end by `tests/test_pick_valuation.py`, including
  the expiry boundary: `draft_year == league_year` is valid at full value, anything earlier
  (or any draft that is over by today's date) raises `ValueError` and surfaces as a 400.
- The uncovered part of `ml/train_predict_pie.py` is almost entirely `main()`, the CLI
  entry point; `train_and_export()` itself is covered.

## CI

`.github/workflows/ci.yml` runs four independent jobs on every push to `main`/`master`
and on every pull request. They are separate jobs so a Docker failure is distinguishable
from a test failure.

| Job | What it does |
|---|---|
| `backend` | Python 3.12, pip cache, `pytest tests/ -q`. |
| `frontend` | Node 20, npm cache, `npm ci`, `npm run build`, `npm run build:viewer` and `npm test`. |
| `browser` | Builds both pages, starts the app on `tests/fixtures/data`, and runs `scripts/browser-tests.mjs` in Chromium. |
| `docker` | Builds the image via `docker/build-push-action` with buildx and GitHub Actions layer cache, starts the container, polls `/api/health` for up to 30s, then asserts `GET /` and `POST /api/analyze` both return 200 and that the analyze body is well formed. Container logs are printed on both success and failure. |

The Docker smoke test reads two teams and two player IDs from the running API rather than
hardcoding names, so refreshing `data/players.csv` cannot break it.

## Docker

```bash
docker build -t nba-trade-emulator .
docker run --rm -p 8000:8000 nba-trade-emulator
```

Multi-stage: `node:20-alpine` builds the React bundle, then `python:3.12-slim` runs
uvicorn and serves that bundle, so the whole app is on port 8000 with no Node at runtime.
The image contains `webapp.py` and its five local modules, `ml/`, `artifacts/`, `data/`,
and `frontend/dist`.

## Updating the data

Rosters, salaries, cap room, exceptions, roster sizes and the list of vetoes and recent signings come from
one command:

```bash
python -m data_update            # show what would change, write nothing
python -m data_update --apply    # write it to data/
pytest tests/ -q                 # then check, and look at git diff data/
```

It reads 35 pages of [jjnba.com](https://jjnba.com/) (CC BY 4.0), two seconds apart, and prints every change. Run it
after a trade or signing, and daily around the trade deadline.

| It updates | In |
|---|---|
| Teams, salaries, two-way and waived players | `players.csv`, `absent_players.csv`, `unknown_salaries.csv` |
| Apron salary, hard cap, cap room, mid-level, bi-annual, roster size | `team_caps.csv` |
| Trade exceptions | `trade_exceptions.csv` |
| No-trade clauses, vetoes, recent signings and trades | `trade_restrictions.csv` |
| The team of a player with a new extension; a used trade bonus is removed | `trade_salary_terms.csv` |

- **Nothing is written** if a page has changed its layout, is older than the data, or gives an impossible result,
  such as a team over its own hard cap (`data_update/check.py`).
- **Figures from better sources stay.** The site shows some amounts rounded, so an exact figure that rounds to the
  same thing is kept. Restrictions from ESPN or Hoops Rumors stay until their date passes. Where the site
  is believed to be wrong, `data/update_holds.csv` records what it showed, and the hold ends once that changes.
- **"Check by hand"** at the end of the report lists what it could not settle, such as players with no stats.

Not covered: player stats (below), who holds which draft pick (`picks.py`), new trade bonuses and extensions
(`trade_salary_terms.csv`), cash already moved (`team_cash.csv`) and draft rights (`draft_rights.csv`). The last two
come from other sites. For a new season, first update the season in `season.json`, `trade_rules.py`, `cba_rules.py`
and `trade_salary.py`. The command stops if the first two disagree.

## Refreshing player stats

```bash
python fetch_nba_league_stats.py     # stats -> data/players.csv (salaries blank)
python merge_bref_salaries.py        # merge contract dollars into that CSV
python -m ml.train_predict_pie      # regenerate ML scores so columns stay aligned
python -m ml.forecast_current       # forecasts; needs the NBA.com history
python -m ml.player_impact          # impact ratings; needs the NBA.com history
```

The merge reads one contract page per team, about 3.5 minutes at the site's rate limit. It
writes every player left without a salary, and why, to `data/unknown_salaries.csv`. Names
match exactly first, then ignoring a generational suffix that only one side has ("Jimmy
Butler III" and "Jimmy Butler"). Money owed by a former team is ignored.
A refresh overwrites salaries and marks taken from jjnba.com, so run `python -m data_update --apply`
afterwards. Both commands need
the same season: the merge stops if the contract pages have no column for it.

Check the terms of [Basketball-Reference](https://www.sports-reference.com/data_use.html) and
[NBA.com](https://www.nba.com/termsofuse) before refreshing or republishing this data.

The server rereads the player CSV when the file changes, so an edited CSV is picked up without
a restart. `POST /api/reload-pool` clears the cache by hand.

## Disclaimer

Illustrative and educational only. Not legal, cap, or financial advice.
