import { AuditEventMessageType, FormStatus } from '@defra/forms-model'
import { buildDefinition } from '@defra/forms-model/stubs'
import Boom from '@hapi/boom'
import { MongoServerError, ObjectId } from 'mongodb'
import { pino } from 'pino'

import { buildMetadataDocument } from '~/src/api/forms/__stubs__/metadata.js'
import { InvalidFormDefinitionError } from '~/src/api/forms/errors.js'
import * as formDefinition from '~/src/api/forms/repositories/form-definition-repository.js'
import * as formMetadata from '~/src/api/forms/repositories/form-metadata-repository.js'
import * as formVersions from '~/src/api/forms/repositories/form-versions-repository.js'
import author from '~/src/api/forms/service/__stubs__/author.js'
import {
  formMetadataDocument,
  formMetadataInput,
  formMetadataOutput,
  formMetadataWithLiveDocument,
  formMetadataWithLiveOutput
} from '~/src/api/forms/service/__stubs__/service.js'
import { mockFormVersionDocument } from '~/src/api/forms/service/__stubs__/versioning.js'
import {
  getFormDefinition,
  updateDraftFormDefinition
} from '~/src/api/forms/service/definition.js'
import {
  copyForm,
  createForm,
  getForm,
  getFormBySlug,
  prepareUpdatedFormMetadata,
  removeForm,
  sendEmailIfRequired,
  updateFormMetadata
} from '~/src/api/forms/service/index.js'
import * as versioningService from '~/src/api/forms/service/versioning.js'
import * as formTemplates from '~/src/api/forms/templates.js'
import { sendNotification } from '~/src/lib/notify.js'
import { publishEvent } from '~/src/messaging/publish-base.js'
import { prepareDb } from '~/src/mongo.js'

jest.mock('~/src/helpers/get-author.js')
jest.mock('~/src/api/forms/repositories/form-definition-repository.js')
jest.mock('~/src/api/forms/repositories/form-metadata-repository.js')
jest.mock('~/src/api/forms/repositories/form-versions-repository.js')
jest.mock('~/src/api/forms/templates.js')
jest.mock('~/src/mongo.js')
jest.mock('~/src/messaging/publish-base.js')
jest.mock('~/src/api/forms/service/versioning.js')
jest.mock('~/src/lib/notify.js')

jest.useFakeTimers().setSystemTime(new Date('2020-01-01'))

const { empty: emptyFormWithSummary } = /** @type {typeof formTemplates} */ (
  jest.requireActual('~/src/api/forms/templates.js')
)
const { emptyV2: emptyFormWithSummaryV2 } =
  /** @type {typeof formTemplates} */ (
    jest.requireActual('~/src/api/forms/templates.js')
  )

