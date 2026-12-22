import {
  FormStatus,
  formDefinitionV2Schema,
  getErrorMessage,
  slugify
} from '@defra/forms-model'
import Boom from '@hapi/boom'
import { format } from 'date-fns'
import { MongoServerError } from 'mongodb'

import { removeFormErrorMessages } from '~/src/api/forms/constants.js'
import * as formDefinition from '~/src/api/forms/repositories/form-definition-repository.js'
import * as formMetadata from '~/src/api/forms/repositories/form-metadata-repository.js'
import {
  getValidationSchema,
  validate
} from '~/src/api/forms/service/helpers/definition.js'
import {
  MongoError,
  mapForm,
  partialAuditFields
} from '~/src/api/forms/service/shared.js'
import { removeFormVersions } from '~/src/api/forms/service/versioning.js'
import * as formTemplates from '~/src/api/forms/templates.js'
import { config } from '~/src/config/index.js'
import { logger } from '~/src/helpers/logging/logger.js'
import { sendNotification } from '~/src/lib/notify.js'
import { getFormMetadataAuditMessages } from '~/src/messaging/mappers/form-events-bulk.js'
import {
  bulkPublishEvents,
  publishFormCopiedEvent,
  publishFormCreatedEvent,
  publishFormDraftDeletedEvent,
  publishFormTitleUpdatedEvent
} from '~/src/messaging/publish.js'
import { client } from '~/src/mongo.js'

const templateId = config.get('notifyTemplateId')
const notifyReplyToId = config.get('notifyReplyToId')

/**
 * Prepares the updated form metadata with audit fields
 * @param {FormMetadata} form - The current form metadata
 * @param {Partial<FormMetadataInput>} formUpdate - The update payload
 * @param {FormMetadataAuthor} author - The author details
 * @returns {PartialFormMetadataDocument}
 */
export function prepareUpdatedFormMetadata(form, formUpdate, author) {
  const now = new Date()
  const { updatedAt, updatedBy, ...draftAuditFields } = partialAuditFields(
    now,
    author
  )
  const isDraftTitleUpdate = Boolean(formUpdate.title && !form.live)

  let updatedForm = {
    ...formUpdate,
    updatedAt,
    updatedBy
  }

  if (formUpdate.title) {
    updatedForm = {
      ...updatedForm,
      ...(isDraftTitleUpdate
        ? {
            slug: slugify(formUpdate.title),
            ...draftAuditFields
          }
        : {})
    }
  }

  return updatedForm
}

/**
 * Handles title update logic including definition sync and versioning
 * @param {string} formId - The form ID
 * @param {FormMetadata} form - The original form metadata
 * @param {Partial<FormMetadataInput>} formUpdate - The update payload
 * @param {PartialFormMetadataDocument} updatedForm - The prepared update
 * @param {ClientSession} session - MongoDB session
 */
export async function handleTitleUpdate(
  formId,
  form,
  formUpdate,
  updatedForm,
  session
) {
  if (!formUpdate.title) {
    throw new Error('Title is required for title update')
  }

  const hasDraft = Boolean(form.draft)

  if (hasDraft) {
    const definition = await formDefinition.get(
      formId,
      FormStatus.Draft,
      session
    )
    const schema = getValidationSchema(definition)

    await formDefinition.updateName(formId, formUpdate.title, session, schema)
  }

  await publishFormTitleUpdatedEvent({ ...form, ...updatedForm }, form)
}

/**
 * Creates a new empty form
 * @param {FormMetadataInput} metadataInput - the form metadata to save
 * @param {FormMetadataAuthor} author - the author details
 */
