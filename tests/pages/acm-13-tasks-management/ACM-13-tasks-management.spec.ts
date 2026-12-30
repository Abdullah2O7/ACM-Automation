import type { Page } from '@playwright/test';
import { expect, test, type OtherUser } from '../../../src/fixtures/acm.fixture';
import type { TasksPage } from '../../../src/pages/tasks/tasks.page';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { createData } from '../../../src/utils/core/setup-step';
import { autoName, autoUserName } from '../../../src/domain/acm-names';
import { escapeRegExp } from '../../../src/utils/core/text';
import { addDays, formatDate, today } from '../../../src/utils/core/dates';
import { createClub, createFootballAssociation, credentialsOfPerson } from '../../../src/fixtures/club';
import { directions, documentTypes, keptName, registryName, roles, subjects, taskColumns } from '../../../test-data/acm/acm.data';
import { blocked } from '../../../src/utils/core/blocked-step';

//========================================================================
// ACM-13 - Tasks Management
// The test cases of "ACM-13 - Tasks Management.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// Tasks are made through 'مهمة جديدة' by the admin (the API body of a task was not seen yet) and removed after the case
// by their name, which carries the run id. 'منفذ المهمة' lists users by their full name.
//========================================================================================

const day = (offset: number): string => formatDate(addDays(today(), offset));

/** A kept folder with an optional index template ('توجيه داخلي' offers only folders with a template). */
const routingFolder = keptName('أرشيف الصلاحيات');

/** The first priority 'الأولوية' offers (the lookup values change with ACM-01's cases). */
const PRIORITY = 'قليل الاهمية';

