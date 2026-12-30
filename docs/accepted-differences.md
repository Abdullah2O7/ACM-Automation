# ACM Accepted Differences & Business Notes

This file records accepted behaviors, business quirks, and decisions made by the team for **ACM — نظام الأرشيف والمراسلات**.

---

## Story & Test Case Specific Decisions

1. **TC038 - Confidential Correspondence Badge (ACM-07)**
   - *Observation / Note:* The record displays a lock badge (`lock`), but access controls/permission checks may not strictly block all users unless configured in user permissions.
   - *Rule:* Verify that the confidential icon/lock appears for confidential records.

2. **TC040 - Sending Email to Entity Without Email Address (ACM-07)**
   - *Observation / Note:* Known business gap — currently unhandled if an external entity has no email address. Recommendation is to make email mandatory for external entities.
   - *Rule:* If sending fails silently or allows sending without validation, flag as expected discrepancy or mark with note until backend validation is added.

3. **TC042 - Classification vs. Direction (ACM-08)**
   - *Observation / Note:* In ACM terminology, classification ("التصنيف") is tied directly to the Archiving process ("الأرشفة") rather than just the direction ("وارد" / "صادر").
   - *Rule:* Classification workflows link the document to its designated folder and indexing template.

4. **TC062 - External Mail Routing Restrictions (ACM-11)**
   - *Observation / Note:* An internal user can compose an outgoing correspondence, but if they lack permissions for the Incoming/Outgoing register screens, they cannot register it or complete the external dispatch process directly; it must be routed through the Registry.
   - *Rule:* Test that non-Registry users cannot complete external dispatch.

5. **Verdicts of 2026-12-07 - screen changes of the December 2026 build (ACM-05-09, ACM-06-01, ACM-08-04/05, ACM-08-11, ACM-15-04)**
   - *Observation / Note:* The person's verdict: these six cases should pass. Four were test-side (new-user dialog asks how to
     give permissions first; temporary-password sign-in goes straight to /login/password with new wording; whole numbers
     shown as typed). The intake log screen 'سجل الاستلام' was removed from 'الإعدادات'; the daily summary job runs by
     itself and sends each summary once per run, so 'إرسال الآن' may publish nothing new.
   - *Rule:* ACM-08-11 reads the intake log from `GET /settings/mail-ingestion/messages` (result, seen time, message id,
     document) and opens the document in the register; ACM-15-04 accepts a last-run status that changed or is less than
     30 minutes old. A recipient with a system account getting no in-portal notification still fails (seen 2026-12-07).

6. **Names of the test data: Hawar Sports Club in Arabic, with the case number (all stories, 2026-12-07)**
   - *Observation / Note:* The person asked for real names instead of 'auto-test-<run id>-...', all in Arabic except user
     names, with '/1', '/2' ... for each next run so nothing is duplicated.
   - *Rule:* Every name a case creates is a Hawar Sports Club name ('نادي الحوار الرياضي' in place of the sheets'
     'النادي الأهلي') followed by ' /<n>', n growing by one per case on each computer; user names and e-mails are Latin
     ('hawar-<key>-<n>'); role template codes stay Latin, their names Arabic ('قالب صلاحيات - <code>'); kept items end
     ' (دائم)'. A sheet that still says 'النادي الأهلي' or 'auto-test-<run>-...' is read as the Hawar name.

