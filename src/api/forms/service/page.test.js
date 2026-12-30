import {
  AuditEventMessageType,
  ControllerType,
  FormDefinitionRequestType
} from '@defra/forms-model'
import {
  buildDefinition,
  buildFileUploadPage,
  buildList,
  buildListItem,
  buildMarkdownComponent,
  buildPaymentComponent,
  buildQuestionPage,
  buildRadioComponent,
  buildRepeaterPage,
  buildSummaryPage,
  buildTerminalPage,
  buildTextFieldComponent
} from '@defra/forms-model/stubs'
import Boom from '@hapi/boom'
import { pino } from 'pino'

import * as formDefinition from '~/src/api/forms/repositories/form-definition-repository.js'
import * as formMetadata from '~/src/api/forms/repositories/form-metadata-repository.js'
import { formMetadataDocument } from '~/src/api/forms/service/__stubs__/service.js'
import { mockFormVersionDocument } from '~/src/api/forms/service/__stubs__/versioning.js'
import * as definitionService from '~/src/api/forms/service/definition.js'
import {
  copyPageOnDraftDefinition,
  createPageOnDraftDefinition,
  deletePageOnDraftDefinition,
  getFormDefinitionPage,
  patchFieldsOnDraftDefinitionPage
} from '~/src/api/forms/service/page.js'
import * as versioningService from '~/src/api/forms/service/versioning.js'
import { empty as emptyFormWithSummary } from '~/src/api/forms/templates.js'
import { getAuthor } from '~/src/helpers/get-author.js'
import * as publishBase from '~/src/messaging/publish-base.js'
import { client, prepareDb } from '~/src/mongo.js'

jest.mock('~/src/helpers/get-author.js')
jest.mock('~/src/api/forms/repositories/form-definition-repository.js')
jest.mock('~/src/api/forms/repositories/form-metadata-repository.js')
jest.mock('~/src/api/forms/repositories/form-versions-repository.js')
jest.mock('~/src/mongo.js')
jest.mock('~/src/messaging/publish-base.js')
jest.mock('~/src/api/forms/service/versioning.js')

jest.useFakeTimers().setSystemTime(new Date('2020-01-01'))

const author = getAuthor()
const summaryPage = buildSummaryPage()

