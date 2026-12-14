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

## ACM-15-02 not applicable (the person's decision, 2026-12-14)
- The report 'تتبّع مسار المستند' is not offered in the report list, so ACM-15-02 cannot reach its check. The person
  marked it not applicable (tests/pages/acm-15-reports-and-audit-log/not-applicable.json); it is not run.

## ACM-01-09 not tested (the person's decision, 2026-12-14)
- ACM-01-09 (add an IMAP mailbox in «الإعدادات» › «استقبال البريد») is not run: the receiving-mail settings are never
  changed, not even for a moment with a test mailbox. It is in tests/pages/acm-01-login-and-system-settings/not-applicable.json.
