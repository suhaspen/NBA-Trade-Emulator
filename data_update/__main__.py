"""
Update rosters, salaries, cap room, exceptions, roster sizes and trade restrictions from jjnba.com.

    python -m data_update                    # show what would change, write nothing
    python -m data_update --apply            # write it
    python -m data_update --save-pages DIR   # also keep the pages
    python -m data_update --pages DIR        # read kept pages instead of the site

It downloads 35 pages, two seconds apart. If a page cannot be read in full, or the result breaks a
rule in ``check.py``, nothing is written. Player stats, draft picks, draft rights, cash and trade
bonus terms are not covered: see "Updating the data" in README.md.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from datetime import date
from pathlib import Path

from cap_sheet import DATA
from data_update.check import problems
from data_update.compare import FILES, Update, compare, read_rows
from data_update.pages import League, PageError, Pages, read_league
from picks import OWNERSHIP_AS_OF
from trade_rules import SHEET_SEASON_END

# More players than this leaving every roster at once means a page was misread, not that they were waived.
MOST_OFF_ROSTER = 40


def _off_roster(rows: list[dict[str, str]]) -> int:
    return sum(r["reason"].startswith("off roster") for r in rows)


def blockers(update: Update, league: League, folder: Path, staged: Path, season_end: int, today: date) -> list[str]:
    """Reasons not to write this update."""
    out = problems(staged, season_end, today)
    newest = max(r["as_of"] for r in read_rows(folder / "team_caps.csv")[1])
    if league.updated.isoformat() < newest:
        out.append(f"The pages are from {league.updated}, older than the cap sheet ({newest}).")
    gone = _off_roster(update.rows["unknown_salaries.csv"]) - _off_roster(read_rows(folder / "unknown_salaries.csv")[1])
    if gone > MOST_OFF_ROSTER:
        out.append(f"{gone} players would leave every roster at once, so a page was probably misread.")
    return out


def report(update: Update, league: League, blocked: list[str]) -> str:
    lines = [f"jjnba.com as of {league.updated}"]
    for section in sorted(update.changes):
        lines += ["", f"## {section} ({len(update.changes[section])})", *(f"- {c}" for c in update.changes[section])]
    if not update.changes:
        lines += ["", "No changes."]
    if update.by_hand:
        lines += ["", "## Check by hand", *(f"- {c}" for c in update.by_hand)]
    lines += ["", f"Not covered: player stats, cash sent, draft rights, and draft picks (picks.py, last checked {OWNERSHIP_AS_OF})."]
    if blocked:
        lines += ["", "## Cannot be written", *(f"- {b}" for b in blocked)]
    return "\n".join(lines)


def run(pages: Pages, folder: Path = DATA, *, apply: bool = False, today: date | None = None) -> tuple[str, bool]:
    """The report, and whether the update is sound. Files change only if it is and ``apply`` is set."""
    today = today or date.today()
    season_id = json.loads((folder / "season.json").read_text(encoding="utf-8"))["salary_season"]
    season_end = int(season_id[:4]) + 1
    if season_end != SHEET_SEASON_END:
        raise PageError(f"The data is for {season_id}, but trade_rules.py is set to the season ending {SHEET_SEASON_END}.")
    league = read_league(pages, season_id)
    update = compare(folder, league, season_end, today)
    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp)
        for path in folder.glob("*.*"):
            shutil.copy(path, staged)
        update.write(staged)
        blocked = blockers(update, league, folder, staged, season_end, today)
        if apply and not blocked:
            for name in FILES:
                shutil.copy(staged / name, folder / name)
    return report(update, league, blocked), not blocked


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="write the changes to data/")
    ap.add_argument("--pages", type=Path, help="read saved pages from this folder instead of the site")
    ap.add_argument("--save-pages", type=Path, help="keep a copy of each downloaded page here")
    args = ap.parse_args()
    try:
        text, sound = run(Pages(args.pages, args.save_pages), apply=args.apply)
    except PageError as e:
        sys.exit(f"Nothing written. {e}")
    print(text)
    if not sound:
        sys.exit("\nNothing written.")
    if args.apply:
        from history.quality import refresh

        refresh()
        print("\nWritten. Run pytest, then look at the difference with git diff data/.")
    else:
        print("\nNothing written: this is a preview. Add --apply to write it.")


if __name__ == "__main__":
    main()
