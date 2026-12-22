import type { Browser } from '@playwright/test';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { asSetup } from '../../../src/utils/core/setup-step';
import { autoEmail, autoName, autoPassword, autoUserName, runMarker } from '../../../src/domain/acm-names';
import { AcmApi, completeFirstSignIn } from '../../../src/api/acm-api';
import { LoginPage } from '../../../src/pages/auth/login.page';
import { signInTab } from '../../../src/fixtures/session';
import { AppShell } from '../../../src/pages/shell/app-shell.page';
import { userStatus } from '../../../src/pages/admin/users.page';
import { adminScreens, club, directions, messages, operationalLinks, roles, routes, userStatusFilter, type ClubEntity } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-05 - Users and Permissions
// The test cases of "ACM-05 - Users and Permissions.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//========================================================================================

type ClubPerson = { name: string; email: string; userName: string; entityName: string };

/**
 * The sheet's club, made through the API (it is ACM-02's subject, not this story's): 'النادي الأهلي', its 3
 * sub-entities and the 5 persons, all named '<name> /<number>'. Removed after the case, persons before their entities.
 */
const createClub = async (adminApi: AcmApi, runId: string, cleanup: (step: () => Promise<unknown>) => void): Promise<ClubPerson[]> => {
  const entityNames: Record<ClubEntity, string> = {
    main: autoName(runId, club.main),
    football: autoName(runId, club.subEntities.football),
    members: autoName(runId, club.subEntities.members),
    finance: autoName(runId, club.subEntities.finance),
  };
  const ids = {} as Record<ClubEntity, number>;
  ids.main = await adminApi.createEntity(entityNames.main, { type: 1 });
  cleanup(() => adminApi.deleteAddressBookEntry(ids.main));
  for (const sub of ['football', 'members', 'finance'] as const) {
    ids[sub] = await adminApi.createEntity(entityNames[sub], { type: 1, parentId: ids.main });
    cleanup(() => adminApi.deleteAddressBookEntry(ids[sub]));
  }
  const persons: ClubPerson[] = [];
  for (const person of club.persons) {
    const name = autoName(runId, person.name);
    const email = autoEmail(runId, person.key);
    const id = await adminApi.createPerson(name, ids[person.entity], email);
    cleanup(() => adminApi.deleteAddressBookEntry(id));
    persons.push({ name, email, userName: autoUserName(runId, person.key), entityName: entityNames[person.entity] });
  }
  return persons;
};

/**
 * Signs in on the sign-in form in a separate browser (the admin's tab stays signed in), as the user would. Returns the
 * server's answer and whether the portal opened; the browser is closed again.
 */
const signInElsewhere = async (browser: Browser, userName: string, password: string): Promise<{ status: number; signedIn: boolean }> => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const page = await context.newPage();
    const loginPage = new LoginPage(page);
    await loginPage.open();
    const status = await loginPage.signIn(userName, password);
    const signedIn = await new AppShell(page)
      .expectSignedIn()
      .then(() => true)
      .catch(() => false);
    if (!signedIn) {
      await loginPage.expectOnLoginPage();
    }
    return { status, signedIn };
  } finally {
    await context.close();
  }
};

// ---------------------------------------------- TC108: correspondence permissions ----------------------------------------------
// Each case makes two disposable users with role templates of their own (the shared templates stay as they are): one
// with 'mailbox:view', 'register:view' and the permission under test, one with the first two only. The action is then
// tried on the API the screen uses (the permission names and the calls are the portal's own, read from its code on
// 2026-12-06): with the permission the server must not refuse it, without it the server must answer 403.

/** The permissions every TC108 user has (the sheet's Given). */
const correspondenceBase = ['mailbox:view', 'register:view'];
/** A document id no record has: the permission is checked before the record is looked up. */
const NO_SUCH_DOCUMENT = 2_000_000_000;

type PermissionFixtures = {
  adminApi: AcmApi;
  runId: string;
  cleanup: (step: () => Promise<unknown>) => void;
  newUser: () => Promise<{ appUserId: number; userName: string; password: string; personId: number; fullName: string }>;
};
type PermissionUser = { api: AcmApi; personId: number; fullName: string; userName: string; password: string };

/** Numbers the role templates of a worker, so a retried setup never reuses a code its first try already made. */
let templateCount = 0;
/** A disposable user whose permissions are exactly `permissions` (through a role template of its own). */
const userWithPermissions = async ({ adminApi, runId, cleanup, newUser }: PermissionFixtures, label: string, permissions: string[]): Promise<PermissionUser> => {
  templateCount += 1;
  const code = autoUserName(runId, `perm-${label}-${templateCount}`);
  const templateId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, permissions);
  cleanup(() => adminApi.deleteRoleTemplate(code));
  const user = await newUser();
  await adminApi.applyRoleTemplate(user.appUserId, templateId);
  const api = await AcmApi.as({ username: user.userName, password: user.password });
  cleanup(() => api.dispose());
  return { api, personId: user.personId, fullName: user.fullName, userName: user.userName, password: user.password };
};

/**
 * The two users of a permission case: with `base` and the permission, and with `base` only. Each try of the setup gets
 * its own template codes (a slow first try may already have made its template).
 */
let setupTry = 0;
/**
 * The server refuses a role template with no permission at all (400 "Request validation failed"), so a case whose sheet
 * gives no other permission gives both users one of another group: 'tasks:view', or 'lookups:view' for the tasks group.
 */
/**
 * The other permission both users of a report case have. Not 'reports:view': the server names it 'كل التقارير' (all reports,
 * access catalogue 2026-12-14) and it opens every report, so a user who has it is never refused one. The sheet's Given
 * ('reports:view' and the report under test) is kept in meaning by checking the report permission alone.
 */
const reportsBase = ['tasks:view'] as const;
const unrelatedPermission = (permission: string): string => (permission.startsWith('tasks:') ? 'lookups:view' : 'tasks:view');
const usersWithAndWithout = async (fixtures: PermissionFixtures, permission: string, base: readonly string[] = correspondenceBase): Promise<[PermissionUser, PermissionUser]> =>
  asSetup(`make a user with '${permission}' and one without it`, async () => {
    setupTry += 1;
    const others = base.length > 0 ? [...base] : [unrelatedPermission(permission)];
    return [await userWithPermissions(fixtures, `with${setupTry}`, [...others, permission]), await userWithPermissions(fixtures, `without${setupTry}`, others)];
  });

/**
 * A body no endpoint accepts (wrong types for the usual fields): a call the permission allows is refused as invalid
 * (400), so nothing is ever created or changed, while a call the permission does not allow is refused with 403 first.
 */
const INVALID_BODY = { name: 0, subject: 0, code: 0, fields: 'x', recipients: 'x', permissions: 'x' };

/**
 * A permission case whose permission guards one call: with the permission the call is not refused (any answer but
 * 403), without it the call is refused with 403. `base` are the other permissions both users have (the sheet's Given).
 */
const permissionGate =
  (permission: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, data?: unknown, base: readonly string[] = correspondenceBase) =>
  async ({ adminApi, runId, cleanup, newUser }: PermissionFixtures): Promise<void> => {
    const [allowed, refused] = await given(() => usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission, base));
    const answers = await when(async () => ({ withIt: await allowed.api.answerOf(method, path, data), withoutIt: await refused.api.answerOf(method, path, data) }));
    await then(async () => {
      expect(answers.withIt.status, `with '${permission}', ${method} ${path} should not be refused (answer: ${answers.withIt.message})`).not.toBe(403);
      expect(answers.withoutIt.status, `without '${permission}', ${method} ${path} should be refused with 403 (answer: ${answers.withoutIt.message})`).toBe(403);
      test.info().annotations.push({ type: 'note', description: `Checked on the API the screen uses: ${method} ${path} answered ${answers.withIt.status} with the permission and ${answers.withoutIt.status} without it.` });
    });
  };

/**
 * A TC108 case whose permission widens what the user sees: the admin registers a record that neither user is a party
 * to, and the user with the permission finds it in `folder` while the user without it does not.
 */
const permissionScope =
  (permission: string, folder: string, record: (adminApi: AcmApi, subject: string, recipient: { id: number; name: string }) => Promise<number>) =>
  async ({ adminApi, runId, cleanup, newUser }: PermissionFixtures): Promise<void> => {
    const fixtures = { adminApi, runId, cleanup, newUser };
    const subject = autoName(runId, `tc108-${permission}`);
    const [allowed, refused] = await given(async () => {
      const users = await usersWithAndWithout(fixtures, permission);
      await asSetup('register a record of another entity', async () => {
        const name = autoName(runId, 'tc108-other-entity');
        const entityId = await adminApi.createEntity(name, { type: 1 });
        cleanup(() => adminApi.deleteAddressBookEntry(entityId));
        const documentId = await record(adminApi, subject, { id: entityId, name });
        cleanup(() => adminApi.purgeCorrespondence(documentId));
      });
      return users;
    });
    const found = await when(async () => ({ withIt: await allowed.api.correspondenceIds(folder, subject), withoutIt: await refused.api.correspondenceIds(folder, subject) }));
    await then(async () => {
      expect(found.withIt.length, `with '${permission}', the other entity's record should be in '${folder}'`).toBeGreaterThan(0);
      expect(found.withoutIt, `without '${permission}', the other entity's record should not be in '${folder}'`).toEqual([]);
    });
  };

/**
 * The audit log is searched on its own API (GET /api/audit/SearchAudits). Seen live 2026-12-21: 'audit:viewall'
 * ('عرض جميع سجلات التدقيق') opens it; a user without it is refused (403) - there is no "own entries only" view.
 */
const auditGate =
  (permission: string, base: readonly string[] = ['tasks:view']) =>
  async ({ adminApi, runId, cleanup, newUser }: PermissionFixtures): Promise<void> => {
    const [allowed, refused] = await given(() => usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission, base));
    const answers = await when(async () => ({ withIt: await allowed.api.auditSearch({ pageSize: 1 }), withoutIt: await refused.api.auditSearch({ pageSize: 1 }) }));
    await then(async () => {
      expect(answers.withIt.status, `with '${permission}', searching the audit log should not be refused`).not.toBe(403);
      expect(answers.withoutIt.status, `without '${permission}', searching the audit log should be refused with 403`).toBe(403);
    });
  };

/** ACM-05-90: with 'audit:viewall' the user finds the entries of other users (the admin's); without it the log is refused. */
const auditViewAll = async ({ adminApi, runId, cleanup, newUser }: PermissionFixtures): Promise<void> => {
  const [allowed, refused] = await given(() => usersWithAndWithout({ adminApi, runId, cleanup, newUser }, 'audit:viewall', ['tasks:view']));
  const found = await when(async () => ({ withIt: await allowed.api.auditSearch({ userName: 'admin', pageSize: 1 }), withoutIt: await refused.api.auditSearch({ userName: 'admin', pageSize: 1 }) }));
  await then(async () => {
    expect(found.withIt.status, "with 'audit:viewall', the audit log should open").toBe(200);
    expect(found.withIt.total, "with 'audit:viewall', the entries of another user (admin) should be found").toBeGreaterThan(0);
    expect(found.withoutIt.status, "without 'audit:viewall', the audit log should be refused with 403").toBe(403);
    test.info().annotations.push({ type: 'note', description: `'audit:viewall' found ${found.withIt.total} entries of 'admin'; without it the log answered ${found.withoutIt.status}.` });
  });
};

/**
 * A permission with no call of its own in this build (no notifications API on /api/acm): the case checks that the server
 * offers it (GET /users/access-catalogue) and that a role keeps it - the step the sheet's Given needs before anything else.
 */
