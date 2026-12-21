# Promtek Hub: setup guide

This guide takes you from nothing to a working hub at a web address your team can open, signed in with their Promtek Google accounts. Nothing here costs money.

Allow about an hour and a half the first time. Do the steps in order: some later steps need values from earlier ones.

What you'll end up with:

- A web app that runs on Cloudflare. Everyone at Promtek, in the UK and Promtek Africa, signs in with Google and sees their level, title, ELO rank and a breakdown of which time logs earned which XP.
- A database (Cloudflare D1) holding an XP ledger with one row per Tempo worklog.
- A background job every 2 minutes that picks up new and edited Tempo worklogs and removes XP for deleted ones. On the hour it also records finished jobs, and the ELO engine rates them once their time has settled.

Cloudflare's dashboard moves things around occasionally. If a menu name below doesn't match exactly, look for the nearest equivalent; the steps themselves don't change.

---

## Part 1: Cloudflare account and Zero Trust

1. Go to https://dash.cloudflare.com/sign-up and create an account with a Promtek email address (for example an IT or admin mailbox you control), so it isn't tied to a personal account.
2. In the dashboard, open **Workers & Pages** once. This creates your free `workers.dev` subdomain. If it asks you to choose one, pick something like `promtek`. Your hub's address will then be `https://promtek-hub.promtek.workers.dev`.
3. Open **Zero Trust** from the left-hand menu. Choose a **team name** such as `promtek`; this becomes `promtek.cloudflareaccess.com`. Write it down, because you'll need it in Parts 2 and 6.
4. Choose the **Free** plan (up to 50 users). Cloudflare may ask for a payment card even on the free plan; you won't be charged while you stay within it.

## Part 2: Google sign-in

This lets people log in with the same Google account they use for Atlassian and Google Workspace. Do it signed into Google with your Workspace admin account.

5. Go to https://console.cloud.google.com and create a new project called `Promtek Hub Login`.
6. Open **APIs & Services → OAuth consent screen**. In newer versions of the console this is called **Google Auth Platform**, with **Branding** and **Audience** pages.
   - Set the user type (audience) to **Internal**. This means only accounts in your Promtek Google Workspace can use it.
   - App name: `Promtek Hub`. Add your email as the support and developer contact. Save.
7. Open **Credentials** (or **Clients**) → **Create credentials → OAuth client ID**.
   - Application type: **Web application**. Name: `Cloudflare Access`.
   - **Authorised JavaScript origins**: `https://YOUR-TEAM-NAME.cloudflareaccess.com`
   - **Authorised redirect URIs**: `https://YOUR-TEAM-NAME.cloudflareaccess.com/cdn-cgi/access/callback`
   - Replace `YOUR-TEAM-NAME` with the team name from step 3. Create it, then copy the **Client ID** and **Client secret**.
8. Back in Cloudflare **Zero Trust**, go to **Settings → Authentication → Login methods**. In newer dashboards this is **Integrations → Identity providers**. Choose **Add new → Google**, paste the Client ID and Client secret, and save.
9. Select **Test** next to the Google login method. You should see a Google sign-in, then a success page.

## Part 3: Put the code on GitHub

10. On GitHub, create a new **private** repository called `promtek-hub`. It's safe for the code to be private or public, since no tokens are stored in it, but private is the sensible default for a company tool.
11. Upload everything in this folder to the repository. The GitHub website lets you drag and drop files: **Add file → Upload files**. Keep the folder structure (`src/`, `public/` and so on) and include the hidden `.gitignore` file.

## Part 4: Create the database

12. In the Cloudflare dashboard, go to **Storage & databases → D1 SQL database → Create database**. Name it `promtek-hub` and create it.
13. On the database's page, copy the **Database ID** (a long string of letters and numbers).
14. In your GitHub repository, open `wrangler.jsonc`, select the pencil icon to edit, and replace `PASTE_YOUR_D1_DATABASE_ID_HERE` with the Database ID. Commit the change.
15. Back in the D1 database page, open the **Console** tab. Paste the whole of `schema.sql` in and select **Execute**. Then do the same with each of `schema-002.sql` (roles, snapshots and alerts), `schema-003.sql` (completed job tracking), `schema-004.sql` (stage-level data), `schema-005.sql` (point of work assessments) `schema-006.sql` (vehicles, IT support and tile layouts) and `schema-007.sql` (8x8 calls). Afterwards, the **Tables** tab should list `employees`, `jobs`, `xp_ledger`, `unmatched_worklogs`, `sync_state`, `weekly_snapshots`, `alerts`, `completed_jobs`, `pow_forms`, `ra_library`, `vehicles`, `vehicle_bookings`, `vehicle_checks`, `vehicle_defects`, `it_request_types`, `user_prefs`, `call_customers` and `call_actions`.

    If the console rejects the file because of the comment lines, delete the lines starting with `--` and run it again, or run one statement at a time.

    **Already set the database up before?** Run just the newer files; they only add the new pieces and leave your data alone.

## Part 5: Deploy the hub

16. Go to **Workers & Pages → Create → Workers → Import a repository**. Connect your GitHub account when asked (you can limit access to just the `promtek-hub` repo) and choose the repository.
17. On the build settings screen:
    - **Project name** must be `promtek-hub`, matching the `name` in `wrangler.jsonc`.
    - Leave the build command empty.
    - The deploy command should be `npx wrangler deploy` (the default).
    - Select **Deploy**.

    From now on, every commit to the repository deploys automatically.
18. When the deploy finishes, open the Worker, go to **Settings → Variables and secrets**, and add two variables of type **Secret**:
    - `JIRA_API_TOKEN`: the Jira API token from your existing Apps Scripts.
    - `TEMPO_API_TOKEN`: the Tempo API token from your existing Apps Scripts.

    Secrets stay in Cloudflare and survive every future deploy. The other settings (Jira URL, admin email, field IDs) are plain values in `wrangler.jsonc`.

## Part 6: Put the hub behind Google sign-in

19. In the Worker, open the **Access** tab and select **Protect this Worker behind Access**.
    - Choose **All traffic**.
    - For the authentication policy, choose **Email domain** and enter `promtek.com`. Add a second **Email domain** rule (an "Include" of the same policy) for `promtek.co.za`, so Promtek Africa can sign in too.
    - Select **Apply Access**.
20. Go to **Zero Trust → Access → Applications** and open the application that was just created for `promtek-hub`.
    - Under **Login methods**, tick only **Google**, and turn on **Instant Auth** (sometimes worded "skip identity provider selection"). People then go straight to Google instead of seeing a choice screen.
    - Set the **session duration** to something like **1 month**, so engineers aren't asked to sign in every day.
    - Copy the **Application Audience (AUD) Tag**, shown on the application's overview or basic information page.
21. In GitHub, edit `wrangler.jsonc` again:
    - `ACCESS_TEAM_DOMAIN` → `https://YOUR-TEAM-NAME.cloudflareaccess.com`
    - `ACCESS_AUD` → the AUD tag you just copied
    - Check `ADMIN_EMAILS` has your email. To add another admin, separate emails with commas.
    - `ALLOWED_EMAIL_DOMAIN` lists the email domains that can use the hub, separated by commas: `promtek.com,promtek.co.za`.

    Commit the change and wait a minute for the automatic deploy.

## Part 7: First sign-in

22. Open `https://promtek-hub.YOUR-SUBDOMAIN.workers.dev`. You should be sent to Google, then land on the hub.
23. Add everyone under **Admin, Employees**: name, work email, Jira account ID, department, who they report to, access and teams, and contracted hours. Your own record links to your sign-in by its email.

## Part 8: Invite the team

26. Send everyone the link. The first time each person signs in, the hub matches their Google email to their Atlassian account and links them.
    - If someone's account doesn't match (for example, they use a different email in Jira), link them by hand under **Admin → Link a Google account**.
27. Promtek Hub installs as an app on phones and computers, with its own icon and window:
    - **iPhone:** open the link in **Safari**, tap **Share**, then **Add to Home Screen**.
    - **Android:** open it in **Chrome** and tap **Install** when prompted. You can also use the **⋮** menu → **Install app**, or the account menu (tap your initials) → **Install the app**.
    - **Windows or Mac:** open it in **Chrome** or **Edge** and click the install icon at the right-hand end of the address bar, or use the account menu → **Install the app**. It then opens in its own window and can be pinned to the taskbar or dock.

## Part 10: Roles, reports and alerts

Everything below is already in the app; this explains how to set it up.

### Where the settings are

The **Admin** tile holds the things that span the whole hub: sync and the XP ledger, roles, the engineer list, alerts and account linking. Everything that belongs to one app lives behind a **cog** in that app's header, visible to admins only: the RA and SSOW list in Point of work, the fleet in Vehicles, the 8x8 connection and extensions in 8x8 calls, the request type mapping in IT support, the equipment library in Obsolescence, and job tracking and snapshots in Reports.

### Employees

Employees are managed in the hub, under **Admin, Employees**. Each person has one page covering everything the apps use: name, email, pronouns, job title, team, who they report to, their order on the chart, their role in the hub, XP rate, ELO, Jira account ID, 8x8 extension, chart badges and notes.

**XP Rate on Jira items.** An item's XP Rate field in Jira (0 for no XP, 0.5 for half, and so on) scales the XP its time earns. If `FIELD_XP_OVERRIDE` or `FIELD_ELO` isn't set for the Worker, Promtek's own fields are used (`customfield_16566` and `customfield_15378`). Time earns the XP Rate its item had on the day the time was logged. The hub reads each item's XP Rate history from Jira (its changelog) as well as the changes made in the hub. Every morning the items with time logged in the last 90 days are checked against it, and any time that earned at the wrong rate is worked out again; **Check XP rates** in Admin does the same straight away and names the items it corrected. **Correct all past XP** checks every item ever logged to, about 100 items every couple of minutes in the background; press it again to see how far it has got. If `FIELD_XP_OVERRIDE` points at a different field from the one Log time shows (`customfield_16566`), Check XP rates says so.

**Setting XP Rates from the hub.** Run `schema-058.sql` in the D1 console first. Under **Admin, XP rates**, search for any Jira item, choose **Change** and set its XP Rate as a percentage of the usual (0% to 500%; 100% is the usual and clears the field). It's saved to the item's XP Rate field in Jira, with who changed it and why in the audit log under XP rates. A change starts today, so time already logged keeps the XP it earned, unless **Also apply to time already logged on it** is ticked, in which case everyone's time on it is worked out again. The section lists every open item not at 100% and the recent changes. Items above 100% show to everyone at the top of **Log time** under **Bonus XP**, and with a green ★ badge wherever they appear in the picker, so a job nobody picks up (the dishes, housekeeping) can be made worth doing.

**XP rate** is the base XP per hour. Engineers are on 60, and their rate rises and falls with the difficulty of the job against their own ELO. Admin staff are on 75, since they get no ELO adjustment.

**Pictures** are added on the same page and appear on the company chart. They are squared off and shrunk in the browser before saving, so a phone photo is fine.

**Badges** mark the people to go to in an emergency: first aider, mental health first aider, fire marshal, evacuation warden, defibrillator trained, and health and safety trained. They show as white discs on the nameplate.

**Adding someone** before their Atlassian account exists is fine: leave the Jira account ID blank and they are marked as pending. Filling it in later moves their history across with them.

**Removing someone** offers two things: hide them and keep their XP history, or remove them and it entirely.

**Viewing as someone, and helping them.** Developers can view the hub as someone else (account menu, View as someone else). It's read-only: you see what they see, and nothing can be changed. Owen alone (set `REMOTE_HELP_EMAILS` to change who) also sees **Make changes for them** on the bar at the top.
- **What it does:** with it on, the bar turns red and anything done goes through as that person. That includes logging or fixing their time, filling in their forms, changing items, and acknowledging on their behalf.
- **The record:** each change is in the audit log under their name, with "Made by Owen Hume while viewing the hub as them". Jira changes are made as Owen, not as them.
- **Turning it off:** it turns itself off after an hour, when you view as someone else, or when you stop viewing as them. **Turn changes off** stops it straight away.
- **What still needs their own sign-in:** setting their tablet PIN and connecting their Jira account.

**Who's using the hub** (Admin, admins only) lists each tile with how many times it was opened and by how many people over the last 7, 30 or 90 days, including tiles nobody has opened, and each person with when they last opened the hub, how many days they've used it, and the tile they use most. A page counts once every few minutes per person, so moving around inside it doesn't add up, and a developer viewing as someone isn't counted. Counts are kept for 400 days.

### The company chart

The **Company chart** tile draws the org chart from the employee list, so it follows along as people join, change role or leave. Job titles, teams, reporting lines, pictures and badges are all set on each person under **Admin, Employees**.

**Layout.** Departments run across as columns: Operations, Marketing, Sales, Service, Projects, Condor, IT and Rhapsodi. Levels run down as rows: Directors, General managers, Managers and leads, and Team. Each person has one full card, at their department and level. Under **On the company chart** on their employee record:
- **Level** sets their row. Left as "Worked out", someone with no manager is a director, someone reporting to a director or with people reporting to them is a manager, and everyone else is in the team.
- **Seniority within the team** (Senior, Standard, Apprentice) groups a team, most senior first, with a gap between groups.
- **Covers** (shown once Level is Director) makes a director's card stretch across those departments. Columns are arranged so each director's departments sit together, in the order the directors are on the chart.
- **Ceremonial director** (also only for directors) puts them in a column of their own at the right, lighter, with no lines.
- **Promtek Africa** adds an SA badge.
- **Other roles** (up to four) each show as a dashed card in that role's department, level and seniority, reporting to the person chosen for that role. Their full card says "Also: …".

Directors, general managers and managers who share a column sit side by side, and each has their own height in the gap below their row, so their lines never run together.

**Lines.** Each team has one line, to the manager it reports to: within its column, straight down from a director's card, or from the row just above along the gap between rows. A team whose manager is anywhere else is labelled "Reports to …" instead, so no line crosses the chart. A dashed line or card is a second role. Tapping someone shows who they report to and who reports to them, and fades everyone else. Tap again to clear.

**Order.** Within a team, people read left to right then down. Admins and developers set the order with **Arrange the order** on the chart itself; saving someone's employee record leaves it as arranged.

**Download as an image** saves a PNG of the chart exactly as drawn, at twice screen resolution, for pasting into documents or the ISMS.

**Back.** The arrow at the top left goes back a page: from something opened within a tile (an item, a ticket, a sub-task, an assessment) to what was open before it, and from one of a tile's tabs to the tab before, then to the tile's first view and home. The phone's or browser's own back does the same.

**Downloads.** Everything the hub saves (the chart image, the WIP workbook, CSVs, certificates, release notes) says "Downloading" and then "Downloaded" with the file's name, which matters in the installed app, where there's no download bar. Files from the server are fetched first, so "Downloaded" only shows once the file has arrived. In the installed app on an iPhone or iPad, the share sheet opens instead, for Save to Files.

Someone new with no manager and no level appears on the Directors row, which makes them easy to spot until they're set up.

### Roles

Access is set with **groups** (roles) and **teams**. A person can be in any number of each. What each role and team can open starts from the defaults below, and admins can change it under **Admin → Who can use what** (see below).

