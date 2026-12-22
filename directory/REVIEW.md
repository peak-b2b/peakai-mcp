# Directory review notes (auto-rejected 16 Dec) and what the directory version changes

Submitted 3 Dec as "PeakAI MCP" on mcp.linkedinenrich.com. Notes as reported by Arpan on 20 Dec.

| Note | Directory version |
|---|---|
| 1. Tool text tells Claude to call other tools first | Descriptions say only what the tool does, its cost and when it helps. Result `note` fields with next-step tips are dropped. Server instructions list facts only. |
| 2. Listing describes less than the tools do (search and export save data and spend credits) | Every tool states free or credits. Tools that save a search or spend credits are not marked read-only. DIRECTORY_LISTING.md has a reads/writes section. |
| 3. No data source, legal basis or opt-out | Opt-out: thepeakai.com/data-deletion. Data sources and legal basis: open, for Bob (legal basis from a lawyer). |
| 4. Personal fields | Work email is the default. Mobile numbers and personal emails are returned only when the user asks (find_phone, find_personal_email, or phone_no / email in types). Personal email fields are removed from any result whose call didn't ask for them. Bob's call (20 Dec): keep personal email on request, though it may still draw this note. |
| 5. Looking up private people | No reverse_lookup, no enrich_profile. Director (DIN) lookups left out for now. |
| 6. Looks scraped from LinkedIn | No full profiles. Look-alike search returns only name, title and company of the starting person. Profile URLs are an input only. Listing copy does not promise profile data. Where the data comes from still has to be stated truthfully. |

## Added 22 Dec: team tools (Bob)

team_usage and invite_teammate joined the directory version, so it has 14 tools. They follow the notes above: no tool is told to call another, both say they are free, invite_teammate is not marked read-only and says it emails someone, and the listing's reads/writes section covers them. Both only work for an organisation admin, so a reviewer account that isn't one gets a clear refusal.