describe('Page service', () => {
  const id = '661e4ca5039739ef2902b214'
  const pageId = 'ffefd409-f3f4-49fe-882e-6e89f44631b1'

  let definition = emptyFormWithSummary()

  beforeAll(async () => {
    await prepareDb(pino())
  })

  beforeEach(() => {
    definition = emptyFormWithSummary()
    jest.mocked(formMetadata.get).mockResolvedValue(formMetadataDocument)
    jest
      .mocked(formMetadata.updateAudit)
      .mockResolvedValue(formMetadataDocument)
    jest
      .mocked(versioningService.createFormVersion)
      .mockResolvedValue(mockFormVersionDocument)
    jest
      .mocked(versioningService.getLatestFormVersion)
      .mockResolvedValue(mockFormVersionDocument)
  })

  describe('getFormDefinitionPage', () => {
    it('should get a page if it exists', async () => {
      const questionPageId = 'd9c99072-d25d-4688-ab7d-3822cffe802b'
      const questionPage = buildQuestionPage({
        id: questionPageId
      })

      const definition2 = buildDefinition({
        pages: [questionPage, summaryPage]
      })

      const spy = jest
        .spyOn(definitionService, 'getFormDefinition')
        .mockResolvedValueOnce(definition2)

      const foundPage = await getFormDefinitionPage('123', questionPageId)

      expect(foundPage).toEqual(questionPage)

      spy.mockRestore()
    })

    it('should fail is page does not exist', async () => {
      const definition2 = buildDefinition(definition)

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition2)

      await expect(
        getFormDefinitionPage('123', 'bdadbe9d-3c4d-4ec1-884d-e3576d60fe9d')
      ).rejects.toThrow(
        Boom.notFound(
          "Page not found with id 'bdadbe9d-3c4d-4ec1-884d-e3576d60fe9d'"
        )
      )
    })
  })

  describe('createPageOnDraftDefinition', () => {
    it('should create a new page when a summary page exists', async () => {
      const formDefinitionPageCustomisedTitle = buildQuestionPage({
        title: 'A new form page',
        path: '/a-new-form-page'
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'updateAudit')
      const dbDefinitionSpy = jest
        .spyOn(formDefinition, 'addPage')
        .mockResolvedValue(
          buildDefinition({
            ...definition,
            pages: [...definition.pages, formDefinitionPageCustomisedTitle]
          })
        )
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      const page = await createPageOnDraftDefinition(
        id,
        formDefinitionPageCustomisedTitle,
        author
      )
      const dbOperationArgs = dbMetadataSpy.mock.calls[0]
      const [formId1, page1] = dbDefinitionSpy.mock.calls[0]
      const [auditMessage] = publishEventSpy.mock.calls[0]

      expect(formId1).toBe(id)
      expect(page1).toMatchObject({
        ...formDefinitionPageCustomisedTitle,
        id: expect.any(String)
      })
      expect(dbOperationArgs[0]).toBe(id)
      expect(dbOperationArgs[1]).toEqual(author)
      expect(page).toMatchObject({
        ...formDefinitionPageCustomisedTitle,
        id: expect.any(String)
      })
      expect(auditMessage).toMatchObject({
        type: AuditEventMessageType.FORM_UPDATED
      })
      expect(auditMessage.data).toMatchObject({
        requestType: FormDefinitionRequestType.CREATE_PAGE,
        payload: page
      })
    })

    it('should create a new page when a summary page does not exist', async () => {
      const formDefinitionPageCustomisedTitle = buildQuestionPage({
        title: 'A new form page',
        path: '/a-new-form-page'
      })
      const definitionWithoutSummary = buildDefinition({
        pages: []
      })

      jest
        .mocked(formDefinition.get)
        .mockResolvedValueOnce(definitionWithoutSummary)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'updateAudit')
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'addPage')

      await createPageOnDraftDefinition(
        id,
        formDefinitionPageCustomisedTitle,
        author
      )
      const dbOperationArgs = dbMetadataSpy.mock.calls[0]

      expect(dbDefinitionSpy).toHaveBeenCalledWith(
        id,
        {
          ...formDefinitionPageCustomisedTitle,
          id: expect.any(String)
        },
        expect.anything()
      )
      expect(dbOperationArgs[0]).toBe(id)
      expect(dbOperationArgs[1]).toEqual(author)
    })

    it('should fail if path is duplicate', async () => {
      const pageOne = buildQuestionPage({
        path: '/page-one'
      })
      const pageOneDuplicate = buildQuestionPage({
        title: 'Page One Duplicate',
        path: '/page-one'
      })
      const definition1 = buildDefinition({
        ...definition,
        pages: [pageOne]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      const startSessionSpy = jest.spyOn(client, 'startSession')

      await expect(
        createPageOnDraftDefinition('123', pageOneDuplicate, author)
      ).rejects.toThrow(Boom.conflict('Duplicate page path on Form ID 123'))
      expect(startSessionSpy).not.toHaveBeenCalled()
    })

    it('should fail if no draft definition exists', async () => {
      jest
        .mocked(formDefinition.get)
        .mockRejectedValueOnce(Boom.notFound('Error'))

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')
      const startSessionSpy = jest.spyOn(client, 'startSession')

      await expect(
        createPageOnDraftDefinition('123', buildQuestionPage({}), author)
      ).rejects.toThrow(Boom.notFound('Error'))
      expect(dbMetadataSpy).not.toHaveBeenCalled()
      expect(startSessionSpy).not.toHaveBeenCalled()
    })

    it('should surface errors correctly', async () => {
      jest
        .mocked(formDefinition.addPage)
        .mockRejectedValueOnce(Boom.badRequest('Error'))
      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition)
      await expect(
        createPageOnDraftDefinition('123', buildQuestionPage({}), author)
      ).rejects.toThrow(Boom.badRequest('Error'))
    })
  })

  describe('patchFieldsOnDraftDefinitionPage', () => {
    const initialPage = buildQuestionPage({})
    const pageFields = /** @satisfies {PatchPageFields} */ {
      title: 'Updated Title',
      path: '/updated-title'
    }
    const initialDefinition = buildDefinition({
      pages: [initialPage, summaryPage]
    })

    it('should update page fields', async () => {
      const pageFields = {
        title: 'Updated Title',
        path: '/updated-title'
      }

      const expectedPage = buildQuestionPage({
        ...pageFields
      })

      jest
        .mocked(formDefinition.updatePageFields)
        .mockResolvedValueOnce(buildDefinition())

      const spy = jest
        .spyOn(definitionService, 'getFormDefinition')
        .mockResolvedValue(
          buildDefinition({
            pages: [expectedPage, summaryPage]
          })
        )
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      const page = await patchFieldsOnDraftDefinitionPage(
        '123',
        pageId,
        pageFields,
        author
      )

      expect(page).toEqual(expectedPage)
      const [auditMessage] = publishEventSpy.mock.calls[0]

      expect(auditMessage).toMatchObject({
        type: AuditEventMessageType.FORM_UPDATED
      })
      expect(auditMessage.data).toMatchObject({
        requestType: FormDefinitionRequestType.UPDATE_PAGE_FIELDS,
        payload: { pageId, pageFieldsToUpdate: pageFields }
      })
      spy.mockRestore()
    })

    it('should fail if the page does not exist', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(initialDefinition)
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: []
        })
      )
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: []
        })
      )

      await expect(
        patchFieldsOnDraftDefinitionPage('123', pageId, pageFields, author)
      ).rejects.toThrow(
        Boom.notFound(
          "Page not found with id 'ffefd409-f3f4-49fe-882e-6e89f44631b1'"
        )
      )
    })

    it('should fail if updating to duplicate path', async () => {
      const pageOne = buildQuestionPage({
        id: 'p1',
        path: '/page-one'
      })
      const pageTwo = buildQuestionPage({
        id: 'p2',
        path: '/page-two'
      })
      const definition1 = buildDefinition({
        ...definition,
        pages: [pageOne, pageTwo]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)

      const pageFieldsForConflict = /** @satisfies {PatchPageFields} */ {
        title: 'Updated Title',
        path: '/page-one'
      }

      await expect(
        patchFieldsOnDraftDefinitionPage(
          '123',
          'p2',
          pageFieldsForConflict,
          author
        )
      ).rejects.toThrow(Boom.notFound('Duplicate page path on Form ID 123'))
    })

    it('should not fail if not updating path', async () => {
      const pageOne = buildQuestionPage({
        id: 'p1',
        path: '/page-one'
      })
      const pageTwo = buildQuestionPage({
        id: 'p2',
        path: '/page-two'
      })
      const definition1 = buildDefinition({
        ...definition,
        pages: [pageOne, pageTwo]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)

      const pageFieldsForConflict = /** @satisfies {PatchPageFields} */ {
        title: 'Updated Title'
      }

      const res = await patchFieldsOnDraftDefinitionPage(
        '123',
        'p2',
        pageFieldsForConflict,
        author
      )
      expect(res).toBeDefined()
    })

    it('should succeed when condition exists in form definition', async () => {
      const definitionWithCondition = {
        ...initialDefinition,
        items: [
          {
            id: 'valid-condition-id',
            name: 'valid-condition',
            displayName: 'Valid',
            conditions: []
          }
        ]
      }

      const pageFieldsWithValidCondition = {
        condition: 'valid-condition-id'
      }

      const spy = jest
        .spyOn(definitionService, 'getFormDefinition')
        .mockResolvedValueOnce(definitionWithCondition)
        .mockResolvedValueOnce(definitionWithCondition)
        .mockResolvedValueOnce(definitionWithCondition)

      jest
        .mocked(formDefinition.updatePageFields)
        .mockResolvedValueOnce(buildDefinition())

      const result = await patchFieldsOnDraftDefinitionPage(
        '123',
        pageId,
        pageFieldsWithValidCondition,
        author
      )

      expect(result).toBeDefined()
      expect(formDefinition.updatePageFields).toHaveBeenCalledWith(
        '123',
        pageId,
        pageFieldsWithValidCondition,
        expect.anything()
      )

      spy.mockRestore()
    })
  })

  describe('copyPageOnDraftDefinition', () => {
    const sourcePageId = 'd9c99072-d25d-4688-ab7d-3822cffe802b'
    const otherPageId = '4b1e1c7e-5d2a-4c1b-9b6f-2f0a7c1e8d33'
    const listId = 'eb68b22f-b6ba-4358-8cba-b61282fecdb1'
    const newTitle = 'Copied page'

    it('should copy a page and insert it after the source page', async () => {
      const textField = buildTextFieldComponent({
        id: 'c1a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
        name: 'textField',
        title: 'What is your name?'
      })
      const sourcePage = buildQuestionPage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        condition: 'some-condition',
        components: [textField]
      })
      const definition1 = buildDefinition({
        pages: [
          buildQuestionPage({ id: otherPageId, path: '/other-page' }),
          sourcePage,
          summaryPage
        ]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      const result = await copyPageOnDraftDefinition(
        id,
        sourcePageId,
        newTitle,
        author
      )

      expect(result).toEqual({
        id: expect.any(String),
        title: newTitle,
        path: '/copied-page'
      })
      expect(result.id).not.toBe(sourcePageId)

      expect(formDefinition.addList).not.toHaveBeenCalled()
      expect(formDefinition.addPage).toHaveBeenCalledTimes(1)
      const [calledFormId, newPage, , position] = jest.mocked(
        formDefinition.addPage
      ).mock.calls[0]

      expect(calledFormId).toBe(id)
      expect(position).toBe(2)
      expect(newPage).toEqual({
        ...sourcePage,
        condition: undefined,
        id: result.id,
        title: newTitle,
        path: '/copied-page',
        components: [
          { ...textField, id: expect.any(String), name: expect.any(String) }
        ]
      })
      expect(newPage).not.toHaveProperty('condition')

      const [newComponent] = /** @type {ComponentDef[]} */ (
        'components' in newPage ? newPage.components : []
      )
      expect(newComponent.id).not.toBe(textField.id)
      expect(newComponent.name).not.toBe(textField.name)

      expect(formMetadata.updateAudit).toHaveBeenCalledWith(
        id,
        author,
        expect.anything()
      )

      const [auditMessage] = publishEventSpy.mock.calls[0]
      expect(auditMessage).toMatchObject({
        type: AuditEventMessageType.FORM_UPDATED
      })
      expect(auditMessage.data).toMatchObject({
        requestType: FormDefinitionRequestType.COPY_PAGE
      })
      expect(auditMessage.data).toEqual(
        expect.objectContaining({
          payload: {
            pageId: sourcePageId,
            pageNum: 2,
            pageType: ControllerType.Page,
            pageComponentTypes: [textField.type],
            newPageId: result.id,
            newPageTitle: newTitle
          }
        })
      )
    })

    it('should add the new title to the question when the page has no heading', async () => {
      const guidance = buildMarkdownComponent({
        id: 'c4d5e6f7-a8b9-4c0d-9e2f-3a4b5c6d7e8f',
        title: 'Guidance'
      })
      const textField = buildTextFieldComponent({
        id: 'c1a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
        title: 'What is your name?'
      })
      const sourcePage = buildQuestionPage({
        id: sourcePageId,
        title: '',
        path: '/what-is-your-name',
        components: [guidance, textField]
      })
      jest
        .mocked(formDefinition.get)
        .mockResolvedValueOnce(
          buildDefinition({ pages: [sourcePage, summaryPage] })
        )
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')
      const questionTitle = 'What is your name? (copy)'

      const result = await copyPageOnDraftDefinition(
        id,
        sourcePageId,
        questionTitle,
        author
      )

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      expect(newPage).toMatchObject({
        title: '',
        path: '/what-is-your-name-copy',
        components: [{ title: 'Guidance' }, { title: questionTitle }]
      })
      expect(textField.title).toBe('What is your name?')
      expect(result).toMatchObject({
        title: questionTitle,
        path: '/what-is-your-name-copy'
      })

      const [auditMessage] = publishEventSpy.mock.calls[0]
      expect(auditMessage.data).toMatchObject({
        payload: { newPageTitle: questionTitle }
      })
    })

    it('should not change question titles when the page has a heading', async () => {
      const sourcePage = buildQuestionPage({
        id: sourcePageId,
        title: 'About you',
        path: '/about-you',
        components: [buildTextFieldComponent({ title: 'What is your name?' })]
      })
      jest
        .mocked(formDefinition.get)
        .mockResolvedValueOnce(
          buildDefinition({ pages: [sourcePage, summaryPage] })
        )

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      expect(newPage).toMatchObject({
        title: newTitle,
        components: [{ title: 'What is your name?' }]
      })
    })

    it('should use the page controller as the page type in the audit event', async () => {
      const sourcePage = buildFileUploadPage({
        id: sourcePageId,
        path: '/source-page'
      })
      const definition1 = buildDefinition({
        pages: [sourcePage, summaryPage]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      const [, newPage, , position] = jest.mocked(formDefinition.addPage).mock
        .calls[0]
      expect(position).toBe(1)
      expect(newPage).toMatchObject({
        controller: ControllerType.FileUpload,
        path: '/copied-page',
        components: [{ id: expect.any(String) }]
      })

      const [auditMessage] = publishEventSpy.mock.calls[0]
      expect(auditMessage.data).toMatchObject({
        requestType: FormDefinitionRequestType.COPY_PAGE
      })
      expect(auditMessage.data).toEqual(
        expect.objectContaining({
          payload: {
            pageId: sourcePageId,
            pageNum: 1,
            pageType: ControllerType.FileUpload,
            pageComponentTypes: sourcePage.components.map((c) => c.type),
            newPageId: newPage.id,
            newPageTitle: newTitle
          }
        })
      )
    })

    it('should copy the components of a page that has no next property', async () => {
      const textField = buildTextFieldComponent({
        id: 'c1a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
        name: 'textField'
      })
      /** @type {Partial<PageTerminal>} */
      const terminalPage = buildTerminalPage({
        id: sourcePageId,
        path: '/source-page',
        components: [textField]
      })
      delete terminalPage.next
      const sourcePage = /** @type {Page} */ (terminalPage)
      const definition1 = buildDefinition({
        pages: [sourcePage, summaryPage]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      expect(newPage).toMatchObject({
        components: [
          { ...textField, id: expect.any(String), name: expect.any(String) }
        ]
      })
      const [newComponent] = /** @type {ComponentDef[]} */ (
        'components' in newPage ? newPage.components : []
      )
      expect(newComponent.id).not.toBe(textField.id)
      expect(newComponent.name).not.toBe(textField.name)
      expect(formDefinition.addList).not.toHaveBeenCalled()

      expect(newPage).not.toHaveProperty('next')

      const [auditMessage] = publishEventSpy.mock.calls[0]
      expect(auditMessage.data).toEqual(
        expect.objectContaining({
          payload: {
            pageId: sourcePageId,
            pageNum: 1,
            pageType: ControllerType.Terminal,
            pageComponentTypes: [textField.type],
            newPageId: newPage.id,
            newPageTitle: newTitle
          }
        })
      )
    })

    it('should not add a components property when the source page has none', async () => {
      /** @type {Partial<PageQuestion>} */
      const pageWithoutComponents = buildQuestionPage({
        id: sourcePageId,
        path: '/source-page'
      })
      delete pageWithoutComponents.components
      const definition1 = buildDefinition({
        pages: [
          /** @type {Page} */ (/** @type {unknown} */ (pageWithoutComponents)),
          summaryPage
        ]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      expect(newPage).not.toHaveProperty('components')
      expect(newPage).toMatchObject({
        id: expect.any(String),
        path: '/copied-page'
      })
      expect(formDefinition.addList).not.toHaveBeenCalled()

      const [auditMessage] = publishEventSpy.mock.calls[0]
      expect(auditMessage.data).toEqual(
        expect.objectContaining({
          payload: {
            pageId: sourcePageId,
            pageNum: 1,
            pageType: ControllerType.Page,
            pageComponentTypes: [],
            newPageId: newPage.id,
            newPageTitle: newTitle
          }
        })
      )
    })

    it('should duplicate any lists used by components on the copied page', async () => {
      const listItemId = '0b6d2c1e-8a3f-4e5d-9c7b-1a2b3c4d5e6f'
      const list = buildList({
        id: listId,
        name: 'originalListName',
        title: 'Original list',
        items: [buildListItem({ id: listItemId, text: 'Yes', value: 'yes' })]
      })
      const radio = buildRadioComponent({
        id: 'a2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d',
        name: 'radioField',
        list: listId
      })
      const textField = buildTextFieldComponent({
        id: 'c1a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
        name: 'textField'
      })
      const sourcePage = buildQuestionPage({
        id: sourcePageId,
        path: '/source-page',
        components: [radio, textField]
      })
      const definition1 = buildDefinition({
        pages: [sourcePage, summaryPage],
        lists: [list]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      expect(formDefinition.addList).toHaveBeenCalledTimes(1)
      const [listFormId, newList] = jest.mocked(formDefinition.addList).mock
        .calls[0]
      expect(listFormId).toBe(id)
      expect(newList.id).not.toBe(listId)
      expect(newList.name).not.toBe('originalListName')
      expect(newList.items).toEqual([
        { ...list.items[0], id: expect.any(String) }
      ])
      expect(newList.items[0].id).not.toBe(listItemId)

      // The source list must be left untouched
      expect(definition1.lists[0]).toEqual(
        buildList({
          id: listId,
          name: 'originalListName',
          title: 'Original list',
          items: [buildListItem({ id: listItemId, text: 'Yes', value: 'yes' })]
        })
      )

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      const components = /** @type {ComponentDef[]} */ (
        'components' in newPage ? newPage.components : []
      )
      const [newRadio, newTextField] = components

      expect(newRadio).toMatchObject({
        id: expect.any(String),
        list: newList.id
      })
      expect(newRadio.id).not.toBe(radio.id)
      expect(newRadio.name).not.toBe('radioField')
      expect(newList.title).toBe(`List for question ${newRadio.name}`)
      expect(newTextField.id).not.toBe(textField.id)
      expect(newTextField.name).not.toBe('textField')

      // Lists must exist before the page that references them is added
      expect(
        jest.mocked(formDefinition.addList).mock.invocationCallOrder[0]
      ).toBeLessThan(
        jest.mocked(formDefinition.addPage).mock.invocationCallOrder[0]
      )
    })

    it('should give a repeater page a new repeater name', async () => {
      const sourcePage = buildRepeaterPage({
        id: sourcePageId,
        path: '/source-page'
      })
      const originalRepeatName = sourcePage.repeat.options.name
      const definition1 = buildDefinition({
        pages: [sourcePage, summaryPage]
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)

      await copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)

      const [, newPage] = jest.mocked(formDefinition.addPage).mock.calls[0]
      expect(newPage).toMatchObject({
        controller: ControllerType.Repeat,
        repeat: {
          options: {
            name: expect.any(String),
            title: sourcePage.repeat.options.title
          },
          schema: sourcePage.repeat.schema
        }
      })
      expect(
        'repeat' in newPage ? newPage.repeat.options.name : undefined
      ).not.toBe(originalRepeatName)
    })

    it('should fail if the page is a summary page', async () => {
      const summary = buildSummaryPage({ id: sourcePageId })
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [summary]
        })
      )

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(
        `Page with ID ${sourcePageId} on form with ID ${id} is summary or payment page so cannot be copied`
      )
      expect(formDefinition.addPage).not.toHaveBeenCalled()
      expect(formMetadata.updateAudit).not.toHaveBeenCalled()
    })

    it('should fail if the page is a payment page', async () => {
      const paymentPage = buildQuestionPage({
        id: sourcePageId,
        path: '/payment',
        components: [buildPaymentComponent()]
      })
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [paymentPage, summaryPage]
        })
      )

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(
        `Page with ID ${sourcePageId} on form with ID ${id} is summary or payment page so cannot be copied`
      )
      expect(formDefinition.addPage).not.toHaveBeenCalled()
      expect(formMetadata.updateAudit).not.toHaveBeenCalled()
    })

    it('should fail if a list used by a component does not exist', async () => {
      const sourcePage = buildQuestionPage({
        id: sourcePageId,
        path: '/source-page',
        components: [buildRadioComponent({ list: listId })]
      })
      const definition1 = buildDefinition({
        pages: [sourcePage, summaryPage],
        lists: []
      })

      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition1)

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(
        `List with ID ${listId} not found on form with ID ${id}`
      )
      expect(formDefinition.addPage).not.toHaveBeenCalled()
      expect(formMetadata.updateAudit).not.toHaveBeenCalled()
    })

    it('should fail if the page does not exist', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [summaryPage]
        })
      )

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(
        `Page with ID ${sourcePageId} not found on form with ID ${id}`
      )
      expect(formDefinition.addPage).not.toHaveBeenCalled()
    })

    it('should fail if the new path is a duplicate', async () => {
      const existingPage = buildQuestionPage({
        id: otherPageId,
        path: '/copied-page'
      })
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [existingPage, summaryPage]
        })
      )

      const startSessionSpy = jest.spyOn(client, 'startSession')

      await expect(
        copyPageOnDraftDefinition(id, otherPageId, newTitle, author)
      ).rejects.toThrow(Boom.conflict(`Duplicate page path on Form ID ${id}`))
      expect(formDefinition.addPage).not.toHaveBeenCalled()
      expect(startSessionSpy).not.toHaveBeenCalled()
    })

    it('should fail if no draft definition exists', async () => {
      jest
        .mocked(formDefinition.get)
        .mockRejectedValueOnce(Boom.notFound('Error'))
      const startSessionSpy = jest.spyOn(client, 'startSession')

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(Boom.notFound('Error'))
      expect(startSessionSpy).not.toHaveBeenCalled()
    })

    it('should fail if the new title produces an empty path', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [
            buildQuestionPage({ id: sourcePageId, path: '/source-page' }),
            summaryPage
          ]
        })
      )
      const startSessionSpy = jest.spyOn(client, 'startSession')

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, '!!!', author)
      ).rejects.toThrow(
        Boom.badRequest(
          `Page with ID ${sourcePageId} has a title '!!!' which produces an invalid path on form with ID ${id}`
        )
      )
      expect(startSessionSpy).not.toHaveBeenCalled()
      expect(formDefinition.addPage).not.toHaveBeenCalled()
    })

    it('should end the session when the copy fails inside the transaction', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [summaryPage]
        })
      )
      const endSession = jest.fn().mockResolvedValue(undefined)
      jest.spyOn(client, 'startSession').mockReturnValueOnce(
        /** @type {any} */ ({
          endSession,
          withTransaction: jest.fn(
            /** @param {() => Promise<void>} fn */
            async (fn) => fn()
          )
        })
      )

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(
        `Page with ID ${sourcePageId} not found on form with ID ${id}`
      )
      expect(endSession).toHaveBeenCalledTimes(1)
    })

    it('should surface errors from the repository', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(
        buildDefinition({
          pages: [
            buildQuestionPage({ id: sourcePageId, path: '/source-page' }),
            summaryPage
          ]
        })
      )
      jest
        .mocked(formDefinition.addPage)
        .mockRejectedValueOnce(Boom.badRequest('Error'))

      await expect(
        copyPageOnDraftDefinition(id, sourcePageId, newTitle, author)
      ).rejects.toThrow(Boom.badRequest('Error'))
      expect(formMetadata.updateAudit).not.toHaveBeenCalled()
    })
  })

  describe('deletePageOnDraftDefinition', () => {
    it('should delete the page', async () => {
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'deletePage')
      const dbMetadataSpy = jest.spyOn(formMetadata, 'updateAudit')
      const publishEventSpy = jest.spyOn(publishBase, 'publishEvent')

      await deletePageOnDraftDefinition(id, pageId, author)

      expect(dbDefinitionSpy).toHaveBeenCalled()
      const [calledFormId, calledPageId] = dbDefinitionSpy.mock.calls[0]

      expect([calledFormId, calledPageId]).toEqual([id, pageId])
      const [metaFormId, metaUpdateOperations] = dbMetadataSpy.mock.calls[0]
      expect(metaFormId).toBe(id)
      const [auditMessage] = publishEventSpy.mock.calls[0]

      expect(auditMessage).toMatchObject({
        type: AuditEventMessageType.FORM_UPDATED
      })
      expect(auditMessage.data).toMatchObject({
        requestType: FormDefinitionRequestType.DELETE_PAGE,
        payload: { pageId }
      })
      expect(metaUpdateOperations).toEqual(author)
    })

    it('should surface any errors', async () => {
      jest
        .mocked(formDefinition.deletePage)
        .mockRejectedValueOnce(Boom.notFound('Form ID 123 not found'))

      await expect(
        deletePageOnDraftDefinition('123', pageId, author)
      ).rejects.toThrow(Boom.notFound('Form ID 123 not found'))
    })
  })
})

/**
 * @import { ComponentDef, Page, PageQuestion, PageTerminal } from '@defra/forms-model'
 */