7. **Mail with attachments and body formatting (v12 TC168-TC182, the person's request of 2026-12-07)**
   - *Rule:* sending outside = register the outgoing e-mail, then 'إرسال بالبريد' > 'إرسال البريد' > confirm; the case checks
     the record (names and sizes of the attachments), the dialog and the confirmation, and the record's dispatch. That the
     mail arrives outside (and receiving any mail from outside) needs the team's test inbox in `.env`
     (TEST_INBOX_ADDRESS, TEST_INBOX_APP_PASSWORD): without it those parts are **blocked**, not failed.
   - Formatting is checked on the record screen as the browser shows it (bold, italic, underline, strikethrough, font,
     size in px, colour, highlight, alignment, lists).

## Registry requests (ACM-11, the person's verdict of 2026-12-09)
- A request an internal user sends to 'السجل / Registry' must be in 'المخاطبات الرسمية' > 'بانتظار التسجيل'
  (`?folder=RegistryRequests`); the Registry registers it ('تسجيل الصادر') and then sends it successfully
  ('إرسال بالبريد'). Checked live the same day: it works. ACM-11-01 and ACM-11-02 follow this flow; the sheet's
  status 'تم الإرسال الخارجي' is checked as the record's dispatch with status 'Sent' (the same meaning).
- The register form of a request has no recipient: the external entity is added in 'إرسال بالبريد' ('إضافة من الجهات').

## Who sees a record directed to a person or an entity (team rule, 2026-12-13)
- A user allowed to open 'المخاطبات الرسمية' sees **every** record in each of its folders ('الكل', 'السجل', 'الوارد'...) and
  by its address, whoever the record is directed to. Seen live the same day for every club user with the role 'مشغل'.
- "Not visible to others" (ACM-09-01, ACM-09-03) is therefore checked in **'البريد الداخلي'** and **'البحث في كل السجلات'**
  only (`expectNotReceived` in src/fixtures/visibility.ts): there only the person or the entity it is directed to gets it.

## The admin does not see private internal mail (the person's decision, 2026-12-14)
- Internal mail between two users is private to its sender and its recipients (to, cc, bcc). The admin is not one of them,
  so the admin must **not** see it: not in the internal mail, the register, 'البحث في كل السجلات' or by its address.
  ACM-10-01 and ACM-10-06 check this with `expectDoesNotSee` for the admin too, as their sheet says.
- The older rule "the admin views all mails" (reviewer, 2026-11-17) stays for **official records** only: the admin sees
  them in the register's 'الكل' (ACM-09, `expectAdminSees` / `expectAdminSeesNotReceived`).

## Routing never puts a copy in the admin's internal mail (the person's decision, 2026-12-14)
- When the admin routes a mail with 'توجيه داخلي', **no copy** may go to the admin's 'البريد الداخلي' ('الرسائل الواردة' or
  'الرسائل المرسلة'), whoever made the mail - fetched from outside or made inside ACM. ACM-08-39 (a real e-mail from
  outside) and ACM-08-40 (a mail made inside ACM) check it; a copy is a **bug**.

## Folder grants are for the archive only (the person's decision, 2026-12-15)
- 'مشاهدة' and 'عرض/تحميل المرفقات' of 'صلاحيات الوصول' (folder management) belong to the **archive module only**. A user who has
  a mail - official or internal - sees everything on it, its attachments included ('عرض', 'تنزيل'), whatever his grant
  on the folder the mail is archived in. A mail hidden, or its attachments locked, because of a folder grant is a **bug**.

## ACM-15-02 not applicable (the person's decision, 2026-12-14)
- The report 'تتبّع مسار المستند' is not offered in the report list, so ACM-15-02 cannot reach its check. The person
  marked it not applicable (tests/pages/acm-15-reports-and-audit-log/not-applicable.json); it is not run.

## ACM-01-09 not tested (the person's decision, 2026-12-14)
- ACM-01-09 (add an IMAP mailbox in «الإعدادات» › «استقبال البريد») is not run: the receiving-mail settings are never
  changed, not even for a moment with a test mailbox. It is in tests/pages/acm-01-login-and-system-settings/not-applicable.json.

## The system mailbox is never an address-book e-mail (the person's rule, 2026-12-20)

The mailbox of 'استقبال البريد' in the settings (`GET /settings/mail-ingestion`, today acm.3s.me@gmail.com) is only ever
the address the test inbox sends **to**. Never put it as the e-mail of an entity or a person in the address book, in a
test or by hand. Address-book entries get `autoEmail(...)` (`@example.com`), or the test inbox address when the case needs
a real outside sender.

