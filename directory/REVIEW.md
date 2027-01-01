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

## Added 22 Dec: fixes from live tests of the listed version (Arpan, 20 Dec)

- lookalike_search now uses the starting person's location, as its description says. The location shows in the result only as the filter that was used (note 6).
- bulk_lookup counts different spellings of one profile URL as one profile, so it is charged once.
- export_leads shows the row fee and the contacts found, and says reveals are charged separately, instead of "Charged 0 credits" (note 2).
- company_search is not marked read-only, because it saves the search (note 2). Its location filter is left out: the backend matches any office, so Germany returned Microsoft, IBM and PepsiCo (seen again 22 Dec). Put it back when the backend matches head office.
- get_balance leaves out the reverse lookup price, and find_phone says "mobile number" only.
- The two example prompts that failed are replaced.
- Legal basis is still empty in the listing: Bob's call.

## Added 2 Jan: the people table (Bob)

People search also draws a table in the chat, so the listing is now for a connector with a screen (an MCP App) and needs screenshots.

- Three tools are only for the table's buttons and are marked so the AI doesn't see them. Their texts say what they do and cost, and name no other tool (note 1). The two that spend credits are not marked read-only (note 2).
- Phone numbers: there is a phone button on every row, and a number is looked up only when the user presses it (note 4). This may still draw that note.
- 2.13.1: the Next button offers the right number of people until the end of the search (it stopped early, for example after 100 of 240). The chat's answer says 0 credits for a page asked for again. No tool added or removed; the page parameter of lead_search now says to send the same search_id.
- 2.13.0: ticks on the table get several work emails, phone numbers or both in one press. Same three button tools, no new one: people_table_contact also takes up to 10 ticked people per call. export_leads and bulk_lookup now draw the same table too; what they return and charge is unchanged. Buttons say Reveal, and the prices are in a line at the top, under the column titles and at the bottom. Download saves a CSV through Claude's own download question.
- Open question: Claude's help page says purchases through screens in the chat aren't supported. The table spends credits the user already has and sells none, but a reviewer may ask.
