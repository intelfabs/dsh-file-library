import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'
import { createToolDefinitions } from '../lib/tools.js'

test('the host entry registers one prefix route and all three agent tools', async () => {
  const routes = []
  const tools = []
  const disposers = []
  const ctx = {
    inject: (_dependencies, callback) => callback(ctx),
    effect: fn => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    webServer: {
      register: route => {
        routes.push(route)
        return () => undefined
      },
    },
    tools: {
      register: definition => {
        tools.push(definition)
        return () => undefined
      },
    },
  }
  apply(ctx, { home: process.cwd(), cacheDir: `${process.cwd()}/.dsh-test/cache` })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/plugins/dsh-file-library')
  assert.equal(typeof routes[0].handler, 'function')
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['library_list', 'library_read', 'library_use'])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.output.schema.type, 'object')
  }
  for (const dispose of disposers) dispose()
})

const RAW_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const RAW_SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])

function assertRawSchema(schema, location) {
  assert.equal(typeof schema, 'object', `${location} must be a schema object`)
  assert.notEqual(schema, null, `${location} must be a schema object`)
  for (const key of Object.keys(schema)) {
    assert.ok(RAW_SCHEMA_KEYWORDS.has(key), `${location}.${key} is outside the DSH raw JSON Schema subset`)
  }
  if (schema.type !== undefined) {
    assert.ok(RAW_SCHEMA_TYPES.has(schema.type), `${location}.type must not be ${JSON.stringify(schema.type)}`)
  }
  if (schema.properties !== undefined) {
    for (const [name, child] of Object.entries(schema.properties)) {
      assertRawSchema(child, `${location}.properties.${name}`)
    }
  }
  if (schema.items !== undefined) assertRawSchema(schema.items, `${location}.items`)
  if (schema.oneOf !== undefined) {
    schema.oneOf.forEach((child, index) => assertRawSchema(child, `${location}.oneOf[${index}]`))
  }
}

test('agent tool schemas stay inside the DSH 0.4 raw JSON Schema subset', () => {
  const definitions = createToolDefinitions({ library: {}, filer: {}, resolveWorkspace: () => undefined })
  for (const definition of definitions) {
    assertRawSchema(definition.parameters, `${definition.name}.parameters`)
    assertRawSchema(definition.output.schema, `${definition.name}.output.schema`)
  }
})
