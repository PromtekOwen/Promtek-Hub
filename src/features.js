// What the hub does, tile by tile, for the Features page (account menu → Features).
//
// Every new feature or tile gets a line here as part of the change that adds it, so the page
// keeps itself up to date with each deploy. Bug fixes and small look-and-feel changes don't.
// Each line needs an id that never changes (edits and hidden lines made in the hub are kept
// against it), the tile it belongs to (or 'general'), and the day it was added; the lines that
// describe what tiles already did before the page existed have no date.
//
// Wording can be changed, lines hidden and new ones added from the page itself, by anyone with
// "Edit features"; those changes are kept in the database and win over what's written here.

export const FEATURE_TILES = {
  general: 'General', xp: 'XP & rank', time: 'My time', condor: 'Condor', quotes: 'Sales', jobs: 'Jobs', obsolescence: 'Obsolescence',
  pow: 'Point of work', customers: 'Customers', custfeedback: 'Customer Feedback', stock: 'Stock', assets: 'Assets', content: 'Content Library', trainingdocs: 'Training Docs', coshh: 'COSHH', nearmiss: 'Near misses',
  psc: 'PSC', contracts: 'Service contracts', capacity: 'Capacity', ims: 'IMS', training: 'Training & Policy', wip: 'WIP', invoicing: 'Invoicing',
  calls: '8x8 calls', it: 'IT support', requests: 'Requests', feedback: 'Feedback', vehicles: 'Vehicles', eotq: 'Employee of the Quarter',
  shop: 'XP shop', org: 'Company chart', reports: 'Reports', performance: 'Performance', admin: 'Admin',
};

const f = (tile, id, text, added = null) => ({ id: `${tile}.${id}`, tile, text, added });

