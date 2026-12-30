import { expect, test } from '../../../src/fixtures/acm.fixture';
import type { AcmApi } from '../../../src/api/acm-api';
import type { EntitiesPage } from '../../../src/pages/admin/entities.page';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { asSetup } from '../../../src/utils/core/setup-step';
import { autoEmail, autoName, runMarker } from '../../../src/domain/acm-names';
import { club, directions } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-02 - Entities and Persons
// The test cases of "ACM-02 - Entities and Persons.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// What a case creates through the screen is removed after it by its run id (persons first, then entities).
//========================================================================================

/** 'نوع الجهة' as the details of a selected entity show it. */
const entityType = { internal: 'داخلى', external: 'خارجى' } as const;

test.describe('ACM-02 Entities and Persons', () => {

  test(...scenario('ACM-02-01', `
    @Priority=1
    Scenario: Verify that the admin can create an internal main entity with three sub-entities
    Given the admin is on 'الجهات'
    When the admin creates the internal main entity 'النادي الأهلي'
    And creates the sub-entities 'إدارة الكرة', 'إدارة العضويات' and 'الإدارة المالية' under it
    Then the tree shows 'النادي الأهلي' with the 3 sub-entities nested under it
    And 'نوع الجهة' is internal
    #Arabic: التحقق من إنشاء جهة رئيسية داخلية (النادي الأهلي) وتحتها 3 جهات فرعية
  `), async ({ signIn, runId, adminApi, cleanup, entitiesPage }) => {
    const mainEntity = autoName(runId, club.main);
    const subEntities = Object.values(club.subEntities).map((name) => autoName(runId, name));

    await given(async () => {
      cleanup(() => adminApi.deleteAddressBookMatching(runId));
      await signIn('ADMIN');
      await entitiesPage.open();
    });

    await when(async () => {
      await entitiesPage.createEntity({ name: mainEntity, type: 'internal' });
      for (const sub of subEntities) {
        await entitiesPage.createEntity({ name: sub, type: 'internal', parentName: mainEntity });
      }
    });

    await then(async () => {
      await entitiesPage.search(runMarker(runId));
      const mainNode = entitiesPage.node(mainEntity);
      await expect(mainNode).toBeVisible();
      for (const sub of subEntities) {
        // Nested: the sub-entity's node is inside the main entity's node
        await expect(mainNode.getByRole('treeitem').filter({ has: entitiesPage.nameButton(sub) }), `'${sub}' under '${mainEntity}'`).toHaveCount(1);
      }
      for (const name of [mainEntity, ...subEntities]) {
        await entitiesPage.select(name);
        await expect(entitiesPage.details(), `'نوع الجهة' of '${name}'`).toContainText(entityType.internal);
      }
    });
  });

  test(...scenario('ACM-02-02', `
    @Priority=1
    Scenario: Verify that persons can be registered under the main entity and each sub-entity with a unique email
    Given 'النادي الأهلي' and its 3 sub-entities exist
    When the admin clicks 'شخص جديد' and adds 'محمد عادل' under 'النادي الأهلي'
    And adds 'كريم حسن' and 'عمرو فتحي' under 'إدارة الكرة'
    And adds 'منى سعيد' under 'إدارة العضويات' and 'هشام رضا' under 'الإدارة المالية'
    And each person has a unique email
    Then each person appears under the correct entity in the tree
    #Arabic: التحقق من تسجيل أشخاص تحت النادي الأهلي وكل إدارة فرعية ببريد مختلف لكل شخص
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const entityNames = {
      main: autoName(runId, club.main),
      football: autoName(runId, club.subEntities.football),
      members: autoName(runId, club.subEntities.members),
      finance: autoName(runId, club.subEntities.finance),
    };

    await given(async () => {
      await asSetup('create النادي الأهلي and its 3 sub-entities', async () => {
        // Removed after the case: the persons made through the screen first, then the entities
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const mainId = await adminApi.createEntity(entityNames.main, { type: 1 });
        for (const sub of ['football', 'members', 'finance'] as const) {
          await adminApi.createEntity(entityNames[sub], { type: 1, parentId: mainId });
        }
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });

    const persons = club.persons.map((person) => ({ name: autoName(runId, person.name), entity: entityNames[person.entity], email: autoEmail(runId, person.key) }));

    await when(async () => {
      for (const person of persons) {
        await entitiesPage.createPerson({ name: person.name, entityName: person.entity, email: person.email });
      }
    });

    await then(async () => {
      await entitiesPage.search(runMarker(runId));
      for (const person of persons) {
        await expect(entitiesPage.node(person.entity).getByRole('treeitem').filter({ has: entitiesPage.nameButton(person.name) }), `'${person.name}' under '${person.entity}'`).not.toHaveCount(0);
      }
      expect(new Set(persons.map((person) => person.email)).size, 'each person has a unique e-mail').toBe(persons.length);
    });
  });

  test(...scenario('ACM-02-03', `
    @Priority=1
    Scenario: Verify that an external entity can be created with a person
    Given the admin is on 'الجهات'
    When the admin creates the external entity 'الاتحاد المصري لكرة القدم'
    And adds the person 'مسؤول المراسلات' with email 'external.entity@example.com'
    Then the entity appears with 'نوع الجهة' external
    And it can be selected as 'الجهة المستقبِلة' for outgoing correspondence
    #Arabic: التحقق من إنشاء الجهة الخارجية الاتحاد المصري لكرة القدم وإضافة شخص ببريد إلكتروني عليها
  `), async ({ signIn, runId, adminApi, cleanup, entitiesPage, correspondenceForm }) => {
    const externalEntity = autoName(runId, club.externalEntity);
    const personName = autoName(runId, 'مسؤول المراسلات');
    // The sheet's address, made unique per run so runs do not collide
    const email = autoEmail(runId, 'external.entity');

    await given(async () => {
      cleanup(() => adminApi.deleteAddressBookMatching(runId));
      await signIn('ADMIN');
      await entitiesPage.open();
    });

    await when(async () => {
      await entitiesPage.createEntity({ name: externalEntity, type: 'external' });
      await entitiesPage.createPerson({ name: personName, entityName: externalEntity, email });
    });

    await then(async () => {
      await entitiesPage.select(externalEntity);
      await expect(entitiesPage.details(), "'نوع الجهة' external").toContainText(entityType.external);
      // The search by the run id shows the entity with the person under it
      await entitiesPage.search(runMarker(runId));
      await expect(entitiesPage.node(externalEntity).getByRole('treeitem').filter({ has: entitiesPage.nameButton(personName) })).toHaveCount(1);
      // Selectable as 'الجهة المستقبِلة' of an outgoing correspondence
      await correspondenceForm.open();
      await correspondenceForm.chooseDirection(directions.outgoing.label);
      // The receiving party of an outgoing record is «موجه إلى» (#to); «الجهة المرسلة» lists the club only (2026-12-21)
      await correspondenceForm.pickRecipient(externalEntity, correspondenceForm.to);
    });
  });

  test(...scenario('ACM-02-04', `
    @Priority=3
    Scenario: Verify that an entity or person can be edited and deleted
    Given an entity or person is selected
    When the user edits its data and saves
    Then the changes are displayed
    When the user deletes a record not used in correspondence
    Then it is removed from the tree
    #Arabic: التحقق من تعديل وحذف جهة أو شخص
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const initialName = autoName(runId, 'جهة للتعديل');
    const updatedName = autoName(runId, 'جهة معدلة');

    await given(async () => {
      await asSetup('create an entity', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        await adminApi.createEntity(initialName, { type: 1 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });

    await when(() => entitiesPage.editNode(initialName, updatedName));
    await then(async () => {
      await entitiesPage.search(runMarker(runId));
      await expect(entitiesPage.node(updatedName), 'the new name').toBeVisible();
      await expect(entitiesPage.node(initialName), 'the old name is gone').toHaveCount(0);
    });

    await when(() => entitiesPage.deleteNode(updatedName));
    await then(async () => {
      await entitiesPage.searchInput.fill(runMarker(runId));
      await expect(entitiesPage.node(updatedName), 'removed from the tree').toHaveCount(0);
    });
  });

  test(...scenario('ACM-02-05', `
    @Priority=4
    Scenario: Verify that searching entities and persons filters the tree
    Given the entities tree contains many records
    When the user searches by name
    Then only matching entities and persons are displayed
    #Arabic: التحقق من البحث في الجهات والأشخاص
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const targetEntity = autoName(runId, 'جهة للبحث فريدة');
    const targetPerson = autoName(runId, 'شخص للبحث فريد');
    const otherEntity = autoName(runId, 'جهة أخرى مختلفة تماما');

    await given(async () => {
      await asSetup('create the records to search', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const id = await adminApi.createEntity(targetEntity, { type: 1 });
        await adminApi.createPerson(targetPerson, id, autoEmail(runId, 'search'));
        await adminApi.createEntity(otherEntity, { type: 1 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });

    await when(() => entitiesPage.search(`للبحث فريدة ${runMarker(runId)}`));
    await then(async () => {
      await expect(entitiesPage.node(targetEntity), 'the matching entity').toBeVisible();
      await expect(entitiesPage.node(otherEntity), 'a record that does not match').toHaveCount(0);
    });
    await when(() => entitiesPage.search(targetPerson));
    await then(async () => {
      await expect(entitiesPage.node(targetPerson), 'the matching person').toBeVisible();
      await expect(entitiesPage.node(otherEntity)).toHaveCount(0);
    });
  });
  test(...scenario('ACM-02-06', `
    @Priority=2
    Scenario: Verify that the admin can create a sub-entity under the external entity with its own person
    Given the external entity 'الاتحاد المصري لكرة القدم' exists
    When the admin is on 'الجهات' and creates the sub-entity 'لجنة المسابقات' under 'الاتحاد المصري لكرة القدم'
    And adds the person 'منسق لجنة المسابقات' with email 'competitions.committee@example.com' under it
    Then the tree shows 'لجنة المسابقات' nested under 'الاتحاد المصري لكرة القدم' with 'نوع الجهة' external
    And 'لجنة المسابقات' can be selected as 'الجهة المستقبِلة' for outgoing correspondence
    #Arabic: التحقق من إنشاء جهة فرعية (لجنة المسابقات) تحت الجهة الخارجية الاتحاد المصري لكرة القدم بشخص وبريد خاص بها
  `), async ({ signIn, runId, adminApi, cleanup, entitiesPage, correspondenceForm }) => {
    const efa = autoName(runId, club.externalEntity);
    const committee = autoName(runId, 'لجنة المسابقات');
    const coordinator = autoName(runId, 'منسق لجنة المسابقات');
    await given(async () => {
      await asSetup('create the football association', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        await adminApi.createEntity(efa, { type: 2 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(async () => {
      await entitiesPage.createEntity({ name: committee, type: 'external', parentName: efa });
      // The sheet's address, made unique per run
      await entitiesPage.createPerson({ name: coordinator, entityName: committee, email: autoEmail(runId, 'competitions.committee') });
    });
    await then(async () => {
      await entitiesPage.search(runMarker(runId));
      await expect(entitiesPage.node(efa).getByRole('treeitem').filter({ has: entitiesPage.nameButton(committee) }), `'${committee}' under '${efa}'`).not.toHaveCount(0);
      await entitiesPage.select(committee);
      await expect(entitiesPage.details(), "'نوع الجهة' external").toContainText(entityType.external);
      await correspondenceForm.open();
      await correspondenceForm.chooseDirection(directions.outgoing.label);
      await correspondenceForm.pickRecipient(committee, correspondenceForm.to);
    });
  });

  test(...scenario('ACM-02-07', `
    @Priority=2
    Scenario: Verify that a person cannot be saved with an invalid email or an email already used by another person
    Given 'كريم حسن' exists under 'إدارة الكرة' with his email
    When the admin clicks 'شخص جديد' under 'إدارة العضويات' and enters 'مروة علي' with the email 'marwa.ali@'
    Then a validation message for the email format is displayed and the person is not saved
    When the admin enters the same email used by 'كريم حسن'
    Then a duplicate email validation message is displayed
    And no second person is created with that email
    #Arabic: التحقق من رفض حفظ شخص ببريد غير صحيح أو ببريد مستخدم لشخص آخر
  `), async ({ page, signIn, runId, adminApi, cleanup, entitiesPage }) => {
    const members = autoName(runId, club.subEntities.members);
    const marwa = autoName(runId, 'مروة علي');
    const karimEmail = autoEmail(runId, 'karim-hassan');
    await given(async () => {
      await asSetup('create كريم حسن under إدارة الكرة, and إدارة العضويات', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const mainId = await adminApi.createEntity(autoName(runId, club.main), { type: 1 });
        const footballId = await adminApi.createEntity(autoName(runId, club.subEntities.football), { type: 1, parentId: mainId });
        await adminApi.createEntity(members, { type: 1, parentId: mainId });
        await adminApi.createPerson(autoName(runId, 'كريم حسن'), footballId, karimEmail);
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    const invalid = await when(async () => {
      await entitiesPage.openNewPerson(members);
      await entitiesPage.dialog.locator('#ab-name').fill(marwa);
      await entitiesPage.dialog.locator('#ab-email').fill('marwa.ali@');
      return entitiesPage.trySave();
    });
    await then(async () => {
      expect(invalid === undefined || invalid >= 400, "an e-mail like 'marwa.ali@' should be refused").toBe(true);
      await expect(entitiesPage.dialog, 'the form stays open').toBeVisible();
      await expect.poll(() => entitiesPage.dialogMessages(), { message: 'a message for the e-mail format' }).toMatch(/بريد|صحيح|صالح|email/i);
    });
    const duplicate = await when(async () => {
      await entitiesPage.dialog.locator('#ab-email').fill(karimEmail);
      return entitiesPage.trySave();
    });
    await then(async () => {
      expect(duplicate === undefined || duplicate >= 400, "the e-mail of 'كريم حسن' should be refused").toBe(true);
      await expect.poll(() => entitiesPage.dialogMessages(), { message: 'a duplicate e-mail message' }).toMatch(/مستخدم|موجود|مكرر|already|exists/i);
      await page.keyboard.press('Escape');
      await entitiesPage.searchInput.fill(marwa);
      await expect(entitiesPage.node(marwa), 'no person was created').toHaveCount(0);
    });
  });

  test(...scenario('ACM-02-08', `
    @Priority=3
    Scenario: Verify that an entity cannot be saved without its name or 'نوع الجهة'
    Given the admin is on 'الجهات'
    When the admin clicks 'جهة جديدة' and saves with an empty name
    Then 'حقل مطلوب' is displayed under the name and the entity is not created
    When the admin enters the name 'إدارة النشاط الرياضي' and leaves 'نوع الجهة' empty
    Then a validation message is displayed under 'نوع الجهة'
    And clicking 'إلغاء' closes the form without adding anything to the tree
    #Arabic: التحقق من إلزامية اسم الجهة ونوعها قبل الحفظ
  `), async ({ signIn, runId, adminApi, cleanup, entitiesPage }) => {
    const name = autoName(runId, 'إدارة النشاط الرياضي');
    await given(async () => {
      cleanup(() => adminApi.deleteAddressBookMatching(runId));
      await signIn('ADMIN');
      await entitiesPage.open();
      await entitiesPage.openNewEntity();
    });
    const noName = await when(() => entitiesPage.trySave());
    await then(async () => {
      expect(noName, 'nothing should be sent without a name').toBeUndefined();
      await expect(entitiesPage.dialog.getByText(/مطلوب/).first(), "'حقل مطلوب' under the name").toBeVisible();
    });
    const noType = await when(async () => {
      await entitiesPage.dialog.locator('#ab-name').fill(name);
      return entitiesPage.trySave();
    });
    await then(async () => {
      expect(noType === undefined || noType >= 400, "an entity with no 'نوع الجهة' should be refused").toBe(true);
      await expect(entitiesPage.dialog, 'the form stays open').toBeVisible();
      await expect.poll(() => entitiesPage.dialogMessages(), { message: "a message under 'نوع الجهة'" }).toMatch(/نوع|مطلوب/);
      await entitiesPage.dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
      await expect(entitiesPage.dialog, "'إلغاء' closes the form").toBeHidden();
      await entitiesPage.searchInput.fill(name);
      await expect(entitiesPage.node(name), 'nothing added to the tree').toHaveCount(0);
    });
  });
  //------------------------------------------------------------------------------------------------------------------
  // Searching 'الجهات' (added 2026-12-13, checked live): the box "ابحث في الجهات والأشخاص…" filters the tree as you type.
  // It matches a continuous part of the name (case and surrounding spaces ignored), the e-mail and the code; a person is
  // shown under its entity and sub-entity. Nothing found: "لا يوجد سجل مطابق لهذا البحث".
  //------------------------------------------------------------------------------------------------------------------

  test(...scenario('ACM-02-09', `
    @Priority=2
    Scenario: Verify that searching part of an entity's name finds the entity
    Given the entity 'نادي الحوار للإسكواش' exists in 'الجهات'
    When the user types 'الحوار للإسكواش' in the search box
    Then the entity is shown in the tree
    And entities whose names do not contain the text are not shown
    #Arabic: التحقق من البحث بجزء من اسم الجهة
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const squash = autoName(runId, 'نادي الحوار للإسكواش');
    const other = autoName(runId, 'نادي الحوار للتنس');
    await given(async () => {
      await asSetup('create the entities', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        await adminApi.createEntity(squash, { type: 1 });
        await adminApi.createEntity(other, { type: 1 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, `الحوار للإسكواش ${runMarker(runId)}`, squash));
    await then(async () => {
      await expect(entitiesPage.node(squash), 'the matching entity').toBeVisible();
      await expect(entitiesPage.node(other), 'an entity that does not contain the text').toHaveCount(0);
    });
  });

  test(...scenario('ACM-02-10', `
    @Priority=2
    Scenario: Verify that searching a person's name shows the person under its entity and sub-entity
    Given the person 'أحمد عبد الرحمن' is registered under 'إدارة شؤون اللاعبين' of 'نادي الحوار للإسكواش'
    When the user searches 'أحمد عبد الرحمن'
    Then the tree shows 'نادي الحوار للإسكواش' > 'إدارة شؤون اللاعبين' > 'أحمد عبد الرحمن'
    And selecting the person shows its details ('الكود', 'البريد الإلكتروني', 'الهاتف')
    #Arabic: التحقق من البحث باسم الشخص وظهوره تحت جهته
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const names = { entity: autoName(runId, 'نادي الحوار للإسكواش'), sub: autoName(runId, 'إدارة شؤون اللاعبين'), person: autoName(runId, 'أحمد عبد الرحمن') };
    const email = autoEmail(runId, 'ahmed');
    await given(async () => {
      await asSetup('create the entity, its sub-entity and the person', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const entity = await adminApi.createEntity(names.entity, { type: 1 });
        const sub = await adminApi.createEntity(names.sub, { type: 1, parentId: entity });
        const person = await adminApi.createPerson(names.person, sub, email);
        await setCodeAndPhone(adminApi, person, `HWR-${runId}`, '01012345678');
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, names.person, names.person));
    await then(async () => {
      // The search opens the person's branch: the entity, its sub-entity and the person, in that order
      for (const name of [names.entity, names.sub, names.person]) {
        await expect(entitiesPage.node(name), `'${name}' is shown`).toBeVisible();
      }
      const shown = (await entitiesPage.tree.getByRole('button').allInnerTexts()).map((text) => text.trim());
      expect([names.entity, names.sub, names.person].map((name) => shown.indexOf(name)), 'entity > sub-entity > person').toEqual([...[names.entity, names.sub, names.person].map((name) => shown.indexOf(name))].sort((x, y) => x - y));
      await entitiesPage.node(names.person).getByRole('button', { name: names.person, exact: true }).click();
      const details = entitiesPage.details();
      await expect(details, "'الكود'").toContainText(`HWR-${runId}`);
      await expect(details, "'البريد الإلكتروني'").toContainText(email);
      await expect(details, "'الهاتف'").toContainText('01012345678');
    });
  });

  test(...scenario('ACM-02-11', `
    @Priority=3
    Scenario: Verify that a person can be found by e-mail, whatever the letter case
    Given the person 'أحمد عبد الرحمن' has the e-mail 'ahmed@...'
    When the user searches the e-mail, then the same e-mail in capital letters
    Then the person is shown both times
    #Arabic: التحقق من البحث بالبريد الإلكتروني دون تأثر بحالة الحروف
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const person = autoName(runId, 'أحمد عبد الرحمن');
    const email = autoEmail(runId, 'ahmed');
    await given(async () => {
      await asSetup('create the entity and the person', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const entity = await adminApi.createEntity(autoName(runId, 'نادي الحوار للإسكواش'), { type: 1 });
        await adminApi.createPerson(person, entity, email);
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, email, person));
    await then(() => expect(entitiesPage.node(person), 'found by its e-mail').toBeVisible());
    await when(() => searchFor(entitiesPage, email.toUpperCase(), person));
    await then(() => expect(entitiesPage.node(person), 'found by its e-mail in capital letters').toBeVisible());
  });

  test(...scenario('ACM-02-12', `
    @Priority=3
    Scenario: Verify that a record can be found by its code
    Given the person 'أحمد عبد الرحمن' has the code 'HWR-<run>'
    When the user searches the code
    Then the person is shown
    #Arabic: التحقق من البحث بكود السجل
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const person = autoName(runId, 'أحمد عبد الرحمن');
    const code = `HWR-${runId}`;
    await given(async () => {
      await asSetup('create the person with its code', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const entity = await adminApi.createEntity(autoName(runId, 'نادي الحوار للإسكواش'), { type: 1 });
        await setCodeAndPhone(adminApi, await adminApi.createPerson(person, entity, autoEmail(runId, 'ahmed')), code, '01012345678');
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, code, person));
    await then(() => expect(entitiesPage.node(person), 'found by its code').toBeVisible());
  });

  test(...scenario('ACM-02-13', `
    @Priority=3
    Scenario: Verify that a person can be found by phone number
    Given the person 'أحمد عبد الرحمن' has the phone '01012345678'
    When the user searches '01012345678'
    Then the person is shown
    #Arabic: التحقق من البحث برقم الهاتف
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const person = autoName(runId, 'أحمد عبد الرحمن');
    // A phone number of this run only, so that other records cannot answer the search
    const phone = `010${String(parseInt(runId, 36) % 100_000_000).padStart(8, '0')}`;
    await given(async () => {
      await asSetup('create the person with its phone', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const entity = await adminApi.createEntity(autoName(runId, 'نادي الحوار للإسكواش'), { type: 1 });
        await setCodeAndPhone(adminApi, await adminApi.createPerson(person, entity, autoEmail(runId, 'ahmed')), `HWR-${runId}`, phone);
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    const found = await when(() => searchFor(entitiesPage, phone, person));
    await then(async () => expect(found, `the person should be found by its phone ${phone} (shown in its details): the search answers "لا يوجد سجل مطابق لهذا البحث"`).toBe(true));
  });

  test(...scenario('ACM-02-14', `
    @Priority=3
    Scenario: Verify that the search finds a record whatever the spelling of 'أ / إ / ا' and 'ى / ي'
    Given the entities 'نادي الحوار للإسكواش' and 'الاتحاد المصرى للاسكواش' and the person 'أحمد عبد الرحمن' exist
    When the user searches 'نادي الحوار للاسكواش', 'الاتحاد المصري للاسكواش' and 'احمد عبد الرحمن'
    Then each record is found
    #Arabic: التحقق من البحث دون تأثر بكتابة الهمزة والياء
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const marker = runMarker(runId);
    const records = { club: autoName(runId, 'نادي الحوار للإسكواش'), federation: autoName(runId, 'الاتحاد المصرى للاسكواش'), person: autoName(runId, 'أحمد عبد الرحمن') };
    await given(async () => {
      await asSetup('create the records', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const club = await adminApi.createEntity(records.club, { type: 1 });
        await adminApi.createEntity(records.federation, { type: 2, email: autoEmail(runId, 'federation') });
        await adminApi.createPerson(records.person, club, autoEmail(runId, 'ahmed'));
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    const found = await when(async () => ({
      club: await searchFor(entitiesPage, `نادي الحوار للاسكواش ${marker}`, records.club),
      federation: await searchFor(entitiesPage, `الاتحاد المصري للاسكواش ${marker}`, records.federation),
      person: await searchFor(entitiesPage, `احمد عبد الرحمن ${marker}`, records.person),
    }));
    await then(async () => {
      expect.soft(found.club, `'نادي الحوار للاسكواش' (ا) should find '${records.club}' (إ)`).toBe(true);
      expect.soft(found.federation, `'الاتحاد المصري' (ي) should find '${records.federation}' (ى)`).toBe(true);
      expect.soft(found.person, `'احمد' should find '${records.person}' (أحمد)`).toBe(true);
    });
  });

  test(...scenario('ACM-02-15', `
    @Priority=4
    Scenario: Verify that spaces around the text and the letter case do not change the result
    Given the person 'أحمد عبد الرحمن' exists
    When the user searches its name with spaces before and after it, and its run marker in capital letters
    Then the person is found both times
    #Arabic: التحقق من تجاهل المسافات الزائدة وحالة الحروف في البحث
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const person = autoName(runId, 'أحمد عبد الرحمن');
    await given(async () => {
      await asSetup('create the person', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        const entity = await adminApi.createEntity(autoName(runId, 'نادي الحوار للإسكواش'), { type: 1 });
        await adminApi.createPerson(person, entity, autoEmail(runId, 'ahmed'));
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, `   ${person}   `, person));
    await then(() => expect(entitiesPage.node(person), 'found with spaces around the text').toBeVisible());
    await when(() => searchFor(entitiesPage, `عبد الرحمن ${runMarker(runId).toUpperCase()}`, person));
    await then(() => expect(entitiesPage.node(person), 'found with capital letters').toBeVisible());
  });

  test(...scenario('ACM-02-16', `
    @Priority=3
    Scenario: Verify the message when nothing matches and that clearing the search shows the whole tree again
    Given the entity 'نادي الحوار للإسكواش' exists
    When the user searches a text that no record contains
    Then the tree is empty and 'لا يوجد سجل مطابق لهذا البحث' is shown
    When the user clears the search box
    Then the whole tree is shown again, with the entity
    #Arabic: التحقق من رسالة عدم وجود نتائج وعودة الشجرة كاملة عند مسح البحث
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const squash = autoName(runId, 'نادي الحوار للإسكواش');
    await given(async () => {
      await asSetup('create the entity', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        await adminApi.createEntity(squash, { type: 1 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    await when(() => searchFor(entitiesPage, `لا يوجد سجل بهذا الاسم ${runMarker(runId)}`));
    await then(async () => {
      await expect(entitiesPage.noMatch, 'the message').toBeVisible();
      await expect(entitiesPage.tree.getByRole('treeitem'), 'no record in the tree').toHaveCount(0);
    });
    await when(() => entitiesPage.searchInput.fill(''));
    await then(async () => {
      await expect.poll(() => entitiesPage.tree.getByRole('treeitem').count(), { message: 'the whole tree again', timeout: 20_000 }).toBeGreaterThan(10);
      await expect(entitiesPage.node(squash), 'with the entity').toBeVisible();
    });
  });

  test(...scenario('ACM-02-17', `
    @Priority=4
    Scenario: Verify that '%' and '_' are searched as text, not as wildcards
    Given the entity 'نادي الحوار للإسكواش' exists (its name has neither '%' nor '_')
    When the user searches '%' and then '_'
    Then the entity is not shown either time
    #Arabic: التحقق من معاملة الرموز % و _ كنص عادي في البحث
  `), async ({ signIn, runId, entitiesPage, adminApi, cleanup }) => {
    const squash = autoName(runId, 'نادي الحوار للإسكواش');
    await given(async () => {
      await asSetup('create the entity', async () => {
        cleanup(() => adminApi.deleteAddressBookMatching(runId));
        await adminApi.createEntity(squash, { type: 1 });
      });
      await signIn('ADMIN');
      await entitiesPage.open();
    });
    for (const wildcard of ['%', '_']) {
      const found = await when(() => searchFor(entitiesPage, wildcard, squash));
      await then(async () => expect(found, `'${wildcard}' should not list '${squash}', whose name has no '${wildcard}'`).toBe(false));
    }
  });
});

/**
 * Types in the search box of 'الجهات' and waits for the tree to settle: true when `expected` is shown, false when the
 * search answers "لا يوجد سجل مطابق لهذا البحث" or does not show it. With no `expected`, waits for the message.
 */
const searchFor = async (entitiesPage: EntitiesPage, query: string, expected?: string): Promise<boolean> => {
  await entitiesPage.searchInput.fill(query);
  const noMatch = entitiesPage.noMatch;
  if (!expected) {
    await expect(noMatch).toBeVisible({ timeout: 20_000 });
    return false;
  }
  const node = entitiesPage.node(expected);
  await expect(node.or(noMatch).first()).toBeVisible({ timeout: 20_000 }).catch(() => undefined);
  return node.isVisible();
};

/** Sets an entry's 'الكود' and 'الهاتف' (PUT /addressbook/{id} with the entry as the server has it). */
const setCodeAndPhone = async (adminApi: AcmApi, id: number, code: string, phone: string): Promise<void> => {
  const entry = (JSON.parse((await adminApi.answerOf('GET', `/addressbook/${id}`)).text) as { value: Record<string, unknown> }).value;
  const answer = await adminApi.answerOf('PUT', `/addressbook/${id}`, { ...entry, code, phone });
  if (answer.status >= 300) {
    throw new Error(`ACM_API_FAILED: PUT /addressbook/${id} answered ${answer.status}: ${answer.message}`);
  }
};

