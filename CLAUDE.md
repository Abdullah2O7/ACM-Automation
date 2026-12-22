# ACM.Automation - read this first

You are helping the QA team automate and run tests for **ACM — نظام الأرشيف والمراسلات** (Archiving & Correspondence Management).
Everything the AI agent and the team need is in this project's files.

- **System under test:** https://test-acm.3segypt.com/
- **Stack:** Playwright + TypeScript + Allure Reports + Docx Bug Reports.
- **Workflow:** Tests can be run from the **Dashboard** (`http://localhost:4400`) started by double-clicking `Start dashboard.cmd` (or `npm run dashboard`); `Setup.cmd` sets up any computer.
- **Test Ingestion:** Test stories are backed by Excel sheets in `docs/test-cases/` (`ACM-01 - ...xlsx` to `ACM-15 - ...xlsx`),
  split from the master workbook `test-data/ACM_Main_TestCases_v10.xlsx` (106 cases; its "Execution Order" maps each TC to its
  story - the QC additions TC084–TC107 are the last cases of their stories). Keep the master out of `docs/test-cases/`: the
  dashboard would read it as a new story.

---

## 15 System Modules & Phases

1. **ACM-01 - Login and System Settings** (`tests/pages/acm-01-login-and-system-settings`)
   - Admin sign-in, language switching (Arabic RTL / English LTR), system lookups, role templates, entity identity/logo, IMAP & SMTP setup.
2. **ACM-02 - Entities and Persons** (`tests/pages/acm-02-entities-and-persons`)
   - Internal main entities & sub-entities, registering persons with emails, external entity management, tree search/filter.
3. **ACM-03 - Archive Folders** (`tests/pages/acm-03-archive-folders`)
   - Main archive folders and sub-folders, folder hierarchy and renaming/deletion.
4. **ACM-04 - Archive Templates** (`tests/pages/acm-04-archive-templates`)
   - Archive indexing templates with mandatory and optional fields of all data types (text, number, date, dropdown, boolean).
5. **ACM-05 - Users and Permissions** (`tests/pages/acm-05-users-and-permissions`)
   - Creating system users linked to persons, automatic OTP bypass/disable, role assignment and access boundaries.
6. **ACM-06 - User Login and Onboarding** (`tests/pages/acm-06-user-login-and-onboarding`)
   - First-time password change enforcement, invalid credentials rejection, logout and session expiration.
7. **ACM-07 - Official Correspondence** (`tests/pages/acm-07-official-correspondence`)
   - Registering incoming & outgoing correspondence, auto reference numbering (YYYY/N/I and YYYY/N/O), drafts, attachments, confidentiality flag.
8. **ACM-08 - External Intake and Archiving** (`tests/pages/acm-08-external-intake-and-archiving`)
   - Mail intake into unclassified list, classification and routing to sub-entities, archiving with indexing template validation.
9. **ACM-09 - Access and Visibility Control** (`tests/pages/acm-09-access-and-visibility-control`)
   - Confidentiality rules: mail directed to specific person vs sub-entity vs main entity, admin view boundaries.
10. **ACM-10 - Internal Mail** (`tests/pages/acm-10-internal-mail`)
    - Secure employee-to-employee internal messaging, privacy enforcement, drafts, mail filters.
11. **ACM-11 - Registry External Sending** (`tests/pages/acm-11-registry-external-sending`)
    - Outgoing requests routed through the Registry, external email dispatch with attachments.
12. **ACM-12 - Register Lists and Search** (`tests/pages/acm-12-register-lists-and-search`)
    - Search by subject and body (3-char rule), filter/sort, read/unread counters, spam and trash management.
13. **ACM-13 - Tasks Management** (`tests/pages/acm-13-tasks-management`)
    - Task creation, correspondence linking, lifecycle progression (New -> In Progress -> Completed), rejection, overdue flag, out-of-office delegation.
14. **ACM-14 - Dashboard and Notifications** (`tests/pages/acm-14-dashboard-and-notifications`)
    - Real-time counters verification, quick actions, global search across all modules, in-portal notifications.
15. **ACM-15 - Reports and Audit Log** (`tests/pages/acm-15-reports-and-audit-log`)
    - Incoming/outgoing registers, PDF export, date validation, daily summary email, audit log of all user events.
16. **ACM-16 - Audit Log Coverage** (`tests/pages/acm-16-audit-log-coverage`)
    - Complete audit coverage: session, create/update/delete, access control, data access, denials, retention, search,
      labels, on/off switch, the filters of 'سجل التدقيق' and one case per 'نوع العنصر' (TC272-TC291). Available since
      2026-12-16 (the person). Cases act as Claude's own disposable test admin, never the .env admin. Cases that need OTP,
      the 90-day / 2-year retention runs, switching the audit off or the developer's build stay "Not automated yet".

---

## Safety & Operating Rules

1. **Safety:** Never commit passwords or tokens. `.env` stays on the local computer.
2. **Data Isolation:**
   - **Club seed data (real, kept):** the Al-Hawar club ('نادى الحوار' / Al-Hawar Club) uses the portal, so its
     departments, persons, users and external entities are real names under the existing 'نادى الحوار' entity. They
     are made once, found by name on later runs and never deleted by a test (team decision, 2026-11-17).
   - **Kept archive:** ACM-08 archives into one kept folder set and template (Arabic names ending ' (دائم)', see
     `keptArchive` / `keptName` in `test-data/acm/acm.data.ts`). The server never deletes a folder that has held an archived
     document, so a per-run set would stay behind every time.
   - **A case's own records** (correspondence, tasks, messages, entities, folders a case invents): real Arabic names of
     Hawar Sports Club ('نادي الحوار الرياضي') followed by the case number - `autoName(runId, 'إدارة الكرة')` gives
     'إدارة الكرة /17'; only user names and e-mails are Latin (`hawar-<key>-17`). The number grows by one per case
     (runtime/acm-run-number.txt on each computer), so no name repeats. Remove them after the case (the `cleanup`
     fixture); clean-ups match ' /<number>' exactly (`isOfRun`), never a plain "contains" (team decision, 2026-12-07).
3. **Dashboard:** the portal's dashboard ('اللوحة الرئيسية') is hidden. Cases that go through it are marked not
   applicable (`tests/pages/<page>/not-applicable.json`) and are not run.
4. **Verdicts & Reviews:** Reviewers submit verdicts (`tests/pages/*/review.json`) via the dashboard. Update tests to match confirmed application behavior.
5. **Hand-over Verification:**
   ```bash
   npm run check        # type check + eslint
   npm run test:unit    # verify specs match sheets
   npm run story:check  # check story test coverage
   npx playwright test --list
   ```