export const FEATURES = [
  // General
  f('general', 'signin', 'Sign in with your Promtek Google account; the hub links you to your Atlassian account the first time'),
  f('general', 'install', 'Installs as an app on phones and computers, with its own icon and window'),
  f('general', 'home', 'Home screen with your tiles, arranged how you like, and company news and messages'),
  f('general', 'forms', 'Home screen forms and messages from admins, with multiple choice and written answers'),
  f('general', 'logtime', 'Log time from any page with the Log time button, with a running timer that sends each stretch to Tempo as it ends'),
  f('general', 'bell', 'Notifications under the bell, with each tile\'s own choice of what you hear about, in the hub, by email or both'),
  f('general', 'digest', 'Alert emails can come as one each morning, and several alerts at once arrive as a single email', '2026-11-21'),
  f('general', 'theme', 'Light, dark or follow-the-device appearance'),
  f('general', 'walkthroughs', 'A walkthrough of each tile the first time you open it, in practice mode with example data'),
  f('general', 'country', 'Promtek UK and Promtek Africa each see their own customers and items, with Promtek Africa in green'),
  f('general', 'tablet', 'The shared workshop tablet: pick your name and enter your PIN, and it works as you'),
  f('general', 'birthdays', 'Birthdays on the home screen and under the bell'),
  f('general', 'jiraasyou', 'Changes made in Jira from the hub show as the person who made them, once they\'ve connected their Jira account'),
  f('general', 'features', 'This Features page: what each tile does, and what\'s being worked on next', '2026-11-26'),

  // XP & rank
  f('xp', 'levels', 'XP for every hour logged, with levels and level titles'),
  f('xp', 'leaderboard', 'The leaderboard, with everyone\'s level and title'),
  f('xp', 'elo', 'ELO rank from finished jobs: beating the estimate raises it, with the best of the last three months shown'),
  f('xp', 'history', 'Your ELO history, job by job'),
  f('xp', 'modifiers', 'Ask for things to be taken into account (supporting apprentices, heavy workload, unwell and more), approved by your lead'),

  // My time
  f('time', 'week', 'Your week in Tempo, day by day, with what each log earned'),
  f('time', 'change', 'Change or delete a time log: date, start, length and note'),
  f('time', 'daystrip', 'A strip of what\'s already logged on the day, with gaps to tap and overlaps shown in red'),
  f('time', 'moveon', 'Move the Jira item on when you log time to it'),
  f('time', 'overtime', 'A running overtime balance carried from week to week'),
  f('assets', 'register', 'The asset register: every asset from Jira\'s ASSET project, searchable and filterable, with who has it, where it is and its history', '2026-11-28'),
  f('assets', 'add', 'Add an asset in the hub; category, make and model narrow as you type, and a new make, model, supplier or location is added to Jira\'s own lists', '2026-11-28'),
  f('assets', 'workflow', 'Assigning, maintenance, repair successful or not, retiring and disposal move the asset through Jira\'s workflow, one step at a time', '2026-11-28'),
  f('assets', 'disposal', 'Disposal records how, when, a certificate or reference, and whether the data was wiped', '2026-11-28'),
  f('assets', 'value', 'Cost, book value by straight-line depreciation over a useful life by category, and end of life', '2026-11-28'),
  f('assets', 'due', 'Reminders of warranties ending, end of life and IT tickets resolved on assets in for repair', '2026-11-28'),
  f('trainingdocs', 'browse', 'Training documents for each kind of training, from their Drive folders, as picture tiles with search, filters and previews', '2026-11-28'),
  f('trainingdocs', 'suggest', 'Anyone can suggest a training document: it\'s held for review, and only goes into Drive once Management approve it', '2026-11-28'),
  f('trainingdocs', 'review', 'Management hear when a document is waiting, preview it, choose its folder, name, description and tags, then approve it or turn it down with a reason', '2026-11-28'),
  f('trainingdocs', 'types', 'Admins set the kinds of training, each with its Drive folder, in the tile\'s settings', '2026-11-28'),
  f('content', 'browse', 'The Marketing team\'s Drive folder as picture tiles: each category with a picture and its name, and a picture of each file', '2026-11-28'),
  f('content', 'covers', 'The Marketing team choose the picture on each category\'s tile, or it shows the newest picture inside', '2026-11-28'),
  f('content', 'search', 'Search names, descriptions, tags and folders; filter by kind of file, tag and when it was added', '2026-11-28'),
  f('content', 'preview', 'Preview pictures, videos, PDFs and Google files in the hub, and download any file', '2026-11-28'),
  f('content', 'upload', 'The Marketing team upload files (drop them on the page), make folders, rename, move and delete files (to Drive\'s bin), straight into Drive', '2026-11-28'),
  f('content', 'tags', 'Descriptions (saved in Drive too) and tags on each file, to find content by product, customer or campaign; tags become bubbles as they\'re chosen, with the tags already used suggested for each', '2026-11-28'),
  f('general', 'itassets', 'IT support lists the assets assigned to you, to request maintenance or ask for support on one', '2026-11-28'),
  f('time', 'holiday', 'Holiday counts as a normal day in the overtime balance, and holiday beyond the year\'s allowance is taken as time off in lieu', '2026-11-28'),
  f('time', 'bankholidays', 'Bank holidays count as days off, so nothing is expected and any work on them is overtime', '2026-11-28'),
  f('time', 'development', 'Personal development counts as no more than a normal day in the overtime balance', '2026-11-28'),
  f('time', 'wholeday', 'A Whole day button on Log time, for a day of your contracted hours', '2026-11-28'),
  f('time', 'check', 'Check a week against Tempo, to pick up changes made outside the hub'),

  // Condor Dev
  f('condor', 'jobs', 'A Jobs tab: every open order to do with Condor, with its categories, sub-tasks, due dates and statuses, as on the Jobs tile', '2026-11-28'),
  f('condor', 'triage', 'Triage MES tickets and plan releases'),
  f('condor', 'capacity', 'Each person\'s Condor hours, working days and time away, for planning'),
  f('condor', 'plan', 'A plan for the release, written back to Jira as start and due dates and sprints once accepted'),
  f('condor', 'psc', 'Service items sent over from PSC as MES bugs, with estimates'),

  // Sales
  f('quotes', 'estimates', 'Estimates you\'ve been asked for, to answer from the tile'),
  f('quotes', 'builder', 'Build a quote from what the job involves, with time per category predicted from past jobs'),
  f('quotes', 'prospects', 'Prospects: potential customers with no Jira project yet, their contacts, interests and next steps'),
  f('quotes', 'units', 'Hours to quote turned into Units at the estimator\'s Velocity, priced per Unit (and per site day for site visits) from the Performance tile', '2026-11-28'),
  f('quotes', 'unitstotal', 'The whole quote in Units and money as it\'s built', '2026-11-28'),
  f('quotes', 'unitstaken', 'Similar finished jobs show the Units quoted and taken, at the Velocity of whoever logged the time', '2026-11-28'),
  f('quotes', 'others', 'See how long other engineers would take for the same Units', '2026-11-28'),
  f('quotes', 'items', 'Items on the quote picked from Quoter\'s item list, or new ones written in, with what Stock last paid for each part', '2026-11-28'),
  f('quotes', 'contact', 'The customer contact on the quote, filled in from the contacts known for the customer', '2026-11-28'),
  f('quotes', 'invoicing', 'Invoicing terms on every quote: milestones as percentages that add up to 100', '2026-11-28'),
  f('quotes', 'sectionitems', 'Each category holds its own items: software for StoraWeigh, Kestrel or both, hardware from the item list, and a Condor checklist of modules', '2026-11-28'),
  f('quotes', 'travel', 'Site visits add engineer days, miles, expenses and hotel nights, with the miles worked out from the site address', '2026-11-28'),
  f('quotes', 'tokens', 'Service quotes paid with tokens, invoice or both, with the Units in tokens and the customer\'s tokens left', '2026-11-28'),
  f('quotes', 'unitsfirst', 'Estimates suggested in Units, with how many hours they would take whoever you choose', '2026-11-28'),
  f('quotes', 'visits', 'Site visits in days, with several kinds of visit, each on its own line at weekday or weekend rates', '2026-11-28'),
  f('quotes', 'spares', 'Critical Spares quotes: tick spares by section with quantities, and configure weighing spares', '2026-11-28'),
  f('quotes', 'supplierprices', 'Price Check: open each part on its supplier\'s website and confirm or update its cost, at least monthly, beside what Stock last paid', '2026-11-28'),
  f('quotes', 'quotestatus', 'Quote status: every Quoter quote\'s status straight from Quoter, with expected orders, conversion by customer and salesperson, and a history of changes', '2026-11-28'),
  f('quotes', 'quotelikelihood', 'Quote status: each pending quote\'s likelihood of being won, from the customer\'s track record, value, kind of quote, who quoted and its age, with expected revenue from pending and an Insights view of trends and win rates', '2026-11-28'),
  f('quotes', 'quotestatustidy', 'Quote status: one quote per number, pending quotes untouched for two months left out, and quotes can be corrected or removed', '2026-11-28'),
  f('quotes', 'quoteteams', 'Quote status: each quote\'s team, Check Quoter to put every quote since June 2025 right and add any missing, the share invoiced on order acknowledgement, and Monday reminders to leads for quotes with no expected month', '2026-11-28'),
  f('quotes', 'quoterstatuses', 'Quote status: every quote read from Quoter through the ScalePad API, with Quoter\'s own statuses (Draft, Published, Sent, Won, Lost, Expired)', '2026-11-28'),
  f('general', 'quicktasks', 'Quick tasks on the home screen, shown when there is something to do: invoice milestones with no Target End and quotes with no expected month, filled in from there', '2026-11-28'),
  f('quotes', 'quotercontacts', 'Quote builder: choose from the contacts the customer\'s earlier quotes went to in Quoter, and their details fill in', '2026-11-28'),
  f('quotes', 'spbuild', 'Send to Quoter and the Contract builder\'s Make it in Quoter now make the quote through the ScalePad API, in the name of whoever made it', '2026-11-28'),
  f('quotes', 'quotereport', 'Quote status: Export Report gives an Excel workbook with the quote list, customer conversion, upcoming pipeline dashboard, change log and insights', '2026-11-28'),
  f('quotes', 'quoteperiods', 'Quote status: look at the last month, 3, 6 or 12 months, or the financial year, as well as calendar years', '2026-11-28'),
  f('quotes', 'quotedrafts', 'Quote status: new quotes start as drafts, statuses are checked against Quoter every hour, and drafts or quotes not yet sent are left out of the figures', '2026-11-28'),
  f('contracts', 'toquoter', 'Contract builder: Make it in Quoter, with every line priced', '2026-11-28'),
  f('quotes', 'costs', 'Change an item\'s cost on the quote, or use Stock\'s or the supplier\'s price, and send it to Quoter\'s item list', '2026-11-28'),
  f('quotes', 'businesscase', 'The description is now the Business Case, with bold, italic, underline, headings and lists that carry across to Jira and Quoter', '2026-11-28'),

  // Jobs
  f('jobs', 'list', 'Every open order with each category\'s job ELO and time logged against the estimate'),
  f('jobs', 'people', 'Who\'s on each category: the assignee and everyone involved'),
  f('jobs', 'filters', 'Filter by customer, team, category, assignee and status'),
  f('jobs', 'subtasks', 'Sub-tasks under each category, with a rough guide to each one\'s time'),
  f('jobs', 'difficulty', 'Rate a job\'s difficulty, and dispute it, with lead approval'),
  f('jobs', 'alerts', 'Alerts when a job reaches 90% and 100% of its estimate'),
  f('jobs', 'documents', 'Job documents: each category\'s documents, filled in together on the job and issued as Promtek PDFs on the Jira category', '2026-11-20'),
  f('jobs', 'docdrive', 'Issued documents filed straight into the job\'s Google Drive folder', '2026-11-20'),
  f('jobs', 'doctime', 'Time spent on documentation earns extra XP, and a category can\'t be closed while its documents are outstanding', '2026-11-20'),
  f('jobs', 'docsettings', 'Settings for team leads: the kinds of document, which are usual for each kind of category, and new kinds built from chosen fields', '2026-11-21'),
  f('jobs', 'timeline', 'A team\'s timeline on All: each order\'s categories by their estimates and dates, the site visit after the rest, and where jobs overlap or leave gaps', '2026-11-28'),
  f('jobs', 'timelinedates', 'Orders with no dates can be given a due or start date from the timeline, set on the order in Jira', '2026-11-28'),
  f('jobs', 'countryfilter', 'Jobs and Quick tasks can be filtered to the UK or South Africa by anyone who sees both', '2026-11-28'),
  f('jobs', 'timelinelive', 'The timeline runs unfinished work on from today, shows what\'s overdue in red, and each bar\'s dates can be changed from it', '2026-11-28'),
  f('jobs', 'docphase', 'Each order shows its status, and its Documentation Check Phase with the documents still to finish, which can be moved on from the list', '2026-11-28'),
  f('jobs', 'docdrafts', 'Delete drafts, and work on anyone\'s draft together, live', '2026-11-22'),

  // Obsolescence
  f('obsolescence', 'survey', 'Survey a site section by section, with part numbers suggested from the equipment library'),
  f('obsolescence', 'report', 'The report as a PDF, attached to the Jira item and filed in the shared drive'),
  f('obsolescence', 'library', 'An equipment library that grows with every survey'),

  // Point of work
  f('pow', 'assessment', 'The point of work risk assessment, one part per screen, made into a PDF on the Jira visit and filed in the shared drive'),
  f('pow', 'offline', 'Works with no signal, and sends itself when signal returns'),
  f('pow', 'signature', 'The customer signs on the screen', '2026-11-22'),
  f('pow', 'feedback', 'The customer gives feedback on the visit before signing it off', '2026-11-22'),

  // Customers
  f('customers', 'list', 'Every customer with their open quotes, PSCs and jobs, and their service contract'),
  f('customers', 'contacts', 'Site addresses and contacts, with a primary contact'),
  f('customers', 'stats', 'Statistics for each customer: money and time by month, open work and response times'),
  f('general', 'jiraqueue', 'Admin shows every change waiting to go into Jira, from every tile: how long, how many tries, Jira\'s answer, and try again or drop', '2026-11-28'),
  f('general', 'jiraqueuebulk', 'Changes waiting for Jira folds away, and several can be ticked to try again or drop together', '2026-11-28'),
  f('psc', 'rowstatus', 'Change a PSC\'s status from the status menu at the top right of its card on the Open page; resolving asks what the issue and the solution were, saved to Symptom and Solution', '2026-11-28'),
  f('psc', 'autoclose', 'PSCs with no activity for two months are closed with a comment (a setting; 0 turns it off)', '2026-11-28'),
  f('psc', 'pruned', 'PSCs deleted in Jira leave the list when it\'s refreshed', '2026-11-28'),
  f('psc', 'condorversion', 'Items sent to Condor Dev go into the next MES release due', '2026-11-28'),
  f('customers', 'quiet', 'Customers with no updates in their Jira project for over two months are outlined in red', '2026-11-28'),
  f('customers', 'primaries', 'Several primary contacts for a customer, each with what they\'re the contact for, such as Invoicing or Site visits', '2026-11-28'),
  f('customers', 'portal', 'Customer portals: a private page for each customer, by a secret link, with their jobs, invoicing milestones as percentages, documents for the customer, PSCs, quotes and contract', '2026-11-28'),
  f('customers', 'portalrequests', 'Customers can raise a PSC or ask for a quote from their portal, with their contact details on the item', '2026-11-28'),
  f('customers', 'portalcondor', 'Customers can raise Condor bugs and questions from their portal, straight into Condor Dev', '2026-11-28'),
  f('customers', 'portalcontracts', 'Every active service contract on the portal, each with its tokens and what used them', '2026-11-28'),
  f('customers', 'portalcontrol', 'Choose what each portal shows, see who has looked and what was sent, and replace or switch off the link', '2026-11-28'),

  // Customer Feedback
  f('custfeedback', 'responses', 'Feedback customers give after a visit: satisfaction, whether their issue was solved, and what they said', '2026-11-22'),
  f('custfeedback', 'followup', 'Follow-ups for poor scores, sales leads and testimonials, with alerts', '2026-11-22'),

  // Stock
  f('stock', 'workorders', 'Work orders from the open Hardware on customer orders, with the parts list read from the Purchase Order item', '2026-11-25'),
  f('stock', 'priority', 'Priority from the job\'s dates, with team-lead overrides and Emergency taking stock from lower-priority jobs', '2026-11-25'),
  f('stock', 'intake', 'Intake: scan what arrives, match it to the expected delivery, and get a suggested shelf', '2026-11-25'),
  f('stock', 'picking', 'Picking by scanning, with bins for screws and the like, and Hardware complete to lock what was used', '2026-11-25'),
  f('stock', 'checks', 'Stock checks: blind counts shared live between everyone counting, with variance and an Excel download', '2026-11-25'),
  f('stock', 'trace', 'Trace any unit\'s full history, and recall a batch to see which jobs and customers it went to', '2026-11-25'),
  f('stock', 'dashboard', 'Dashboard of what needs ordering, deliveries due and stock left on the bench', '2026-11-25'),
  f('stock', 'time', 'Suggested time logs from your stock scans', '2026-11-25'),
  f('stock', 'quoter', 'Stock items imported from Quoter', '2026-11-25'),
  f('stock', 'barcode', 'Shop barcodes looked up to fill in new items', '2026-11-25'),
  f('stock', 'labels', 'Supplier labels read for part numbers, quantity, lot, serial and PO', '2026-11-25'),
  f('stock', 'eachscan', 'Boxed items scanned in one at a time, each with its own label and batch number', '2026-11-25'),
  f('stock', 'racks', 'Add a rack: a location for each shelf, numbered from the bottom, with its height set', '2026-11-28'),
  f('stock', 'labelpdf', 'Labels come as a PDF, a page for each 90 × 40 mm label, to print on the label printer or send on', '2026-11-28'),
  f('stock', 'places', 'Racks and bins in the workshop or the closet, each bin holding one item', '2026-11-28'),
  f('stock', 'fullshelves', 'Shelves marked full when stock is put away, so they aren\'t suggested until something is picked from them', '2026-11-28'),
  f('stock', 'quoterlist', 'Items brought in straight from Quoter\'s item list, and sellable items sent to it, with cost and price changes', '2026-11-28'),
  f('stock', 'deleted', 'Deleting required stock asks why, and deleted lines can be restored from the settings', '2026-11-25'),

  // Performance
  f('performance', 'tile', 'Performance tile for the people named in its settings: each person\'s costs, time split and Velocity, kept by date', '2026-11-28'),
  f('performance', 'units', 'Capacity in Units, site days and 4-hour tokens, yearly and monthly, for each person and department', '2026-11-28'),
  f('performance', 'pricing', 'Cost and quote price per Unit, site day and token, with Sales, Operations and the rewards fund spread over the selling departments', '2026-11-28'),
  f('performance', 'scores', 'A 0 to 100 score for each department and the business, with UK and Africa side by side', '2026-11-28'),
  f('performance', 'kpis', 'Utilisation, realisation, quote accuracy, margins, cost recovery, win rate, order book cover and debtor days', '2026-11-28'),
  f('performance', 'fund', 'XP rewards fund: what it would cost if everyone took the best rewards they could, cash kept apart from time off', '2026-11-28'),
  f('performance', 'outside', 'People who aren\'t in the hub, such as outsourced engineers, can be added to the figures', '2026-11-28'),
  f('performance', 'overtime', 'Unpaid overtime: everyone\'s overtime balance at the end of last week, what it\'s worth, and who it comes from', '2026-11-28'),
  f('performance', 'measures', 'Choose which measures count towards each department\'s score, and how much', '2026-11-28'),
  f('performance', 'development', 'Professional development logged to PMB-24 this financial year, against each person\'s budget', '2026-11-28'),
  f('performance', 'quoted', 'Units quoted against Units logged on finished work, and how much of the overrun was unpaid overtime', '2026-11-28'),
  f('performance', 'live', 'Update to now, for live figures including this month so far', '2026-11-28'),
  f('performance', 'breakdowns', 'Hover over a score or figure to see what makes it up', '2026-11-28'),
  f('performance', 'xpvelocity', 'XP from Velocity: XP rates follow how finished work compares with its quotes, worked out each Monday', '2026-11-28'),
  f('performance', 'peopleaccess', 'Choose who can see each team\'s people and pay; everyone with Performance still sees every team\'s figures', '2026-11-28'),
  f('performance', 'notokensprojecting', 'Tokens are never on Projecting jobs: Projecting has no token price, and an order with tokens on it counts as Service', '2026-11-28'),
  f('performance', 'pfloading', 'Performance shows when it is loading a period or a person, and waits for it to finish before taking another click', '2026-11-28'),
  f('performance', 'workload', 'Workload ahead: hours each department can expect over the next six months from won and likely quotes, against the hours it has planned', '2026-11-28'),
  f('xp', 'xpvelocity', 'Your XP rate this week, from how your finished jobs compared with their quotes', '2026-11-28'),

  // COSHH
  f('coshh', 'assessments', 'An assessment for each substance kept, filed as a PDF laid out like the paper form'),
  f('coshh', 'reviews', 'Yearly reviews, with reminders when they\'re due'),
  f('coshh', 'pictures', 'Pictures of the containers, taken on the tablet'),

  // Near misses
  f('nearmiss', 'report', 'Report a near miss: when, where, who was involved and what happened'),
  f('nearmiss', 'review', 'Reports read and closed by those who review them, with an email for each new one'),

  // PSC
  f('psc', 'list', 'Every support request from the PSC board and customer projects, with the customer\'s contract tier'),
  f('psc', 'triage', 'Triage, pick up and work items, with response and resolution times against the contract'),
  f('psc', 'condor', 'Send an item to the Condor team as an MES bug'),
  f('psc', 'involve', 'Involve someone from the other country on an item'),

  // Service contracts
  f('contracts', 'list', 'Each customer\'s service contract: status, tier, visits done and tokens'),
  f('contracts', 'tracking', 'Contracts moved on automatically as dates arrive, with alerts'),
  f('contracts', 'insights', 'Insights across every contract'),
  f('contracts', 'builder', 'Contract builder: new contracts and renewals priced as Quoter prices them, with what to enter in Quoter', '2026-11-28'),
  f('contracts', 'quoterletter', 'Make it in Quoter: the tier comparison and chosen configuration, equipment, weighers and schedule at the front, item descriptions with their pictures, the invoicing schedule in its own section, and Quoter\'s quote number picked up by itself', '2026-11-28'),
  f('quotes', 'quotersections', 'Send to Quoter puts the lines in Quoter in a section for each part of the quote, at the hub\'s prices, with the Business Case and Delivery Process in the cover letter', '2026-11-28'),
  f('quotes', 'quoterremake', 'Developers can make a quote or contract quote again in Quoter, for testing and fixing', '2026-11-28'),
  f('quotes', 'quoterside', 'The quote builder shows its pricing and Send to Quoter at the side, as the Contract builder does', '2026-11-28'),
  f('psc', 'condorbugrequest', 'Sending a PSC to Condor Dev asks whether it\'s a Bug or a Request: a Request goes to MES as a Service Request', '2026-11-28'),
  f('quotes', 'quotecategories', 'Categories can be added to or taken off a quote after it\'s made', '2026-11-28'),
  f('quotes', 'expectedtasks', 'Quick tasks list pending quotes with no expected order month: each team lead sees their team\'s, the sales team sees both, and a guessed team can be set there', '2026-11-28'),
  f('quotes', 'monthreasons', 'Changing a quote\'s expected order month asks for the reason, and each quote shows its changes and reasons', '2026-11-28'),
  f('quotes', 'cashflowsheet', 'UK quotes are kept up to date on the Quoted Orders tab of the cash flow spreadsheet', '2026-11-28'),
  f('quotes', 'sheetimport', 'Loading the old quote status spreadsheet (Excel or CSV) fills in expected months and brings in its notes', '2026-11-28'),
  f('condor', 'everyone', 'Condor is open to everyone: the Condor team get their own view, and everyone else Condor customers\' versions and products', '2026-11-28'),
  f('condor', 'customers', 'A Customers tab: which version each customer is on and has been on, how it\'s hosted, and the Condor products they have', '2026-11-28'),
  f('condor', 'productsdoc', 'Download any customer\'s Condor Products document, with their column filled in', '2026-11-28'),
  f('condor', 'versionsheet', 'Load the Condor versions spreadsheet, and download the customers as Excel', '2026-11-28'),
  f('condor', 'withoutcondor', 'Every other customer is listed too, with how likely they are to take Condor up: Condor quotes mark them Quoted or Ordered', '2026-11-28'),
  f('condor', 'prices', 'Condor customers\' monthly prices, counted in the WIP\'s Recurring, Performance and a Condor tab in Reports', '2026-11-28'),
  f('condor', 'doceditor', 'The Condor Products document can be changed in the tile: its products table, text, lists, tables, pictures and sections', '2026-11-28'),
  f('condor', 'richtext', 'The Products document\'s text can be made bold, italic or underlined, and given a colour and size', '2026-11-28'),
  f('condor', 'orderedmoves', 'Setting a customer to Ordered moves them into Customers with Condor', '2026-11-28'),
  f('wip', 'euros', 'Euros: quotes, orders, contracts and Condor prices in euros count in pounds at one rate set in WIP settings, and show in euros beside it', '2026-11-28'),
  f('wip', 'recmonth', 'The Recurring tab can look back at earlier months, and shows the value expected in the month', '2026-11-28'),
  f('jobs', 'history', 'A History tab: the jobs that made progress in any period (progress changed, time logged or a category finished), by team, with their progress, hours, who did them, a link to Jira and their Google Drive folder', '2026-11-28'),
  f('jobs', 'history-drive', 'Team leads, management and admins can add or change a job\'s Google Drive link from the History tab', '2026-11-28'),
  f('jobs', 'subassign', 'Give each sub-task to someone (or no one) from its row, and rows shade in turn so they\'re easy to follow across', '2026-11-28'),
  f('quotes', 'notinquoter', 'Quotes not found in Quoter are kept apart from the list and figures, in their own list that can be shown and hidden', '2026-11-28'),
  f('quotes', 'jirafollow', 'Quote items in Jira follow Quoter: Quote Sent once the quote is sent, then Quote Accepted, Rejected or Expired', '2026-11-28'),
  f('xp', 'compact', 'A Compact display (Account and settings): the home page and everyday tiles as tight rows like a spreadsheet, moving down a column with Enter', '2026-11-28'),
  f('quotes', 'settingslists', 'The checklists, item options and supplier websites in quote settings are lists with Edit and Delete on each entry', '2026-11-28'),
  f('general', 'widescreen', 'The hub fills the whole screen on computers and tablets, and fits phones without scrolling sideways: wide tables become a card per row', '2026-11-28'),
  f('stock', 'workshopstation', 'The workshop PC, signed in as the tablet account, is a Workshop station: a board of what\'s due, ready to pick, running low and moved today, with a scan box for any code', '2026-11-28'),
  f('stock', 'printqueue', 'Labels print on the workshop label printer from any phone, tablet or computer while the workshop station is on, and come as a PDF when it isn\'t', '2026-11-28'),
  f('stock', 'camerabox', 'The camera reads only the barcode lined up in its box, when you tap', '2026-11-28'),
  f('stock', 'labelfirst', 'Taking stock in prints its labels first: stick them on, scan one, then say where it\'s going', '2026-11-28'),
  f('stock', 'scanout', 'Scan out: one button for everything going out, for any job (added to its list if it isn\'t on it) or for our own use', '2026-11-28'),
  f('stock', 'stationstock', 'Scan anything on the workshop station: it asks who (or if it\'s still them), then in or out', '2026-11-28'),
  f('stock', 'twobin', 'Two-bin items get a label with their own barcode for each bin', '2026-11-28'),
  f('stock', 'itemsearch', 'Search the items in Stock settings', '2026-11-28'),
  f('stock', 'learnedlead', 'Days to arrive worked out from past deliveries, and costs and prices only shown to managers', '2026-11-28'),
  f('stock', 'walkthrough', 'A walkthrough of Stock with example jobs and stock: a work order, taking a delivery in and labelling it, putting it away and scanning it out', '2026-11-28'),
  f('stock', 'boxqty', 'By-quantity stock has one label on its box: scan it and say how many you\'re taking out. New items are one at a time unless chosen otherwise', '2026-11-28'),
  f('general', 'guides', 'Guides for WIP, Performance, IMS, Training, Near misses, Invoicing, Customers, Customer feedback, COSHH, Capacity, Feedback and What\'s new, from the ? at the top', '2026-11-28'),
  f('stock', 'scanlocation', 'The location stock goes into is scanned from its label, with suggestions of where to put it', '2026-11-28'),
  f('stock', 'autoenter', 'Barcode scanners that don\'t send Enter work without pressing it', '2026-11-28'),
  f('stock', 'fixnewitem', 'Put right an item you\'ve just made, such as its kind, before any of it\'s taken in', '2026-11-28'),
  f('stock', 'lists', 'Supplier, manufacturer and category lists that narrow as you type, with new ones added to them', '2026-11-28'),
  f('stock', 'labelnudge', 'Line labels up on the printer: move the print and change its size, checked with a framed test label', '2026-11-28'),
  f('stock', 'labelsize', 'The label size is set in Stock settings, 44 × 97 mm to start with for the WAGO printer\'s labels, with a test label button', '2026-11-28'),
  f('contracts', 'setupfollow', 'The settings show each contract set up from Quoter step by step, in progress, delayed or with an error, with retry, a check in Jira and putting right by hand', '2026-11-28'),
  f('contracts', 'setupcounts', 'A contract\'s tokens and visits are taken from the accepted quote, and the Order Acknowledgement goes on the first invoice', '2026-11-28'),
  f('contracts', 'settleoverdraft', 'Overdraft tokens are swapped for a token free on another of the customer\'s active contracts, or one they\'ve been moved to, and removed', '2026-11-28'),
  f('contracts', 'borrowtokens', 'A customer with more than one active contract uses a token free on another of theirs before any overdraft token is made', '2026-11-28'),
  f('contracts', 'fromquoter', 'Accepted contract quotes set up in Jira with every invoice, visit and token, the Order Acknowledgement attached', '2026-11-28'),

  // Capacity
  f('capacity', 'who', 'Who has what on, and who has room'),

  // IMS
  f('ims', 'items', 'The ten IMS projects and the main board as one list, with each item shown once across areas'),
  f('ims', 'stats', 'Statistics for each area'),
  f('ims', 'meetings', 'Meetings, with a gap analysis for each'),
  f('ims', 'gaps', 'Gap analysis: skills needed, people assessed by their line manager, and the actions that follow'),
  f('ims', 'mediacopy', 'Descriptions with pictures or files are kept in step, with a note on each copy saying which issue they\'re on', '2026-11-28'),
  f('ims', 'suggestpriority', 'Priority isn\'t kept in step with Suggestions; copies move through Admin when there\'s no step straight to a status; someone Jira won\'t assign is left off that copy without retrying', '2026-11-28'),
  f('psc', 'waitingsettings', 'Changes Jira hasn\'t taken yet are at the foot of the PSC settings; moves with no step go through Admin; "cannot be assigned" stops at once', '2026-11-28'),
  f('ims', 'marketing', 'Marketing work kept out of the statistics, with its own counts when looking at Marketing', '2026-11-24'),

  // Training & Policy
  f('training', 'matrix', 'The training matrix: each person\'s courses, when they\'re due again, and evidence'),
  f('training', 'toolbox', 'Tool box talks: coming up, to acknowledge and held'),
  f('training', 'policies', 'Policies to read and acknowledge'),

  // WIP
  f('wip', 'orders', 'Every order\'s value, progress and contract income, UK and South Africa'),
  f('wip', 'auto', 'Orders moved on automatically as their work progresses'),
  f('wip', 'workbook', 'Download the WIP as a workbook'),
  f('wip', 'workvsinvoiced', 'Work vs Invoiced and Work vs Paid: the value of work done (from non admin progress) against what\'s been invoiced and paid', '2026-11-28'),
  f('wip', 'counted', 'Parked orders (On Hold, Snagging, Awaiting Payment, Documentation Check, Backlog) only count in a month something happened on them, with the rest shown on their own', '2026-11-28'),
  f('wip', 'periods', 'The Summary by month, quarter, financial year or any run of months, showing what happened in that time', '2026-11-28'),
  f('wip', 'tapfigures', 'Tap any WIP figure for the orders behind it, each with its progress, invoiced and paid, and the dates of its invoices', '2026-11-28'),
  f('wip', 'divisionswitch', 'The WIP Summary and Overview figures for both divisions, or Projects or Service alone', '2026-11-28'),
  f('wip', 'yeartab', 'The year\'s workbook has a tab with every order over the whole year, and a tab of each month\'s Work vs Invoiced', '2026-11-28'),

  // Invoicing
  f('invoicing', 'board', 'Every invoice on the orders: overdue, due, waiting and paid, with payments expected'),
  f('invoicing', 'update', 'Set target ends, mark invoices sent or paid, and change due dates in Jira'),

  // 8x8 calls
  f('calls', 'fetch', 'Your calls from 8x8, day by day'),
  f('calls', 'log', 'Log a call to a job or PSC, or raise a new PSC from it'),

  // IT support
  f('it', 'request', 'Report a problem or ask for kit, raised in the IT service desk in your name'),

  // Requests
  f('requests', 'ask', 'Ask for a new tile or a change, or report something that isn\'t working'),
  f('requests', 'status', 'See your requests and their status'),
  f('requests', 'messages', 'Message the developers on a request, and get their replies, whatever its status', '2026-11-24'),

  // Feedback
  f('feedback', 'anonymous', 'Share feedback or an idea anonymously'),
  f('feedback', 'votes', 'Vote on posted feedback'),
  f('feedback', 'replies', 'Replies from management, without anyone knowing who wrote it'),

  // Vehicles
  f('vehicles', 'booking', 'Book a vehicle by the hour'),
  f('vehicles', 'check', 'The walkaround check, with faults reported and unsafe vehicles taken off the road'),
  f('vehicles', 'reminders', 'Reminders for MOT, insurance, tax and service dates'),

  // Employee of the Quarter
  f('eotq', 'nominate', 'Nominate someone who has gone above and beyond'),
  f('eotq', 'results', 'Results and the winner chosen by management, with medals on profiles'),

  // XP shop
  f('shop', 'demo', 'Rewards for levels, as a demonstration with nothing spent'),

  // Company chart
  f('org', 'chart', 'The company chart drawn from the employee list, with pictures and emergency badges'),
  f('org', 'download', 'Download the chart as an image'),
  f('org', 'versions', 'Chart versions issued for the IMS'),

  // Reports
  f('reports', 'overtime', 'The Effort report shows each person\'s overtime balance as it stands today, the same as on their My time', '2026-11-28'),
  f('reports', 'effortdays', 'The Effort report shows a week day by day: each person\'s days as bars made of their time logs, like My time', '2026-11-28'),
  f('reports', 'weekly', 'Hours, XP, worklogs and days logged per person per week'),

  // Admin
  f('admin', 'employees', 'Employees: details, roles, teams, pictures and badges'),
  f('admin', 'access', 'Who can use what: every tile and permission by role and team'),
  f('admin', 'audit', 'An audit log of changes made by hand'),
  f('admin', 'usage', 'How often each tile is used'),
  f('admin', 'xprates', 'XP rates on Jira items'),
  f('admin', 'viewas', 'View the hub as someone else'),
  f('admin', 'archive', 'The monthly archive in Jira: on the 1st, finished quotes, service requests, PSCs and orders move under their archive items, which go back into the archive', '2026-11-28'),
  f('admin', 'retired', 'Projects deleted or archived in Jira are left out of the whole hub, and any other project can be left out from Admin', '2026-11-28'),
  f('customers', 'portaldocs', 'Customer portals have a Documentation tab: each job in progress or finished in the last year, with its documents for the customer', '2026-11-28'),
  f('customers', 'portalfiles', 'Portal documentation in a customer: every job\'s documents and Jira files, and which show on the portal', '2026-11-28'),
  f('jobs', 'filekinds', 'Files attached in Jira to a category can be given a kind of document; For the customer ones show on the customer\'s portal', '2026-11-28'),
  f('customers', 'docpreview', 'Job documents and files can be previewed in the hub, and renamed for the customer portal', '2026-11-28'),
  f('jobs', 'filekinds2', 'Order Acknowledgement and Invoice are kinds of document for files attached in Jira', '2026-11-28'),
  f('jobs', 'fileonlytypes', 'New kinds of job document can be attached-files-only, and a document\'s group is picked from those there are or typed new', '2026-11-28'),
  f('jobs', 'doclearn', 'The kinds given to job files teach the hub where each kind of document is found: shown in the Jobs settings, and suggested for files with none', '2026-11-28'),
  f('jobs', 'orders', 'Accepted quotes from Quoter are set up as orders in Jira by the hub, in place of the Zaps, with a test run and a preview in the Jobs settings', '2026-11-28'),
  f('general', 'qtdifficulty', 'Quick tasks list open jobs with no difficulty rating for their team\'s lead (Service, or Projecting with Condor), scored and saved there', '2026-11-28'),
  f('quotes', 'qcfglists', 'The quote builder settings in Quote settings are lists with Edit, Delete and Add on each count, condition and kind of visit, with short names made automatically', '2026-11-28'),
  f('quotes', 'qcreation', 'The Quoter settings card is now Quote Creation, second in Quote settings, with each of its sections folding away', '2026-11-28'),
  f('contracts', 'cbpast', 'Equipment and weighers in the Contract builder suggest what was entered on earlier contracts, the customer\'s own first, and fill in a known location, size or amplifier', '2026-11-28'),
  f('contracts', 'csresolve', 'Contracts set up from Quoter can be marked Resolved, taking them off the list (and the Contract builder and Jira queue) once put right by hand', '2026-11-28'),
  f('contracts', 'cbadmins', 'Hub admins and the Service contracts tile\'s admins can be chosen for any item in Prices and people, for the UK or South Africa', '2026-11-28'),
  f('jobs', 'nocancelled', 'Cancelled orders, categories and sub-tasks, and categories deleted in Jira, are left out of Quick tasks, the Jobs tile, WIP, invoicing, capacity, the log-time picker and documentation chasing', '2026-11-28'),
  f('psc', 'resolveany', 'Resolved [Promtek] is offered on a ticket\'s status menu from any open status, and the Admin status is offered to Management only, across the hub', '2026-11-28'),
  f('stock', 'hwonly', 'Required stock only takes Hardware lines from an order\'s parts list: sprint allocations, engineer time and other services are left out', '2026-11-28'),
  f('feedback', 'anonreplies', 'Replies in a feedback conversation are anonymous too: everyone shows under a name made up for that conversation, the same each time, admins marked as admins', '2026-11-28'),
  f('psc', 'stamptimes', 'PSC comments and history show the time after the date', '2026-11-28'),
  f('psc', 'notinhand', 'A PSC ticket can be marked Not in hand when a comment didn\'t really look at it, so it shows as New (or Late) again until someone comments, moves it on or picks it up', '2026-11-28'),
  f('time', 'endtime', 'Logging time has an End time under the hours and minutes: it fills in from the start and how long, or type when you finished to set how long', '2026-11-28'),
  f('time', 'xpmods', 'Time logs can carry an XP modifier (helping an apprentice, out of hours, a call-out, working while unwell and more): the usual XP comes straight away, and the bonus once a team lead approves it in Quick tasks', '2026-11-28'),
  f('time', 'notworkhours', 'A time log can be kept out of work hours, for overlapping or non-working time: it still counts on the job, but not towards the day, week, overtime or capacity', '2026-11-28'),
  f('time', 'modalerts', 'Choosing an XP modifier tells your team lead, to review it; for working while unwell or going through a difficult time, they\'re asked to check in with you too', '2026-11-28'),
  f('feedback', 'showname', 'Admins replying to feedback can tick Show my name, so that reply shows who they are, for approval or guidance; their other replies stay anonymous', '2026-11-28'),
  f('customers', 'handover', 'Each customer has a Handover tab: the handover sections from Confluence as rich text (headings, colour, lists, tables and pictures), saved as you type, beside what the hub already knows about them', '2026-11-28'),
  f('customers', 'handoverprogress', 'Customer cards show how much of the handover is filled in, and flag one nobody has updated in six months', '2026-11-28'),
  f('customers', 'sitemiles', 'The Handover tab works out the distance by road from the office to each of the customer\'s sites', '2026-11-28'),
  f('condor', 'psctriage', 'PSCs sent to Condor wait in the Condor tile\'s PSC tab for the Condor team to add to MES or send back to the service team with a reason, which shows on the PSC', '2026-11-28'),
  f('psc', 'condortriage', 'Sending a PSC to Condor now goes to the Condor team to decide on, with an optional note for them; one they send back returns here marked Not for MES, with their reason', '2026-11-28'),
  f('condor', 'triagecarry', 'Triage for a release also brings up tickets an earlier release hasn\'t finished, labelled with the release they came from', '2026-11-28'),
  f('condor', 'rnsections', 'Release notes preview sections can be edited: rename the heading, add an introduction, change the heading over the one-line changes, reorder the notes and move the section up or down', '2026-11-28'),
  f('condor', 'rnreleased', 'A release can be marked as released in Jira from the Release notes tab, with the option to move its unfinished tickets to another release', '2026-11-28'),
  f('condor', 'rnkeys', 'Each note in the release notes preview shows its MES ticket as a link; the PDF and help-page downloads leave them out', '2026-11-28'),
  f('condor', 'rndate', 'The Expected Release Date at the top of the release notes can be removed for a release, and shown again', '2026-11-28'),
  f('condor', 'midcurrent', 'Mid-release review is only offered for the release under way, the unreleased one due soonest', '2026-11-28'),
  f('capacity', 'capdrill', 'The figures at the top of Capacity open the list of what they count, and each team has a six-week timeline of booked and free time from open work and its estimates', '2026-11-28'),
];