- **Everyone:** their own XP, time and profile, the leaderboard (with everyone's level and level title), and the tiles for their teams.
- **Admin:** everything, including Admin, every settings cog, the audit log, employees, vehicles and issuing the company chart.
- **Management:** sees and acts on every team: reports, approvals, disputes, modifiers, count checks, Condor triage and planning, quotes and the XP shop preview.
- **Team lead:** the same as Management, but their own lists ("Waiting for you", approvals, the Reports team picker) and their team's alerts are for the teams they lead. They can still act on another team's item when needed.
- **Sales:** starts and edits quotes.
- **Developer:** the hub's technical side of Admin, meaning sync status, Bitbucket and connection tests, and nothing else there.

Teams are Projecting, Service, Condor, Sales and Marketing. They decide which tiles someone sees by default (for example the Condor team's view of Condor) and whose alerts reach them. A Team lead also has the teams they lead ticked under **Leads**; they can only lead teams they're in. Modifiers can be seen and decided only by the person, their supervisor, a lead of one of their teams, Management and admins.

Set all of this on each person under **Admin → Employees**. Changes to anyone's groups or teams are recorded in the audit log.  Your own email stays in `ADMIN_EMAILS` in `wrangler.jsonc` as a fallback, so you can't lock yourself out.

### Who can use what

**Admin → Who can use what** lists every tile, then the parts inside tiles that are only for some people. For each one, choose **Everyone** (tiles only) or any mix of roles, teams and **Leads of** a team; the count and names of who that comes to update as you tick, before saving. Each change is in the audit log, takes effect within about half a minute, and **Back to how it started** returns it to the default. A tile's own settings cog shows the same for that tile.

- A tile someone can't open is hidden from their home screen, and the hub refuses its requests: Condor (the team's view: everyone else only gets the customers), Jobs, Obsolescence, Point of work, PSC, Service contracts, Capacity, WIP, Invoicing, IT support, Requests, Feedback, Vehicles, Employee of the Quarter, the XP shop and Reports. XP & rank, My time, Sales, 8x8 calls and the Company chart are only hidden, because other parts of the hub (logging time, the home screen) use them.
- Inside the tiles: Team oversight, Build quotes, Condor planning, Employee of the Quarter results, Change the WIP (including payment terms), Contract insights, Feedback moderation and Developer tools.
- Admins always have everything, and the Admin tile and Admin permission can't be changed, so nobody can lock themselves out.
- **Tile admins**, at the bottom, name people for one tile at a time, whatever their role. A tile admin can open that tile, has everything inside it (every permission that belongs to the tile), and sees both the UK and South Africa there. It's also under each tile's settings cog. Use it for someone who needs, say, both countries' service contracts without being a manager.

### UK and South Africa

The hub is split between Promtek UK and Promtek Africa. Someone's country is the **Promtek Africa** tick on their employee record.

- **Split tiles:** Jobs, Sales (quotes and prospects), Service contracts, PSC, Capacity, Invoicing, Vehicles, 8x8 calls and Customers. People see their own country's customers and items, and nothing of the other country's. Everything else (the company chart, leaderboards, training, IMS and so on) is for the whole company. The WIP keeps its own UK/SA switch.
- **Who sees both:** admins, Management and developers everywhere, and tile admins in their tile.
- **How an item's country is known:** its customer project's Jira category (Promtek UK Customers or Promtek SA Customers). PSC items on the PSC board go by the customer their Organization matches; until one is matched, both countries see them. A quote for a new potential customer goes by who started it. Capacity and the 8x8 everyone view go by the person. Each vehicle has a **Country** on Admin → Vehicles (UK until set).
- **Involve user from SA / UK:** every PSC item and every job has this button. It lists the other country's people who can open that tile; whoever is picked sees that one item in their lists and works on it like their own (commenting, logging time, changing it). The names involved show on the item, with a × to stop involving someone. Each change is in the audit log.
- **Alert emails** for PSCs and service contracts go to the Service team of the customer's country (falling back to everyone in the usual list if that country has nobody in Service). The home screen's PSC, order and contract alerts follow the same split.
- **Theme:** Promtek Africa's people have the hub in green instead of blue, in light and dark.

**Setting it up:** run `schema-075.sql` in the D1 console, tick **Promtek Africa** for each South African employee, and set each South African vehicle's country under Admin → Vehicles.

### Reports

Team leads, Management and admins get a **Reports** tile showing hours, XP, worklogs and days logged per person per week, with columns for however many weeks you pick. Hours under 20 in a week are highlighted, and the last column shows how long after doing the work people record it, which is the number to watch if the goal is better logging. Reports and the XP page's leaderboard can be filtered by team; a lead's reports open on the team they lead.

**By day** (on the Effort tab, or tapping a week's date) shows one week day by day. Each person gets a card with a bar for each day, built from their time logs, the same as on My time.
- Each piece of a bar is one time log; tap it to see the job, what was done, how long it took and when it started.
- Lunch and breaks show striped and aren't counted in the hours.
- Weekends show only if someone worked one, and a day someone doesn't normally work is greyed.
- The arrows move between weeks. The total shows red when a past week came in under 90% of the person's usual hours.

**Overtime balance.** Both views show each person's overtime balance as it stands today: the same running balance they see on My time, worked out the same way. Hovering shows when it runs from and any TOIL taken, and working days left unlogged are noted under it. Anyone who can open Reports sees it (team leads, Management and admins to begin with). People who have left don't have one.

Selecting a name opens that engineer: weekly hours, level and ELO history, what they spent the most time on, and their recent logs. Three CSV exports cover the raw time logs, the weekly summary and the snapshots.

Every Monday morning the hub records a snapshot of everyone's XP, level, ELO and effort for the week just gone, so the history survives even as the numbers move. There's a button on the Admin page if you ever need to record one by hand.

### Quoting data

The **Quoting** tab on the Reports page compares finished customer work with what it was estimated to take:

- **How long jobs of each size really take**, per discipline, grouped by their estimate: up to a day, three days, a week, two weeks, a month, and longer. Where the median actual and the median estimate differ consistently, estimates of that size are running light or heavy.
- **By customer** and **by team**, showing where work routinely runs over or under.
- The recently finished list, and a CSV of everything recorded.

Every hour the hub records customer orders that have reached a Done status, along with their Category items and stages. A category's estimate is its Original Estimate, with base sprints used only for older categories that have no Original Estimate. Category items are also recorded as soon as they are done themselves, without waiting for the order to close, and the latest move into Done counts as the finish date. Stage time rolls up into its category, since that's the level each is estimated at. Legacy epics with no Category items are still recorded but marked, so they don't distort the bands.

Items are rated **good** when they have an estimate and believable hours; anything else is excluded from the medians unless you tick "Include patchy data". None of this changes XP or ELO.

To build a starting set, open **Admin → Completed job tracking**, choose how far back to go and select **Start backfill**. It works backwards a batch at a time in the background, so it takes a while on a few years of history, and the Admin page shows how far it has reached.

### Stage-level estimating

Stages almost never carry an estimate of their own, so the **Stages** tab builds one from what actually happened. Stages are grouped by issue type, using the types quotes use. Older orders used the same stages without "New" in front and with no category layer, and they count too:

| Older order | Quote stage |
|---|---|
| Design, Purchase Order, Build, Configuration & Test, Dispatch | New Design, New Purchase Order, New Build, New Configuration & Testing, New Dispatch (Hardware) |
| Storaweigh Software Development, Kestrel Software Development | New Software Development (Software) |
| Commissioning Site Visit | New Order Site Visit (Site visit) |
| Condor Development | New Condor Development (Condor) |
| Download Phase | New Download Phase: Condor on an order with Condor Development, otherwise Software |

Any other issue type isn't a quoted stage and is left out. Stages are listed in the order the work happens, and can be filtered by customer and team, or grouped by customer or team to compare them. The CSV download matches what's on screen. The tab shows how long each stage usually takes and what share of its category it used; on older orders, the share is of that category type's time on the order. The same figures feed the shares used to split quoted hours across subtasks. Stages recorded before issue types were kept have theirs looked up in the background.

That gives two ways to quote a job:

- Estimate the category as now, then split it across stages using the share column.
- Or add up the typical hours of the stages the job needs, and use that as the category estimate.

The same tab answers whether the difficulty scores are earning their place. The weighted score should produce steadily rising hours, and the "tracks hours" column shows which of the four scores actually moves with real time. A score sitting near zero isn't telling you much, and its 40/30/20/10 weighting is worth revisiting once there's a year of data behind it.

If you recorded jobs before this was added, select **Rebuild stage names** on the Admin page to fill in the names and shares without re-reading Jira.

### Alert emails (optional but recommended)

The hub raises an alert when someone logs time in Tempo but isn't in the employee list, since they'd be earning no XP. Alerts always appear on the Admin page. To have them emailed too:

1. Go to https://script.google.com and create a project called `Promtek Hub mail relay`.
2. Paste in the contents of `mail-relay.gs` from this folder.
3. Change `SHARED_SECRET` to a long random string of your own.
4. Select **Deploy → New deployment → Web app**, with **Execute as: Me** and **Who has access: Anyone**. Authorise it when Google asks. Copy the web app URL.
5. In the Worker's **Settings → Variables and secrets**, add three **Secrets**:
    - `ALERT_WEBHOOK_URL`: the web app URL
    - `ALERT_WEBHOOK_SECRET`: the same random string
    - `ALERT_EMAIL`: where alerts should go, such as your own address

**When emails go:**
- **After someone does something:** an email that their action raises (a reminder sent by management, a new tool box talk or policy, a request for an estimate and so on) goes straight away, just after the hub answers them.
- **From the background job:** emails it raises (PSC and IMS notifications, say) go once no more have been raised for that person for a minute and a half (never more than ten minutes), so usually within a few minutes.
- **Nobody outside, and nobody who's left:** emails for someone marked as left, or for an address outside `ALLOWED_EMAIL_DOMAIN`, aren't sent (Admin's list of recent alerts says so). The relay itself only sends to the domains in its `ALLOWED_DOMAINS` (promtek.com and promtek.co.za) and drops anything else, rather than sending it to whoever runs it. It sends from the no-reply address as "Promtek Hub", so anything that can't be delivered isn't bounced back to whoever runs it. After the relay script changes, paste it in again (keeping your secret), then **Deploy, Manage deployments**, the pencil, **Version: New version**, **Deploy**; the URL stays the same.
- **One email per person at a time:** everything waiting for one person goes together. A single alert is emailed as it is; several go as one email ("12 PSC alerts from the hub"), listing them all at the top and then each in full (up to sixty, then how many more).
- **Never twice:** each email is claimed before it's sent, so two runs at once never send one twice.
- **When the relay refuses one:** it's kept and tried again on the next run.

The Admin page shows each alert as **Emailed**, **Sending**, **Not emailed yet**, or **Held until …** for someone who has chosen emails only in their working hours.

**What Admin shows about sending:**
- **The last try:** when it was, how many went, and, if any didn't, why. For example: the relay can't be reached; it answered with an error; or it said **Rejected**, which means `ALERT_WEBHOOK_SECRET` doesn't match `SHARED_SECRET` in the relay script.
- **Send the N waiting now:** sends any still waiting straight away and says how it went.
- **Last background run:** if this, at the top of Admin, is old or says Not yet, the Worker's scheduled trigger isn't running (the `triggers` in `wrangler.jsonc`), and nothing waiting goes until it does.

**PSC changes:** tickets changed in Jira are read every couple of minutes, between the hub's fuller PSC runs, so their notifications aren't kept waiting.

## Part 11: Point of work risk assessments

Engineers fill the assessment in on site, one part per screen, and the hub makes the PDF, attaches it to the Jira visit and files it in the shared drive. It replaces the Google Form, the Zapier step and the Apps Script that highlighted the PPE table.

**Picking the visit:** customer, then Service or Projecting, then the open site visits for that team. A visit belongs to Service if its order has Promtek Team set to Service, or if it sits under a service contract; to Projecting if its order is marked Projecting. Anything whose order has no team set, or that has no order at all, appears under both and is flagged, so it can still be used while the gap is visible. If the visit isn't there, "My visit isn't listed" tells the team lead the job hasn't been progressed in Jira, and the assessment carries on as a draft so the job number can be added later.

**Off signal:** everything is kept on the phone as it's filled in. A finished assessment with no connection is queued and sends itself when signal returns.

**The RA and SSOW list** starts as the fourteen from the paper form and is edited under Admin.

### Setting up the Google Drive upload

The hub uploads as a service account, so nobody signs in and queued assessments still file themselves hours later.

1. In https://console.cloud.google.com, with the `Promtek Hub Login` project selected, go to **APIs & Services → Library**, find **Google Drive API** and select **Enable**.
2. Go to **IAM & Admin → Service Accounts → Create service account**. Name it `promtek-hub-drive`. Skip the optional role steps and create it.
3. Copy its email address, which looks like `promtek-hub-drive@your-project.iam.gserviceaccount.com`.
4. Open the account, go to **Keys → Add key → Create new key → JSON**, and keep the file that downloads. It's the only copy, so treat it as a password.
5. In Google Drive, share the assessments folder with that email address as **Content manager**. If the shared drive won't allow sharing a folder outside the drive, add the service account as a member of the shared drive instead.
6. In the Worker's **Settings → Variables and secrets**, add two **Secrets**:
    - `GOOGLE_SERVICE_ACCOUNT`: the entire contents of the JSON file
    - `DRIVE_FOLDER_ID`: `14T2Tk1YjLt0yEiO9m_Q-zWkP__n3X578`
7. Delete the downloaded JSON file from your computer.

If step 4 is refused, your Workspace policy blocks service account keys. That's a setting you can change as Workspace admin under service account key creation.

**If either delivery fails**, the assessment is still saved and downloadable from the hub, and the team lead is told so it can be filed by hand. Nothing is ever lost because Jira or Drive was unavailable.

## Part 11a: Customers

The **Customers** tile lists every live customer project in Jira (the UK and South Africa customer categories, not the blocked projects or the templates UKST and SAST), to everyone.

- **Each customer shows:** how many open quotes, open PSCs and active jobs (orders the WIP follows that aren't done) they have; a shield, green with a tick when they have a service contract In Contract or Requires Renewal; the date and time anything in their Jira project last changed; and their primary contact's name, phone and email (tap to call or email).
- **Finding one:** search by name, key or contact; show All, UK, Africa or those with open PSCs; sort A to Z or by last update.
- **Where it comes from:** every half hour the hub reads the customer projects (with Jira's own last-updated time for each) and the Site Contact, phone, email and Site Address on every open order and service contract, and any closed in the last year. Quotes, PSCs, jobs and contracts come from what the hub already keeps for those tiles.

**A customer's page** has folding sections; closed, each shows how many are in it.
- **Sites:** each address found on their jobs and contract, once each, with a map link.
- **Contacts:** everyone named on their jobs and contracts, once each (the same email, or the same name with no email, is one person), with the items they're on.
- **Quiet customers:** a customer whose Jira project hasn't changed for over two months is outlined in red on the list, with its last update in red. The count is shown above the list.
- **Primary contacts:** a customer can have several, each with an optional note of what they're the primary contact for (e.g. Invoicing, Site visits). If none has been chosen, the hub picks one: the contact on their active service contract, or else on their latest open job. The first is shown on the list, with how many more there are, and all of them are shown at the top of the customer's page. Run `schema-106.sql` in the D1 console to turn this on.
- **Service contracts, active jobs, open quotes and open PSCs**, each with its contact and site as put right here.
- **Recent communications:** the emails the mail handler (the **Operations Team** Jira account) has put on their items in the last four months, read when the section is opened. Each shows who sent it and what they said: the email headers, sign-off and signature, disclaimer, earlier messages quoted below and formatting marks are left out. The account is found by its name; set `OPS_ACCOUNT_NAME` if it's ever renamed.

**Putting sites and contacts right** (people with **Manage customers**: admins to begin with; Admin, Who can use what):
- **Sites:** add an address (with an optional label such as Head office), change one, or remove one. A removed address from Jira stays removed; a changed one stays as changed.
- **Contacts:** add someone, change their name, phone or email, give them an optional job title and (with more than one site) a site, or remove them. **Make primary** opens the contact with **Primary contact** ticked, so you can fill in **Primary contact for**. The same two fields are on every contact's form. **No longer primary** takes them off; once nobody is chosen, the hub picks one again.
- These changes stay in the hub, and the next read from Jira leaves them as they are. Jira keeps what it has. Each is in the audit log under Customers.

**Statistics** (a tab on each customer, for people with **Customer statistics**: Management to begin with). Each section folds away; **At a glance** starts open.
- **At a glance:** customer since (their first item in Jira), orders all time with the average order, orders in the last 12 months, still to be paid on open orders, invoiced and awaiting payment (and overdue), active contract value, time logged for them, PSCs (open, average time to first look and to sort) and quotes.
- **Money by month:** orders placed (by acceptance date), service contracts (by start date) and invoices sent, over two years.
- **Time logged for them by month:** hours on their orders and everything under them, PSCs, quotes and contracts.
- **Open work by kind:** everything not done in their project by issue type (except Documentation, which isn't worked once it's made), to do and in progress (hover for the statuses), and each open order's progress and how much is invoiced.
- **How long things take:** average and median days from raised to done, by issue type, for the last two years.
- **Who's working on them** and **who knows them best:** only people in the hub (former staff are left out); everything ever assigned to each in their project (up to the latest 1,500) and the time each has logged for them, the top one starred.
- **PSCs raised by month** and **every service contract** the Service contracts tile has for them (archived ones too), newest start first, with tokens used of those in the contract (Jira's count, which includes overdraft tokens), in red when there are overdraft tokens or more used than the contract has (23/20).
- Worked out when first opened and kept for six hours; **Work it out again** refreshes them.

**Setting it up:** run `schema-073.sql`, then `schema-074.sql`, in the D1 console. The first read runs within the half hour; until then the list shows the customer projects without last updates or contacts.

## Part 11b: COSHH

The **COSHH** tile holds an assessment for each substance Promtek keeps, filled in from the hub and filed as a PDF laid out like the paper form (SP 04/A).

**Filling one in.** **New assessment** asks what the form asks:
- the product, other names, MSDS reference and appearance;
- its containers, with up to four pictures (on the tablet, **Take a picture of it** opens the camera);
- what it's used for and where;
- the hazard pictograms on its label, PPE and first aid;
- precautions and disposal;
- the three questions at the end, and the risk (low, medium or high).

**The safety data sheet.** Under the product name:
- **Search for its safety data sheet** opens a web search for it in a new tab. On a tablet pinned to the hub that may not be allowed; find the sheet on a phone or computer instead and copy its address.
- **Paste link** takes the sheet's address you've copied, puts it in **MSDS ref. number(s)** (unless a reference is already typed there) and shows the sheet beside the form, or above it on a narrow screen. Its words can be selected (hold on them on the tablet) and copied into the form. **−** and **＋** change its size, and **Close the sheet** puts the form back to full width.
- **A product's web page rather than its PDF:** the hub lists the PDFs on that page, the likeliest sheet first, to choose from.
- **Sheets the hub can't fetch:** it shows a few suppliers' sheets only in a browser (behind a login, or refused); **Open the original** opens them in a tab instead. A scanned sheet shows, but has no words to copy.
- **On the form and the PDF:** the link is kept, shown as **Open the sheet** on the item, and printed small on the PDF.
- **How the hub fetches it:** the hub fetches the sheet from the web itself, only from public addresses, and shows it with PDF.js (Mozilla's free PDF viewer, in `public/vendor/pdfjs`, Apache 2.0 licence). Nothing else is needed: no account, key or outside service.

**Saving and completing:**
- **Drafts:** it's saved as a draft as it's filled in (**Your drafts**). **Preview the PDF** shows it as it stands.
- **Who and when:** **Complete and file it** puts in whoever is signed in as the assessor, dates it today, and numbers it. The next number follows the highest in the list, starting at 1001.
- **Filing:** a new product's PDF goes to the COSHH page in Confluence straight away (page 666533895; set `COSHH_CONFLUENCE_PAGE` for another), as **COSHH <No> - <product>.pdf**, and it's in house from that day. This uses the hub's Jira account, which needs to be able to edit that page.
- **One file each:** the name never changes, so every later upload is a new version of the same file (its versions are in the file's history on the page), not another file. A file from before this with **Rev** in its name is renamed the next time it goes. There's no Rev on the form any more.
- **If Confluence can't be reached:** it's kept, an alert says so, and **File it in Confluence again** on the item tries once more.

**The list.**
- **Order:** products **in house** come first, in green, and those no longer in house are greyed out below.
- **In house:** anyone can tick or untick **In house** on a card or the item.
- **Where it's kept:** on the item, tap the places (Office, Workshop, Upstairs, Kitchen, Office Male Toilet, Office Female Toilet, Workshop Washroom & Toilet) or add another.
- **Finding one:** search by product, number or place, or show one place only.

**Reviews.** A product still in house is due its review a year after it was assessed or last reviewed.
- **When it's due:** two weeks before, and until it's done, it's marked on the list. People with **Manage COSHH** (Management to begin with; Admin, Who can use what) get a notification and email once, and an alert on their home screen.
- **Reviewed, no changes:** puts the reviewer and today's date in the next empty column of the form's Next Reviews table (up to six; after that the latest six).
- **Review found changes:** opens the form filled in, to change what the review found; saving it dates the review the same way. The number, assessor and assessment date stay.
- **One brought in from Confluence:** the hub can't write into a document it didn't make, so either button opens the form to fill in once from the current document (its assessor and assessment date too). From then on the hub makes its PDF, filed under the file's existing name (a Word file's name with .pdf), with that review in the first column.
- **Waiting for COSHH review complete:** reviews don't go to Confluence one at a time. They're marked **Waiting for review complete**, and the list shows what's waiting.

**COSHH review complete.** When the review is finished, anyone with the COSHH tile presses **COSHH review complete** on the list. It:
- reads the page first; if it can't, nothing is sent;
- files each waiting PDF as a new version of its file, a dozen at a time (the button carries on until they're all done; if it's left part way, the hub carries on within the hour);
- moves the page's control table on an issue (**Version** Issue 5 to Issue 6) with today as **Last Reviewed**, leaving Ref, Owner, Team and the rest alone;
- adds a row at the top of **Version History**: Ref (IMS1.09.06 and so on), the same Owner and Team as the control table, Released today, and the **Release notes**. The hub writes the notes from what changed (reviewed with no changes, reviewed with changes, added, in or out of house); they can be edited before pressing.

**Cancelling a change made by mistake.** Each change waiting for COSHH review complete is listed on the card with **Cancel**:
- **A review**, with or without changes: it comes off, and the assessment goes back to how it was just before, including its review dates and the form.
- **In or out of house**: it goes back, and so does the dates table on the page.
- **A new product**: it's already on the page, so it's only left out of the release notes; remove the product itself if it shouldn't be there.

Where the same assessment has more than one change waiting, the latest is cancelled first. Changes made before Cancel was added can be cancelled too, but a review with changes from then keeps its edits to the form, to be changed back by hand. Each cancel is in the audit log. Run `schema-077.sql` in the D1 console.

The tables are found by their headings (Version and Last Reviewed; Ref and Released), so they can move about the page. If one can't be found, the rest is done and an alert says what to set by hand. Page changes are saved as minor edits. If reviews wait three days or more, people with Manage COSHH get a notification and email (again every three days) and an alert on their home screen.

**In and out of house dates.** The page's table with **COSHH ID**, **Most Recent Date in House** and **Most Recent Date out of House** has a row for each COSHH number, in order, kept by the hub. Ticking or unticking In house, or a new product, changes it straight away (if Confluence can't be reached, within the hour). Dates are only ever the hub's: products from before it start with their ID and blank dates, and anything already typed in a row is kept until the hub has a date for it.

**What's already on the Confluence page.** People with Manage COSHH see **Bring in from Confluence**.
- **What it brings in:** every PDF, Word or Excel file on the page that didn't come from the hub becomes an item, named from the file, with its COSHH number if the name has one. It's dated from when it was put on the page, and starts not in house.
- **After bringing them in:** tick the ones still in house. Correct the product, number and assessment date on each (they decide when its review is due). Its file opens from the hub.
- **Running it again:** it only adds new files.
- **The same number twice:** where the page has more than one document for a COSHH number, the one reviewed (or put on the page) most recently is kept, with the others' places and in-house state, and the others are taken out of the hub and not brought in again. Their files stay on the page. A number already in use can't be given to another item.

**Removing.** Anyone can throw away their own draft. Only Manage COSHH can remove a completed one from the hub (its file stays on the page); otherwise, untick In house.

**Setting it up:** run `schema-071.sql`, then `schema-072.sql`, in the D1 console.

## Part 12: IT support

IT requests go to your `PROMTEKIT` service desk. Engineers pick what they need in plain words, say how much it's holding them up, optionally attach the asset and photos, and the hub raises the request in their name so replies reach them.

What the hub offers maps to your Jira request types like this, and the mapping is a dropdown on the Admin page rather than anything in the code:

| In the hub | Raises in Jira |
| --- | --- |
| Broken or faulty hardware | Report broken hardware |
| Software or system problem | Report a system problem |
| Account or access request | Request a new account |
| Admin access request | Request admin access |
| New hardware | Request new hardware |
| New software | Request new software |
| Something else | Get IT help |

Urgency sets the priority: blocked becomes Highest, slowed down becomes High, needs sorting becomes Medium, and nice to have becomes Low. If Priority isn't on those request forms the ticket is still raised, with the urgency written into the description.

Two things to set in Jira: make Peter the project lead with the default assignee set to **Project lead**, and under **Project settings → Customer permissions** allow anyone with a Jira account to raise requests.

## Part 13: Vehicles

- **The fleet** is managed on the Admin page: registration, make, model, MOT, insurance, tax and service dates, mileage, who looks after repairs, and the country it's in. People see their own country's vehicles (see UK and South Africa, in Part 10).
- **Booking** is by hour, with clashes refused and off-road vehicles unbookable.
- **The walkaround check** covers the same thirteen items as the paper form. A fail asks what's wrong and goes to admins and the maintenance contact. "Not fit to drive" takes the vehicle off the road until a lead clears the defect.
- **The linked job moves on** when the check is done: New Order and Commissioning Site Visits to Commissioning, Service, Calibration and Service Contract Site Visits to Visit In-Progress. If that transition isn't available, the check still saves and the team lead is told.
- **Expiry dates** are checked every morning, with reminders at 30, 14 and 7 days and again once a date has passed.

## Part 14: Arranging tiles

**Forms.** Admin, Home screen messages, **A form**: a title, what it's about, and questions, each either multiple choice (one answer, or any number) or text (one line or a paragraph), and optionally needing an answer. Run `schema-054.sql` in the D1 console first. A form shows under Alerts for the people chosen, with **Fill in**, until they've answered it or it closes (on its closing date, or with **Close it**). Opening it again before it closes shows their answers to change. **Answers** shows, for each multiple choice question, the share of the people who answered it that chose each answer (so a question allowing any number can add up to more than 100%), then each person's answers, who still hasn't answered, and a CSV download.

**Tile usage** (Admin): how often each tile is opened, by whom and on how many days. Owen Hume's use isn't counted, so testing doesn't skew it; anyone else can be left out by adding their email to an optional `USAGE_IGNORE_EMAILS` variable on the Worker (comma separated). The home screen isn't counted as a tile, as it's passed through between tiles, but opening it still counts towards the days someone used the hub.

**Long messages.** A message too long for its bubble on the home screen has **Read more**, which shows the whole of it.

Everyone can order their own home screen. **Arrange tiles** on the dashboard lets you drag tiles into place with a mouse or a finger, and hide the ones you never use. The order saves as you go. On a phone, hold a tile near the top or bottom of the screen to scroll while dragging. A focused tile can also be moved with the arrow keys. Hidden tiles sit under Hidden and come back with one tap. New tiles appear at the end of whatever order someone has chosen.

**Folders.** While arranging, drag one tile onto the middle of another and hold it there for a moment (it's outlined when it will make a folder), then let go: the two go into a new folder, which opens to be named. Dropping a tile on a folder puts it in that folder. Each tile also has a folder button, to choose a folder (or a new one) without dragging. A folder moves like a tile; its pencil button renames it and takes tiles out, and taking the last one out removes it. Tapping a folder opens it to show its tiles. Folders are saved to each person, like their order, and change nobody else's home screen. Run `schema-056.sql` in the D1 console first (until then, folders only last until the page is reloaded).

## Part 14b: The active time tracker

**Log time** is the button at the bottom of the home screen: centred on a phone, bottom-right on a larger screen. While a timer runs, it shows the job and the running clock. Picking anything with parts under it (an order, a category, or a task with sub-tasks), from a search, the shortcuts or the tree, shows those parts first, to pick the one worked on; **Log to this level instead**, below them, logs to the item itself, with a note of the lower XP it earns (its XP Rate) where it's less. After picking a job, the engineer chooses **Add time already done** (the usual form) or **Start the timer**. Logging an 8x8 call's time goes straight to the form. On the form, **Whole day** fills in a day of the person's contracted hours (their weekly hours over their working days, 7½ hours for most), rather than the 8 hours people tend to type. The timer is kept in the hub, so it carries on across tabs and devices, and a bar at the foot of every other page shows it running.

**Stretches.** Every stretch between starting and pausing is sent to Tempo the moment it ends, as its own worklog with its real start time and length:
- stretches under a minute are dropped;
- a stretch over midnight is split into each day's worklog;
- if Tempo can't be reached, the stretch is kept and sent in the background with its original times.

**Assisting.** "Assisting an apprentice" (logged to PMB-39) and "Assisting the team" (logged to PMB-37) pause the job and time the assist. The person helped and their job, if given, go in the worklog description. Going back to the job starts a new stretch.

**8x8 calls.** While the hub is open, it checks every 20 seconds whether the engineer's extension is on a live call, through 8x8's Active Calls API. All open hubs share one request to 8x8 every 15 seconds. A pop-up offers "Log time to this call", "Assisting the team", "Assisting an apprentice" or "Not this one":
- the job is cut at the moment the call started, so nothing overlaps;
- when the call ends, assisting time goes to Tempo and the engineer is asked whether to carry on with their job;
- a customer call is listed as needing details, and is marked done when it's logged in the 8x8 calls tile.

If live calls aren't available, the call records are checked every few minutes instead, and finished calls inside a running stretch are offered the same way. "Test live calls" under the 8x8 cog shows what 8x8 reports for calls in progress. Engineers' extensions must be set under Admin → Employees.

**Reminders.** At 5pm, anyone with a timer still running is emailed. A timer running more than 10 hours asks when it actually stopped. Engineers can turn on browser notifications so call pop-ups reach them when the hub isn't the window in front.

## Part 14b2: Logging and changing time, overtime and TOIL

Run `schema-057.sql` in the D1 console first (for admin adjustments to overtime balances).

**The day being logged to.** Under the date and start time on the Log time form, a strip shows what's already logged on that day, the gaps between, and the time being logged now as a dashed box, red if it overlaps something. Tapping a gap fills in its start and length; a last chip offers the rest of their day from where their time ends. A new log's start time begins where the day's time so far ends. The day's share is their weekly hours split across the days they work.

**Moving the item on.** When logging to anything outside PMB, the form asks whether to move the item on once the time is in: **No, leave it** (the default), **Yes, to** the next status (the first move Jira offers that doesn't go back a stage), or any other move Jira offers. The move is made after the time is logged, by the hub's Jira account; if Jira refuses it, the time is still logged and the person is told. PMB items are never moved, as they're filed by status.

**Changing time logs.** On My time, each day's bar is made of its time logs; tapping a piece, or **Change** on a log, opens it to change its date, start, length and note, or delete it. Changes go straight to Tempo (anything else on the worklog, such as Tempo work attributes, is kept), and XP and overtime are worked out again. Only the person who logged it can change it from the hub. Each change is in the audit log under My time.

**Overtime balance (TOIL).** At the top of My time, a running balance carried from week to week:
- time logged over their contracted hours adds to it, and time on a day they don't work counts in full;
- a working day with less than their daily share logged takes the difference off;
- time logged to PMB-25 (time off in lieu) isn't counted as worked, so it comes off the balance;
- today only counts once it's past the daily share, though TOIL taken today comes off straight away.
- holiday (PMB-2) counts as no more than their daily share, so a holiday day logged as 8 hours against 7.5 isn't half an hour of overtime; anything else worked that day is on top, so working on a day booked off is overtime;
- personal development (PMB-24) is capped the same way: a day logged as 8 hours counts as their daily share;
- holiday runs by calendar year, 1 January to 31 December. Once someone has used their **Holiday days a year** (Admin, Employees, Working hours; pro rata in the year they start; bank holidays not included), any more holiday they log is taken as time off in lieu and comes off the balance. With no holiday days set, holiday is never treated that way;
- bank holidays are days off like weekends: nothing is expected, holiday logged on them is ignored, and any other work is overtime. They're worked out from the rules for England and Wales (checked against GOV.UK's list once a month, which picks up one-off days) and South Africa, by each person's country.

Run `schema-089.sql` for the holiday days. It also copies across any holidays already entered in the Performance tile.

It runs from when they started logging consistently: the first working day with time logged that begins a steady run (time on at least three working days in four over the next four weeks), so odd logs while people were getting used to Tempo, and the time before, never count against them. After that, a working day with nothing logged takes a full day off; a red note above the balance says how many hours that is and lists the days, so logging them (including holiday and sickness, to their PMB items) puts it back. Admin, Overtime and TOIL shows each person's days with nothing logged too.

**Changed or removed time.** Run `schema-064.sql` in the D1 console first.
- Time removed from the hub stays removed, and time shortened from the hub stays shortened, even while Tempo's search still shows the old version for a few minutes. If Tempo saves a change as a new worklog, the old one goes.
- Opening a week on My time checks that person's week against Tempo first: anything Tempo no longer has is taken off, however long ago it was logged, and the overtime balance is worked out from what's left.
- **Check this week against Tempo** (under the week on My time) does the same there and then, including time changed in the last few minutes, and says what it found: Tempo's total for the week, each time log taken off, and any added. It works while viewing the hub as someone else (Developer tools), on their week; that check is the one change allowed while viewing as someone.
- Whenever time is taken off this way, the XP it earned goes with it, the week's 1.5x overtime XP is worked out again, and the person's weekly records (XP to date and hours logged, used for their progress over time) are put right from that week on. The button puts the weekly records right even when there's nothing left to take off.
- Today and yesterday are re-checked against Tempo every 3 minutes, as are older days that have just had time logged or changed on them. Every day in the last two months is re-checked in turn, about every 10 hours.
- Time logged or changed in the last 10 minutes is never taken as deleted, as Tempo's search can take a few minutes to show it.

**Lunch and breaks (PMB-1)** aren't working time: they don't count towards anyone's daily or weekly hours, the overtime balance, the week on My time and the home screen, or 1.5x XP for time over contracted hours. They still show, striped, in the day's bar and the day strip on Log time. On first run after this update, every week since overtime began is worked out again without lunch. "How it's worked out" lists each week's change.

**Admin, Overtime and TOIL** lists everyone's balance. Opening someone adds or takes off hours (a minus number takes off), with a date and what it's for, to bring in a balance kept elsewhere or put one right; adjustments can be removed. An adjustment dated before their balance's start doesn't count. Every adjustment is in the audit log under TOIL.

**Logging what's on the screen.** The Log time button shows on any page with Jira items on it, as well as the home screen (while a timer runs, its bar takes the button's place away from home). Going to Log time from a page lists **Items on your screen** first: the Jira items in view when it was tapped, top to bottom (all of them on the page if none were in view), ready to pick. On Jobs, only sub-tasks and items on older orders are suggested, not orders or categories. Orders (epics) aren't suggested anywhere.

## Part 14b3: Light and dark

Everyone can choose **Light**, **Dark** or **Device** (follow the phone or computer's own setting) under **Appearance**, in Account and settings (the round initials at the top right). It's kept on each device, and until someone chooses, the hub follows the device. `public/theme.js` sets it before the page draws. In `public/styles.css`, the colours at the top have dark versions under `:root[data-theme="dark"]`, and the block at the end gives the dark versions of the fixed colours used elsewhere in the file. The company chart download and the release notes preview keep their light look, as they're made to be printed or sent.

## Part 14c: Requests

The **Requests** tile lets anyone ask for a new tile or a change to one, or report something that isn't working: what kind it is, which part of the hub, a title and the details. People see their own requests with their status and their messages.

Anyone in the **Developer** group, and admins, see every request, filtered by status, and can mark each one New, Working on it, Complete or Not going ahead. Developers are alerted about each new request, and the person who sent one when its status changes.

**Messages.** Each request has a conversation between whoever sent it and the developers, whatever its status (New included): **Message** under the request, then **Send**. Each message alerts the other side straight away (whoever sent it, or every developer), by email through the alert relay and in the hub; a request with a message not yet read is marked **New**, and the tile counts them. Replies written before this are shown as the first message.

**Setting it up:** run `schema-082.sql` in the D1 console.

## Part 14c2: Anonymous feedback

The **Feedback** tile lets anyone send feedback or a suggestion anonymously: the categories it's about, a description of the problem, and any ideas for a solution. It carries the day it was sent.

**Setting it up.** Add one more secret to the Worker before anyone uses it: in the Worker's **Settings**, **Variables and Secrets**, add `FEEDBACK_SECRET` as a **Secret**, set to a long random string (40 or more characters, from a password generator). Keep it only there. Nothing can be sent until it's set. Don't change it later: posts would no longer be recognised as their writers', so writers would lose their replies. Then run `schema-050.sql` in the D1 console.

**How it stays anonymous.**
- Posts and votes are stored against codes made from the sender's sign-in and `FEEDBACK_SECRET`, a different code for every post. Nobody reading the database, admins included, can see who wrote or voted on what, or match two posts to the same person. While signed in, the writer sees their own posts under **Yours**.
- Posts carry the day, never the time. Admins hear about new feedback and replies in a round-up email at 8am and 2pm rather than as they're sent, and opening the tile isn't counted against anyone in Admin's usage figures.
- Developers viewing the hub as someone else never see that person's posts as theirs.
- Anyone who could read both the Worker's secrets and the database could still work out a writer, by trying everyone's sign-in. Keep the secret to the people who already manage the Worker.

**The filter.** Names (everyone in the employee list, their surnames and usual short forms), swearing and slurs, email addresses, phone numbers and @mentions are refused, with the words shown so they can be taken out. Names that are also everyday words, like Key or Mark, count only when written as a name. Admins can add more words to refuse, or words to always allow, under the tile's cog. Replies from the writer are filtered the same way.

**Admins** read each post under **To review** and post it, or turn it down with an optional reason that only the writer sees. Posted feedback goes on the **Board**, where everyone can agree or disagree once each (and change their mind), sorted by most agreed or newest and filtered by category. Admins can reply to the writer on any post, with their name shown; the writer replies as "the writer". Conversations show what's new on each side, and the tile shows the writer when there's something new for them. Admins can also take a posted item down.

## Part 14c2b: Near misses

The **Near misses** tile is for everyone. Run `schema-055.sql` in the D1 console before it's used.

- **Report a near miss**: who's reporting is filled in from their sign-in. It asks the date it happened (not in the future), where, who was involved (anyone at Promtek from the list, and **Outside of Promtek**, which takes a typed name; any number of people), what happened, whether further action is needed (Yes or No), and recommendations to stop it happening again (optional). What's typed is kept on that device until it's sent. Below the form, each person sees their own reports and whether they've been closed.
- **Reports** (people with *Near miss reports*, admins to begin with; change it under Admin, Who can use what): every report, open, closed or all, with how many are open and how many of those need action. Opening one shows it in full, with a box for what was done about it; **Close it** needs that filled in when further action was needed. **Download as CSV** gives every report.
- The people with *Near miss reports* get an email for each new report, saying in its subject when further action is needed.

## Part 14c3: Invoicing

The **Invoicing** tile replaces the old invoice board. It reads the same orders as the WIP, UK or South Africa, and shows every Invoice item on them. Two dates on each Invoice item matter:
- **Target End:** when the work for the milestone should be finished, so the invoice can go out.
- **Invoice Due Date:** when the customer should pay, set when the item is moved to Invoiced.

Each invoice sits in one of these, in this order:
- **Overdue:** invoiced, and its Invoice Due Date has passed (or Jira says Overdue).
- **Ready to be invoiced:** check the draft invoice, then set the item to Invoiced and fill in its Invoice Due Date.
- **Invoiced, waiting for payment:** sent and not yet due.
- **Milestone estimate exceeded:** still New, and Target End has passed.
- **Not invoiced yet:** still New, with Target End still ahead.
- **Paid.**

**Expected payments** adds up everything not yet paid by the month it's due: the Invoice Due Date once there is one, otherwise the customer's payment terms from Target End (or from today, once Target End has passed). Anything invoiced that fell due before this month is kept at the top. Customers' terms are set by the Jira project key their orders start with, under the tile's cog; the old board's terms are filled in to start with, and customers with no terms are listed.

An Invoice item in **Ready to be Invoiced** doesn't count as invoiced in the WIP either until it's moved to Invoiced.

**Service contract invoices.** Invoicing shows the Invoice items under each service contract in their own section, below the orders; the figures at the top and the expected payments include both. A contract's sub-invoices share its value equally (the value the WIP tile uses, including any override) and are spread evenly over its year from its start date: 12 is one a month, 6 every 2 months, 4 a quarter, 2 twice a year, 1 all upfront. They're placed in the order they were made in Jira. A Target End set on a sub-invoice in Jira is used in place of its date in the spread. Only In Contract and Requires Renewal contracts are shown in full; an ended contract keeps only the invoices still waiting to be paid. The buttons and the move to Overdue work the same as for orders.

**Insights.** The Insights tab on Invoicing covers the last 6, 12 or 24 months, for orders and service contracts together: what's owed and how overdue (aged debt), days sales outstanding, how many invoices were paid by their Invoice Due Date and how late the rest were, time to be paid, milestones drafted or invoiced by their first Target End, how long drafts wait to be sent, expected against paid each month (with the months ahead), what's owed at each month end, and, by customer, how they pay, what they owe month by month, their open orders month by month and their share of what's invoiced. Run `schema-051.sql` in the D1 console first. When each invoice was drafted, sent, went overdue and was paid comes from its Jira history, read in the background a hundred invoices a call (the first read takes a few hours), then only for invoices that change; the buttons on the tile note their own dates straight away. Open orders month by month comes from the monthly snapshots, so months before the hub kept them show a dash. A paid date chosen with the Paid button is now kept when Jira is read again.

**When payment is expected.** Once invoiced: on its Invoice Due Date, or without one, on the customer's terms from the day it was invoiced (from its Jira history). Before that: on the terms from Target End, or from today once Target End has passed. Nothing is expected for an invoice with no Target End, one still in Ready to be Invoiced (it isn't sent, and may not be), or one cancelled.

**Deleted in Jira.** Items deleted from a service contract leave the Service contracts tile once the WIP has read that contract again (every half hour), and a contract or order deleted in Jira is let go rather than tried again on every read.

**Groups on the tile.** Orders and service contracts each list their invoices by group: Overdue, estimate exceeded (invoice date passed, for contracts), No Target End, Ready to be invoiced, Invoiced, Not invoiced yet and Paid. Each group, and each of the two sections, folds away with a click on its heading, and stays as it was left on that browser. Paid starts folded. Clicking a total at the top (Overdue, Ready to be invoiced, Waiting for payment, Late to invoice, Paid this month) opens that group in both sections, folds the rest and scrolls to it; Expected this month opens this month in Expected payments.

**Updating invoices from the tile.** People with *Update invoices* (Management by default; change it under Admin → Who can use what) get buttons on each milestone, which write straight to Jira:
- **New, with no Target End or with Target End passed:** a date and Save, which sets Target End. Anyone with *Set invoice Target Ends* (Management and team leads by default) can do this one alone, as long as they can open the tile.
- **New:** **Create Draft**, which moves it to Ready to be Invoiced at once, so Jira's draft-invoice automation runs.
- **Ready to be Invoiced:** **Invoice Sent**, which moves it to Invoiced and sets its Invoice Due Date to today plus the customer's payment terms. The date is shown first and can be changed for special terms; a customer with no terms needs the date entered.
- **Any invoice not yet paid:** **Cancel invoice**, which asks first, then moves it to Cancelled in Jira. A cancelled invoice isn't owed or expected, takes no share of a service contract, and doesn't stop an order counting as fully paid. They're listed, folded, under Cancelled.
- **Invoiced or Overdue:** **Paid**, which asks the date it was paid (today to begin with) and moves it to Paid in Jira; and **Change Invoice Due Date**. A later date on an Overdue invoice moves it back to Invoiced.
Each change is in the audit log. Jira's workflow needs the New → Ready to be Invoiced and Ready to be Invoiced → Invoiced transitions, and the Invoice Due Date field editable on Invoiced items.

**Overdue in Jira.** The hub moves each Invoiced, unpaid invoice to **Overdue** in Jira once its Invoice Due Date has passed, checking at least every half hour, so the Jira automation that did this can be turned off. Paid invoices, and ones given a later Invoice Due Date first, are left alone. It can be switched off under Invoicing's cog, which also lists the last week's moves and any Jira refused; a refused move is tried again, less often, and an alert is sent after a few tries. Jira's workflow needs a transition from Invoiced to Overdue, which it already has if the automation worked.

**Which Epics are orders.** Any Epic with an Invoicing Entity, and any Epic in a UK or SA customer project (most older jobs have no entity). An order's country comes from its entity, or else from its project's category. Orders that had no entity come in on the next full read of the WIP (every half hour, a part at a time).

**Orders moving on in Jira.** With "Moves orders in Jira" on in the WIP settings, the hub runs the order workflow in place of the Jira rule. Run `schema-052.sql` in the D1 console first.
- A **Category** item (Hardware, Software, Condor or Site Visit) is moved to **Complete** once every sub-task under it is done. A category with no sub-tasks is left for someone to complete.
- Once every Category item on an order is Complete, the order moves from Work in progress to **Awaiting Payment** if **Paid?** isn't Paid, to **Documentation Check** if it's Paid and **Documentation** isn't Yes, or to **Done** if both are.
- **Paid?** (customfield_16325) is marked **Paid** once every invoice on the order is paid (or its tokens are). **Documentation** (customfield_15983) is marked **Yes** once the Documentation Check Phase item is done. Each is marked before the order is moved, so Jira lets it leave Awaiting Payment.
- Awaiting Payment moves on once Paid? is Paid, and Documentation Check moves to Done once Documentation is Yes.
- Where Jira has no direct transition, the order goes through the statuses in between, one at a time.
- An order is only moved when something it depends on changes, so one moved back by hand stays put. Orders the hub last looked at under the old rule start from where they are now, and are moved only once something under them changes.
- The WIP's "Status changes in Jira" lists each move, including categories completed and fields marked.

**Months before the old WIP sheets.** In the WIP settings, under Past months from Jira's history, **Add the older months from Jira** fills in the months before the first sheet that was read in (or before the hub's first month, for a country with no sheet). With no sheet for them, the orders on the WIP each month are worked out from Jira alone: every order (an Epic in a customer project) made by the end of the month and not already Done when it began, leaving out customer items and orders excluded in the WIP. Each has the value, quote number and division Jira has on it, or a later sheet's where it has one; the division comes from the order's labels where it has one, otherwise from its value as the hub guesses for current orders. Status, progress and what was invoiced and paid are rebuilt from each item's change history, as for the sheet months, and each month's figures are worked out from them. Orders with no value in Jira count in the order numbers but add nothing to the money; the settings say how many there are. It reads Jira a few dozen calls at a time, so it can take a few hours to a day the first time. Looking again adds nothing twice. Run `schema-078.sql` in the D1 console first.

**Work vs Invoiced.** The WIP measures the value of work done against what's been invoiced and paid. No setup is needed: it works from what the hub already keeps, past months included.
- **Work value** is each order's value times its non admin progress: the share of its work sub-tasks done, leaving out invoices and the Documentation Check Phase and anything under them (on older orders without categories, the share of its items that aren't invoices or the documentation check). An order with no work items uses Jira's progress.
- **Work vs Invoiced** is the work value less what's been invoiced. Above nothing, the work done isn't all invoiced yet (under-invoiced); below, invoicing is ahead of the work, such as an Order Acknowledgement invoice before work starts (over-invoiced). **Work vs Paid** is the same against what's been paid.
- **Which orders count in a month:** active orders (New, Work in progress, Phase Complete and the like) count every month, even with nothing done. Parked orders (On Hold, Snagging, Awaiting Payment, Documentation Check, Backlog) and finished ones only count in a month their work moved on or an invoice was raised or paid, or they were new or finished that month. A parked order that didn't count is shown on its own as **Parked, not counted**, with its Work vs Invoiced, so its balance isn't lost. Every list says why each order is counted.
- **What happened in a month** (work done, invoiced, paid) is the change in that month only: work done is each order's value times how much further its non admin progress got; invoiced and paid come from each invoice's own dates since the hub took over, and before then from how far each order's invoicing and payment moved on.
- **Summary** has a period to choose: a **Month**, a **Quarter** of the financial year (May to July, August to October, November to January, February to April), a **Year** (May to April) or **Custom** months from and to. What happened is added up over the period; Work vs Invoiced, Work vs Paid, the order book and what's owed are as they stood at its end, with the change since the month before it. Tapping any figure, or any figure in the Projects and Service table, lists the orders behind it, each with its non admin progress, how much is invoiced and paid, and its division; the invoiced and paid lists give each invoice's date, and Invoiced, not yet paid the date of each invoice still unpaid at the end. The order book shows active and parked orders side by side. **Both**, **Projects** and **Service** beside the heading show the figures for one division (on Overview too, with its Work vs Invoiced charts).
- **Overview**'s figures follow the 12 months, 2 years or Everything switch: what happened over those months, with the average a month, and Work vs Invoiced and Paid now against the month before them. Its first two charts are the work done against what was invoiced and paid each month, and Work vs Invoiced and Work vs Paid at each month end.
- **History** shows each month's movement rather than running totals, and each figure lists its orders.

**The orders behind a month.** On the WIP's Overview tab, tapping a month on any of the monthly charts lists the orders that make it up, each with what it adds, and tapping an order opens it. The list follows the chart: orders added and finished; the open orders with work done and still to do; the invoices raised and paid that month (from each invoice's own dates since the hub took over, and from how far each order's invoicing moved on before then); what was owed at month end; how much further each order got, by Projects and Service; and for Invoices to raise, the invoices planned for that month or already past their date. Months that only have the old sheet's totals have no orders to show.

**The WIP as Excel.** On the WIP tile, **Download this month** saves the month chosen, and **Download year** saves a financial year (May to April) chosen beside it, this year or any earlier one the hub has months for: a tab for each month so far, newest first, named like the WIP spreadsheet (WIP Nov 26).
- **Each month's tab** is laid out like the WIP spreadsheet, without the columns that were only there for its formulas or the Kanban automation: OrderID (linked to Jira), Custom Quote Number, Acceptance Date, Ordered Date, Date Complete, Organisation, Title, Upfront Total, Quote Status, Division, WIP Value, Percentage Complete, This month Percentage Change, Non Admin Progress, This month Change, Promtek SA time, Invoiced Value (excl VAT), Percentage Invoiced, Percentage Paid, Amount paid (Excl VAT), Amount Remaining, Work Value This Month, Invoiced This Month, Paid This Month, Work vs Invoiced, Work vs Paid and Counted As (why the order counts that month, or that it's parked and doesn't). WIP Value (Non Admin) is the order's value times its non admin progress.
- **Its look:** blue headings, rows banded light blue and white, £ and % formats, the first row and column frozen, a filter on the headings, and drop-downs for Quote Status and Division.
- **Promtek SA time:** the share of the time logged on the order (and everything under it) up to the month's end by the people marked as Promtek SA staff in the WIP settings; blank where they logged none.
- **The totals** sit below the orders in the columns they're about, as figures from the tile rather than formulas: order book, new orders and counts by status under Title and Upfront Total; WIP value, this month's and active value under Division and WIP Value; progress, this month's progress and unrealised value; work progress; invoiced, paid and awaiting payment; and Work vs Invoiced, Work vs Paid, this month's work, invoicing and payment, and the parked orders not counted, under the columns for them. The money totals count the orders counted that month; the numbers by status count every order.
- **With Download year:** a **Year** tab (Year 2026-27) with every order counted in any month of the year: its progress and work value at the start and end of the year, the work done, invoiced and paid during it, and Work vs Invoiced and Work vs Paid at the end, with the year's totals below; and a **Work vs Invoiced** tab with a row of totals for each month and one for the year.
- **After the months:** Active Order Invoices (with Overdue highlighted) and Monthly Recurring, when the year includes this month, and Overall Data up to the last month in the file.

## Part 14d: Page walkthroughs

The first time someone opens a tile, the hub offers a walkthrough of it. Starting it reloads the page in practice mode: a blue bar across the top says so, and the page is filled with example customers, jobs, PSCs and contracts. Each step highlights one part of the page. Steps that explain something have Next; steps marked **Your turn** ask the person to do the next thing themselves (tap this job, type this, choose that) and move on once they have. **Do it for me** does any step for them.

Nothing done in practice reaches Jira, Tempo, 8x8 or the hub's database. Every request goes to `public/practice.js` instead, which answers from its own example data and keeps track of what the person has done, so their logged time, picked-up PSCs and so on show up as they would for real. Leaving practice, or finishing, reloads the real page.

The **?** in each page header starts the walkthrough again. Which ones someone has been offered is kept with their account, so they aren't offered again on another device. Steps for things a person doesn't do, such as approving disputes or Condor triage, are left out for them. The company chart, XP shop and Admin keep a short look round the real page instead.

The wording and steps of every walkthrough are in `public/tours.js`; the example data is in `public/practice.js`. If a page changes, its walkthrough may need its steps updating to match.


## Part 14e: Service contracts

The **Service contracts** tile shows each customer's Service Contract item from Jira: its status, tier, bank holiday cover, dates, service, calibration and obsolescence visits done, and its tokens. The Service team, team leads, Management and admins see it. The Insights tab is for Service team leads, Management and admins.

**Where it reads from.** Service Contract items, with their Service Visit, Calibration Visit and Service Token subtasks. A Service Visit called "Obsolescence Report" counts as the obsolescence survey rather than a service visit. The customer is the project the contract is in. PSC items name their customer in the Organization field, matched to the project by name; any that don't match can be matched under the tile's settings cog. Everything is read every 20 minutes or so by the background job, and straight away with **Read from Jira now**.

**What the hub does once tracking has started** (settings cog, **Start tracking**):
- Contract Sent moves to Needs Chasing when the start date is two weeks away. If the start date passes before it's accepted, it stays in Needs Chasing and an alert says so.
- Contract Confirmed moves to In Contract on the start date; In Contract moves to Required Renewal on the renewal date; In Contract or Required Renewal moves to Contract Expired after the end date. Archived and Contract Lost are never changed.
- Dates that don't add up (not a whole number of years, a renewal date not a month before the end, or what looks like a day and month swapped) raise an alert, and that contract's status is left alone until the dates are fixed or the alert is marked resolved.
- **Token clock.** Each contract has one running clock of the time logged to the contract item, its tokens, and the customer's PSC items (not Snags or Sub-Snags) from the day tracking started, within the contract's dates. Every 4 hours uses the next Available token: it's renamed "Token used for …", linked to the PSC that took the clock over ("implements"), and moved to Token Used. If that contract has no Available token left but the customer has another active contract (In Contract or Requires Renewal, not yet ended) with one, that token is used instead: from the contract ending soonest, with a line in both contracts' history. The time stays on its own contract's clock. Only when none of the customer's active contracts has a token left is an "[OVERDRAFT]" token created on the contract. An overdraft token already used is swapped the same way once a token is free on one of the customer's other active contracts, or on a contract it's been moved to by hand in Jira. The free token is used in its place, with a line in both contracts' history, and the overdraft token is removed (its link taken off, then deleted) as overdraft tokens that are no longer needed are. When a contract expires, an hour or more left on the clock uses one more token, then any tokens still Available are moved to Token Expired through Admin.
- **Chargeable.** A PSC's time goes on the clock unless the PSC is marked **Not chargeable: Promtek at fault** (on the PSC, or when resolving it), which writes Promtek at Fault to the Chargable field. Resolving without that ticked writes Chargable PSC. Time logged to the contract item itself still asks whoever logged it whether it's chargeable.
- **What used each token.** Clicking a token anywhere in the hub (or opening **What used it** on the contract) lists the items that used it, each with its time, who logged it and how many entries, then every entry with its date and the worklog's description. An entry that crossed from one token into the next is split between them. **Copy as text** and **Download CSV** give it in a form to send the customer.
- **Not chargeable, later.** Each item in that list has **Not chargeable**. For a PSC it marks the whole PSC Promtek at Fault (in Jira too), so all its time comes off the clock, not only what's on that token; for time on the contract item it marks those worklogs. The clock is worked out again at once.
- **Tokens given back.** Whenever the clock drops below the tokens already used, the latest are given back: the implements link to the PSC is removed, the token is renamed to its name before the hub used it (or "Service Token n" by its place among the contract's tokens, for tokens used before this came in), and it's moved to Available through the **Token Refunded** transition. An overdraft token the hub made is deleted instead (or, if Jira won't let the hub delete it, renamed and flagged for someone to delete). Marking time not chargeable gives tokens back straight away; any other drop (a worklog deleted or shortened) waits 15 minutes in case it's only being moved, and is then picked up within the hour. If the clock goes back up before a token has been given back, that token is kept instead. Run `schema-063.sql` in the D1 console first; until then a drop is only flagged, as before.
- Each contract's Available, Tokens used and Overdraft fields are kept up to date. Tokens in Token Allocated count as used in Jira; in the hub they're shown separately.
- Time logged to a PSC item with no Organization emails the person who logged it and the contract alert list, at most once a day per item. The alert for it shows in the PSC tile, where the Organization can be set or the alert marked resolved, not here.

**Bank holidays.** The Contracts tab says whether today is a bank holiday in England, and which is next. The dates come from gov.uk's England and Wales list, checked weekly, so one-off holidays are included; the regular ones are worked out if gov.uk can't be reached.

**Insights** show renewals, token use against each contract's progress, visits falling behind, time that can't reach a contract (last 90 days), and where service time went by customer and engineer (last 30 days). Each total opens to the time logs behind it.

**Alerts** go to the Service team's leads and any Management in the Service team (everyone in the Service team if there are none), plus anyone added under the settings cog. PSC and service contract alerts aren't sent to other admins or managers. That covers the home screen alerts (new PSCs to pick up, contract problems), the bell notifications and these emails. Anything Jira refuses is retried, and after three tries appears in Needs attention and is emailed.

**Logging time** to a Service Contract item first asks whether it was really a contracted visit, and offers that customer's visits instead.

### Contract builder, and contracts from accepted quotes

**Setting it up:** run every line of `schema-098.sql` in the D1 console. The Quoter webhook from Part 21 must already be set up; nothing else is needed. Then, as an admin of the tile, open **Contract builder → Prices and people**: check the prices (they start as the UK prices on current contract quotes; South Africa's start as a copy and need setting in rand), choose who each kind of item is assigned to, and type the name the Order Acknowledgement is signed with.

**Building a contract.** **New contract**, or **Renew** on any contract's page, which fills in the customer, tier, tokens, visits and bank holiday cover from the current contract and starts the dates the day after it ends. Choose the tier, dates, tokens, visits (with engineers and days each), phone support, bank holiday cover, obsolescence report, invoicing and mileage (worked out from the site address). The price is worked out as Quoter works it out. **In Quoter** lists every item and quantity, the invoicing option and the date lines to enter; **Copy for Quoter** copies them, with the configuration, equipment, weighers and schedule. Once the quote is made, type its Quoter quote number into the draft: that's how the hub knows which contract it is. With Quoter connected (Part 21, **Building the quote in Quoter**), **Make it in Quoter** does this instead: it makes the quote from the tier's template ("Gold Maintenance Contract" and so on) for the contact, with every line priced as the builder prices it, the invoicing schedule and the start and end date lines, and ties it to the draft by Quoter's own id, so the number can be changed in Quoter. Quoter's API can't make bundles, so group the visit lines in Quoter if wanted. Run `schema-099.sql` first. (Contract quotes made in Quoter without the builder still work: the hub reads them from the quote's lines.)

**When it's accepted.** Quoter's webhook tells the hub, and the hub:
- creates the Service Contract item in the customer's Jira project (from the draft; otherwise from the quote number's project key, the organisation matches, or the project's name; if none fit, the contract waits under **Accepted contracts** for someone to choose the customer) with the tier, rate, UK or Africa, visit flags, start, end and chase-up dates, tokens, bank holiday cover, total, PO number, contact and address, and its own key as the SCON number;
- takes the tokens and service and calibration visits from the accepted quote's own lines, over the draft's where they differ (the quote may have been changed in Quoter after it was sent); what changed is shown in the tile's settings;
- creates everything under it in one go: every invoice ("Invoice 1 of 12", or one "100% Invoiced with Order Acknowledgement" when upfront) with its due date, every service and calibration visit ("Service Visit 1 of 2"), one Service Token per token, and the Obsolescence Report;
- makes the Order Acknowledgement (MD11 for the UK, MD12 for South Africa) and attaches it to the first invoice milestone (to the contract only if it has no invoices), and attaches the quote PDF from Quoter to the contract. The PDF comes from the link in Quoter's webhook (`pdf_link`, "Data Pdf Link" in Zapier). The hub keeps it from every delivery, so if the link only arrives in a later delivery, the PDF is attached then. Only a real PDF is attached, never a sign-in page;
- moves the contract to Contract Confirmed. From there the tile moves it on by its dates as usual.

The first invoice is due the day the contract is accepted; the rest fall on the start date's day of the month, each invoicing period after the start. The PO number comes from Quoter's checkout field when the customer accepted it, otherwise from the quote's notes when it was marked ordered; with neither, the field is left blank. If Jira refuses anything, the contract shows **Stopped** with Jira's reason and a **Retry** button; retrying carries on from where it stopped and never makes anything twice (what's already there is counted kind by kind, so tokens the clock has since renamed aren't made again). The hub also retries by itself, and alerts if it has failed three times.

**Following set-ups.** The tile's settings (the cog) open with **Contracts set up from Quoter**, which lists every contract set up in the last 60 days, and any not finished. The heading counts those delayed or with an error. Each shows:
- where it's got to: In progress, Delayed (waiting longer than it should, or Jira refused and it's trying again, with when), Error (stopped trying), Needs the customer chosen, or Done;
- each step ticked as it's done: contract made, SCON number, items under it, Order Acknowledgement on the first invoice, quote PDF on the contract, Contract Confirmed. A step that was skipped says why, such as Quoter sending no link to the quote PDF;
- Jira's error, if there is one;
- whether the accepted quote's tokens or visits differ from what was set up.

What you can do from each:
- **Run it now** (or **Try again** after an error);
- **Check it in Jira**: counts the invoices, visits, calibration visits and tokens under the contract against what there should be, lists what's missing, and says whether the Order Acknowledgement is on the first invoice and the quote PDF on the contract;
- **Use the quote's…**: when the quote has more tokens or visits than were set up, adds the missing ones and updates the contract's token count;
- **Put it right by hand**:
  - set how many tokens, service visits and calibration visits there should be, then **Add what's missing**. This only ever adds; nothing in Jira is removed;
  - **Fetch the quote PDF from Quoter**: shown once the hub has the link;
  - **Put the Order Acknowledgement on the first invoice**;
  - **Attach the quote PDF**: choose the file and it goes onto the contract.

Each change is recorded in the contract's history and the audit log.

**Renewal alerts** go to the Service team lead and the tile's admins on the chase-up date, and point to **Renew** on the contract.

## Part 14e2: PSC

The **PSC** tile shows every support request: the PSC issue types (Incident, Further Investigation, PSC, Problem, Change, Service Request, plus Snag and Sub-Snag when asked for) in the PSC project and the customer projects. The Service team, team leads, Management and admins see it. It's read from Jira every 10 minutes by the background job, and straight away with **Refresh**.

**Who it's for.** An item in a customer project belongs to that customer. An item on the PSC board belongs to the customer its Organization names, matched the same way as for service contracts. The customer's live contract, tier, free tokens and bank holiday cover show on the item.

**Contract tiers.** Each item takes the tier of the customer's live service contract (In Contract or Required Renewal). Bronze, an expired contract or no contract counts as no contract: lowest priority and chargeable. The tiers' terms, from the Maintenance Level Agreements, are at the top of `src/psc.js` and shown on each item:

| Tier | Cover | Callout response | Callout rates | T&M |
|---|---|---|---|---|
| Platinum | 1 to 3 shifts, any day | Same day | £90/hour, £0.90/mile | £80/hour |
| Gold | 1 to 3 shifts, weekdays | 1 working day | £100/hour, £1.00/mile | £90/hour |
| Silver | 1 shift, weekdays (the day shift) | 2 working days | £110/hour, £1.10/mile | £100/hour |
| No contract | Office hours, weekdays (the day shift) | By arrangement | Chargeable | Chargeable |

No tier is covered on Christmas Eve, Christmas Day, Boxing Day, New Year's Eve or New Year's Day; other bank holidays are covered only for contracts with bank holiday cover. Callouts out of office hours carry the £750 breakdown surcharge.

**First look.** Each item is due a first look a set time (by tier, under the cog) after the customer's cover starts: straight away if it was raised in cover, otherwise when their cover next begins. From then it counts around the clock. The first look is the first of: a comment or internal note by someone at Promtek, a change to the description by someone at Promtek, or the item being moved to an In Progress status (by anyone, automations included). On the PSC board, someone at Promtek is anyone with a Jira account (customers there have service desk accounts). On a customer's own project, where customers can have Jira accounts too, it's anyone in the hub's employee list. On a customer copy, the first look on either the copy or its PSC original counts. Jira's automatic replies don't count. An item closed without any of these counts from when it was closed. The first comment or description change in an item's history also counts straight away, without waiting for it to be read again. Items raised by the team themselves count as looked at from the start, and are left out of the response figures.

**After that.** Each item shows the team's last update (who and what), and flags when the customer has replied since the team last did anything, or when it has gone quiet for longer than the setting.

**Filters.** Everyone's, Mine or Unassigned, and an **Assignee** list to pick one person; Contract, Customer and Sort lists; search; Resolved; and Include Snags.

**Triage** opens with three counts: items missing an Organization (on the PSC board), missing an assignee, and waiting for a first look. Below them are the same three lists, each folding open or shut; tapping a count opens its list and goes to it. An item can be in more than one list. Items assigned to Richard Key or Simon Williams count as missing an assignee until that person has commented, moved it on, changed its description, picked it up in the hub or logged time on it (the names are `PLACEHOLDER_OWNERS` in `src/psc.js`). **I'm on it**, **Assign to…** and the Organization list save to Jira; if Jira is busy, the change waits in the hub, is retried, and admins are emailed if it keeps failing. The Organization list comes from the service desk, so the hub's Jira account needs agent access to it.

**PSC with no Organization.** PSC board items with time logged but no Organization are listed at the top of the Triage and Open tabs, with the Organization list to set it in Jira, **New Customer**, which opens the item ready to send to Prospects (see below), and **Mark resolved**. Turning an item into a quote, or sending it to Condor Dev, resolves its alert.

**Not support work: Quote and Condor.** Each open item has two buttons, on its card in the Triage and Open lists (next to I'm on it) and on the item itself; from a card they open the item with the quote or Condor step ready. Run `schema-053.sql` in the D1 console before using them.
- **Quote** turns it into a quote, with its categories and Promtek team chosen first. In a customer's project, the item's issue type is changed to Quote and it's moved under that project's Quote List; where Jira won't change the type (a different workflow, say), a new Quote is made there instead and linked to it. Either way the quote joins the Sales tile, with the PSC's description, for the sales team.
- On the PSC board (no Organization), the customer is chosen first, and **New Potential Customer** at the top of the list takes a name instead. They go to **Prospects** in the Sales tile (see Part 21), with the PSC's summary and description as what they're interested in and its reporter as the contact. The PSC board item gets an internal comment saying so, and leaves the PSC tile.
- **Condor** asks whether it's a **Bug** or a **Request**, then copies it to the MES project as a Bug or a Service Request (the MES project needs a Service Request issue type), with its summary and description, linked to the PSC with the Sync To / Sync From link type (the PSC Syncs To the MES ticket). It then shows in Condor Dev's **PSC** tab, with the ticket's status, until it's done.
- Once either has gone through, the item, and its PSC board original, leave the PSC tile. If Jira refuses, the hub keeps it, tries again every few minutes, and emails admins after three tries.

**Raised in the last 24 hours.** On Triage and Open, items raised in the last 24 hours are listed first, newest first, under their own heading. The rest follow in the order below (or the Sort chosen).

**Order.** Late items first, then new items due within the hour, then customers waiting on us, then other new items by when they're due; within each, Platinum, Gold, Silver, then no contract.

**Emails.** The Service team's leads (and Management in the Service team; everyone in the team if there are none) hear when an item passes its first-look deadline, or when a change can't be made in Jira or a ticket can't be copied. The owner (or the lead, if no one has it) hears when a customer has been waiting longer than that.

**Settings** (cog, admin only): the first-look target for each tier (Platinum 1 hour, Gold 2, Silver 4, no contract 8 to start with), the day shift (08:00 to 17:00), and how many days without an update before an item is quiet.

### Raising a PSC

**New PSC** (next to Refresh) raises one from the hub, as in Jira:
- **Customer**: type to search the customer projects.
- **Type**: Incident (to start with), Further Investigation, PSC, Problem, Change or Service Request. Snags are raised on their orders.
- **Assignee**: anyone in the hub, you to start with, or unassigned.
- **Summary** and **Description**: blank lines start a new paragraph.
- **Pictures**: up to 10, 10 MB each. Choose them, drop them on the form or paste a screenshot. They're attached to the ticket.
- **Condor**: sends it straight to Condor Dev as a Bug or a Request, as the Condor button does.

The customer is known, so it's raised in the customer's own project, under its PSC & Snag List (a Service Request under its Service item), not on the PSC board. The PSC board is for what customers raise themselves, through the portal or by email. The person raising it is the reporter. Where Jira won't let the hub set the reporter, the hub's account raises it and their name goes at the end of the description; where it won't take the list, it's raised without and the lists job moves it under later. It shows in the tile straight away, opened. Every PSC raised is in the audit log.

### Moving a ticket on

An open ticket's page has a status list beside the owner: **<its status>: move to…** lists the statuses Jira allows from where it is, and choosing one moves it in Jira (if Jira doesn't take it, the hub tries again). Resolved [Promtek] in the list opens **Resolve**, which asks first what the issue was (saved to Jira's Symptom field, found by its name) and what the solution was (saved to the PSC solution field), and whether it's chargeable. On the Open page, each card shows its status at the top right. Clicking it lists the statuses Jira allows from where the ticket is (and Resolved [Promtek], which opens Resolve); choosing one moves it.

**Closing inactive PSCs.** Once a day, open PSCs with no activity in Jira for 2 months are closed: the hub adds a comment ("Closed automatically by the Promtek Hub: no activity for 2 months…") and moves them to Resolved [Promtek]. Any activity since they were picked keeps them open. Order work (Snags) is left alone. The number of months is under **Closing inactive PSCs** in the PSC settings; 0 turns it off.

**Deleted tickets.** Every 10 minutes, and whenever someone presses **Refresh**, the open PSCs the hub holds are looked for in Jira, and any deleted there leave the list.

**Changes that can't go through.** A change Jira refuses is tried again every few minutes, and the reason is shown in the Waiting for Jira note at the top. Some refusals are handled by the hub:
- **Moving to In Progress** (a first look): if the ticket is already in progress or finished in Jira, the change counts as done.
- **A move with no step in Jira's workflow** from where the ticket is: the hub moves it to Admin first, then on to the status. If even Admin has no step there, it's left in Admin and the hub stops after three tries and says so. Add the step in Jira's workflow, or move the ticket by hand, then **Try again** or **Drop** it in Admin, Changes waiting for Jira.
- **"User cannot be assigned issues"**: that person can't be given issues in that project in Jira, which trying again won't change, so the hub stops at once and says so.
- **Setting the Organization**: if Jira refuses because that Organization isn't on the PSC service desk, the hub adds it there and sets it again.
- **Deleted tickets**: anything Jira says "does not exist" is treated as deleted and dropped.

Changes Jira hasn't taken yet are listed under **Waiting for Jira**, at the foot of the PSC settings.

**Condor Dev.** Items sent to Condor Dev (MES), from the PSC tile or a customer portal, are given the Fix version of the next MES release due (the unreleased version with the soonest release date), which MES requires. **Admin** is only offered to admins, here, after logging time, and on Jobs.

### Reading tickets in the hub

Opening an item on the PSC tile shows the ticket itself under the hub's details: who raised it (with their email address, taken from the service desk when Jira hides it), the Organization, description, attachments, links, the customer copy or original, and every comment, marked **Internal**, **Only Promtek Members** or **Customer can see**. A link to a PSC ticket or one of its customer copies anywhere in the hub opens the same view in a side panel instead of Jira. A link to a Service Token opens what used it instead (see Service contracts). Links to anything else (contracts, visits, orders) open in Jira; Ctrl or Cmd click always does, and so does **Open in Jira** in the panel. Attachments download through the hub, which checks the file belongs to that ticket first.

People who only have a Jira licence (no service desk agent licence) can read PSC tickets and add internal notes as JSM collaborators, so this is how most of the team work PSC.

**Comments.** Each comment is **Internal** or **Customer visible**:

- On a PSC board ticket, only Internal is allowed: it's saved as an internal note. Customers hear from the copy in their project.
- On a customer project copy, Internal is restricted to the **Promtek Members** group (change it with `PSC_INTERNAL_GROUP`), so Copy & Sync leaves it out. Customer visible is an ordinary comment, which Copy & Sync carries across to the PSC ticket as a public reply.
- Every comment starts with the name of the person who wrote it, since Jira shows the hub's account as the author.

**No Organization.** A PSC ticket with no Organization suggests the likely customer: the Organization on the reporter's earlier tickets, a company email domain that matches an Organization's name, or an Organization named in the summary or description. **Set** saves it to Jira.

### Customer contacts

A customer's ticket gets its Organization filled in automatically when they're a member of that Organization in Jira (the service desk's customer list). The hub keeps a copy of every Organization's members, reading a few Organizations each run and starting again twice a day. Run `schema-060.sql` in the D1 console first; until then, items still save and nothing here runs.

When a PSC ticket raised by a customer is under an Organization they aren't a member of, the hub notes it and emails admins: their next ticket won't get it filled in. The email says when no one else from their email domain is in that Organization yet, since that's the likeliest sign of a mistake. Only tickets raised after this is first running are checked, and each person and Organization only once. People at Promtek (a Promtek email address, or in the hub's employee list) are never linked, as they raise tickets for any customer. Someone in more than one Organization (a manager over several sites, say) is fine as long as they're in the ticket's.

PSC tile → cog → **Customer contacts**:
- **Add to …** adds them to the Organization in Jira.
- **A different Organization** adds them to the right one instead, when the ticket was put under the wrong customer (put the ticket right too).
- **Not right** drops it without changing Jira.
- **Find a customer** searches everyone in an Organization by name or email, to **Move** them to another Organization or **Take out** of one, in Jira as well.
- **Recent changes** shows who did what. Every change is also in the audit log.

The hub's Jira account needs to be a service desk agent (or admin) to add and remove Organization members.

On a ticket in the hub, **Raised by** shows which Organizations the customer is in, and a PSC ticket under an Organization they aren't in says so. A ticket with no Organization suggests, first, the Organizations the customer is in, then ones other people from their email domain are in, then their earlier tickets and any customer named in it. On a customer project item, **Customer** shows the project.

### Customer copies, made by the hub

This replaces the two Jira automations (rule 2178201 on create, 2177983 on edit) that filled in the **Automation** field and called Copy & Sync.

Every PSC read (10 minutes), PSC board tickets with an Organization, no copy in that customer's project yet, not done, and changed since copying was switched on are copied, up to 5 a run. For each, the hub:

1. skips Quotes (issue type 13031, or "quote" in the summary), which the PSC to Quote recipe handles;
2. finds the customer project named exactly as the Organization (then ignoring case and spaces); with none, it records why and emails admins;
3. treats an existing link into that project as the copy, so nothing is made twice (links into other projects are ignored);
4. otherwise puts the project in the Automation field (`customfield_14981`) and calls Copy & Sync's copy endpoint with the **Copy & Sync Work Items** recipe.

Each ticket is asked for once. Its state (asked for, copied, failed, no project) shows on the ticket in the PSC tile, with **Ask again** or **Copy to the customer's project** for one that failed or came before copying was switched on. Admins are emailed when one fails.

**Setting it up:**

1. Run `schema-059.sql` in the D1 console.
2. Add the secret `COPYSYNC_TOKEN` with the Copy & Sync API token: `npx wrangler secret put COPYSYNC_TOKEN`. It's never kept in the code.
3. New copies use Copy & Sync Work Items v2. To use a different recipe, add `COPYSYNC_RECIPE` as a variable with its ID (see The Copy & Sync recipes below). Optional: `COPYSYNC_URL` if Elements ever moves the endpoint, `PSC_INTERNAL_GROUP` if the internal group is renamed.
4. PSC tile → cog → **Customer copies** → **On**. Only tickets changed from that moment are copied automatically.
5. In Jira, disable automation rules 2178201 and 2177983 straight after, so tickets aren't copied twice.

### The Copy & Sync recipes

Copy & Sync keeps each synced pair against the recipe that made it, so deactivating a recipe stops every pair it made from syncing. Old recipes stay active for their existing pairs; fixes apply to pairs made from now on.

**Copy & Sync Work Items v2** (`RECIPE_e3e97e4e-2f15-44fb-8eec-76f427acd9f1`) makes the hub's new copies. Set `COPYSYNC_RECIPE` only if that changes. It's only run when called (by the hub, or by hand in Jira), never by a link being added, so it and the original **Copy & Sync Work Items** can both stay active without syncing anything twice: the original keeps the pairs it already made. Compared with the original:
- Status changes go both ways (the workflows match across projects).
- Customer-visible comments made on the customer copy are public on the PSC ticket.
- No longer maps: Issue Type, Status category, Resolution, Sprint, Creation Date, Progress, Summary → Key and Summary → IMS Origin Item. These either can't be set on a copy, are set by Jira, or overwrote other fields with the summary.
- **Reporter → Reporter must stay mapped.** Without it, Jira shows the Copy & Sync account (whoever owns the token) as having raised the copy, not the customer who raised the PSC ticket.

**Who raised it.** As a safety net, the hub sets the reporter of each open customer copy back to whoever raised its PSC ticket, 15 a run, once each. Closed copies are left alone. Jira refuses when that person isn't a customer of the copy's project (their Organization isn't on the project); PSC tile → cog → Customer copies → **Who raised it** shows how many were put right and any Jira refused.

Before activating it, in its Comments tab set **Restrictions** → **Synchronise public comments**, so internal notes and Promtek Members comments never cross, and **Visibility in JSM** → **Always public**, which needs a Synchronisation Author with a service desk agent licence. Without one, a customer-visible comment from someone with no agent licence lands as internal on PSC.

**Sync Work Items** stays as it is. It runs whenever a Sync From / Sync To link is added (the hub's Condor button adds one between a PSC ticket and its MES Bug), so a second recipe on the same link would sync every new pair twice. Its "Entity not found" mappings are to fields that no longer exist and do nothing.

Copy one test PSC ticket from the tile afterwards and check the copy, a comment each way and a status change.

## Part 14g: IMS

The **IMS** tile treats the ten IMS projects (GOALS, LEGAL, HEALTH, COMPLIANCE, FINANCE, INNOV, IS, MARKETING, SUGGEST, QA) and the IMS Main Board (PROMTEK) as one. Management and admins see it (change it under Admin, Access). Run `schema-061.sql` in the D1 console first.

**How it's read.** Everything in those projects is read once a day, a few pages a run, and what changed every 10 minutes (**Refresh** reads now). Fields are found by name: IMS Task Type, IMS Task Sub-Type(s), Included IMS Categories, Root Cause, Is Root Cause Required?, IMS Origin Item, Start date, Target end and the 8D fields.

**One item, many copies.** Copies of an item in several areas are joined by Sync (or clone) links, or name the same item in IMS Origin Item. The tile shows each such item once, with a chip for each area it's in. Filter by area to see one area's items, as in its own project.

**Keeping copies in step.** The hub remembers, for each item, the value of each of these fields that all its copies had: summary, description, status, assignee, priority, labels, IMS Task Type, sub-type, areas, root cause, root cause required, start date, target end, and the 8D text fields.

**What isn't kept in step.** Priority isn't sent to Suggestions (SUGGEST), whose copies keep their own, and a change of priority there isn't copied to the other areas. A status a copy's workflow has no step to from where it is goes through Admin first, then on. If Jira says someone "cannot be assigned issues" in an area, that copy keeps the assignee it has (everything else still goes), the hub doesn't try again, and that copy's old assignee isn't taken as a change to copy back; the next assignee chosen goes to it as usual.

**Pictures and files in text.** A picture or file placed in a description (or one of the 8D text fields) belongs to that issue's own attachments, and Jira won't take it on another issue (it answers ATTACHMENT_VALIDATION_ERROR). So the other copies get the text with a note in its place, "[Picture or file on LEGAL-8]", pointing to where it is. The note and the picture count as the same when comparing copies, so nothing goes back and forth. When a copy's text is changed and goes back to the issue the picture belongs to, the note there is swapped back for its own picture.
- A change made to one copy, in Jira or the hub, is made to the others: from the hub straight away; from Jira at the next read (within about 10 minutes). The hub records what it wrote, so nothing bounces back.
- Copies that already disagreed when the hub first looked are left alone, marked **Copies differ**, and the item shows each copy's value with **Use this**. **See the list** (Items tab) lists them all to tidy by hand; **Make every copy match its latest version** settles them all in favour of each item's most recently updated copy (as Jira last saw it changed).
- A copy the hub hasn't seen before (one just made, say) is brought in line with the others.
- Status changes use the copy's own workflow. Where a copy can't go straight to the new status, Jira's refusal is shown on the item and in the count at the top of the tile, and the hub tries again a few times.
- Comments and attachments stay on the copy they were added to.

**Adding an area.** Ticking an area on an item (in the hub, or in Included IMS Categories in Jira) makes a copy in that area's project: same fields, in a folder of the same name if there is one, linked Sync To from the original, with IMS Origin Item set to the original. Taking an area off leaves its copy where it is. Areas already missing a copy when the hub first looked are left as they are.

**What counts.** Folders, legacy items, meeting sub-tasks and the IMS Main Board's own items aren't counted as items. Other sub-tasks are (most non-conformities are raised as sub-tasks). In Operational Improvements (SUGGEST) only IMS Tasks, 8D Reports and Incidents count, and sub-tasks under them; its product ideas and features are left out of the tile. An item with copies counts once overall and once in each of its areas. Copies made before the Sync links were in place (the same summary and type, raised in different areas within the hour) are counted as one item too, and listed to be linked up.

**Stats.** For the whole IMS or one area, over the last 12 months or one month: step through the months with ‹ and ›, the month list, or by choosing a bar or point on a chart. Every number follows the month chosen.

**Marketing work.** Awards & Recognition, Branding, Customer Relations, Digital Marketing Content, Events & Exhibitions, Marketing OPS and Physical Marketing Content items (and their sub-tasks) aren't IMS tasks, so they're left out of every IMS figure, the whole IMS's and each area's. With **Marketing** chosen, they have a section of their own: open, raised, closed and past their target, a count of each type, raised and closed each month, and open by assignee, each number opening the items behind it. The list is `MARKETING_WORK` in `src/ims.js`. They still count towards Marketing's colour on the IMS Main Board.
- Along the top: open (and past target) at the end of the month, raised and closed in it (with the typical time to close), non-conformities open and raised (non-conformities and incidents), 8D reports open, and root cause still needed.
- How long since the last incident, non-conformity and 8D report, each opening that item. These are rare enough that a chart says less than the date.
- One chart month by month, switching between raised and closed, non-conformities, and what was open at each month's end.
- Each area's open items and incidents, non-conformities and 8D reports (red: one of those open; blue: open tasks; green: clear).
- Pie charts by IMS Task Type (open or raised), root causes (raised or open) and sub-type, and open by assignee as bars. Root causes leave out items marked as not needing one, and "Not set" there is only items that need one.

**What's behind a number.** Any number, slice, legend entry or bar opens the items that make it up. Where an item has its IMS Task Type, assignee, root cause (when one is needed, or on a root cause chart) or sub-type (on the sub-type chart) not set, it can be set there and then, as in PSC Triage; the change goes to every copy.

**Items tab.** Each area's button is coloured by what's open in it: red for an open incident, non-conformity or 8D report, blue for other open work, green for nothing open. **See the list** under the copies-disagree note lists every item whose copies disagree, field by field with each copy's value, and the likely unlinked copies, to tidy by hand. **Match the latest** on an item makes its other copies match the one updated most recently (marked *latest*). **Dismiss** on an item leaves its copies as they are and takes it off the list and the count; it comes back only if another field starts to disagree. **Make every copy match its latest version** skips dismissed items.

**Meetings.** The meetings under the Management Meeting List (PROMTEK-21), newest first, with how many items each raised. A meeting shows its minutes (attachments, opened through the hub) and the items linked to it. **New meeting** (top right on the Meetings tab) adds one under the list with its date. **Upload minutes** attaches them and, if ticked, moves the meeting to For Reference.

**New IMS item.** Choose the areas it belongs to and its main area (where it's raised), then kind (IMS Task, Incident, 8D Report or Change Management), IMS Task Type, assignee, Promtek Staff Involved, dates, root cause required, the meeting it came from, summary, description, sub-type and root cause. It's raised in the main area with IMS Origin Item set to itself, copied to the other areas straight away, and linked to the meeting with the Active/Legacy link.
- **Root cause required?** Yes or No must be chosen for every kind except Incident and 8D Report, which always need one. Items marked No are left out of the root cause numbers and charts.
- **Incident** has tabs: Incident (Date & Time of Incident, Location of Incident, What Happened?, Incident Severity 1 to 5), Result of Incident (Description of Injury/Damage) and Response (Containment, root cause, Contributing Factors, Analysis & Planning of Corrective Actions).
- **8D Report** has tabs: 8D Information (Business Area, Customer, Customer Address), Persons Involved (filled in from Promtek Staff Involved, with more added by hand), Description of Problem, Containment, Root Cause Analysis & Plan of Corrective Actions, and Corrective & Preventative Actions.
- **Change Management** is an IMS Task with a Change Description table and a Change Documentation table.
- Tables are filled in a row at a time (**Add another**) and written to Jira as tables.
- The form only shows the fields the chosen type has in the main area's project (read from Jira, so a field added to a screen there shows up within six hours). If Jira refuses a field when raising, the item is raised without it and the hub says which were left off.
- Gap analysis items aren't raised here yet.

**The IMS Main Board's categories.** Each area's category item (PROMTEK-2 Strategic Objectives to PROMTEK-20 Quality Assurance) follows the area's colour, at each read (every 10 minutes, or **Refresh**): **Active Incident** while an incident, non-conformity or 8D report is open in the area, **Active Tasks** while other work is, and **Clear** when nothing is. So it only comes down a step once everything at the step above is closed. A category moved by hand in Jira is put back. Each move is in the audit log. If Jira won't make a move (a transition missing from the workflow, say), the IMS tile says which and why, and the hub tries again at each read. PROMTEK-1 Management Team is left alone.

**5 Whys.** Alongside Root cause, on an item's page and when raising one (on the Response tab for incidents and Root Cause Analysis for 8D reports): the problem, then "why?" asked of each answer in turn (**Ask why again**), the last answer being the root cause, whose category is chosen under Root cause. It's optional and offered on every task and sub-task, whether or not a root cause is required. Nudges, not rules: an answer about what someone did ("forgot", "didn't check") suggests asking why once more; stopping before three whys suggests going on; a root cause chosen without a 5 Whys gets a reminder, and the Stats tab counts them (under Root causes, opening the list). It's kept in Jira's **5 Whys** field (customfield_16920) as a table, Problem then Why 1, Why 2 and so on, so it's readable there; it's kept the same on every copy like the other fields, and copied to new copies. The field needs to be on the create and edit screens of IMS Task, Incident, 8D Report, Change Management and Internal Sub-Task in the ten IMS projects (a sub-task's page says so if its screen hasn't got it): where it isn't, Jira won't take it, and the hub says so (when raising) or shows it waiting on the item. Text typed into the field in Jira is shown as it is, and set out as a table when saved from the hub.

**Preboarding and onboarding.** When raising an item, **Onboarding** isn't offered as a sub-type, and **Preboarding** is offered only when Information Security is the only area. Jira's automation adds the preboarding sub-tasks to a Preboarding item. Once every sub-task under it is done (status category Done), the hub adds **Onboarding** to its sub-types alongside Preboarding, at the next read, which starts Jira's next automation. It's done once: an item that already has Onboarding is left alone. Each is in the audit log, and if Jira won't take it the IMS tile says so and the hub tries again. New sub-types added in Jira show in the hub within 12 hours.

**Root cause, when required.** On a new item, Root cause shows only once **Root cause required?** is Yes (always for incidents and 8D reports); the 5 Whys is always there. On an item's page the same, except that a root cause already filled in is always shown.

**Moving an item on.** Each item in the list has **Move…**, and an item's page has a move list beside its status: both offer the statuses Jira allows from where it is (Admin only to admins). Choosing one moves the item and every copy of it in the other areas, as the person who chose it. A copy whose workflow can't go straight there is shown as waiting on the item, and the hub tries again; it can be moved in Jira by hand. Sub-tasks move the same way from their own page.

**Sub-tasks.** Sub-tasks aren't in the Items list, and the area buttons count only the items listed (an open sub-task still turns its area red or blue). Searching for a sub-task's key, summary or assignee finds the item it's under. An item's page lists its sub-tasks, each once however many copies it has, with the areas it's in, its status and assignee. Tap one to open it in the hub, where it can be changed like any item (summary, status from those its workflow allows, assignee, dates, root cause and its 5 Whys), saved to every copy; **↑** at the top goes back to its parent. **Add a sub-task** takes a summary, assignee, dates, whether a root cause is required, a description and a 5 Whys. It's made as an **Internal Sub-Task** (or the area's own sub-task type) under the item's first copy, then copied under each of the other copies, joined by Sync links and the IMS Origin Item like any copies, and kept in step from then on. When an area is added to an item, its copy there gets those sub-tasks too. A sub-task made in Jira under one copy, from now on, is copied under the others the same way; if one of the same name is already under a copy it's joined to it rather than made twice. Sub-tasks from before this are left where they are. Sub-type sits above Summary.

**Jira rules to turn off** once the tile is in use:
- **IMS - Clone to Other Category on Creation** and **on Edit**: the hub makes the copies now. Left on, items raised in Jira would be copied twice. (Items raised in the hub name themselves as origin, which those rules skip.)
- The eleven **Task Counter** rules and **IMS - Total Task Counter**: about 130 searches an hour for numbers the Stats tab works out.
- **IMS - Task Status Transition 1/2 and 2/2**: the hub moves the IMS Main Board's categories itself (below).
- **IMS - Number of Items Needing Action** and **Number of Sub-task Requiring Action**: the tile shows these.
- Keep the Onboarding, Leaver, 8D set up and training gap rules for now.

Copies made before the tile are also still synced with their original by Copy & Sync (the original Copy & Sync Work Items recipe). That does no harm alongside the hub, but keep the IMS on that original recipe: the v2 recipe made for PSC doesn't fill IMS Origin Item. Copies the hub makes aren't Copy & Sync copies.

## Part 14g1: Gap analysis

Run `schema-067.sql` in the D1 console first. The **Gap analysis** tab is on the IMS tile, so only those with the IMS tile (management) see it.

**Each meeting's gap analysis.** Adding a meeting on the Meetings tab makes a Gap Analysis item for it in Compliance & Training, linked to the meeting. One that nothing has been put in yet isn't left behind: it moves on to the next meeting instead, until it's used. Before the first meeting is added through the hub, **Start one now** makes one for the latest meeting.

**Gap areas.** Inside it, **＋ New gap area** for each team or group being looked at (keep Projecting, Service and Condor apart, as each person is assessed by their line manager). Each goes through six steps, and shows only what each step needs, so nothing earlier colours what comes later:
1. **Skills needed**: the name, team, Objective(s), Promtek Staff Involved, Industry Regulations / Standards, and the Identified Skills Required, one a line, each with the level needed. **Lock the skills** when they're right: from then they can't change, so everyone is assessed against the same thing.
2. **Plan assessments**: for each person, who assesses them (their line manager, set on their page under Admin, People; anyone else can be chosen), the Assessment Tasks and the Date of Assessment. **Send the assessments** makes a Skill Assessment item for each, assigned to the assessor, who's told (IMS notifications, "Skill assessments").
3. **Assessing**: each assessor rates their person on each skill, 0 None, 1 Aware, 2 With help, 3 Competent, 4 Can teach it, with a note. They don't see the level needed, or anyone else's ratings; nor does anyone looking at the gap area until every assessment is in. Assessors find theirs under "Your assessments to do" at the top of the tab. Each completed assessment is written to its Skill Assessment's Assessed Current Skill and completed in Jira.
4. **Gaps**: once the last assessment is in, the ratings and levels needed are shown side by side (green meets it, amber one level short, red two or more short), and every skill rated below the level needed is listed as a gap. Each is kept, with a Plan for Gap, Training Provision and due date, or dismissed. Gaps the ratings didn't show can be added by hand. **Raise the training** makes a Training Requirement for each kept gap; with none kept, the area is closed.
5. **Training**: each gap's training is marked done in the hub, or its Training Requirement completed in Jira (picked up at the next IMS read). A Toolbox Talk can be arranged straight from the gap. **On the training matrix** links the gap to a matrix course, or adds it as a new one, by hand; training done is then recorded on the matrix. Once done, **Did it work?** records a fresh rating, to show the training was effective.
6. **Gaps filled**: once every kept gap's training is done, the Gap Area moves to Gaps Filled; once every area in the gap analysis has, it moves to All Gaps Closed.

**In Jira.** Everything entered is written to the items' fields as it's saved: Objective(s), Team, Promtek Staff Involved, Industry Regulations / Standards, Identified Skills Required (a table with the levels), Assessment Tasks, Who is being assessed, Date of Assessment, Assessed Current Skill (a table), Identified Gap, Plan for Gap, Who Requires the Training, Training Provision and the Training Requirement's Due date. Fields are found by name; any a screen doesn't have are noted on the tab. Items are moved through the workflow to the status that fits each step. Make changes in the hub: changes made to these fields in Jira aren't read back (only Training Requirements being completed are). The hub never sets "Information Filled". Gap items are kept out of the IMS items list and stats.

**Jira automations to turn off** once this is in use: the monthly Gap Analysis creation, and every gap analysis rule (Information Filled making a Gap Area or Skill Assessments, Skill Assessment completed copying to the Gap Area, Training Provision making a Training Requirement, Training Requirements completed moving the Gap Area to Gaps Filled, and Gap Areas filled closing the Gap Analysis). Left on, they'd make items twice, and copy ratings onto the Gap Area before every assessment is in.

**Overview.** The tab lists the open gap analysis and its areas with their step and progress, earlier ones folded away, and skills that keep coming up as gaps.

## Part 14g2: Training & Policy

Run `schema-065.sql` in the D1 console first. Whoever has the **IMS** tile (management and admins) sees it as IMS, with **Training** and **Policy** tabs alongside Items, Stats and Meetings. Everyone else sees it as **Training & Policy**, which shows just three lists: tool box talks coming up for them, tool box talks for them to acknowledge, and policies for them to acknowledge. Arranging talks, publishing policies, keeping the matrix and seeing who has acknowledged need **Manage training and policies** (management by default; change it under Admin, Access).

**Training.** Courses (with how often they're due again), grouped into divisions, with each person's state for each: done (with the date, an expiry, evidence link and note), required, optional, not applicable. Expired and due-within-30-days show in red and amber. Five views:
- **Overview**: how much required training is in date, the next tool box talk, counts of expired, due soon and not done (each filters the list), everything that needs doing (most overdue first), and each division's figure (opens its matrix).
- **Tool box talks**: coming up, to acknowledge and held.
- **People**: everyone, least in date first, searchable and by division; open someone for their training, worst first.
- **Courses**: each course with a bar of who's in date, due, expired and not done; open one for who has it.
- **Matrix**: the grid, one division at a time (or every division), with symbols in place of dates (**Show dates** brings them back).
Anywhere, choosing a person's course opens it to record training. **＋ Course** and **Download CSV** are at the top right.
- **Everyone on the hub is in the matrix.** Someone not yet in a division has no courses that apply; the cog on their page sets their divisions (and a note, such as their role). A name from the old spreadsheet that doesn't match anyone on the hub can be matched to someone, or taken off the matrix from the same cog.
- **Changing a course.** Open it under Courses and use the cog: **Edit the course** (name, category, how often, divisions) or **Delete the course**, which takes it off the matrix and every division but keeps the training recorded against it. A person in the matrix is linked to their hub account by name; anyone left unlinked can be linked by hand.

**Bringing in the current matrix.** `training-matrix-import.sql` (sent separately, not in the ZIP, as it holds people's training records) loads the AD2 matrix: 72 courses across Service Division, Projects Team, Office/Sales, Development team and IT Department. Run it once, after `schema-065.sql`, in the D1 console or with `npx wrangler d1 execute <database> --remote --file=training-matrix-import.sql`. Run it only once: running it again would put the spreadsheet's values back over changes made in the hub since.

**Tool box talks.** **Create tool box talk**: title, date and time, length, where, a Google Meet or Teams link, what it's about, the matrix course it counts as (if any), and who it's for (everyone, teams, matrix divisions or named people). It's raised in Jira as an Internal Training item in Compliance & Training, dated the day of the talk. Everyone it's for is told straight away and reminded each morning until the day, with a countdown; the meeting link is on the alert and the talk. Once the talk has started they acknowledge it; if it counts as a course, that's recorded on the matrix. Management see who has and hasn't acknowledged, can change the link or time, and can cancel it.

**Before and after a talk.** Run `schema-068.sql` first. When a talk is arranged, its Internal Training item gets the talk's day as its Target end date and is moved to **Training Date Confirmed**. Each hour the hub looks for talks that have finished: each is moved to **Training Provided**, the join link is put away (management still see it under Change it), and everyone it was for who hasn't acknowledged it is emailed the link to acknowledge it (Training & Policy notifications, "Tool box talk to acknowledge", emailed by default) and shown an alert on their home screen. The alert can't be dismissed; it goes once they've acknowledged. Talks that finished more than three days before this first runs, and talks from the old spreadsheet, aren't chased. If Jira won't make a move (a status named differently, say), the talk says so to management.

**Reminding.** On a tool box talk (once it has started) and a policy, management see **Email the N people who haven't acknowledged it**. Each person still to acknowledge it gets an email straight away (whatever their notification settings), with a link that opens it ready to acknowledge, and the same in the hub's notifications. The page shows when everyone was last reminded. It can be sent once every 10 minutes, and each one is in the audit log.

**Acknowledging.** Under "I understand the toolbox talk provided to me on" and the date it was held, everyone chooses how they found it (good, OK or poor) and can leave feedback. Management see the totals and the comments on the talk, and each person's face beside their name.

**Who's had each one.** Under Training, **Tool box talks**, **Who's had each one**: every topic across the top, everyone on the hub down the side, and the date and time each last acknowledged it. A topic is due again a year after it was last acknowledged: amber in the month before, red once it's a year or more. A cross is someone asked to a talk on it who hasn't acknowledged it; a dash, someone never asked. The Overview shows the same totals. A talk's **Topic** (on the new talk form, suggested from earlier ones) is what groups repeats of the same talk; left blank it's the title.

**Bringing in the old spreadsheet.** `toolbox-talks-import.sql` (sent separately, not in the ZIP, as it holds people's records) brings in the talks already held from the Training and Awareness schedule: ISO Accreditation (1 July 2025), ISO and Fire awareness (6 August 2026) and Housekeeping (7 October 2026), with who was asked and when each person completed it. Run it after `schema-068.sql`, in the D1 console or with `npx wrangler d1 execute <database> --remote --file=toolbox-talks-import.sql`. Running it again does no harm. Names are matched to the hub either way round; anyone whose name doesn't match isn't brought in. Topics on the spreadsheet with no date yet are left to be arranged as talks.

**A talk's documents.** The presentation or any other document can be attached when the talk is created, or later from the talk (**Attach a document**, up to 50 MB each). They're kept as attachments on the talk's Internal Training item in Jira, so they're there too, and ones attached in Jira show in the hub as well (each time the talk is opened, or with **Check again**). Everyone the talk is for sees them on the talk, on the Training & Policy tile or the IMS tile. PDFs and pictures are read right on the page; PowerPoint and Word files open in PowerPoint or Word (browsers can't show them), so a PDF copy saved alongside lets everyone read it in the hub. Management can remove them. (The hub's pages now allow frames from the hub itself, for the PDF reader; nothing from anywhere else.)

**Sending the acknowledgement link.** Once a talk has started, management see **Send people straight to the acknowledgement** on it (and on every policy): a link to copy into an email or chat message. It opens that talk or policy, ready to acknowledge, for anyone it's for: on the Training & Policy tile for staff, or the IMS tile's Training or Policy tab for management. It asks them to sign in first if they need to.

**Policies.** Publish a policy with links to its documents, a version, who must read it and an acknowledge-by date. Nothing is made in Jira. Each person ticks "I have read and understood this policy" and acknowledges it. Management see who has and hasn't. A new version asks everyone again. Those who haven't acknowledged are reminded on Mondays.

**Notifications.** The tile's bell chooses how new talks, talk reminders, new policies and policy reminders arrive, like other tiles.

## Part 14g3: Birthdays

Run `schema-066.sql` in the D1 console first. Until it's run, people still save as before and no birthdays show.

Each person's page (Admin, People) has an optional **Birthday**: the day and month only, no year. On the day, from 7am on weekdays:
- The home screen's news says whose birthday it is ("It is Sam Lee's birthday today: wish them a happy birthday"). Birthdays shared with someone else are one message ("Birthdays today: Owen Hume and Sam Lee"). The person themselves is wished a happy birthday instead, and told who they share it with.
- Everyone gets a notification, worded the same way, under **Everything else**, **Birthdays** in the bell's choices (in the hub by default, not emailed; each person can change it).
- Birthdays on a Saturday or Sunday are caught up on the Monday, as belated. A 29 February birthday falls on the 28th in other years. People who have left aren't included.

## Part 14h: Notifications

Run `schema-062.sql` in the D1 console first. Until it's run, alerts are emailed exactly as before.

**The bell.** The bell at the top of every page shows how many notifications are new; press it for the list. Pressing one opens the page it's about, with the PSC, IMS item, contract or near miss open. It checks for new ones every minute. On a device that allows notifications, new ones also show on screen while the hub is open in the background. Browsers only show them while the hub is open somewhere; with it fully closed, email is the way to hear.

**Choosing.** Each tile has a bell button at the top right of its page. Everyone chooses, for each thing that tile can tell them about, whether it shows in the hub, is emailed, both or neither; and for PSC and IMS whether it's every item or only those assigned to them. PSC also lets you untick customers (wherever their tickets are raised) and pick priorities. IMS lets you untick areas. Emails can come one at a time or as one email at 8am, and can be held outside 8am to 6pm, Monday to Friday. "Everything else" (from the bell or the home page) covers messages for everyone and any other alert.

**What PSC tells you about.** New PSCs, assigned to you, customer comments, team comments and internal notes, status or owner changes, resolved, first look overdue, and customers waiting. The hub sees these as it reads Jira (every ten minutes), so they come a few minutes after the change. A customer's copy of a PSC ticket isn't counted twice. Nobody is told about what they did themselves.

**Every other alert** the hub sends to a person (estimate requests, new orders, timers left running, near misses, renewals and the rest) now follows that person's choices. Alerts to the hub's own alert address, and to people not in the hub, are emailed as before.

## Part 14f: Which Jira projects the hub uses

The hub only lists and searches customer projects, the ones in the **Promtek UK Customers** and **Promtek SA Customers** categories, plus its own working projects: MES (Condor Dev), PSC (service items), PMB (general tasks and assisting), PROMTEKIT and ASSET (IT support) and the ten IMS projects (internal time). Any other project, such as CSIMS, CSIMSB, CSIMST, ARCHIVE, TEST or TPB, is left out without needing to be listed, so a new testing project stays out as long as it isn't put in a customer category. CSIMS, CSIMSB, CSIMST, ARCHIVE, TEST and TPB are also blocked outright, in case one is ever put in a customer category by mistake. Both lists are at the top of `src/jira.js`.

Looking up a particular item by its key still works, so TEST is a safe place to try things out. The list of customer projects is read from Jira every six hours.

## Part 14f2: Changes in Jira made as the person

Without this, everything the hub does in Jira shows in Jira's history as the hub's own account. With it, a change someone makes in the hub is made as them. That covers editing an IMS item, adding a sub-task or comment, moving a job, raising a tool box talk, uploading a file, and changes to customers' copies of PSC tickets (assigning, resolving, commenting and so on, from the PSC tile too). The exceptions all stay with the hub's account:
- The PSC board's own items (PSC-…), whoever changes them, including making their customer copies.
- Fetching the latest from Jira.
- The hub's own background work, such as IMS copies and keeping them in step, and a change Jira didn't take first time that the hub tries again later.

Reading from Jira always uses the hub's account.

**Setting it up (once):**
1. At developer.atlassian.com, signed in as a Jira admin, open **Developer console** and **Create** an **OAuth 2.0 integration**. Name it Promtek Hub.
2. **Permissions:** add **Jira API** and give it `read:jira-work`, `write:jira-work` and `read:jira-user`.
3. **Authorization:** set the callback URL to `https://<the hub's address>/api/jira-connect/callback`.
4. **Distribution:** turn on **Enable sharing**, so people other than the app's owner can connect. Fill in Promtek as the vendor, a privacy policy link, and say the app stores personal data (each person's access to Jira).
5. **Settings:** copy the Client ID and Secret, then add them to the Worker:
   - `ATLASSIAN_CLIENT_ID`, as a variable or a secret.
   - `ATLASSIAN_CLIENT_SECRET`, as a secret: `npx wrangler secret put ATLASSIAN_CLIENT_SECRET`.
6. Run `schema-069.sql` in the D1 console.

**Connecting:** until someone connects, the hub asks as soon as it opens, in a box that can't be closed: **Connect my Jira account**. Their home screen alerts say the same. **Connect** takes them to Atlassian once, to allow the hub, and back. The hub checks the Atlassian account is theirs, on Promtek's Jira, before keeping it. If connecting doesn't work (the page says why), **Back to the hub** lets them carry on until they next open it. If Atlassian says the app needs approving, a site admin approves it once in admin.atlassian.com under Connected apps. Nobody is asked on the shared tablet, or while viewing as someone else.

**How it keeps working:**
- **Storage:** each person's access is kept locked (encrypted with a key made from the client secret) and renewed as it runs out.
- **If the connection stops:** if it lapses (after about 90 days unused, or if they remove the app from their Atlassian account), their change still goes through as the hub's account, and their home screen asks them to **Reconnect**.
- **If their own account can't do something:** anything their Jira permissions don't allow is done as the hub's account instead, so nothing stops working.
- **Changing the client secret:** this disconnects everyone, and they each connect again.

## Part 14f3: The shared tablet

A company tablet stays signed in to the hub as **automation@promtek.com** (set `TABLET_EMAILS` to use another account, or several, separated by commas). Instead of the home screen it shows **Who's using the tablet?**: each person taps their name and enters their PIN, and the hub is theirs.
- **Who it acts as:** their tiles, their time, and their changes in Jira (as them, once they've connected their Jira account). The audit log notes when each person starts using the tablet.
- **Switching and timing out:** **Switch user** in the top bar goes back to the names. Left untouched for 30 minutes (set `TABLET_IDLE_MINUTES` for another time, from 1 to 240), the page is covered by **Still you, <name>?**. Their PIN carries them on exactly where they left off, with anything half-typed still there. **No, switch accounts** goes back to the names. While it asks, nobody can carry on as them, and if a change was sent just as it locked, they're asked for their PIN and can send it again.

**PINs.** Each person sets theirs from their own sign-in, under their account menu, **Shared tablet PIN**.
- **Rules:** 4 to 8 digits, not one digit repeated, and not a run like 1234.
- **Storage:** kept only as a salted hash.
- **Who's listed:** everyone in the UK (anyone not marked Promtek Africa on the company chart). Anyone without a PIN yet is marked **No PIN yet**, and tapping their name shows how to set one from their own phone or computer.
- **Wrong PINs:** five in a row lock that person out on the tablet for 15 minutes.
- **Changing or removing a PIN:** this ends any session on the tablet under the old one.

**On the tablet nobody is an admin.** Admin tools, the settings cogs, viewing as someone else, connecting a Jira account and setting a PIN all need the person's own sign-in. Everything else (management permissions from their groups included) works as usual.

**Setting it up:**
1. Run `schema-070.sql` in the D1 console.
2. In Cloudflare Zero Trust, make sure automation@promtek.com can get through the hub's Access application. Give it a long session (a policy just for it with a session duration of a month, say), so the tablet isn't asked to sign in to Google often.
3. On the tablet, open the hub in Chrome, sign in as automation@promtek.com, and install it as an app (Chrome menu, Add to Home screen / Install app). It opens full screen from there.
4. Ask everyone who'll use it to set their PIN (the tablet also tells anyone without one how, when they tap their name).

**Keeping it to the hub (kiosk).** A web page can't stop someone leaving it, so this is done on the tablet:
- **Android's App pinning (free):**
  - **Turn it on:** Settings → Security → More security settings → App pinning (the wording varies by make), with **Ask for PIN before unpinning**.
  - **Pin the hub:** open the hub app, open the app switcher, tap the hub's icon and choose **Pin**.
  - **Get out:** hold Back and Overview together (or swipe up and hold, with gesture navigation), then enter the tablet's own screen-lock PIN. Only admins know that PIN.
- **Fully Kiosk Browser (a paid app, a few pounds per tablet):** locks the tablet to the hub, keeps the screen on, and reloads if it crashes. Its exit is a secret gesture (a swipe from the left edge, or several taps in a corner) followed by its own kiosk PIN.

## Part 15: 8x8 calls

Engineers open the tile, pick a day and tap to fetch their calls. Nothing is pulled from 8x8 until someone asks, which keeps it quick and means each person sees their own calls.

Missed incoming calls are left out, since there's nothing to log against them; outgoing calls always show. On the everyone view each call carries the name of whoever dealt with it.

Each call offers four choices: relate it to a job, to an existing PSC, raise a new PSC, or discard it. Anything but discard leads to logging the time, and the customer step is skipped when the number is already known. An unrecognised number asks who it was, and remembers the answer, so the list gets better the more it is used. A number can also be marked as not work related, and it won't be suggested again.

### Setting it up

1. In the 8x8 Admin Console, go to **API Keys → Create App**, give it a name with no spaces, and tick the **Work Analytics** product.
2. Create or pick an 8x8 account for the hub to use, with Work Analytics access. **Sign in as that account and open Analytics in a browser once**, or the API will refuse it.
3. Find your PBX name at https://admin.8x8.com/company/pbx.
4. In the Worker's **Settings → Variables and secrets**, add as **Secrets**:
    - `EIGHT8_API_KEY`: the key from step 1
    - `EIGHT8_USERNAME` and `EIGHT8_PASSWORD`: the account from step 2
    - `EIGHT8_PBX_ID`: your PBX name, or `allpbxes`
    - `EIGHT8_BASE_URL`: only if you are on the EU region, set it to `https://api.8x8.com/eu/analytics/work`
5. On the Admin page, select **Test the 8x8 connection**. It reports how many calls are on the system today.
6. Still on the Admin page, fill in each engineer's **extension** in the engineers table. Calls are matched to people by extension, or by the name on the call if the extension is blank.

## Part 16: XP shop (demonstration)

The shop is visible to admins only, so you can show it to people while the rewards are being agreed. It has your reward list, works out who qualifies, and shows what a reward would cost: how many levels, how much XP, what level and title you would drop to, and how long it would take to earn back at 60 and at 400 XP an hour.

Nothing is spent. There is no route in the hub that reduces anyone's XP or level, so it can be demonstrated safely.

Pricing works two ways on purpose. **Cash and career rewards cost a set number of levels**, so they get dearer the further up someone is: £100 costs 120 levels, which is about 58,000 XP at level 300 and about 203,000 at level 900. **Time off costs a fixed amount of XP**, set at the level it unlocks, so it stays reachable however senior someone gets: an extra holiday day is always about 68,000 XP, which is 150 levels at level 300 but only 38 levels at level 900.

When you're ready to make it real, the parts still to add are a way to request a reward, an approval step for team leads, and the ledger entry that takes the levels off.

## Part 17: Obsolescence surveys

The obsolescence app now lives in the hub. The Google Sheet, the Apps Script and the Zapier step are no longer involved.

- **The equipment library** ships with the hub, seeded from your master sheet: 25 VDUs, 11 control PCs, 6 amplifiers, 75 PLC cards, 50 software entries and 115 critical spares. It grows on its own: anything an engineer types during a survey is added, so suggestions improve with use.
- **The client list** is read straight from Jira, from the Obsolescence Reports issues, with the contract number and service level pulled from the matching Service Contract issue exactly as the old script did.
- **The survey** is filled in section by section: site details, control servers, VDUs, amplifiers, load cells, PLC panels, software, critical spares, then notes. Each item gets a condition, and part numbers suggest from the library as you type.
- **The report is a PDF**, in the same style as the risk assessment, with a summary of what was found by condition. It is attached to the Jira item, filed in the shared drive under a folder for that client, and the report link field on the issue is updated.
- **The job moves on**: the Obsolescence Reports item goes to **New Survey Added**.

### The sales review

Anyone whose team is set to **Sales** on the Admin page is asked first whether they want to **survey a site** or **review surveys**, so nobody is locked out of either job. Reviewing shows every report sitting at New Survey Added, with a button to read the PDF, and there's a switch on each screen to move between the two. **Finished reading** then offers **Quote required** or **No quote needed**.

Quote required creates a **Quote** in the customer's project, under their Active Quote List, summarised as "Obsolescence quote for [survey date] Survey", assigned to the salesperson, and linked so the quote is caused by the report. Either choice moves the report to **Report Up To Date**.

### Setting it up

Add one more **Secret** in the Worker's **Settings → Variables and secrets**:

- `OBS_DRIVE_FOLDER_ID`: `1s6Vq0rwZoSjHlkQ1OpIVCHNpPButKkWN`

The same service account used for risk assessments does the uploading, so share that folder with it as well, as **Content manager**.

Two things to check in Jira: that **New Survey Added** and **Report Up To Date** are both reachable from wherever your reports usually sit, and that a link type named **Causes** exists. If it doesn't, the hub links the quote as "relates to" instead and says so.

## Part 18: Retiring the old obsolescence app

28. The tile now opens the hub's own obsolescence app, so nothing needs copying in.
29. Keep the old GitHub Pages copy and its Apps Script running until a few surveys have gone through the hub, then retire them. The `public/apps/obsolescence/` folder can be deleted once you do.

## Part 19: The ELO engine

Each finished category is a match between the job and the people who logged time on it. Doing it in less time than the estimate raises their ELO, running over lowers it, and how much depends on how hard the job was rated against their own ELO and on their share of the hours. Whatever people gain, the job's own learned ELO loses, so ratings stay comparable with job difficulty instead of creeping upwards.

- **What gets rated:** categories recorded under Completed job tracking, three days after they finish so late time logs still count. Categories with no estimate, no time or no difficulty are listed as not rated, with the reason.
- **Job ELO** is 750 + 250 × the weighted score from the order's difficulty scores, unless the category already has one.
- **XP rates** use each person's ELO as it stood on Monday morning, so a rating that moves mid-week never changes what the rest of that week earns.
- **Rank** shows the best reached in the last three months, so one difficult job never costs anyone their rank.
- **History:** everyone sees their own on the XP & rank page, and leads see anyone's from Reports. Admins can undo a rating, which puts back both the person's points and the job's.

### Starting it

1. Under **Admin, ELO engine**, choose the date to rate finished jobs from and select **Start the ELO engine**. Today rates only work finished from now on; an earlier date replays jobs already recorded, oldest first.

## Part 20: Jobs, disputes and modifiers

**Jobs tile.** Every open order in the customer projects, with each category's job ELO and its time logged against the estimate. Mine shows categories you've logged time on in the last six months; My team and All show the rest.

- **Who's on it.** Each category (and each item on an older order) shows its Assignee as a picture (or initials, or ? when nobody is assigned) and everyone in Promtek Staff Involved on that category as smaller ones beside it, up to five then "+N". The Assignee isn't repeated among them. Hover over them, or tap on a phone, for the list of names. Each sub-task shows its own assignee's picture before its key. Searching finds orders by these names too.
- **Icons and status.** Each order has the purple Epic icon before its key, and each category its discipline's icon (Software, Hardware, Site visit, Condor, from `public/icons/`). Each category shows its Jira status and how many of its sub-tasks are done.
- **Sub-tasks.** Under each category its sub-tasks always show; on older orders they start folded away. Each has a rough guide to its time: the category's estimate shared out by the agreed weightings for its kind of sub-task (the same ones quoting uses, a weight of 1 for any kind not listed; on older orders, equal shares of the item's estimate). It's only a guide while there's little data: only the category as a whole going over its estimate counts towards ELO or estimate alerts. Time logged to sub-tasks counts in their category's total (Jira's Σ Time Spent). Each shows that estimate, its time logged, its status and **Log time**, which opens the Log time form for it. Tap a status to move it to any status Jira allows from there; the move is made in Jira as the hub's Jira account and recorded in the audit log under Jobs. Only sub-tasks in customer projects can be moved.
- **Filters.** Customer, Team (when there's more than one), Category (Software, Hardware, Site visit, Condor, or older orders' items), Assignee and Status, as well as the search. Category and Status show only the categories that match. Assignee finds orders where someone is the assignee of the order, a category, an item or a sub-task. Status shows only the categories and items in that status.
- **UK or South Africa.** Anyone who sees orders from both countries gets a Country filter on Jobs (it narrows the list, the customers to choose from and the timeline). Quick tasks on the home screen have the same choice (Both, UK, South Africa) when there are tasks from both, remembered on that device.
- **Order status and documentation.** Each order shows its own status from Jira beside its name. Under its categories is its Documentation Check Phase, with its status, which can be moved on there like a sub-task, how many of the documents its categories need are finished, and which categories still have some to finish (each opening its documents). Once every category is done and the phase isn't, the order says that's what it's waiting on. The phase can't be moved to Done while any of its categories' documents are unfinished.
- **Team timeline.** On All, picking a Team shows that team's open orders on a timeline above the list. Each category is a bar as long as its estimate in working days (7.5 hours of one person's time a day), split into its stages by their estimates. A due date always decides when it finishes, then a start date: the category's own (Jira's Due date and Start date fields), or else its order's. Hardware, Software and Condor run alongside each other, and the Site visit (commissioning) comes after all three; a site visit dated before that work is due to finish is outlined in red. It's kept live: a category that should have started and isn't done runs from today for what's left of its estimate (its estimate less the time logged), and the site visit after it moves with it; one past its due date is outlined in red, with a red line from its due date to today (and a red mark at the due date of any that won't now finish by it). Tapping a bar opens a small box with its key (to open it in Jira) and its start and due dates, which team leads, management, admins and developers can change or clear there; they're saved on the category in Jira. Along the top, how many of the team's jobs are running each working day, with days with nothing running hatched and days with more than one shaded. Orders with no dates to go by are listed under it, where team leads, management, admins and developers can give one a due date (worked back from: the site visit finishing then, the rest before it) or a start date (worked forward from); it's set on the order's Epic in Jira, as them, and recorded in the audit log. Weeks and Months change the scale. Nothing needs setting up.
- **Older orders.** Orders from before categories show on My team and All with their open items and who each is assigned to; Mine shows only the ones assigned to you.
- **Difficulty set later.** A category quoted without a difficulty shows **Work out difficulty** instead of Dispute. Score the four areas, with an optional estimate. A team lead, Management or an admin sets it straight away; anyone else's goes to the team lead like a dispute. It is kept alongside the quote as an agreed dispute is (reason "Difficulty set after the order was made"), XP already earned on it is recalculated, and the ELO is written to the category in Jira.

**New order emails.** As well as the home screen alert, each new order emails the leads of its team once: Service orders to Service leads, Projects orders to Projecting leads. An order whose division still isn't set a day after it was created goes to both. It runs hourly, and the first run only records where things stand, so nobody is emailed about orders already there.

**Disputes.** Anyone can dispute a category's difficulty: their own scores for the four areas, an optional better estimate, what changed, and a comment. It goes to the team leads for the order's Promtek Team (Service or Projecting; any lead if it has none), who agree, adjust or decline it in Jobs. Nobody decides their own.

Once agreed:
- the agreed ELO and estimate are used for XP and by the ELO engine, and the XP already earned on that category and its stages is recalculated;
- the quoted scores, ELO and estimate are kept alongside, for quoting;
- the agreed ELO is written to the category in Jira with a comment. If Jira can't be reached, the hub carries on with the agreed values, tells the lead, and retries every hour.

**Estimate alerts.** Every hour, open Service and Projecting categories are checked against their estimate. Team leads are emailed once at 90% and once when it passes. The first run only records where things stand, so nobody is sent alerts for jobs already over. An agreed dispute starts the alerts again against the new estimate.

**Modifiers.** From XP & rank, anyone can ask for something to be taken into account: Supporting apprentices, Training someone, Covering for absence, Learning on the job, Heavy workload, Unwell or Personal circumstances. No details are recorded. Their supervisor (the manager on the company chart) is emailed, without saying what it is, and agrees or declines it in Jobs. Only the person, their supervisor and admins can see it. While it applies, time logged counts for less towards ELO in both directions.

Alert emails go to each lead or supervisor's own email address through the mail relay, falling back to `ALERT_EMAIL` when there's nobody to send them to.

## Part 20b: Job documents

Each category on a job has the documents it needs. The engineers on the job fill them in as the work goes on, a piece at a time, and the hub lays each one out as a Promtek document (the blue band and logo, the date and order number, the customer's details, the version table, contents, tables headed in Promtek blue and the accreditations and company details on every page). It's for everyone who can open Jobs.

- **Choosing them.** Each category in Jobs has a **Documents** button showing how many are issued of those it needs. A team lead, Management or an admin ticks which documents a category needs. Categories made from the day this went live start with those usual for their kind ticked (Software: Requirements Specification, I/O List, Software Test Specification, Software Backup Record and Operator Manual; Hardware: Panel Build and Wiring Check, Factory Acceptance Test and Electrical Drawings; Site visit: Site Visit Report and Commissioning Report; Condor: Condor Configuration Record, Network and IP Schedule and Software Backup Record). Older categories have none until a lead ticks them. Anyone can also start a document that isn't on the list.
- **Working on one together.** Everyone with Jobs can open any document on a job and work on it at the same time, like a shared document: each change is saved as it's made (only the answer that changed, so nobody undoes anyone else's), everyone else's changes appear within a few seconds, and the top shows who else has it open, with the box each is in outlined. A document that has never been issued can be deleted (**Delete this draft**) by whoever started it or a team lead; files already put on the category in Jira stay there.
- **Filling them in.** Each document opens as a form of its own: text, tables (with **Paste from Excel**, matched by the headings in the first row where it has them, otherwise taken in the order shown), numbered tests with Pass, Fail or Not applicable, checklists, steps, pictures with captions, files, signatures drawn on screen, and repeating sections for manuals (one per area of the plant). It saves as you type. The Software Test Specification starts with the usual tests, and the Requirements Specification with the usual contingency wording. **Preview** shows the PDF as it stands, marked DRAFT.
- **Issuing.** **Issue it** asks what the version is, adds it to the version table, lays the document out and puts it on the category in Jira as `FDL-668 Requirements Specification v1.pdf`, and (with Drive filing on, below) straight into the job's Drive folder, with a link to it from the document. The long lists (I/O, alarms, recipe parameters, network, spares and loop checks) go on as a spreadsheet as well, grouped and filterable. Files added to a document (backups, drawings, the customer's spec) go straight onto the category in Jira too, up to 25 MB each. **Change it** opens it again; the next issue is the next version.
- **Holding a category back.** A category can't be moved to Done from the hub, nor its last open sub-task, while any document it needs isn't issued. Moves made in Jira itself aren't stopped.
- **Time and XP.** **Log time** on a document logs to the category in Tempo, like any other time on the job, so it counts towards the job's hours and its ELO as normal. Its description starts "Documentation:", and it earns 1.5 times the XP (set per document).
- **Reminders.** Each person's outstanding documents are on the home screen in a **Documents** tab of their own, by job: those on categories they're assigned to, in Promtek Staff Involved on or have logged time on. Each Monday morning team leads get one alert listing the documents outstanding in their team, by job (Jobs notifications, **Job documents outstanding**).
- **The list.** **Every kind of job document** (from the Documents page) lists them all, with how many have been issued and the average time logged on each, for quoting.
- **Jobs settings (the cog on Jobs).** For admins, team leads, Management and developers (the **Job document settings** permission in Admin, Who can use what). A table of every kind of document: untick **In use** to take one off the list, tick which kinds of category (Software, Hardware, Site visit, Condor) each is usual on, and set its XP rate, then **Save**. **Details** changes a document's name, group, who it's for and so on; the hub's own documents keep their fields, so **Copy** one to change those.
- **Making a new document.** **Make a new document** opens a builder, like a Google form: name it, choose where it's usual, its title and the line under it, which details go at the top (customer order number, site address, software version and so on), and whether its pages are landscape and its tables also go out as a spreadsheet. Then add sections, and in each add fields: short answer, paragraph (with wording it starts with), date, number, dropdown, table (its columns, each text, a date or a dropdown, narrow, normal or wide, and optionally grouped by one), tests (with the tests it starts with, an expected result and a witness), checklist, numbered steps, pictures, files, signatures (who signs), a repeating part (such as one per area of the plant, with its own fields) and guidance notes. Fields and sections can be moved up and down. **See the template** shows the blank document as the hub will lay it out. **Delete** takes any document off every list, the hub's own included, for a document that will never be needed: it's no longer needed on any job, so it holds nothing back, and those already written still open as they were. Deleted documents are listed under **Deleted** with **Bring back** (one made here and never used is deleted altogether). Bringing one back doesn't tick it again on the jobs it was taken off.
- **Filing in Google Drive** is also in the Jobs settings (below).

**Filing in Google Drive.** The hub can take over from the Jira automations "(NEW) ADMIN - Upload Documentation" and "LEGACY - Upload Documentation" and their two Zaps. Every few minutes it looks for attachments added to customer jobs and puts each one, once, in the job's folder in the shared drive:
- on the order (the Epic): in its folder, named by its key (FDL-668);
- on a category, or one of its sub-tasks: in the folder for its kind inside that (Hardware, Software, Condor Software, Commissioning);
- on an older order's item: in the folder for its kind, as the old Zap did (Assembly, Configuration & Testing; Purchase Order; Kestrel Software; StoraWeigh Software; Condor Software; Hardware Delivery; Commissioning).

Items ticked Customer Item, the template project, sub-tasks of older items and other kinds aren't filed, as before. A missing kind folder is made; a missing order folder is waited for and tried again with longer gaps, and after ten tries Admin is alerted, with a Retry in Job documents. Documents issued in the hub go in as soon as they're issued. Only attachments added after it's switched on are filed.

To switch it over:
1. If the hub doesn't have its Google service account yet, set it up as in Part 11's *Setting up the Google Drive upload*, steps 1 to 4 and 6 (`GOOGLE_SERVICE_ACCOUNT`).
2. Add the service account's email as a **Content manager** of the shared drive the job folders are in.
3. In Jira, turn off the two automations, and in Zapier turn off "NEW Documentation Auto Upload" and "Documentation Auto Upload".
4. In the hub, open Jobs and its settings cog. Under **Filing in Google Drive**, select **Check the hub can reach the drive**, then **Switch on** (admins only).

**Setting it up:** run `schema-079.sql`, `schema-080.sql` and then `schema-081.sql` in the D1 console. The day the hub first reads Jobs after that is the day new categories start getting their usual documents.

## Part 20c: Customer feedback

At the end of a point of work assessment, before the customer signs it off, the engineer hands the phone to the customer for Promtek's customer feedback form: how satisfied they were with the work (1 to 5), whether their issue was resolved, how likely they are to recommend Promtek and how confident they are that Promtek protects their data (1 to 5 each), whether they'd like Sales to arrange a visit and whether they'd give a testimonial (both needed), and suggestions. The customer can decline. Their name and email are taken from the sign off, where the email is then needed. Both the engineer and the customer sign in boxes on the screen, and the signatures are drawn on the assessment.

The answers aren't in the assessment. They go to the **Customer Feedback** tile (Management, team leads, and the Sales and Marketing teams to begin with; change it in Admin, Who can use what): the number of responses, average satisfaction, how many issues were resolved and how likely customers are to recommend Promtek, then each response, newest first, filterable and searchable. A customer wanting a visit alerts the Sales team, one offering a testimonial alerts Marketing, and each can be marked as contacted. Poor scores (2 or less, or not resolved) alert Management. The alerts can be changed with the bell on the tile.

**Setting it up:** `schema-081.sql` (with Part 20b).

## Part 20d: Stock (demo)

The Stock tile is open to developers only to begin with. Open it to more people in Admin → Permissions (the **Stock** tile, plus **Manage stock** and **Stock overrides**) when it's ready.

1. In the D1 console, run every line of `schema-083.sql`, then `schema-084.sql` and `schema-085.sql`, then `schema-101.sql` (full shelves and Quoter links), `schema-102.sql` (workshop and closet, and bins) and `schema-103.sql` (the label print queue).
2. Deploy. Nothing else needs setting up: there are no new secrets.
3. Open the Stock tile's settings (the cog; admins, team leads, management and developers):
   - **Locations**: **Add a rack** makes a location for each shelf in the workshop or the closet, numbered from the bottom: Workshop rack 1 with 5 shelves gives WR1-S1 (bottom) to WR1-S5 (top), in the area Workshop Rack 1; Closet rack 1 is CR1-S1 and so on. Racks added before there were places (R1-S1) are listed at the top of Locations to say which place each is in; their codes then take the place's letter, and their shelves are ticked to print new labels. **Add bins** makes bins in the workshop or the closet, numbered on from the last (CB1 Closet Bin 1, WB1 Workshop Bin 1). Each bin holds one item: choose it in the list, or it's the first item put in it. A bin is only suggested for its own item (or, when empty, for bin items), and nothing else can be put in it. The bottom shelf is Low, the top two High and the rest Middle; heavy items are only suggested for low shelves, moderate ones for low or middle, and each shelf's level can be changed. Any number of different items can share a shelf. **Add other locations** is for a bench, a cage or a quarantine area (a code start and a count makes several, B- and 3 giving B-1 to B-3).
   - **Full shelves**: whoever puts stock away can tick **The shelf is full now**, and managers can mark a shelf full (or as having room) under Locations. A full shelf isn't suggested for anything new, only to top up what's already on it, and has room again as soon as something is picked from it.
   - **Items**: a search box above the list finds items by name, code, part number, supplier or barcode. **Bring in from Quoter** reads Quoter's item list (through ScalePad) and adds its hardware and critical spares, with codes, supplier SKUs, costs and selling prices, each linked to its Quoter item and marked sellable; it shows what it'll do before anything changes, and can be run again to bring them up to date. A Quoter export file still works too. Items can also be added by hand, or at Intake as they arrive. Bins (screws and the like) are the "Bin" kind: quantity only. Adding an item at Intake asks only what it is (name, codes, kind, supplier, maker); its cost, selling price, days to arrive, keep at least and usually order are set here, by managers, and only managers see costs and prices anywhere. Days to arrive, keep at least and usually order can be left blank: days to arrive is then worked out from how long its deliveries have taken (from the PO date, or when the delivery was entered, to it being taken in), and when to reorder from how fast it's used (picked, taken from bins, or taken for our own use). **Two-bin** items are kept in two bins each labelled with the item's own barcode: adding one prints the two labels, and **Bin labels** beside it prints them again. Taking them in goes straight to their place, with no stock label.
   - **Sellable items and Quoter** (UK only, in pounds): an item ticked **Sellable** goes into Quoter's item list when saved, in the Hardware category, with its cost and selling price. After that, Quoter's cost and price only change when someone changes the item's cost or selling price in Stock (or a manager changes its cost while taking a delivery in); deliveries otherwise never change Quoter. Bin items and anything not ticked never go to Quoter, and only team leads, management and developers can tick it. If Quoter turns one away, the item shows **Not in Quoter**, with **Try again** on the item.
   - **Panel defaults**: the stock usually in each kind of panel.
   - **Labels**: tick locations (under Locations) or items (under Labels) and press **Print the ticked labels**. With the workshop station on (below), they print on the WAGO label printer from wherever they were sent, a phone or the tablet included; otherwise they come as a PDF, a page per label at the label size, to print at **actual size** (not fit to page). The **Label printer** card sets the label size (44 mm across the roll by 97 mm long to start with, for the WAGO 258-5000's labels), shows whether the station is on, and prints a test label. Stock labels taken in at Intake come the same way.
   - **Deleted lines**: required stock deleted from work orders, with who, when and why, to restore if deleted by mistake.
   - **Jira and Xero**: Jira moves are off to begin with, so Hardware complete only says what it would move in Jira. Turn them on when you want it to close Purchase Order and Build and start Testing & Configuration.
4. Work orders are the open Hardware categories on customer orders, read from Jira when the tile is opened (at most every 10 minutes, or straight away with **Refresh from Jira**). The parts list comes from the description of the category's Purchase Order item, a line at a time ("2 x …", "… x2", "Qty 2 - …", or a table row with a number in it).
5. **Taking stock in** is labels first. Scan what's arrived (or enter it by hand), say how many or scan each one, and press **Take it in and print the labels**: the labels print on the workshop printer (or come as a PDF when the station's off). Stick them on, then scan one: the hub suggests where it could go, and the location has to be **scanned** from the shelf or bin label where it's put (a typed or picked location isn't taken), and the rest of the delivery can go there too. The same goes for bin and two-bin items' location. Made a new item with the wrong kind (or a typo)? **Wrong? Edit the item** on the take-in screen puts it right, by whoever made it, until any of it's been taken in; after that items are changed by managers in Stock settings. Anything labelled and not put away yet is listed on Intake under **Waiting to be put away**, and scanning one of its labels there carries on. Bin items and two-bin items still go straight to their bin or shelf, as their bins carry the item's barcode.
   **Scan out**: the button at the bottom of every Stock page (where Log time sits elsewhere). Scan the label, the item's barcode or its bin, then choose **A job** or **Our own use**. For a job, choose any open work order (those needing the item come first, with how many): anything not on its list, or more than it lists, is added to its list and picked. For our own use, say how many and what it's for. Free stock is taken first; stock held for a job is only taken with a team lead's say-so, and that job then needs it again. The pop-up stays open for the next scan. Scanning in a work order's own screen works as before.
   **Kinds of item**: new items are **one at a time** unless chosen otherwise: each gets its own label as it's taken in. **By quantity** items (boxes and packs) get one label on the box: scanning it to take some out asks how many, and the rest stays in the box under the same label. **Bin** items (screws and the like) have no stock label, only their bin's.
   **Learning it**: the ? at the top of Stock walks through it with example jobs and stock (nothing reaches the real stock, Jira or the printer).
   Barcode scanners: a scanner that doesn't send Enter after a code works too, as the hub tells a scan (characters far faster than typing) from typing and presses Enter for it.
   Supplier, manufacturer and category offer a list that narrows as it's typed; something not on it can be added with **+ Add … as a new one**, and is kept for the list from then on.
   Scanning: on an Android phone or the tablet, the camera button opens the camera with a box in the middle. Line the barcode up in the box and tap (or press **Scan**): only what's inside the box is read, so one label among several gives the one wanted. Supplier labels with a 2D code in the ISO 15434 layout (DigiKey, Mouser and many component makers) or GS1 layout fill in the part, quantity, lot, date code, use-by date, serial and PO. A handheld scanner needs its "transmit control characters" (or GS1 / FNC1 output) setting on for these; the phone camera needs nothing. A Bluetooth or USB scanner that types like a keyboard works in any scan box.
6. Run every line of `schema-084.sql` too. A scanned shop barcode (EAN or UPC) that isn't a stock item yet is looked up on UPCitemdb, and what it finds can fill in the new item. The free plan needs no sign-up and allows 100 lookups a day; each barcode is only looked up once. For more, take a paid plan and add its key as the secret `UPCITEMDB_KEY`.
7. Xero isn't linked yet: deliveries are entered by hand from **Stock → To buy** (Mark as ordered).

### The workshop station (label printing)

The workshop PC signs in as the shared tablet account (automation@promtek.com) and shows the **Workshop station** instead of the PIN screen: a board of deliveries due, work orders ready to pick, high priority and waiting on parts, bins running low, picked stock not used yet, stock checks due and the day's movements, with a box to scan or type any shelf, bin, item or label code. It also prints every label anyone sends, on the printer the PC prints to. The same account on the Android tablet still shows the PIN screen: the hub tells them apart by the device (a computer is the station, an Android or iOS phone or tablet is the tablet). **Use the hub** on the station goes to the PIN screen to use the hub as someone; **Back to the workshop board** returns. **Scanning on the station**: scan anything into the box at the top of the board. It asks who's scanning (type a name and press Enter, or tap it); for the next 5 minutes it asks "Is it still them?" instead, with **No, it's someone else** to change. Then it asks whether it's going out (**Scan it out**, as above), coming in (**Take more in**, which opens Intake with it already scanned) or just to look it up. Something not on record goes straight to Intake, and a label waiting to be put away goes straight to putting it away. **Take in** and **Scan out** do the same without a scan first, and **Stock** opens the whole Stock tile (work orders, Intake, the full stock list, checks and trace). Everything is recorded as the person chosen, with their own stock rights (never admin). After 10 minutes untouched it goes back to the board.

Setting up the PC (once):
1. Run every line of `schema-103.sql` in the D1 console and deploy.
2. Install the WAGO 258-5000 Windows driver (from WAGO's download page for the printer, or the one already on the PC if it prints labels now). In Windows printer settings make it the **default printer**, and in its printing preferences set the paper to the labels: 44 mm wide, 97 mm long (a custom size if 44 × 97 isn't listed), portrait, with the gap sensor on and no scaling. Print a Windows test page to check it feeds one label.
3. Make a desktop shortcut to Chrome with this as its target (Chrome's path may differ):
   `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --kiosk-printing https://YOUR-HUB-ADDRESS/?device=station`
   `--kiosk-printing` prints straight to the default printer without the print dialog; `--kiosk` opens it full screen (Alt+F4 closes it). Put the shortcut in the Startup folder (Win+R, `shell:startup`) so it opens when the PC starts. Close every other Chrome window before the first run, as the flags only apply to a fresh Chrome, and in Chrome's settings (System) turn off **Continue running background apps when Google Chrome is closed**, or Chrome stays running and ignores them. If the hub is installed as an app on the PC instead, its shortcut works too: right-click it, Properties, and add ` --kiosk-printing` to the end of Target (after the `--app-id=…` part); it opens in its own window rather than full screen.
4. Open it and sign in through Cloudflare as automation@promtek.com. The Workshop station opens.
5. In the hub on any computer, open Stock → settings → **Labels**: the Label printer card should say the station is on. Set the label size if the labels differ, and press **Print a test label**: it prints on the WAGO printer within a few seconds.
6. Check the test label: its frame should sit 1 mm inside the label's edge all round. If the whole print comes out smaller than the label (about 70% is the sign of the driver set to 203 dpi when the printer is 300 dpi), fix the driver first: in the WAGO printer's Printing Preferences set the resolution to 300 dpi, the paper to the 44 × 97 mm labels, and no scaling or fit to page. Then fine-tune on the Label printer card: **Move right** and **Move down** (mm, as the label reads; minus moves it left or up) and **Size** (%), saved for every label from then on, and print another test label.

**Printing without the print window.** The print window only appears when Chrome wasn't started with `--kiosk-printing`. Chrome reads that only when it starts, so check: close every Chrome window (and Chrome in the system tray by the clock, if it's there), turn off **Continue running background apps when Google Chrome is closed** in Chrome's settings (System), then open the hub from the shortcut. `chrome://version` shows the flags it was started with under Command Line. It prints on the default printer: the WAGO printer must be Windows' default, and Windows' **Let Windows manage my default printer** setting must be off, or Windows changes it.

How it works: labels sent while the station has checked in within the last minute and a half go into a queue that the station takes from every few seconds; it prints each batch as a page at the label size. A batch it took but didn't report back on within two minutes goes back in the queue. When the station is off, the sender gets the PDF instead, and a batch still waiting after a minute offers the PDF too. `?device=tablet` on the address makes a computer behave as the tablet (and `?device=station` the reverse); the choice is remembered on that device. The printer agent already on the PC isn't needed (its network printing only checks the printer is there).

## Part 20e: Features

**Features**, at the bottom of the account menu (tap your initials), has two tabs:
- **Release notes:** what each tile does, in a section per tile (only the tiles each person can open), plus General for the home screen, alerts and the rest. Newest first, with each line's month. Lines added since someone last looked are marked New, and the account menu shows New until they've looked.
- **Working on:** ideas planned for each tile, written in the hub.

The release notes come with the code (`src/features.js`), so each update that adds something adds its line and it appears when deployed. Bug fixes and small look-and-feel changes aren't listed. Anyone with **Edit features** (developers to begin with; Admin, Who can use what) can reword any line, hide it, add their own, and write and order the Working on list; those changes are kept in the hub and stay through later updates.

**Setting it up:** run every line of `schema-086.sql` in the D1 console.

## Part 20f: Performance

**Performance** turns each person's cost into what their time is worth in Units, works out what each department needs to charge, and scores how each department is doing, for the UK and Africa separately (Africa in rand).

**Who can open it.** Only hub admins and the people added by name in its settings (the cog, then **Access**). Groups and teams never open it, and it isn't changed from Admin's Who can use what. Everyone added can see and change everyone's figures, including pay, and add or remove others. Nobody can take themselves off.

**How it works out the figures:**
- **Cost a year:** salary, bonus, employer NI (UIF in Africa), pension, external training and other costs, all typed in on each person (People, then their name).
- **Billable hours:** working days (260, less holidays and bank holidays) × 7.5, less the hours set aside for professional development, mentoring, sales support, testing and team management. Operations and Sales have none.
- **Velocity:** a person's cost ÷ their department's average cost. Above 1 means each of their hours counts for more than a standard hour. It's recorded by date whenever it changes, and time logged keeps the Velocity in force when it was logged.
- **Units:** hours × Velocity ÷ 7.5. Each person's Units a year and a month, split into site days, product Units and what's left as engineering Units (Service: tokens of 4 hours).
- **Prices:** each selling department's full cost (its people, its overheads, its share of Sales and Operations, and of the rewards fund) ÷ its Units gives the cost per Unit; the price is cost ÷ (1 − margin). Site days use the department's average hourly cost × 12 hours. Sales and Operations are shared over Projecting, Service and Condor by billable hours. Direct costs (hardware and licences for jobs) count in margins but not the Unit price.
- **What happened:** billable time is time on customer projects and PSC (and MES for Condor); other time is internal. Revenue is what's been invoiced: each invoice on a customer order or service contract (as the Invoicing tile has them), in the month it was sent, by the order's division. Condor sold as part of a Projecting order counts as Projecting. A figure typed in under **Revenue** in the settings replaces the invoiced figure for that department and month. Debtor days are what's owed now against the last 90 days' invoicing; the order book still comes from the WIP.
- **Scores:** each department has a few measures (utilisation, realisation, quote accuracy, gross margin, cost recovery; win rate, order book cover and revenue against target for Sales; debtor days, labour cost and overheads for Operations), each scored 0 to 100 between two figures that can be changed. Which measures count, and how much, is set under Scores in the settings. Overall is the weighted average of the departments.
- **Rewards fund:** what the XP shop would cost if everyone took the best rewards they could, today and over the next 12 months. Cash is kept apart from time off, which is shown as Units of capacity lost. The cash figure can be added to prices.

- **Unpaid overtime:** each person's overtime balance, the same one they see on their time logs, as it stood at the end of last week (so it moves once a week and the week still being logged doesn't count). Balances above zero add up to the unpaid overtime, unless someone is ticked as paid for overtime. Time owed (a balance below zero) is never counted. What the overtime is worth in Units is shown for interest only and is never counted as revenue. Hovering over it shows whose it is. Shown with what paying it would cost at the overtime pay rate in the settings and, for the selling departments, the Units its billable share delivered and what they sell for.
- **Professional development:** time logged to PMB-24 since 1 May (the financial year), a day of it counting as no more than a normal day, shown against the hours each person has set aside for it, for each person and department.
- **Quoted against logged:** for categories (Projecting) and Condor Dev tickets finished in the period, the Units quoted against the Units logged on them (at the Velocity of whoever logged the time; quoted hours count at the average Velocity of 1 until quotes are made in Units), how far over the quotes went and what that's worth, and how much of the overrun was logged as overtime by people not paid for it.
- **Update to now:** fetches the latest time logs from Tempo and the WIP's orders, then shows live figures: this month so far, and today's overtime balances. **Back to the weekly figures** returns to whole months and last Sunday's balances.
- **Breakdowns:** hovering over (or tapping) the score cards and most figures shows what makes them up: each measure's score and share, and figures person by person or month by month.
- **People outside the hub:** outsourced engineers and the like can be added under People. They count in costs and capacity but have no time logged. People in the hub take their job title from their employee details.

**Setting it up:** run every line of `schema-087.sql`, then `schema-088.sql`, then `schema-089.sql` in the D1 console. Then, in the tile's settings, add the people who should have access, check the general figures, margins and rewards values for each country, and add each department's expenses. Then enter each person's pay and time split under People. Anyone without a salary is listed but not counted until one is entered.

**Who can see each team's people (Performance).** Settings, Access, **Who can see each team's people**: name who sees each department's People (names, pay, Velocity and each person's own page), and under **Every team (directors)** who sees every team's. It's strict: developers and those named under Every team see every team's people; anyone else, hub admins and Management included, sees only the teams they're named for, and a team with nobody named is seen by developers and directors only. Everyone with Performance still sees every team's figures, scores and charts. Hub admins, developers and directors can change who's named.

**Tokens and Projecting.** Tokens are never on Projecting jobs. Projecting has no token price in Performance, and any order with tokens on it counts as a Service order (in the WIP, invoiced revenue and Performance), whatever its division says.

**XP from Velocity.** Run `schema-096.sql` in the D1 console first. Each person's XP rate can be multiplied by how their finished work compares with what was quoted for it: the quoted Units of every category (and Condor development ticket) finished in the last 3 months, shared between the people who worked on it by their part of the time, divided by the Units their time took (hours at their Velocity). An accepted dispute's estimate counts as the quote, and time covered by an agreed modifier (unwell, supporting apprentices and so on) is left out. It's held between ×0.8 and ×1.25, and needs 20 hours over 2 finished jobs before it counts; until then it's ×1. It's worked out each Monday and held for the week. Time keeps the figure it was logged with, so it only ever applies from then on: XP already earned never moves, history read in later stays at ×1, and putting someone on a new base rate keeps each log's figure. It starts switched off: admins switch it on, and change its limits, in the Performance settings under **XP from Velocity**, where everyone's figure can be checked first. Once it's on, each person sees this week's figure on their XP page, and Log time's XP preview includes it. Each person's page in Performance shows theirs, with the jobs behind it.

**Workload ahead** shows, for the next six months, how many hours each selling department can expect against the hours it has planned for customer work (its billable hours at its planned utilisation). It's made of two parts:

- **Won and running:** for each won quote whose order isn't finished, what's left of the hours a job like it usually takes.
- **Likely from pending:** each pending quote's hours if won, times its likelihood from the Quote status tab. Revisions and alternatives under one Jira key count once.

Hours are learned from finished orders rather than from what was quoted. A won quote's number is on its order Epic in Jira, so the hub adds up all time logged on the order and its items and divides by the quote's value. It does this by kind of quote, so a £10,000 spares order brings far fewer hours than £10,000 of Condor work. The same finished orders show how the hours split between departments and how they spread over the months after winning. A pending quote's work starts in its expected month, or, if none is set, when quotes usually win. The tab also shows how many won jobs could be traced to an order with time on it. A won quote with no order after four months is taken to need no engineering. Nothing needs setting up: it uses the quote status, the WIP's orders and the time already in the hub.

## Part 21: Sales (prospects and quotes)

**Prospects.** New potential customers, with no project in Jira yet, are kept in the **Prospects** tab rather than as quotes. Each one records:
- **The company:** name, industry or sector, website, size, sites, the country (for people who see both), and what their business does.
- **What they'd like from Promtek:** what they're interested in, what it could involve (Software, Hardware, Site visit, Condor), timescale, budget, and who they use now.
- **Primary contact:** name, job title, email and phone.
- **Addresses:** site address, and billing address if different.
- **Where they came from, and what's next:** how they found us and the details, the next step and when by, the status (New, In conversation or Not going ahead), and notes.

New ones come from **Add a prospect**, or from a PSC sent there. The list shows open ones by default, with next steps past their date in red.

**Ready for a quote?** at the bottom of a prospect starts their quote in the Quote builder, as a new customer's quote, with a title, categories and team, and what's known about them as its description. From then it follows the usual process: it stays in the hub, can be marked **Accepted**, and goes into their Quote List in Jira once they have a project (chosen on the quote, or found every hour by name). Until then it has no Jira key to use as the quote number in Quoter.

**When they become a customer.** Once their quote is in their new project, their site and billing addresses and primary contact (with job title) go into the Customers tile, with the contact as primary unless one has already been chosen there, and an **About them** section on their page shows what the sales team knew. The prospect is marked **Now a customer** and can no longer be changed.

New customers are no longer started from the Quote builder's customer list; it points to Prospects instead. Quotes for new potential customers made before Prospects existed became prospects automatically: open ones wait there, with their estimates kept for when a quote is started again; accepted ones carry on as quotes, with their prospect alongside.

**Setting it up:** run `schema-076.sql` in the D1 console.

**Who uses it.** The sales team and team leads start and edit quotes. Anyone asked for an estimate can open that quote and give theirs; nobody else sees it.

**Starting a quote** creates a Quote issue in the customer's Jira project, under their Quote List, assigned to whoever started it. Its description is what the person starting the quote writes about the job, and it can be edited on the quote at any time; Jira is updated on each save. When the quote is ready to send, the hub's estimates are added under the description in Jira, and taken off again if it goes back to being worked on. Engineers asked for an estimate see the description as "About the job". Its key is the quote number in Quoter. If Jira can't be reached, the quote is kept in the hub and created in Jira on the next hourly run, or with Try again.

**Each category** (Software, Hardware, Site visit, Condor) records:
- counts and conditions for that kind of work, and for site visits the kinds of visit;
- whether it has been done before and how clear the spec is;
- best, likely and worst hours (days for site visits);
- technical complexity, uncertainty and risk, and dependencies, each 1 to 5;
- what goes on the quote for it, on its lines.

Alongside, the hub suggests Units (days for site visits) from the three-point estimate, adjusted by how the most similar finished jobs ran against their estimates. It shows how the estimator's likely hours have compared with what happened, and job ELO from the three difficulty scores. Similar finished jobs are listed with their estimated and actual hours, and can be marked easier, the same or harder.

**The learned estimate** starts for each kind of work once 15 quoted jobs of that kind have finished. It learns how the counts, conditions, novelty and spec relate to actual hours and to the job's learned difficulty, and shows its figures beside the others.

**Units.** Run `schema-090.sql` in the D1 console first. Whoever gives the best, likely and worst case estimate is the estimator, and the suggestion is turned into Units at their Velocity (from the Performance tile; 1, the average, if their pay isn't in it yet), shown as the suggested Units. Underneath, **Hours for** shows how long those Units would take the estimator, or anyone else in the department chosen from the list. Site visits are estimated and suggested in days. There's no hours to quote: the Units (or days) go on each category's lines, starting from the suggestion, and can be changed there. What's on the lines is kept with each category, with the Velocity and price per Unit then, so later pay or price changes don't move a quote already given; the Performance tile's Quoted against logged and the order's estimate in Jira use it. Picking a similar finished job as easier, about the same or harder than this one takes its hours (a fifth less, the same or a quarter more) and averages them with the estimate. Similar finished jobs show the Units quoted and the Units taken, each hour at the Velocity of whoever logged it. The Velocity figure itself is shown only to admins and people with the Performance tile. The estimates added to the Jira Quote's description include the Units.

**Items, the contact and the Business Case.** Run `schema-091.sql` in the D1 console first.
- **Business Case:** the quote's description is now called the Business Case. It's still the description on the Quote in Jira, and becomes the Business Case on the quote in Quoter. It can be formatted (bold, italic, underline, headings, bulleted and numbered lists), and the formatting carries across to Jira and Quoter; anything else pasted in, such as colours or fonts, is taken off when it's saved. Run `schema-092.sql` for the formatting to be kept.
- **Customer contact:** first name, last name, email, phone, job title, organisation and address. "Someone we know" fills them in from the customer's contacts in the Customers tile, the prospect's contact, or contacts used on earlier quotes.
- **Items on the quote:** each category holds its own items, under its estimate, beneath **On the quote**. Run `schema-093.sql` in the D1 console first.
  - **Invoicing terms** come first on every quote, starting with "Invoiced with Order Acknowledgement" at 100%. **Add another Invoicing Milestone** adds one starting "Invoiced with", for the rest to be typed. Each has a % rather than a quantity (it fills Quoter's quantity) and no price. The percentages have to add up to 100 before the quote can be built.
  - **Software:** choosing StoraWeigh or Kestrel puts that product's sprint item on with the suggested Units; with both, the suggestion is shared between them. The Units on each line can be changed (Quoter gets them as sprints, as set in the quote settings).
  - **Hardware**: search Quoter's item list by name, part number or supplier code. The How much counts (panels, I/O points, weigh points, bought-out items) follow the hardware on the quote, until one is typed over. **Price Check:** every bought-in part (hardware, and anything else with a supplier) shows when its price was last checked, and has to have been checked in the last month before the quote can be built. **Price Check** opens the item on its supplier's website in a small window beside the hub (in your own browser, as suppliers' sites turn the hub itself away): its own page if one has been added, or else the supplier's search for its code. Then confirm the cost is still right, or type the new one. A new cost goes on the line and into the item list, and to Quoter (found by name for items loaded from the CSV export; until Quoter is connected, cost changes wait and go across on the hourly run). The check counts for that item on every quote. Items with no supplier, a supplier with no website, or a page that isn't found ask for the item's own link, which can also be added in the quote settings under **Item links**. Stock's last price for the part shows on its line too (matched by code, supplier part, manufacturer's part number or name), with **Use as the cost**. Each line's cost can also be changed directly, with its margin shown. Africa quotes change the rand cost in the hub's list only, as Quoter keeps pounds. Run `schema-094.sql` and `schema-095.sql` first.
  - Each category only takes its own kind of item from Quoter's list: Hardware takes hardware, Software takes software, Condor takes Condor Platform items, a site visit takes Engineering and Maintenance items, and Everything else takes the rest.
  - **Site visit:** choose every kind of visit it covers (Commissioning, Training, Calibration, Maintenance, Breakdown); each goes on as its own line of days, sharing the suggested days until they're typed in. Each line can be Weekday or Weekend (weekend days at twice the site day price, set in the quote settings), and **Add another** adds another line of the same kind, such as 2 weekday days and 1 weekend day. Miles, expenses and hotel nights go on too. **Work out the miles** measures the driving distance from the office to the site address (the customer's sites, a potential customer's site or the contact's address are offered), and the miles are that there and back for each round trip (one a site day unless changed). The quantities and prices of these lines can be changed, and **Put back** undoes a change. The distance comes from postcodes.io and OpenStreetMap; if the route planner can't be reached, the straight line plus a quarter is used and the quote says so.
  - **Condor** has a checklist of modules and additions in the order the work's done (set-up, modules with the MES set-up first, additions, then platform, sub-modules and continuous improvement); ticking one puts it on the quote. Its labour goes on in Units. Without a list in the quote settings, it shows every item in the item list's Condor Platform category by subcategory.
  - **Critical Spares:** on a Service quote, **Critical Spares** turns the hardware into a checklist of spares by section (server, networking, operations, weighing, the PLC families and MCC). Ticking a section ticks all of it; items can be ticked one by one, each with its own quantity, or a quantity set for the whole section. Weighing spares have their configuration options to choose (the PK486's configuration, the PK430's setup, comms and enclosure); their cost and price are added to the item's and listed in its description, as Quoter's API can't send options themselves. On Africa quotes the options are in rand: as given in the settings, or else at the item's own rand-to-pound ratio from the item list. Run `schema-094.sql` first. The list and the options are in the quote settings. It uses the Service template.
  - Any category can also have items searched for or written in. Something not in the list can be written in, with its cost and price, and ticked to be added to Quoter's item list too (from UK quotes, as the list keeps pound prices). Where Stock has received the same part, the last price it paid shows against Quoter's cost, in red when it's gone up. **Everything else** holds items that aren't part of a category.
  - **Service quotes and tokens:** the invoicing terms also have **Invoiced with Tokens**, and **Only Invoice**, **Only Tokens** or **Both** chooses which go on the quote. Software and site visit Units show what they come to in tokens (a token is 0.5 Units; at most 6 on one quote, both set in the quote settings), and the tokens suggested are that rounded up, no more than 6 or than the customer has left. The customer's tokens left come from their running service contracts. Tokens are only offered when the quote has software or a site visit. Tokens pay for software first, then site visit days (travel is still charged): a token allocation line goes on for what they cover, and the rest is charged as usual. Only Tokens can't be used if anything is still charged.
  - The top of the quote shows the total of everything on it, and anything that stops it being built.
- **The item list** is loaded in the quote settings (admins): from a CSV export from Quoter (Products, Export), which brings the rand prices too, or straight from Quoter once it's connected.

**Building the quote in Quoter.** Quoter's Account Owner makes an API key (Account > API Keys); add its client ID and secret to the Worker as secrets `QUOTER_CLIENT_ID` and `QUOTER_CLIENT_SECRET`. Then, in the quote settings:
- **Templates:** which Quoter template each team uses in each country (UK Projects, UK Service, Africa Projects, Africa Service, Africa Condor; UK Condor uses UK Projects).
- **Labour:** the Quoter item each category's labour goes onto the quote as (StoraWeigh and Kestrel separately), and whether its quantity is Units, sprints (5 Units), site days or hours. The price always comes from the Performance tile, unrounded. Once the Unit item is made in Quoter, choose it here.
- **Site visit travel, Service tokens and the Condor checklist:** the miles, expenses and hotel items, the office addresses miles are measured from (add the Africa office's), the Units a token pays for and the most on one quote, the token items, and the Condor checklist (item names, one a line, with `##` headings).
- **Business Case:** paste each template's Business Case as it is in Quoter, including `.NOTE TO SALES, PLEASE PUT INFORMATION HERE!!`; the quote's Business Case goes in its place. Pasted as plain text, blank lines become paragraphs, the empty spacing lines are dropped (paragraphs are spaced already), and a short line at the top of a block, such as Price Summary or Promtek Delivery Process, becomes a heading. Quoter's own fields, such as `##QuoteTotal##`, are left for Quoter to fill in.
- **Promtek Delivery Process:** the diagram from Promtek's quotes goes at the bottom of the Business Case, with its heading and paragraph (unless the pasted template text already has them). Through ScalePad the picture is the copy already uploaded to Quoter (`https://promtek.quoter.com/images/6ac65c34-0030-4744-87b9-42a80a1e06b0`), unless the quote settings give another address.
- **Show Send to Quoter on quotes**, once all that's set.

**Send to Quoter** then makes a draft in Quoter from the right template, in pounds or rand, for the contact (found in Quoter by email, or added), with the Business Case, then the lines in order, as shown on the quote: invoicing terms, each category's lines, then everything else. Lines at 0 aren't sent. A big quote goes in over a few calls. After that the quote is locked in the hub ("For further edits to this Quote please edit the Quote in Quoter") and is changed in Quoter. Quoter's API can't set the quote number, put lines into groups or mark them optional, so set the quote number to the quote's Jira key, and arrange groups and optional items, in Quoter before sending.

**Asking an engineer** emails them and puts the request at the top of the Sales tile for them. Their answer is posted as a comment on the Jira quote. If the category is still empty it fills it in; otherwise sales can choose to use it.

**When the quote becomes an order.** Every hour, the hub looks for orders whose Quote Number matches a quote. It then writes each category's job ELO and its hours (Original Estimate) to Jira, and the difficulty scores onto the order. Categories can arrive a little after the order, so it waits up to a week for them before saying any are missing. If Jira refuses, nothing is marked done, an alert is raised, and it tries again the next hour. Once linked, the quote is marked as won and can no longer change.

**Were the counts right?** When a quoted category finishes, its team lead gets a card in Jobs with the quoted counts to confirm or correct. Corrected counts are what the learned estimate and the similar-jobs list use.

**Settings.** Admins edit the counts, conditions and kinds of visit under the cog. Keep a count's short name the same once quotes use it, or its history stops matching.

**Estimates.** A category's estimate is its own Original Estimate plus its subtasks' Original Estimates, since older jobs were quoted by subtask. Where the subtasks add up to the category's own figure (within 5%), they're a split of it and the hours are counted once. Base sprints only fill in where there's no Original Estimate at all, and story points are no longer used. The same figure is used by the Jobs tile, estimate alerts, Quoting, disputes and the ELO engine. Quoting groups jobs by the size of their estimate.

**Sharing hours across subtasks.** When a quote becomes an order, the hub shares each category's hours across its subtasks' Original Estimates. It uses these weights by subtask type, with anything unlisted counting as 1:

| Category | Weights |
|---|---|
| Hardware | New Design 2, New Purchase Order 1, New Build 2, New Configuration & Testing 2, New Dispatch 1 |
| Software | New Software Development 3, New Download Phase 1 |
| Site visit | New Order Site Visit 1 |
| Condor | New Condor Development 3, New Download Phase 1 |

How the sharing works:
- **Whole minutes:** hours are shared in whole minutes, so the subtasks always add up to the category exactly.
- **Data first:** once every subtask type in a category has at least 10 finished jobs of that kind behind it, the share of time those types really took is used instead of the weights.
- **Late subtasks:** subtasks can arrive after the order. The hub waits a week for the first ones, then checks daily for a fortnight and re-shares if more appear.
- **Hand edits:** a category where someone has changed the hub's figures by hand is left alone.
- **Pace:** the work is done a few categories at a time in the background.

Jira's own splitting automation should be off for orders created from hub quotes.

### Quote status (from Quoter)

The **Quote status** tab on the Sales tile lists every quote in Quoter with its status and totals, what sales expect of it (expected order acceptance month, confidence, milestone allocation and dates, lost feedback, comments) and a history of every change, with the conversion figures by customer and by who quoted, the status split, the next three months' expected orders and the average time to win. It replaces the quote status spreadsheet and the Zapier automations that fed it. It's for anyone with the Build quotes permission. Quotes are split by currency: pounds for the UK, rand for Africa.

**Setting it up**
1. Run every line of `schema-097.sql`, then `schema-099.sql`, in the D1 console.
2. In Quoter, go to **Settings → Integrations → Webhooks** and add a webhook: the address is shown in the Sales tile's settings under **Quote status from Quoter** (`https://YOUR-HUB/hooks/quoter`), **Applies To** Quotes, format **JSON**, and a hash key (any long random text).
3. In the Worker's **Settings → Variables and secrets**, add a secret `QUOTER_WEBHOOK_KEY` with the same hash key.
4. Let Quoter past the sign-in for that one address: in **Zero Trust → Access → Applications**, add a **Self-hosted** application for your hub's hostname with the path `hooks/quoter`, and one policy with action **Bypass**, include **Everyone**. Every delivery is checked against the hash key, and anything that doesn't match is turned away.
5. Let Quoter fetch the hub's pictures for quotes (the tier comparison and the Promtek Delivery Process diagram): add another **Self-hosted** application in **Zero Trust → Access → Applications** for your hub's hostname with the path `quote/`, and one policy with action **Bypass**, include **Everyone**. Only those two pictures are kept there. Without it they show in Quoter's editor (your browser is signed in) but not in the PDF, which Quoter makes on its own servers.
6. Make the Worker answer that address itself. Without this, Cloudflare's page serving answers Quoter's deliveries with **405** and an empty body, before the hub sees them. In `wrangler.jsonc`, inside `"assets"`, add `"run_worker_first": ["/hooks/*"]`, for example `"assets": { "directory": "./public", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/hooks/*"] }`, and deploy. Test it with `curl.exe -i -X POST https://YOUR-HUB/hooks/quoter`: it should answer **400**, and **Latest deliveries** should show a refused delivery.
7. To start with what's in the spreadsheets, download each sheet's first tab as CSV (File → Download → Comma-separated values) and load it in the same settings card, choosing UK or South Africa first so its quotes go under the right country and currency. Either can be loaded again safely; quotes already there are recognised.
8. Change a quote in Quoter and check **Latest deliveries** in the settings card shows it received. Then switch off the Zapier automations that fed the spreadsheet.

Quoter sends a quote each time it's created or changed. A quote from the spreadsheet is taken over by Quoter's when Quoter first sends it (matched by number and, as one number can cover several quotes, its name and total). Quoter's status, totals, names and won date always come from Quoter; what sales add is kept. Drafts sit under **Drafts** and stay out of the figures until they're published. Each pending quote gets a likelihood of being won, unless sales set their own confidence on it. Admins can hide a quote (a test or duplicate) from the lists and figures.

**Reading from Quoter (ScalePad API).** Add the ScalePad API key as the Worker secret `SCALEPAD_API_KEY` (a ScalePad Administrator makes it under their API keys; it's sent as `x-api-key` to `api.scalepad.com/quoter`). Every 10 minutes the hub reads quotes from Quoter, newest changes first: the first time all of them, over as many runs as it takes, then only what's changed. Each quote gets Quoter's own status (**Draft**, **Published**, **Sent** with whether it was delivered, opened or clicked, **Won** accepted, ordered or fulfilled, **Lost**, **Expired**), its totals, owner, customer, template and dates, and its lines a few quotes at a time for the invoicing milestones. A quote that first arrives by webhook starts as a **Draft** (the webhook doesn't say whether it was sent), and every hour the hub reads every quote created since 17 June 2025 again, newest first, to pick up changes of status Quoter sends no webhook for; a read with nothing new writes nothing. Drafts, and quotes Published but never Sent, are left out of every figure (the pipeline, conversion, likelihood, the Upcoming and Insights views, the workload forecast, Quick tasks and the Monday reminders) and are listed under the **Published** and **Drafts** filters. Pending quotes from the spreadsheet, with no stage from Quoter, count as sent. Quoter's own last-updated date decides when a pending quote has gone two months without an update. Keep the webhook too: it brings changes within seconds (so an accepted service contract is set up straight away) and carries what the list doesn't, such as the PO number, notes, addresses and the quote PDF; the settings card's **Read from Quoter (ScalePad API)** shows the last read, any error, **Read from Quoter now**, and **What ScalePad sends** (one quote as ScalePad gives it, to check field names). With the ScalePad key, the **Quoter** card (item list, templates, Send to Quoter) uses it too, and Send to Quoter gives the quote its Jira key as its number; Quoter's own client ID and secret are no longer needed. **Contacts from Quoter.** Run every line of `schema-100.sql` in the D1 console. Once a day the hub reads Quoter's contacts (a few pages each scheduled run, writing only those that changed). In the Quote builder, **Contacts used before** lists the people the customer's earlier quotes went to in Quoter (matched on the organisation's name, ignoring Ltd, PLC, Group and the like), along with the Customers tile's contacts and those on the hub's earlier quotes. Choosing one fills in all their details and saves them; anyone new is entered in the fields below.

Building quotes (**Send to Quoter** in the Quote builder, **Make it in Quoter** in the Contract builder) is on as soon as the ScalePad key is there; the switch on the Quoter card turns it off. Through ScalePad the customer's contact is found by email (or made, with the address from the quote), the quote is put in the name of whoever built it if they're a Quoter user (otherwise the API key's user), and its lines go on by section: one for each part of the quote that has something in it (Invoicing Terms, Software, Hardware, Site Visit, Condor, Other Items), in that order. Monthly lines go on as monthly; if the template is for a one-off quote and Quoter turns that away, they go on without it and the draft says so. If Quoter refuses something, the error names the field it's about. Through ScalePad the template's cover page is kept, and the hub's own text goes in as a content block once the quote is made: the Quote builder's Business Case (put in the template's cover letter in place of its own Business Case and Delivery Process pages; if Quoter won't take a cover letter, it goes in a content block and the draft notes that the template's cover letter needs clearing so it isn't there twice) and the Contract builder's configuration (first, before the line items); the template's other blocks are kept. Sections and lines are sent the way ScalePad's API takes them (a list of sections by name; a list of lines, each with its name, quantity, price, category by id and code), and every price is put on each line afterwards. Item list descriptions are tidied for the quote: pictures no wider than half the page, headings as bold text. The Contract builder's block is Quoter's library content block named after the tier ("Gold Maintenance Contract Configuration"), replaced each time with the hub's text under the tier comparison picture. That picture's address in Quoter goes in the Contract builder settings under **Tier comparison picture** (open the block in Quoter, right-click the picture, Copy image address); without it the block goes without a picture. The Quote builder's Delivery Process picture uses the address set in the quote settings, or else Quoter's own copy. **Developers** (and only developers) see **Make it again in Quoter** on a quote already built, and on a contract draft already in Quoter: the hub forgets that Quoter quote (it stays in Quoter, to delete there) so Send to Quoter or Make it in Quoter makes it afresh, for testing or fixing the build. After the lines go on, each line's price, quantity and (tidied) description are checked on Quoter's copy and put right. If ScalePad still turns something away, the quote is made without it and the draft says what's missing and why. A contract quote from the Contract builder starts with the tier comparison picture, the configuration chosen, the equipment and weighers covered and the visit schedule (sections 1 to 3; the template's own terms carry on from section 4). Its lines carry the item list's descriptions, pictures and all, in a **Contract Pricing Breakdown** section, each visit's own line leading its parts, and the invoicing schedule has an **Invoice Schedule** section of its own; there are no start and end date lines, as the hub already has the dates. It's made in steps, so the button carries on until it's done (or shows **Carry on in Quoter** if it stopped). Every price and quantity is then checked on the quote and put right where Quoter didn't take it (Send to Quoter does the same). The quote stays a draft in Quoter; when it's published, Quoter's number comes onto the contract draft by itself (when the draft is opened, and with the hub's reads from Quoter). The tier picture is the hub's copy (`/quote/promtek-contract-tiers.jpg`, with UK prices); a different one, or one for South Africa, can be set in the Contract builder's settings. Quoter fetches it from the hub, so if the hub can't be reached from outside Promtek, upload it to Quoter and paste its address there. Settings cards fold away under their headings; the ones left open are remembered on that browser. Run `schema-099.sql` first.

**Teams.** Each quote is for Projecting or Service (Condor quotes count as Projecting): set on the quote, or, until someone does, guessed from the Quoter template it was made from and then its name. **Team** filters the tab. Team leads see their team's pending quotes with no expected acceptance month in **Invoicing**, under **Quotes with no expected month** beside the milestones with no Target End, and can type the month (or change the team) there; each Monday morning they're also sent the list (Notifications, Sales tile, "Quotes needing an expected month"). Management and admins see every team's.

**Quick tasks** (home screen, for team leads, management and admins) sits between You and Alerts, only when there's something to do: how many of their teams' order invoice milestones have no Target End, and how many pending quotes have no expected acceptance month. Each opens the full list, where the date or month is typed straight in and saved (Target Ends go to Jira). Leads see their own teams' (by the order's division, and the quote's team); management and admins see all.

**Invoiced with Order Acknowledgement.** Quoter sends each quote's invoicing milestone lines ("% Invoiced with …", the quantity being the percentage); the quote shows its milestones with what each is worth, and the table shows the share invoiced on order acknowledgement. **On order acknowledgement** totals it for won quotes, and what's expected from pending ones at their likelihood. Quotes from before show it once Quoter next sends them.

**Created in** on Quote status can be the last month, 3, 6 or 12 months, this or last financial year (from 1 May), a calendar year, or any time.

**Export Report** (Quote status) downloads an Excel workbook for the country, period, team and person chosen, laid out like the sales team's spreadsheet: **Quotes** (the list with the sheet's columns, pending quotes over 30 days old highlighted, plus stage, team, order acknowledgement and days to win), **Conversion_Report** (the summary cards and each customer's conversion, with a total row), **Dashboard** (pending quotes expected this month and the next two, and the average time to win by value with its chart), **Historical_Log** (every change to the quotes), **Insights** (headline figures, month by month with a chart, by value, kind, team and who quoted, new and existing customers, pending quotes by age, and how reliable the likelihood is) and **Not_Sent_Yet**. It holds values rather than formulas, so it reads the same in Excel, Google Sheets or anything else, and prints a page wide.

**Check Quoter.** The button on the Quotes view (once Quoter is connected) goes through every quote in Quoter created since 17 June 2025: each quote in the hub is put right (status, totals, dates, owner), any missing are added, and spreadsheet quotes are matched to theirs. If there are more than one run can read, it carries on in the background. Afterwards, quotes in the hub it didn't find in Quoter are marked **Not found in Quoter**. They're kept out of the main list and the figures; **Show them** lists them separately under the main list (and **Hide them** puts them away again), so admins can remove any that shouldn't be there. If Quoter sends one later, it moves back into the main list. Quote status tracks quotes created from 17 June 2025, the earliest ScalePad gives in full (with their lines); older quotes are left out, wherever they come from (Quoter, the webhook or the spreadsheet), and any already in the hub were taken out.

**What's counted.** Where quotes share exactly the same number, only the one furthest along counts (won, then pending, then lost, and the most recently updated of equals); the others are listed on it. Pending quotes with no update for two months or more (nothing from Quoter and nothing changed in the hub) are left out of the list and figures, with a line saying how many and a **Show them** link; any update brings one back. Quotes from the spreadsheet count as last updated on the day they were created, until Quoter sends them. Admins of the Sales tile can **Correct this quote's details** (number, customer, name, who quoted it, status, totals, dates) and **Remove from the list**; removed quotes are under **Removed**, where they can be put back. Quoter's next update to a quote it knows still wins.

**Likelihood.** It starts from the share of decided quotes (won or lost) that were won, then moves up or down by how quotes have gone for the same customer (or, for a customer with nothing decided yet, how customers' first quotes have gone), the same value band, the same kind of quote (read from its name: budget, maintenance or calibration contract, tokens, Condor, spares and hardware, site visits and service, or projects and software) and the same salesperson. Each is held towards the overall rate until there's enough history to trust it. Last, it allows for age: most quotes are won within days, so one still pending long after quotes like it were usually won is less likely to be. Open a quote to see what made up its figure. Pending quotes aren't counted as failures, so a customer with lots of open quotes isn't marked down for them. **Expected from pending** adds up each pending quote's value times its likelihood, and is the figure to plan on rather than the pending total.

**Expected order months.** Pending quotes with no expected order month are on the home screen's **Quick tasks** as **Quotes needing expected order month**. Team leads see their own team's quotes (the Projecting lead also gets Condor's); the sales team and developers see both teams'. Management and admins don't get it unless they lead a team. Where a quote's team was only guessed, it can be set there too; set to the other team, it goes to that team's lead. Once a quote has an expected month, changing or clearing it asks for a reason. Open a quote to see **Expected month: changes and reasons**: each change, who made it, when, and why. The Historical_Log in Export Report has them too.

**The old spreadsheet's notes.** In Sales settings, **Load the spreadsheet** takes the old quote status spreadsheet as an Excel file or a CSV. It fills in expected months the hub doesn't have (months set in the hub are kept), and where the **If lost** column was used for notes on quotes that weren't lost, each note goes into that quote's changes and reasons instead of being treated as lost feedback. Loading it again doesn't add anything twice.

### The cash flow spreadsheet (Quoted Orders)

The hub writes the UK quotes to the **Quoted Orders** tab of the finance cash flow spreadsheet, so its expected orders come from the hub instead of the old quote status spreadsheet.

1. In Google Cloud, in the project of the hub's Google service account (the one in `GOOGLE_SERVICE_ACCOUNT`), go to **APIs & Services → Library**, search for **Google Sheets API** and click **Enable**.
2. Open the cash flow spreadsheet, click **Share**, and add the service account's email (its `client_email`, ending `iam.gserviceaccount.com`) as an **Editor**. Untick **Notify people**.
3. In Sales settings, under **Cash flow spreadsheet**, paste the spreadsheet's link, check the tab is **Quoted Orders**, tick **Keep it up to date** and click **Save**, then **Send it now**.

What it writes, from row 2 down, one row per UK quote (not removed, not a duplicate, not a draft, and not one marked Not found in Quoter), oldest first:

- **A** Quote Ref, **B** Customer, **C** Value (one-off total).
- **D** Expected order date: the 1st of the expected month, for pending quotes only. Won and lost quotes are left blank so the cash flow doesn't count them as still to come, as are pending quotes with no update for two months.
- **E** Initial milestone: Quoter's Order Acknowledgement %, or else the first part of the milestone allocation (70/30 gives 0.7).
- **F**, **G** and **H** get the tab's formulas: the customer's terms from the Terms tab, the date plus terms, and value times initial milestone.
- **J** Status: the hub's status names (Pending, Accepted, Lost and so on).
- **I** (Euros) and anything right of J are left alone. Rows below the last quote are cleared in A–H and J.

It's checked with each sync: within a couple of minutes of an expected month, team or milestone being changed in the hub, and every 15 minutes for anything else (new quotes and statuses from Quoter). If nothing has changed it doesn't touch the sheet. If Google refuses, the card says why (usually the sheet isn't shared with the account, or the Sheets API isn't enabled).

**Insights** shows month-by-month quoting and winning, average and median quote values, how long quotes take to win, recurring monthly value won, win rates by value, by kind of quote and for new against existing customers, the customers most won from, pending quotes by age with the largest that have sat for over 90 days, and how reliable the likelihood has been: every decided quote is scored as if it were still pending, without its own result, and the figures given are set against what happened.

## Part 22: Condor

The tile is called **Condor** and everyone can open it. The Condor team get the view described in this part, with **Customers** as the last tab (Part 29). Everyone else gets only the Condor customers. Who counts as the Condor team is Admin's rule for the Condor tile, under Who can use what: to begin with, the Condor and Condor Dev teams and developers (admins always). If that rule was changed in Admin before, the change is kept, so check it lists who you want.

**PSC tab.** Service items the service team sent over with the Condor button in PSC: each one's Bug or Service Request in MES, the customer, the PSC it came from, who sent it and the Bug's status. Open lists the ones not yet done, with Estimate to estimate them.

The Condor team's view is shown to the Condor team, developers and admins.

**Your day, from Bitbucket.** Every 15 minutes the hub reads Bitbucket with an API token. It checks only repositories with new work, and for everyone in Condor Dev records:
- commits on every branch;
- pull requests opened, updated, commented on, approved, sent back with changes requested, merged or declined;
- pipelines they run (needs the read:pipeline:bitbucket scope; skipped without it);
- tags they make.

Each piece goes to the Jira ticket named in its commit message, branch, or pull request title or description; any project's key counts. Activity with no ticket joins the ticket worked on either side of it in the same block of work, or, if the whole block has none, shows as a draft for the developer to choose a ticket for.

A developer is matched by their Atlassian account, then by the email or name in the commit. Bitbucket identities that match nobody on the hub are listed in the Condor Dev cog, where they can be linked to a developer or ignored; linking one reads the last week again.

Each day's activity becomes draft worklogs:
- activity close together is one block of work, starting half an hour before the first commit and ending a quarter of an hour after the last;
- a pause of over two hours starts a new block;
- half an hour comes off a block that runs through 12:30;
- time is split between tickets where the work switched;
- drafts are rounded to the quarter hour;
- time already logged on that ticket that day is taken off, so nothing is logged twice.

Developers check the times, change anything that's wrong, and log the day to Tempo in one tap. "Not work time" clears a draft. Anything Tempo refuses stays as a draft. Drafts go back a week. On weekdays they're emailed at 16:00 that their day is ready, and at 09:00 the next working day if it's still waiting.

**Setting it up.**
1. At id.atlassian.com (Security, Create API token with scopes), create a token with Bitbucket as the app and these scopes: read:repository:bitbucket, read:pullrequest:bitbucket, read:workspace:bitbucket, read:pipeline:bitbucket and read:user:bitbucket. Note its expiry date. App passwords stopped working on 9 June 2026, and a Jira API token without Bitbucket scopes is refused.
2. Add it to the Worker as the secret `BITBUCKET_API_TOKEN`.
3. Add `"BITBUCKET_WORKSPACE": "<workspace slug>"` to the vars in `wrangler.jsonc`. The slug is the part after `bitbucket.org/` in a repository's address.
4. The token is used with `JIRA_EMAIL`. If it belongs to a different account, add that account's email as `BITBUCKET_EMAIL`.

The Condor Dev cog shows the last check and any problem, and has Test connection (which tries each scope in turn and says which is missing), Check now, and Read the last week again. When the token is refused, the cog and Admin's "Last sync problem" say so; the next check after it's replaced catches up on up to eight days.

### Estimating MES tickets

The hub keeps its own copy of MES: two years back on the first run, then kept current every couple of minutes.

A ticket is estimated by comparing it with finished tickets that have logged time:
- Comparison tickets are of the same type and Condor Module where there are at least five. Otherwise the pool widens to the same module, then the same type, then all of MES.
- Each question is about the middle of what's left: smaller, about the same, or bigger. Each answer narrows the range, and the estimate is the middle of it.
- Every question shows the estimate so far, its range and its precision: how much of the comparable tickets' range the answers have ruled out, labelled tight, fairly sure, rough or very rough.
- Questions carry on until there's nothing left between the answers, the range is within about ±15%, or eight have been asked. From the third answer, "Accept this estimate" takes the estimate so far.
- "About the same" stops at that ticket's time.
- With nothing to compare against yet, best, likely and worst hours are asked instead.
- A bug whose cause isn't known can be time-boxed for investigation and re-estimated once the cause is found.

Each estimate also records how hard the ticket is to do well (1 to 5), which sets its ticket ELO at 750 + 250 × difficulty, plus optional tags. Saving an estimate:
- sets Original Estimate in Jira;
- recalculates XP already logged on the ticket;
- keeps every earlier estimate, so re-estimates can be learned from.

Anyone in the Condor team can estimate.

### Triage

At the start of each release, Condor leads, management or admins pick the release from MES's open versions, or start a new one: a name, start date and release date, made in Jira as a version. They then go through every incomplete MES ticket, one at a time: Must, Should or Could puts it in the release and sets its Fix Version; Not this time leaves it for the next release's triage.

**Sprints.** Each release has its own board, which the team works from:
- **The board:** a board whose name contains the release's name, such as Gobi Release, is used as it is, with its sprints. Otherwise the hub creates "[Release] Release". Its Backlog shows the release's tickets and all MES work not yet in a release.
- **The sprints:** a board with no sprints gets three, splitting the release's dates into thirds, each ending on a Friday with the next starting the Monday after.
- **Placing tickets:** "Make the sprints", or later "Place the tickets in the sprints", puts each planned ticket in the sprint its plan starts in. Tickets already in a sprint that has started or finished are never moved.

Creating boards needs permission in Jira to create filters and boards in MES.

### The Condor development rating

Each developer has a Condor rating, separate from their customer ELO. Each finished MES ticket with an estimate is rated three days after it closes, the same way as customer categories. Time-boxed tickets aren't rated. Time on MES earns XP at the ticket's ELO against the developer's Condor rating. Developers see their own rating; Condor leads and admins see the team's.

If Jira can't take an estimate or a triage decision, it's kept in the hub, retried every hour, and an alert says how many are waiting.

### Release planning

The Plan tab lays each open release's triaged tickets onto the Condor team's working days.

**Capacity.** Each person has their hours a week on Condor, the weekdays they work on it, and periods away (leave, university blocks, customer work). It defaults to 37.5 hours, Monday to Friday. Anyone can be left out of planning. A share of everyone's time is kept free for emergencies, 20% unless changed. Kieran, Simon and admins edit all of this on the Plan tab. Bank holidays aren't known to the hub, so add them as days away.

**The plan.**
1. Musts first, then Shoulds, then Coulds. Within each, work in progress comes first, then assigned work, then the oldest.
2. Assigned tickets go to their assignee; unassigned ones to whoever would finish soonest.
3. A ticket's hours are its estimate less the time already logged. A ticket already past its estimate keeps a fifth of it, at least an hour, and is marked for re-estimating.
4. Tickets without an estimate are listed for estimating rather than planned.
5. A release with no date in Jira is planned to 90 days ahead.

**Suggestions.** When Musts or Shoulds don't fit, lower-priority work is offered for the next release. A move is only suggested if it lets more important work finish sooner. A Should never makes way for another Should, and work in progress is never moved. Coulds that can't fit are offered too. "Move it" changes the Fix Version in Jira; "Keep it in" stops the suggestion for that release.

**Accepting the plan** writes each planned ticket's start and due dates to Jira, puts it in the sprint it starts in, and sets the planned person where nobody is assigned. The timeline marks where each sprint starts, and taking a day off someone's capacity takes 7.5 hours off their week (adding one adds 7.5). The start date goes in the field named "Start date", looked up by name; if there isn't one, only due dates are written. Writes beyond the first 30 carry on in the background. Developers see their own planned tickets.

### Keeping inside Cloudflare's limits

The free Workers plan allows 50 outside calls (to Jira, Tempo, Bitbucket or the mail relay) in each run. Every 2 minutes the hub runs the weekly snapshot, the ELO freeze and the Tempo sync, then the next of these jobs in turn:
- orders
- finished categories
- ELO ratings
- Bitbucket
- MES
- MES changes to Jira
- the three hourly jobs
- alert emails

A job with nothing to do passes its turn on. Long pieces of work, such as reading Bitbucket or two years of MES, carry on across runs, a capped amount at a time.

## Part 23: Audit log and company chart versions

### Audit log

Admin has an audit log of changes made by hand. It records who made each change, when, and each field before and after. It covers:
- employees added, changed, deactivated or removed, and Jira account IDs changed;
- vehicles added or changed;
- Condor capacity and the reserve;
- settings: IT request types, quote counts and conditions, the ELO engine started or paused, ratings undone, the XP ledger started, and where employees are kept;
- each company chart version issued.

Managers are shown by name, Condor days as weekdays, and a new photo as "a photo" without storing the image. Bookings, walkaround checks, defects and time logging aren't included; they're everyday use with records of their own.

The log can be filtered and searched, loads 50 entries at a time, and downloads as CSV. It's kept indefinitely. It lives in the hub's own database, so it uses none of Cloudflare's outside-call allowance.

### Company chart versions (IMS2.02)

The company chart is a controlled document. The chart and its page show the current reference, IMS2.02-N. Version 8 was the chart when versioning began.

**Major and minor changes.** Changes collect until an admin issues the next version.
- Major changes are people joining or leaving, reporting lines, job titles, departments and names.
- Minor changes, such as photos, pronouns, extensions, chart order and icons, show on the chart straight away and go out with the next version.
- Hub roles, teams and XP rates aren't on the chart, so they aren't counted.

**Issuing.** Under the chart's cog, an admin reviews "N major changes, N minor changes", unticks anything that shouldn't count, and issues the next version. The admin who issues it is the approver. The hub then updates the Confluence page:
- **Document control table:** found by its Version and Last Reviewed headings. Version becomes "Issue N" and Last Reviewed the issue date; every other cell is left alone.
- **The hub's block,** under the table: the chart image, a link to the house-style PDF (both uploaded as attachments, which Confluence versions), what changed, the version history, and a note of who approved it and when.
- **Anything else on the page** is kept.

**If something goes wrong:**
- If the table can't be found, the chart is still published and admins are emailed what to set by hand.
- If Confluence can't be reached, the version is still issued in the hub, admins are emailed, and the newest version is retried every hour.
- Major changes left waiting more than three days get a weekly reminder.

The hub publishes with the same Atlassian login it uses for Jira. That account needs permission to edit the IMS2.02 page in the PIMS space and to add attachments to it.

## Part 24: Assets (the asset register)

The Assets tile is the asset register. Jira's **ASSET** project stays the record. The hub reads every asset from it into D1, searches and reports on them, and moves them through the ASSET workflow:

- **Asset Registered → Asset Assigned:** when an asset is assigned to someone.
- **Asset Assigned → Maintenence Required:** when maintenance is requested, from the tile or from IT support.
- **Maintenence Required → Asset Assigned or Asset Retired:** when a repair is marked successful or unsuccessful.
- **Asset Retired → Disposed:** when its disposal is recorded.

Retiring an asset that isn't in maintenance goes through the workflow's own steps.

**Setting it up**

1. Run every line of `schema-104.sql` in the D1 console.
2. Deploy. Everyone can open the tile and add assets, and they can ask for maintenance on their own assets.
3. On the Admin page, give **Manage assets** to whoever runs the register (IT). Developers and management have it already. With it they can:
   - assign, hand back, edit, retire and dispose of assets;
   - see costs and book value;
   - use the tile's settings (the cog).
4. In the tile's settings, set a **useful life** in months for each category (e.g. 36 for laptops). This is used for book value and end of life. Each asset can have its own instead.

**New makes, models and other choices.** When an asset is saved with a make, model, category, location, supplier or operating system that isn't in Jira's drop-down yet, the hub adds it to that drop-down in Jira. It uses the hub's Jira account, which needs to be a Jira admin. If Jira refuses:

- a make or model is saved as "Make Not Listed" or "Model Not Listed", with the name written in New Asset Make or New Asset Model;
- a supplier or operating system is saved the same way, using its own "Not Listed" choice and text field;
- the hub says this has happened.

**Handing an asset back.** The ASSET workflow has no step from Asset Assigned back to Asset Registered. A handed-back asset therefore stays Asset Assigned, with no one assigned, and the hub says so. To have it go back to Asset Registered, add that transition in Jira (Project settings → Workflows → edit, then add a transition from Asset Assigned to Asset Registered). The hub uses it as soon as it exists.

**Reminders.** Each morning, people with Manage assets are sent reminders under Assets in their notification settings:

- warranties ending soon (the number of days ahead is set in the tile's settings);
- assets reaching their end of life;
- assets in for repair whose IT ticket has been resolved.

**IT support.** IT support lists the assets assigned to the person signed in. Requesting maintenance on one raises an IT request and moves the asset to Maintenence Required, with the request's key against it.

The hub reads the register from Jira every hour, and again while the tile is in use. **Read everything from Jira now** in the settings does it straight away.

## Part 25: Customer portals

Each customer can have a private page showing their work with Promtek. It's reached by a secret link, with no sign-in. The link is 43 random characters, so it can't be guessed, but **anyone with the link can see the page**. Send it only to the customer.

**What the customer sees**
- **Jobs in progress:** each job's stage. Each part (Software, Hardware, Site visit) shows its status in Jira and opens to list its sub-tasks with their status. No progress percentages are shown. Older jobs without parts list their tasks, and any sub-tasks, straight under the job. Jobs finished in the last four months are listed separately.
- **Invoicing:** each milestone with its percentage and where it's got to (not reached yet, being invoiced, invoiced, paid, overdue), plus how much of the job is invoiced and paid as a percentage. **No money is ever shown.** Amounts written in Jira summaries (e.g. "£3,750", "+ VAT") are taken out before the page sees them.
- **Documents:** the latest issued version of each document whose type is marked **For the customer** in the Jobs tile, to download. Internal documents are never shown.
- **Support requests:** open PSCs, and those resolved in the last two months, plus any Condor bugs and questions they've raised from the page. Snags and items with the admin status are left out.
- **Quotes** that are open, and **every active service contract** (In Contract or Requires Renewal), each named and shown with its level, start, renewal and end dates, and its own tokens:
  - how many are available and used, and any overdraft;
  - **What used them**: each token, marked **Service request** or **Order**. A Service request token was used by support time, with the PSC whose time used it and the date. An Order token is an order's token cost: a token linked in Jira to an Order, or set aside (Token Allocated). Overdraft tokens are marked. Tokens are listed under the contract they belong to. Each token is 4 hours of support time.

**Kept up to date.** Each time the page is opened, the hub checks Jira for that customer's jobs (with their parts, sub-tasks and invoice milestones), PSCs, quotes and contracts, and each contract's tokens. Token counts are worked out from the tokens themselves, so a token moved to another contract in Jira is counted there straight away, and the hub's own copy follows. This happens at most once a minute for each customer; within the minute the last check is shown. Anything deleted in Jira disappears from the page and from the hub's own copy. If Jira can't be reached, the page shows the hub's last copy and says so. Documents come from the Jobs tile.

Jobs in progress, Recently finished, Support requests and Quotes each fold away, and the page remembers which are folded on that device.

**What the customer can do.** The page is view-only, except for two forms:
- **Raise a support request:** they choose what kind it is in plain words (e.g. "Something has stopped working" is an Incident), then add a summary, details and up to 5 pictures. It's made in their Jira project under their PSC & Snag List, using the hub's Jira account. Their name, email and phone are written at the bottom of the description. The Service team are told ("Raised through a customer portal").
- **Condor bugs and questions:** the same form offers "Condor: something's wrong" and "Condor: a question". These go straight to the MES project (Condor Dev) as a Bug or a Service Request, the same types the PSC tile's Condor button uses. The customer's name and project key, and the person's name, email and phone, are written at the bottom of the description, and any pictures are attached. Anyone who has "Raised by a customer" switched on under the Condor tile's notification settings is told. They can be switched off for a customer under **What it shows** ("Raising Condor bugs and questions").
- **Ask for a quote:** they give a title, what they need, and which areas (or none if not sure). It's made as a quote in the Sales tile and in Jira under their Quote List, with their contact details in the description and as the quote's contact. The Sales team are told ("Quote asked for through a customer portal").

Up to 10 requests an hour are taken from each portal, and forms filled in by bots are quietly dropped.

**Setting it up**

1. Run every line of `schema-105.sql` in the D1 console.
2. In `wrangler.jsonc`, inside `"assets"`, add `"/c/*"` to `"run_worker_first"`, so it reads `"run_worker_first": ["/hooks/*", "/c/*"]`. Deploy.
3. Let customers past the sign-in for portal pages only. In **Zero Trust → Access → Applications**:
   - add a **Self-hosted** application for your hub's hostname, with the path `c/`;
   - give it one policy, with action **Bypass** and include **Everyone**.

   Only `/c/` is let through. The rest of the hub still needs a Promtek sign-in.
4. On the Admin page, give **Customer portals** to whoever sends customers their links. Management have it already.
5. Open a customer in the Customers tile, open **Customer portal** and click **Make a portal link**. **Copy** puts the link on the clipboard, ready to email. **Open it** shows exactly what the customer sees.

**Looking after links**
- **What it shows:** each part of the page, and each form, can be switched off for that customer.
- **Activity:** visits (counted once per person every half hour, with the country), downloads, and every PSC and quote request with the name and email given.
- **Replace the link** makes a new one, and the old one stops working straight away. Use it if a link has gone to the wrong person or someone has left the customer.
- **Switch off** makes the link show nothing until it's switched back on.

Making, replacing and switching off links is recorded in the audit log.

## Part 26: Changes waiting for Jira

Admin (and the developers' admin page) shows **Changes waiting for Jira**: every change the hub is waiting to make in Jira, from every tile's queue. That covers:
- PSC changes, PSC hand-offs to Condor or a quote, and customer copies;
- WIP moves;
- Jira list moves;
- IMS;
- service contract tokens and refunds;
- contracts set up from Quoter.

For each change it shows:
- the item and what the change is, and who asked for it;
- which tile it came from, how long it's waited and how many tries;
- where it's got to: **Waiting its turn**, **Delayed** (waiting longer than 30 minutes), **Jira refused it… still trying** (with Jira's message), or **Stopped trying**.

The card folds away by clicking its title, and stays as you left it. Stopped ones are listed first and marked in red. Tick several (or the box in the header for all) to **Try again** or **Drop** them together. **Try again** resets one so it's tried on the next run. **Drop** stops the hub trying, so the change isn't made in Jira. Contract changes can only be tried again here; they're put right from the Service contracts tile. Each try-again and drop is recorded in the audit log.

**Jira's "does not exist".** The hub's Jira account can see everything, so when Jira says an item "does not exist or you do not have permission", the hub treats it as deleted. In the Jira lists job, a deleted list is forgotten (a new one is found or made) and the job carries on, rather than stopping on it every run.

**WIP "too many SQL variables".** D1 takes at most 100 values in one query. A WIP read of many changed items under different parents went over that, and the WIP job stopped there each time. Those reads are now split into smaller batches.

## Part 27: Content Library

The **Content Library** tile shows the Marketing team's Drive folder, organised the same way as in Drive, as picture tiles rather than Drive's folder list. Each folder is a category tile, with a picture and its name below; each file has a picture card.

**Category pictures.** A category's tile shows the newest picture inside it. If there are no pictures, it shows a coloured tile with its initials. The Marketing team can choose the picture instead:
- the picture button on a tile (it shows on hover) opens a choice of every picture in that category, or goes back to the newest;
- **Use as the picture for…** does the same from a file you've opened.

**Turning it on**
1. Run `schema-107.sql` in the D1 console.
2. Share the Drive folder with the hub's Google account (the `client_email` in GOOGLE_SERVICE_ACCOUNT) as an **Editor**. Editor is needed for uploads, renames and moves.
3. The folder is set already (`1xlSS3McS4hljYJW0oZnMDUd-p5gnBfNr`). An admin can change it in the tile's settings by pasting another folder's Drive link.

Opening the tile the first time reads the folder from Drive. After that, it's read again every 15 minutes, or straight away with **Refresh**. Files added, renamed, moved or deleted in Drive show in the tile after that read.

**Uploads need a shared drive.** Google gives service accounts no storage of their own, so the hub's account can only add files to a folder in a **shared drive**. If the folder is in someone's own My Drive, browsing and downloading work, but uploads and new folders are refused. The tile's settings show where the folder really is: in a shared drive (by name), or in someone's own My Drive. A folder can be shared with people and still sit in someone's My Drive.

If Google refuses an upload over storage, the tile says which case it is, with Google's own words:
- **The folder is in a My Drive.** Move it into the shared drive.
- **Google says the storage is full.** Files in a shared drive count against the company's Google Workspace storage; check it in the Google Admin console, under Storage.

**Who can do what**
- **Everyone** can open the tile. They can browse, search, filter, preview and download. Change this under Admin, Who can use what.
- **The Marketing team and admins** can also upload, rename, move, make folders and add descriptions and tags. This is the **Manage the Content Library** permission; give it to others there.

**Finding content**
- **Search** looks at names, descriptions, tags, folder names and who added a file. It covers the folder you're in and every folder inside it, so search from the top to cover everything.
- **Filters:** kind of file, tag, and when it was added. **Sort** by name, newest, recently changed or largest.
- **Views:** pictures or a list. The choice is remembered on that device.

**Opening a file**
- **Previews:** pictures, videos, sound, PDFs, and Google Docs, Sheets and Slides (shown as PDFs) open in the hub. The arrows, or the arrow keys, step through the folder.
- **Download** saves the file. Google's own files download as Word, Excel or PowerPoint.
- **Open in Drive** opens it in Drive, for those with access there.
- **Copy link** gives a hub link that opens the file in the tile.

**Uploading and changing files**
- **Upload:** files of up to 100 MB each go straight into the folder you're in, or the one chosen. Several can be uploaded at once, and files can be dropped onto the page. Put bigger files straight into Drive.
- **Descriptions** are saved in Drive's own description field, so they show in Drive too. **Tags** are kept in the hub.
- **Adding tags:** type, and the tags already used are suggested. Choose one (or press Enter, or type a comma) and it becomes a bubble, ready for the next. Anything new typed is added as a new tag. The × on a bubble removes it, as does Backspace in an empty box.
- **Rename** keeps the file's ending if it's left off. **Move** goes to any folder in the library. **Delete** (after a check) sends the file to the shared drive's bin in Drive, where it can be restored for 30 days. The hub's account needs to be a **Content manager** of the shared drive to delete; folders are deleted in Drive.
- Uploads, renames, moves, deletions, new folders, category pictures and changes to descriptions and tags are recorded in the audit log. Files show as added by whoever uploaded them in the hub.

## Part 28: Training Docs

The **Training Docs** tile shows training documents for each kind of training, from their Drive folders. It looks and works like the Content Library: picture tiles, search, filters, previews and downloads. Each kind of training is a category at the top, with its Drive folder's contents inside.

**Turning it on**
1. Run `schema-108.sql` in the D1 console.
2. Put each kind of training's folder in a **shared drive**, with the hub's Google account as a **Content manager** of that shared drive. The tile's settings show the account's address.
3. In the tile's settings (admins), add each kind of training: a name, and the link to its Drive folder (copied from the address bar in Drive). **Save** checks the hub can see each folder and shows whether it's in a shared drive. The name shown on the tile is the one set here, not the folder's name in Drive.

The folders are read again every 15 minutes, or straight away with **Refresh**. If the hub can't see one folder, that kind of training is left out and named in the error; the rest still show.

**Suggesting a document (everyone)**
- **Suggest a document** sends a file for review: choose the kind of training (and a folder in it), and add a description and tags.
- Documents can be up to 25 MB.
- Until it's approved, it's held in the hub, not in Drive, and it doesn't show on the tile.
- **Your suggestions** shows each one as waiting, approved or turned down (with the reason), for 30 days. A waiting one can be taken back.

**Reviewing (Management and admins)**
- Those who can approve get a notification when something is waiting, and **Waiting for review** shows a count.
- Open one to preview it (pictures, PDFs and video show in the hub; other files can be downloaded to check).
- Before approving, you can change its name, choose another folder, and edit the description and tags.
- **Approve and add to Drive** puts it into the folder in Drive, shown as added by whoever suggested it.
- **Turn down** asks for a reason, which whoever suggested it sees. The file is then deleted from the hub.
- If Drive refuses it (storage, permissions), it stays waiting with the reason, ready to approve again.
- Approving and turning down are recorded in the audit log.
- Decisions are kept for 90 days, then cleared.

**Who can do what**
- **Everyone** can open the tile, find, preview and download documents, and suggest new ones.
- **Approve training documents** is the permission (Management, to begin with, and admins always) for:
  - reviewing suggestions;
  - uploading straight in (no review);
  - making folders, renaming, moving and deleting files;
  - setting category pictures.
  Change it under Admin, Who can use what.
- A kind of training's own folder can't be renamed or moved from the tile; change it in the settings.

## Part 29: Condor customers

Which version of Condor each customer is on, how it's hosted and the Condor products they have. Everyone outside the Condor team sees this when they open **Condor**; the Condor team have it as the **Customers** tab.

**Turning it on**
1. Run `schema-109.sql`, `schema-110.sql` and then `schema-111.sql` in the D1 console.
2. In **Customers**, open **Versions and the versions spreadsheet** at the bottom and choose the versions spreadsheet (the Customer_Condor_Versions Excel file). Each row becomes a customer, with its host and whether it's Cloud or On Premise. A coloured cell under a version means they've had it (blue ones in Condor cloud, green ones on premises), and the right-most one is the version they're on now. Loading it again changes nothing; a version already set in the hub is kept.
3. For each customer, click **Change** and set their tier (SENSE, Essentials, Production or Enterprise), the add-ons they have and their number of users, and link them to the customer in the hub if there is one.

**What everyone sees**
- How many customers are on each version, each bar its share of all the Condor customers (click one to show only those), and how many are in the cloud or on premises.
- **Customers**: each customer's hosting, version and Condor products. Click one for the products table (as in the Condor Products document) and the versions they've been on.
- **Version history**: the spreadsheet's layout, a column per version, filled where a customer has had it, with ● on the version they're on now. Each version is green if they had it on premises and blue if they had it in Condor cloud, so a customer who moved to the cloud changes from green to blue at the version they moved on. When changing a customer, **Versions they've been on** has a **cloud** tick for each version; a new current version is ticked as cloud when the customer's hosting is Cloud.
- **Download as Excel**: both, as an Excel file.
- **Products document** on a customer's row, or **Download Condor Products document** when it's open, gives the Condor Products document with that customer's column filled in at the right of the Condor Ecosystem table.

**Customers without Condor.** Below the Condor customers, every other customer in the hub, each with a status: Not approached, Not interested, Interested, Quoted or Ordered. The Condor team change the status from the list, and in **Change** note what they'd want (**About their interest**), the tier and add-ons they'd want and a short name for the document, so their Products document shows what they'd have. Setting a customer to **Ordered**, or **They have Condor now**, moves them into Customers with Condor (give them a version there when it's known). Sites from the versions spreadsheet are linked to the hub's customers by name the first time the list is opened; a site that doesn't match one can be linked in **Change** (**Customer in the hub**), and until it is, that customer shows in both lists.

**Condor quotes.** A Condor quote for a customer without Condor sets them to **Quoted** unless their status was changed after the quote; once the quote is won they're **Ordered** and move into Customers with Condor. A Condor quote is a Quoter quote with a line in a Condor section or category (or a line, the quote's name or its template mentioning Condor), or a quote built in the hub's Sales tile with Condor work or Condor in its title. Quoter quotes are matched to the hub's customers by name ("AkzoNobel International Paint Ltd" matches "Akzo Nobel International Paint"). Quotes already in the hub have their lines read again once, a few each sync, to find their Condor lines.

**Monthly prices.** In **Change**, a Condor customer's **Monthly price** (£, € or R) from a month on. Euro prices count with the UK and are turned into pounds for the WIP, Performance and Reports at the rate set under **Versions and the versions spreadsheet** → **Euros in pounds** (€1 = £…); until a rate is set they're left out of those totals, and Reports says how many. A new price starts from the month given, and earlier months keep the old one; 0 means they stopped paying. Only the Condor team, management and admins see prices. The prices are counted in:
- **WIP → Recurring**: a row for each paying customer, under Condor, valued at a year of their current price, next to the service contracts (and in the Monthly Recurring sheet of the WIP export);
  the tab's **Month** list looks back up to two years: the contracts whose start and end dates covered that month (whatever their status now) and the Condor prices then. **Recurring value** also gives the **value in the month**: the contract invoices due in it (their due date, or the contract's invoicing schedule; a contract with no invoices in Jira yet counts its value spread over its months) and the Condor prices for it;
- **Performance**: as Condor's revenue in each month they paid, alongside what's invoiced;
- **Reports → Condor**: income by month for the last year, who pays what, tiers, versions, and the customers without Condor by status.
If a customer's Condor is also invoiced through a service contract in Jira, it would be counted twice: leave their monthly price empty in that case.

**The customer's column** follows their tier:
- included in the tier: ✔️;
- an add-on their tier can have: ✔️ if they have it, ➕ if not;
- read-only in the tier: ➿; not in the tier: ❌;
- hosting: ✔️ for how they're hosted, ❌ for the other;
- users: their number, or the tier's (1 or 5);
- no tier: ❌ throughout and N/A for users.

When changing a customer, any row can be set by hand instead ("Set by hand"), and the column heading uses **Name in the document's table** (a short name, like AkzoNobel IP) if one is given. The file is named Condor_Products_ followed by the customer's name.

**Changing the document (the Condor team).** **Products document** (next to Customers and Version history) is the whole document, as the hub makes it for each customer:
- **Products in the table**: the tiers' names, and the rows of the Condor Ecosystem table: each row's name (with \*\*bold\*\* and \*italic\*), what each tier has (included, optional add-on, not available, read-only, or the number of users), whether it's an add-on customers can have ticked, and whether it's a hosting row. Rows can be added, moved and taken out; the add-ons the Condor team can tick for customers follow.
- **Sections**: each section of the document (Condor SENSE, the add-ons, Core Capabilities…). Open one to change its heading line, title, paragraphs, bullets, subheadings and tables. The **Text** toolbar (it stays at the top while scrolling) makes the chosen text bold, italic or underlined, gives it a colour (the document's own colours, or any other) or a size in points, and **Clear** puts it back to the document's own look; Ctrl+B, Ctrl+I and Ctrl+U work too, and pasted text comes in plain. In tables, \*\*bold\*\* and \*italic\* work in the text (each line in a cell is its own paragraph or bullet), change a picture, move or take out pieces, and add paragraphs, bullets, subheadings or pictures at the end. **Copy as a new section** starts a new product from an existing one. Sections can be moved and taken out. The cover, contents page and the technology stack diagram are kept as they are.
- **Save** keeps the changes for everyone; **Download to check** makes the document as it stands (with an empty customer column) without saving. **Put it back as it started** undoes every change. If two people change it at once, the second to save is asked to open it again first.
- Pictures are made smaller if needed (up to 1.4 MB each), and keep the width of the picture they replace.
The document keeps Word's own look: only the text and pictures change. The contents page's page numbers are updated by Word when the document is opened (Word asks to update the fields: say Yes).

**The document itself** starts from the hub's copy at `public/condor/condor-products.docx` (Version 1.3, October 2026), with its last column headed "Customer". The Condor team's changes are kept apart from it, so replacing that file would need the changes made again: change it in the tile instead.

**The Condor team**
- **Add a customer**, **Change** and **Remove this customer**.
- Setting a new current version adds it to the versions they've been on. **A new version…** adds a version the hub doesn't know yet.
- **Versions and the versions spreadsheet** keeps the list of versions in order (oldest first) and adds new releases. A version a customer is on now can't be taken out.
- Changes are recorded in the audit log, under Condor.

## Part 37: PSC hand-offs and Triage first

The PSC tile opens on **Triage**. On Open, each ticket shows the day and time it was raised after its summary; tickets are grouped into raised in the last 24 hours, raised in the past week (before that) and everything else; and **Sort** offers needs attention, newest first, oldest first, most recently updated (in Jira, or a word from the team or the customer) and longest without an update. On screens narrower than about 1500px the compact display leaves out the Customer column. A ticket marked for a quote (or as a new prospect) or sent to Condor Dev leaves the PSC tile's lists and alerts straight away, while the hand-off goes through in Jira. If Jira won't take a hand-off it's tried again, and admins see it in the Jira queue; one an admin drops there comes back to the PSC tile.

## Part 36: Condor jobs

The Condor tile (the Condor team's view) opens on **Jobs**, in place of My day: every open order to do with Condor, soonest due first. An order counts if its team is Condor or Condor Dev, it has a Condor category, it has a **Condor Development Phase** under it (open or done), or Condor is in its title (or a category's). Each is shown as on the Jobs tile: its categories with their status, ELO, people, due date and time against the estimate, the sub-tasks under them with their status menus, assignee boxes and Log time, and the Documentation Check Phase. Disputes and working out a difficulty open right there. **All Condor jobs** or **Mine** switch between everyone's and yours, and the search box narrows the list.

## Part 35: Compact display

Run `schema-119.sql` in the D1 console. Anyone can choose **Display: Comfortable / Compact** under Account and settings, and admins can set it on someone's employee record (Access and teams). Viewing the hub as someone shows it as they have it; while making changes as them, their Display can be changed for them from Account and settings, and their tiles arranged for them (Arrange tiles), which saves for them. It's kept with the person, so it follows them to any computer. Compact only changes the home page and the tiles everyone in the Service team can open (XP & rank, My time, Condor, Sales, Jobs, Obsolescence, Point of work, Customers, Assets, Content Library, Training Docs, COSHH, Near misses, PSC, Service contracts, Training & Policy, 8x8 calls, IT support, Requests, Feedback, Vehicles, Employee of the Quarter, Company chart); everywhere else looks as usual. In Compact:
- The home page is one tight list of tiles, a row each, with the greeting and alerts kept above it.
- Jobs (and the Condor tile's Jobs): each order starts folded to one header row (its key, title, status, customer, due date, how many of its categories are done, its time against the estimate and who's on it), with an arrow; clicking the header or the arrow drops down what's under it, and orders opened stay open while moving around the hub. Each category is one row (name, due date, who it's with in words, status, progress, hours, then Documents and Dispute), with its sub-tasks as rows under it, each with its status menu and Log time. Orders show their due date too; overdue ones are red.
- PSC: a ticket per row under column headings (Ticket, Summary, Customer, Assigned to with a box to change it, Status with its menu, how it's doing, then Resolve, Quote and Condor). Triage is just what needs doing: the Organization and Assigned to boxes, then I'm on it, Quote and Condor. The alert box above is a slim strip.
- Sales: prospects, quotes and open quotes as rows; Quote status's figures as a slim strip.
- Service contracts: a spreadsheet, a row per contract (customer, contract, tier, status, dates, renewal, visits, calibration, obsolescence, tokens free, allocated, used, total and time to the next token). Click a row to open it.
- Home: the tile rows are larger.
- Text is a size larger than normal and rows are packed tightly, like Gmail. Number bubbles at the top of tiles are large and easy to read, buttons and status menus are clear, explanations are one line (the rest on hover), and labels sit beside their dropdowns. Everything that can be edited or pressed normally still can.
- Tables have short rows, small text, stripes and headers that stay put; Customers is a list of rows rather than cards.
- In any table with fields in it, Enter or ↓ goes to the same column in the next row and Shift+Enter or ↑ to the row above, like a spreadsheet (Tab still goes across). Each field saves as it always does when it's left.

## Part 34: Status moves through Admin

Every workflow the hub moves items in needs an **Admin** status that every status can move to, and that can move to every status (as the Quote workflow has). Whenever the hub moves an item's status, in any tile, and Jira either refuses the move (a condition or validator, say) or has no way from where the item is to where it should go, the hub moves it to Admin and then straight on to the status it was after. If the workflow has no Admin, nothing changes from before: the move is reported as refused. If Admin has no move to the status wanted, the item is left in Admin and the tile says so. Moves people choose themselves from Jira's list (Log time, Disputes) only go through Admin when Jira refuses the one chosen.

## Part 33: Quote items following Quoter

Run `schema-118.sql` in the D1 console. A Quoter quote's number is its Quote item's key in Jira (a revision after it, like "ABC-123 V2", is ignored). When a quote changes in Quoter, the hub moves its Quote item to match:
- **Quote Sent** once the quote is sent from Quoter (Sent, delivered, opened or clicked; only published isn't enough). From Quote Request, it goes through Quote In Progress first.
- **Quote Accepted** when any quote with that number is won (accepted, ordered or fulfilled), going through Quote Sent where Jira needs it.
- **Quote Rejected** when the latest one is lost, **Quote Expired** when it expires.

Items only ever move forward (never from Sent back to In Progress, or from Accepted to Rejected), and anything Quote Cancelled or On Hold is left alone. Where Jira has no way there in the regular flow, or refuses the move, it goes through ADMIN (Part 34). Only items whose type is Quote are moved. Moves happen straight after Quoter tells the hub of a change, or on the next scheduled sync (Quoter only says a quote's been sent through ScalePad's read, every few minutes). If Jira won't make a move, the hub keeps its reason and tries again a few times; stuck ones show in the Quote status tile and in the Jira queue for admins, where they can be tried again or dropped. Admins and the Sales tile's admins can turn this off and on in the Quote status tile.

## Part 32: Snow and fireworks

Nothing to set up. The home page's coloured area has snow falling onto a shelf of snow along its bottom edge from 15 to 29 December, and fireworks from 30 December to 3 January, every year (by the date in the UK). They only show on the home page, stop while the hub's tab is in the background, and don't move for anyone whose device is set to reduce motion (the snow shelf still shows). To see either at another time of year, add `?season=snow` or `?season=fireworks` to the hub's address, before the `#`.

## Part 31: Jobs history

The Jobs tile has two tabs: **Open jobs** (as before) and **History**: every job that had work done on it in a period. A job is in if, in the period:
- its status changed, or
- its progress percentage changed, or
- time was logged on it or anything under it, or
- an item under it was moved to an in-progress status (even if the percentage didn't change).
A job already finished before the period isn't in just because items under it were tidied up afterwards; only time logged on it, or a change of its own status, puts it in. **What changed** says what happened in the period (its status changes, items done or started, time logged). Each Epic's status history is read from Jira and kept, and read again when the Epic changes. Run `schema-117.sql` in the D1 console for this. **Progress** shows its percentage at the start of the period and at the end. Every Epic is looked at (not only orders with an Invoicing Entity): those open in the period, and those changed or with their status changed since it started. A job's team is its Promtek Team, or its ProjectsTeam / ServiceTeam label. Progress comes from each Epic's child issues in Jira and when each was done, so any period works, however long ago. The hub keeps each order's children and reads them again while the order is open (every few hours) and once after it finishes. The first time a long period is opened, orders are read from Jira a part at a time; the tab says how many are left and fills in on its own.
- **Period**: this week, last week, this month, last month, the last 3 months, this financial year, this year, or any **From** and **To** dates.
- **Filters**: team, country (for those who see both), customer, and a search across jobs, customers and people. Sort by hours, most recent, customer or job.
- Each job shows its customer, team, the hours logged in the period and who logged them, when its status last changed (from the Epic's history in Jira, kept for a few hours; run `schema-116.sql` in the D1 console so it's kept), how many categories were finished, and its status now. Click a job to open it in Jira.
- **Google Drive** opens the job's folder: the **Documentation Drive** link in the Epic's Description (every Epic is created with one), kept from when the Epic was last read. Run `schema-115.sql` in the D1 console so these are kept. Where an Epic has none, the folder named by the job's key in the shared drive (as attachments are filed). The hub looks for up to 15 folders it hasn't found each time the tab is opened and remembers them; until then, **Find in Drive** searches the drive for the job's key.
- Team leads, management and admins can **Add link** or **Change** a job's Google Drive link (paste the folder's link from Drive). A link to a folder becomes where the job's attachments are filed from then on. **Take it off** goes back to the link in the Description.
- **Download as Excel** gives the list as shown.
- A job's team, title and status are read from Jira and kept for two days. Run `schema-112.sql` (Part 30) for this too.
- Run `schema-114.sql` in the D1 console for progress from Jira. Until it's run, only the orders the WIP holds now are shown.
- Run `schema-113.sql` in the D1 console for the progress changes and the Drive links. Until it's run, the tab still works on time logged and finished categories, and Drive links can't be set.

## Part 30: Euros

Promtek's UK figures are in pounds. Anything in euros is counted in them in pounds, at one rate the hub keeps, and shown in euros beside it.

**Turning it on**
1. Run `schema-112.sql` in the D1 console.
2. In **WIP settings**, **Euros in pounds**: set the rate (€1 = £…) and **Save the rate**. Finance (whoever can change the WIP), the Condor team and admins can set it; it's the same rate the Condor tile shows. Update it when you want the figures to use a new rate: it isn't fetched from anywhere.

Until a rate is set, euro amounts are left out of pound totals (not counted as if they were pounds), and the Sales tile says how many quotes that is.

**What's in euros**
- **Quoter quotes** whose currency in Quoter is EUR. The Sales tile shows them in euros with their pounds underneath, counts their pounds in every total, and changes their totals in euros. The Sales export adds a **Euros (one time)** column.
- **Orders**: an order made from a quote in euros (by its quote number) is in euros. Any order can be set to euros (or pounds) in the WIP: open the order, **Change what the WIP uses**, **Currency**. A value set there is in the order's currency.
- **Service contracts**: set a contract to euros with the £/€ choice next to its value on the WIP's **Recurring** tab.
- **Condor prices** in euros (Part 29).

**Where it counts.** The WIP (orders, Recurring, month figures and history from now on), Invoicing, Performance, Reports, the expected-month Quick tasks, the forecast and the cash flow spreadsheet. On the cash flow sheet's **Quoted Orders** tab, a quote in euros has its pounds in **C** and its euros in **I** (the hub now writes column I: euros for quotes in euros, empty for the rest).

## Adding more apps later

Each app lives in its own folder under `public/apps/`, and gets one entry in `public/modules.js` with a name, description, link and icon. Set `comingSoon: true` to show a placeholder tile, or `adminOnly: true` to show it only to admins. Apps that need to save data get their own API routes in `src/index.js` and tables in the same database.

## Troubleshooting

**"Couldn't load the hub" or "Sign in with your Promtek Google account to continue."**
The Worker couldn't verify the sign-in. Check that `ACCESS_TEAM_DOMAIN` (including `https://`) and `ACCESS_AUD` in `wrangler.jsonc` exactly match the values in Zero Trust, then commit again.

**Google says the app is blocked or the redirect URI doesn't match.**
Recheck step 7. The redirect URI must be exactly `https://YOUR-TEAM-NAME.cloudflareaccess.com/cdn-cgi/access/callback`.

**The Sync panel shows a Jira 401 or Tempo 401 error.**
A token secret is missing or wrong. Re-add it under the Worker's **Settings → Variables and secrets**.

**Someone's XP didn't appear.**
New worklogs appear within about 2 minutes, or straight away when the person opens the hub. Check the time was logged on or after the ledger start date, and that they have a profile.

**The Install option never appears.**
Browsers fetch the app's manifest and icons separately. On some setups, Cloudflare Access asks those requests to sign in, which blocks installing. Let those few files through without a login:
1. Go to **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Add these public hostname paths, all on your hub's hostname (`promtek-hub.YOUR-SUBDOMAIN.workers.dev`): `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` and `apple-touch-icon.png`.
3. Add one policy with action **Bypass** and include **Everyone**, then save.

They contain only the logo and app name, so nothing private is exposed. Path-specific applications take priority over the Worker's Access rule.

**Checking logs.**
Open the Worker's **Logs** (Observability) tab. Every error from the API and the background job is recorded there.

## Testing on your own computer (optional)

This is only needed if you want to change code and try it before committing.

1. Install Node.js from https://nodejs.org.
2. In this folder, run `npm install`.
3. Copy `.dev.vars.example` to `.dev.vars` and fill in the tokens.
4. Run `npx wrangler d1 execute promtek-hub --local --file=schema.sql` once to create the local database.
5. Run `npm run dev` and open the address it prints. `DEV_EMAIL` stands in for the Google sign-in locally, and only works on your computer.

**Dates.** Every date in the hub shows its year (for example 19 Nov 2026), so something from last month can't be mistaken for something from years ago. Days of the week on the weekly charts and birthdays are the exceptions.

## Part 38: The monthly archive in Jira

Each customer project has four archive items, kept in Jira's archive:

| Issue type | Summary | What goes under it |
| --- | --- | --- |
| Quote List | KEY - Closed Quotes | Finished quotes |
| Service | KEY - Complete Service Contract Jobs | Finished service requests |
| PSC & Snag List | KEY - Resolved PSC & Snags | Finished Incidents, Further Investigations, PSCs, Problems and Changes |
| Legacy Reference Tasks | (any; the only one in the project) | Finished orders (Epics) |

The names can vary: any Quote List, Service or PSC & Snag List whose summary says closed, complete, completed, resolved, finished or archived counts as an archive item ("Closed Quote List", "Complete Service Contract Tasks" and so on). The live lists must not use those words.

On the 1st of each month the hub takes them all out of the archive, moves every finished item under its archive item, and archives them again in the order Quotes, Service, PSC, Epics. It works a part at a time over a few minutes, so no run makes too many calls to Jira.

1. Run `schema-120.sql` in the D1 console.
2. In Jira, take every project's archive items out of the archive (archived items can't be searched for, so the hub can only find them while they're out).
3. In the hub, open **Admin → Monthly archive in Jira** and click **Find the archive items**. Check the counts, and the list of projects missing some. The keys are kept from then on.
4. Click **Run the archive now** to do the first run, which moves everything finished, however old, and puts the items back in the archive. After that, each run only looks at items finished since a week before the last run.

Notes:
- The Jira account the hub uses needs to be a Jira admin to archive and unarchive (Jira Premium or Enterprise).
- The live Quote List, PSC & Snag List and Service items are told apart from the archive items by their summaries, so the hub never mistakes an archive item for the live list, and never pulls finished items back out of an archive item. A finished item that's reopened goes back under the live list.
- If a run stops part way, Admin shows where and why, and an alert is sent. Archive items may still be out of the archive: fix the problem and run it again.
- A new customer's archive items are found by clicking **Find the archive items** again while they're out of the archive.

## Part 39: Projects left out of the hub

Projects deleted or archived in Jira, and any others an admin chooses (templates, customers that have gone), are left out of every tile, list and search. The hub's copies of their Jira items are cleared out: customers, PSCs, quotes, customer lists, contracts, capacity and open WIP orders. Things people made in the hub (hub quotes, forms, feedback, time logs) and finished WIP orders are kept, so past figures don't change.

1. Run `schema-121.sql` in the D1 console. It adds BATA, FUCHS, GICL, LAXEY, PALACE, RFL, RS, SW, STONE, SBP, TSWAN, TF, UCS, UKST, SAST, HTM and JR.
2. Deploy. They drop out of searches and project lists within five minutes, and their copies are cleared on the next customers read (every 30 minutes).

From then on, each customers read checks any project that has left Jira's live customer projects, or that the hub still holds items for, and adds it if Jira says it's deleted or archived. The list is in **Admin → Projects left out of the hub**. Keys can be added there, and **Bring back** takes one off the list; its items are read again from Jira over the next runs.

## Part 40: Documentation on customer portals

The customer portal has two tabs: **Overview** (as before) and **Documentation**. Documentation lists each job in progress, or finished in the last 12 months, with its documents for the customer:
- documents made in Jobs (Jobs documentation) whose kind is For the customer, once issued
- files attached in Jira to the job, its categories or their sub-tasks, once given a kind that's For the customer

1. Run `schema-122.sql` in the D1 console.
2. In a customer, open **Portal documentation** (under Customer portal). It lists every job with its documents and files, and whether each is on the portal. Give each Jira file its kind of document from the drop-down: the hub's own kinds, or Other document (for the customer) / Other (internal). Files without a kind aren't shown.
3. The same files show under **Files in Jira** on a category's documents in Jobs, with the same drop-down.

Jira's files are read when the list is looked at (Customer tile, a category's documents, or the portal), at most every ten minutes for each customer; **Read again from Jira** reads them now. A file taken off in Jira drops off the list. The "Documentation tab" tick under What it shows switches the tab off for a customer.

## Part 41: Previews, portal names, and two more kinds of document

Run `schema-123.sql` in the D1 console.

- **Preview**: in a customer's Portal documentation, and in Files in Jira on a category's documents, each document and file has **Preview**. PDFs, pictures and text open over the page; anything else (spreadsheets, Word files) offers a download.
- **Rename**: **Rename** sets the name a document or file has on the customer's portal (and the name it downloads as there). It doesn't change the file in Jira. Leave the name empty to go back to its own.
- **Order Acknowledgement** and **Invoice** are now kinds of document, under Commercial, for files attached in Jira. They aren't written in the hub, so they can't be ticked as needed on a category or started there. Order Acknowledgement is For the customer. Invoice is Internal to start with, since the portal shows no money; change it in the Jobs settings cog (Details) if invoices should show on portals.

## Part 42: Attached-files-only documents, and picking a group

Run `schema-124.sql` in the D1 console.

In the Jobs settings cog, **Make a new document** now asks **How it's made**:
- **Written in the hub, from its template below** (as before), or
- **Attached files only**: a kind given to files attached in Jira, like Invoice and Order Acknowledgement. It has no template, isn't ticked as needed on categories, and can't be started in the hub.

**Group** is a drop-down of the groups there are already, with **A new group…** to type one.

## Part 43: Learning where documents go

Run `schema-125.sql` in the D1 console. Files already read keep working; the kind of item each is on fills in the next time the customer's files are read (within ten minutes of the list being looked at).

Every file given a kind, and every document finished in the hub, tells the hub where that kind of document turns up: on which kind of item (an Invoice, a Purchase Order, the order itself) and under which kind of category.

- **Jobs settings cog**: each kind of document shows **Found on**, with how many of each. Where three or more turn up under one kind of category (and that's at least a quarter of them), **Tick where it's usually found** ticks those categories' Usual on boxes; Save to keep it.
- **Suggestions**: a file with no kind shows **Likely …: use it** under its drop-down when at least three files on the same kind of item (or under the same kind of category) were given a kind, and most were given the same one. Hover it to see how many.

## Part 44: Orders from Quoter (in place of the Zaps)

Run `schema-126.sql` in the D1 console, then deploy.

When a quote that isn't a service contract is accepted (or ordered) in Quoter, the hub sets the order up in Jira:
- **The Epic** in the customer's project, with the address, the one-off total (without recurring), PO (Awaiting PO if none), contact, email, phone, quote number, invoicing entity (UK or South Africa, from the project's category) and Promtek Team (Projects or Service from the Quoter template; Condor counts as Projects). With neither, it has no team and team leads and Management get "Project without Team".
- **Drive**: the customer's folder in the main projects folder, the order's folder (its key) and a folder for each kind of work, with "Documentation Drive:" and the link in the Epic's description.
- **Categories from each line's Type**: Hardware (Purchase Order, Configuration & Testing and Dispatch; Design and Build too when there's a panel or enclosure), Software (a development item and a download for each sprint line), Condor (development and download), Site Visit (Commissioning and/or Training visits).
- **Under the Epic**: an Invoice item for each invoicing line (UK to Nicola Beech, South Africa to Karen Vosloo, changeable), Paid with tokens, Research and Development, a Customer Task for each Customer Action line, and the Documentation Check Phase.
- **Attached**: the Order Acknowledgement (UK or South Africa layout) on the invoice item invoiced with it, or the Epic; and the quote PDF on the Epic. It's linked to its quote item.

Not done here, as the hub already does them: moving the quote item to Quote Accepted, difficulty and hours (from the quote number), XP rates, and which documents each category needs.

1. Open the Jobs settings (cog), **Orders from Quoter**. It starts **switched off**: accepted quotes are held there, and each can be made with **Create in Jira**.
2. **See what the sample quote makes** shows the plan without touching Jira. **Test run in UKST** makes it all in UKST (titled TEST). Any held quote has **Test it in UKST** too.
3. Check **Settings**: who invoice items are assigned to in each country (pick Karen Vosloo for South Africa if she isn't picked already), the reporter, the main projects folder in Drive, the text above the Drive link, and the words in each line's Type that make each kind of work.

**Which customer**: the quote number's key when it's a project's key. Otherwise the likeliest customer from what the key looks like (STWEED for STW, a customer's initials) and what the quote says: the customer's name, the contact's email domain and the address's postcode, against each project's name, contacts and sites. When it isn't sure, the order waits with **Choose…**, the likeliest first with why. A choice is remembered for that quote number's key next time (listed in Settings).

**Fix** (on any order with an Epic): adds what the quote missed. A missing category comes with its phases (Hardware: Purchase Order, Configuration & Testing and Dispatch, with Design and Build for a panel; Software: a development item and download for each line given; Condor: development and download; Site Visit: Commissioning and/or Training), development items under the Software category, an invoicing milestone (with the Order Acknowledgement attached if it's invoiced with it), a Customer Task, Research and Development, the Documentation Check Phase, or the Order Acknowledgement attached again. Each fix is listed under the order.
4. When happy, switch the Zaps off and click **Switch on**.

A run that stops carries on where it left off (Retry, or by itself on the next sync); after three failures admins are told. A quote the hub can't match to a project waits for **Choose…** under Project.