## Events not audited on purpose (the person's decision, 2026-12-20)

Opening a document ('الاطلاع على مستند', 1026) and searching the audit log ('البحث في سجل التدقيق', 1030) leave no
audit entry by design, and 'الحدث' does not offer them nor 'اضافة نوع كود' (1) / 'تعديل نوع كود' (2). ACM-16-24, 16-27
and 16-71 are not applicable; ACM-16-76 counts 1, 2, 1026 and 1030 among the events the filter must not offer.

## ACM-15-14 not applicable (the person's decision, 2026-12-20)

The note "اترك التاريخين فارغين لآخر ٣٠ يومًا" of 'مؤشرات الأداء' was removed on purpose.

## Archiving on registration needs no archive permission (the person's decision, 2026-12-20)

A user with 'المخاطبات الرسمية' (register) permissions and 'تعديل' on a folder in its 'صلاحيات الوصول' must be able to archive a letter into that folder when registering it, without 'إضافة ملف إلى الأرشيف' (archive:create): that permission belongs to the الأرشيف module only. Today the form skips the archiving without it (see app-knowledge.md, 'Archiving on registration'); this is reported as a bug.

## The daily register summary sends no in-portal notification (the person's decision, 2026-12-20)

ACM-15-04's line "recipients with a system account also receive an in-portal notification" is not a bug: the summary goes
by e-mail only, and «الإشعارات» never carries mails. The case checks the last-run status and the summary e-mail, not the
notifications list.

## 'إضافة ملاحظة على مهمة' cannot be reached from the screen (the person's decision, 2026-12-20)

The task screen has only «تعليق» (recorded as «تعليق على مهمة»). «إضافة ملاحظة على مهمة» (event 1035) is recorded only when
POST /tasks/{id}/comment is called directly, which no button does. Raised as bug #1067. ACM-16-83 no longer counts it;
ACM-16-76 lists it with 1095 among the events no feature of the site can record.

## A user edit is 'تعديل بيانات مستخدم' only (the person's decision, 2026-12-20)

Editing a user's details must be recorded as «تعديل بيانات مستخدم»; «تعديل مستخدم» (219) should be removed from «الحدث».
Today the edit is recorded as «تعديل مستخدم» - bug #1069. ACM-16-76 counts 219 among the removed events (it fails while
the list still offers it); ACM-16-78 expects «تعديل بيانات مستخدم» after an edit.

## The audit log names a changed field by its screen name and section (the person's decision, 2026-12-20)

In «تفاصيل الحدث» › «الحقول المتغيّرة», the «الحقل» column must show the field's real name as on the screen, with the
section it belongs to - not the technical name (today: "Alias" for «تعديل إعدادات المؤسسة»). Raised as bug #1072.

## Unlinking a user from a contact needs its own audit event (the person's decision, 2026-12-20)

«فك الارتباط» on a contact is recorded today as «ربط مستخدم» (only PreviousAppUserId shows it was an unlink). It must be
an event of its own. Raised as bug #1076.

## Routing an incoming correspondence must be audited as 'توجيه وارد' (the person's decision, 2026-12-20)

