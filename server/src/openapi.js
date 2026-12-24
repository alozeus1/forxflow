// OpenAPI 3.1 description of the public REST API (served at /api/v1/openapi.json, rendered in the Developer dashboard).
import { config } from './config.js';
import { SCOPES } from './auth.js';

const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const ok = (schema, desc = 'OK') => ({ description: desc, content: { 'application/json': { schema } } });
const body = (schema, required = true) => ({ required, content: { 'application/json': { schema } } });
const wsQ = { name: 'workspaceId', in: 'query', required: false, schema: { type: 'string' }, description: 'Defaults to the API key\'s workspace' };
const idP = (n = 'id') => ({ name: n, in: 'path', required: true, schema: { type: 'string' } });
const op = (tag, summary, scope, extra = {}) => ({ tags: [tag], summary, description: scope ? `Required scope: \`${scope}\`` : undefined, ...extra, responses: { ...(extra.responses || { 200: ok({ type: 'object' }) }), 401: { description: 'Unauthenticated' }, 403: { description: 'Forbidden (role or scope)' } } });

export function openapi() {
  return {
    openapi: '3.1.0',
    info: { title: 'ForxFlow API', version: '1.0.0', description: 'Automation platform API by Web Forx Technology Limited. Authenticate with `Authorization: Bearer ffk_…` (create keys in Developer → API keys). Keys are bound to one workspace and limited by scopes and by your role.' },
    servers: [{ url: `${config.publicUrl}/api/v1` }],
    security: [{ apiKey: [] }],
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'ffk_<id>_<secret>', description: `Scopes: ${SCOPES.join(', ')}` } },
      schemas: {
        Node: { type: 'object', required: ['id', 'type'], properties: { id: { type: 'string' }, type: { type: 'string', example: 'mattermost.postMessage' }, name: { type: 'string' }, position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } }, params: { type: 'object', additionalProperties: true }, credentialId: { type: 'string' }, disabled: { type: 'boolean' }, settings: { type: 'object', properties: { retries: { type: 'integer' }, retryDelayMs: { type: 'integer' }, timeoutMs: { type: 'integer' }, onError: { enum: ['stop', 'continue', 'errorOutput'] } } } } },
        Edge: { type: 'object', required: ['source', 'target'], properties: { source: { type: 'string' }, sourceHandle: { type: 'string', default: 'main' }, target: { type: 'string' }, targetHandle: { type: 'string', default: 'in0' } } },
        Definition: { type: 'object', properties: { nodes: { type: 'array', items: ref('Node') }, edges: { type: 'array', items: ref('Edge') } } },
        Workflow: { type: 'object', properties: { id: { type: 'string' }, workspaceId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, active: { type: 'boolean' }, version: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } }, settings: { type: 'object' }, definition: ref('Definition') } },
        Execution: { type: 'object', properties: { id: { type: 'string' }, workflowId: { type: 'string' }, status: { enum: ['queued', 'running', 'waiting', 'success', 'error', 'canceled'] }, mode: { type: 'string' }, createdAt: { type: 'integer' }, durationMs: { type: 'integer' }, error: { type: ['object', 'null'] } } },
        RunResult: { type: 'object', properties: { executionId: { type: 'string' }, status: { type: 'string' }, result: { type: 'array', items: { type: 'object' } }, error: { type: ['object', 'null'] } } },
        Error: { type: 'object', properties: { error: { type: 'string' }, details: {} } },
      },
    },
    paths: {
      '/auth/me': { get: op('Auth', 'Who am I (user, workspaces, key scopes)') },
      '/workflows': {
        get: op('Workflows', 'List workflows', 'workflows:read', { parameters: [wsQ, { name: 'q', in: 'query', schema: { type: 'string' } }] }),
        post: op('Workflows', 'Create workflow', 'workflows:write', { requestBody: body({ type: 'object', required: ['name'], properties: { workspaceId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, definition: ref('Definition'), settings: { type: 'object' }, tags: { type: 'array', items: { type: 'string' } } } }), responses: { 201: ok({ type: 'object', properties: { workflow: ref('Workflow') } }, 'Created') } }),
      },
      '/workflows/validate': { post: op('Workflows', 'Validate a definition', null, { requestBody: body({ type: 'object', properties: { definition: ref('Definition') } }) }) },
      '/workflows/import': { post: op('Workflows', 'Import an exported workflow', 'workflows:write', { requestBody: body({ type: 'object', properties: { workspaceId: { type: 'string' }, data: { type: 'object' } } }) }) },
      '/workflows/{id}': {
        get: op('Workflows', 'Get workflow (definition, webhook URLs, validation)', 'workflows:read', { parameters: [idP()] }),
        put: op('Workflows', 'Update workflow (creates a version)', 'workflows:write', { parameters: [idP()], requestBody: body({ type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, definition: ref('Definition'), settings: { type: 'object' }, expectedVersion: { type: 'integer', description: 'Optimistic concurrency check' } } }) }),
        delete: op('Workflows', 'Delete workflow', 'workflows:write', { parameters: [idP()] }),
      },
      '/workflows/{id}/activate': { post: op('Workflows', 'Activate / deactivate', 'workflows:write', { parameters: [idP()], requestBody: body({ type: 'object', properties: { active: { type: 'boolean' } } }) }) },
      '/workflows/{id}/run': { post: op('Workflows', 'Run now (sync or async)', 'workflows:run', { parameters: [idP()], requestBody: body({ type: 'object', properties: { input: { description: 'Object or array of objects' }, wait: { type: 'boolean', default: true }, timeoutMs: { type: 'integer', default: 60000 }, nodeId: { type: 'string', description: 'Trigger node to start from' } } }, false), responses: { 200: ok(ref('RunResult')), 202: ok(ref('RunResult'), 'Queued (wait=false)') } }) },
      '/workflows/{id}/duplicate': { post: op('Workflows', 'Duplicate (optionally into another workspace)', 'workflows:write', { parameters: [idP()] }) },
      '/workflows/{id}/export': { get: op('Workflows', 'Export as portable JSON (no credentials)', 'workflows:read', { parameters: [idP()] }) },
      '/workflows/{id}/versions': { get: op('Workflows', 'Version history', 'workflows:read', { parameters: [idP()] }) },
      '/workflows/{id}/versions/{v}/restore': { post: op('Workflows', 'Restore a version', 'workflows:write', { parameters: [idP(), idP('v')] }) },
      '/executions': { get: op('Executions', 'List executions', 'executions:read', { parameters: [wsQ, { name: 'workflowId', in: 'query', schema: { type: 'string' } }, { name: 'status', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'offset', in: 'query', schema: { type: 'integer' } }] }) },
      '/executions/{id}': { get: op('Executions', 'Get execution with per-step data', 'executions:read', { parameters: [idP()] }), delete: op('Executions', 'Delete execution', 'executions:write', { parameters: [idP()] }) },
      '/executions/{id}/retry': { post: op('Executions', 'Retry (resume from failed step by default)', 'executions:write', { parameters: [idP()], requestBody: body({ type: 'object', properties: { fromStart: { type: 'boolean' }, useLatestVersion: { type: 'boolean' }, wait: { type: 'boolean' } } }, false) }) },
      '/executions/{id}/cancel': { post: op('Executions', 'Cancel', 'executions:write', { parameters: [idP()] }) },
      '/connections': { get: op('Connections', 'List connections (no secrets)', 'connections:read', { parameters: [wsQ] }), post: op('Connections', 'Create connection', 'connections:write') },
      '/connections/{id}': { get: op('Connections', 'Get connection (secrets masked)', 'connections:read', { parameters: [idP()] }), patch: op('Connections', 'Update connection', 'connections:write', { parameters: [idP()] }), delete: op('Connections', 'Delete', 'connections:write', { parameters: [idP()] }) },
      '/connections/{id}/test': { post: op('Connections', 'Test connection', 'connections:write', { parameters: [idP()] }) },
      '/connectors': { get: op('Catalog', 'All apps, triggers, actions and their parameter schemas') },
      '/templates': { get: op('Catalog', 'Workflow templates') },
      '/templates/{id}/install': { post: op('Catalog', 'Install template', 'workflows:write', { parameters: [idP()] }) },
      '/variables': { get: op('Variables', 'List variables (secret values hidden)', 'variables:read', { parameters: [wsQ] }), post: op('Variables', 'Create/update variable', 'variables:write') },
      '/datastore/tables': { get: op('Data store', 'List tables', 'datastore:read', { parameters: [wsQ] }) },
      '/datastore/{table}/rows': { get: op('Data store', 'List rows', 'datastore:read', { parameters: [idP('table'), wsQ] }) },
      '/datastore/{table}/rows/{key}': { put: op('Data store', 'Upsert row', 'datastore:write', { parameters: [idP('table'), idP('key')] }), delete: op('Data store', 'Delete row', 'datastore:write', { parameters: [idP('table'), idP('key'), wsQ] }) },
      '/workspaces': { get: op('Workspaces', 'Workspaces visible to this key') },
      '/workspaces/{id}/stats': { get: op('Workspaces', '7-day stats', 'executions:read', { parameters: [idP()] }) },
    },
  };
}
