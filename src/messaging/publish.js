import {
  FormDefinitionRequestType,
  getFormOutputChanges,
  messageSchema
} from '@defra/forms-model'
import Joi from 'joi'

import { mapForm } from '~/src/api/forms/service/shared.js'
import {
  deletedFormSecretMapper,
  formCopiedEventMapper,
  formCreatedEventMapper,
  formDraftCreatedFromLiveMapper,
  formDraftDeletedMapper,
  formLiveCreatedFromDraftMapper,
  formMigratedMapper,
  formOptionsUpdatedMapper,
  formTitleUpdatedMapper,
  formUpdatedMapper,
  savedFormSecretMapper
} from '~/src/messaging/mappers/form-events.js'
import { publishEvent } from '~/src/messaging/publish-base.js'
import { saveToS3 } from '~/src/messaging/s3.js'

/**
 * Helper to validate and publish an event
 * @param {AuditMessage} auditMessage
 */
async function validateAndPublishEvent(auditMessage) {
  const value = Joi.attempt(auditMessage, messageSchema, {
    abortEarly: false
  })

  return publishEvent(value)
}

/**
 * Publish form created event
 * @param {FormMetadata} metadata
 */
export async function publishFormCreatedEvent(metadata) {
  const auditMessage = formCreatedEventMapper(metadata)

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publish form copied event
 * @param {FormMetadata} metadata
 * @param {Pick<FormCopiedMessageData, 'sourceFormId' | 'sourceTitle' | 'sourceStatus'>} sourceForm
 */
export async function publishFormCopiedEvent(
  metadata,
  { sourceFormId, sourceTitle, sourceStatus }
) {
  const auditMessage = formCopiedEventMapper(metadata, {
    sourceFormId,
    sourceTitle,
    sourceStatus
  })

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publishes a form title updated event
 * @param {FormMetadata} metadata
 * @param {FormMetadata} oldMetadata
 */
export async function publishFormTitleUpdatedEvent(metadata, oldMetadata) {
  const auditMessage = formTitleUpdatedMapper(metadata, oldMetadata)

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publishes a live created from draft event
 * @param {string} formId
 * @param {Date} createdAt
 * @param {AuditUser} createdBy
 */
export async function publishLiveCreatedFromDraftEvent(
  formId,
  createdAt,
  createdBy
) {
  const auditMessage = formLiveCreatedFromDraftMapper(
    formId,
    createdAt,
    createdBy
  )

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publishes a draft created from live event
 * @param {string} formId
 * @param {Date} createdAt
 * @param {AuditUser} createdBy
 */
export async function publishDraftCreatedFromLiveEvent(
  formId,
  createdAt,
  createdBy
) {
  const auditMessage = formDraftCreatedFromLiveMapper(
    formId,
    createdAt,
    createdBy
  )

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publishes a form migrated event
 * @param {string} formId
 * @param {Date} createdAt
 * @param {AuditUser} createdBy
 */
export async function publishFormMigratedEvent(formId, createdAt, createdBy) {
  const auditMessage = formMigratedMapper(formId, createdAt, createdBy)

  return validateAndPublishEvent(auditMessage)
}

/**
 * @param {AuditMessage[]} messages
 * @returns {Promise<{ messageId?: string; type: AuditEventMessageType }[]>}
 */
export async function bulkPublishEvents(messages) {
  const messagePromises = messages.map((message) =>
    validateAndPublishEvent(message)
  )

  const publishResults = await Promise.all(messagePromises)

  return publishResults.map((publishResult, idx) => {
    const type = messages[idx].type
    return {
      type,
      messageId: publishResult?.MessageId
    }
  })
}

/**
 * @param {FormMetadata} metadata
 * @param {AuditUser} author
 */
export async function publishFormDraftDeletedEvent(metadata, author) {
  const auditMessage = formDraftDeletedMapper(metadata, author)

  return validateAndPublishEvent(auditMessage)
}

/**
 *
 * @param {WithId<Partial<FormMetadataDocument & { 'draft.updatedAt': Date; 'draft.updatedBy': FormMetadataAuthor; }>>} metadataDocument
 * @param {unknown} payload
 * @param {FormDefinitionRequestType} requestType
 * @param {FormDefinitionS3Meta} [s3Meta]
 * @param {FormOutputChanges} [outputChanges] - what the update did to the form's submission email targets
 */
export async function publishFormUpdatedEvent(
  metadataDocument,
  payload,
  requestType,
  s3Meta,
  outputChanges
) {
  const metadata = mapForm(metadataDocument)
  const auditMessage = formUpdatedMapper(
    metadata,
    requestType,
    s3Meta === undefined
      ? { payload, outputChanges }
      : { s3Meta, outputChanges }
  )

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publishes a whole-draft replacement. The definition itself goes to S3 rather
 * than onto the message, so the event says nothing about what the author
 * actually changed - the submission email targets are singled out because an
 * audit of who receives a form's submissions is worth more than a pointer to a
 * JSON file.
 * @param {WithId<Partial<FormMetadataDocument & { 'draft.updatedAt': Date; 'draft.updatedBy': FormMetadataAuthor; }>>} metadataDocument
 * @param {FormDefinition} definition
 * @param {FormDefinition} [previousDefinition] - the draft as it was before this update
 */
export async function publishFormDraftReplacedEvent(
  metadataDocument,
  definition,
  previousDefinition
) {
  const metadata = mapForm(metadataDocument)
  const filename = `${metadata.id}.json`
  const s3Meta = await saveToS3(filename, definition)

  const auditMessage = formUpdatedMapper(
    metadata,
    FormDefinitionRequestType.REPLACE_DRAFT,
    {
      s3Meta,
      outputChanges: getFormOutputChanges(
        previousDefinition?.outputs,
        definition.outputs
      )
    }
  )

  return validateAndPublishEvent(auditMessage)
}

/**
 *
 * @param {{ allowCopy?: boolean }} prevOptions
 * @param {{ allowCopy?: boolean }} currentOptions
 * @returns
 */
function getOptionsChanges(prevOptions, currentOptions) {
  const changes = /** @type {ChangesMessageData<FormOptionChanges>} */ ({
    previous: {
      allowCopy: prevOptions.allowCopy ?? false
    },
    new: {
      allowCopy: currentOptions.allowCopy ?? false
    }
  })
  return {
    hasChanged: changes.previous.allowCopy !== changes.new.allowCopy,
    changes
  }
}

/**
 * Publishes a whole-draft replacement. The definition itself goes to S3 rather
 * than onto the message, so the event says nothing about what the author
 * actually changed - the submission email targets are singled out because an
 * audit of who receives a form's submissions is worth more than a pointer to a
 * JSON file.
 * @param {WithId<Partial<FormMetadataDocument & { 'draft.updatedAt': Date; 'draft.updatedBy': FormMetadataAuthor; }>>} metadataDocument
 * @param {FormDefinition} definition
 * @param {FormDefinition} [previousDefinition] - the draft as it was before this update
 */
export async function publishFormOptionsChangedEvent(
  metadataDocument,
  definition,
  previousDefinition
) {
  const metadata = mapForm(metadataDocument)

  // Compare previous options with current options and log changes if needed
  const prevOptions = previousDefinition?.metadata?.options ?? {}

  const currentOptions = definition.metadata?.options ?? {}
  const { hasChanged, changes } = getOptionsChanges(prevOptions, currentOptions)

  if (hasChanged) {
    const auditMessage = formOptionsUpdatedMapper(metadata, { changes })

    return validateAndPublishEvent(auditMessage)
  }
  return undefined
}

/**
 * Publish saved form secret event
 * @param {WithId<Partial<FormMetadataDocument>>} metadataDocument
 * @param {string} secretName
 * @param {FormMetadataAuthor} author
 */
export async function publishSavedFormSecretEvent(
  metadataDocument,
  secretName,
  author
) {
  const metadata = mapForm(metadataDocument)
  const auditMessage = savedFormSecretMapper(metadata, secretName, author)

  return validateAndPublishEvent(auditMessage)
}

/**
 * Publish deleted form secret event
 * @param {WithId<Partial<FormMetadataDocument>>} metadataDocument
 * @param {string} secretName
 * @param {FormMetadataAuthor} author
 */
export async function publishDeletedFormSecretEvent(
  metadataDocument,
  secretName,
  author
) {
  const metadata = mapForm(metadataDocument)
  const auditMessage = deletedFormSecretMapper(metadata, secretName, author)

  return validateAndPublishEvent(auditMessage)
}

/**
 * @import { ChangesMessageData, FormDefinition, FormMetadataAuthor, FormMetadataDocument, FormOptionChanges, AuditEventMessageType, FormMetadata, AuditMessage, AuditUser, FormDefinitionS3Meta, FormOutputChanges, FormCopiedMessageData } from '@defra/forms-model'
 * @import { WithId } from 'mongodb'
 */
