import assert from 'node:assert/strict'
import { catalogFor, describeResearchTool, parseResearchPlan, researchCatalog } from '../../src/services/researchTools.ts'
import { numberedReferences, previewPluginResult } from '../../src/services/pluginResults.ts'

const config = { id: 'notes', name: 'Project notes', kind: 'stdio', command: 'notes', args: [] }
const schema = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
const search = { name: 'searchNotes', readOnly: true, inputSchema: schema }
const tool = describeResearchTool(config, search)
assert.equal(tool.queryParam, 'query')
for (const candidate of [
  { ...search, readOnly: undefined },
  { ...search, destructive: true },
  { ...search, name: 'delete_notes' },
  { ...search, inputSchema: { ...schema, required: ['query', 'file'] } },
  { ...search, inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
]) {
  assert.equal(describeResearchTool(config, candidate), undefined)
}
const known = { id: 'docs', name: 'Microsoft Learn', kind: 'http', endpoint: 'https://learn.microsoft.com/api/mcp' }
const publicSearch = { name: 'microsoft_docs_search', inputSchema: schema }
assert.equal(describeResearchTool(known, publicSearch).name, publicSearch.name)
assert.equal(describeResearchTool(known, { ...publicSearch, readOnly: false }), undefined)
assert.equal(describeResearchTool({ ...known, endpoint: 'https://example.org/mcp' }, publicSearch), undefined)
assert.deepEqual(catalogFor({ ...known, researchEnabled: false }), [])
const catalog = researchCatalog([{ ...config, researchTools: [tool] }, known])
const id = catalog[0].id
const parse = (queries) => parseResearchPlan(JSON.stringify({ queries }), catalog)
assert.deepEqual(parse([]), [])
const queries = ['one','one','two','three','four'].map(query => ({tool:id, query}))
assert.deepEqual(parse(queries).map(r => r.query), ['one','two','three'])
for (const invalid of [
  {tool:'arbitrary', query:'one'}, {tool:id, query:'one', url:'https://example.org'},
  {tool:id, query:'one\ntwo'}, {tool:id, repository:'some/repo'}, {tool:id, query:'a'.repeat(401)}
]) {
  assert.throws(() => parse([invalid]))
}
const wiki = researchCatalog([{ ...known, endpoint: 'https://mcp.deepwiki.com/mcp' }])
const wikiPlan = (repository) => parseResearchPlan(JSON.stringify({queries:[{tool:wiki[0].id, query:'Overview', repository}]}), wiki)
assert.equal(wikiPlan('org/repo')[0].repository,'org/repo')
assert.throws(() => wikiPlan('../invalid/repo'))
const refs = numberedReferences([
  {id:'S1',name:'Meeting [draft].docx'},
  {id:'S2',name:'Notes',origin:'Project notes / search',url:'https://example.org/report'},
  {id:'S3',name:'Result',origin:'Project notes / search',url:'file:///private'},
], 'Sources')
assert.ok(refs.includes('**[S1]** Meeting \\[draft\\].docx'))
assert.ok(refs.includes('**[S2]** [Notes](<https://example.org/report>) · Project notes / search'))
assert.ok(!refs.includes('file:'))
assert.equal(previewPluginResult('{"results":[]}').empty, true)
console.log('PASS read-only eligibility, query validation, repository inputs, budgets, and source references')