Routing an incoming correspondence leaves no «توجيه وارد» entry; only «أرشفة مستند» appears. That is a bug (#1077), not
an accepted difference.

## The spam event is named 'تعليم كبريد غير مرغوب' (the person's decision, 2026-12-20)

Event 1009 is shown today as «تعليم كبريد عشوائي»; it must read «تعليم كبريد غير مرغوب» - bug #1078. The ACM-16 cases use
the right name, so they fail until it is renamed.

## The e-mail of a new entity added while registering is mandatory (the person's decision, 2026-12-20)

In «إضافة جهة جديدة» (the «اضافة جهة» button on «تسجيل وارد / صادر»), «البريد الإلكتروني» must be required. Today it is
labelled «(اختياري)» - bug #1082.

## A new entity added while registering is external (the person's decision, 2026-12-20)

An entity added with «اضافة جهة» on «تسجيل وارد» (the sender) or «تسجيل صادر» (the recipient) must be saved as an external
entity, and it is (retested 2026-12-27, both screens). «إضافة جهة جديدة» shows no hint about it, and **none is needed**
(the person, 2026-12-28; bug #1083).

## The names in 'الحدث' of 2026-12-23 are the right ones (the person's decision, 2026-12-23)
The site's list was renamed, and its names are now the team's: 'إنهاء مهمة' (was 'إكمال مهمة', #1056), 'إعادة ترتيب أكواد' (was
'إعادة ترتيب سجلات', #1057), 'فك ارتباط مستخدم' (new, #1076). 'تعيين حالة المستخدم' and 'تفعيل مستخدم' are 'وقف / تفعيل نشاط
مستخدم', and 'إسناد مهمة' is not an event of its own any more: ACM-16-76, -78 and -83 do not expect them. This replaces the
decision below **for those three**. The sheet's texts of ACM-16-78 and -83 still name the old events.
Still wrong: 1009 'تعليم كبريد عشوائي' (#1078) - ACM-16-80 fails on it, ACM-16-76 takes it as the same event.

## 'تفاصيل الحدث' shows the item by its name (the person's decision, 2026-12-23)
The window's labels are 'القسم' (was 'الخدمة'), 'العنصر' (was 'معرّف العنصر') and, for a created item, 'القيم المسجّلة' (was
'الحقول المتغيّرة'). 'العنصر' shows the item's name, not its number: accepted, ACM-16-61 checks the name.

## An audit event must be recorded, not removed from 'الحدث' (the person's decision, 2026-12-21)
When an action leaves no entry in 'سجل التدقيق', removing its event from the 'الحدث' list is **not** a fix: the action
must be recorded. ACM-16-76 keeps those events in the team's list (a missing one fails), and their case keeps checking
for the entry. Seen 2026-12-21: 10 'تعديل بيانات مستخدم', 214 'تعيين حالة المستخدم', 218 'تفعيل مستخدم' (#1062),
and 1017 'إسناد مهمة' (#1064) were taken off the list; the bugs were reopened.
The one exception is an event with no feature behind it (1035 'إضافة ملاحظة على مهمة', #1067; 1095 'إجراء نيابة عن
مستخدم', #1061): there removing it from the list is the fix. And 1031 'إلغاء رمز جلسة الدخول' was removed from the
audit log **on request** (the person, 2026-12-21): it is not expected any more; #1065 was closed as not a bug.

## A missing permission is not a bug (the person's decision, 2026-12-21)
When a case fails only because its test user lacks a permission (for example 'مشغل' has no `register:view` since
December 2026, so no 'المخاطبات الرسمية'), it is not a bug: the test user gets the permission in a role template of its
own (the shared roles such as 'مشغل' are never changed) and the case checks what it is about. ACM-05-07 and ACM-07-08 do
this; a user who must not open the register at all (ACM-10-04's outsider) may also be refused the whole screen.

## Decisions of 2026-12-28
- **ACM-08-30:** the subject of an archived document is not edited; «تعديل الفهرسة» changes its index values only. Not a bug: the
  case checks the index values and that the subject stays as it was.
- **ACM-13-09:** the assignee of a task made from an internal mail does not see that mail when they are not in it. Not a bug: the
  case checks that the task opens and that the mail is not shown to them.
- **ACM-16-42, 44, 57:** the «النتيجة» filter was removed from «سجل التدقيق» on purpose. 42 and 57 are not applicable; 44 combines and
  clears the other filters.
- **ACM-03-16, 07-11, 13-06:** removed on purpose, not applicable: folder access for groups (the field is «المستخدم», users only),
  internal entities in «موجه إلى» of an outgoing letter, and «خارج المكتب» in «المهام».
- **ACM-12-02:** «تصفية» was removed from the register on purpose; the case (sheet and test) checks the sorting only.
