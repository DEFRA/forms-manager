import {
  ComponentType,
  ConditionType,
  ControllerType,
  Engine,
  FormStatus,
  OperatorName,
  SchemaVersion,
  formDefinitionV2Schema
} from '@defra/forms-model'
import {
  buildDefinition,
  buildFileUploadPage,
  buildGuidancePage,
  buildList,
  buildListItem,
  buildMarkdownComponent,
  buildQuestionPage,
  buildRadioComponent,
  buildRepeaterPage,
  buildSummaryPage,
  buildTerminalPage,
  buildTextFieldComponent
} from '@defra/forms-model/stubs'

import { buildCondition } from '~/src/api/forms/__stubs__/definition.js'
import * as formDefinition from '~/src/api/forms/repositories/form-definition-repository.js'
import * as formMetadata from '~/src/api/forms/repositories/form-metadata-repository.js'
import { formMetadataDocument } from '~/src/api/forms/service/__stubs__/service.js'
import { copyPageOnDraftDefinition } from '~/src/api/forms/service/page.js'
import { getAuthor } from '~/src/helpers/get-author.js'

/**
 * Runs a page copy through the real service, repository and form schema. Only
 * the database is replaced, by a single draft held in memory, so an invalid
 * copy is rejected here just as it would be when saving.
 * @type {{ draft?: FormDefinition }}
 */
const mockStore = {}

jest.mock('~/src/helpers/get-author.js')
jest.mock('~/src/api/forms/repositories/form-metadata-repository.js')
jest.mock('~/src/api/forms/repositories/form-versions-repository.js')
jest.mock('~/src/messaging/publish-base.js')
jest.mock('~/src/mongo.js', () => ({
  DEFINITION_COLLECTION_NAME: 'form-definition',
  db: {
    collection: () => ({
      findOne: () => Promise.resolve(structuredClone(mockStore)),
      findOneAndUpdate: (
        /** @type {unknown} */ _filter,
        /** @type {{ $set: { draft: FormDefinition } }} */ update
      ) => {
        mockStore.draft = structuredClone(update.$set.draft)
        return Promise.resolve(structuredClone(mockStore))
      }
    })
  },
  client: {
    startSession: () => ({
      endSession: () => Promise.resolve(),
      withTransaction: (/** @type {() => Promise<void>} */ fn) => fn()
    })
  }
}))

const formId = '661e4ca5039739ef2902b214'
const sourcePageId = 'd9c99072-d25d-4688-ab7d-3822cffe802b'
const listId = 'eb68b22f-b6ba-4358-8cba-b61282fecdb1'
const sectionId = 'f07566be-dd04-49df-890f-b226b92f3907'
const conditionId = '6e4c2f74-5bd9-48b4-b991-f2a021dcde59'
const newTitle = 'Source page (copy)'
const newPath = '/source-page-copy'

const author = getAuthor()

const ageQuestionId = '81f513ba-210f-4532-976c-82f8fc7ec2b6'
const ageQuestion = buildTextFieldComponent({
  id: ageQuestionId,
  name: 'ageField',
  title: 'How old are you?'
})
const firstPage = buildQuestionPage({
  id: '87ffdbd3-9e43-41e2-8db3-98ade26ca0b7',
  title: 'First page',
  path: '/first-page',
  components: [ageQuestion]
})
const lastPage = buildQuestionPage({
  id: 'e3a1cb1e-8c9e-41d7-8ba7-719829bce84a',
  title: 'Last page',
  path: '/last-page',
  components: [
    buildTextFieldComponent({
      id: '6eab6ef1-7a37-486c-9929-1cedd01df40f',
      name: 'lastField'
    })
  ]
})

const list = buildList({
  id: listId,
  name: 'colours',
  title: 'Colours',
  type: 'string',
  items: [
    buildListItem({
      id: '0b6d2c1e-8a3f-4e5d-9c7b-1a2b3c4d5e6f',
      text: 'Red',
      value: 'red'
    }),
    buildListItem({
      id: '1c7e3d2f-9b4a-4f6e-8d8c-2b3c4d5e6f70',
      text: 'Blue',
      value: 'blue'
    })
  ]
})

