# PeakAI MCP price record

What each tool costs, read from peakai-backend code (commit 0039357, 14 Dec 2026).
Live check not run yet: no test account token. Arpan's 12 Dec live numbers are in the last column.

Prices for lookups are set per account. `get_balance` returns them under `pricing`
(phone_no, email, work_email, enrich, reverse_lookup). Director (DIN) prices are not in that list yet.

| Tool | Charge (code) | Default if account has no price | Not found | Arpan 12 Dec |
|---|---|---|---|---|
| get_balance, search_filters, recent_searches, company_search, team_usage, invite_teammate | free | - | - | 0 |
| find_phone | pricing.phone_no | account price | 0 | - |
| find_personal_email | pricing.email | account price | 0 | 1 |
| find_work_email | pricing.work_email | account price | 0 | 1 (repeat also 1) |
| find_director_phone | din_phone price | 5 (user), phone price (org) | 0 | 10 |
| find_director_email | din_email price | 1 (user), email price (org) | 0 | - |
| reverse_lookup | pricing.reverse_lookup | 1 | 0 | - |
| enrich_profile | pricing.enrich | 1 | 0 | 1 |
| bulk_lookup | per hit, same price as the single lookup type | - | 0 per miss | work_email 1/hit |
| lead_search | ceil(rows x 0.5), up to 25 rows per call | - | 0 rows = 0 | 0.5/row ceil |
| lookalike_search | same as lead_search | - | - | - |
| lead_enrich | per found contact type | - | 0 | work_email 1 found / 0 not found |
| export_leads | reveal per found contact; row fee max(2, floor(rows x 0.5)) only on rows never returned or exported before | - | - | no types = 0 |

Repeat rule: a repeat lookup of the same contact is charged again, except org accounts that paid
for the same contact and type in the last 28 days. DIN lookups have no repeat discount.

Mismatches to check:
- Director phone: website page says 7, Arpan measured 10, code default is 5. It is a per account price.
- The balance endpoint does not return DIN prices, so tool descriptions can't show them per account yet (backend change).
- lead_search charges on every returned row. Fetching the same page again may charge again (not tested live).
