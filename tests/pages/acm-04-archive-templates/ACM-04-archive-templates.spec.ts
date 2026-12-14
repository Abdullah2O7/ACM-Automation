import { expect, test } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { asSetup } from '../../../src/utils/core/setup-step';
import { answerStatus } from '../../../src/utils/core/answer-status';
import { autoName } from '../../../src/domain/acm-names';
import { portalType, type IndexField } from '../../../src/pages/archive/templates.page';
import { archive, templateSettings } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-04 - Archive Templates
// The test cases of "ACM-04 - Archive Templates.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// The portal has 5 field types (نص, كود (قائمة), تاريخ, رقم صحيح, رقم عشري): the sheet's 'قائمة' and 'نعم/لا' fields are
// 'كود (قائمة)' lists (نعم / لا for the latter), its 'رقم' a 'رقم صحيح'. The folders and templates a case makes carry its
// run id and are removed after it (folders first, as they point at the template).
//========================================================================================

const fields: readonly IndexField[] = archive.fields;
const settings = templateSettings;

test.describe('ACM-04 Archive Templates', () => {

  test(...scenario('ACM-04-01', `
    @Priority=1
    Scenario: Verify that the admin can create one archive template with mandatory and optional index fields of every data type
    Given the folders 'أرشيف إدارة الكرة', 'أرشيف إدارة العضويات' and 'أرشيف الإدارة المالية' exist
    When the admin is on 'القوالب' and creates 'قالب أرشفة مراسلات النادي الأهلي'
    And links it to the 3 sub-folders under 'أرشيف النادي الأهلي 2026'
    And adds the mandatory index fields 'رقم خطاب الجهة' (نص), 'القيمة المالية' (رقم), 'تاريخ الخطاب' (تاريخ), 'تصنيف المراسلة' (قائمة: طلب / إخطار / مطالبة) and 'يتطلب رد' (نعم/لا)
    And adds the optional index fields 'ملاحظات الأرشفة' (نص), 'عدد الصفحات' (رقم), 'تاريخ المتابعة' (تاريخ), 'درجة الأهمية' (قائمة: عادي / مهم / عاجل) and 'تم الرد' (نعم/لا)
    And saves
    Then the template card shows 10 index fields and 3 folders
    And each field keeps its data type and its mandatory / optional setting when the template is reopened
    And the template is available when archiving into any of the 3 sub-folders
    #Arabic: التحقق من إنشاء قالب أرشفة واحد للنادي الأهلي فيه حقل إلزامي وحقل اختياري لكل نوع بيانات
  `), async ({ signIn, runId, adminApi, cleanup, archivePage, templatesPage }) => {
    const templateName = autoName(runId, archive.template);
    const mainFolder = autoName(runId, archive.mainFolder);
    const subFolders = Object.values(archive.subFolders).map((name) => autoName(runId, name));

    await given(async () => {
      await asSetup('create the main folder and its 3 sub-folders', async () => {
        cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
        cleanup(() => adminApi.deleteCabinetsMatching(runId));
        const mainId = await adminApi.createCabinet(mainFolder);
        for (const sub of subFolders) {
          await adminApi.createCabinet(sub, { parentId: mainId });
        }
      });
      await signIn('ADMIN');
      await templatesPage.open();
    });

    await when(async () => {
      await templatesPage.createTemplate({ name: templateName, fields });
      await archivePage.open();
      for (const sub of subFolders) {
        await archivePage.linkTemplate(sub, templateName);
      }
    });

    await then(async () => {
      await templatesPage.open();
      // The counts are read on their own: the name ends with the run number, which runs into them in the card's text
      await expect(templatesPage.cardCount(templateName, 'فهرسة'), 'the card shows 10 index fields').toHaveText(/^\s*10\s*حقو?ل/);
      await expect(templatesPage.cardCount(templateName, 'مجلد'), 'the card shows 3 folders').toHaveText(/^\s*3\s*مجلدات/);

      // Reopened, each field keeps its type and its mandatory / optional setting
      await templatesPage.openTemplate(templateName);
      await expect(templatesPage.fieldLabels(), 'the 10 fields').toHaveCount(fields.length);
      for (const [position, field] of fields.entries()) {
        await expect(templatesPage.fieldLabels().nth(position), `field ${position + 1}`).toHaveValue(field.name);
        await expect(templatesPage.fieldTypes().nth(position), `the type of '${field.name}'`).toHaveText(portalType[field.type]);
        await expect(templatesPage.mandatoryOf(position), `'${field.name}' is ${field.mandatory ? 'mandatory' : 'optional'}`).toHaveAttribute(
          'data-state',
          field.mandatory ? 'checked' : 'unchecked',
        );
      }

      // Available for archiving: each sub-folder now uses the template
      await archivePage.open();
      for (const sub of subFolders) {
        expect(await archivePage.folderTemplate(sub), `'${sub}' uses the template`).toBe(templateName);
      }
    });
  });

  test(...scenario('ACM-04-02', `
    @Priority=3
    Scenario: Verify that the admin can edit and delete an archive template
    Given 'قالب أرشفة مراسلات النادي الأهلي' exists
    When the admin adds the optional index field 'رقم الفاتورة' (نص) and saves
    Then the template card shows 11 index fields and the new field appears in new archives
    And documents archived before the change keep their values
    When the admin deletes the unused template 'قالب أرشفة مؤقت'
    Then it is removed from the list
    #Arabic: التحقق من تعديل قالب أرشفة النادي الأهلي وحذف قالب غير مستخدم
  `), async ({ signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, archive.template);
    const tempTemplate = autoName(runId, 'قالب أرشفة مؤقت');
    const newField: IndexField = { name: 'رقم الفاتورة', type: 'نص', mandatory: false };

    await given(async () => {
      await asSetup('create the template with its 10 fields, and an unused one', async () => {
        cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
        await adminApi.createArchiveTemplate(templateName, fields);
        await adminApi.createArchiveTemplate(tempTemplate, [{ name: 'حقل', type: 'نص', mandatory: false }]);
      });
      await signIn('ADMIN');
      await templatesPage.open();
    });

    await when(() => templatesPage.addFieldToTemplate(templateName, newField));
    await then(async () => {
      await templatesPage.open();
      await expect(templatesPage.cardCount(templateName, 'فهرسة'), 'the card shows 11 index fields').toHaveText(/^\s*11\s*حقل/);
      await templatesPage.openTemplate(templateName);
      await expect(templatesPage.fieldLabels(), '11 fields').toHaveCount(11);
      await expect(templatesPage.fieldLabels().last(), 'the new field, last').toHaveValue(newField.name);
      test.info().annotations.push({
        type: 'note',
        description: "'the new field appears in new archives' and 'documents archived before keep their values' are not checked here: they need the archiving flow (ACM-08), which is not yet confirmed on the live portal.",
      });
    });

    await when(() => templatesPage.deleteTemplate(tempTemplate));
    await then(async () => {
      await templatesPage.open();
      await expect(templatesPage.templateCard(tempTemplate), 'removed from the list').toHaveCount(0);
    });
  });
  test(...scenario('ACM-04-03', `
    @Priority=3
    Scenario: Verify that an archive template cannot be saved without a name or with an index field missing its name or data type
    Given the admin is on 'القوالب' and clicks 'قالب جديد'
    When the admin saves without 'اسم القالب'
    Then 'حقل مطلوب' is displayed under 'اسم القالب' and the template is not created
    When the admin adds an index field without 'اسم الحقل' or without 'نوع الحقل' and saves
    Then a validation message is displayed for the incomplete field
    And no template is added to the templates list
    #Arabic: التحقق من رفض حفظ القالب بدون اسم أو بحقل فهرسة ناقص الاسم أو النوع
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, 'قالب ناقص');
    await given(async () => {
      cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.newTemplateButton.click();
      await expect(templatesPage.dialog.locator('#new-template-name')).toBeVisible();
    });
    // 1. No name
    const created = await when(async () => {
      const response = page
        .waitForResponse((answer) => /\/api\/acm\/templates$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST', { timeout: 5_000 })
        .catch(() => undefined);
      const create = templatesPage.dialog.getByRole('button', { name: 'إنشاء', exact: true });
      if (await create.isEnabled()) {
        await create.click();
      }
      return response;
    });
    await then(async () => {
      expect(created, 'nothing should be created without a name').toBeUndefined();
      await expect(templatesPage.dialog, 'the dialog stays open').toBeVisible();
    });
    // 2. A field with no name: the portal creates the template on 'إنشاء', then the fields are saved with 'حفظ القالب'
    const saved = await when(async () => {
      await templatesPage.dialog.locator('#new-template-name').fill(templateName);
      // 'الوصف' is required since December 2026
      await templatesPage.dialog.locator('#new-template-description').fill(templateName);
      await Promise.all([
        page.waitForResponse((answer) => /\/api\/acm\/templates$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST'),
        templatesPage.dialog.getByRole('button', { name: 'إنشاء', exact: true }).click(),
      ]);
      await templatesPage.addFieldButton.click();
      const response = page
        .waitForResponse((answer) => /\/api\/acm\/templates\/\d+\/fields$/.test(answer.url()) && answer.request().method() === 'PUT', { timeout: 5_000 })
        .catch(() => undefined);
      if (await templatesPage.saveButton.isEnabled()) {
        await templatesPage.saveButton.click();
      }
      return response;
    });
    await then(async () => {
      expect(saved === undefined || (await answerStatus(saved)) >= 400, 'a field with no name should not be saved').toBe(true);
      // Under 'التسمية': "التسمية إلزامي" (2026-12-07; until then "رفض الخادم هذه القيمة. راجعها ثم أعد الإرسال.")
      await expect(page.locator('main').getByText(/إلزامي|مطلوب|أدخل|رفض|راجعها/).first(), 'a message for the incomplete field').toBeVisible();
      await templatesPage.open();
      await expect(templatesPage.templateCard(templateName), 'the template keeps no field').toContainText(/لا حقول فهرسة/);
      test.info().annotations.push({ type: 'note', description: "'إنشاء' of 'قالب جديد' creates the template before its fields: 'no template is added' is checked as 'no incomplete field is saved' (the template has no field)." });
    });
  });
  /** A field of a template, as 'معاينة' shows it: its name and the lines up to the next field's name. */
  const previewOf = (preview: string, names: readonly string[], name: string): string => {
    const start = preview.indexOf(name);
    expect(start, `'${name}' in 'معاينة'`).toBeGreaterThanOrEqual(0);
    const next = names.filter((other) => other !== name).map((other) => preview.indexOf(other, start + name.length)).filter((at) => at > start);
    return preview.slice(start, next.length ? Math.min(...next) : undefined);
  };

  test(...scenario('ACM-04-04', `
    @Priority=1
    Scenario: Verify every setting of a text index field ('أقصى طول', 'نوع المدخلات' and 'شكل البيانات')
    Given the admin created 'قالب حقول النصوص' on 'القوالب'
    When the admin opens 'نوع المدخلات' of a 'نص' field
    Then it offers 'بدون قناع', 'أرقام فقط', 'حروف فقط' and 'أرقام وحروف'
    And 'شكل البيانات' is offered only with 'حروف فقط', with 'محتوى نصي', 'رقم هاتف' and 'بريد إلكتروني'
    When the admin adds the text fields 'ملاحظات الأرشفة' (بدون قناع), 'رقم القيد' (أرقام فقط, أقصى طول 10), 'رقم خطاب الجهة' (أرقام وحروف, أقصى طول 20, إلزامي), 'اسم المندوب' (حروف فقط, محتوى نصي, أقصى طول 50), 'هاتف المندوب' (حروف فقط, رقم هاتف) and 'بريد المندوب' (حروف فقط, بريد إلكتروني) and saves
    Then 'معاينة' shows each field with its maximum length and the content it expects
    And each field keeps its settings when the template is reopened
    #Arabic: التحقق من كل إعدادات حقل الفهرسة النصي: أقصى طول ونوع المدخلات وشكل البيانات
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, settings.templates.text);
    const fieldsToAdd: readonly IndexField[] = settings.textFields;

    await given(async () => {
      cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.createTemplate({ name: templateName, description: settings.description, fields: [] });
    });

    // The choices of 'نوع المدخلات', and 'شكل البيانات' with each of them (on a field that is then filled in)
    const offered = await when(async () => {
      await templatesPage.addFieldButton.click();
      const mask = await templatesPage.fieldPart(0, 'mask');
      const format = await templatesPage.fieldPart(0, 'format');
      const masks = await templatesPage.choicesOf(mask);
      const withFormat: Record<string, string[]> = {};
      for (const choice of masks) {
        await templatesPage.choose(mask, choice);
        withFormat[choice] = (await format.isVisible()) ? await templatesPage.choicesOf(format) : [];
      }
      return { masks, withFormat };
    });
    await then(async () => {
      expect(offered.masks, "'نوع المدخلات'").toEqual([...settings.masks]);
      for (const [mask, formats] of Object.entries(offered.withFormat)) {
        expect(formats, `'شكل البيانات' with '${mask}'`).toEqual(mask === settings.maskWithFormat ? [...settings.formats] : []);
      }
    });

    await when(async () => {
      // The first field is the one just tried: fill it in, then add the others
      const [first, ...others] = fieldsToAdd;
      await (await templatesPage.fieldPart(0, 'label')).fill(first.name);
      await templatesPage.choose(await templatesPage.fieldPart(0, 'mask'), first.mask as string);
      for (const field of others) {
        await templatesPage.addField(field);
      }
      await templatesPage.save();
    });

    await then(async () => {
      const preview = await templatesPage.previewText();
      const names = fieldsToAdd.map((field) => field.name);
      for (const field of fieldsToAdd) {
        const shown = previewOf(preview, names, field.name);
        if (field.maxLength) {
          expect(shown, `'معاينة' of '${field.name}': its maximum length`).toMatch(new RegExp(`بحد أقصى\\s*${field.maxLength}\\b`));
        }
        const expected = settings.expected[field.format === 'محتوى نصي' ? (field.mask as string) : (field.format ?? '')];
        if (expected) {
          expect(shown, `'معاينة' of '${field.name}': the content it expects`).toMatch(expected);
        }
        if (field.mandatory) {
          expect(shown, `'معاينة' of '${field.name}': required`).toMatch(/\*|مطلوب/);
        }
      }

      // Reopened, every setting is kept
      await page.reload();
      await expect(templatesPage.fieldLabels(), 'the 6 fields').toHaveCount(fieldsToAdd.length, { timeout: 30_000 });
      for (const [position, field] of fieldsToAdd.entries()) {
        await expect(templatesPage.fieldLabels().nth(position), `field ${position + 1}`).toHaveValue(field.name);
        await expect(await templatesPage.fieldPart(position, 'type'), `the type of '${field.name}'`).toHaveText(portalType[field.type]);
        await expect(await templatesPage.fieldPart(position, 'mask'), `'نوع المدخلات' of '${field.name}'`).toHaveText(field.mask as string);
        if (field.format) {
          await expect(await templatesPage.fieldPart(position, 'format'), `'شكل البيانات' of '${field.name}'`).toHaveText(field.format);
        }
        await expect(await templatesPage.fieldPart(position, 'maxlen'), `'أقصى طول' of '${field.name}'`).toHaveValue(field.maxLength ? String(field.maxLength) : '');
        await expect(templatesPage.mandatoryOf(position), `'${field.name}' is ${field.mandatory ? 'mandatory' : 'optional'}`).toHaveAttribute('data-state', field.mandatory ? 'checked' : 'unchecked');
      }
    });
  });

  test(...scenario('ACM-04-05', `
    @Priority=1
    Scenario: Verify the settings of a list index field ('جدول القيم' and 'خيارات القائمة')
    Given the admin created 'قالب حقول القوائم' on 'القوالب'
    When the admin opens 'جدول القيم' of a 'كود (قائمة)' field
    Then it offers 'بدون جدول قيم' and the system code tables 'الأقسام', 'الأولوية', 'نوع الجهة' and 'نوع الوثيقة'
    When the admin adds 'أولوية المراسلة' taking its values from 'الأولوية'
    And adds 'تصنيف المراسلة' (إلزامي) with its own options طلب / إخطار / مطالبة / أخرى, each with 'القيمة', 'التسمية بالعربية' and 'التسمية بالإنجليزية'
    And removes 'أخرى' with 'حذف الخيار' and saves
    Then in 'معاينة' 'تصنيف المراسلة' offers طلب, إخطار and مطالبة, and 'أولوية المراسلة' the values of 'الأولوية'
    And both fields keep their code table and options, in order, when the template is reopened
    #Arabic: التحقق من إعدادات حقل القائمة: جدول القيم وخيارات القائمة وحذف خيار
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, settings.templates.lists);
    const lookupField: IndexField = settings.lookupField;
    const optionsField: IndexField = settings.optionsField;
    const kept = optionsField.options?.filter((option) => option !== settings.removedOption) ?? [];

    await given(async () => {
      cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.createTemplate({ name: templateName, description: settings.description, fields: [] });
    });

    const tables = await when(async () => {
      await templatesPage.addField({ ...lookupField, lookup: undefined });
      return templatesPage.choicesOf(await templatesPage.fieldPart(0, 'lookup'));
    });
    await then(async () => {
      expect(tables[0], "'جدول القيم' starts with 'بدون جدول قيم'").toBe(settings.noLookup);
      for (const table of settings.lookups) {
        expect(tables, `'جدول القيم' offers '${table}'`).toContain(table);
      }
    });

    await when(async () => {
      await templatesPage.choose(await templatesPage.fieldPart(0, 'lookup'), lookupField.lookup as string);
      await templatesPage.addField(optionsField);
      // 'حذف الخيار' of 'أخرى' (the last option of the second field)
      const removed = optionsField.options?.indexOf(settings.removedOption) ?? -1;
      const option = await templatesPage.fieldPart(1, `opt${removed}-ar`);
      await option.locator('xpath=ancestor::*[.//button[@aria-label="حذف الخيار"]][1]').getByRole('button', { name: 'حذف الخيار' }).last().click();
      await expect(option, `'${settings.removedOption}' is removed`).toHaveCount(0);
      await templatesPage.save();
    });

    await then(async () => {
      // 'معاينة': each list offers its values ('اختر قيمة' opens them)
      const valuesOf = async (position: number): Promise<string[]> => {
        const picker = page.locator('main').getByRole('combobox').filter({ hasText: 'اختر قيمة' }).nth(position);
        await picker.click();
        const options = page.getByRole('option');
        await expect(options.first(), `the values of list ${position + 1} in 'معاينة'`).toBeVisible();
        const texts = (await options.allInnerTexts()).map((text) => text.trim());
        await page.keyboard.press('Escape');
        return texts;
      };
      const priorities = await valuesOf(0);
      expect(priorities.length, `'أولوية المراسلة' offers the values of 'الأولوية'`).toBeGreaterThan(0);
      expect(priorities, "the code table's values, not the other field's options").not.toContain(kept[0]);
      expect(await valuesOf(1), "'تصنيف المراسلة' offers its own options, in order, without the removed one").toEqual(kept);

      await page.reload();
      await expect(templatesPage.fieldLabels(), 'the 2 fields').toHaveCount(2, { timeout: 30_000 });
      await expect(await templatesPage.fieldPart(0, 'lookup'), "'أولوية المراسلة' keeps 'الأولوية'").toHaveText(lookupField.lookup as string);
      await expect(await templatesPage.fieldPart(1, 'lookup'), "'تصنيف المراسلة' has no code table").toHaveText(settings.noLookup);
      for (const [order, option] of kept.entries()) {
        await expect(await templatesPage.fieldPart(1, `opt${order}-ar`), `option ${order + 1}`).toHaveValue(option);
      }
      await expect(await templatesPage.fieldPart(1, `opt${kept.length}-ar`), 'no fourth option').toHaveCount(0);
      await expect(templatesPage.mandatoryOf(1), "'تصنيف المراسلة' is mandatory").toHaveAttribute('data-state', 'checked');
    });
  });

  test(...scenario('ACM-04-06', `
    @Priority=2
    Scenario: Verify the settings of number and date index fields ('أقصى طول' and 'أقصى قيمة')
    Given the admin created 'قالب حقول الأرقام والتواريخ' on 'القوالب'
    When the admin adds 'عدد الصفحات' (رقم صحيح, أقصى قيمة 500), 'القيمة المالية' (رقم عشري, أقصى قيمة 100000.5, أقصى طول 12, إلزامي) and 'تاريخ الخطاب' (تاريخ, إلزامي) and saves
    Then 'معاينة' shows 'بحد أقصى 500' and 'بحد أقصى 100000.5' and asks for the date as day, month then year
    And the whole number field takes digits only and the decimal field a decimal number
    And each field keeps its type and limits when the template is reopened
    #Arabic: التحقق من إعدادات حقول الأرقام والتاريخ: أقصى طول وأقصى قيمة
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, settings.templates.numbers);
    const fieldsToAdd: readonly IndexField[] = settings.numberFields;
    const [whole, decimal, date] = fieldsToAdd;

    await given(async () => {
      cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
      await signIn('ADMIN');
      await templatesPage.open();
    });

    await when(() => templatesPage.createTemplate({ name: templateName, description: settings.description, fields: fieldsToAdd }));

    await then(async () => {
      const preview = await templatesPage.previewText();
      const names = fieldsToAdd.map((field) => field.name);
      expect(previewOf(preview, names, whole.name), `'معاينة' of '${whole.name}'`).toMatch(new RegExp(`بحد أقصى\\s*${whole.maxValue}\\b`));
      expect(previewOf(preview, names, decimal.name), `'معاينة' of '${decimal.name}'`).toMatch(new RegExp(`بحد أقصى\\s*${String(decimal.maxValue).replace('.', '\\.')}`));
      expect(previewOf(preview, names, date.name), `'معاينة' of '${date.name}'`).toMatch(settings.dateHint);

      // What the preview's number boxes take
      const box = (field: IndexField) => page.locator('main').getByRole('textbox', { name: field.name }).first();
      await expect(box(whole), 'a whole number box asks for digits').toHaveAttribute('inputmode', 'numeric');
      await expect(box(decimal), 'a decimal box asks for a decimal number').toHaveAttribute('inputmode', 'decimal');
      // Typed letters should be dropped (or refused with a message) once the box is left. Soft: the reopened settings are
      // still checked after.
      const refusedOrDropped = async (field: IndexField, allowed: RegExp): Promise<boolean> => {
        await box(field).pressSequentially('12ab.5');
        await box(field).blur();
        const message = page.locator('main').getByText(/أرقام فقط|رقم صحيح|قيمة غير صالحة|غير صالح|أدخل رقمًا/).first();
        return allowed.test(await box(field).inputValue()) || (await message.isVisible());
      };
      expect.soft(await refusedOrDropped(whole, /^\d*$/), `'${whole.name}' (رقم صحيح) takes digits only: typed "12ab.5"`).toBe(true);
      expect.soft(await refusedOrDropped(decimal, /^\d+\.?\d*$/), `'${decimal.name}' (رقم عشري) takes a decimal number only: typed "12ab.5"`).toBe(true);

      await page.reload();
      await expect(templatesPage.fieldLabels(), 'the 3 fields').toHaveCount(fieldsToAdd.length, { timeout: 30_000 });
      for (const [position, field] of fieldsToAdd.entries()) {
        await expect(templatesPage.fieldLabels().nth(position), `field ${position + 1}`).toHaveValue(field.name);
        await expect(await templatesPage.fieldPart(position, 'type'), `the type of '${field.name}'`).toHaveText(portalType[field.type]);
        await expect(await templatesPage.fieldPart(position, 'maxlen'), `'أقصى طول' of '${field.name}'`).toHaveValue(field.maxLength ? String(field.maxLength) : '');
        if (field.type !== 'تاريخ') {
          await expect(await templatesPage.fieldPart(position, 'maxval'), `'أقصى قيمة' of '${field.name}'`).toHaveValue(String(field.maxValue));
        }
        await expect(templatesPage.mandatoryOf(position), `'${field.name}' is ${field.mandatory ? 'mandatory' : 'optional'}`).toHaveAttribute('data-state', field.mandatory ? 'checked' : 'unchecked');
      }
    });
  });

  test(...scenario('ACM-04-07', `
    @Priority=2
    Scenario: Verify that a template is not created without 'الوصف' and a list option is not saved without its names
    Given the admin is on 'القوالب' and clicks 'قالب جديد'
    When the admin fills 'اسم القالب' only and clicks 'إنشاء'
    Then 'الوصف إلزامي' is displayed and the template is not created
    When the admin fills 'الوصف' and creates the template
    And adds a 'كود (قائمة)' field with an option that has 'القيمة' but no 'التسمية بالعربية' or 'التسمية بالإنجليزية' and saves
    Then the field is not saved and a message is displayed for the option
    #Arabic: التحقق من رفض إنشاء القالب بدون وصف ورفض خيار قائمة بدون تسمية
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, settings.templates.incomplete);
    const isCreate = (answer: { url(): string; request(): { method(): string } }) => /\/api\/acm\/templates$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST';

    await given(async () => {
      cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.newTemplateButton.click();
      await expect(templatesPage.dialog.locator('#new-template-name')).toBeVisible();
    });

    const created = await when(async () => {
      await templatesPage.dialog.locator('#new-template-name').fill(templateName);
      const response = page.waitForResponse(isCreate, { timeout: 5_000 }).catch(() => undefined);
      await templatesPage.dialog.getByRole('button', { name: 'إنشاء', exact: true }).click();
      return response;
    });
    await then(async () => {
      await expect(templatesPage.dialog, "'الوصف إلزامي'").toContainText(settings.messages.descriptionRequired);
      expect(created === undefined || (await answerStatus(created)) >= 400, 'the template should not be created').toBe(true);
      expect(await adminApi.archiveTemplateIdNamed(templateName), 'no template with that name').toBeUndefined();
    });

    const saved = await when(async () => {
      await templatesPage.dialog.locator('#new-template-description').fill(settings.description);
      await Promise.all([page.waitForResponse(isCreate), templatesPage.dialog.getByRole('button', { name: 'إنشاء', exact: true }).click()]);
      await templatesPage.addField({ name: settings.optionsField.name, type: 'قائمة', mandatory: false });
      await page.getByRole('button', { name: 'إضافة خيار', exact: true }).last().click();
      await (await templatesPage.fieldPart(0, 'opt0-value')).fill(settings.optionWithoutNames.value);
      const response = page
        .waitForResponse((answer) => /\/api\/acm\/templates\/\d+\/fields$/.test(answer.url()) && answer.request().method() === 'PUT', { timeout: 5_000 })
        .catch(() => undefined);
      if (await templatesPage.saveButton.isEnabled()) {
        await templatesPage.saveButton.click();
      }
      return response;
    });
    await then(async () => {
      expect(saved === undefined || (await answerStatus(saved)) >= 400, 'an option without its names should not be saved').toBe(true);
      // Under the option, or a notification outside the page's main part
      await expect(
        page.getByText(settings.messages.optionNamesRequired).first(),
        `a message for the option (the server ${saved ? `answered ${await answerStatus(saved)}` : 'was not asked'})`,
      ).toBeVisible();
      const templateId = await adminApi.archiveTemplateIdNamed(templateName);
      expect(templateId, 'the template exists (without fields)').toBeDefined();
      await templatesPage.open();
      await expect(templatesPage.templateCard(templateName), 'the template keeps no field').toContainText(/لا حقول فهرسة/);
    });
  });

  test(...scenario('ACM-04-08', `
    @Priority=3
    Scenario: Verify that 'تعديل القالب' changes the template's name and description
    Given 'قالب أرشفة مؤقت' exists with a description
    When the admin opens it, clicks 'تعديل القالب', changes 'اسم القالب' to 'قالب أرشفة المراسلات الصادرة' and 'الوصف', and clicks 'حفظ'
    Then the template's page shows the new name
    And its card in 'القوالب' shows the new name and description, and the old name is gone
    #Arabic: التحقق من تعديل اسم القالب ووصفه
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const oldName = autoName(runId, settings.templates.edited);
    const newName = autoName(runId, settings.templates.renamed);

    await given(async () => {
      await asSetup('create the template', async () => {
        cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
        await adminApi.createArchiveTemplate(oldName, [{ name: 'رقم خطاب الجهة', type: 'نص', mandatory: false }], settings.description);
      });
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.openTemplate(oldName);
    });

    await when(() => templatesPage.editDetails(newName, settings.newDescription));

    await then(async () => {
      await expect(page.locator('main'), 'the page shows the new name').toContainText(newName);
      await templatesPage.open();
      await expect(templatesPage.templateCard(newName), 'the card shows the new description').toContainText(settings.newDescription);
      await expect(templatesPage.templateCard(oldName), 'the old name is gone').toHaveCount(0);
    });
  });

  test(...scenario('ACM-04-09', `
    @Priority=2
    Scenario: Verify 'تحريك لأعلى', 'تحريك لأسفل' and 'حذف الحقل' of index fields
    Given the template 'قالب ترتيب الحقول' has the fields 'رقم خطاب الجهة', 'تاريخ الخطاب' and 'ملاحظات الأرشفة', in that order
    Then 'تحريك لأعلى' is disabled on the first field and 'تحريك لأسفل' on the last
    When the admin clicks 'تحريك لأعلى' on 'ملاحظات الأرشفة'
    Then the order is 'رقم خطاب الجهة', 'ملاحظات الأرشفة', 'تاريخ الخطاب', in the fields and in 'معاينة'
    When the admin clicks 'تحريك لأسفل' on 'رقم خطاب الجهة'
    And clicks 'حذف الحقل' on 'تاريخ الخطاب' and saves
    Then the template keeps 'ملاحظات الأرشفة' then 'رقم خطاب الجهة' when reopened, and its card shows 2 index fields
    #Arabic: التحقق من تحريك حقول الفهرسة لأعلى ولأسفل وحذف حقل
  `), async ({ page, signIn, runId, adminApi, cleanup, templatesPage }) => {
    const templateName = autoName(runId, settings.templates.ordered);
    const [letter, date, notes] = settings.orderedFields;
    const shown = async (): Promise<string[]> => templatesPage.fieldLabels().evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    const previewOrder = async (names: readonly string[]): Promise<string[]> => {
      const preview = await templatesPage.previewText();
      return [...names].filter((name) => preview.includes(name)).sort((a, b) => preview.indexOf(a) - preview.indexOf(b));
    };

    await given(async () => {
      await asSetup('create the template with its 3 fields', async () => {
        cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
        await adminApi.createArchiveTemplate(templateName, settings.orderedFields, settings.description);
      });
      await signIn('ADMIN');
      await templatesPage.open();
      await templatesPage.openTemplate(templateName);
      await expect(templatesPage.fieldLabels(), 'the 3 fields').toHaveCount(3);
    });

    await then(async () => {
      await expect(templatesPage.fieldButton(0, 'تحريك لأعلى'), "'تحريك لأعلى' of the first field").toBeDisabled();
      await expect(templatesPage.fieldButton(2, 'تحريك لأسفل'), "'تحريك لأسفل' of the last field").toBeDisabled();
      await expect(templatesPage.fieldButton(1, 'تحريك لأعلى'), "'تحريك لأعلى' of the middle field").toBeEnabled();
    });

    await when(() => templatesPage.fieldButton(2, 'تحريك لأعلى').click());
    await then(async () => {
      const order = [letter.name, notes.name, date.name];
      await expect.poll(shown, 'the fields after moving up').toEqual(order);
      // Soft, so the rest is still checked (seen 2026-12-07: 'معاينة' keeps the old order until the template is saved)
      await expect.poll(() => previewOrder(order), { timeout: 5_000 }).toEqual(order).catch(() => undefined);
      expect.soft(await previewOrder(order), "'معاينة' follows 'تحريك لأعلى' (it still shows the old order)").toEqual(order);
    });

    await when(async () => {
      await templatesPage.fieldButton(0, 'تحريك لأسفل').click();
      await expect.poll(shown, 'the fields after moving down').toEqual([notes.name, letter.name, date.name]);
      await templatesPage.fieldButton(2, 'حذف الحقل').click();
      // "حذف حقل الفهرسة؟ - سيُحذف الحقل «...» من القالب فورًا — لا عند الحفظ — ... وستُحذف معه القيم المسجّلة له." (seen 2026-12-07)
      const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'حذف حقل الفهرسة' });
      await expect(confirm, 'a confirmation naming the field').toContainText(date.name);
      await confirm.getByRole('button', { name: 'حذف', exact: true }).click();
      await expect(confirm).toBeHidden();
      await expect.poll(shown, 'the fields after deleting').toEqual([notes.name, letter.name]);
      // The deletion is saved at once; the new order is saved with 'حفظ القالب'
      if (await templatesPage.saveButton.isEnabled()) {
        await templatesPage.save();
      }
    });
    await then(async () => {
      await page.reload();
      await expect(templatesPage.fieldLabels(), 'the 2 fields').toHaveCount(2, { timeout: 30_000 });
      expect(await shown(), 'the order when reopened').toEqual([notes.name, letter.name]);
      await templatesPage.open();
      await expect(templatesPage.cardCount(templateName, 'فهرسة'), 'the card shows 2 index fields').toHaveText(/^\s*(2\s*حقول|حقلا)/);
    });
  });
});