const condition = buildCondition({
  id: conditionId,
  displayName: 'Is 18',
  items: [
    {
      id: '91c10139-a0dd-46a4-a2c5-4d7a02fdf923',
      componentId: ageQuestionId,
      operator: OperatorName.Is,
      type: ConditionType.StringValue,
      value: '18'
    }
  ]
})

/**
 * Copies a page that sits between two others, and returns the saved result
 * @param {Page} sourcePage
 * @param {Partial<FormDefinition>} [definition]
 */
async function copySourcePage(sourcePage, definition = {}) {
  const unsaved = buildDefinition({
    schema: SchemaVersion.V2,
    engine: Engine.V2,
    pages: [firstPage, sourcePage, lastPage, buildSummaryPage()],
    ...definition
  })
  // The form must be valid to begin with, or a rejected copy proves nothing.
  // Validating also fills in the defaults that saving would.
  const { error, value } = formDefinitionV2Schema.validate(unsaved)
  expect(error).toBeUndefined()
  const before = /** @type {FormDefinition} */ (value)
  mockStore.draft = structuredClone(before)

  const result = await copyPageOnDraftDefinition(
    formId,
    sourcePageId,
    newTitle,
    author
  )

  const saved = await formDefinition.get(formId, FormStatus.Draft)
  const copy = saved.pages[2]

  // The copy is straight after its source, and nothing else has moved
  expect(saved.pages.map(({ id }) => id)).toEqual([
    firstPage.id,
    sourcePageId,
    result.id,
    lastPage.id,
    before.pages[3].id
  ])
  expect(copy).toMatchObject({ title: newTitle, path: newPath })
  expect(saved.pages[1]).toEqual(before.pages[1])

  return { saved, copy, components: getComponents(copy) }
}

/**
 * @param {Page} page
 * @returns {ComponentDef[]}
 */
function getComponents(page) {
  return 'components' in page && page.components ? page.components : []
}

/**
 * @param {FormDefinition} definition
 * @param {ComponentDef} component
 */
function getListFor(definition, component) {
  return definition.lists.find(
    ({ id }) => 'list' in component && id === component.list
  )
}