export async function createForm(metadataInput, author) {
  const { title } = metadataInput

  // Create a blank form definition with the title set
  const definition = { ...formTemplates.emptyV2(), name: title }

  // Validate the form definition
  validate(definition, formDefinitionV2Schema)

  // Create the slug
  const slug = slugify(title)
  const now = new Date()

  /**
   * Create the metadata document
   * @satisfies {FormMetadataDocument}
   */
  const document = {
    ...metadataInput,
    slug,
    draft: {
      createdAt: now,
      createdBy: author,
      updatedAt: now,
      updatedBy: author
    },
    createdAt: now,
    createdBy: author,
    updatedAt: now,
    updatedBy: author
  }

  const session = client.startSession()

  /** @type {FormMetadata | undefined} */
  let metadata

  try {
    await session.withTransaction(async () => {
      // Create the metadata document
      const { insertedId: _id } = await formMetadata.create(document, session)
      metadata = mapForm({ ...document, _id })

      // Create the draft form definition
      await formDefinition.insert(
        metadata.id,
        definition,
        session,
        formDefinitionV2Schema
      )

      await publishFormCreatedEvent(metadata)
    })
  } finally {
    await session.endSession()
  }

  if (!metadata) {
    throw Boom.badRequest('No metadata created in the transaction')
  }

  return metadata
}

/**
 * Retrieves form metadata by ID
 * @param {string} formId - ID of the form
 */
export async function getForm(formId) {
  const document = await formMetadata.get(formId)

  return mapForm(document)
}

/**
 * Retrieves form metadata by slug
 * @param {string} slug - The slug of the form
 */
export async function getFormBySlug(slug) {
  const document = await formMetadata.getBySlug(slug)

  return mapForm(document)
}

/**
 * Updates the form metadata.
 * Note: If the 'title' is updated, this method also updates the form definition's 'name' to keep them in sync.
 * @param {string} formId - ID of the form
 * @param {Partial<FormMetadataInput>} formUpdate - full form definition
 * @param {FormMetadataAuthor} author - the author details
 * @returns {Promise<string>}
 */
export async function updateFormMetadata(formId, formUpdate, author) {
  logger.info(`Updating form metadata for form ID ${formId}`)

  try {
    const form = await getForm(formId)
    const updatedForm = prepareUpdatedFormMetadata(form, formUpdate, author)
    const session = client.startSession()

    await session.withTransaction(async () => {
      await formMetadata.update(formId, { $set: updatedForm }, session)

      if (formUpdate.title) {
        await handleTitleUpdate(formId, form, formUpdate, updatedForm, session)
      }

      await sendEmailIfRequired(form, updatedForm)

      const auditMessages = getFormMetadataAuditMessages(form, updatedForm)
      if (auditMessages.length) {
        await bulkPublishEvents(auditMessages)
      }
    })

    logger.info(`Updated form metadata for form ID ${formId}`)
    return updatedForm.slug ?? form.slug
  } catch (err) {
    if (
      err instanceof MongoServerError &&
      err.code === MongoError.DuplicateKey
    ) {
      logger.info(
        `[duplicateFormTitle] Form title ${formUpdate.title} already exists - validation failed`
      )
      throw Boom.badRequest(`Form title ${formUpdate.title} already exists`)
    }
    logger.error(
      err,
      `[updateFormMetadata] Updating form metadata for form ID ${formId} failed - ${getErrorMessage(err)}`
    )
    throw err
  }
}

/**
 * Removes a form (metadata and definition)
 * @param {string} formId
 * @param {FormMetadataAuthor} author
 */
export async function removeForm(formId, author) {
  logger.info(`Removing form with ID ${formId}`)

  const form = await getForm(formId)

  if (form.live) {
    throw Boom.badRequest(removeFormErrorMessages.formIsAlreadyLive)
  }

  const session = client.startSession()

  try {
    await session.withTransaction(async () => {
      await formMetadata.remove(formId, session)
      await formDefinition.remove(formId, session)
      await removeFormVersions(formId, session)
      await publishFormDraftDeletedEvent(form, author)
    })
  } finally {
    await session.endSession()
  }

  logger.info(`Removed form with ID ${formId}`)
}

