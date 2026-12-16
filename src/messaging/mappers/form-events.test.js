import {
  AuditEventMessageCategory,
  AuditEventMessageSchemaVersion,
  AuditEventMessageSource,
  AuditEventMessageType,
  FormDefinitionRequestType
} from '@defra/forms-model'
import {
  buildMetaData,
  buildQuestionPage,
  buildTextFieldComponent
} from '@defra/forms-model/stubs'

import author from '~/src/api/forms/service/__stubs__/author.js'
import {
  formOfflineUpdatedMapper,
  formOrganisationUpdatedMapper,
  formPageCopiedMapper,
  formTeamEmailUpdatedMapper,
  formTeamNameUpdatedMapper,
  formUpdatedMapper
} from '~/src/messaging/mappers/form-events.js'

describe('form-events', () => {
  describe('formOrganisationUpdatedMapper', () => {
    it('should fail if organisation is missing', () => {
      expect(() => formOrganisationUpdatedMapper(buildMetaData(), {})).toThrow()
    })
  })

  describe('formTeamNameUpdatedMapper', () => {
    it('should fail if teamName is missing', () => {
      expect(() => formTeamNameUpdatedMapper(buildMetaData(), {})).toThrow()
    })
  })

  describe('formTeamEmailUpdatedMapper', () => {
    it('should fail if teamEmail is missing', () => {
      expect(() => formTeamEmailUpdatedMapper(buildMetaData(), {})).toThrow()
    })
  })

  describe('formUpdatedMapper', () => {
    const formId = '6883d8667a2a64da10af4312'
    const updatedAt = new Date('2025-08-31')

    const metadata = buildMetaData({
      id: formId,
      updatedAt,
      updatedBy: author,
      slug: 'my-form'
    })
    it('should map a payload into a FORM_UPDATED replaced event', () => {
      const requestType = FormDefinitionRequestType.REPLACE_DRAFT
      const s3Meta = {
        fileId: '1111111111',
        filename: '6883d8667a2a64da10af4312.json',
        s3Key: formId
      }
      expect(formUpdatedMapper(metadata, requestType, { s3Meta })).toEqual({
        schemaVersion: AuditEventMessageSchemaVersion.V1,
        category: AuditEventMessageCategory.FORM,
        source: AuditEventMessageSource.FORMS_MANAGER,
        type: AuditEventMessageType.FORM_UPDATED,
        entityId: formId,
        createdAt: updatedAt,
        createdBy: author,
        messageCreatedAt: expect.any(Date),
        data: {
          requestType,
          s3Meta,
          formId,
          slug: 'my-form'
        }
      })
    })

    it('should map a payload into a FORM_UPDATED event', () => {
      const payload = buildQuestionPage({
        title: 'Question page',
        components: [
          buildTextFieldComponent({
            title: 'What question would you like to ask?'
          })
        ]
      })
      const requestType = FormDefinitionRequestType.CREATE_PAGE

      expect(formUpdatedMapper(metadata, requestType, { payload })).toEqual({
        schemaVersion: AuditEventMessageSchemaVersion.V1,
        category: AuditEventMessageCategory.FORM,
        source: AuditEventMessageSource.FORMS_MANAGER,
        type: AuditEventMessageType.FORM_UPDATED,
        entityId: formId,
        createdAt: updatedAt,
        createdBy: author,
        messageCreatedAt: expect.any(Date),
        data: {
          requestType,
          formId,
          slug: 'my-form',
          payload
        }
      })
    })
  })

  describe('formPageCopiedMapper', () => {
    const formId = '6883d8667a2a64da10af4312'
    const updatedAt = new Date('2025-08-31')

    const metadata = buildMetaData({
      id: formId,
      updatedAt,
      updatedBy: author,
      slug: 'my-form'
    })

    it('should map a payload into a FORM_UPDATED event', () => {
      const payload = {
        pageId: 'ffefd409-f3f4-49fe-882e-6e89f44631b1',
        pageNum: 1,
        pageType: 'PageController',
        pageComponentTypes: ['TextField']
      }
      const requestType = FormDefinitionRequestType.COPY_PAGE

      expect(formPageCopiedMapper(metadata, requestType, { payload })).toEqual({
        schemaVersion: AuditEventMessageSchemaVersion.V1,
        category: AuditEventMessageCategory.FORM,
        source: AuditEventMessageSource.FORMS_MANAGER,
        type: AuditEventMessageType.FORM_UPDATED,
        entityId: formId,
        createdAt: updatedAt,
        createdBy: author,
        messageCreatedAt: expect.any(Date),
        data: {
          requestType,
          formId,
          slug: 'my-form',
          payload
        }
      })
    })

    it('should map s3Meta into a FORM_UPDATED event', () => {
      const requestType = FormDefinitionRequestType.COPY_PAGE
      const s3Meta = {
        fileId: '1111111111',
        filename: '6883d8667a2a64da10af4312.json',
        s3Key: formId
      }

      expect(formPageCopiedMapper(metadata, requestType, { s3Meta })).toEqual({
        schemaVersion: AuditEventMessageSchemaVersion.V1,
        category: AuditEventMessageCategory.FORM,
        source: AuditEventMessageSource.FORMS_MANAGER,
        type: AuditEventMessageType.FORM_UPDATED,
        entityId: formId,
        createdAt: updatedAt,
        createdBy: author,
        messageCreatedAt: expect.any(Date),
        data: {
          requestType,
          formId,
          slug: 'my-form',
          s3Meta
        }
      })
    })
  })

  describe('formOfflineUpdatedMapper', () => {
    const formId = '6883d8667a2a64da10af4312'
    const updatedAt = new Date('2025-08-31')

    const metadata = buildMetaData({
      id: formId,
      updatedAt,
      updatedBy: author,
      slug: 'my-form',
      offline: false
    })
    it('should map a payload into a FORM_UPDATED replaced event', () => {
      const updatedMetadata = {
        ...metadata,
        offline: true
      }
      expect(formOfflineUpdatedMapper(metadata, updatedMetadata)).toEqual({
        schemaVersion: AuditEventMessageSchemaVersion.V1,
        category: AuditEventMessageCategory.FORM,
        source: AuditEventMessageSource.FORMS_MANAGER,
        type: AuditEventMessageType.FORM_OFFLINE_UPDATED,
        entityId: formId,
        createdAt: updatedAt,
        createdBy: author,
        messageCreatedAt: expect.any(Date),
        data: {
          changes: {
            new: {
              offline: true
            },
            previous: {
              offline: false
            }
          },
          formId: '6883d8667a2a64da10af4312',
          slug: 'my-form'
        }
      })
    })

    it('should ignore if no change', () => {
      const updatedMetadata = {
        ...metadata
      }
      expect(
        formOfflineUpdatedMapper(metadata, updatedMetadata)
      ).toBeUndefined()
    })
  })
})
