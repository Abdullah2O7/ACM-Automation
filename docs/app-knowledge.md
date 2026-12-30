# ACM Application Knowledge

Key technical and domain knowledge about **ACM — نظام الأرشيف والمراسلات** (`https://test-acm.3segypt.com/`).

---

## 1. Architecture & Frontend
- **SPA Framework:** Modern React/Vite application rendered into `<div id="root"></div>`.
- **Direction & Language:** Default language is Arabic (`ar`) with Right-to-Left (`rtl`) layout.
- **Language Switch:** Controlled via UI; stores `acm.lang` in `localStorage` (`ar` / `en`).
- **Theme:** Supports dark/light mode via `acm.theme` in `localStorage`.
- **Menu:** the register's module (/secretary/register) is called 'المخاطبات الرسمية' in the menu since December 2026 (it was 'الصادر و الوارد'; older comments and sheet texts still use the old name). The operational links are 'البريد الداخلي', 'المخاطبات الرسمية', 'الأرشيف', 'المهام'.
- **Register form (December 2026):** 'تاريخ المراسلة' opens filled with today and the time; 'المجلد' (الأرشيف) is mandatory with its own message "اختر مجلدًا قبل التسجيل."; 'موجه إلى', 'الموضوع' and 'النص' show "هذا الحقل مطلوب.". The tests archive into the kept folder 'أرشيف بنموذج اختياري', linked to 'قالب أرشفة بحقل اختياري' (one optional field), because a folder without a template is no longer offered.
- **Reports (December 2026):** the filter of 'مؤشرات الأداء' is 'الجهات' (#report-unit, 'كل الجهات المتاحة لك' + every entity, searchable), it was 'الوحدة'; the period opens filled with the last 30 days.

## 2. Authentication & Security
- Standard web session / token-based authentication.
- Newly created users have OTP disabled by default when created by the admin.
- "Must change password" flag triggers forced password reset upon first login.
- Inactive / deactivated users are immediately blocked from logging in.

## 3. Data Entities
- **Hierarchy:** Main Entity (e.g., "النادي الأهلي") -> Sub-entities (e.g., "إدارة الكرة", "إدارة العضويات", "الإدارة المالية") -> Persons with unique emails.
- **External Entities:** Dedicated entity type for external parties (e.g., "الاتحاد المصري لكرة القدم").
- **Auto Reference Number Formats:**
  - Incoming Correspondence: `YYYY/N/I` (e.g. `2026/1/I`)
  - Outgoing Correspondence: `YYYY/N/O` (e.g. `2026/1/O`)
  - Archive References: `YYYY/N/A` (e.g. `2026/1/A`)

## 4. Archive & Indexing Templates
- Archive Folders: Nested hierarchies with live document count badges.
- Indexing Templates: Can be bound to specific archive folders.
- Index Fields: Supports Text, Number, Date, List (dropdown), and Boolean (نعم/لا) with mandatory and optional enforcement.

## 5. Test Data Lifecycle
- Test data has real Arabic names of Hawar Sports Club with the case number at the end ('نادي الحوار الرياضي /17'); user
  names and e-mails are Latin ('hawar-karim-hassan-17'). Until 2026-12-07 it was prefixed `auto-test-<runId>-` (leftovers
  with that prefix may still exist; folders and entities that documents point at cannot be deleted).
- Clean up test records after test suite completion to maintain pristine system state.

## 6. Learned on the live portal (2026-11-16, ACM-01 / ACM-06)

### Sign-in and session
- API sign-in: `POST /api/acm/auth/login {userName, password}` → `{status:'Ok', value:{token, tokenType:'Bearer', expiresAt (1 h), requiresTwoFactor}}`.
  Every API answer is wrapped `{status:'Ok', value}` or `{status:'<Error>', errorMessage}`.
- The portal keeps the token in **`sessionStorage['acm.accessToken']`** (localStorage only holds `acm.lang`, `acm.theme`), so
  Playwright's storageState does not keep a sign-in. The suite fetches a token and writes it into the tab
  (`src/fixtures/session.ts`), and keeps an `.env` account's token in `runtime/acm-session/` until 10 min before expiry.
- **Sign-ins are rate-limited per account**: too many → `429 "Too many attempts. Wait before trying again."`. Sign in as rarely as
  possible (shared admin account!); the API client waits and retries on 429.
- Wrong password: `401`, alert (role=alert) "اسم المستخدم أو كلمة المرور غير صحيحة." (EN "The username or password is incorrect.").
- With no language chosen, the portal follows the **browser's** language (runs use en-US) - the suite sets `acm.lang=ar` once per tab.
  Language button: aria-label "تغيير اللغة" / "Change language", text "English" / "العربية"; `<html dir lang>` switch rtl/ar ↔ ltr/en.
- Header account button (aria-label "الحساب"): initials, **full name and user name - no role**. Menu: "تغيير كلمة المرور", "تسجيل الخروج".
- Logging out lands on /login; every route then redirects to `/login?returnTo=...`.

### Users (الإدارة > المستخدمون)
- "مستخدم جديد": person picker (#user-person, fills full name and e-mail), #user-name, #user-department, role template
  (#user-template), copy-from, OTP switch, expiry. No password field: on create the portal shows a **temporary password**
  dialog, and the user is flagged **"يجب تغيير كلمة المرور"**.
- API: `POST /api/acm/users {addressBookEntryId, userName, fullName, email, departmentId}` → `{appUserId, temporaryPassword,
  twoFactorEnabled:true}`; the UI then sends `PUT /users/{id}/security {twoFactorEnabled:false}` and
  `POST /users/{id}/access/apply-template {userRoleTemplateId, mode:'Replace'}`. A role is a set of permissions applied to the
  user, not a stored "role" of the user.
- First sign-in with the temporary password: no token (401 `PasswordChangeRequired`); the form shows "كلمة المرور المؤقتة
  صحيحة. اختر كلمة مرور خاصة بك قبل تسجيل الدخول." and a link "اختر كلمة مرور جديدة" → /login/password (#firstUseUserName,
  #firstUseCurrentPassword, #firstUseNewPassword, #firstUseConfirmPassword, "حفظ كلمة المرور وتسجيل الدخول") →
  `POST /api/acm/auth/password/first-use` → dashboard, **no OTP asked**.
- Password policy (`GET /api/acm/auth/password-policy`): 6+ characters, upper and lower case Latin, a digit, a symbol.
- "إيقاف وإزالة من القوائم" = `DELETE /api/acm/users/{id}`: closes the account and hides it; history is kept.
- Role templates: `GET/POST /api/acm/users/role-templates`, `DELETE .../{id}`; list shows code, name, permissions count, مفعّل/معطّل.
- **Permission catalogue (December 2026 build, checked 2026-12-06):** `GET /api/acm/users/access-catalogue` offers **35**
  permissions in 10 groups: mailbox (view, create, delete), register (view, create, delete), archive (view, move, create,
  delete, cabinets:managepermissions), templates (view, create, update, delete), tasks (view, viewall, create, update,
  delete), addressbook (view, create, update, delete), lookups (view, manage), reports (view, incoming, outgoing,
  operatingratio, managerkpi), settings (view, manage), users (view, manage). **No `correspondence:*` permission** (and no
  register list, cabinets:view/create/..., archive:search, tasks:act, reports:coversheet/documenttracking/useractivity,
  users:managescopes/manageall/grantroot, search, audit or notification permission), although the portal's code still names
  them. A role template POSTed with a code outside the catalogue is **saved without it** (no error); the server adds
  `mailbox:actions-explicit` / `register:actions-explicit` by itself. `/auth/me` gives a user's effective permissions
  (`register:view` brings the 7 register lists and `correspondence:view`). v11's TC108 (correspondence permissions) is not
  applicable for that reason (user decision 2026-12-06); the other permission cases name codes outside the catalogue too.
- **Report permissions (catalogue labels, 2026-12-14):** 'reports:view' = «كل التقارير» (every report, not just the page),
  'reports:incoming' = «سجل الوارد», 'reports:outgoing' = «سجل الصادر», 'reports:operatingratio' = «معدل التشغيل»,
  'reports:managerkpi' = «مؤشرات الأداء», 'reports:managerkpiunits' = «اختيار الجهات في مؤشرات الأداء». A user with
  «كل التقارير» may export every report, so a report case's user without the report permission must not have it either.
- New-user dialog (December 2026 build): the picker is 'شخص أو جهة داخلية في الجهات' (a person or an internal entity) and
  there is a new 'نسخ صلاحيات من'. The 'جهة جديدة' form requires 'البريد الإلكتروني' for an entity.
- (ACM-05, 2026-11-16) List cells carry `data-column="userName|fullName|email|state"`; status texts are **'مُفعّل' / 'غير مُفعّل'**
  (with a damma). Search box → `GET /users?Keyword=...`. Status filter 'حالة الحساب': المفعّل وغير المفعّل / المفعّل فقط /
  غير المفعّل فقط (`IsActive=false`) / الحسابات المُزالة. **Seen: 'المفعّل وغير المفعّل' (no IsActive sent) did NOT list a
  deactivated user** - suspected bug, checked by ACM-05-05.
- Person picker offers only persons with no user yet; role picker offers only enabled templates (a disabled one is hidden).
  OTP switch `#user-two-factor` is off by default, even when the person has an e-mail.
- Clicking a row opens `?user=<id>`: 'إيقاف' / 'تفعيل' ask to confirm (optional reason) → `PUT /users/{id}/status
  {isActive, reason}`, toast "تم إيقاف الحساب". The user's page does not show the person's entity.
- 'إعادة تعيين كلمة المرور' (user page) asks to confirm, then `POST /users/{id}/password/reset` -> {appUserId, deliveredTo,
  temporaryPassword}; the next first sign-in (`POST /auth/password/first-use`) sets the user's own password. With OTP on, that
  call answers {requiresTwoFactor:true, challengeToken} and the new password is NOT saved: turn OTP off first
  (`PUT /users/{id}/security {twoFactorEnabled:false, expiresAt:null}`). 2026-12-09: the person asked that every automation
  user (hawar.sara/karim/mona and the 16 leftover hawar-<key>-<N> users) gets the one password they chose; it is in
  runtime/guide-users.json (git-ignored), never in a shared file.

### Address book (الجهات)
- `POST /api/acm/addressbook` entity `{name, addressBookTypeId (1 داخلى, 2 خارجى), parentId?, isPerson:false}` / person
  `{parentId, name, email, isPerson:true}`; `DELETE /api/acm/addressbook/{id}` ("لا يمكن حذف سجل يضم أشخاصًا أو مذكور في مراسلة").
- Search box "ابحث في الجهات والأشخاص…" (checked live 2026-12-13, ACM-02-09..17): filters the tree as you type, on the
  screen (no search call). It matches a **continuous part** of the name (words in another order do not match), the
  e-mail and the code; letter case and spaces around the text are ignored. **The phone is not searched**, and **no Arabic
  spelling is folded**: 'احمد' does not find 'أحمد', 'للاسكواش' not 'للإسكواش', 'المصري' not 'المصرى'. A person is shown
  under its entity and sub-entity. Nothing found: "لا يوجد سجل مطابق لهذا البحث"; emptying the box shows the whole
  tree again (there is no clear button). A node's details: 'الكود', 'البريد الإلكتروني', 'الهاتف', 'الحساب المرتبط', #id.
  'الكود' and 'الهاتف' are saved with `PUT /addressbook/{id}` (the entry as `GET /addressbook/{id}` gives it, plus code/phone).

### Lookups (أكواد النظام)
- Tables: الأقسام = `Department`, الأولوية = `TaskPriority`, نوع الجهة = `AddressBookType`, نوع الوثيقة = `DocumentType`.
- "إضافة" opens a dialog (#lookup-add-code/-ar/-en/-fr, switch مُفعّل); nothing is stored until "حفظ الجدول" →
  "تم الحفظ: 1 إضافة و0 تعديل و0 نقل و0 حذف". Duplicate code: "هذا الرمز مستخدم بالفعل في الجدول." (in the dialog).
- `GET /config/{table}` gives ACTIVE values only; `GET /config/{table}/translations` gives all with ids.
- **A value a record has used can never be deleted** (409 "القيمة مستخدمة فى بيانات قائمة ولا يمكن حذفها" - even after the
  record is purged). Cases that need a used value keep one value of their own (test-data/acm/acm.data.ts `keptLookupValues`).

### Settings (الإعدادات)
- **Changed 2026-12-07:** the intake log 'سجل الاستلام' (#ledger-outcome, #ledger-from ...) is **gone from the screen**
  (its texts are still in the portal's translations and `GET /api/acm/settings/mail-ingestion/messages` still exists, but
  no screen shows it) - ACM-08-11 reads the log from that API (team verdict 2026-12-07). The page is ready when the heading 'استقبال البريد' shows.
- 'ملخص السجل اليومي' (2026-12-07): the summary job runs by itself every few minutes (last run e.g. {state:'Running', at, detail:
  'Published 0 summary(ies) to 4 recipient(s); 2 already sent this run.'}, its time moving on) and sends each summary once per
  run; after 'إرسال الآن' the summary e-mail did reach the test inbox, but a recipient with a system account got **no in-portal
  notification**.
- **Changed 2026-12-07 (users and first sign-in):** the 'مستخدم جديد' dialog asks how to give permissions first
  ('الصلاحيات': مجموعة الصلاحيات / نسخ صلاحيات / إضافة لاحقًا, the last by default); '#user-template' shows after
  'مجموعة الصلاحيات'. Signing in with a temporary password goes straight to /login/password, filled in, saying "تم إنشاء
  حسابك بكلمة مرور مؤقتة. اختر كلمة مرور خاصة بك لإكمال تسجيل الدخول." (before: "كلمة المرور المؤقتة صحيحة...").
  An archived document's page shows a whole number as typed ('25000'; before: '25,000').
- A new receiving mailbox is saved as **"متوقف"** (receiving off); "يستقبل" needs the card's switch "الاستقبال من هذا الصندوق".
  The app password is never shown again: the card says "تم حفظ كلمة مرور التطبيق" and the edit form's field is empty.
  `POST/DELETE /api/acm/settings/mail-ingestion[/{id}]`.
- Logo: wrong type → server 400 "يجب أن يكون الشعار صورة بصيغة PNG أو JPEG أو GIF أو BMP."; over 1 MB → refused in the browser
  "حجم الشعار يتجاوز ١ ميجابايت." (nothing is sent).
- SMTP password: "كلمة المرور محفوظة. اترك الحقل فارغًا للاحتفاظ بها." (saving with it empty keeps it).

### Correspondence
- Draft: `POST /api/acm/correspondence {..., saveAsDraft:true, draftModule:2}` → id; "حذف" is a soft delete (to المحذوفة);
  `DELETE /api/acm/correspondence/{id}/purge` removes it for good.

### Direct archiving and folder access (December 2026 build, read-only audit 2026-12-06, for v11 TC125-TC159)
- 'الأرشيف' > link **"إضافة"** (`/secretary/archive/new`, or `?cabinet=<id>` from a selected folder) opens **"إضافة ملف إلى
  الأرشيف"**: 'إلغاء', 'حفظ'; combobox 'نوع المستند' ("اختر نوع الوثيقة…"); textbox 'تاريخ الوثيقة' (dd/mm/yyyy, **today by
  default**) with a calendar button; 'الموضوع' (حقل مطلوب); combobox 'المجلد' (حقل مطلوب, "اختر مجلدًا…"); 'المحتوى' rich
  editor (toolbars "تنسيق النص" and "الخط واللون": font, size, text colour, highlight); 'ملاحظات'; 'المرفقات' ("اسحب
  الملفات إلى هنا، أو" 'تصفّح ملفاتك', "ملفات PDF والصور وملفات أوفيس بدون حد للحجم", 'رفع'). Empty 'حفظ': alerts
  **"أدخل موضوع الوثيقة."** and **"اختر المجلد الذي يُحفَظ فيه الملف."**. API: `POST /api/acm/archive`,
  `GET /archive/{id}/index-values`, `PUT /archive/{id}/index-values`, `DELETE /archive/{id}`, `POST /archive/search`;
  moving a document: `PUT /correspondence/{id}/cabinet`.
- 'إدارة المجلد' of a selected folder: 'المجلد الرئيسي' (was 'المجلد الأب' until 2026-12), 'المستندات', 'المجلدات الفرعية', combobox 'نموذج الفهرسة', then
  **'صلاحيات الوصول'**: help text "مشاهدة: فتح المجلد ومستنداته. تعديل: أرشفة المستندات فيه وتعديل فهرستها. نقل: نقل
  المستندات منه إلى مجلد آخر، ويتطلب «تعديل» أيضًا. المجلدات الفرعية: تطبيق الصلاحيات على المجلدات التابعة."; with no
  grant: "لم تُمنح صلاحيات هنا. تسري صلاحيات المجلد الأب فقط إذا شملت المجلدات الفرعية."; combobox 'المجموعة أو المستخدم',
  'منح صلاحية' and 'حفظ' (both disabled until something changes). API: `GET/PUT /api/acm/cabinets/{id}/permissions`;
  a grant is `{cabinetId, appUserId, userName, fullName, canRead, canWrite, canView, canCopy, includeSubFolders}` (5 flags
  for the screen's 4 checkboxes - the mapping is not confirmed yet). **Since 2026-12-13 a fifth column, 'عرض/تحميل المرفقات'
  = `canDownload`** (help: "فتح المرفقات ومعاينتها وتنزيلها وطباعتها، ولا تُفتح المرفقات بدونها"). Without it a document page
  shows the attachment's name and size with "لا تملك صلاحية عرض/تحميل المرفقات"; with it 'عرض' (a preview,
  `GET /attachments/{id}/content?stampDocumentNumber=false`) and 'تنزيل' (`...?stampDocumentNumber=true&download=true`, the
  reference number stamped on the file). A PDF the server cannot stamp makes 'تنزيل' answer 500 with nothing shown.
  **Folder grants reach the mail too (seen live 2026-12-15 on letters made through the API; NOT confirmed as a bug - check first whether the user has his own copy, as below):** an incoming letter directed to a
  user and archived in a folder where he has no grant is not shown to him at all ('السجل المطلوب لم يعد موجودًا', GET 404);
  with 'مشاهدة' only he sees it but its attachment is locked ('لا تملك صلاحية عرض/تحميل المرفقات', 403 "لا تملك صلاحية
  «عرض/تحميل المرفقات» على مجلد هذا المستند."). The same letter not archived, and internal mail, are not affected. Internal
  mail's 'تنزيل' with the stamp (`stampDocumentNumber=true`) answers 400 "This attachment cannot be stamped." (no reference).
  **Routing is not affected (checked 2026-12-15 with a fetched mail, #7839):** 'توجيه داخلي' does two things - the record
  itself is archived in the chosen folder, and the route call answers the id of a NEW internal-mail copy (#7840) that goes to
  the recipient's 'البريد الداخلي' ('الوارد'). The recipient opens that copy and its attachment ('عرض', 'تنزيل', 200) with no
  grant on the folder and no archive permission - as the team's rule wants (the person's check: jana, #7809).
  The archived record itself follows the folder's grants (404 without one; a 'مشرف' user, who has cabinets:managepermissions,
  opens it) - that is the archive module. The copy is private internal mail: the admin gets 404 on it. Check the COPY when
  testing what a recipient of a route sees, not the routed record. With
  several recipients EACH one gets its own copy with its own number (checked 2026-12-16: #7849 to 5 users with 5 different
  roles -> copies #7850-#7854, every one opens with 'عرض' and 'تنزيل'); the route call answers only the FIRST copy's number,
  so find a recipient's copy in its own 'الوارد', not by that number. Not checked for a route to an entity (its members).
  **Since 2026-12-13 a folder without an index template takes no documents**: POST /archive answers 400 "لا يمكن الأرشفة في
  هذا المجلد لأنه غير مرتبط بنموذج أرشفة. اختر مجلدًا مرتبطًا بنموذج.", and 'توجيه داخلي' > 'المجلد' lists only folders
  with a template. Attachments travel inside POST /archive: `initialAttachments:[{fileName, contentType, sizeBytes,
  content(base64)}]`; a document's attachments carry `documentAttachmentId`. Grants seen are per user only; the grantee list
  (`GET /users/access-copy-sources`) holds users, no groups.
- 'نوع المستند' offers بريد الكترونى / فاكس / خطاب. The 'المجلد' list shows each folder with its template ("بدون نموذج" when
  none). Choosing a folder with a template adds "حقول الفهرسة — <template>" ("الحقول المعلَّمة بنجمة إلزامية، ولن يُرسَل الطلب
  قبل إدخال قيمها."); fields are named "<label> مطلوب" when mandatory, lists are comboboxes "اختر قيمة". 'حفظ' with a
  mandatory index field empty: alert **"لم تُدخل قيمة في: رقم خطاب الجهة، القيمة المالية، ..."** (nothing sent).
- `POST /api/acm/archive {documentDate, subject, cabinetId, indexValues:[{archiveTemplateFieldId, stringValue|intValue|
  dateValue}], initialAttachments:[]}`. **Bug seen 2026-12-06:** an optional date field left empty is sent as
  `dateValue:""` and the server answers 400 "القيمة غير صحيحة." (target indexValues[n].dateValue), and the screen shows
  nothing - a folder whose template has an optional date cannot be archived into unless that date is filled.
- **Changed 2026-12-06 evening:** attachments are no longer uploaded when added: they travel inside `POST /archive` on
  'حفظ' (the progress bar of each row is only shown and never clears - do not wait for it; with no 'نوع المستند' chosen
  it stays forever, choosing a type hides it). Earlier: attachments uploaded as soon as they were added (one list item each: file name, progress bar "تقدّم رفع الملف <name>", size,
  'إزالة المرفق'). Seen 2026-12-06: an **.exe is refused** ("لا يمكن إرفاق الملفات التنفيذية (.exe) فتم تخطيها: <name>"),
  but a **.zip is accepted** although the screen allows only "ملفات PDF والصور وملفات أوفيس", and its upload **never
  finishes** (stuck at its size; 'إزالة المرفق' does not remove it; the form keeps it when opened again in the same tab).
  A 26 MB PDF was accepted but had not finished uploading after 3 minutes (unconfirmed: the server was slow that night).
- A directly archived document is a **correspondence record**: read it with `GET /correspondence/{id}` (documentNumber
  'YYYY/N/A', body, documentTypeName, cabinetName, attachments) and its index values with `GET /archive/{id}/index-values`;
  `GET /archive/{id}` is not an API (it answers the web page). `DELETE /archive/{id}` leaves the record: remove a test
  document with `DELETE /correspondence/{id}` then `/purge` (AcmApi.deleteArchivedDocument does both).
- About 73 folders exist, many of them leftovers `auto-test-<runId>-أرشيف ...` of earlier runs (the server keeps a folder
  that has held a document).
- Requests found in the portal's own code (2026-12-06, ACM-03-05..23): **move** a document = `PUT /correspondence/{id}/cabinet
  {targetCabinetId}`; **edit index data** = file it again: `POST /correspondence/{id}/archive {cabinetId, archiveTemplateId,
  indexValues}` (there is no PUT on `/archive/{id}/index-values`). In a folder **without a template** this answers 400
  "يجب إدخال البيانات." even for the admin - there is no index data to edit. **List** index values are sent as
  `stringValue: <option text>` (a `lookupId` with the option id answers "إحدى قيم الفهرسة ليست من الخيارات المحددة...").
  The template detail is `GET /templates/{id}?language=ar` (fields: archiveTemplateFieldId, templateFieldDataTypeId,
  isRequired, options[{templateFieldOptionId, value}]).
- 'صلاحيات الوصول' > 'المجموعة أو المستخدم' offers **users only** (each option: full name, then user name on a second line):
  there are no groups, so TC152 (ACM-03-16, a grant to a group) fails.
- Kept folders of the access cases: 'أرشيف الصلاحيات (دائم)' with 'أرشيف صلاحيات الكرة (دائم)' and
  'أرشيف صلاحيات المالية (دائم)' (no template); the kept 'أرشيف إدارة الكرة (دائم)' (template 425 'قالب أرشفة مراسلات نادي
  الحوار الرياضي (دائم)', 5 mandatory fields) for index edits; 'أرشيف بدون نموذج (دائم)' (id 779) and a second one made by two
  parallel runs, 'أرشيف بدون نموذج - نسخة ثانية (دائم)' (780). Renamed from 'auto-test-kept-...' on 2026-12-07 with
  `PUT /cabinets/{id} {name:{ar,en}, archiveTemplateId, isPublicArchive}` and `PUT /templates/{id} {name:{ar,en}}`; a
  name another folder of the same parent already has answers 409 "يوجد عنصر بنفس الاسم بالفعل."
- Clean-up of 2026-12-07 (all `auto-test-` leftovers): users 7 of 7 removed; folders 4 of 52, archive templates 0 of 24,
  address book 30 of 348 - the rest are still pointed at by documents (the server keeps a folder or template that held a
  document, and an entry named in a correspondence other users keep).
- Renamed 2026-12-09 (the person asked): every `auto-test-` address book entry (318), archive folder (48) and template (24)
  left on the server now has a real Arabic sports-club name (clubs, youth centres, academies, federations, people; folders
  'أرشيف نشاط <لعبة> 2026' with its 'قالب أرشفة مراسلات نشاط <لعبة>'). An entry is renamed with `PUT /addressbook/{id}
  {addressBookEntryId, parentId, name, email, addressBookTypeId, isManager, isPerson}` (answers 200; parent, type and
  children are kept). The 115 persons' e-mails became firstname.lastname@example.com (same PUT); 'QA auto-test explorer'
  (520) became 'أحمد مختار'. Their linked users keep their 'auto-test-' names: all 115 are closed (deleted) and
  `PUT /users/{id}` answers 404 'لم يتم العثور على المستخدم.' for a closed user.
- **Bug (reproduced 2026-12-09):** a folder that has EVER held a document can never be deleted. A new empty folder is deleted
  (DELETE /cabinets/{id} 200); a folder whose only document is removed - DELETE /archive/{id}, then DELETE
  /correspondence/{id}, then /purge (GET answers 404, the tree's documentCount is 0) - still answers 400 'لا يمكن حذف المجلد
  لاحتوائه على مجلدات فرعية أو مستندات.' The server's check counts removed documents too. Proof folder: 845 'تجربة حذف مجلد
  بعد مستند /1'. This is why 48 empty former test folders stay.
- 'التقارير' (December 2026): four reports only - 'سجل الوارد', 'سجل الصادر', 'معدل التشغيل', 'مؤشرات الأداء' (no longer
  'تتبّع مسار المستند' or 'نشاط المستخدم'); 'معاينة' shows the PDF in a region 'معاينة التقرير' under the form (with its own
  'تنزيل' and 'إغلاق'). Files: daily-incoming / daily-outgoing / operating-ratio / manager-kpi-<from YYYYMMDD>.pdf|xlsx|docx.
  The Excel of a register report: row 1 'الفترة', row 2 'عدد المستندات', row 4 the header (م, رقم المستند, تاريخ المستند,
  تاريخ الفهرسة, نوع المستند, المرسل, الموضوع), then one row per record (the period is the indexing date).
- Role templates: the server stores two hidden permissions with every template, `mailbox:actions-explicit` and
  `register:actions-explicit`; the dialog never shows them. The dialog lists 35 permissions (see the catalogue above),
  so TC124 (ACM-05-95, the sheet's 80 permissions in 13 groups) fails on the counts; saving and reopening work.
- 'نادى الحوار' (TC157, ACM-03-21) had 35 documents on 2026-12-06 (the sheet says 34); the details match the tree.

### Correspondence, tasks, archive, reports (explored 2026-11-16 for ACM-07..15)
- Register form `/secretary/register/new`: #directionId (وارد/صادر/تعميمات), #typeId (بريد الكترونى=1, فاكس=2, خطاب=3), #date,
  #correspondent (label 'الجهة المستقبِلة', becomes **'الجهة المرسِلة'** with 'وارد'), #subject, #body (rich editor), #notes,
  'وضع علامة سرّي', file input. 'إرسال' → `POST /correspondence {documentDirectionId, documentTypeId, documentDate, subject, body,
  bodyText, isSecure, inboxMode:true, saveAsDraft:false, draftModule:2, recipients:[{name, addressBookEntryId}]}` → id; toast
  "تم تسجيل المراسلة #id"; the record opens at `?focus=id` and shows the reference (e.g. 2026/79/I) instead of #id.
- Internal mail: `/correspondence/mailbox` (search, 'غير المقروءة فقط', #mailbox-date-from/-to), compose `/correspondence/compose`
  (recipients #to). Folders are reached through the 'البحث في كل السجلات' palette ('البريد الداخلي · المسودات', ...).
  Its folders (palette, 2026-12-14): 'الرسائل الواردة', 'الرسائل المرسلة' (was 'الرسائل الصادرة'; the sheets keep the old
  name), 'المسودات', 'المحذوفات'.
- Reply / reply all / forward in internal mail (seen live 2026-12-14): each opens a new draft at /correspondence/compose/<id>
  that quotes the original ('التاريخ : …', 'من : …', 'إلى : …', 'نسخة الى : …', 'الموضوع : …' and its text). 'رد': 'إلى' = the
  sender, subject 'رد : <subject>'. 'رد على الجميع': 'إلى' = the sender, the other recipients in 'نسخة' (#cc), the replier left
  out. 'إعادة إرسال' is the forward: subject 'اعادة ارسال : <subject>', the attachments kept, but 'إلى' comes filled with the
  original sender (bug, ACM-10-09). There is no button named 'تحويل' or 'إعادة توجيه'.
- Opened record: 'رد', 'رد على الجميع', 'إعادة إرسال', 'طباعة الملصق', 'حذف', 'مهمة جديدة'. Unclassified (Triage) record:
  #classify-type-<id>, 'قبول في الوارد', 'توجيه داخلي'. 'تصفية' is a dialog of radio buttons + #filter-date-from/-to.
- Tasks dialog: #task-form-name/-description/-priority/-percent/-executer/-start/-due/-reminder, 'إنشاء'. Out of office:
  'النائب', #out-of-office-start/-end. Priorities: قليل الاهمية, متوسط الاهمية, ...
- Archive: tabs المستندات / بحث متقدم (#archive-advanced-text, #archive-advanced-cabinet, -from/-to) / إدارة المجلد. Template
  field data types are only **نص(1), كود(2), تاريخ(3), رقم صحيح(4), رقم عشري(5)** with an `options` list - no list or yes/no
  type of their own. A folder (cabinet) carries its template. **No archive action was found on a record's page.**
- Reports: #report-picker, #format-picker, #report-from/-to, 'معاينة', 'تنزيل'. Audit: #audit-from/-to, #audit-user, #audit-event.
- Settings: intake log #ledger-outcome/-from/-to/-search + 'فتح الوثيقة'; daily summary #daily-summary-address, 'حفظ العناوين',
  'إرسال الآن'.
- **No 'اللوحة الرئيسية' found**: the admin's '/' lands on 'البريد الداخلي', and neither the menu nor the palette lists a dashboard.

### Learned in the smoke runs (2026-11-16)
- Correspondence list search parameter is **`SearchTerm`** (not Keyword); tasks list uses `Keyword`. Folders accepted by
  `GET /correspondence?Folder=`: Triage, Register, Inbox, Outbox, Draft, Spam, Deleted, **All**, MailboxInbox,
  **MailboxOutbox**, MailboxDeleted (MailboxSent / MailboxDraft are refused).
- **Internal mail is sent in two calls**: `POST /correspondence {inboxMode:false, saveAsDraft:true, draftModule:1,
  recipients:[{..., mailAddressTypeId:1}]}` then `POST /correspondence/{id}/send`. Opening a message marks it read with
  `POST /correspondence/{id}/read`. A received message offers only 'رد', 'رد على الجميع', 'إعادة إرسال' (no delete);
  an opened draft shows 'رجوع' and 'تعديل'.
- Tasks: every field of 'مهمة جديدة' is required except 'الوصف', **'التذكير' included, and it may not be before today**
  ("لا يصحّ أن يسبق تاريخ التذكير يوم اليوم."). Board columns are `<section aria-label="جديدة|قيد التنفيذ|مرفوضة|منتهية">`.
  An opened task is a page (/tasks?focus=<id>): 'قبول', 'رفض', 'إحالة', 'تعليق' (رفض/إحالة/تعليق stay disabled until
  'السبب أو التعليق' is filled), 'نسبة الإنجاز' + 'حفظ الإنجاز'.
- **Tasks from a mail (checked live 2026-12-10, ACM-13-08..13):**
  - 'مهمة جديدة' is offered on a registered record (الوارد, ...), on an **unclassified** (غير مصنّف) record that has no
    reference yet, and on an internal mail, both for the recipient and for the sender.
  - The screen sends `POST /tasks {documentId, name, taskPriorityId, executerUserId, startDate, dueDate, reminderDate,
    completionPercent}` → task id. Tasks of a record: `GET /tasks?DocumentId=<id>`. A user who cannot see the mail gets 404
    ("لم يتم العثور على المستند.") when making a task on it. There is no limit on how many tasks one mail can have.
  - An opened mail or record has an 'المهام' section: '<n> مفتوحة من <n>', 'فتح لوحة المهام', 'مهمة جديدة', one line per
    task (name, assignee, 'الاستحقاق <date>', status).
  - A task made from a registered record shows 'المراسلة: <reference>' as a link that opens the record. **A task made from
    an internal mail shows no mail at all**, and an assignee who is not a recipient gets 404 on the mail (same for a
    'سرّي' record).
  - 'نهاية المهمة' before 'تاريخ البدء' is refused on screen ("لا يصحّ أن تسبق نهاية المهمة تاريخ البدء."); the server's
    own message mixes English ("'Due Date' يجب أن يكون أكبر من أو يساوي ..."). **'التذكير' after 'نهاية المهمة' or before
    'تاريخ البدء' is accepted.** A user may assign a task to themself.
  - A record with an open task cannot be deleted: the server answers 400 "A document with an open task cannot be deleted."
    (English), and **the screen shows nothing**: no confirmation dialog, no message, the record just stays (ACM-13-11).
  - A mail routed with 'توجيه داخلي' to a user, with a task for that user (ACM-13-14, from a bug the team reported on
    2026-12-10): on 2026-12-13 the task's reference opened the mail in 'المخاطبات الرسمية' for a user with access there and in
    'البريد الداخلي' for a user without it, as expected (the bug was not seen again).
- Address book entries named in any correspondence cannot be deleted ("السجل مستخدم فى مستندات قائمة"), so a case purges
  its correspondence before its users/persons/entities (the `cleanup` fixture is torn down before `newUser`).

### Archive folders and templates (confirmed 2026-11-16, ACM-03 / ACM-04)
- Folders: 'مجلد رئيسي جديد' / a folder's 'إضافة مجلد فرعي' open an inline form (#cabinet-create-name, 'إضافة') ->
  `POST /cabinets {name:{ar,en}, parentCabinetId?, isPublicArchive:false}`. 'إعادة تسمية' is an inline box saved with Enter
  (`PUT /cabinets/{id}`); 'حذف المجلد' asks "حذف المجلد «name»؟". The tree shows name + count, and 'بدون نموذج فهرسة' only for
  a folder without a template.
- A folder's template: 'إدارة المجلد' > 'نموذج الفهرسة' (#cabinet-template) saves **as soon as it is picked**
  (`PUT /cabinets/{id} {name, archiveTemplateId, isPublicArchive}`); the tab's 'حفظ' is for the access rights.
- Templates: 'قالب جديد' dialog (#new-template-name, #new-template-description) -> `POST /templates {name:{ar,en}, fields:[]}`
  -> /secretary/templates/<id>. 'إضافة حقل' adds a field (#<p>-label, #<p>-type, #<p>-maxlen, a list's 'إضافة خيار' with
  #<p>-optK-value/-ar/-en, an 'إلزامي' checkbox); 'حفظ القالب' -> `PUT /templates/{id}/fields {fields:[{archiveTemplateFieldId:0,
  fieldName, fieldLabel:{ar,en}, templateFieldDataTypeId, isRequired, orderLevel, options:[{value, translations:{ar,en},
  sortOrder}]}]}`. Types: نص(1), **كود (قائمة)(2)**, تاريخ(3), رقم صحيح(4), رقم عشري(5) - no yes/no type.
- **Template details (December 2026, seen live 2026-12-07, ACM-04-04..09):**
  - 'الوصف' is now **required** in 'قالب جديد' ("الوصف إلزامي"); `POST /templates` without `description` answers 400. The
    API helper sends the name as description when none is given. 'تعديل القالب' opens #edit-template-name /
    #edit-template-description + 'حفظ'.
  - Each field's settings depend on its type. **نص**: 'أقصى طول' (#p-maxlen), 'نوع المدخلات' (#p-mask: بدون قناع, أرقام فقط,
    حروف فقط, أرقام وحروف; sent as `fieldMaskId`) and, **only with 'حروف فقط'**, 'شكل البيانات' (#p-format: محتوى نصي, رقم
    هاتف, بريد إلكتروني). **كود (قائمة)**: 'جدول القيم' (#p-lookup: بدون جدول قيم, الأقسام, الأولوية, نوع الجهة, نوع
    الوثيقة; sent as `lookupTableName`, e.g. TaskPriority) or its own 'خيارات القائمة'. **تاريخ**: 'أقصى طول'.
    **رقم صحيح / رقم عشري**: 'أقصى طول' and 'أقصى قيمة' (#p-maxval, `maxValue`).
  - A list option needs 'التسمية بالعربية' and 'بالإنجليزية': without them `PUT /templates/{id}/fields` answers 400
    ("يجب إدخال البيانات." on Options[k].Translations.Ar/En) **and the page shows no message** (bug, ACM-04-07).
  - A field without 'التسمية' shows "التسمية إلزامي" under it.
  - Each field has 'تحريك لأعلى' / 'تحريك لأسفل' (disabled at the ends) and 'حذف الحقل'. Deleting asks "حذف حقل الفهرسة؟"
    and **deletes at once, not on save**, with the values archived for it. The new order is saved with 'حفظ القالب'.
  - 'معاينة' shows the form as it will be filled: "بحد أقصى 20 حرفًا · المتوقع: حروف", "المتوقع: رقم هاتف", "بحد أقصى
    500", the date hint "اكتب التاريخ بترتيب يوم ثم شهر ثم سنة", '*' + 'مطلوب' on required fields, 'اختر قيمة' on lists. It
    **does not follow 'تحريك لأعلى/لأسفل' until saved** (ACM-04-09). Number boxes are inputmode numeric / decimal.
  - The card text runs the name and counts together ("... /34410 حقول فهرسة"): read the count element on its own
    (TemplatesPage.cardCount).
- Users: the temporary password is in the answer of `POST /users` (value.temporaryPassword); the dialog shows the same.

## December 2026 build - register form, sending by mail, body editor (seen live 2026-12-07)
- **Register form ('إنشاء')**: 'الجهة المرسِلة' (#correspondent, internal entries only - its search sends
  `addressBookTypeId=1`; required for 'وارد') and **'موجه إلى'** (#to, external entities; required for 'صادر'), and a
  required **'الأرشيف' > 'المجلد'** (#compose-cabinet; each option shows the folder, then its index template). The tests
  file a record into 'أرشيف بدون نموذج (دائم)' unless the case says otherwise; clean-ups take a record out of the archive
  before purging it.
- The editor's 'الخط' and 'الحجم' are native lists: their entries are options too, so a picker's options are looked up
  with `[role="option"]` (the pickers' popups), never `getByRole('option')`.
- **Sending an outgoing e-mail**: registering it ('إرسال') does not send it. On the record, 'إرسال بالبريد' opens
  'إرسال بالبريد الإلكتروني' (first "جارٍ تحميل المراسَلين…", then إلى, نسخة إلى, 'المرفقات المضمّنة', 'إلغاء',
  'إرسال البريد'), then a confirmation "إرسال هذا المستند بالبريد الإلكتروني؟" ("إلى: 1 · نسخة إلى: 0 · المرفقات: N. لا
  يمكن استرجاع البريد بعد إرساله.") with its own 'إرسال البريد'. The sending goes through the page's live connection (no
  plain request); `GET /correspondence/{id}/dispatches` lists it afterwards ('سجل الإرسال' on the record).
- A record's attachments: `GET /correspondence/{id}` → attachments [{fileName, contentType, sizeBytes, ...}]; the body is
  HTML (`body`). The record screen lists each attachment by file name.
- **Body editor ('النص')**: تراجع, إعادة, عريض (`<b>`), مائل, تسطير, يتوسطه خط, قائمة نقطية, قائمة مرقّمة, محاذاة لليمين,
  توسيط, محاذاة لليسار, مسح التنسيق, 6 text colours (#000000 #dc2626 #2563eb #16a34a #ea580c #7c3aed) and 5 highlights
  (#fef08a #bbf7d0 #a5f3fc #fbcfe8 #fed7aa), 'الخط' (Tahoma, Arial, Segoe UI, Verdana, Times New Roman, Georgia, Courier
  New) and 'الحجم' (10, 13, 16, 18, 24, 32, 48 - shown in px). All are kept after saving (ACM-07-14..20 pass).
- **'سجل الوارد' report**: an incoming letter registered today (e.g. 2026/749/I) is not listed - not for today, not with
  'إلى تاريخ' = tomorrow - while an outgoing one registered today is in 'سجل الصادر' (ACM-15-11 fails on it).
- The test server often drops connections ("socket hang up", blank pages): a case that fails that way is re-run, not
  reported as a bug.

- **Archiving on registration needs the role permission archive:create (checked 2026-12-20, the person's report about the user 'mai'):** the register form shows 'المجلد' (required) to every user and accepts a pick, but it sends the folder in a second call, `POST /correspondence/{id}/archive`, which it makes **only when the user has `archive:create`**. Without it (mai: register:view/create/delete only, with 'تعديل' grants on several folders) the letter is saved, the archive call is never made, no message is shown, and the record shows 'المجلد: غير مؤرشفة' (`isArchived: false`). Folder grants alone are not enough; `archive:create` alone is (own users with mai's permissions, with and without it: #8472 not filed, #8483 filed). The archiving lands a few seconds after the save answers.

- The body editor «النص» (checked 2026-12-20): shortly after the form is filled it rewrites its content once; a line typed and formatted during that moment loses letters, its new line or its formatting. Wait until the editor HTML is quiet before typing and before formatting (writeLine does). Choosing in «الخط» / «الحجم» takes the selection away from the body: select the line again before the next step. Size 24 is written as font-size: x-large (same 24 px), also in the e-mail sent outside. Formatting itself works (the person checked by hand; ACM-07-14..20 and ACM-11-09 pass).

- Registering through POST /correspondence (checked 2026-12-20): a registered record needs both «الجهة المرسلة» (mailAddressTypeId 2) and «موجه إلى» (1) - the form sends incoming = outside party 2, club person 1; outgoing = club person 2, outside party 1. Without the sender, or by a user without register:view + register:create (the operator role «مشغل» no longer has them), the server answers 403 «القيمة غير صحيحة». sendCorrespondence adds a sender (default «كريم حسن»); ACM-09 gives its letter author an own role with the two register permissions.

- **Seen live 2026-12-21 (Claude's checks):**
  - «مشغل» has only `mailbox:*` and `register:actions-explicit` (no `register:view`): its side menu has no «المخاطبات
    الرسمية», and `/secretary/register?...` shows «لا تملك صلاحية الوصول إلى هذه الشاشة» (no list call is made).
  - 'مدير الجهة' (address book `isManager`) changes nothing for the user: the same mail to the entity, no view of a
    colleague's mail or tasks, the same 'مؤشرات الأداء'. On screen it is only the checkbox and a «مدير» badge.
  - Internal mail ('رسالة جديدة') to an external entity is accepted («تم إرسال») but no e-mail leaves and no Registry
    request is made: it stays in the sender's 'الرسائل المرسلة'.
  - 'مهمة جديدة' for a user who is neither sender nor recipient of the record asks «هذا المستخدم لا يستطيع رؤية البريد»
    ('تغيير المُسنَد إليه' / 'إنشاء على أي حال') before the task is created.
  - An unclassified record ('غير مصنّف') no longer has the inline «النوع» select (#classify-type-<id>): it shows the
    details and a 'توجيه داخلي' button.
  - GET /users (the users list) answers 200 with every user to an account without `users:view`, while GET /users/{id}
    and /users/role-templates answer 403 "The users:view policy is required." No screen of such a user calls it.
  - A Registry request in 'فشل الإرسال' opens as «السجل المطلوب لم يعد موجودًا.»: /registry/requests/{id}/status answers
    "Request not found." though the request and its outgoing record exist (bug #1085).

- Seen live 2026-12-21 (permissions): GET /users/access-catalogue offers 39 permissions, now including 'audit:viewall'
  ('عرض جميع سجلات التدقيق'): with it GET /api/audit/SearchAudits shows every user's entries; without it the log answers 403
  (there is no "own entries only" view). A role template drops any code the catalogue does not know, except the hidden
  'mailbox:actions-explicit' / 'register:actions-explicit': a role keeps them, but they only stop the site falling back
  to '<module>:manage', which this build does not have, so they grant nothing. 'cabinets:managepermissions' lets a user
  read documents of folders with no access grant for them (#1085).

- Seen live 2026-12-21 (audit log, ACM-16): an entry's details are metaDataFields {fieldKey, oldValue, currentValue} (a
  changed field has an oldValue; an update lists only the changed fields), with correlationId and retentionClass. Refusals
  by a permission policy ('رفض الوصول وفق سياسة الصلاحيات', outcome Denied) are put together per user and minute
  (aggregateCount, written about a minute later); failed sign-ins are NOT (one 'محاولة تسجيل دخول فاشلة' per attempt, and
  the account is locked after 4). A refusal by a folder's access list (GET /cabinets/{id} 403, a document of the folder)
  leaves no entry. A refused command (e.g. a duplicate entity name, 409) is recorded as 'فشل تنفيذ إجراء' (Failure) with
  its ErrorCodes. There is no audit on/off switch (PUT /api/audit/config answers 405). The oldest entry is of 2026-10-01 and
  no retention run ('حذف سجلات التدقيق حسب مدة الاحتفاظ') has happened yet. OTP: a user whose e-mail is the test inbox's
  plus-address (name+label@...) gets the code in 'رمز تسجيل الدخول إلى ACM'; changing a user's e-mail afterwards makes it
  unconfirmed and the OTP sign-in is refused (UnconfirmedSecondFactorAddress).

## Registry requests and folder templates (seen live 2026-12-09)
- 'بانتظار التسجيل' = `/secretary/register?folder=RegistryRequests` ("رسائل داخلية قُدمت لتسجيل مراسلات صادرة رسمية"); the
  API list folder name 'RegistryRequests' is refused (400) - the request is `MailboxInbox` for the API. A request opens with
  `&request=<id>` as 'مسودة صادرة رسمية' (الموضوع, النص, نوع المستند *, ملاحظات, سري, المجلد *, إضافة مرفق, 'تسجيل الصادر',
  'حفظ المسودة'). The first change saves a draft: `POST /registry/requests/{id}/official-draft` -> the outgoing id; an
  attachment: `.../official-draft/attachments`. After an upload the form stops opening its folder list: open the request
  again (the draft keeps the file). 'تسجيل الصادر' = `POST /registry/requests/{id}/finalize` -> the reference (2026/328/O),
  then 'فتح القيد المسجل' and 'إرسال بالبريد'; the mail dialog has no 'إلى' yet ('إضافة من الجهات' adds it). Sent: the
  record's dispatch status 'Sent' with the attachment.
- **Suspected bug:** registering into a folder WITHOUT an index template answers `POST /correspondence/{id}/archive` 400
  'يجب إدخال البيانات.' (CabinetTemplateMissing) - the record is registered and sent, but not filed, and the screen shows
  no message.
- A folder's template cannot be taken off: `PUT /cabinets/{id}` with `archiveTemplateId: null` answers 200 and keeps the
  template (0 is refused 400). On 2026-12-09 the kept 'أرشيف الصلاحيات (دائم)' (781) was found linked to template 373 (by a
  hand pick in 'نموذج الفهرسة', not by a test): ACM-03-12 failed because archiving into it needed index data. The ACM-03
  set-up now links such a folder to the kept 'قالب أرشفة بحقل اختياري (دائم)' (one optional field).
- **'توجيه داخلي' of an unclassified mail (seen live 2026-12-09):** the dialog asks 'إلى *' and 'المجلد *'. The screen then
  sends TWO calls: `POST /registry/incoming/{id}/route` (recipients only, NO folder) -> the mail gets its number and goes
  to 'الوارد', then `POST /correspondence/{id}/archive {cabinetId, archiveTemplateId, indexValues}`. Into a folder WITH a
  template both answer 200 and the mail is archived. Into a folder WITHOUT a template (e.g. 'أرشيف بدون نموذج (دائم)') no
  archive call was seen: the mail stays in 'الوارد' NOT archived, no folder, and the screen shows no message (suspected
  bug, same as the Registry register above). A failed or lost second call (the server often answers 502) leaves the
  same state. Other ways a not archived mail is in 'الوارد': made by the API (tests' `sendCorrespondence`), or older.
- Actions of an opened 'الوارد' record depend on its archive state: archived -> only 'طباعة الملصق', 'حذف'; NOT archived ->
  'رد', 'رد على الجميع', 'إعادة إرسال' too (checked on 8 records 2026-12-09).
- **Routing leaves nothing in the admin's internal mail (checked live 2026-12-14, #7750 routed to abdullah):** no copy is made
  and the admin's 'البريد الداخلي' shows nothing. Builds up to 2026-12-01 did make one: classifying / registering / routing
  a record dropped an internal-mail copy (child of the record, «من» = the original sender) into the admin's 'المرسلة' -
  17 such old copies are still there (e.g. 6425 of 2026/568/I). Old data, not a current bug.
  A mail made **inside ACM by the admin** is different (seen live 2026-12-14 with an API-made unclassified mail): it has a
  copy in the admin's 'المرسلة' from the start («من» Admin → «السجل»), and routing it adds another («من» Admin → the
  recipient). The second copy is a bug (the person's decision 2026-12-14, ACM-08-40); ACM-08-39 uses a real e-mail from
  the test inbox.
- **'توجيه داخلي' to a person with no linked account (seen live 2026-12-09, 'باسم عبد الله' #8500, 'غير مرتبط بحساب'):** the 'إلى'
  picker offers him, but the route answers HTTP 200 `{"status":"BadRequest","errorMessage":"Choose an active internal
  recipient.","target":"Recipients"}`. The screen only shows the toast 'يرجى تصحيح الحقول المميزة.' (English reason not
  shown, no field marked) and the dialog stays open. Routing needs a person linked to an active user ('ربط بحساب').

## Audit log - 'سجل التدقيق' (seen live 2026-12-16, ACM-16)

- Screen: 'الإدارة' > 'سجل التدقيق' (/secretary/admin/audit). Filters: 'اسم المستخدم' (placeholder 'بداية اسم المستخدم',
  a prefix), 'الحدث' ('كل الأحداث' + every event), 'الرقم المرجعي أو المعرّف كاملًا' (whole id only), 'النتيجة'
  ('كل النتائج', 'ناجح', 'فاشل', 'مرفوض'), 'من تاريخ' / 'إلى تاريخ' (dd/mm/yyyy), 'مسح' (clears every filter). Table:
  'التاريخ والوقت', 'المستخدم', 'الحدث', 'معرّف العنصر', 'عرض التفاصيل' (25 a page, newest first). No edit/delete action.
- 'عرض التفاصيل' opens 'تفاصيل الحدث': التاريخ والوقت, المستخدم, الخدمة, الحدث, نوع العنصر, معرّف العنصر, الحقول المتغيّرة.
- API: its own service **/api/audit** (not /api/acm): GET /config?language=ar (4 services, 58 events, 14 object types,
  3 outcomes, searchLimitsConfig maxPageSize 100 / timeWindowIntervalInHrs 72), GET /SearchAudits?Language=ar&PageNumber&
  PageSize&UserName&EventTypes=<code>&ObjectReferenceId&Outcomes=Success|Failure|Denied&DtFrom&DtTo (yyyy-mm-dd), GET /{id}.
  A filter change on the screen sends a new SearchAudits unless it already has that list; the date filter sends DtFrom/DtTo.
- The 'مدير التطبيق' role (admin) has audit:viewall. AcmApi.auditSearch / auditConfig / auditEntry read it.
- What the log held on 2026-12-16 (newest 4000 entries): sign-in (Stage/Outcome/Reason, object 'مستخدم'), sign-out, failed
  sign-in, create/update/delete of 'مستند', 'مستخدم التطبيق', 'جهة اتصال', 'سجل ACM' (= permission templates, keys Code /
  Permissions), 'مرفق مستند'; send / archive / view of 'مستند'; download of 'مرفق مستند'; report export; mail intake sync
  ('تحديث سجل' on 'إعداد استقبال البريد', ref '*'); 'صلاحية مجلد' changes recorded as 'تحديث سجل' (not 'منح صلاحية');
  'فشل تنفيذ إجراء' / 'فشل مصادقة الطلب'. The log never held 'البحث في سجل التدقيق',
  'منح صلاحية مجلد' or 'سحب صلاحية مجلد' (0 entries of each).
- Checked by the ACM-16 runs (2026-12-16): the date filter works on the server (DtFrom=DtTo=today answers today's entries
  only; the screen redraws a moment later). Report export takes `Format=Pdf` or `Format=Xlsx` ('Excel' -> 400). The event
  'حذف سجلات التدقيق حسب مدة الاحتفاظ' (AcmRetentionPurge) is the system's own retention clean-up, not a user action:
  no entry yet (the oldest entry is 2026-10-01). Findings: audit searches
  are not recorded; granting and revoking folder access are both recorded as 'تحديث سجل' on 'صلاحية مجلد' (not 'منح' / 'سحب
  صلاحية مجلد'); the purge entry has the id and the reference number but no subject; the download entry has the attachment's id
  but no file name.
- **Testing traps:** one action can leave several entries (a new template: 'إنشاء سجل', then 'تحديث سجل' for its fields), so
  look for the entry by its event too, not the newest one of the element. 'مسح' works, but shows the unfiltered list the
  screen already has without a new request: judge it by the rows, not by the requests.
- **Named events since the build of 2026-12-17** (the 2026-12-16 notes above on generic events are history): 'الحدث' offers
  111 events, and each action now records its own named event instead of 'إنشاء / تحديث / حذف سجل' - e.g. a draft is
  'إنشاء مستند', a folder 'إنشاء مجلد', a template 'إنشاء قالب أرشفة', a task 'إنشاء مهمة', an entity 'إنشاء جهة', a user
  'اضافة مستخدم' (then 'تعديل مستخدم' and 'تعديل صلاحيات مستخدم'), a role template 'إنشاء قالب أدوار', a mail sync 'مزامنة البريد',
  folder access 'منح / سحب صلاحية مجلد', a deleted letter 'حذف مستند'. No action tried on 2026-12-17 left a generic 'إنشاء / تحديث /
  حذف / استعادة / تفعيل / تعطيل سجل' or 'إعادة ترتيب سجلات'. ACM-16-76..88 check the team's list group by group (TEAM_EVENTS).
- **The screen after the build of 2026-12-17:** filters 'المستخدم' (placeholder 'بداية اسم المستخدم'), 'الحدث', 'معرّف العنصر'
  (placeholder 'الرقم المرجعي أو المعرّف كاملًا'), 'من تاريخ', 'إلى تاريخ' - the 'النتيجة' filter is gone (ACM-16-42, -44, -57 fail on it until the team decides). 'مسح' is still there
  but shows only once a filter is set. The 'معرّف العنصر' column (and the details) now shows a name for
  many entries ('أحمد سامي /1654', 'جهة التفاصيل /1610') instead of the id, and 'تفاصيل الحدث' of a create entry shows
  'القيم المسجّلة' (field / value) where it showed 'الحقول المتغيّرة' (ACM-16-61).
- Not offered any more (2026-12-17): 'حذف نوع كود', 'اضافة مستخدم جديد', 'إزالة تعليم البريد العشوائي', 'تعليم المهمة كمقروءة',
  'البحث في سجل التدقيق' (the team took these out) and 'الاطلاع على مستند' (still in the team's list).
- Findings 2026-12-17 (actions that went through but left no named event): linking a template to a folder (PUT /cabinets/{id}
  with archiveTemplateId) is recorded as 'إعادة تسمية مجلد', never 'تعيين قالب مجلد'; giving a task to another user is
  'تعديل مهمة', never 'إسناد مهمة'; routing an incoming record (POST /registry/incoming/{id}/route, the copy is made) leaves no
  entry at all ('توجيه وارد' has none); stopping / activating a user is 'وقف / تفعيل نشاط مستخدم', never 'تعيين حالة
  المستخدم' or 'تفعيل مستخدم'; a sign-out is 'تسجيل الخروج', never 'إلغاء رمز جلسة الدخول'.
- **Build of 2026-12-22:** 97 events. 'تفاصيل الحدث' says 'القسم' where it said 'الخدمة' ('نوع العنصر' stays), unlinking a user
  is 'فك ارتباط مستخدم' (1099), and 5 wrong passwords within a minute make one entry with a count of 5. In 'إدارة المجلد', the
  template list has a search box and its options also say the fields count; 'القوالب' has a name search and a date sort.
- API of the actions (seen in the site's scripts, 2026-12-17): task comment POST /tasks/{id}/comments {body} ('تعليق على
  مهمة'; POST /tasks/{id}/comment is 'إضافة ملاحظة على مهمة'), DELETE /tasks/{id}/comments/{commentId}; POST /tasks/{id}/accept,
  /reject, /delegate, /complete, /reopen, /unassign, /seen; folder move PUT /cabinets/{id}/parent; DELETE
  /templates/{id}/fields/{fieldId}; POST /users/delete {appUserIds}, POST /users/{id}/restore, /unlock, /password/reset; POST
  /auth/password/change {currentPassword, newPassword, confirmPassword}; correspondence POST /{id}/read (DELETE = unread),
  /reply, /forward, /restore, /attachments {fileName, sizeBytes, mimeType, content}, PUT /{id}/document-type {documentTypeId},
  PUT /{id}/register-number {documentNumber, version}. Outgoing registry: the request is internal mail addressed to the
  registry (GET /registry/destination answers its address book id) - POST /registry/requests/{mailId}/submit, POST
  .../official-draft (answers the draft's id), PUT .../official-draft (needs documentTypeId before 'قيد'), POST .../register
  {version}. Routing: POST /registry/incoming/{id}/route {addressBookEntryId, recipients: [], note, idempotencyKey: a GUID}.
- **Clean-up trap:** the .env admin cannot see the test users' mail (GET/DELETE answer 404), so a letter between test users
  must be purged by its owner before the users go (`purgeBy` in the ACM-16 spec); otherwise the letter stays and its test
  persons cannot be deleted ('السجل مستخدم فى مستندات قائمة ولا يمكن حذفه'). The register's body-search switch reads 'البحث في نص الرسالة أيضًا' since 2026-12-17 (was 'متن'), hint 'يتطلب البحث
  في النص ثلاثة أحرف على الأقل.' - same meaning, the tests accept both. Since 2026-12-17 the permissions are 'register:*'
  (no 'correspondence:*' any more), and the 'مشغل' role has only 'register:actions-explicit': an operator sees no
  'المخاطبات الرسمية' and POST /correspondence answers 403 'القيمة غير صحيحة' (waiting for the team).
  'ربط مستخدم' (1014) is the address book's link button: PUT /addressbook/{id}/user {appUserId} - linking and unlinking
  (appUserId null) are both recorded as 'ربط مستخدم' (2026-12-17). '1095 إجراء نيابة عن مستخدم' has no feature behind it
  anywhere on the site: reported as a bug (remove it from the list), ACM-16-76 fails on it. A registered letter is removed
  cleanly (delete, then purge, as each user who holds it - checked 2026-12-17), but a registered **incoming** letter keeps
  the test person of the user who created it (and of a test recipient) 'in use' for good, even with the letter gone. So a
  case must not create incoming letters as a disposable test user: the 'توجيه وارد' and 'تعديل رقم القيد يدويا' steps of
  ACM-16 are not run (checked by hand). The outgoing registry flow (request, draft, 'قيد صادر') cleans up completely, and
  so do internal mail, replies, forwards and spam.

- **An outgoing record without «النوع» opens only for a user with `users:manage` (checked 2026-12-23, bug 1113):** the form does not
  require the type and `POST /correspondence` answers 200, but `GET /correspondence/{id}` (and `/archive`) answer 404 to its own
  author unless they have `users:manage` (the admin does). Every other permission together, `users:view` included, does not help;
  with a type it opens for everyone. After changing a test user's permissions, the old ones can still apply for a while on the
  server: compare permissions with a new user for each set.

- **Same cause when registering a request ('بانتظار التسجيل' > 'تسجيل الصادر', reproduced on screen 2026-12-27):** the number is given first
  (POST /registry/requests/{id}/finalize 200), then POST /correspondence/{id}/archive answers 400 on the empty optional date: the
  letter is registered with no folder, the red 'تعذّرت قراءة إحدى القيم المُرسلة...' shows with the green 'سُجل بالرقم', and
  the audit log keeps no failure. With the date filled it is archived. Folders without a template are not offered there.
- **Empty optional index fields, checked on every archiving screen (2026-12-27, templates 425 and 522):**
  - Date: register incoming, register outgoing and requests keep the letter **registered but not archived** (400 on `dateValue:""`); direct
    archiving refuses with 'تعذّرت قراءة إحدى القيم المُرسلة...'. The incoming / outgoing form shows **no error**, only the green message.
    'أرشفة المحدد' and 'تعديل الفهرسة' leave the empty field out of the call and work.
  - Whole number / decimal: the same four forms send **0**, and the document page shows 0 (direct archiving seen on its page).
  - Text and list: accepted. In 'تعديل الفهرسة' an optional list has no empty choice, so its value cannot be cleared.
  - 'الوارد' is sorted by 'تاريخ الأرشفة': a letter that was not archived is not at the top (it is first in 'الكل').

- **Mail intake and the test inbox (2026-12-28):** the intake works (outside e-mails of 2026-12-27 from another Gmail sender were
  fetched), but none of the e-mails sent by the test inbox since at least 2026-12-27 is fetched: they leave (Gmail "Sent"), no
  bounce comes back, and the sync does not count them. Most likely (not seen) Gmail files them under Spam in the system mailbox:
  the intake reads its inbox only. Until someone with that mailbox marks them "Not spam", ACM-08-01, 12, 33-37 and 39 fail.
  **2026-12-29:** they arrive again, mostly within a minute (ACM-08-12, 33, 35, 36, 37 and 39 pass). Some with a PDF still do not
  (ACM-08-01 and 34, three tries each; of five variants sent together two with the PDF were missing, the same PDF with another
  subject arrived). The sync's 'messagesSeen' never counts the missing ones and it registers every message it sees, so they are
  held back before ACM (Gmail spam most likely, not seen): not an ACM bug. The site's name is found only with the VPN connected.
  The settings page has two receiving mailboxes; the button 'عناوين السبام' is now 'العناوين المحظورة'.
  The intake log's 'ingestedAt' is UTC with no 'Z'; 'wasIngested' is false for a refused message and also once its document is purged.

## Blocked cases and the screens of 2026-12-28
- A Registry request has no recipient and no «اضافة جهة»: a new external entity is added on the register form («صادر», «بريد الكترونى»)
  or in «الجهات», then picked in «إرسال بالبريد» (it also takes a typed e-mail address). ACM-11-04/05/06 work this way and pass.
- GET /users answers 200 to «مشغل» (no users:view) but 403 to a role with only archive:view; the screen «المستخدمون» refuses both.
  ACM-16-88 uses a role of its own.
- «بحث متقدم»: «نص البحث» finds the subject, NOT index values; an index value is found by choosing «القالب» and filling its field.
- «تعديل الفهرسة» on an archived document changes the index values only (PUT /archive/{id}/index-values); the subject cannot be edited.
- The audit log screen has no «النتيجة» filter any more: المستخدم, الحدث, العنصر, من تاريخ, إلى تاريخ.
- Audit retention (ACM-16-36/37/38): the oldest entry is of 2026-10-01, so nothing is due before 2026-12-31 (reads, 90 days) and
  October 2028 (changes, 2 years).
- Never run two Playwright processes at once with the admin: the second sign-in signs the first out. One process with 2 workers is fine.
- Deleting a letter with an open task: «حذف» sends at once (no confirmation); the server refuses (400) and the screen shows, for a few
  seconds only, «لا يمكن حذف المخاطبة لوجود مهمة مفتوحة عليها. أنهِ المهمة أو ارفضها أولًا.» Watch for passing messages from the click
  on, before any other step (ACM-13-11 looked too late and seemed to be a bug).
- Index field rules when archiving (seen on the screen 2026-12-28, ACM-08-41..44): «أرقام فقط» / «حروف فقط» / «أرقام وحروف» are only a
  hint («المتوقع: أرقام»): any text is saved (إضافة ملف إلى الأرشيف, registering incoming, «تعديل الفهرسة»). Phone, e-mail, whole and
  decimal numbers and «أقصى قيمة» refuse a wrong value; «أقصى طول» stops the typing. A wrong date in an OPTIONAL field shows «تاريخ غير
  صالح...» but the document is saved and the date dropped; in a mandatory field the save is refused.
- Screens of the build seen 2026-12-28 (the cases that stopped partway): the register has no «تصفية» (search and sorting only); «المهام» has no
  «خارج المكتب» (nor the account menu); the folder access field is «المستخدم» (users only, no groups); an outgoing letter's «موجه إلى» does not offer
  internal entities; an opened draft is its edit form at once (no «تعديل» button); «توجيه داخلي» of an unclassified mail: the button is disabled until
  «إلى» is chosen, a missing «المجلد» gives a message on the click; a task's «التذكير» may not be before today nor after its end date, so no overdue task
  can be made: ACM-13-05 reads the ones already there. ACM-08-13 compares the «غير مصنّف» count: run it apart from cases that make or purge such mails.
