import { randomUUID } from 'node:crypto'

import {
  ApiErrorCode,
  ControllerType,
  FormDefinitionRequestType,
  FormStatus,
  getErrorMessage,
  hasComponentsEvenIfNoNext,
  hasFormField,
  hasRepeater,
  isPaymentPage,
  isSummaryPage,
  randomId,
  slugify
} from '@defra/forms-model'
import Boom from '@hapi/boom'

import * as formDefinition from '~/src/api/forms/repositories/form-definition-repository.js'
import * as formMetadata from '~/src/api/forms/repositories/form-metadata-repository.js'
import {
  getPage,
  uniquePathGate
} from '~/src/api/forms/repositories/helpers.js'
import { getFormDefinition } from '~/src/api/forms/service/definition.js'
import { SUMMARY_PAGE_ID } from '~/src/api/forms/service/shared.js'
import { logger } from '~/src/helpers/logging/logger.js'
import { publishFormUpdatedEvent } from '~/src/messaging/publish.js'
import { client } from '~/src/mongo.js'

/**
 * Adds id to summary page if it's missing
 * @param {PageSummary} summaryPage
 */
export const addIdToSummary = (summaryPage) => ({
  id: SUMMARY_PAGE_ID,
  ...summaryPage
})

/**
 * Gets a page from a form definition if it exists, throws a Boom.notFound if not
 * @param {string} formId
 * @param {string} pageId
 * @param {ClientSession} [session]
 */
export async function getFormDefinitionPage(formId, pageId, session) {
  logger.info(`Getting Page ID ${pageId} for Form ID ${formId}`)

  const definition = /** @type {FormDefinition} */ await getFormDefinition(
    formId,
    FormStatus.Draft,
    session
  )
  const page = getPage(definition, pageId)

  logger.info(`Got Page ID ${pageId} for Form ID ${formId}`)

  return page
}

/**
 * Adds a new page to a draft definition
 * @param {string} formId
 * @param {Page} page
 * @param {FormMetadataAuthor} author
 */
export async function createPageOnDraftDefinition(formId, page, author) {
  logger.info(`Creating new page for form with ID ${formId}`)

  /** @type {FormDefinition} */
  const formDraftDefinition = await getFormDefinition(formId, FormStatus.Draft)

  uniquePathGate(
    formDraftDefinition,
    page.path,
    `Duplicate page path on Form ID ${formId}`,
    ApiErrorCode.DuplicatePagePathComponent
  )

  const session = client.startSession()

  try {
    await session.withTransaction(async () => {
      await formDefinition.addPage(formId, page, session)
      const metadataDocument = await formMetadata.updateAudit(
        formId,
        author,
        session
      )

      await publishFormUpdatedEvent(
        metadataDocument,
        page,
        FormDefinitionRequestType.CREATE_PAGE
      )
    })
  } catch (err) {
    logger.error(
      err,
      `[addPage] Failed to add page on form ID ${formId} - ${getErrorMessage(err)}`
    )

    throw err
  } finally {
    await session.endSession()
  }

  logger.info(`Created new page for form with ID ${formId}`)

  return page
}

/**
 * Updates a page on a draft definition
 * @param {string} formId
 * @param {string} pageId
 * @param {Partial<Page>} pageFieldsToUpdate
 * @param {FormMetadataAuthor} author
 */
export async function patchFieldsOnDraftDefinitionPage(
  formId,
  pageId,
  pageFieldsToUpdate,
  author
) {
  const session = client.startSession()
  let page

  try {
    await getFormDefinitionPage(formId, pageId, session)

    if (pageFieldsToUpdate.path) {
      /** @type {FormDefinition} */
      const formDraftDefinition = await getFormDefinition(
        formId,
        FormStatus.Draft
      )

      uniquePathGate(
        formDraftDefinition,
        pageFieldsToUpdate.path,
        `Duplicate page path on Form ID ${formId}`,
        ApiErrorCode.DuplicatePagePathPage,
        pageId
      )
    }

    await session.withTransaction(async () => {
      await formDefinition.updatePageFields(
        formId,
        pageId,
        pageFieldsToUpdate,
        session
      )

      page = await getFormDefinitionPage(formId, pageId, session)

      const metadataDocument = await formMetadata.updateAudit(
        formId,
        author,
        session
      )

      await publishFormUpdatedEvent(
        metadataDocument,
        { pageId, pageFieldsToUpdate },
        FormDefinitionRequestType.UPDATE_PAGE_FIELDS
      )
    })
  } catch (err) {
    logger.error(
      err,
      `[updatePage] Failed to update page ${pageId} on form ID ${formId} - ${getErrorMessage(err)}`
    )

    throw err
  } finally {
    await session.endSession()
  }

  return /** @type {Page | undefined } */ (page)
}

