# Directory review notes (auto-rejected 16 Dec) and what the directory version changes

Submitted 3 Dec as "PeakAI MCP" on mcp.linkedinenrich.com. Notes as reported by Arpan on 20 Dec.

| Note | Directory version |
|---|---|
| 1. Tool text tells Claude to call other tools first | Descriptions say only what the tool does, its cost and when it helps. Result `note` fields with next-step tips are dropped. Server instructions list facts only. |
| 2. Listing describes less than the tools do (search and export save data and spend credits) | Every tool states free or credits. Tools that save a search or spend credits are not marked read-only. DIRECTORY_LISTING.md has a reads/writes section. |
| 3. No data source, legal basis or opt-out | Opt-out: thepeakai.com/data-deletion. Data sources and legal basis: open, for Bob (legal basis from a lawyer). |
| 4. Personal fields | No find_personal_email. lead_enrich, export_leads and bulk_lookup accept only work_email and phone_no; personal email fields are removed from every result. Work email is the default; phones are described as mobile numbers and returned only when asked. |
| 5. Looking up private people | No reverse_lookup, no enrich_profile. Director (DIN) lookups left out for now. |
| 6. Looks scraped from LinkedIn | No full profiles. Look-alike search returns only name, title and company of the starting person. Profile URLs are an input only. Listing copy does not promise profile data. Where the data comes from still has to be stated truthfully. |