/**
 * @param {FormMetadata} form
 * @param {Partial<FormMetadataDocument & { 'draft.updatedAt': Date; 'draft.updatedBy': FormMetadataAuthor; }>} updated
 */
export async function sendEmailIfRequired(form, updated) {
  const keys = new Set(Object.keys(updated))

  if (!form.teamEmail) {
    return
  }

  if (keys.has('offline') && updated.offline) {
    // Form has been taken offline
    const now = new Date()
    const longDate = `${format(now, 'eeee d LLLL')} at ${format(now, 'h:mmaaa')}`
    await sendNotification({
      templateId,
      emailAddress: form.teamEmail,
      personalisation: {
        subject: 'Your form is offline',
        body: `'${form.title}' was removed from GOV.UK and replaced with a service unavailable page on ${longDate}.

Contact us if you were unaware of this change.

From the Defra forms team`
      },
      notifyReplyToId
    })
  }
}

/**
 * Copies an existing form
 * @param {string} id - the form ID to copy
 * @param {FormStatus} status - the status of the form to copy
 * @param {string} title - the title of the new form
 * @param {FormMetadataAuthor} author - the author details
 */
export async function copyForm(id, status, title, author) {
  /** @type {FormMetadata | undefined} */
  let metadata

  logger.info(`Copying '${status}' form with ID ${id}`)

  const metadataToCopy = await formMetadata.get(id)
  const definitionToCopy = await formDefinition.get(id, status)

  // Create the slug
  const slug = slugify(title)
  const now = new Date()

  const copiedKeys = {
    ...metadataToCopy,
    _id: undefined,
    lastVersionNumber: 0,
    live: undefined,
    termsAndConditionsAgreed: undefined
  }

  /**
   * Create the cloned metadata document
   * @type {FormMetadataDocument}
   */
  const clonedMetadata = {
    ...copiedKeys,
    title,
    slug,
    createdAt: now,
    createdBy: author,
    updatedAt: now,
    updatedBy: author,
    draft: {
      createdAt: now,
      createdBy: author,
      updatedAt: now,
      updatedBy: author
    }
  }

  logger.info(
    `Copying '${status}' form metadata for form with ID ${id} as ${slug}`
  )

  /**
   * Create the cloned definition document
   * @type {FormDefinition}
   */
  const clonedDefinition = {
    ...definitionToCopy,
    name: title,
    metadata: {
      ...definitionToCopy.metadata,
      $$__formVersion: undefined
    }
  }

  logger.info(
    `Copying '${status}' form definition for form with ID ${id} as ${title}`
  )

  logger.info(`Validating copied form definition for form with ID ${id}`)

  // Validate the form definition
  const schema = getValidationSchema(definitionToCopy)

  validate(clonedDefinition, schema)

  logger.info(`Validated copied form definition for form with ID ${id}`)

  const session = client.startSession()
  try {
    await session.withTransaction(async () => {
      // Create the metadata document
      const { insertedId: _id } = await formMetadata.create(
        clonedMetadata,
        session
      )
      metadata = mapForm({ ...clonedMetadata, _id })

      // Create the draft form definition
      await formDefinition.insert(
        metadata.id,
        clonedDefinition,
        session,
        schema
      )

      await publishFormCopiedEvent(metadata, {
        sourceFormId: id,
        sourceTitle: metadataToCopy.title,
        sourceStatus: status
      })

      logger.info(`Copied '${status}' form with ID ${id}`)
    })
  } finally {
    await session.endSession()
  }

  if (!metadata) {
    throw Boom.badRequest('No metadata created in the transaction')
  }

  return metadata
}

/**
 * @import { FormMetadataAuthor, FormMetadataDocument, FormMetadataInput, FormMetadata, FormDefinition } from '@defra/forms-model'
 * @import { PartialFormMetadataDocument } from '~/src/api/types.js'
 * @import { ClientSession } from 'mongodb'
 */