/**
 * Copies a page to a draft definition
 * @param {string} formId
 * @param {string} pageId
 * @param {string} newTitle
 * @param {FormMetadataAuthor} author
 */
export async function copyPageOnDraftDefinition(
  formId,
  pageId,
  newTitle,
  author
) {
  logger.info(
    `Copying page ${pageId} to new title ${newTitle} for form with ID ${formId}`
  )

  /** @type {FormDefinition} */
  const formDraftDefinition = await getFormDefinition(formId, FormStatus.Draft)

  const newPath = `/${slugify(newTitle)}`
  rootPathGuard(newPath, pageId, newTitle, formId)

  uniquePathGate(
    formDraftDefinition,
    newPath,
    `Duplicate page path on Form ID ${formId}`,
    ApiErrorCode.DuplicatePagePathComponent
  )

  const newPageId = randomUUID()

  const session = client.startSession()

  try {
    await session.withTransaction(async () => {
      const pageIdx = formDraftDefinition.pages.findIndex(
        (p) => p.id === pageId
      )
      if (pageIdx === -1) {
        throw Boom.notFound(
          `Page with ID ${pageId} not found on form with ID ${formId}`
        )
      }
      const page = formDraftDefinition.pages[pageIdx]

      pageTypeCopyGuard(page, formId)

      const questionToRename = getQuestionUsedAsTitle(page)

      const newPage = {
        ...page,
        id: newPageId,
        title: questionToRename ? '' : newTitle,
        path: newPath,
        ...(hasComponentsEvenIfNoNext(page)
          ? {
              components: page.components.map((component) => ({
                ...component,
                ...(component === questionToRename ? { title: newTitle } : {}),
                id: randomUUID(),
                name: randomId()
              }))
            }
          : {})
      }

      await copyPage(newPage, formId, pageIdx, formDraftDefinition, session)

      // Update the form metadata with the user who made the change
      const metadataDocument = await formMetadata.updateAudit(
        formId,
        author,
        session
      )

      // Audit the page copy event
      await publishFormUpdatedEvent(
        metadataDocument,
        createCopyPageEventPayload(pageId, pageIdx, page, newPageId, newTitle),
        FormDefinitionRequestType.COPY_PAGE
      )
    })
  } catch (err) {
    logger.error(
      err,
      `[copyPage] Failed to copy page ${pageId} to new title ${newTitle} on form ID ${formId} - ${getErrorMessage(err)}`
    )

    throw err
  } finally {
    await session.endSession()
  }

  logger.info(`Created new page for form with ID ${formId}`)

  return { id: newPageId, title: newTitle, path: newPath }
}

/**
 * A page without a heading is known by the title of its first question, so
 * that question takes the new title when the page is copied
 * @param {Page} page
 * @returns {ComponentDef | undefined} undefined if the page has a heading
 */
function getQuestionUsedAsTitle(page) {
  if (page.title || !hasComponentsEvenIfNoNext(page)) {
    return undefined
  }
  return page.components.find(hasFormField)
}

/**
 * @param {string} newPath
 * @param {string} pageId
 * @param {string} newTitle
 * @param {string} formId
 */
function rootPathGuard(newPath, pageId, newTitle, formId) {
  if (newPath === '/') {
    throw Boom.badRequest(
      `Page with ID ${pageId} has a title '${newTitle}' which produces an invalid path on form with ID ${formId}`
    )
  }
}

