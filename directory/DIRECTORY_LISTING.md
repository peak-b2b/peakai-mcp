# PeakAI: directory version listing

For the Claude Connectors Directory submission of the directory version
(src/directory.ts). The full 18-tool server stays available as a custom
connector at https://mcp.linkedinenrich.com/mcp.

## Server URL
https://mcp.thepeakai.com/mcp

## Name
PeakAI

## One-line description
Find business contacts and their verified work emails, right inside Claude.

## Short description
PeakAI helps sales and recruiting teams reach the right people. Search for business contacts by role, seniority, industry, location and company size, or search companies, then get the work email of the people you pick. A mobile number or personal email is returned only when you ask for one. Organisation admins can also see how many credits each teammate used and invite teammates. Searching companies, listing filters, checking your balance and the team tools are free. People search, look-alike search and each contact found use your PeakAI credits; lookups that find nothing cost 0. Searches are saved to your history. Sign in with your PeakAI account to connect.

## What it reads and writes
- Reads: company and business contact data, your balance and your past searches. For organisation admins: their teammates' email addresses, roles, usage and credit limits, and pending invites.
- Writes: people, look-alike and company searches and exports are saved to your PeakAI history, and paid lookups spend your credits. For organisation admins: a teammate invite adds a pending member to the organisation and emails that person. It is sent only after you confirm the address.
- Not available in this version: reverse lookups (phone or email in, person out) and full profiles.

## Where the data comes from
Contact information revealed through our tool is fetched from third-party or publicly available data sources on a best-effort basis.

(Word for word from https://thepeakai.com/privacy, section 4, as of 20 Dec 2026.)

## Legal basis

## Removal (opt-out)
Anyone can ask for their contact details to be removed at https://thepeakai.com/data-deletion. PeakAI confirms the request by email and deletes the data within 30 days.

## Example prompts
1. Find heads of sales at fintech companies in Bangalore.
2. Find 10 software companies with 51-200 employees.
3. Get the work email for the VP Marketing at Freshworks.
4. Find VPs of sales at staffing companies in London and export their work emails.
5. How many credits do I have left?

## Links
- Privacy policy: https://thepeakai.com/privacy
- Data removal: https://thepeakai.com/data-deletion
- Support email: support@thepeakai.com
- Website: https://thepeakai.com

## Logo
- peakai-logo.svg and peakai-logo-512.png in this folder.

## Tools (14)
Free: get_balance, search_filters, recent_searches, company_search (by industry, size and keyword; location is not available in this version).
Free, organisation admins only: team_usage, invite_teammate.
Use credits: lead_search, lookalike_search, lead_enrich, export_leads, find_work_email, find_phone, find_personal_email, bulk_lookup.