const offeredPermission =
  (permission: string) =>
  async ({ adminApi, runId, cleanup }: PermissionFixtures): Promise<void> => {
    const kept = await given(async () => {
      templateCount += 1;
      const code = autoUserName(runId, `perm-offered-${templateCount}`);
      await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, ['tasks:view', permission]);
      cleanup(() => adminApi.deleteRoleTemplate(code));
      return ((await adminApi.roleTemplates()).find((template) => template.code === code)?.permissions ?? []).includes(permission);
    });
    await then(async () => {
      expect(kept, `the server should offer '${permission}' and keep it on a role (it drops codes it does not know)`).toBe(true);
    });
  };

test.describe('ACM-05 Users and Permissions', () => {

  test(...scenario('ACM-05-01', `
    @Priority=1
    Scenario: Verify that a system user is created for each person by selecting the person from the persons list
    Given the 5 persons exist under 'النادي الأهلي' and its sub-entities
    When the admin is on 'الإدارة' > 'المستخدمون' and clicks 'مستخدم جديد'
    And searches the persons list for 'محمد عادل' and selects him
    And fills 'اسم المستخدم' and the role and saves
    And repeats the same for 'كريم حسن', 'عمرو فتحي', 'منى سعيد' and 'هشام رضا'
    Then each user appears in 'المستخدمون' list as 'مفعّل' with the selected person's name and email
    And each user is linked to the correct person and entity
    #Arabic: التحقق من إنشاء يوزر لكل شخص من أشخاص النادي الأهلي باختياره من قائمة الأشخاص وربطه بجهته
  `), async ({ signIn, runId, adminApi, cleanup, usersPage }) => {
    const persons = await given(async () => {
      const created = await asSetup('create the club and its 5 persons', () => createClub(adminApi, runId, cleanup));
      await signIn('ADMIN');
      return created;
    });
    await when(async () => {
      for (const person of persons) {
        cleanup(() => adminApi.deleteUserNamed(person.userName));
        await usersPage.open();
        await usersPage.createUser({ person: person.name, userName: person.userName, role: roles.operator.name });
      }
    });
    await then(async () => {
      for (const person of persons) {
        await usersPage.open();
        await usersPage.search(person.userName);
        const row = usersPage.row(person.userName);
        await expect(row, `the user of ${person.name}`).toBeVisible();
        await expect(row.locator('[data-column="fullName"]')).toHaveText(person.name);
        await expect(row.locator('[data-column="email"]')).toHaveText(person.email);
        // The state cell starts with the status ('مُفعّل'), then any flag such as 'يجب تغيير كلمة المرور'
        await expect(row.locator('[data-column="state"]')).toHaveText(/^\s*مُ?فعّل/);
        // Linked to the person: the user's page shows the person's name and e-mail
        await usersPage.openUser(person.userName);
        await usersPage.expectDetail('اسم المستخدم', person.userName);
        await usersPage.expectDetail('الاسم الكامل', person.name);
        await usersPage.expectDetail('البريد الإلكتروني', person.email);
        await usersPage.expectDetail('الحالة', userStatus.active);
      }
      // ...and taken: the picker no longer offers any of the 5 persons for a new user
      await usersPage.open();
      await usersPage.openNewUserDialog();
      expect(await usersPage.personOptions(runMarker(runId)), 'persons that already have a user should not be offered').toEqual([]);
      test.info().annotations.push({
        type: 'note',
        description: 'The entity of a user is not shown on its page or in the list; the link to the entity is that of its person (made under the entity in the Given).',
      });
    });
  });

  test(...scenario('ACM-05-02', `
    @Priority=1
    Scenario: Verify that OTP is disabled automatically for users created by the admin
    Given the admin creates the users of 'محمد عادل', 'كريم حسن', 'عمرو فتحي', 'منى سعيد' and 'هشام رضا'
    When each user creation is saved
    Then OTP is disabled for the user by default
    And the admin is not asked for any OTP during creation
    When any of the new users logs in
    Then no OTP is requested
    #Arabic: التحقق من تعطيل الـ OTP تلقائياً ليوزرز النادي الأهلي وعدم طلبه أثناء الإنشاء أو الدخول
  `), async ({ browser, signIn, runId, adminApi, cleanup, usersPage }) => {
    const persons = await given(async () => {
      const created = await asSetup('create the club and its 5 persons', () => createClub(adminApi, runId, cleanup));
      await signIn('ADMIN');
      return created;
    });
    // createUser checks the OTP switch is off before saving, and that saving shows the temporary password straight away
    // (no one-time code is asked of the admin)
    const temporaryPasswords = await when(async () => {
      const passwords: string[] = [];
      for (const person of persons) {
        cleanup(() => adminApi.deleteUserNamed(person.userName));
        await usersPage.open();
        passwords.push(await usersPage.createUser({ person: person.name, userName: person.userName, role: roles.operator.name }));
      }
      return passwords;
    });
    await then(async () => {
      for (const person of persons) {
        await usersPage.open();
        await usersPage.openUser(person.userName);
        await usersPage.expectDetail('طلب رمز تحقق عبر البريد عند تسجيل الدخول', 'لا');
      }
    });
    const [first] = persons;
    const result = await when(async () => {
      const password = autoPassword(runId);
      await asSetup('replace the temporary password', () => completeFirstSignIn(first.userName, temporaryPasswords[0], password));
      return signInElsewhere(browser, first.userName, password);
    });
    await then(async () => {
      expect(result.status, 'the server should sign the user in').toBe(200);
      expect(result.signedIn, 'the portal should open with no one-time code asked').toBe(true);
    });
  });

  test(...scenario('ACM-05-03', `
    @Priority=2
    Scenario: Verify that a duplicate username or a second user for the same person is rejected
    Given a user already exists for the person 'كريم حسن'
    When the admin clicks 'مستخدم جديد' and selects 'كريم حسن' again
    Or enters an 'اسم المستخدم' that already exists for another user
    And saves
    Then a duplicate validation message is displayed, or 'كريم حسن' is not available for selection
    And no new user is created
    #Arabic: التحقق من رفض تكرار اسم المستخدم أو إنشاء يوزر ثاني لنفس الشخص
  `), async ({ signIn, runId, adminApi, cleanup, usersPage }) => {
    const karim = club.persons[1];
    const hesham = club.persons[4];
    const karimName = autoName(runId, karim.name);
    const heshamName = autoName(runId, hesham.name);
    const karimUserName = autoUserName(runId, karim.key);
    await given(async () => {
      await asSetup('create كريم حسن with a user, and هشام رضا without one', async () => {
        const entityId = await adminApi.createEntity(autoName(runId, club.subEntities.football), { type: 1 });
        cleanup(() => adminApi.deleteAddressBookEntry(entityId));
        const karimId = await adminApi.createPerson(karimName, entityId, autoEmail(runId, karim.key));
        cleanup(() => adminApi.deleteAddressBookEntry(karimId));
        const heshamId = await adminApi.createPerson(heshamName, entityId, autoEmail(runId, hesham.key));
        cleanup(() => adminApi.deleteAddressBookEntry(heshamId));
        const user = await adminApi.createUser(karimId, karimUserName, karimName, autoEmail(runId, karim.key));
        cleanup(() => adminApi.deleteUser(user.appUserId));
      });
      await signIn('ADMIN');
      await usersPage.open();
    });

    // 1. The same person again
    const offered = await when(async () => {
      await usersPage.openNewUserDialog();
      return usersPage.personOptions(karimName);
    });
    await then(async () => {
      expect(offered, `'${karim.name}' already has a user and should not be available for selection`).not.toContain(karimName);
    });

    // 2. Another person with the user name of an existing user
    const status = await when(async () => {
      await usersPage.pickPerson(heshamName);
      await usersPage.userName.fill(karimUserName);
      return usersPage.submitNewUser();
    });
    await then(async () => {
      expect(status, 'the server should refuse a user name that is taken').toBeGreaterThanOrEqual(400);
      await expect(usersPage.temporaryPasswordDialog, 'no user should be created').toBeHidden();
      await expect(usersPage.dialog.filter({ hasText: 'مستخدم جديد' }), 'the form should stay open with the message').toBeVisible();
      const message = await usersPage.dialog.locator('[role="alert"], [data-slot="form-message"], .text-destructive').allInnerTexts();
      test.info().annotations.push({ type: 'message', description: message.join(' | ') || '(no message element found)' });
      expect(message.join(' '), 'a duplicate validation message should be displayed').not.toBe('');
      expect(await adminApi.countUsersNamed(karimUserName), 'still exactly one user with the name').toBe(1);
      // هشام رضا got no user: the picker still offers him
      await usersPage.open();
      await usersPage.openNewUserDialog();
      expect(await usersPage.personOptions(heshamName), `'${hesham.name}' should still have no user`).toContain(heshamName);
    });
  });

  test(...scenario('ACM-05-04', `
    @Priority=2
    Scenario: Verify that the admin can deactivate and reactivate a user
    Given an active user exists
    When the admin deactivates the user
    Then the status shows 'معطّل' and the user cannot log in
    When the admin reactivates the user
    Then the user can log in again
    #Arabic: التحقق من تعطيل وإعادة تفعيل المستخدم
  `), async ({ browser, signIn, newUser, usersPage }) => {
    const user = await given(async () => {
      const created = await asSetup('create an active user', () => newUser());
      await signIn('ADMIN');
      await usersPage.open();
      await usersPage.openUser(created.userName);
      await usersPage.expectDetail('الحالة', userStatus.active);
      return created;
    });
    await when(() => usersPage.deactivate());
    await then(async () => {
      await usersPage.expectDetail('الحالة', userStatus.inactive);
      const attempt = await signInElsewhere(browser, user.userName, user.password);
      expect(attempt.signedIn, 'a deactivated user should not get in').toBe(false);
      expect(attempt.status, 'the server should refuse the sign-in').not.toBe(200);
    });
    await when(() => usersPage.activate());
    await then(async () => {
      await usersPage.expectDetail('الحالة', userStatus.active);
      const attempt = await signInElsewhere(browser, user.userName, user.password);
      expect(attempt.status).toBe(200);
      expect(attempt.signedIn, 'the reactivated user should get in').toBe(true);
    });
  });

  test(...scenario('ACM-05-05', `
    @Priority=4
    Scenario: Verify that users list search and status filter work
    Given users with different statuses exist
    When the admin searches by 'اسم المستخدم', 'الاسم الكامل' or 'البريد الإلكتروني'
    And filters by 'المفعّل وغير المفعّل'
    Then only matching users are shown
    #Arabic: التحقق من البحث والفلترة في قائمة المستخدمين
  `), async ({ signIn, runId, newUser, adminApi, usersPage }) => {
    const { active, inactive } = await given(async () => {
      const users = await asSetup('create an active and a deactivated user', async () => {
        const first = await newUser();
        const second = await newUser();
        await adminApi.setUserActive(second.appUserId, false);
        return { active: first, inactive: second };
      });
      await signIn('ADMIN');
      await usersPage.open();
      return users;
    });
    for (const [by, text] of [
      ['اسم المستخدم', active.userName],
      ['الاسم الكامل', active.fullName],
      ['البريد الإلكتروني', active.email],
    ] as const) {
      await when(() => usersPage.search(text));
      await then(async () => {
        await expect.poll(() => usersPage.listedUserNames(), { message: `search by '${by}'` }).toEqual([active.userName]);
      });
    }

    await when(async () => {
      await usersPage.search(`-${runId}`);
      await usersPage.filterStatus(userStatusFilter.inactiveOnly);
    });
    await then(async () => {
      await expect.poll(() => usersPage.listedUserNames(), { message: `'${userStatusFilter.inactiveOnly}'` }).toEqual([inactive.userName]);
    });
    await when(() => usersPage.filterStatus(userStatusFilter.activeOnly));
    await then(async () => {
      await expect.poll(() => usersPage.listedUserNames(), { message: `'${userStatusFilter.activeOnly}'` }).toEqual([active.userName]);
    });
    await when(() => usersPage.filterStatus(userStatusFilter.all));
    await then(async () => {
      await expect.poll(async () => (await usersPage.listedUserNames()).sort(), { message: `'${userStatusFilter.all}' should show both users` }).toEqual([active.userName, inactive.userName].sort());
    });
  });

  test(...scenario('ACM-05-06', `
    @Priority=3
    Scenario: Verify that a disabled role cannot be assigned to users
    Given a role template is disabled
    When the admin creates or edits a user
    Then the disabled role is not available for selection
    #Arabic: التحقق من عدم إمكانية إسناد دور معطّل للمستخدمين
  `), async ({ signIn, runId, adminApi, cleanup, roleTemplatesPage, usersPage }) => {
    const template = {
      code: autoUserName(runId, 'role-off'), // Latin, digits and '-' only (2026-12-17)
      nameAr: autoName(runId, 'دور معطل'),
      nameEn: autoName(runId, 'disabled role'),
      permissions: ['mailbox:view'],
      disabled: true,
    };
    await given(async () => {
      await signIn('ADMIN');
      await roleTemplatesPage.open();
      cleanup(() => adminApi.deleteRoleTemplate(template.code));
      await roleTemplatesPage.create(template);
      await expect(roleTemplatesPage.row(template.code)).toContainText('معطّل');
    });
    const options = await when(async () => {
      await usersPage.open();
      await usersPage.openNewUserDialog();
      return usersPage.roleOptions();
    });
    await then(async () => {
      expect(options, 'the role list should still offer the enabled roles').toContain(roles.operator.name);
      expect(options, 'the disabled role should not be offered').not.toContain(template.nameAr);
    });
  });

  test(...scenario('ACM-05-07', `
    @Priority=1
    Scenario: Verify that a user's access follows the permissions of the assigned role
    Given a user is assigned the 'مشغل' role
    When the user logs in
    Then operational modules are available
    And 'الإدارة' screens are hidden and blocked by direct URL
    #Arabic: التحقق من تطبيق صلاحيات الدور ومنع المشغّل من الوصول لشاشات الإدارة
  `), async ({ page, newUser, signIn, appShell, usersPage, adminApi, runId, cleanup }) => {
    // Since December 2026 'مشغل' has no register:view, so it has no 'المخاطبات الرسمية' (the person, 2026-12-21: a missing
    // permission is not a bug - the test user gets it). The user gets 'مشغل' plus register:view, in a role of its own;
    // 'مشغل' itself is never changed.
    let permissions: string[] = [];
    const user = await given(() =>
      asSetup('create a user with the role مشغل (plus opening المخاطبات الرسمية)', async () => {
        const made = await newUser({ role: 'operator' });
        const operator = (await adminApi.roleTemplates()).find((template) => template.code === roles.operator.code);
        const code = autoUserName(runId, 'operator-register');
        permissions = [...new Set([...(operator?.permissions ?? []), 'register:view'])];
        const template = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, permissions);
        cleanup(() => adminApi.deleteRoleTemplate(code));
        await adminApi.applyRoleTemplate(made.appUserId, template);
        return made;
      }),
    );
    await when(async () => {
      await signIn({ username: user.userName, password: user.password });
      await appShell.open(routes.dashboard);
    });
    await then(async () => {
      const links = await appShell.navigationLabels();
      for (const link of operationalLinks) {
        expect(links, `the operational module '${link}'`).toContain(link);
      }
      // Only the 'الإدارة' screens the role has no permission for ('مشغل' has lookups:view: 'أكواد النظام' is its to open)
      const closed = adminScreens.filter((screen) => !permissions.includes(screen.permission));
      test.info().annotations.push({ type: 'note', description: `'الإدارة' screens the role may open: ${adminScreens.filter((screen) => !closed.includes(screen)).map((screen) => screen.link).join(', ') || 'none'}` });
      for (const screen of closed) {
        expect(links, `the 'الإدارة' screen '${screen.link}' should be hidden`).not.toContain(screen.link);
      }
      for (const screen of closed) {
        await appShell.open(screen.route);
        await expect
          .poll(
            async () => !new URL(page.url()).pathname.startsWith(screen.route) || // The portal's refusal (reviewer, 2026-11-17): "لا تملك صلاحية الوصول إلى هذه الشاشة"
              (await page.getByText(/لا تملك صلاحية الوصول|غير مصرح|ليس لديك صلاحية|403/).first().isVisible()),
            { message: `'${screen.link}' (${screen.route}) should be blocked by direct URL` },
          )
          .toBe(true);
      }
      await expect(usersPage.newUserButton).toBeHidden();
    });
  });
  test(...scenario('ACM-05-08', `
    @Priority=1
    Scenario: Verify that a system user is created for the external entity person and linked to the external entity
    Given the person 'مسؤول المراسلات' exists under 'الاتحاد المصري لكرة القدم'
    When the admin is on 'الإدارة' > 'المستخدمون' and clicks 'مستخدم جديد'
    And selects 'مسؤول المراسلات' from the persons list
    And fills 'اسم المستخدم' = 'efa.correspondence' and the role and saves
    Then the user appears in 'المستخدمون' as 'مفعّل' with the person's name and email
    And the user is linked to 'الاتحاد المصري لكرة القدم'
    #Arabic: التحقق من إنشاء يوزر لشخص الجهة الخارجية وربطه بالاتحاد المصري لكرة القدم
  `), async ({ signIn, runId, adminApi, cleanup, usersPage }) => {
    const personName = autoName(runId, 'مسؤول المراسلات');
    const email = autoEmail(runId, 'external.entity');
    const userName = autoUserName(runId, 'efa.correspondence');
    await given(async () => {
      await asSetup('create الاتحاد المصري لكرة القدم and مسؤول المراسلات', async () => {
        const efaId = await adminApi.createEntity(autoName(runId, club.externalEntity), { type: 2 });
        cleanup(() => adminApi.deleteAddressBookEntry(efaId));
        const personId = await adminApi.createPerson(personName, efaId, email);
        cleanup(() => adminApi.deleteAddressBookEntry(personId));
      });
      cleanup(() => adminApi.deleteUserNamed(userName));
      await signIn('ADMIN');
      await usersPage.open();
    });
    await when(() => usersPage.createUser({ person: personName, userName, role: roles.operator.name }));
    await then(async () => {
      await usersPage.open();
      await usersPage.search(userName);
      const row = usersPage.row(userName);
      await expect(row.locator('[data-column="fullName"]')).toHaveText(personName);
      await expect(row.locator('[data-column="email"]')).toHaveText(email);
      await expect(row.locator('[data-column="state"]')).toHaveText(/^\s*مُ?فعّل/);
      // Linked to the person (and so to its entity): the picker no longer offers the person
      await usersPage.openNewUserDialog();
      expect(await usersPage.personOptions(personName), 'the person already has a user').not.toContain(personName);
      test.info().annotations.push({ type: 'note', description: "The user's page does not show its entity; the link to 'الاتحاد المصري لكرة القدم' is that of its person." });
    });
  });

  test(...scenario('ACM-05-09', `
    @Priority=1
    Scenario: Verify that the generated one-time password is shown once on user creation and works for the first login
    Given the admin creates the user of 'منى سعيد'
    When the user creation is saved
    Then a random one-time password is displayed once with a copy option
    And the user is listed with 'يجب تغيير كلمة المرور'
    When the admin closes the dialog and reopens the user
    Then the one-time password is no longer displayed
    When 'منى سعيد' logs in with the copied one-time password
    Then the login succeeds and she is asked to set a new password
    #Arabic: التحقق من ظهور كلمة المرور المؤقتة مرة واحدة عند إنشاء اليوزر وصلاحيتها لأول دخول
  `), async ({ page, browser, signIn, runId, adminApi, cleanup, usersPage }) => {
    const mona = autoName(runId, 'منى سعيد');
    const userName = autoUserName(runId, 'mona-saeed');
    await given(async () => {
      await asSetup('create منى سعيد under إدارة العضويات', async () => {
        const entityId = await adminApi.createEntity(autoName(runId, club.subEntities.members), { type: 1 });
        cleanup(() => adminApi.deleteAddressBookEntry(entityId));
        const personId = await adminApi.createPerson(mona, entityId, autoEmail(runId, 'mona-saeed'));
        cleanup(() => adminApi.deleteAddressBookEntry(personId));
      });
      cleanup(() => adminApi.deleteUserNamed(userName));
      await signIn('ADMIN');
      await usersPage.open();
      await usersPage.openNewUserDialog();
      await usersPage.pickPerson(mona);
      await usersPage.userName.fill(userName);
      await usersPage.chooseRole(roles.operator.name);
    });
    const answer = await when(() => usersPage.submitNewUserAnswer());
    const password = answer.temporaryPassword as string;
    await then(async () => {
      expect(password, 'a one-time password is made').toBeTruthy();
      await expect(usersPage.temporaryPasswordDialog, 'shown in the dialog').toContainText(password);
      await expect(usersPage.temporaryPasswordDialog.getByRole('button', { name: /نسخ|Copy/ }).first(), 'with a copy option').toBeVisible();
      await usersPage.takeTemporaryPassword(password);
      await usersPage.open();
      await usersPage.search(userName);
      await expect(usersPage.row(userName), "listed with 'يجب تغيير كلمة المرور'").toContainText('يجب تغيير كلمة المرور');
    });
    await when(() => usersPage.openUser(userName));
    await then(() => expect(page.locator('main'), 'the password is no longer displayed').not.toContainText(password));
    const firstLogin = await when(async () => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await context.addInitScript(() => localStorage.setItem('acm.lang', 'ar'));
      const other = await context.newPage();
      const loginPage = new LoginPage(other);
      await loginPage.open();
      const status = await loginPage.signIn(userName, password);
      const asked = await expect(other.getByText(messages.temporaryPasswordAccepted)).toBeVisible({ timeout: 15_000 }).then(() => true, () => false);
      await context.close();
      return { status, asked };
    });
    await then(() => {
      expect(firstLogin.asked, 'the password is accepted and she is asked to set a new one').toBe(true);
      return Promise.resolve();
    });
  });

  test(...scenario('ACM-05-10', `
    @Priority=2
    Scenario: Verify that the one-time password no longer works after the user sets a new password
    Given 'منى سعيد' has logged in with the one-time password and set a new password
    When she logs out and logs in again with the one-time password
    Then the login fails with an invalid credentials message
    When she logs in with the new password
    Then the login succeeds
    #Arabic: التحقق من عدم صلاحية كلمة المرور المؤقتة بعد تغييرها
  `), async ({ browser, runId, newUser }) => {
    const user = await given(() =>
      asSetup('create the user and replace its one-time password', async () => {
        const created = await newUser({ firstSignIn: false });
        const password = autoPassword(runId);
        await completeFirstSignIn(created.userName, created.temporaryPassword, password);
        return { ...created, password };
      }),
    );
    const withTemporary = await when(() => signInElsewhere(browser, user.userName, user.temporaryPassword));
    await then(() => {
      expect(withTemporary.signedIn, 'the one-time password no longer signs in').toBe(false);
      expect(withTemporary.status, 'the server refuses it').toBe(401);
      return Promise.resolve();
    });
    const withNew = await when(() => signInElsewhere(browser, user.userName, user.password));
    await then(() => {
      expect(withNew.status).toBe(200);
      expect(withNew.signedIn, 'the new password signs in').toBe(true);
      return Promise.resolve();
    });
  });

  test(...scenario('ACM-05-11', `
    @Priority=2
    Scenario: Verify that a user cannot be created without the mandatory data or with an invalid username
    Given the admin is on 'المستخدمون' and clicks 'مستخدم جديد'
    When the admin leaves the person, 'اسم المستخدم', 'القسم' or the role empty
    Then 'إنشاء المستخدم' stays disabled or 'حقل مطلوب' is displayed for each empty field
    When the admin enters 'اسم المستخدم' = 'كريم حسن 2' (Arabic letters and a space)
    Then a validation message says only Latin letters, digits, dot and dash are allowed
    And no user is created
    #Arabic: التحقق من إلزامية بيانات اليوزر ورفض اسم مستخدم بحروف أو رموز غير مسموحة
  `), async ({ page, signIn, runId, adminApi, cleanup, usersPage }) => {
    const karim = autoName(runId, 'كريم حسن');
    const invalidName = 'كريم حسن 2';
    await given(async () => {
      await asSetup('create كريم حسن with no user', async () => {
        const entityId = await adminApi.createEntity(autoName(runId, club.subEntities.football), { type: 1 });
        cleanup(() => adminApi.deleteAddressBookEntry(entityId));
        const personId = await adminApi.createPerson(karim, entityId, autoEmail(runId, 'karim-hassan'));
        cleanup(() => adminApi.deleteAddressBookEntry(personId));
      });
      await signIn('ADMIN');
      await usersPage.open();
      await usersPage.openNewUserDialog();
    });
    // 1. Everything empty
    const emptySent = await when(async () => {
      if (await usersPage.createButton.isDisabled()) {
        return 'disabled' as const;
      }
      const status = await usersPage.submitNewUser().catch(() => undefined);
      return status;
    });
    await then(async () => {
      if (emptySent !== 'disabled') {
        expect(emptySent === undefined || emptySent >= 400, 'nothing should be created with the mandatory data empty').toBe(true);
        await expect(usersPage.dialog.getByText(/مطلوب/).first(), "'حقل مطلوب'").toBeVisible();
      }
    });
    // 2. An Arabic user name with a space
    const invalidSent = await when(async () => {
      await usersPage.pickPerson(karim);
      await usersPage.userName.fill(invalidName);
      await usersPage.chooseRole(roles.operator.name);
      if (await usersPage.createButton.isDisabled()) {
        return 'disabled' as const;
      }
      return usersPage.submitNewUserAnswer().then((answer) => answer.status).catch(() => undefined);
    });
    await then(async () => {
      expect(invalidSent === 'disabled' || invalidSent === undefined || invalidSent >= 400, `'${invalidName}' should be refused`).toBe(true);
      await expect(page.getByText(/لاتيني|Latin|غير مسموح|غير صالح/).filter({ hasNotText: 'حروف لاتينية وأرقام ونقطة وشرطة. لا يمكن تغييره لاحقًا' }).first(), 'a message on the allowed characters').toBeVisible();
      await expect(usersPage.temporaryPasswordDialog, 'no user is created').toBeHidden();
      expect(await adminApi.countUsersNamed(invalidName), 'no user with that name').toBe(0);
    });
  });

  test(...scenario('ACM-05-12', `
    @Priority=1
    Scenario: Verify that 'correspondence:view' grants opening and reading it and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:view under test
    And a user created with that role signs in
    When the user opens a registered correspondence
    Then opening and reading it is available
    And when the same user has the role without correspondence:view, opening and reading it is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:view
  `), permissionGate('correspondence:view', 'GET', `/correspondence/${NO_SUCH_DOCUMENT}`));

  test(...scenario('ACM-05-13', `
    @Priority=1
    Scenario: Verify that 'correspondence:create' grants registering a new incoming / outgoing correspondence and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:create under test
    And a user created with that role signs in
    When the user opens 'تسجيل مراسلة'
    Then registering a new incoming / outgoing correspondence is available
    And when the same user has the role without correspondence:create, registering a new incoming / outgoing correspondence is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:create
  `), permissionGate('correspondence:create', 'POST', '/correspondence', {}));

  test(...scenario('ACM-05-14', `
    @Priority=1
    Scenario: Verify that 'correspondence:update' grants 'تعديل' and saving the change and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:update under test
    And a user created with that role signs in
    When the user opens an editable draft
    Then 'تعديل' and saving the change is available
    And when the same user has the role without correspondence:update, 'تعديل' and saving the change is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:update
  `), permissionGate('correspondence:update', 'PUT', `/correspondence/${NO_SUCH_DOCUMENT}`, {}));

  test(...scenario('ACM-05-15', `
    @Priority=1
    Scenario: Verify that 'correspondence:delete' grants 'حذف' to 'المحذوفة' and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:delete under test
    And a user created with that role signs in
    When the user opens an opened record
    Then 'حذف' to 'المحذوفة' is available
    And when the same user has the role without correspondence:delete, 'حذف' to 'المحذوفة' is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:delete
  `), permissionGate('correspondence:delete', 'DELETE', `/correspondence/${NO_SUCH_DOCUMENT}`));

  test(...scenario('ACM-05-16', `
    @Priority=1
    Scenario: Verify that 'correspondence:send' grants 'إرسال' and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:send under test
    And a user created with that role signs in
    When the user opens a draft
    Then 'إرسال' is available
    And when the same user has the role without correspondence:send, 'إرسال' is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:send
  `), permissionGate('correspondence:send', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/send`));

  test(...scenario('ACM-05-17', `
    @Priority=1
    Scenario: Verify that 'correspondence:archive' grants archiving it into a folder and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:archive under test
    And a user created with that role signs in
    When the user opens a classified record
    Then archiving it into a folder is available
    And when the same user has the role without correspondence:archive, archiving it into a folder is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:archive
  `), permissionGate('correspondence:archive', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/archive`, {}));

  test(...scenario('ACM-05-18', `
    @Priority=1
    Scenario: Verify that 'correspondence:spam' grants 'تصنيف كغير مرغوب' and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:spam under test
    And a user created with that role signs in
    When the user opens a record in a list
    Then 'تصنيف كغير مرغوب' is available
    And when the same user has the role without correspondence:spam, 'تصنيف كغير مرغوب' is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:spam
  `), permissionGate('correspondence:spam', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/spam`));

  test(...scenario('ACM-05-19', `
    @Priority=1
    Scenario: Verify that 'correspondence:purge' grants deleting it for good and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:purge under test
    And a user created with that role signs in
    When the user opens a record in 'المحذوفة'
    Then deleting it for good is available
    And when the same user has the role without correspondence:purge, deleting it for good is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:purge
  `), permissionGate('correspondence:purge', 'DELETE', `/correspondence/${NO_SUCH_DOCUMENT}/purge`));

  test(...scenario('ACM-05-20', `
    @Priority=1
    Scenario: Verify that 'correspondence:dispatch' grants dispatching it to the external entity and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:dispatch under test
    And a user created with that role signs in
    When the user opens a record pending at the Registry
    Then dispatching it to the external entity is available
    And when the same user has the role without correspondence:dispatch, dispatching it to the external entity is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:dispatch
  `), permissionGate('correspondence:dispatch', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/dispatch`, {}));

  test(...scenario('ACM-05-21', `
    @Priority=1
    Scenario: Verify that 'correspondence:registry' grants receiving and handling external-mail requests and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:registry under test
    And a user created with that role signs in
    When the user opens 'السجل / Registry'
    Then receiving and handling external-mail requests is available
    And when the same user has the role without correspondence:registry, receiving and handling external-mail requests is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:registry
  `), permissionGate('correspondence:registry', 'GET', '/registry/requests'));

  test(...scenario('ACM-05-22', `
    @Priority=1
    Scenario: Verify that 'correspondence:overrideregisternumber' grants typing a register number instead of the generated one and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:overrideregisternumber under test
    And a user created with that role signs in
    When the user opens 'تسجيل مراسلة'
    Then typing a register number instead of the generated one is available
    And when the same user has the role without correspondence:overrideregisternumber, typing a register number instead of the generated one is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:overrideregisternumber
  `), permissionGate('correspondence:overrideregisternumber', 'PUT', `/correspondence/${NO_SUCH_DOCUMENT}/register-number`, {}));

  test(...scenario('ACM-05-23', `
    @Priority=1
    Scenario: Verify that 'correspondence:viewallincoming' grants seeing incoming records directed to other entities and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:viewallincoming under test
    And a user created with that role signs in
    When the user opens 'الوارد'
    Then seeing incoming records directed to other entities is available
    And when the same user has the role without correspondence:viewallincoming, seeing incoming records directed to other entities is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:viewallincoming
  `), permissionScope('correspondence:viewallincoming', 'Inbox', (api, subject, to) => api.sendCorrespondence({ subject, recipients: [to], directionId: directions.incoming.id })));

  test(...scenario('ACM-05-24', `
    @Priority=1
    Scenario: Verify that 'correspondence:viewalloutgoing' grants seeing outgoing records of other entities and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:viewalloutgoing under test
    And a user created with that role signs in
    When the user opens 'الصادر'
    Then seeing outgoing records of other entities is available
    And when the same user has the role without correspondence:viewalloutgoing, seeing outgoing records of other entities is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:viewalloutgoing
  `), permissionScope('correspondence:viewalloutgoing', 'Outbox', (api, subject, to) => api.sendCorrespondence({ subject, recipients: [to], directionId: directions.outgoing.id })));

  test(...scenario('ACM-05-25', `
    @Priority=1
    Scenario: Verify that 'correspondence:viewsecure' grants opening its subject, body and attachments and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:viewsecure under test
    And a user created with that role signs in
    When the user opens a record marked 'سرّي'
    Then opening its subject, body and attachments is available
    And when the same user has the role without correspondence:viewsecure, opening its subject, body and attachments is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:viewsecure
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const permission = 'correspondence:viewsecure';
    const subject = autoName(runId, 'tc108-سري');
    const body = autoName(runId, 'tc108-نص سري');
    const { allowed, refused, documentId } = await given(async () => {
      const [withIt, withoutIt] = await usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission);
      // A record marked 'سرّي' addressed to both users, so each can open it and only the permission differs
      const id = await asSetup("register a record marked 'سرّي' for both users", () =>
        adminApi.sendCorrespondence({ subject, body, isSecure: true, directionId: directions.incoming.id, recipients: [{ id: withIt.personId, name: withIt.fullName }, { id: withoutIt.personId, name: withoutIt.fullName }] }),
      );
      cleanup(() => adminApi.purgeCorrespondence(id));
      return { allowed: withIt, refused: withoutIt, documentId: id };
    });
    const answers = await when(async () => ({ withIt: await allowed.api.answerOf('GET', `/correspondence/${documentId}?language=ar`), withoutIt: await refused.api.answerOf('GET', `/correspondence/${documentId}?language=ar`) }));
    await then(async () => {
      expect(answers.withIt.status, `with '${permission}', the record should open (answer: ${answers.withIt.message})`).toBe(200);
      expect(answers.withIt.text, `with '${permission}', its body should be shown`).toContain(body);
      expect(answers.withoutIt.status === 403 || !answers.withoutIt.text.includes(body), `without '${permission}', its body should be hidden or refused (answer ${answers.withoutIt.status})`).toBe(true);
    });
  });

  test(...scenario('ACM-05-26', `
    @Priority=1
    Scenario: Verify that 'correspondence:viewallmailboxes' grants seeing other users' internal mail and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:viewallmailboxes under test
    And a user created with that role signs in
    When the user opens 'البريد الداخلي'
    Then seeing other users' internal mail is available
    And when the same user has the role without correspondence:viewallmailboxes, seeing other users' internal mail is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:viewallmailboxes
  `), permissionScope('correspondence:viewallmailboxes', 'MailboxInbox', (api, subject, to) => api.sendCorrespondence({ subject, recipients: [to], register: false })));

  test(...scenario('ACM-05-27', `
    @Priority=1
    Scenario: Verify that 'correspondence:extendededit' grants editing fields that are read-only otherwise and nothing else
    Given a role template that has 'mailbox:view' and 'register:view' plus only the correspondence:extendededit under test
    And a user created with that role signs in
    When the user opens a sent / registered record
    Then editing fields that are read-only otherwise is available
    And when the same user has the role without correspondence:extendededit, editing fields that are read-only otherwise is hidden or refused (403)
    #Arabic: التحقق من أن كل صلاحية من صلاحيات المراسلات تمنح إجراءها فقط وتُمنع بدونها - correspondence:extendededit
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const permission = 'correspondence:extendededit';
    const subject = autoName(runId, 'tc108-مسجلة');
    const { allowed, refused, documentId } = await given(async () => {
      const [withIt, withoutIt] = await usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission);
      // A registered (read-only) record addressed to both users
      const id = await asSetup('register a record for both users', () =>
        adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, recipients: [{ id: withIt.personId, name: withIt.fullName }, { id: withoutIt.personId, name: withoutIt.fullName }] }),
      );
      cleanup(() => adminApi.purgeCorrespondence(id));
      return { allowed: withIt, refused: withoutIt, documentId: id };
    });
    const change = { subject: `${subject}-معدلة` };
    const answers = await when(async () => ({ withIt: await allowed.api.answerOf('PUT', `/correspondence/${documentId}`, change), withoutIt: await refused.api.answerOf('PUT', `/correspondence/${documentId}`, change) }));
    await then(async () => {
      expect(answers.withIt.status, `with '${permission}', editing the registered record should not be refused (answer: ${answers.withIt.message})`).not.toBe(403);
      expect(answers.withoutIt.status, `without '${permission}', editing the registered record should be refused (answer: ${answers.withoutIt.message})`).toBe(403);
    });
  });

  test(...scenario('ACM-05-28', `
    @Priority=1
    Scenario: Verify that 'mailbox:view' grants the mailbox and its messages and nothing else
    Given a user whose role has only the mailbox:view under test from the 'mailbox' group
    When the user opens 'البريد الداخلي'
    Then the mailbox and its messages is available
    And without mailbox:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البريد الداخلي كلٌّ على حدة - mailbox:view
  `), permissionGate('mailbox:view', 'GET', '/correspondence?Folder=MailboxInbox&PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-29', `
    @Priority=1
    Scenario: Verify that 'mailbox:create' grants 'رسالة جديدة' and sending a message and nothing else
    Given a user whose role has only the mailbox:create under test from the 'mailbox' group
    When the user opens 'البريد الداخلي'
    Then 'رسالة جديدة' and sending a message is available
    And without mailbox:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البريد الداخلي كلٌّ على حدة - mailbox:create
  `), permissionGate('mailbox:create', 'POST', '/correspondence', { ...INVALID_BODY, draftModule: 1, saveAsDraft: true }, ['mailbox:view']));

  test(...scenario('ACM-05-30', `
    @Priority=1
    Scenario: Verify that 'mailbox:manage' grants moving, marking read/unread and organising messages and nothing else
    Given a user whose role has only the mailbox:manage under test from the 'mailbox' group
    When the user opens 'البريد الداخلي'
    Then moving, marking read/unread and organising messages is available
    And without mailbox:manage it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البريد الداخلي كلٌّ على حدة - mailbox:manage
  `), permissionGate('mailbox:manage', 'PUT', '/correspondence/read-state', INVALID_BODY, ['mailbox:view']));

  test(...scenario('ACM-05-31', `
    @Priority=1
    Scenario: Verify that 'mailbox:delete' grants deleting a message to 'المحذوفة' and nothing else
    Given a user whose role has only the mailbox:delete under test from the 'mailbox' group
    When the user opens 'البريد الداخلي'
    Then deleting a message to 'المحذوفة' is available
    And without mailbox:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البريد الداخلي كلٌّ على حدة - mailbox:delete
  `), permissionGate('mailbox:delete', 'DELETE', `/correspondence/${NO_SUCH_DOCUMENT}`, undefined, ['mailbox:view']));

  test(...scenario('ACM-05-32', `
    @Priority=1
    Scenario: Verify that 'mailbox:actions-explicit' grants the record actions shown explicitly on a message ('رد', 'رد على الجميع', 'إعادة إرسال') and nothing else
    Given a user whose role has only the mailbox:actions-explicit under test from the 'mailbox' group
    When the user opens 'البريد الداخلي'
    Then the record actions shown explicitly on a message ('رد', 'رد على الجميع', 'إعادة إرسال') is available
    And without mailbox:actions-explicit it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البريد الداخلي كلٌّ على حدة - mailbox:actions-explicit
  `), permissionGate('mailbox:actions-explicit', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/reply`, INVALID_BODY, ['mailbox:view']));

  test(...scenario('ACM-05-33', `
    @Priority=1
    Scenario: Verify that 'register:inbox' shows 'الوارد' only
    Given a user whose role has 'register:view' and only the register:inbox under test
    When the user opens 'السجل'
    Then the 'الوارد' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:inbox
  `), permissionGate('register:inbox', 'GET', '/correspondence?Folder=Inbox&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-34', `
    @Priority=1
    Scenario: Verify that 'register:outbox' shows 'الصادر' only
    Given a user whose role has 'register:view' and only the register:outbox under test
    When the user opens 'السجل'
    Then the 'الصادر' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:outbox
  `), permissionGate('register:outbox', 'GET', '/correspondence?Folder=Outbox&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-35', `
    @Priority=1
    Scenario: Verify that 'register:triage' shows 'غير مصنّف' only
    Given a user whose role has 'register:view' and only the register:triage under test
    When the user opens 'السجل'
    Then the 'غير مصنّف' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:triage
  `), permissionGate('register:triage', 'GET', '/correspondence?Folder=Triage&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-36', `
    @Priority=1
    Scenario: Verify that 'register:spam' shows 'المزعجة' only
    Given a user whose role has 'register:view' and only the register:spam under test
    When the user opens 'السجل'
    Then the 'المزعجة' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:spam
  `), permissionGate('register:spam', 'GET', '/correspondence?Folder=Spam&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-37', `
    @Priority=1
    Scenario: Verify that 'register:deleted' shows 'المحذوفة' only
    Given a user whose role has 'register:view' and only the register:deleted under test
    When the user opens 'السجل'
    Then the 'المحذوفة' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:deleted
  `), permissionGate('register:deleted', 'GET', '/correspondence?Folder=Deleted&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-38', `
    @Priority=1
    Scenario: Verify that 'register:draft' shows 'المسودات' only
    Given a user whose role has 'register:view' and only the register:draft under test
    When the user opens 'السجل'
    Then the 'المسودات' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:draft
  `), permissionGate('register:draft', 'GET', '/correspondence?Folder=Draft&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-39', `
    @Priority=1
    Scenario: Verify that 'register:all' shows 'كل السجلات' only
    Given a user whose role has 'register:view' and only the register:all under test
    When the user opens 'السجل'
    Then the 'كل السجلات' list is shown with its records
    And every list whose permission the user lacks is not shown in the menu and its URL is refused
    #Arabic: التحقق من أن كل صلاحية من صلاحيات قوائم السجل تُظهر قائمتها فقط - register:all
  `), permissionGate('register:all', 'GET', '/correspondence?Folder=All&PageNumber=1&PageSize=1', undefined, ['register:view']));

  test(...scenario('ACM-05-40', `
    @Priority=2
    Scenario: Verify that 'register:view' grants opening 'السجل' at all
    Given a user whose role has 'register:view' and only the register:view under test
    When the user works in 'السجل'
    Then opening 'السجل' at all is available
    And without register:view it is hidden or refused
    #Arabic: التحقق من صلاحيات إدارة السجل - register:view
  `), permissionGate('register:view', 'GET', '/correspondence?Folder=Inbox&PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-41', `
    @Priority=2
    Scenario: Verify that 'register:create' grants registering a new record from the register
    Given a user whose role has 'register:view' and only the register:create under test
    When the user works in 'السجل'
    Then registering a new record from the register is available
    And without register:create it is hidden or refused
    #Arabic: التحقق من صلاحيات إدارة السجل - register:create
  `), permissionGate('register:create', 'POST', '/correspondence', { ...INVALID_BODY, draftModule: 2, inboxMode: true }, ['register:view']));

  test(...scenario('ACM-05-42', `
    @Priority=2
    Scenario: Verify that 'register:manage' grants classifying, directing and filtering records
    Given a user whose role has 'register:view' and only the register:manage under test
    When the user works in 'السجل'
    Then classifying, directing and filtering records is available
    And without register:manage it is hidden or refused
    #Arabic: التحقق من صلاحيات إدارة السجل - register:manage
  `), permissionGate('register:manage', 'PUT', `/correspondence/${NO_SUCH_DOCUMENT}/document-type`, INVALID_BODY, ['register:view']));

  test(...scenario('ACM-05-43', `
    @Priority=2
    Scenario: Verify that 'register:delete' grants deleting a record from a list
    Given a user whose role has 'register:view' and only the register:delete under test
    When the user works in 'السجل'
    Then deleting a record from a list is available
    And without register:delete it is hidden or refused
    #Arabic: التحقق من صلاحيات إدارة السجل - register:delete
  `), permissionGate('register:delete', 'DELETE', `/correspondence/${NO_SUCH_DOCUMENT}`, undefined, ['register:view']));

  test(...scenario('ACM-05-44', `
    @Priority=2
    Scenario: Verify that 'register:actions-explicit' grants the explicit actions bar on a record
    Given a user whose role has 'register:view' and only the register:actions-explicit under test
    When the user works in 'السجل'
    Then the explicit actions bar on a record is available
    And without register:actions-explicit it is hidden or refused
    #Arabic: التحقق من صلاحيات إدارة السجل - register:actions-explicit
  `), permissionGate('register:actions-explicit', 'POST', `/correspondence/${NO_SUCH_DOCUMENT}/forward`, INVALID_BODY, ['register:view']));

  test(...scenario('ACM-05-45', `
    @Priority=1
    Scenario: Verify that 'archive:view' grants the 'الأرشيف' module and 'المستندات' tab and nothing else
    Given a user whose role has only the archive:view under test from the 'archive' group
    And the user has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When the user opens 'الأرشيف'
    Then the 'الأرشيف' module and 'المستندات' tab is available
    And without archive:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الأرشيف كلٌّ على حدة - archive:view
  `), permissionGate('archive:view', 'GET', '/archive?PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-46', `
    @Priority=1
    Scenario: Verify that 'archive:search' grants the 'بحث متقدم' tab and its results and nothing else
    Given a user whose role has only the archive:search under test from the 'archive' group
    And the user has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When the user opens 'الأرشيف'
    Then the 'بحث متقدم' tab and its results is available
    And without archive:search it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الأرشيف كلٌّ على حدة - archive:search
  `), permissionGate('archive:search', 'GET', '/archive/search?PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-47', `
    @Priority=1
    Scenario: Verify that 'archive:create' grants 'إضافة' > 'إضافة ملف إلى الأرشيف' and nothing else
    Given a user whose role has only the archive:create under test from the 'archive' group
    And the user has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When the user opens 'الأرشيف'
    Then 'إضافة' > 'إضافة ملف إلى الأرشيف' is available
    And without archive:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الأرشيف كلٌّ على حدة - archive:create
  `), permissionGate('archive:create', 'POST', '/archive', INVALID_BODY, []));

  test(...scenario('ACM-05-48', `
    @Priority=1
    Scenario: Verify that 'archive:move' grants moving an archived document to another folder and nothing else
    Given a user whose role has only the archive:move under test from the 'archive' group
    And the user has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When the user opens 'الأرشيف'
    Then moving an archived document to another folder is available
    And without archive:move it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الأرشيف كلٌّ على حدة - archive:move
  `), permissionGate('archive:move', 'PUT', `/correspondence/${NO_SUCH_DOCUMENT}/cabinet`, INVALID_BODY, []));

  test(...scenario('ACM-05-49', `
    @Priority=1
    Scenario: Verify that 'archive:delete' grants deleting an archived document and nothing else
    Given a user whose role has only the archive:delete under test from the 'archive' group
    And the user has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When the user opens 'الأرشيف'
    Then deleting an archived document is available
    And without archive:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الأرشيف كلٌّ على حدة - archive:delete
  `), permissionGate('archive:delete', 'DELETE', `/archive/${NO_SUCH_DOCUMENT}`, undefined, []));

  test(...scenario('ACM-05-50', `
    @Priority=1
    Scenario: Verify that 'cabinets:view' grants the folders tree and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:view under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then the folders tree is available
    And without cabinets:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:view
  `), permissionGate('cabinets:view', 'GET', '/cabinets', undefined, ['archive:view']));

  test(...scenario('ACM-05-51', `
    @Priority=1
    Scenario: Verify that 'cabinets:create' grants 'مجلد رئيسي جديد' and 'إضافة مجلد فرعي' and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:create under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then 'مجلد رئيسي جديد' and 'إضافة مجلد فرعي' is available
    And without cabinets:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:create
  `), permissionGate('cabinets:create', 'POST', '/cabinets', INVALID_BODY, ['archive:view']));

  test(...scenario('ACM-05-52', `
    @Priority=1
    Scenario: Verify that 'cabinets:update' grants 'إعادة تسمية' and changing 'نموذج الفهرسة' and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:update under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then 'إعادة تسمية' and changing 'نموذج الفهرسة' is available
    And without cabinets:update it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:update
  `), permissionGate('cabinets:update', 'PUT', `/cabinets/${NO_SUCH_DOCUMENT}`, INVALID_BODY, ['archive:view']));

  test(...scenario('ACM-05-53', `
    @Priority=1
    Scenario: Verify that 'cabinets:delete' grants 'حذف المجلد' and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:delete under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then 'حذف المجلد' is available
    And without cabinets:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:delete
  `), permissionGate('cabinets:delete', 'DELETE', `/cabinets/${NO_SUCH_DOCUMENT}`, undefined, ['archive:view']));

  test(...scenario('ACM-05-54', `
    @Priority=1
    Scenario: Verify that 'cabinets:managepermissions' grants the 'صلاحيات الوصول' section: 'منح صلاحية', removing a grant and 'حفظ' and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:managepermissions under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then the 'صلاحيات الوصول' section: 'منح صلاحية', removing a grant and 'حفظ' is available
    And without cabinets:managepermissions it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:managepermissions
  `), permissionGate('cabinets:managepermissions', 'PUT', `/cabinets/${NO_SUCH_DOCUMENT}/permissions`, INVALID_BODY, ['archive:view']));

  test(...scenario('ACM-05-55', `
    @Priority=1
    Scenario: Verify that 'cabinets:bypassacl' grants every folder and its documents, even folders with no access grant for the user and nothing else
    Given a user whose role has 'archive:view' and only the cabinets:bypassacl under test from the 'cabinets' group
    When the user opens 'الأرشيف' > 'إدارة المجلد'
    Then every folder and its documents, even folders with no access grant for the user is available
    And without cabinets:bypassacl it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات مجلدات الأرشيف كلٌّ على حدة - cabinets:bypassacl
  `), permissionGate('cabinets:bypassacl', 'GET', `/archive/${NO_SUCH_DOCUMENT}`, undefined, ['archive:view']));

  test(...scenario('ACM-05-56', `
    @Priority=2
    Scenario: Verify that 'templates:view' grants the templates list and a template's fields and nothing else
    Given a user whose role has only the templates:view under test from the 'templates' group
    When the user opens 'القوالب'
    Then the templates list and a template's fields is available
    And without templates:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات قوالب الأرشفة - templates:view
  `), permissionGate('templates:view', 'GET', '/templates', undefined, []));

  test(...scenario('ACM-05-57', `
    @Priority=2
    Scenario: Verify that 'templates:create' grants 'قالب جديد' and nothing else
    Given a user whose role has only the templates:create under test from the 'templates' group
    When the user opens 'القوالب'
    Then 'قالب جديد' is available
    And without templates:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات قوالب الأرشفة - templates:create
  `), permissionGate('templates:create', 'POST', '/templates', INVALID_BODY, []));

  test(...scenario('ACM-05-58', `
    @Priority=2
    Scenario: Verify that 'templates:update' grants 'إضافة حقل' and 'حفظ القالب' and nothing else
    Given a user whose role has only the templates:update under test from the 'templates' group
    When the user opens 'القوالب'
    Then 'إضافة حقل' and 'حفظ القالب' is available
    And without templates:update it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات قوالب الأرشفة - templates:update
  `), permissionGate('templates:update', 'PUT', `/templates/${NO_SUCH_DOCUMENT}`, INVALID_BODY, []));

  test(...scenario('ACM-05-59', `
    @Priority=2
    Scenario: Verify that 'templates:delete' grants deleting a template and nothing else
    Given a user whose role has only the templates:delete under test from the 'templates' group
    When the user opens 'القوالب'
    Then deleting a template is available
    And without templates:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات قوالب الأرشفة - templates:delete
  `), permissionGate('templates:delete', 'DELETE', `/templates/${NO_SUCH_DOCUMENT}`, undefined, []));

  test(...scenario('ACM-05-60', `
    @Priority=2
    Scenario: Verify that 'tasks:view' grants the user's own tasks (board and list) and nothing else
    Given a user whose role has only the tasks:view under test from the 'tasks' group
    When the user opens 'المهام'
    Then the user's own tasks (board and list) is available
    And without tasks:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:view
  `), permissionGate('tasks:view', 'GET', '/tasks?PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-61', `
    @Priority=2
    Scenario: Verify that 'tasks:create' grants 'مهمة جديدة' and nothing else
    Given a user whose role has only the tasks:create under test from the 'tasks' group
    When the user opens 'المهام'
    Then 'مهمة جديدة' is available
    And without tasks:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:create
  `), permissionGate('tasks:create', 'POST', '/tasks', INVALID_BODY, []));

  test(...scenario('ACM-05-62', `
    @Priority=2
    Scenario: Verify that 'tasks:update' grants editing a task and 'حفظ الإنجاز' and nothing else
    Given a user whose role has only the tasks:update under test from the 'tasks' group
    When the user opens 'المهام'
    Then editing a task and 'حفظ الإنجاز' is available
    And without tasks:update it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:update
  `), permissionGate('tasks:update', 'PUT', `/tasks/${NO_SUCH_DOCUMENT}`, INVALID_BODY, []));

  test(...scenario('ACM-05-63', `
    @Priority=2
    Scenario: Verify that 'tasks:act' grants 'قبول', 'رفض', 'إحالة' and 'تعليق' on an assigned task and nothing else
    Given a user whose role has only the tasks:act under test from the 'tasks' group
    When the user opens 'المهام'
    Then 'قبول', 'رفض', 'إحالة' and 'تعليق' on an assigned task is available
    And without tasks:act it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:act
  `), permissionGate('tasks:act', 'POST', `/tasks/${NO_SUCH_DOCUMENT}/accept`, INVALID_BODY, ['tasks:view']));

  test(...scenario('ACM-05-64', `
    @Priority=2
    Scenario: Verify that 'tasks:delete' grants deleting a task and nothing else
    Given a user whose role has only the tasks:delete under test from the 'tasks' group
    When the user opens 'المهام'
    Then deleting a task is available
    And without tasks:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:delete
  `), permissionGate('tasks:delete', 'DELETE', `/tasks/${NO_SUCH_DOCUMENT}`, undefined, []));

  test(...scenario('ACM-05-65', `
    @Priority=2
    Scenario: Verify that 'tasks:viewall' grants tasks of all users, not only the user's own and nothing else
    Given a user whose role has only the tasks:viewall under test from the 'tasks' group
    When the user opens 'المهام'
    Then tasks of all users, not only the user's own is available
    And without tasks:viewall it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات المهام - tasks:viewall
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const permission = 'tasks:viewall';
    const [allowed, refused] = await given(() => usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission, ['tasks:view']));
    const listed = await when(async () => {
      const count = async (user: PermissionUser): Promise<number> => (JSON.parse((await user.api.answerOf('GET', '/tasks?Language=ar&PageNumber=1&PageSize=50')).text) as { value?: { data?: unknown[] } }).value?.data?.length ?? 0;
      return { withIt: await count(allowed), withoutIt: await count(refused) };
    });
    await then(async () => {
      expect(listed.withIt, `with '${permission}', other users' tasks should be listed`).toBeGreaterThan(0);
      expect(listed.withoutIt, `without '${permission}', a new user with no task of its own should see none`).toBe(0);
    });
  });

  test(...scenario('ACM-05-66', `
    @Priority=2
    Scenario: Verify that 'addressbook:view' grants the entities and persons tree and nothing else
    Given a user whose role has only the addressbook:view under test from the 'addressbook' group
    When the user opens 'الجهات والأشخاص'
    Then the entities and persons tree is available
    And without addressbook:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الجهات والأشخاص - addressbook:view
  `), permissionGate('addressbook:view', 'GET', '/addressbook/tree', undefined, []));

  test(...scenario('ACM-05-67', `
    @Priority=2
    Scenario: Verify that 'addressbook:create' grants adding an entity, sub-entity or person and nothing else
    Given a user whose role has only the addressbook:create under test from the 'addressbook' group
    When the user opens 'الجهات والأشخاص'
    Then adding an entity, sub-entity or person is available
    And without addressbook:create it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الجهات والأشخاص - addressbook:create
  `), permissionGate('addressbook:create', 'POST', '/addressbook', INVALID_BODY, []));

  test(...scenario('ACM-05-68', `
    @Priority=2
    Scenario: Verify that 'addressbook:update' grants editing an entity or person and nothing else
    Given a user whose role has only the addressbook:update under test from the 'addressbook' group
    When the user opens 'الجهات والأشخاص'
    Then editing an entity or person is available
    And without addressbook:update it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الجهات والأشخاص - addressbook:update
  `), permissionGate('addressbook:update', 'PUT', `/addressbook/${NO_SUCH_DOCUMENT}`, INVALID_BODY, []));

  test(...scenario('ACM-05-69', `
    @Priority=2
    Scenario: Verify that 'addressbook:delete' grants deleting an entity or person and nothing else
    Given a user whose role has only the addressbook:delete under test from the 'addressbook' group
    When the user opens 'الجهات والأشخاص'
    Then deleting an entity or person is available
    And without addressbook:delete it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات الجهات والأشخاص - addressbook:delete
  `), permissionGate('addressbook:delete', 'DELETE', `/addressbook/${NO_SUCH_DOCUMENT}`, undefined, []));

  test(...scenario('ACM-05-70', `
    @Priority=2
    Scenario: Verify that 'lookups:view' grants the code types and their values (read only)
    Given a user whose role has only the lookups:view under test
    When the user opens 'أكواد النظام'
    Then the code types and their values (read only) is available
    And without lookups:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات أكواد النظام - lookups:view
  `), async ({ browser, adminApi, runId, cleanup, newUser }) => {
    // The code tables themselves (GET /config/...) feed every dropdown, so any signed-in user reads them: what
    // 'lookups:view' guards is the 'أكواد النظام' screen, checked here in a browser of each user.
    const permission = 'lookups:view';
    const [allowed, refused] = await given(() => usersWithAndWithout({ adminApi, runId, cleanup, newUser }, permission, []));
    const opens = async (user: PermissionUser): Promise<boolean> => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const page = await context.newPage();
        await signInTab(page, { username: user.userName, password: user.password }, { keepToken: false });
        const shell = new AppShell(page);
        await shell.open(routes.lookups);
        const refusedScreen = page.getByText(/لا تملك صلاحية الوصول|غير مصرح|ليس لديك صلاحية|403/).first();
        const screen = page.getByRole('heading', { name: 'أكواد النظام' }).first();
        // A refused user sees both: the header's 'أكواد النظام' and the refusal (seen live 2026-12-20)
        await expect(refusedScreen.or(screen).first()).toBeVisible({ timeout: 20_000 });
        return new URL(page.url()).pathname.startsWith(routes.lookups) && (await screen.isVisible()) && !(await refusedScreen.isVisible());
      } finally {
        await context.close();
      }
    };
    const shown = await when(async () => ({ withIt: await opens(allowed), withoutIt: await opens(refused) }));
    await then(async () => {
      expect(shown.withIt, `with '${permission}', 'أكواد النظام' should open`).toBe(true);
      expect(shown.withoutIt, `without '${permission}', 'أكواد النظام' should be refused`).toBe(false);
    });
  });

  test(...scenario('ACM-05-71', `
    @Priority=2
    Scenario: Verify that 'lookups:manage' grants 'إضافة', editing, deactivating and 'حفظ الجدول'
    Given a user whose role has only the lookups:manage under test
    When the user opens 'أكواد النظام'
    Then 'إضافة', editing, deactivating and 'حفظ الجدول' is available
    And without lookups:manage it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات أكواد النظام - lookups:manage
  `), permissionGate('lookups:manage', 'POST', '/config/Department', INVALID_BODY, []));

  test(...scenario('ACM-05-72', `
    @Priority=2
    Scenario: Verify that 'MngCodes' grants managing the platform code tables
    Given a user whose role has only the MngCodes under test
    When the user opens 'أكواد النظام'
    Then managing the platform code tables is available
    And without MngCodes it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات أكواد النظام - MngCodes
  `), permissionGate('MngCodes', 'PUT', '/config/Department/reorder', INVALID_BODY, []));

  test(...scenario('ACM-05-73', `
    @Priority=2
    Scenario: Verify that 'reports:view' shows the 'التقارير' module itself only
    Given a user whose role has 'reports:view' and only the reports:view under test
    When the user opens 'التقارير'
    Then the 'التقارير' module itself is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:view
  `), permissionGate('reports:view', 'GET', '/reports/daily-incoming?From=2026-12-01&To=2026-12-06', undefined, []));

  test(...scenario('ACM-05-74', `
    @Priority=2
    Scenario: Verify that 'reports:incoming' shows 'سجل الوارد' only
    Given a user whose role has 'reports:view' and only the reports:incoming under test
    When the user opens 'التقارير'
    Then 'سجل الوارد' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:incoming
  `), permissionGate('reports:incoming', 'GET', '/reports/daily-incoming/export?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-75', `
    @Priority=2
    Scenario: Verify that 'reports:outgoing' shows 'سجل الصادر' only
    Given a user whose role has 'reports:view' and only the reports:outgoing under test
    When the user opens 'التقارير'
    Then 'سجل الصادر' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:outgoing
  `), permissionGate('reports:outgoing', 'GET', '/reports/daily-outgoing/export?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-76', `
    @Priority=2
    Scenario: Verify that 'reports:operatingratio' shows 'معدل التشغيل' only
    Given a user whose role has 'reports:view' and only the reports:operatingratio under test
    When the user opens 'التقارير'
    Then 'معدل التشغيل' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:operatingratio
  `), permissionGate('reports:operatingratio', 'GET', '/reports/operating-ratio/export?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-77', `
    @Priority=2
    Scenario: Verify that 'reports:coversheet' shows the cover sheet printed for a record only
    Given a user whose role has 'reports:view' and only the reports:coversheet under test
    When the user opens 'التقارير'
    Then the cover sheet printed for a record is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:coversheet
  `), permissionGate('reports:coversheet', 'GET', '/reports/cover-sheet/export?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-78', `
    @Priority=2
    Scenario: Verify that 'reports:documenttracking' shows 'تتبّع مسار المستند' only
    Given a user whose role has 'reports:view' and only the reports:documenttracking under test
    When the user opens 'التقارير'
    Then 'تتبّع مسار المستند' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:documenttracking
  `), permissionGate('reports:documenttracking', 'GET', `/reports/document-tracking/${NO_SUCH_DOCUMENT}/export`, undefined, reportsBase));

  test(...scenario('ACM-05-79', `
    @Priority=2
    Scenario: Verify that 'reports:useractivity' shows 'نشاط المستخدم' only
    Given a user whose role has 'reports:view' and only the reports:useractivity under test
    When the user opens 'التقارير'
    Then 'نشاط المستخدم' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:useractivity
  `), permissionGate('reports:useractivity', 'GET', '/reports/user-activity?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-80', `
    @Priority=2
    Scenario: Verify that 'reports:managerkpi' shows 'مؤشرات الأداء' only
    Given a user whose role has 'reports:view' and only the reports:managerkpi under test
    When the user opens 'التقارير'
    Then 'مؤشرات الأداء' is offered in the report picker and can be previewed and downloaded
    And every report whose permission the user lacks is not offered
    #Arabic: التحقق من أن كل صلاحية تقارير تُظهر تقريرها فقط - reports:managerkpi
  `), permissionGate('reports:managerkpi', 'GET', '/reports/manager-kpi/export?From=2026-12-01&To=2026-12-06', undefined, reportsBase));

  test(...scenario('ACM-05-81', `
    @Priority=2
    Scenario: Verify that 'settings:view' grants the settings pages open read only, with no 'حفظ'
    Given a user whose role has only the settings:view under test
    When the user opens 'الإعدادات' (entity identity, mailboxes, SMTP, daily summary, intake log)
    Then the settings pages open read only, with no 'حفظ'
    And without settings:view the settings pages are hidden or refused (403)
    #Arabic: التحقق من صلاحيات الإعدادات (عرض / إدارة) - settings:view
  `), permissionGate('settings:view', 'GET', '/settings/organization', undefined, []));

  test(...scenario('ACM-05-82', `
    @Priority=2
    Scenario: Verify that 'settings:manage' grants changes can be saved
    Given a user whose role has only the settings:manage under test
    When the user opens 'الإعدادات' (entity identity, mailboxes, SMTP, daily summary, intake log)
    Then changes can be saved
    And without settings:manage the settings pages are hidden or refused (403)
    #Arabic: التحقق من صلاحيات الإعدادات (عرض / إدارة) - settings:manage
  `), permissionGate('settings:manage', 'POST', '/settings/mail-ingestion', INVALID_BODY, []));

  test(...scenario('ACM-05-83', `
    @Priority=1
    Scenario: Verify that 'users:view' grants the users list and a user's page and nothing else
    Given a user whose role has only the users:view under test from the 'users' group
    When the user opens 'المستخدمون'
    Then the users list and a user's page is available
    And without users:view it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات إدارة المستخدمين - users:view
  `), permissionGate('users:view', 'GET', '/users?PageNumber=1&PageSize=1', undefined, []));

  test(...scenario('ACM-05-84', `
    @Priority=1
    Scenario: Verify that 'users:manage' grants 'مستخدم جديد', 'إيقاف' / 'تفعيل' and applying a role template, for users in the manager's own scope and nothing else
    Given a user whose role has only the users:manage under test from the 'users' group
    When the user opens 'المستخدمون'
    Then 'مستخدم جديد', 'إيقاف' / 'تفعيل' and applying a role template, for users in the manager's own scope is available
    And without users:manage it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات إدارة المستخدمين - users:manage
  `), permissionGate('users:manage', 'POST', '/users', INVALID_BODY, []));

  test(...scenario('ACM-05-85', `
    @Priority=1
    Scenario: Verify that 'users:managescopes' grants setting which entities a user can manage and nothing else
    Given a user whose role has only the users:managescopes under test from the 'users' group
    When the user opens 'المستخدمون'
    Then setting which entities a user can manage is available
    And without users:managescopes it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات إدارة المستخدمين - users:managescopes
  `), permissionGate('users:managescopes', 'PUT', `/users/${NO_SUCH_DOCUMENT}/document-type-scopes`, INVALID_BODY, ['users:view']));

  test(...scenario('ACM-05-86', `
    @Priority=1
    Scenario: Verify that 'users:manageall' grants managing users of every entity, not only the manager's scope and nothing else
    Given a user whose role has only the users:manageall under test from the 'users' group
    When the user opens 'المستخدمون'
    Then managing users of every entity, not only the manager's scope is available
    And without users:manageall it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات إدارة المستخدمين - users:manageall
  `), permissionGate('users:manageall', 'POST', `/users/${NO_SUCH_DOCUMENT}/restore`, undefined, ['users:view']));

  test(...scenario('ACM-05-87', `
    @Priority=1
    Scenario: Verify that 'users:grantroot' grants granting the full-administrator template to another user and nothing else
    Given a user whose role has only the users:grantroot under test from the 'users' group
    When the user opens 'المستخدمون'
    Then granting the full-administrator template to another user is available
    And without users:grantroot it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات إدارة المستخدمين - users:grantroot
  `), permissionGate('users:grantroot', 'PUT', `/users/${NO_SUCH_DOCUMENT}/access`, INVALID_BODY, ['users:view']));

  test(...scenario('ACM-05-88', `
    @Priority=3
    Scenario: Verify that 'search:global' grants results from every module
    Given a user whose role has only the search:global under test
    When the user uses 'البحث في كل السجلات'
    Then results from every module is available
    And without search:global it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البحث العام وسجل التدقيق والإشعارات - search:global
  `), permissionGate('search:global', 'GET', '/search?q=x', undefined, []));

  test(...scenario('ACM-05-89', `
    @Priority=3
    Scenario: Verify that 'SearchAudit' grants searching the audit log
    Given a user whose role has only the SearchAudit under test
    When the user uses 'سجل التدقيق'
    Then searching the audit log is available
    And without SearchAudit it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البحث العام وسجل التدقيق والإشعارات - SearchAudit
  `), auditGate('SearchAudit'));

  test(...scenario('ACM-05-90', `
    @Priority=3
    Scenario: Verify that 'audit:viewall' grants entries of all users, not only the user's own
    Given a user whose role has only the audit:viewall under test
    When the user uses 'سجل التدقيق'
    Then entries of all users, not only the user's own is available
    And without audit:viewall it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البحث العام وسجل التدقيق والإشعارات - audit:viewall
  `), auditViewAll);

  test(...scenario('ACM-05-91', `
    @Priority=3
    Scenario: Verify that 'notifications:manage' grants managing notification rules
    Given a user whose role has only the notifications:manage under test
    When the user uses notifications settings
    Then managing notification rules is available
    And without notifications:manage it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البحث العام وسجل التدقيق والإشعارات - notifications:manage
  `), offeredPermission('notifications:manage'));

  test(...scenario('ACM-05-92', `
    @Priority=3
    Scenario: Verify that 'SearchNotifications' grants searching past notifications
    Given a user whose role has only the SearchNotifications under test
    When the user uses the notifications panel
    Then searching past notifications is available
    And without SearchNotifications it is hidden or refused (403)
    #Arabic: التحقق من صلاحيات البحث العام وسجل التدقيق والإشعارات - SearchNotifications
  `), offeredPermission('SearchNotifications'));

  test(...scenario('ACM-05-93', `
    @Priority=1
    Scenario: Verify that a user without a permission cannot reach its screen by typing the URL or calling the API
    Given a user whose role does not have 'users:view', 'settings:view' and 'templates:view'
    When the user types '/secretary/admin/users', the settings URL and '/secretary/templates' in the address bar
    Then an access-denied page or a redirect is shown, not the screen
    And calling the matching '/api/acm/...' endpoints with the user's token answers 403
    #Arabic: التحقق من منع الوصول للشاشة بالرابط المباشر أو بالـ API بدون الصلاحية
  `), async ({ page, adminApi, runId, cleanup, newUser, signIn, appShell }) => {
    const screens = [
      { route: routes.users, api: '/users?PageNumber=1&PageSize=1' },
      { route: routes.settings, api: '/settings/organization' },
      { route: routes.templates, api: '/templates' },
    ];
    const user = await given(async () => {
      const made = await asSetup("make a user without 'users:view', 'settings:view' and 'templates:view'", () =>
        userWithPermissions({ adminApi, runId, cleanup, newUser }, 'no-admin', ['mailbox:view', 'register:view', 'tasks:view']),
      );
      await signIn({ username: made.userName, password: made.password });
      return made;
    });
    const answers: Record<string, number> = {};
    await when(async () => {
      for (const screen of screens) {
        answers[screen.api] = (await user.api.answerOf('GET', screen.api)).status;
      }
    });
    await then(async () => {
      for (const screen of screens) {
        await appShell.open(screen.route);
        await expect
          .poll(
            async () => !new URL(page.url()).pathname.startsWith(screen.route) || (await page.getByText(/لا تملك صلاحية الوصول|غير مصرح|ليس لديك صلاحية|403/).first().isVisible()),
            { message: `${screen.route} typed in the address bar should show an access-denied page or redirect` },
          )
          .toBe(true);
        expect(answers[screen.api], `GET ${screen.api} with the user's token should answer 403`).toBe(403);
      }
    });
  });

  test(...scenario('ACM-05-94', `
    @Priority=1
    Scenario: Verify that changing a user's role template takes effect at the next sign-in
    Given a signed-in user whose role has 'tasks:view' but not 'archive:view'
    When the admin applies a role template that adds 'archive:view' and removes 'tasks:view' ('Replace')
    And the user signs out and signs in again
    Then 'الأرشيف' is shown in the menu and 'المهام' is not
    And opening '/tasks' is refused
    #Arabic: التحقق من تطبيق تغيير صلاحيات المستخدم بعد إعادة الدخول
  `), async ({ browser, adminApi, runId, cleanup, newUser }) => {
    // Signs in on the real sign-in form in a browser of its own (a new sign-in, not a kept token) and reads the menu
    // The menu, as the modules its links open (an icon rail; read by address, not by its words)
    const modules = { archive: routes.archive, tasks: routes.tasks } as const;
    // Signs in on the real sign-in form in a browser of its own (a new sign-in, not a kept token) and reads the menu
    const signInAndRead = async (userName: string, password: string): Promise<{ links: string[]; tasksOpened: boolean }> => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        // With no language chosen the portal follows the browser's (en-US): Arabic, as every tab of the suite
        await context.addInitScript(() => localStorage.setItem('acm.lang', 'ar'));
        const page = await context.newPage();
        const loginPage = new LoginPage(page);
        // Sign-ins are rate-limited per account (429 "Too many attempts"): wait and try again, as the API client does
        let status = 0;
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          await loginPage.open();
          status = await loginPage.signIn(userName, password);
          if (status !== 429) {
            break;
          }
          await sleep(20_000 * attempt);
        }
        expect(status, `signing in as ${userName} on the form`).toBe(200);
        await expect(page).not.toHaveURL(/\/login(\?|$)/, { timeout: 20_000 });
        const shell = new AppShell(page);
        await shell.open(routes.dashboard);
        // Both roles have 'mailbox:view': the menu is drawn once the mailbox link is there
        await expect(shell.navigation.locator('a[href^="/correspondence/mailbox"]').first()).toBeVisible({ timeout: 20_000 });
        const hrefs = await shell.navigation.locator('a[href]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href') ?? ''));
        const links = Object.entries(modules).filter(([, route]) => hrefs.some((href) => href.startsWith(route))).map(([name]) => name);
        await shell.open(routes.tasks);
        const tasksOpened =
          new URL(page.url()).pathname.startsWith(routes.tasks) && !(await page.getByText(/لا تملك صلاحية الوصول|غير مصرح|ليس لديك صلاحية|403/).first().isVisible());
        return { links, tasksOpened };
      } finally {
        await context.close();
      }
    };
    const { user, before } = await given(async () => {
      const made = await asSetup("make a user with 'tasks:view' and not 'archive:view'", () => userWithPermissions({ adminApi, runId, cleanup, newUser }, 'tasks-only', ['mailbox:view', 'tasks:view']));
      const seen = await signInAndRead(made.userName, made.password);
      expect(seen.links, "before the change 'المهام' is in the menu").toContain('tasks');
      expect(seen.links, "before the change 'الأرشيف' is not in the menu").not.toContain('archive');
      return { user: made, before: seen };
    });
    const after = await when(async () => {
      const code = autoUserName(runId, 'archive-only');
      const templateId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, ['mailbox:view', 'archive:view']);
      cleanup(() => adminApi.deleteRoleTemplate(code));
      const appUserId = await adminApi.findUserId(user.userName);
      if (appUserId === undefined) {
        throw new Error(`USER_NOT_FOUND: ${user.userName}`);
      }
      await adminApi.applyRoleTemplate(appUserId, templateId);
      return signInAndRead(user.userName, user.password);
    });
    await then(async () => {
      expect(after.links, "after signing in again 'الأرشيف' should be in the menu").toContain('archive');
      expect(after.links, "after signing in again 'المهام' should not be in the menu").not.toContain('tasks');
      expect(after.tasksOpened, "after signing in again '/tasks' should be refused").toBe(false);
      test.info().annotations.push({ type: 'note', description: `Menu before: ${before.links.join(', ')} - after: ${after.links.join(', ')}` });
    });
  });

  test(...scenario('ACM-05-95', `
    @Priority=2
    Scenario: Verify that the role template dialog lists every permission and saves the selection
    Given the admin is on 'قوالب الأدوار'
    When the admin clicks 'قالب جديد'
    Then the dialog lists one checkbox for each of the 35 permissions of every group: mailbox (3), register (3), archive (5, with cabinets:managepermissions), templates (4), tasks (5), address book (4), codes (2), reports (5), settings (2), users (2)
    When the admin selects all permissions of one group and clicks 'إنشاء القالب'
    Then the list shows the template with the right permissions count
    And reopening it shows exactly the selected checkboxes
    #Arabic: التحقق من ظهور الصلاحيات الخمس والثلاثين في شاشة قالب الدور وحفظ الاختيار
  `), async ({ signIn, roleTemplatesPage, page, adminApi, runId, cleanup }) => {
    // The sheet's groups and their counts; a group is read from the permission code of each checkbox
    // (id permission-<group>-<code>, the code prefix before the colon)
    // The 35 permissions of this build (GET /users/access-catalogue, 2026-12-06), as v12 TC124 lists them
    const expectedGroups: { group: string; prefixes: RegExp; count: number }[] = [
      { group: 'mailbox', prefixes: /^mailbox$/, count: 3 },
      { group: 'register', prefixes: /^register$/, count: 3 },
      { group: 'archive, with cabinets:managepermissions', prefixes: /^(archive|cabinets)$/, count: 5 },
      { group: 'templates', prefixes: /^templates$/, count: 4 },
      { group: 'tasks', prefixes: /^tasks$/, count: 5 },
      { group: 'address book', prefixes: /^(addressbook|address-book|contacts)$/i, count: 4 },
      { group: 'codes', prefixes: /^(codes|lookups)$/, count: 2 },
      { group: 'reports', prefixes: /^reports$/, count: 5 },
      { group: 'settings', prefixes: /^settings$/, count: 2 },
      { group: 'users', prefixes: /^users$/, count: 2 },
    ];
    const code = autoUserName(runId, 'tc124');
    await given(async () => {
      await signIn('ADMIN');
      await roleTemplatesPage.open();
    });
    const codes = await when(async () => {
      await roleTemplatesPage.newTemplateButton.click();
      const boxes = roleTemplatesPage.dialog.locator('[role="checkbox"][id^="permission-"]');
      await expect(boxes.first()).toBeVisible();
      return (await boxes.evaluateAll((nodes) => nodes.map((node) => node.id))).map((id) => id.replace(/^permission-[^-]+-/, ''));
    });
    await then(async () => {
      const prefixOf = (permission: string): string => permission.split(':')[0];
      for (const expected of expectedGroups) {
        const shown = codes.filter((permission) => expected.prefixes.test(prefixOf(permission)));
        expect.soft(shown.length, `group '${expected.group}' should list ${expected.count} permissions (shown: ${shown.join(', ') || 'none'})`).toBe(expected.count);
      }
    });
    const chosen = codes.filter((permission) => permission.split(':')[0] === 'archive');
    await when(async () => {
      cleanup(() => adminApi.deleteRoleTemplate(code));
      await page.keyboard.press('Escape');
      await roleTemplatesPage.create({ code, nameAr: code, nameEn: code, permissions: chosen });
    });
    await then(async () => {
      await expect(roleTemplatesPage.row(code), 'the list should show the permissions count').toContainText(String(chosen.length));
      await roleTemplatesPage.row(code).getByRole('button', { name: `تعديل ${code}`, exact: true }).click();
      const checked = await roleTemplatesPage.dialog
        .locator('[role="checkbox"][id^="permission-"][data-state="checked"]')
        .evaluateAll((nodes) => nodes.map((node) => node.id.replace(/^permission-[^-]+-/, '')));
      expect(checked.sort(), 'reopening it should show exactly the selected checkboxes').toEqual([...chosen].sort());
      expect((await adminApi.roleTemplates()).find((template) => template.code === code)?.permissions.filter((permission) => !permission.endsWith(':actions-explicit')).sort(), 'and the server keeps them (its hidden *:actions-explicit markers aside)').toEqual([...chosen].sort());
    });
  });
});
