# Test bank

| What | Where | Run it with |
|---|---|---|
| Rules, API, data files, data update | `tests/` | `pytest tests/ -q` |
| Page logic and parts, share links, read-only page | `frontend/src/*.test.ts(x)` | `npm test` in `frontend/` |
| The running app in a browser | `frontend/scripts/browser-tests.mjs` | see below |
| What each state of the app shows | `frontend/scripts/screenshots.mjs` | `node scripts/screenshots.mjs` in `frontend/` |

CI runs the first two. The last two need the app running and Playwright, which is not a project dependency:

```bash
cd frontend && npm ci && npm run build && npm run build:viewer && cd ..
uvicorn webapp:app --port 8000 &
cd frontend && node --test scripts/browser-tests.mjs    # APP_URL sets another address
```

## Where to look for what

| Area | Files |
|---|---|
| Salary rules | `test_cba_rules.py` has worked examples. `test_salary_properties.py` compares 1,200 generated cases with a second version of the rules and checks facts that always hold. |
| Whole trades | `test_trade_properties.py`: random trades of two to eight real teams. The order of teams never matters, and one missing salary never gives a pass or reads as $0. |
| API | `test_api_contract.py`: every route, for all 30 teams. `test_api_bad_input.py`: wrong, extreme and missing input. |
| Reliability | `test_reliability.py`: many requests at once, and data files that change, go missing or are damaged. The browser tests: failed, slow and late answers. |
| Speed | `test_performance.py`, and the last two trade desk tests in the browser. The limits are loose, to catch a change in how the work grows. |
| Security | `test_security.py`: other sites, private files, error text, secrets. `linkSafety.test.ts` and the browser tests: links that carry code. |
| Usability | The browser tests: axe-core's WCAG 2.2 AA rules in both themes, keyboard, screen reader messages, touch sizes, zoom, reduced motion. `parts.test.tsx`: names and words of each part. |
| Forms and links | `formInput.test.ts`, `linkSafety.test.ts` |

`trade_builder.py` makes trades from the fixed data in `fixtures/data`. Random cases use fixed seeds, so every run is
the same.

## What the test bank found

A test of right behavior that the app does not have yet is marked as a known bug: `@known_bug` in Python, `test.fails`
in `formInput.test.ts`, `knownBug` in the browser tests. When the bug is fixed the marked test fails, so the mark and
the line here have to go with it.

| Known bug | Test |
|---|---|
| Without `trade_restrictions.csv`, a trade that needs a player's consent is called allowed, and nothing says that vetoes were not checked. | `test_reliability.py` |
| A typed name with no Latin letters, such as `李` or `!!!`, picks the first player on the team. | `test_api_bad_input.py` |
| An unknown tier is read as below the first apron, and nothing says so. | `test_api_bad_input.py` |
| `match_salary_mm` accepts negative and huge amounts. | `test_api_bad_input.py` |
| Player search reads its text as a regular expression: `(` gives a 500 and `.` matches everyone. | `test_api_bad_input.py` |
| `NaN` and infinity give a 500 instead of a reason. | `test_api_bad_input.py` |
| The list of picks has no limit. | `test_performance.py` |
| A decimal comma is dropped, so `1,5` in an amount means $15M. | `formInput.test.ts` |
| The share buttons and cash rows are less than 44px high on a phone. | `browser-tests.mjs` |
| A pressed button shrinks even with reduced motion. | `browser-tests.mjs` |