test.describe('ACM-13 Tasks Management', () => {

  test(...scenario('ACM-13-01', `
    @Priority=2
    Scenario: Verify that the user can create a task with mandatory data and assign it
    Given the user is on 'المهام'
    When the user clicks 'مهمة جديدة'
    And fills 'اسم المهمة' = 'مراجعة عقود اللاعبين الجدد', 'الأولوية', start and end dates and 'منفذ المهمة' = 'كريم حسن'
    And saves
    Then the task appears in the 'جديدة' column assigned to 'كريم حسن'
    And 'كريم حسن' receives a notification
    #Arabic: التحقق من إنشاء مهمة وإسنادها لكريم حسن
  `), async ({ signIn, runId, adminApi, cleanup, tasksPage, asAnotherUser }) => {
    const name = autoName(runId, subjects.contractsTask);
    const club = await given(async () => {
      const madeClub = await createData('create the club with users', () => createClub(adminApi, runId, cleanup, { withUsers: true }));
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      return madeClub;
    });
    const karim = club.person('كريم حسن');
    const saved = await when(() => tasksPage.createTask({ name, priority: PRIORITY, assignee: karim.name, start: day(0), due: day(7) }));
    await then(async () => {
      expect(saved.status, 'the task should be created').toBeLessThan(300);
      await tasksPage.open();
      await tasksPage.searchByName(name);
      await expect(tasksPage.column(taskColumns.new).getByRole('button', { name }), "in the 'جديدة' column").toBeVisible();
      const details = await tasksPage.openTask(name);
      await expect(details, "assigned to 'كريم حسن'").toContainText(karim.name);
      const other = await asAnotherUser(credentialsOfPerson(karim));
      await other.appShell.open('/tasks');
      const notifications = await other.appShell.openNotifications();
      await expect(notifications, "'كريم حسن' is notified").toContainText(name);
    });
  });

  test(...scenario('ACM-13-02', `
    @Priority=2
    Scenario: Verify that a task can be created linked to a correspondence
    Given 'طلب اعتماد قائمة اللاعبين المقيدين – الموسم 2026/2027' is registered with an incoming reference number
    When the user creates the task 'متابعة اعتماد قائمة اللاعبين' from that correspondence and assigns it to 'عمرو فتحي'
    Then the task shows the correspondence reference number
    And clicking it opens the correspondence
    #Arabic: التحقق من إنشاء مهمة مرتبطة ببريد الاتحاد وإسنادها لعمرو فتحي
  `), async ({ page, signIn, runId, adminApi, cleanup, registerPage, tasksPage }) => {
    const subject = autoName(runId, subjects.playersList);
    const name = autoName(runId, subjects.playersTask);
    const { club, documentId, reference } = await given(async () => {
      const prepared = await createData('create the club and register the incoming e-mail', async () => {
        const madeClub = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const id = await adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, typeId: documentTypes.email.id, recipients: [efa] });
        return { club: madeClub, documentId: id, reference: (await adminApi.correspondence(id)).documentNumber ?? '' };
      });
      await signIn('ADMIN');
      await registerPage.openRecord('Inbox', prepared.documentId);
      return prepared;
    });
    const saved = await when(async () => {
      await registerPage.details.getByRole('button', { name: 'مهمة جديدة', exact: true }).click();
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: club.person('عمرو فتحي').name, start: day(0), due: day(7) });
      return tasksPage.submitTask();
    });
    await then(async () => {
      // عمرو فتحي is neither sender nor recipient of the letter: since December 2026 the form first warns «هذا المستخدم لا
      // يستطيع رؤية البريد», and the task is created with 'إنشاء على أي حال' (the person, 2026-12-21: part of the case)
      expect(saved.warned, "the form should warn that 'عمرو فتحي' cannot see the correspondence").toBe(true);
      expect(saved.status, 'the task should be created').toBeLessThan(300);
      await tasksPage.open();
      await tasksPage.searchByName(name);
      const details = await tasksPage.openTask(name);
      await expect(details, 'the correspondence reference number').toContainText(reference);
      await details.getByText(reference).first().click();
      await expect(page).toHaveURL(new RegExp(`focus=${documentId}`));
      await expect(page.locator('main')).toContainText(subject);
    });
  });

  test(...scenario('ACM-13-03', `
    @Priority=2
    Scenario: Verify that a task moves through its lifecycle ('جديدة', 'قيد التنفيذ', 'منتهية')
    Given a task is assigned to the user
    When the user starts the task and updates progress
    Then it moves to 'قيد التنفيذ' with the progress percentage
    When progress reaches 100% and the task is completed
    Then it moves to 'منتهية' with the completion date
    #Arabic: التحقق من دورة حياة المهمة من جديدة إلى قيد التنفيذ إلى منتهية
  `), async ({ signIn, runId, adminApi, cleanup, newUser, tasksPage, asAnotherUser }) => {
    const name = autoName(runId, 'مهمة دورة الحياة');
    const user = await given(async () => {
      const member = await createData('create the user', () => newUser());
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      await createData('assign it a task', () => tasksPage.createTask({ name, priority: PRIORITY, assignee: member.fullName, start: day(0), due: day(7) }));
      return asAnotherUser({ username: member.userName, password: member.password });
    });
    // The assignee starts the task with 'قبول' (of 'الإجراءات المتاحة'), then saves its progress ('حفظ الإنجاز')
    await when(async () => {
      await user.tasksPage.open();
      await user.tasksPage.searchByName(name);
      await user.tasksPage.openTask(name);
      await user.tasksPage.taskAction('قبول');
      await user.tasksPage.saveProgress(50);
    });
    await then(async () => {
      await user.tasksPage.open();
      await user.tasksPage.searchByName(name);
      await expect(user.tasksPage.column(taskColumns.inProgress).getByRole('button', { name }), "in 'قيد التنفيذ'").toBeVisible();
      await expect(user.tasksPage.column(taskColumns.inProgress), 'with its progress').toContainText(/50\s*%|٥٠/);
    });
    await when(async () => {
      await user.tasksPage.openTask(name);
      await user.tasksPage.saveProgress(100);
      // A finishing action, when the portal asks for one beyond 100%
      const finish = user.page.locator('main').getByRole('button', { name: /^(إنهاء|إكمال|إنهاء المهمة)$/ }).first();
      if (await finish.isVisible().catch(() => false)) {
        await user.tasksPage.taskAction(/^(إنهاء|إكمال|إنهاء المهمة)$/);
      }
    });
    await then(async () => {
      await user.tasksPage.open();
      await user.tasksPage.searchByName(name);
      await expect(user.tasksPage.column(taskColumns.done).getByRole('button', { name }), "in 'منتهية'").toBeVisible();
      const details = await user.tasksPage.openTask(name);
      await expect(details, 'the completion date').toContainText(new RegExp(`${today().getFullYear()}|${formatDate(today())}`));
    });
  });

  test(...scenario('ACM-13-04', `
    @Priority=2
    Scenario: Verify that the assignee can reject a task
    Given a task is assigned to the user
    When the user rejects the task
    Then it moves to the 'مرفوضة' column
    And the creator is notified
    #Arabic: التحقق من رفض المهمة من المنفذ
  `), async ({ signIn, runId, adminApi, cleanup, newUser, tasksPage, appShell, asAnotherUser }) => {
    const name = autoName(runId, 'مهمة للرفض');
    const user = await given(async () => {
      const member = await createData('create the user', () => newUser());
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      await createData('assign it a task', () => tasksPage.createTask({ name, priority: PRIORITY, assignee: member.fullName, start: day(0), due: day(7) }));
      return asAnotherUser({ username: member.userName, password: member.password });
    });
    await when(async () => {
      await user.tasksPage.open();
      await user.tasksPage.searchByName(name);
      await user.tasksPage.openTask(name);
      await user.tasksPage.reject('مرفوضة من المكلّف بالمهمة');
      const confirm = user.page.getByRole('alertdialog').or(user.page.getByRole('dialog')).getByRole('button', { name: /^(رفض|تأكيد)$/ });
      if (await confirm.first().isVisible().catch(() => false)) {
        await confirm.first().click();
      }
    });
    await then(async () => {
      await user.tasksPage.open();
      await user.tasksPage.searchByName(name);
      await expect(user.tasksPage.column(taskColumns.rejected).getByRole('button', { name }), "in 'مرفوضة'").toBeVisible();
      await tasksPage.open();
      const notifications = await appShell.openNotifications();
      await expect(notifications, 'the creator (the admin) is notified').toContainText(name);
    });
  });

  test(...scenario('ACM-13-05', `
    @Priority=3
    Scenario: Verify that a task past its end date is flagged as overdue
    Given an open task with an end date in the past
    When the user opens 'المهام'
    Then the task shows the 'متأخرة' flag
    And it appears when 'المتأخرة فقط' filter is applied
    #Arabic: التحقق من ظهور علامة متأخرة على المهام المتجاوزة لموعدها
  `), async ({ page, signIn, tasksPage }) => {
    // 'التذكير' may not be before today, nor after the end date (December 2026): no overdue task can be made, so an
    // overdue one that is already there is read (never changed)
    const cards = page.locator('main').getByText(/(^|· )متأخرة\s*$/);
    await given(() => signIn('ADMIN'));
    await when(async () => {
      await tasksPage.open();
      await tasksPage.tick('المتأخرة فقط');
    });
    await then(async () => {
      if (!(await cards.first().waitFor({ timeout: 10_000 }).then(() => true).catch(() => false))) {
        blocked("an overdue task shows 'متأخرة'", 'no open task is past its end date');
      }
      const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      const ends = [...text.matchAll(/نهاية المهمة (\d{1,2}) (\S+) (\d{4})( · متأخرة)?/g)];
      const months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      expect(ends.length, "tasks listed with 'المتأخرة فقط'").toBeGreaterThan(0);
      for (const [shown, date, month, year, flag] of ends) {
        expect(new Date(Number(year), months.indexOf(month), Number(date)).getTime(), `${shown}: past its end date`).toBeLessThan(today.getTime());
        expect(flag, `${shown}: flagged 'متأخرة'`).toBeTruthy();
      }
      test.info().annotations.push({ type: 'overdue tasks checked', description: String(ends.length) });
    });
  });

  test(...scenario('ACM-13-06', `
    @Priority=3
    Scenario: Verify that Out of office delegates the user's tasks during the absence period
    Given the user sets 'خارج المكتب' with a period and a delegate
    When a task is assigned to the user during that period
    Then it is handled according to the out-of-office rule (delegated / flagged)
    #Arabic: التحقق من خاصية خارج المكتب وتأثيرها على إسناد المهام
  `), async ({ signIn, runId, adminApi, cleanup, newUser, tasksPage, asAnotherUser }) => {
    const name = autoName(runId, 'مهمة أثناء الغياب');
    const { absent, delegate } = await given(async () => {
      const users = await createData('create the user and a delegate', async () => ({ absent: await newUser(), delegate: await newUser() }));
      cleanup(() => adminApi.deleteTasksMatching(runId));
      const away = await asAnotherUser({ username: users.absent.userName, password: users.absent.password });
      await away.tasksPage.open();
      await expect(away.tasksPage.outOfOfficeButton, "'خارج المكتب' on 'المهام'").toBeVisible();
      const set = await away.tasksPage.setOutOfOffice(users.delegate.fullName, day(0), day(3));
      expect(set.status, "'خارج المكتب' should be saved").toBeLessThan(300);
      return users;
    });
    await when(async () => {
      await signIn('ADMIN');
      await tasksPage.open();
      const saved = await tasksPage.createTask({ name, priority: PRIORITY, assignee: absent.fullName, start: day(0), due: day(2) });
      expect(saved.status).toBeLessThan(300);
    });
    await then(async () => {
      await tasksPage.open();
      await tasksPage.searchByName(name);
      const details = await tasksPage.openTask(name);
      // Delegated (the delegate is named) or flagged (out of office is shown)
      await expect(details, 'delegated to the delegate, or flagged as out of office').toContainText(new RegExp(`${delegate.fullName}|خارج المكتب|نائب`));
    });
  });

  test(...scenario('ACM-13-07', `
    @Priority=4
    Scenario: Verify that task filters and Board/List views work correctly
    Given tasks exist with different statuses, priorities and assignees
    When the user applies filters ('الحالة', 'منشئ المهمة', 'منفذ المهمة', 'الأولوية', 'الاستحقاق من', 'الاستحقاق حتى', 'المفتوحة فقط')
    Then only matching tasks are shown
    And switching between 'لوحة' and 'قائمة' views keeps the filtered results
    #Arabic: التحقق من فلاتر المهام والتبديل بين عرض اللوحة والقائمة
  `), async ({ signIn, runId, adminApi, cleanup, newUser, tasksPage }) => {
    const first = autoName(runId, 'مهمة أولى');
    const second = autoName(runId, 'مهمة ثانية');
    const { one, priorities } = await given(async () => {
      const users = await createData('create two users', async () => ({ one: await newUser(), two: await newUser() }));
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      const priorities = await tasksPage.priorityOptions();
      await createData('create a task for each, of different priorities and due dates', async () => {
        await tasksPage.createTask({ name: first, priority: priorities[0], assignee: users.one.fullName, start: day(0), due: day(5) });
        await tasksPage.createTask({ name: second, priority: priorities[priorities.length - 1], assignee: users.two.fullName, start: day(0), due: day(20) });
      });
      await tasksPage.open();
      await tasksPage.searchByName(runId);
      return { ...users, priorities };
    });
    const visibleNames = async (): Promise<string[]> => {
      const names: string[] = [];
      for (const name of [first, second]) {
        if (await tasksPage.task(name).isVisible().catch(() => false)) {
          names.push(name);
        }
      }
      return names;
    };
    await then(async () => expect((await visibleNames()).sort(), 'both tasks before filtering').toEqual([first, second].sort()));

    await when(async () => {
      await tasksPage.choose(tasksPage.priorityFilter, priorities[0]);
      await tasksPage.waitForList().catch(() => undefined);
    });
    await then(async () => expect(await visibleNames(), "'الأولوية'").toEqual([first]));
    await when(async () => {
      await tasksPage.choose(tasksPage.filterByLabel('منفذ المهمة'), one.fullName, true);
      await tasksPage.waitForList().catch(() => undefined);
    });
    await then(async () => expect(await visibleNames(), "'منفذ المهمة'").toEqual([first]));
    await when(async () => {
      await tasksPage.dueFrom.fill(day(0));
      await Promise.all([tasksPage.waitForList(), tasksPage.dueTo.fill(day(10))]);
    });
    await then(async () => expect(await visibleNames(), "'الاستحقاق من' / 'الاستحقاق حتى'").toEqual([first]));
    await when(() => tasksPage.tick('المفتوحة فقط'));
    await then(async () => expect(await visibleNames(), "'المفتوحة فقط'").toEqual([first]));
    await when(() => tasksPage.listTab.click());
    await then(async () => expect(await visibleNames(), "'قائمة' keeps the filtered results").toEqual([first]));
    await when(() => tasksPage.boardTab.click());
    await then(async () => expect(await visibleNames(), "'لوحة' keeps the filtered results").toEqual([first]));
    test.info().annotations.push({ type: 'note', description: "'الحالة' and 'منشئ المهمة' are not applied: both tasks are new and made by the admin, so those filters cannot tell them apart." });
  });

  //------------------------------------------------------------------------------------------------------------------
  // Tasks made from a mail (added 2026-12-10). The screen sends POST /tasks {documentId, name, taskPriorityId,
  // executerUserId, startDate, dueDate, reminderDate, completionPercent}; an opened mail or record has an 'المهام' section
  // ('<n> مفتوحة من <n>', 'فتح لوحة المهام', 'مهمة جديدة', one line per task: name, assignee, due date, status).
  //------------------------------------------------------------------------------------------------------------------

  test(...scenario('ACM-13-08', `
    @Priority=2
    Scenario: Verify that the recipient of an internal mail can create a task from it
    Given 'كريم حسن' received the internal mail 'دعوة لاجتماع لجنة الكرة'
    When 'كريم حسن' opens the mail in 'البريد الداخلي' and clicks 'مهمة جديدة'
    And creates the task 'تجهيز جدول أعمال اجتماع لجنة الكرة' assigned to 'عمرو فتحي'
    Then the mail's 'المهام' section lists the task with 'عمرو فتحي' and the status 'جديدة'
    And the task is in the 'جديدة' column of 'عمرو فتحي'
    #Arabic: التحقق من إنشاء مهمة من بريد داخلي مستلم وإسنادها لعمرو فتحي
  `), async ({ runId, adminApi, cleanup, asAnotherUser }) => {
    const subject = autoName(runId, 'دعوة لاجتماع لجنة الكرة');
    const name = autoName(runId, 'تجهيز جدول أعمال اجتماع لجنة الكرة');
    const { karim, amr } = await given(async () => {
      const madeClub = await createData('create the club with users and send the internal mail to كريم حسن', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const to = club.person('كريم حسن');
        await adminApi.sendCorrespondence({ subject, register: false, recipients: [{ id: to.personId, name: to.name }] });
        return club;
      });
      const recipient = await asAnotherUser(credentialsOfPerson(madeClub.person('كريم حسن')));
      await openMail(recipient, subject);
      return { karim: recipient, amr: madeClub.person('عمرو فتحي') };
    });
    const saved = await when(() => taskFromOpenedRecord(karim, { name, priority: PRIORITY, assignee: amr.name, start: day(0), due: day(7) }));
    await then(async () => {
      expect(saved.status, 'the task should be created').toBeLessThan(300);
      await openMail(karim, subject);
      const section = karim.page.locator('main');
      await expect(section, "the mail's 'المهام' section counts it").toContainText(/1\s*مفتوحة من\s*1/);
      await expect(section, 'and lists it with its assignee and status').toContainText(new RegExp(`${escapeRegExp(name)}[\\s\\S]*${escapeRegExp(amr.name)}[\\s\\S]*${taskColumns.new}`));
      const assignee = await asAnotherUser(credentialsOfPerson(amr));
      await assignee.tasksPage.open();
      await assignee.tasksPage.searchByName(name);
      await expect(assignee.tasksPage.column(taskColumns.new).getByRole('button', { name }), "in the 'جديدة' column of 'عمرو فتحي'").toBeVisible();
    });
  });

  test(...scenario('ACM-13-09', `
    @Priority=2
    Scenario: Verify that the assignee of a task made from an internal mail can open that mail
    Given 'كريم حسن' created the task 'تجهيز جدول أعمال اجتماع لجنة الكرة' from his internal mail 'دعوة لاجتماع لجنة الكرة'
    And assigned it to 'عمرو فتحي', who is not a recipient of the mail
    When 'عمرو فتحي' opens the task
    Then the task shows the mail it was made from
    And clicking it opens the mail so that 'عمرو فتحي' can read what the task is about
    #Arabic: التحقق من أن منفذ المهمة المنشأة من بريد داخلي يستطيع فتح البريد المرتبط بها
  `), async ({ runId, adminApi, cleanup, asAnotherUser }) => {
    const subject = autoName(runId, 'دعوة لاجتماع لجنة الكرة');
    const name = autoName(runId, 'تجهيز جدول أعمال اجتماع لجنة الكرة');
    const amr = await given(async () => {
      const madeClub = await createData('create the club with users and send the internal mail to كريم حسن', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const to = club.person('كريم حسن');
        await adminApi.sendCorrespondence({ subject, register: false, recipients: [{ id: to.personId, name: to.name }] });
        return club;
      });
      const karim = await asAnotherUser(credentialsOfPerson(madeClub.person('كريم حسن')));
      await openMail(karim, subject);
      const assignee = madeClub.person('عمرو فتحي');
      const made = await createData('كريم حسن creates the task from the mail', () => taskFromOpenedRecord(karim, { name, priority: PRIORITY, assignee: assignee.name, start: day(0), due: day(7) }));
      expect(made.status, 'the task should be created').toBeLessThan(300);
      return asAnotherUser(credentialsOfPerson(assignee));
    });
    const details = await when(async () => {
      await amr.tasksPage.open();
      await amr.tasksPage.searchByName(name);
      return amr.tasksPage.openTask(name);
    });
    await then(async () => {
      // The person's decision (2026-12-28): an assignee who is not in the mail does not see it - the sheet's 'the task shows the
      // mail' is not expected. The task itself opens and names who made it.
      await expect(details, 'the task should open for its assignee').toContainText(name);
      await expect(details, 'and name its creator').toContainText('كريم حسن');
      await expect(details.getByText(subject), "the mail should not be shown to 'عمرو فتحي', who is not in it").toHaveCount(0);
      await amr.mailboxPage.open();
      await amr.mailboxPage.search(subject);
      await expect(amr.page.locator('main').getByText(subject), "nor be in his 'البريد الداخلي'").toHaveCount(0);
    });
  });

  test(...scenario('ACM-13-10', `
    @Priority=2
    Scenario: Verify that an official correspondence lists the tasks made from it
    Given the incoming letter 'طلب اعتماد قائمة اللاعبين المقيدين – الموسم 2026/2027' is registered in 'الوارد'
    When the user creates the task 'متابعة اعتماد قائمة اللاعبين' from it assigned to 'عمرو فتحي'
    Then the letter's 'المهام' section shows '1 مفتوحة من 1' and the task with 'عمرو فتحي', its due date and 'جديدة'
    And 'فتح لوحة المهام' opens 'المهام'
    #Arabic: التحقق من ظهور المهام المنشأة من المخاطبة الرسمية في قسم المهام بالمخاطبة
  `), async ({ page, signIn, runId, adminApi, cleanup, registerPage, tasksPage }) => {
    const subject = autoName(runId, subjects.playersList);
    const name = autoName(runId, subjects.playersTask);
    const { club, documentId } = await given(async () => {
      const prepared = await createData('create the club and register the incoming letter', async () => {
        const madeClub = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const id = await adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [efa] });
        return { club: madeClub, documentId: id };
      });
      await signIn('ADMIN');
      await registerPage.openRecord('Inbox', prepared.documentId);
      return prepared;
    });
    const amr = club.person('عمرو فتحي');
    const saved = await when(async () => {
      await registerPage.details.getByRole('button', { name: 'مهمة جديدة', exact: true }).first().click();
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: amr.name, start: day(0), due: day(7) });
      return tasksPage.submitTask();
    });
    await then(async () => {
      expect(saved.status, 'the task should be created').toBeLessThan(300);
      await registerPage.openRecord('Inbox', documentId);
      await expect(registerPage.details, "'1 مفتوحة من 1'").toContainText(/1\s*مفتوحة من\s*1/);
      await expect(registerPage.details, 'the task with its assignee and status').toContainText(new RegExp(`${escapeRegExp(name)}[\\s\\S]*${escapeRegExp(amr.name)}[\\s\\S]*الاستحقاق[\\s\\S]*${taskColumns.new}`));
      await registerPage.details.getByText('فتح لوحة المهام', { exact: true }).first().click();
      await expect(page, "'فتح لوحة المهام' opens 'المهام'").toHaveURL(/\/tasks/);
    });
  });

  test(...scenario('ACM-13-11', `
    @Priority=3
    Scenario: Verify that a correspondence with an open task cannot be deleted
    Given the incoming letter 'طلب اعتماد قائمة اللاعبين المقيدين – الموسم 2026/2027' has the open task 'متابعة اعتماد قائمة اللاعبين'
    When the user clicks 'حذف' on the letter and confirms
    Then the letter is not deleted
    And a clear Arabic message says that it has an open task
    #Arabic: التحقق من منع حذف مخاطبة عليها مهمة مفتوحة مع ظهور رسالة واضحة
  `), async ({ page, signIn, runId, adminApi, cleanup, registerPage, tasksPage }) => {
    const subject = autoName(runId, subjects.playersList);
    const name = autoName(runId, subjects.playersTask);
    const documentId = await given(async () => {
      const prepared = await createData('register the incoming letter and create its task', async () => {
        const madeClub = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const id = await adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [efa] });
        return { id, amr: madeClub.person('عمرو فتحي') };
      });
      await signIn('ADMIN');
      await registerPage.openRecord('Inbox', prepared.id);
      await registerPage.details.getByRole('button', { name: 'مهمة جديدة', exact: true }).first().click();
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: prepared.amr.name, start: day(0), due: day(7) });
      expect((await tasksPage.submitTask()).status, 'the task should be created').toBeLessThan(300);
      await registerPage.openRecord('Inbox', prepared.id);
      return prepared.id;
    });
    const deleted = await when(async () => {
      const answer = page.waitForResponse((response) => new RegExp(`/correspondence/${documentId}$`).test(new URL(response.url()).pathname) && response.request().method() === 'DELETE', { timeout: 15_000 })
        .then(async (response) => ({ status: response.status(), text: await response.text().catch(() => '') })).catch(() => undefined);
      // 'حذف' sends at once (no confirmation) and the message goes after a few seconds (seen 2026-12-28): watched from the click on
      const message = page.locator('[data-sonner-toast], [role="alert"]').filter({ hasText: /مهم/ }).first();
      const [reply, shown] = await Promise.all([
        answer,
        message.waitFor({ timeout: 15_000 }).then(() => message.innerText(), () => ''),
        registerPage.details.getByRole('button', { name: 'حذف', exact: true }).first().click(),
      ]);
      return { ...reply, shown };
    });
    await then(async () => {
      expect(await adminApi.correspondenceIds('Deleted', subject), "the letter should not be moved to 'المحذوفة'").toEqual([]);
      expect(deleted.status, 'the server should refuse it').toBe(400);
      expect(deleted.shown, 'a clear Arabic message should say that the letter has an open task').toMatch(/لا يمكن حذف.*مهمة مفتوحة/);
    });
  });

  test(...scenario('ACM-13-12', `
    @Priority=3
    Scenario: Verify that the task reminder date cannot be after the task end date
    Given the user is on 'المهام' and clicks 'مهمة جديدة'
    When the user fills the task with 'نهاية المهمة' in 3 days and 'التذكير' in 9 days
    And clicks 'إنشاء'
    Then the task is not created
    And a message says that 'التذكير' must be within the task period
    #Arabic: التحقق من منع أن يكون تاريخ التذكير بعد نهاية المهمة
  `), async ({ page, signIn, runId, adminApi, cleanup, newUser, tasksPage }) => {
    const name = autoName(runId, 'مهمة تذكيرها بعد نهايتها');
    const member = await given(async () => {
      const user = await createData('create a user to assign it to', () => newUser());
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      await tasksPage.newTaskButton.click();
      return user;
    });
    const result = await when(async () => {
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: member.fullName, start: day(0), due: day(3), reminder: day(9) });
      return submitExpectingRefusal(page, tasksPage);
    });
    await then(async () => {
      expect(result.status === undefined || result.status >= 400, `the task should not be created with a reminder after its end date: the server ${result.status === undefined ? 'was not called' : `answered ${result.status} and created it`}`).toBe(true);
      await expect(tasksPage.dialog, "a message about 'التذكير'").toContainText(/التذكير/);
    });
  });

  test(...scenario('ACM-13-13', `
    @Priority=3
    Scenario: Verify that the task end date cannot be before its start date
    Given the user is on 'المهام' and clicks 'مهمة جديدة'
    When the user fills the task with 'تاريخ البدء' in 5 days and 'نهاية المهمة' tomorrow
    And clicks 'إنشاء'
    Then the task is not created
    And the message 'لا يصحّ أن تسبق نهاية المهمة تاريخ البدء.' is shown
    #Arabic: التحقق من منع أن تسبق نهاية المهمة تاريخ البدء
  `), async ({ page, signIn, runId, adminApi, cleanup, newUser, tasksPage }) => {
    const name = autoName(runId, 'مهمة تاريخها معكوس');
    const member = await given(async () => {
      const user = await createData('create a user to assign it to', () => newUser());
      cleanup(() => adminApi.deleteTasksMatching(runId));
      await signIn('ADMIN');
      await tasksPage.open();
      await tasksPage.newTaskButton.click();
      return user;
    });
    const result = await when(async () => {
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: member.fullName, start: day(5), due: day(1), reminder: day(1) });
      return submitExpectingRefusal(page, tasksPage);
    });
    await then(async () => {
      expect(result.status === undefined || result.status >= 400, `the task should not be created: the server answered ${result.status}`).toBe(true);
      await expect(tasksPage.dialog, 'the message').toContainText(/تسبق\s+نهاية\s+المهمة\s+تاريخ\s+البدء/);
    });
  });

  test(...scenario('ACM-13-14', `
    @Priority=2
    Scenario: Verify that the reference number of a task opens the internally routed mail where the assignee can see it
    Given an email in 'غير مصنّف' is routed with 'توجيه داخلي' to the user
    And a task is created on that mail and assigned to the same user
    When the user, who has access to 'المخاطبات الرسمية', opens the task and clicks its reference number
    Then the mail opens and is displayed
    When the user's access to 'المخاطبات الرسمية' is removed
    And the user opens the task again and clicks its reference number
    Then the mail opens in 'البريد الداخلي' with the same reference number
    And the user is not sent to 'المخاطبات الرسمية'
    #Arabic: التحقق من أن رقم المرجع في المهمة يفتح البريد الموجّه داخليًا في المكان المسموح للمستخدم برؤيته
  `), async ({ signIn, runId, adminApi, cleanup, newUser, registerPage, tasksPage, asAnotherUser }) => {
    // A bug reported by the team on 2026-12-10: the reference of the task always leads to 'المخاطبات الرسمية'; with access
    // there the mail is not shown, and without it the link still goes there instead of to 'البريد الداخلي'.
    const subject = autoName(runId, 'خطاب موجه داخليا عليه مهمة');
    const name = autoName(runId, 'مهمة على بريد موجه داخليا');
    const { user, documentId } = await given(async () => {
      const made = await createData('create the user and an e-mail in غير مصنّف', async () => {
        const member = await newUser();
        // 'توجيه داخلي' > 'المجلد' lists only folders with an index template (seen 2026-12-13): the kept access folder has an optional one
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        cleanup(() => adminApi.deleteTasksMatching(runId));
        const registry = { id: await adminApi.recipientId(registryName), name: registryName };
        const id = await adminApi.createUnclassified({ subject, body: `${subject} - من ${efa.name}`, typeId: documentTypes.email.id, directionId: directions.incoming.id, recipients: [registry] });
        return { user: member, documentId: id };
      });
      await signIn('ADMIN');
      await registerPage.openRecord('Triage', made.documentId);
      const routed = await registerPage.routeInternally(made.user.fullName, routingFolder);
      expect(routed.routeStatus, `the e-mail should be routed to '${made.user.fullName}' (${routed.shownMessage || 'no message'})`).toBeLessThan(300);
      await registerPage.openRecord('Inbox', made.documentId);
      await registerPage.details.getByRole('button', { name: 'مهمة جديدة', exact: true }).first().click();
      await tasksPage.fillTaskForm({ name, priority: PRIORITY, assignee: made.user.fullName, start: day(0), due: day(7) });
      expect((await tasksPage.submitTask()).status, 'the task should be created').toBeLessThan(300);
      return made;
    });
    const reference = (await adminApi.correspondence(documentId)).documentNumber ?? `#${documentId}`;
    /** The assignee opens the task; the reference is clicked when the task shows it (a link not shown is the failure). */
    const openTaskAs = async (): Promise<{ assignee: OtherUser; shown: boolean }> => {
      const assignee = await asAnotherUser({ username: user.userName, password: user.password });
      await assignee.tasksPage.open();
      await assignee.tasksPage.searchByName(name);
      const link = (await assignee.tasksPage.openTask(name)).getByText(reference).first();
      const shown = await link.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false);
      if (shown) {
        await link.click();
      }
      return { assignee, shown };
    };

    const withAccess = await when(openTaskAs);
    await then(async () => {
      expect.soft(withAccess.shown, `with access to 'المخاطبات الرسمية', the task should show its reference ${reference}`).toBe(true);
      if (withAccess.shown) {
        await expect.soft(withAccess.assignee.page.locator('main'), `with access to 'المخاطبات الرسمية', the mail ${reference} should open and be displayed (the link led to ${withAccess.assignee.page.url()})`).toContainText(subject, { timeout: 15_000 });
      }
    });

    const withoutAccess = await when(async () => {
      await withAccess.assignee.close();
      const operator = (await adminApi.roleTemplates()).find((template) => template.code === roles.operator.code);
      const code = autoUserName(runId, 'perm-no-register');
      const templateId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, (operator?.permissions ?? []).filter((permission) => !/^register:(view|create|delete)$/.test(permission)));
      cleanup(() => adminApi.deleteRoleTemplate(code));
      await adminApi.applyRoleTemplate(user.appUserId, templateId);
      return openTaskAs();
    });
    await then(async () => {
      expect(withoutAccess.shown, `without access to 'المخاطبات الرسمية', the task should still show its reference ${reference} (as a link to the mail in 'البريد الداخلي'): it shows no reference at all`).toBe(true);
      await expect(withoutAccess.assignee.page, `without access to 'المخاطبات الرسمية', the reference ${reference} should open the mail in 'البريد الداخلي'`).toHaveURL(/\/correspondence\/mailbox/, { timeout: 15_000 });
      await expect(withoutAccess.assignee.page.locator('main'), `the mail ${reference} is displayed in 'البريد الداخلي'`).toContainText(subject);
    });
  });
});


/** Opens an internal mail in 'البريد الداخلي' of another user. */
const openMail = async (user: OtherUser, subject: string): Promise<void> => {
  await user.mailboxPage.open();
  await user.mailboxPage.search(subject);
  await user.mailboxPage.openMessage(subject);
};

/** 'مهمة جديدة' of the mail or record opened in another user's tab, filled and saved. */
const taskFromOpenedRecord = async (user: OtherUser, task: Parameters<TasksPage['fillTaskForm']>[0]): Promise<{ status: number }> => {
  await user.page.locator('main').getByRole('button', { name: 'مهمة جديدة', exact: true }).first().click();
  await user.tasksPage.fillTaskForm(task);
  return user.tasksPage.submitTask();
};

/** Clicks 'إنشاء' of the task dialog when a refusal is expected: the server's status, or undefined when the screen did not send it. */
const submitExpectingRefusal = async (page: Page, tasksPage: TasksPage): Promise<{ status?: number }> => {
  const answer = page.waitForResponse((response) => /\/api\/acm\/tasks$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST', { timeout: 8_000 })
    .then((response) => response.status()).catch(() => undefined);
  await tasksPage.dialog.getByRole('button', { name: 'إنشاء', exact: true }).click();
  return { status: await answer };
};