/**
 * @param {Page} page
 * @param {string} formId
 */
function pageTypeCopyGuard(page, formId) {
  if (isSummaryPage(page) || isPaymentPage(page)) {
    throw Boom.badRequest(
      `Page with ID ${page.id} on form with ID ${formId} is summary or payment page so cannot be copied`
    )
  }
}

/**
 * @param {Page} newPage
 * @param {string} formId
 * @param {number} pageIdx
 * @param {FormDefinition} formDraftDefinition
 * @param {ClientSession} session
 */
async function copyPage(
  newPage,
  formId,
  pageIdx,
  formDraftDefinition,
  session
) {
  // Remove any condition
  if (newPage.condition) {
    delete newPage.condition
  }
  // Rename repeater (if exists)
  if (hasRepeater(newPage)) {
    newPage.repeat = {
      ...newPage.repeat,
      options: { ...newPage.repeat.options, name: randomId() }
    }
  }

  // Duplicate any lists used by any components
  await duplicateLists(formId, formDraftDefinition, newPage, session)
  // Add copied page (now that lists are in place, if any)
  await formDefinition.addPage(formId, newPage, session, pageIdx + 1)
}

/**
 * Duplicate any lists that any compoents use in a page being copied.
 * Ids and names need to be unique but chances of collisions are so low, it's not work checking
 * during the processing, since the schema will validate uniqueness when saving.
 * @param {string} formId
 * @param {FormDefinition} definition
 * @param {Page} newPage
 * @param {ClientSession} session
 */
async function duplicateLists(formId, definition, newPage, session) {
  const components =
    'components' in newPage && newPage.components
      ? newPage.components.filter((c) => 'list' in c)
      : []
  for (const component of components) {
    const listId = component.list
    const list = definition.lists.find((l) => l.id === listId)
    if (!list) {
      throw Boom.notFound(
        `List with ID ${listId} not found on form with ID ${formId}`
      )
    }
    const newListId = randomUUID()
    /** @type {List} */
    const newList = {
      id: newListId,
      name: randomId(),
      type: list.type,
      title: `List for question ${component.name}`,
      items: list.items.map((item) => ({
        ...item,
        id: randomUUID()
      }))
    }
    await formDefinition.addList(formId, newList, session)
    component.list = newListId
  }
}

/**
 *
 * @param {string} pageId
 * @param {number} pageIdx
 * @param {Page} page
 * @param {string} newPageId
 * @param {string} newPageTitle
 */
function createCopyPageEventPayload(
  pageId,
  pageIdx,
  page,
  newPageId,
  newPageTitle
) {
  return {
    pageId,
    pageNum: pageIdx + 1,
    pageType: page.controller ?? ControllerType.Page,
    pageComponentTypes: hasComponentsEvenIfNoNext(page)
      ? page.components.map((component) => component.type)
      : [],
    newPageId,
    newPageTitle
  }
}

/**
 * Delete a page on a draft definition
 * @param {string} formId
 * @param {string} pageId
 * @param {FormMetadataAuthor} author
 */
export async function deletePageOnDraftDefinition(formId, pageId, author) {
  logger.info(`Deleting Page ID ${pageId} on Form ID ${formId}`)

  const session = client.startSession()

  try {
    await session.withTransaction(async () => {
      await formDefinition.deletePage(formId, pageId, session)

      const metadataDocument = await formMetadata.updateAudit(
        formId,
        author,
        session
      )

      await publishFormUpdatedEvent(
        metadataDocument,
        { pageId },
        FormDefinitionRequestType.DELETE_PAGE
      )
    })
  } catch (err) {
    logger.error(
      err,
      `[deletePage] Failed to delete Page ID ${pageId} on Form ID ${formId} - ${getErrorMessage(err)}`
    )

    throw err
  } finally {
    await session.endSession()
  }

  logger.info(`Deleted Page ID ${pageId} on Form ID ${formId}`)
}

/**
 * @import { ComponentDef, FormDefinition, List, Page, FormMetadataAuthor, PageSummary } from '@defra/forms-model'
 * @import { ClientSession } from 'mongodb'
 */