describe('Copying a page against the form schema', () => {
  beforeEach(() => {
    jest.mocked(formMetadata.get).mockResolvedValue(formMetadataDocument)
    jest
      .mocked(formMetadata.updateAudit)
      .mockResolvedValue(formMetadataDocument)
    jest.mocked(formMetadata.getAndIncrementVersionNumber).mockResolvedValue(2)
  })

  it('should save a copy of a list question with its own list', async () => {
    const radios = buildRadioComponent({
      id: 'a2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d',
      name: 'colour',
      title: 'Favourite colour?',
      list: listId
    })
    const { saved, components } = await copySourcePage(
      buildQuestionPage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        components: [radios]
      }),
      { lists: [list] }
    )

    expect(saved.lists).toHaveLength(2)
    expect(saved.lists[0]).toEqual(list)

    const copiedList = getListFor(saved, components[0])
    expect(copiedList?.id).not.toBe(listId)
    expect(copiedList?.items.map(({ text, value }) => [text, value])).toEqual([
      ['Red', 'red'],
      ['Blue', 'blue']
    ])
  })

  it('should give each question its own list when two share one', async () => {
    const { saved, components } = await copySourcePage(
      buildQuestionPage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        components: [
          buildRadioComponent({
            id: 'a2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d',
            name: 'colourOne',
            list: listId
          }),
          buildRadioComponent({
            id: 'b3c4d5e6-f7a8-4b9c-8d1e-2f3a4b5c6d7e',
            name: 'colourTwo',
            list: listId
          })
        ]
      }),
      { lists: [list] }
    )

    const [first, second] = components.map((component) =>
      getListFor(saved, component)
    )
    expect(saved.lists).toHaveLength(3)
    expect(new Set([listId, first?.id, second?.id]).size).toBe(3)
    expect(first?.items).toHaveLength(2)
    expect(second?.items).toHaveLength(2)
  })

  it('should save a copy of a repeater page', async () => {
    const source = buildRepeaterPage({
      id: sourcePageId,
      title: 'Source page',
      path: '/source-page'
    })
    const { copy } = await copySourcePage(source)

    expect(copy).toMatchObject({
      controller: ControllerType.Repeat,
      repeat: {
        options: { title: source.repeat.options.title },
        schema: source.repeat.schema
      }
    })
    expect('repeat' in copy && copy.repeat.options.name).not.toBe(
      source.repeat.options.name
    )
  })

  it('should save a copy of a file upload page', async () => {
    const source = buildFileUploadPage({
      id: sourcePageId,
      title: 'Source page',
      path: '/source-page'
    })
    const { copy, components } = await copySourcePage(source)

    expect(copy).toMatchObject({ controller: ControllerType.FileUpload })
    expect(components).toEqual([
      {
        ...source.components[0],
        id: expect.any(String),
        name: expect.any(String)
      }
    ])
  })

  it('should save a copy of a guidance page', async () => {
    const { copy, components } = await copySourcePage(
      buildGuidancePage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        components: [
          buildMarkdownComponent({
            id: 'c4d5e6f7-a8b9-4c0d-9e2f-3a4b5c6d7e8f',
            name: 'guidance',
            content: '## Read this first'
          })
        ]
      })
    )

    expect(copy).not.toHaveProperty('controller')
    expect(components).toHaveLength(1)
    expect(components[0]).toMatchObject({
      type: ComponentType.Markdown,
      content: '## Read this first'
    })
    expect(components[0].id).not.toBe('c4d5e6f7-a8b9-4c0d-9e2f-3a4b5c6d7e8f')
  })

  it('should save a copy of an exit page without its condition', async () => {
    const { copy, components } = await copySourcePage(
      buildTerminalPage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        condition: conditionId,
        components: [
          buildMarkdownComponent({
            id: 'c4d5e6f7-a8b9-4c0d-9e2f-3a4b5c6d7e8f',
            name: 'guidance',
            content: 'You cannot apply'
          })
        ]
      }),
      { conditions: [condition] }
    )

    expect(copy).toMatchObject({ controller: ControllerType.Terminal })
    expect(copy).not.toHaveProperty('condition')
    expect(components[0]).toMatchObject({ content: 'You cannot apply' })
  })

  it('should keep the section and question settings', async () => {
    const question = buildTextFieldComponent({
      id: 'c1a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
      name: 'reference',
      title: 'What is your reference?',
      shortDescription: 'Your reference',
      hint: 'It has 8 characters',
      options: { required: false, classes: 'govuk-input--width-10' },
      schema: { min: 8, max: 8, regex: '^[A-Z0-9]+$' }
    })
    const { copy, components } = await copySourcePage(
      buildQuestionPage({
        id: sourcePageId,
        title: 'Source page',
        path: '/source-page',
        section: sectionId,
        condition: conditionId,
        components: [question]
      }),
      {
        conditions: [condition],
        sections: [
          {
            id: sectionId,
            name: 'aboutYou',
            title: 'About you',
            hideTitle: false
          }
        ]
      }
    )

    expect(copy).toMatchObject({ section: sectionId })
    expect(copy).not.toHaveProperty('condition')
    expect(components).toEqual([
      { ...question, id: expect.any(String), name: expect.any(String) }
    ])
    expect(components[0].id).not.toBe(question.id)
    expect(components[0].name).not.toBe(question.name)
  })
})

/**
 * @import { ComponentDef, FormDefinition, Page } from '@defra/forms-model'
 */