describe('Forms service', () => {
  const id = '661e4ca5039739ef2902b214'
  const slug = 'test-form'
  const dateUsedInFakeTime = new Date('2020-01-01')
  const messageId = 'ed530a3b-7662-4188-9d01-15dc53167101'

  let definition = emptyFormWithSummary()
  const definitionV2 = emptyFormWithSummaryV2()

  beforeAll(async () => {
    await prepareDb(pino())
  })

  beforeEach(() => {
    definition = emptyFormWithSummary()
    jest.mocked(formMetadata.get).mockResolvedValue(formMetadataDocument)
    jest.mocked(publishEvent).mockResolvedValue({
      MessageId: messageId,
      SequenceNumber: '1',
      $metadata: {}
    })
    jest
      .mocked(versioningService.createFormVersion)
      .mockResolvedValue(mockFormVersionDocument)
    jest
      .mocked(versioningService.getLatestFormVersion)
      .mockResolvedValue(mockFormVersionDocument)
    jest
      .mocked(formVersions.getLatestVersion)
      .mockResolvedValue(mockFormVersionDocument)
  })

  const slugExamples = [
    {
      input: 'Test form',
      output: 'test-form'
    },
    {
      input: 'A !Super! Duper Form -    from Defra...',
      output: 'a-super-duper-form-from-defra'
    }
  ]

  const changeLogs = [
    {
      input: {
        organisation: 'Natural England'
      },
      output: AuditEventMessageType.FORM_ORGANISATION_UPDATED
    }
  ]

  describe('createForm', () => {
    beforeEach(() => {
      jest.mocked(formDefinition.update).mockResolvedValue(buildDefinition())
      jest.mocked(formTemplates.emptyV2).mockReturnValue(definitionV2)
      jest.mocked(formMetadata.create).mockResolvedValue({
        acknowledged: true,
        insertedId: new ObjectId(id)
      })
    })

    it('should create a new form and publish audit event', async () => {
      await expect(createForm(formMetadataInput, author)).resolves.toEqual(
        formMetadataOutput
      )
      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_CREATED
      })
    })

    it('should check if form create DB operation is called with correct form data', async () => {
      const dbSpy = jest.spyOn(formMetadata, 'create')

      await createForm(formMetadataInput, author)

      const dbMetadataOperationArgs = dbSpy.mock.calls[0][0]

      expect(dbSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs.createdAt).toEqual(dateUsedInFakeTime)
      expect(dbMetadataOperationArgs.createdBy).toEqual(author)
      expect(dbMetadataOperationArgs.updatedBy).toEqual(author)
      expect(dbMetadataOperationArgs.updatedAt).toEqual(dateUsedInFakeTime)
    })

    test.each(slugExamples)(`should return slug '$output'`, async (slugIn) => {
      const input = {
        ...formMetadataInput,
        title: slugIn.input
      }

      expect((await createForm(input, author)).slug).toBe(slugIn.output)
    })

    it('should throw an error when schema validation fails', async () => {
      // @ts-expect-error - Allow invalid form definition for test
      jest.mocked(formTemplates.emptyV2).mockReturnValueOnce({})

      const input = {
        ...formMetadataInput,
        organisation: '',
        teamName: '',
        teamEmail: ''
      }

      await expect(createForm(input, author)).rejects.toThrow(
        InvalidFormDefinitionError
      )
    })

    it('should throw an error when writing for metadata fails - 1', async () => {
      jest.mocked(formMetadata.create).mockRejectedValueOnce(new Error('error'))

      const input = {
        ...formMetadataInput,
        organisation: '',
        teamName: '',
        teamEmail: ''
      }

      await expect(createForm(input, author)).rejects.toThrow()
    })

    it('should throw an error when writing form def fails', async () => {
      jest
        .mocked(formDefinition.update)
        .mockRejectedValueOnce(new Error('error'))

      const input = {
        ...formMetadataInput,
        organisation: '',
        teamName: '',
        teamEmail: ''
      }

      await expect(createForm(input, author)).rejects.toThrow()
    })

    it('should throw error when metadata is not created in transaction', async () => {
      jest
        .mocked(formMetadata.create)
        .mockRejectedValueOnce(new Error('Failed to create metadata'))

      const input = {
        ...formMetadataInput,
        organisation: 'Test Org',
        teamName: 'Test Team',
        teamEmail: 'test@example.com'
      }

      await expect(createForm(input, author)).rejects.toThrow()
    })

    it('should return the form definition', async () => {
      jest.mocked(formDefinition.get).mockResolvedValueOnce(definition)

      await expect(getFormDefinition('123')).resolves.toMatchObject(definition)
    })

    it('should throw an error if the form associated with the definition does not exist', async () => {
      const error = Boom.notFound("Form with ID '123' not found")

      jest.mocked(formMetadata.get).mockRejectedValue(error)

      await expect(
        updateDraftFormDefinition('123', definition, author)
      ).rejects.toThrow(error)
    })
  })

  describe('copyForm', () => {
    const copyTitle = 'Copied test form'
    let definitionToCopy

    beforeEach(() => {
      definitionToCopy = buildDefinition({
        name: formMetadataDocument.title,
        metadata: {
          $$__formVersion: {
            versionNumber: 7,
            createdAt: dateUsedInFakeTime
          }
        }
      })
      jest.mocked(formDefinition.get).mockResolvedValue(definitionToCopy)
      jest.mocked(formMetadata.create).mockResolvedValue({
        acknowledged: true,
        insertedId: new ObjectId(id)
      })
      jest.mocked(formDefinition.insert).mockResolvedValue()
    })

    it('should copy the metadata and definition and publish a created event', async () => {
      const result = await copyForm(id, FormStatus.Draft, copyTitle, author)

      expect(result).toMatchObject({
        id,
        title: copyTitle,
        slug: 'copied-test-form',
        draft: {
          createdAt: dateUsedInFakeTime,
          createdBy: author,
          updatedAt: dateUsedInFakeTime,
          updatedBy: author
        },
        createdBy: author,
        updatedBy: author
      })
      expect(formMetadata.get).toHaveBeenCalledWith(id)
      expect(formDefinition.get).toHaveBeenCalledWith(id, FormStatus.Draft)

      const [metadataDocument, metadataSession] = jest.mocked(
        formMetadata.create
      ).mock.calls[0]
      expect(metadataDocument).toMatchObject({
        title: copyTitle,
        slug: 'copied-test-form',
        lastVersionNumber: 0,
        live: undefined,
        termsAndConditionsAgreed: undefined,
        createdAt: dateUsedInFakeTime,
        createdBy: author,
        updatedAt: dateUsedInFakeTime,
        updatedBy: author
      })
      expect(metadataDocument._id).toBeUndefined()

      const [definitionId, clonedDefinition, definitionSession, schema] =
        jest.mocked(formDefinition.insert).mock.calls[0]
      expect(definitionId).toBe(id)
      expect(clonedDefinition.name).toBe(copyTitle)
      expect(clonedDefinition.metadata?.$$__formVersion).toBeUndefined()
      expect(definitionSession).toBe(metadataSession)
      expect(schema).toBeDefined()

      expect(publishEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: AuditEventMessageType.FORM_CREATED,
          createdBy: author
        })
      )
    })

    it('should preserve the source metadata fields not reset for a copy', async () => {
      await copyForm(id, FormStatus.Live, copyTitle, author)

      expect(formMetadata.create).toHaveBeenCalledWith(
        expect.objectContaining({
          organisation: formMetadataDocument.organisation,
          teamName: formMetadataDocument.teamName,
          teamEmail: formMetadataDocument.teamEmail
        }),
        expect.anything()
      )
    })

    it('should throw when source metadata cannot be retrieved', async () => {
      const error = Boom.notFound("Form with ID 'not-found' not found")
      jest.mocked(formMetadata.get).mockRejectedValueOnce(error)

      await expect(
        copyForm('not-found', FormStatus.Draft, copyTitle, author)
      ).rejects.toThrow(error)
    })

    it('should throw when source definition cannot be retrieved', async () => {
      const error = new Error('Definition unavailable')
      jest.mocked(formDefinition.get).mockRejectedValueOnce(error)

      await expect(
        copyForm(id, FormStatus.Live, copyTitle, author)
      ).rejects.toThrow(error)
    })

    it('should throw an error when the copied definition is invalid', async () => {
      // @ts-expect-error - Allow invalid form definition for test
      jest.mocked(formDefinition.get).mockResolvedValueOnce({})

      await expect(
        copyForm(id, FormStatus.Draft, copyTitle, author)
      ).rejects.toThrow(InvalidFormDefinitionError)
      expect(formMetadata.create).not.toHaveBeenCalled()
    })

    it('should throw an error when metadata creation fails', async () => {
      jest
        .mocked(formMetadata.create)
        .mockRejectedValueOnce(new Error('Metadata write failed'))

      await expect(
        copyForm(id, FormStatus.Draft, copyTitle, author)
      ).rejects.toThrow('Metadata write failed')
    })

    it('should throw an error when definition insertion fails', async () => {
      jest
        .mocked(formDefinition.insert)
        .mockRejectedValueOnce(new Error('Definition write failed'))

      await expect(
        copyForm(id, FormStatus.Draft, copyTitle, author)
      ).rejects.toThrow('Definition write failed')
    })
  })

  describe('removeForm', () => {
    it('should succeed if both operations succeed and publish', async () => {
      jest.mocked(formMetadata.remove).mockResolvedValueOnce()
      jest.mocked(formDefinition.remove).mockResolvedValueOnce()

      await expect(removeForm(id, author)).resolves.toBeUndefined()
      const [publishCall] = jest.mocked(publishEvent).mock.calls[0]
      expect(publishCall.type).toBe(AuditEventMessageType.FORM_DRAFT_DELETED)
      expect(publishCall.createdBy).toEqual(author)
    })

    it('should fail if form metadata remove fails', async () => {
      jest.mocked(formMetadata.remove).mockRejectedValueOnce('unknown error')
      jest.mocked(formDefinition.remove).mockResolvedValueOnce()

      await expect(removeForm(id, author)).rejects.toBeDefined()
    })

    it('should fail if form definition remove fails', async () => {
      jest.mocked(formMetadata.remove).mockResolvedValueOnce()
      jest.mocked(formDefinition.remove).mockRejectedValueOnce('unknown error')

      await expect(removeForm(id, author)).rejects.toBeDefined()
    })

    it('should fail if the form is live', async () => {
      jest
        .mocked(formMetadata.get)
        .mockResolvedValueOnce(formMetadataWithLiveDocument)

      await expect(removeForm(id, author)).rejects.toBeDefined()
    })
  })

  describe('getFormBySlug', () => {
    it('should return form metadata when form exists', async () => {
      jest
        .mocked(formMetadata.getBySlug)
        .mockResolvedValue(formMetadataDocument)

      const result = await getFormBySlug(slug)

      expect(result).toEqual(formMetadataOutput)
      expect(formMetadata.getBySlug).toHaveBeenCalledWith(slug)
    })

    it('should not call getVersionSummaries', async () => {
      jest
        .mocked(formMetadata.getBySlug)
        .mockResolvedValue(formMetadataDocument)

      await getFormBySlug(slug)

      expect(formVersions.getVersionSummaries).not.toHaveBeenCalled()
    })

    it('should throw an error if form does not exist', async () => {
      const error = Boom.notFound(`Form with slug '${slug}' not found`)
      jest.mocked(formMetadata.getBySlug).mockRejectedValue(error)

      await expect(getFormBySlug(slug)).rejects.toThrow(error)
    })
  })

  describe('getForm', () => {
    it('should return form metadata when form exists', async () => {
      jest.mocked(formMetadata.get).mockResolvedValue(formMetadataDocument)

      const result = await getForm(id)

      expect(result).toEqual(formMetadataOutput)
      expect(formMetadata.get).toHaveBeenCalledWith(id)
    })

    it('should not call getVersionSummaries', async () => {
      jest.mocked(formMetadata.get).mockResolvedValue(formMetadataDocument)

      await getForm(id)

      expect(formVersions.getVersionSummaries).not.toHaveBeenCalled()
    })

    it('should throw an error if form does not exist', async () => {
      const error = Boom.notFound(`Form with ID '${id}' not found`)
      jest.mocked(formMetadata.get).mockRejectedValue(error)

      await expect(getForm(id)).rejects.toThrow(error)
    })
  })

  describe('updateFormMetadata', () => {
    beforeEach(() => {
      jest
        .mocked(formMetadata.update)
        .mockResolvedValue(buildMetadataDocument())
      jest.mocked(formDefinition.get).mockResolvedValue(definition)
    })

    it.each(slugExamples)(`should return slug '$output'`, async (slugIn) => {
      const input = {
        ...formMetadataInput,
        title: slugIn.input
      }

      await expect(updateFormMetadata(id, input, author)).resolves.toEqual(
        slugIn.output
      )
    })

    it('should update slug, draft.updatedAt/draft.updatedBy and publish FormTitleUpdatedMessage when title is updated', async () => {
      const input = {
        title: 'new title'
      }

      jest.mocked(formMetadata.get).mockResolvedValueOnce(formMetadataDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'updateName')

      const updatedSlug = await updateFormMetadata(id, input, author)
      expect(updatedSlug).toBe('new-title')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]
      const dbDefinitionOperationArgs = dbDefinitionSpy.mock.calls[0]
      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      // Check metadata was updated
      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe(id)
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          slug: 'new-title',
          title: input.title,
          updatedAt: dateUsedInFakeTime,
          updatedBy: author,
          'draft.updatedAt': dateUsedInFakeTime,
          'draft.updatedBy': author
        }
      })

      // Check definition was updated
      expect(dbDefinitionSpy).toHaveBeenCalled()
      expect(dbDefinitionOperationArgs[0]).toBe(id)
      expect(dbDefinitionOperationArgs[1]).toBe(input.title)

      // Check that FORM_TITLE_UPDATED event was published
      expect(publishEvent).toHaveBeenCalledTimes(1)
      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_TITLE_UPDATED,
        data: {
          changes: {
            previous: {
              title: 'Test form'
            },
            new: {
              title: 'new title'
            }
          }
        }
      })
    })

    it('should not update draft.updatedAt and draft.updatedBy when title is not updated', async () => {
      const input = {
        organisation: 'Animal and Plant Health Agency – APHA'
      }

      jest.mocked(formMetadata.get).mockResolvedValueOnce(formMetadataDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'updateName')

      const slugAfterUpdate = await updateFormMetadata(id, input, author)
      expect(slugAfterUpdate).toBe('test-form')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]

      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe(id)
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          organisation: 'Animal and Plant Health Agency – APHA',
          updatedAt: dateUsedInFakeTime,
          updatedBy: author
        }
      })

      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedAt']
      ).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedBy']
      ).toBeUndefined()

      expect(dbDefinitionSpy).not.toHaveBeenCalled()
    })

    it('should throw an error when writing for metadata fails', async () => {
      jest.mocked(formMetadata.update).mockRejectedValue(new Error('error'))

      await expect(
        updateFormMetadata(id, formMetadataInput, author)
      ).rejects.toThrow('error')
    })

    it('should throw an error if form does not exist', async () => {
      const error = Boom.notFound("Form with ID '123' not found")

      jest.mocked(formMetadata.get).mockRejectedValue(error)

      await expect(
        updateFormMetadata('123', formMetadataInput, author)
      ).rejects.toThrow(error)
    })

    it('should not re-slugify or update draft audit fields when title is updated on a live form', async () => {
      const input = {
        title: 'new title'
      }

      jest
        .mocked(formMetadata.get)
        .mockResolvedValueOnce(formMetadataWithLiveDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')

      const updatedSlug = await updateFormMetadata('123', input, author)

      expect(updatedSlug).toBe('test-form')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]

      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe('123')
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          title: input.title,
          updatedAt: dateUsedInFakeTime,
          updatedBy: author
        }
      })
      expect(dbMetadataOperationArgs[1].$set?.slug).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedAt']
      ).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedBy']
      ).toBeUndefined()

      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_TITLE_UPDATED,
        data: {
          changes: {
            previous: {
              title: 'Test form'
            },
            new: {
              title: 'new title'
            }
          }
        }
      })

      expect(formDefinition.updateName).toHaveBeenCalledWith(
        '123',
        input.title,
        expect.anything(),
        expect.anything()
      )
    })

    it('should publish title audit event for a live form without a draft', async () => {
      const input = {
        title: 'new title'
      }

      const liveOnlyFormMetadataDocument = {
        ...formMetadataWithLiveDocument
      }

      Reflect.deleteProperty(liveOnlyFormMetadataDocument, 'draft')

      jest
        .mocked(formMetadata.get)
        .mockResolvedValueOnce(liveOnlyFormMetadataDocument)

      const updatedSlug = await updateFormMetadata('123', input, author)

      expect(updatedSlug).toBe('test-form')
      expect(formDefinition.get).not.toHaveBeenCalled()
      expect(formDefinition.updateName).not.toHaveBeenCalled()
      expect(versioningService.createFormVersion).not.toHaveBeenCalled()

      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_TITLE_UPDATED,
        data: {
          changes: {
            previous: {
              title: 'Test form'
            },
            new: {
              title: 'new title'
            }
          }
        }
      })
    })

    it('should throw an error when title already exists', async () => {
      const duplicateError = new MongoServerError({
        message: 'duplicate key error',
        code: 11000
      })
      jest.mocked(formMetadata.update).mockRejectedValue(duplicateError)

      const input = {
        title: 'duplicate title'
      }

      await expect(updateFormMetadata(id, input, author)).rejects.toThrow(
        Boom.badRequest('Form title duplicate title already exists')
      )
    })
  })

  describe('updateFormMetadataV2', () => {
    beforeEach(() => {
      jest
        .mocked(formMetadata.update)
        .mockResolvedValue(buildMetadataDocument())
      jest.mocked(formDefinition.get).mockResolvedValue(definitionV2)
    })

    it.each(slugExamples)(`should return slug '$output'`, async (slugIn) => {
      const input = {
        ...formMetadataInput,
        title: slugIn.input
      }

      await expect(updateFormMetadata(id, input, author)).resolves.toEqual(
        slugIn.output
      )
    })

    it('should update slug and draft.updatedAt/draft.updatedBy when title is updated', async () => {
      const input = {
        title: 'new title'
      }

      jest.mocked(formMetadata.get).mockResolvedValueOnce(formMetadataDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'updateName')

      const updatedSlug = await updateFormMetadata(id, input, author)
      expect(updatedSlug).toBe('new-title')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]
      const dbDefinitionOperationArgs = dbDefinitionSpy.mock.calls[0]

      // Check metadata was updated
      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe(id)
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          slug: 'new-title',
          title: input.title,
          updatedAt: dateUsedInFakeTime,
          updatedBy: author,
          'draft.updatedAt': dateUsedInFakeTime,
          'draft.updatedBy': author
        }
      })

      // Check definition was updated
      expect(dbDefinitionSpy).toHaveBeenCalled()
      expect(dbDefinitionOperationArgs[0]).toBe(id)
      expect(dbDefinitionOperationArgs[1]).toBe(input.title)
    })

    it('should not update draft.updatedAt and draft.updatedBy when title is not updated', async () => {
      const input = {
        organisation: 'Animal and Plant Health Agency – APHA'
      }

      jest.mocked(formMetadata.get).mockResolvedValueOnce(formMetadataDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')
      const dbDefinitionSpy = jest.spyOn(formDefinition, 'updateName')

      const slugAfterUpdate = await updateFormMetadata(id, input, author)
      expect(slugAfterUpdate).toBe('test-form')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]

      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe(id)
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          organisation: 'Animal and Plant Health Agency – APHA',
          updatedAt: dateUsedInFakeTime,
          updatedBy: author
        }
      })

      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedAt']
      ).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedBy']
      ).toBeUndefined()

      expect(dbDefinitionSpy).not.toHaveBeenCalled()
    })

    it('should throw an error when writing for metadata fails', async () => {
      jest.mocked(formMetadata.update).mockRejectedValue(new Error('error'))

      await expect(
        updateFormMetadata(id, formMetadataInput, author)
      ).rejects.toThrow('error')
    })

    it('should throw an error if form does not exist', async () => {
      const error = Boom.notFound("Form with ID '123' not found")

      jest.mocked(formMetadata.get).mockRejectedValue(error)

      await expect(
        updateFormMetadata('123', formMetadataInput, author)
      ).rejects.toThrow(error)
    })

    it('should not re-slugify or update draft audit fields when title is updated on a live form', async () => {
      const input = {
        title: 'new title'
      }

      jest
        .mocked(formMetadata.get)
        .mockResolvedValueOnce(formMetadataWithLiveDocument)

      const dbMetadataSpy = jest.spyOn(formMetadata, 'update')

      const updatedSlug = await updateFormMetadata('123', input, author)

      expect(updatedSlug).toBe('test-form')

      const dbMetadataOperationArgs = dbMetadataSpy.mock.calls[0]

      expect(dbMetadataSpy).toHaveBeenCalled()
      expect(dbMetadataOperationArgs[0]).toBe('123')
      expect(dbMetadataOperationArgs[1]).toMatchObject({
        $set: {
          title: input.title,
          updatedAt: dateUsedInFakeTime,
          updatedBy: author
        }
      })
      expect(dbMetadataOperationArgs[1].$set?.slug).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedAt']
      ).toBeUndefined()
      expect(
        dbMetadataOperationArgs[1].$set?.['draft.updatedBy']
      ).toBeUndefined()

      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_TITLE_UPDATED
      })

      expect(formDefinition.updateName).toHaveBeenCalledWith(
        '123',
        input.title,
        expect.anything(),
        expect.anything()
      )
    })

    it('should publish title audit event for a live V2 form without a draft', async () => {
      const input = {
        title: 'new title'
      }

      const liveOnlyFormMetadataDocument = {
        ...formMetadataWithLiveDocument
      }

      Reflect.deleteProperty(liveOnlyFormMetadataDocument, 'draft')

      jest
        .mocked(formMetadata.get)
        .mockResolvedValueOnce(liveOnlyFormMetadataDocument)

      const updatedSlug = await updateFormMetadata('123', input, author)

      expect(updatedSlug).toBe('test-form')
      expect(formDefinition.get).not.toHaveBeenCalled()
      expect(formDefinition.updateName).not.toHaveBeenCalled()
      expect(versioningService.createFormVersion).not.toHaveBeenCalled()

      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEventCalls[0]).toMatchObject({
        type: AuditEventMessageType.FORM_TITLE_UPDATED,
        data: {
          changes: {
            previous: {
              title: 'Test form'
            },
            new: {
              title: 'new title'
            }
          }
        }
      })
    })

    it('should throw an error when title already exists', async () => {
      const duplicateError = new MongoServerError({
        message: 'duplicate key error',
        code: 11000
      })
      jest.mocked(formMetadata.update).mockRejectedValue(duplicateError)

      const input = {
        title: 'duplicate title'
      }

      await expect(updateFormMetadata(id, input, author)).rejects.toThrow(
        Boom.badRequest('Form title duplicate title already exists')
      )
    })

    it.each(changeLogs)(`should publish '$output' event`, async (changeLog) => {
      await updateFormMetadata(id, changeLog.input, author)
      const publishEventCalls = jest.mocked(publishEvent).mock.calls[0]

      expect(publishEvent).toHaveBeenCalledTimes(1)
      expect(publishEventCalls[0]).toMatchObject({
        type: changeLog.output
      })
    })
  })

  describe('prepareUpdatedFormMetadata', () => {
    it('should return form update with audit fields', () => {
      const formUpdate = { organisation: 'New Org' }
      const result = prepareUpdatedFormMetadata(
        formMetadataOutput,
        formUpdate,
        author
      )

      expect(result).toEqual(
        expect.objectContaining({
          organisation: 'New Org',
          updatedBy: author,
          updatedAt: expect.any(Date)
        })
      )
    })

    it('should add slug when title is provided', () => {
      const formUpdate = { title: 'New Title' }
      const result = prepareUpdatedFormMetadata(
        formMetadataOutput,
        formUpdate,
        author
      )

      expect(result).toEqual(
        expect.objectContaining({
          title: 'New Title',
          slug: 'new-title',
          updatedBy: author,
          updatedAt: expect.any(Date)
        })
      )
    })

    it('should not add a slug or draft audit fields when title is provided for a live form', () => {
      const formUpdate = { title: 'New Title' }
      const result = prepareUpdatedFormMetadata(
        formMetadataWithLiveOutput,
        formUpdate,
        author
      )

      expect(result).toEqual(
        expect.objectContaining({
          title: 'New Title',
          updatedBy: author,
          updatedAt: expect.any(Date)
        })
      )
      expect(result.slug).toBeUndefined()
      expect(result['draft.updatedAt']).toBeUndefined()
      expect(result['draft.updatedBy']).toBeUndefined()
    })
  })

  describe('handleTitleUpdate', () => {
    it('should throw error when title is not provided', async () => {
      const formUpdate = {}
      const updatedForm = { updatedAt: dateUsedInFakeTime }
      const mockSession = /** @type {ClientSession} */ ({})

      const { handleTitleUpdate } =
        await import('~/src/api/forms/service/index.js')

      await expect(
        handleTitleUpdate(
          id,
          { ...formMetadataDocument, id: formMetadataDocument._id.toString() },
          formUpdate,
          updatedForm,
          mockSession
        )
      ).rejects.toThrow('Title is required for title update')
    })
  })

  describe('sendEmailIfRequired', () => {
    it('should not send if no team email setup', async () => {
      const metadata = /** @type {FormMetadata} */ ({
        ...formMetadataInput,
        teamEmail: ''
      })
      await sendEmailIfRequired(metadata, { offline: true })
      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('should not send if offline attribute missing', async () => {
      const metadata = /** @type {FormMetadata} */ (formMetadataInput)
      await sendEmailIfRequired(metadata, {})
      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('should not send if offline attribute is false', async () => {
      const metadata = /** @type {FormMetadata} */ (formMetadataInput)
      await sendEmailIfRequired(metadata, { offline: false })
      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('should send if offline attribute is true', async () => {
      const metadata = /** @type {FormMetadata} */ (formMetadataInput)
      await sendEmailIfRequired(metadata, { offline: true })
      expect(sendNotification).toHaveBeenCalled()
    })
  })
})

/**
 * @import { ClientSession } from 'mongodb'
 * @import { FormMetadata } from '@defra/forms-model'
 */
