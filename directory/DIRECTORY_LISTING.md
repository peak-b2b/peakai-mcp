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
PeakAI helps sales and recruiting teams reach the right people. Search for business contacts by role, seniority, industry, location and company size, or search companies, then get the work email of the people you pick. A mobile number or personal email is returned only when you ask for one. Organisation admins can also see how many credits each teammate used and invite teammates. Searching companies, listing filters, checking your balance and the team tools are free. People search, look-alike search and each contact found use your PeakAI credits; lookups that find nothing cost 0. Searches are saved to your history. In Claude, people search also shows a table: each work email and phone number has a Reveal button, with the prices in credits at the top, and you can tick several people and get their work emails, phone numbers or both in one press, with the highest total shown first. What is on the table can be saved as a sheet, free. The table itself spends nothing until you press. Exports and bulk lookups show in the same table. Sign in with your PeakAI account to connect.

## What it reads and writes
- Reads: company and business contact data, your balance and your past searches. For organisation admins: their teammates' email addresses, roles, usage and credit limits, and pending invites.
- Writes: people, look-alike and company searches and exports are saved to your PeakAI history, and paid lookups spend your credits. For organisation admins: a teammate invite adds a pending member to the organisation and emails that person. It is sent only after you confirm the address.
- The people table: opening it reads your balance, prices and the contacts you already paid for, free. Pressing Reveal email or Reveal phone number spends the price shown on the table, only if a contact is found. For several ticked people the table shows the most that press can cost; contacts already paid for are left out, and people with nothing found cost 0. Pressing Next adds people from the same search to your history and costs at most the credits on the button. A contact paid for on the table is not charged again. Download saves the people on the table, with the contacts already paid for, as a CSV file on the user's device, after Claude asks; it is free and looks nothing up.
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

## Screenshots (needed now, because the connector shows a table)
The directory asks for 3 to 5 PNG pictures, each at least 1000 px wide, cropped to the table only, with the prompt written separately. No video. No separate phone pictures. Take them in Claude once the table is live there, and show no real person's name, email or phone number.
1. The table after a search. Prompt: Find heads of sales at fintech companies in Bangalore.
2. Three people ticked, with the three buttons that show the total, and a work email already on the table. Prompt: Find 10 VPs of sales at software companies in Mumbai.
3. The table after Next, with more people. Prompt: Find marketing directors at logistics companies in Delhi.

## Allowed link
- https://build.thepeakai.com (the "Open in PeakAI" link on the table). With it listed, Claude opens the link without asking first.

## Tools (17: 14 in the chat, 3 behind the table's buttons)
Free: get_balance, search_filters, recent_searches, company_search (by industry, size and keyword; location is not available in this version).
Free, organisation admins only: team_usage, invite_teammate.
Use credits: lead_search, lookalike_search, lead_enrich, export_leads, find_work_email, find_phone, find_personal_email, bulk_lookup.
Used only by the people table, hidden from the AI: people_table_state (free), people_table_contact and people_table_next (use credits, when the user presses the button).
